import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { deptKey, deptNameProblem, samePerson, type Dept, type DeptPerson } from '../../shared/departments'
import { askText, ROSTER_SEQ, type RosterAct, type RosterCard, type RosterMove, type RosterPerson } from '../../shared/roster'
import type { DraftSummary, EmployeeSummary, SidebarAction } from '../../shared/types'
import { folderMark } from '../brains/current'
import { readTail } from '../conversation/log'
import type { Departments } from '../employees/departments'
import { draftsDir } from '../employees/drafts'
import { noteHiredDept } from '../employees/hired'
import { employeeDirOf, resolveWorkDir, rootDirs, rootKey, type Place } from '../paths'
import { atomicWrite } from '../usage/day'
import { Moved, SameName, type Kept, type KeptEmployees } from './kept'
import { clearAsks, REPLIES, ROSTER_FILE, takeAsks, writeDesk, type Ask } from './post'
import { full, notAsked, type Office, type Said } from './said'

// 总管管员工（#168）：老板跟总管说一句，这里去办。分部门当场办；删员工、找回来只出卡，老板点了才动。
// 卡记在 Crewdeck 自己的状态里，重开还在；「撤销」要的原样跟着卡存。

const FILE = '管员工.json'
const TICK = 300
const MAX_CARDS = 200

type DeptCard = { 类: '部门'; 卡: string; 时间: string; 题: string; 说?: string; 行: RosterMove[]; /** 改完那一刻的版号和样子：都对得上才能撤（部门的记录坏了重建，版号会从头数）。 */ 版: number; 后: string; 前?: Dept[]; 撤了?: true; 没收轮?: true }
/** 卡上的一位：从总管写下来那刻起就按文件夹身份认，改名、同名重招都不会换成别人。因：说过「这次不删」的原因。 */
type Person = Omit<RosterPerson, '分身'> & { 身份: string; 留?: string; /** 找回来时要提醒的。 */ 提示?: string; /** 报了错、那会儿又看不清它还在不在：什么时候点的。看清了再写准。 */ 不明?: string; 因?: string; 原名?: string }
/** 在删：点了「删除」、正要挪的那几位（身份）。先记下再动手，中途关了重开照实核对。 */
type RemoveCard = { 类: '删除'; 卡: string; 时间: string; 态: '等' | '没删' | '换了' | '完'; 人: Person[]; 在删?: string[]; /** 什么时候点的。 */ 点于?: string }
/** 一位一张：各算各的，不会一位回来了、另一位算了混在一起说。 */
type BackCard = { 类: '找回'; 卡: string; 时间: string; 态: '等' | '没找' | '没回来' | '回来了'; 谁: Extract<RosterCard, { 类: '找回' }>['谁'] & { 身份: string; 留: string; 提示?: string; /** 上次看到时，资料在「删掉的员工」里的文件夹名。 */ 放在?: string } }
const UNSURE = '它回没回来这会儿看不清，等一下再点'
/** 这会儿认不准、画面旧了：先不动，卡也照旧，不记成没回来。 */
class NotYet extends Error {}
type Card = DeptCard | RemoveCard | BackCard
type Scan = ReturnType<KeptEmployees['scan']>
/**
 * 看一眼：人在不在名册、留底有谁、大家叫什么，各只读一次。一次点击、一次出卡从头到尾只认这一份，
 * 不然读到一半恢复了，前一句说没看见、后一句又看见了，两张卡说法就会相反。改过东西以后要重新看。
 */
interface Glance { where(p: Mark): '在' | '不在' | '看不清'; kept(): Scan; people(): Who[]; /** 名册那个位置读不出，留底里又没看见他：说不准，哪张卡都不能下结论。 */ unsure(p: Mark): boolean }
type Mark = { id: string; 身份: string }
/** 草稿说好了进哪个部门：按草稿文件夹的身份记，改名、入职挪走都还认得。id 空着的是到时候新建。 */
type Plan = { 部门: string; id?: string }
interface Saved { 卡: Card[]; 草稿: Record<string, Plan> }

export interface RosterDeps {
  place: Place
  departments: Departments
  kept: KeptEmployees
  chief: () => string | undefined
  list: () => EmployeeSummary[]
  /** 手上或后台有活就说是什么，没有是空的。 */
  busy: (id: string) => string | undefined
  clones: (id: string) => string[]
  remove: (id: string, clones: string[], who: { 身份: string; 名字: string }) => Promise<void>
  /** 同名的旧实例放掉，再把人放回来。 */
  release: (id: string) => void
  /** 他那一轮还开着、没被叫停：不在这时候写的一律不办。 */
  going: (id: string) => boolean
  changed: (roster: boolean) => void
  now: () => Date
}

interface Who { id: string; 名字: string; e: EmployeeSummary }
/** 这一轮说了要删的；因：说的时候在忙，已经答复「这次不删」。 */
type Asked = { id: string; 身份: string; 名字: string; 因?: string }
interface Turn { dir: string; 身份: string | undefined; boss: boolean; said: Said; 口令: string; timer: NodeJS.Timeout; asked: Map<string, Asked>; /** 说了要找回的，按留底编号。 */ back: Map<string, Kept>; cards: string[] }
const mark = (list: Dept[]) => crypto.createHash('sha256').update(JSON.stringify(list)).digest('hex').slice(0, 32)

/** 同名的怎么写才分得清。 */
const twins = (all: { 名字: string }[], name: string) => all.filter(p => p.名字 === name).length > 1

export class RosterDesk {
  private data?: Saved
  private turn?: Turn
  private doing = new Set<string>()
  private seq = 0
  private asked = new Map<string, { 到: number; 时间: string | undefined }>()

  constructor(private d: RosterDeps) {
    d.kept.hint = 身份 => this.load().卡.flatMap(c => c.类 === '删除' ? c.人 : []).findLast(p => p.身份 === 身份)?.id
  }

  /* ── 存 ── */
  private get file() { return path.join(this.d.place.state, FILE) }
  private everything(): Record<string, Saved> {
    let text: string
    try { text = fs.readFileSync(this.file, 'utf8') } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {}
      throw err
    }
    try {
      const o = JSON.parse(text) as Record<string, Saved>
      if (o && typeof o === 'object' && Object.values(o).every(x => Array.isArray(x?.卡) && !!x.草稿)) return o
    } catch { /* 内容坏了 */ }
    fs.renameSync(this.file, `${this.file}.坏了-${Date.now()}`)
    return {}
  }
  private load(): Saved {
    if (this.data) return this.data
    const data = this.everything()[rootKey(this.d.place)] ?? { 卡: [], 草稿: {} }
    for (const c of data.卡) if (c.类 === '部门') delete c.没收轮
    data.卡 = data.卡.filter(c => c.类 !== '找回' || !!c.谁) // 送审时出过几位一张的，认不得就不要了
    return this.data = data
  }
  private save() {
    const data = this.load()
    const now = this.d.departments.saved()
    if (now.存档 === '好') for (const c of data.卡) if (c.类 === '部门' && !this.fits(c, now)) delete c.前 // 撤不了的不留那份原样；一时读不出的不算
    if (data.卡.length > MAX_CARDS) data.卡 = this.trim(data.卡)
    atomicWrite(this.file, JSON.stringify({ ...this.everything(), [rootKey(this.d.place)]: data }, null, 2))
  }
  /** 太多了收掉最早的；还等老板点的、还能找回的、还能撤的一直留着；留底哪份一时看不清的，当还能找回。 */
  private trim(list: Card[]): Card[] {
    const { rows, 全 } = this.d.kept.scan()
    const kept = new Set(rows.map(k => k.留))
    let more = list.length - MAX_CARDS
    return list.filter(c => more <= 0 || (c.类 === '部门' ? !!c.前 && !c.撤了 : c.态 === '等' || (c.类 === '找回' ? c.态 === '没回来' && (!全 || kept.has(c.谁.留)) : !!c.在删 || c.人.some(p => p.留 && (p.态 === '删了' || p.态 === '重名') && (!全 || kept.has(p.留))))) || !more--)
  }
  /** 部门还是那次改完的样子。 */
  private fits(c: DeptCard, now = this.d.departments.saved()) { return !!c.前 && !c.撤了 && now.存档 === '好' && now.版 === c.版 && mark(now.部门) === c.后 }
  private newCard() { return { 卡: `${this.d.now().getTime().toString(36)}-${++this.seq}`, 时间: this.d.now().toISOString() } }

  /* ── 总管这一轮 ── */
  /** 一轮开始：清掉上一轮的，写好名册和这一轮的口令，盯着总管要办什么。不是老板当面说的也盯，照实退回，不让它干等。 */
  began(employee: string, dir: string, boss: boolean, 话 = ''): void {
    if (employee !== this.d.chief()) return
    this.stop()
    const timer = setInterval(() => this.look(), TICK)
    timer.unref()
    const 前 = readTail(dir, 256 * 1024).flatMap(e => (e.类 === '你' || e.类 === '员工') && !e.例行任务 && typeof e.内容 === 'string' ? [e] : [])
    if (前.at(-1)?.类 === '你') 前.pop() // 这一轮的这一句
    const turn: Turn = { dir, 身份: folderMark(dir), boss, said: { 话, 前: 前.slice(-6).map(e => e.内容 as string) }, 口令: crypto.randomBytes(4).toString('hex'), timer, asked: new Map(), back: new Map(), cards: [] }
    this.turn = turn
    try { clearAsks(dir) } catch (err) { console.error(`[crewdeck] 总管上一轮要办的没清掉，没有这一轮的口令不会办：${(err as Error).message}`) }
    try { this.writeRoster(turn) } catch (err) { console.error(`[crewdeck] 总管的名册没写成：${(err as Error).message}`) }
  }
  private stop() {
    if (this.turn) clearInterval(this.turn.timer)
    this.turn = undefined
  }

  /** 收轮：最后再看一遍；删除卡、找回卡这时才出。老板叫停的、出错的、这一轮没开成的不出卡，也不再看。 */
  ended(employee: string, normal: boolean): void {
    const turn = this.turn
    if (!turn || employee !== this.d.chief()) return
    if (normal) this.look(true)
    this.stop()
    const 时间 = this.d.now().toISOString()
    const data = this.load()
    for (const c of data.卡) if (turn.cards.includes(c.卡) && c.类 === '部门') { c.时间 = 时间; delete c.没收轮 }
    const asked = normal ? [...turn.asked.values()] : []
    const back = normal ? [...turn.back.values()] : []
    if (asked.some(a => !a.因)) this.ask(asked)
    for (const k of back) this.askBack(k)
    if (turn.cards.length || asked.length || back.length) {
      this.keepCards()
      this.d.changed(false)
    }
  }

  private look(last = false): void {
    const turn = this.turn
    if (!turn || (!last && !this.d.going(this.d.chief() ?? ''))) return
    try {
      if (folderMark(turn.dir) !== turn.身份) return this.stop() // 总管的文件夹换了人：这一轮的都不算
      for (const { file, ask, 口令, error } of takeAsks(turn.dir)) {
        let reply: Record<string, unknown>
        try {
          if (error || !ask) throw new Error(error)
          if (!turn.boss) throw new Error('这一轮不是老板当面说的，不能办。老板在对话里说了再办')
          if (口令 !== turn.口令) throw new Error(`口令对不上，没办。重新读一遍 ${ROSTER_FILE}，把里面这一轮的「口令」抄进来再写一份`)
          const why = notAsked(ask, this.known(ask), turn.said, this.office()) // 名字对不上、对上几位的先说这个
          if (why) throw new Error(why)
          reply = { 办成: true, ...this.handle(ask, turn) }
        } catch (err) {
          reply = { 办成: false, 原因: (err as Error).message }
        }
        writeDesk(turn.dir, `${REPLIES}/${file}`, reply)
        if (reply.办成) this.writeRoster(turn)
      }
    } catch (err) {
      console.error(`[crewdeck] 总管要办的事没看成：${(err as Error).message}`)
    }
  }
  private known(ask: Ask): Who[] {
    const people = this.people()
    if (ask.操作 === '分部门') return ask.改.map(x => this.find(x.谁, people))
    if (ask.操作 === '删除') return ask.谁.map(n => this.find(n, people))
    if (ask.操作 === '找回') this.wanted(ask.谁)
    else if (ask.操作 === '改部门名' || ask.操作 === '删部门') this.dept(ask.部门)
    return []
  }
  private office(): Office { return { 员工: this.people(), 部门: this.d.departments.read().部门.map(d => d.名字) } }

  private writeRoster({ dir, 口令, boss }: Turn): void {
    const { 部门 } = this.d.departments.read()
    const home = (id: string) => 部门.find(d => d.名单.some(p => p.员工 === id))?.名字 ?? ''
    const people = this.people()
    let 删掉的: unknown
    try {
      删掉的 = this.d.kept.list().map(k => ({ 编号: k.留, 名字: k.名字, 管什么: k.头衔, 删于: k.删于, 资料在: path.join(rootDirs(this.d.place.root).kept, k.放在) }))
    } catch (err) { 删掉的 = (err as Error).message }
    writeDesk(dir, ROSTER_FILE, {
      更新于: this.d.now().toISOString(),
      口令: boss ? 口令 : '这一轮不是老板当面说的，没有口令，办不了',
      部门: 部门.map(d => d.名字),
      员工: people.map(({ id, 名字, e }) => ({
        名字, ...(名字 === id ? {} : { 文件夹: id }), ...(twins(people, 名字) ? { 写法: full({ id, 名字 }) } : {}), 管什么: e.头衔, 部门: home(id) || '没分部门', 上次找它: this.lastAsked(id) ?? '还没找过',
        ...(this.d.busy(id) ? { 在忙: this.d.busy(id) } : {})
      })),
      删掉的
    })
  }

  private people(): Who[] {
    return this.d.list().filter(e => !e.总管 && !e.分身).map(e => ({ id: e.id, 名字: e.名字, e }))
  }

  /** 老板上次找它说话是哪天（自动的例行、盯盘不算）。先只看末尾一小段，没有再往前；看过的记着，免得每轮都读几十兆。 */
  private lastAsked(id: string): string | undefined {
    const at = (() => { try {
      const dir = employeeDirOf(this.d.place, id), key = `${id} ${folderMark(dir)}`
      const old = this.asked.get(key)
      for (const size of [64 * 1024, 2 * 1024 * 1024, Infinity]) {
        const list = readTail(dir, size)
        const hit = list.findLast(e => e.类 === '你' && !e.例行任务)?.时间
        const from = list[0]?.序号 ?? Infinity
        if (!hit && from > 1 && !(old && from <= old.到 + 1) && size !== Infinity) continue
        const value = hit ?? old?.时间
        if (list.length) this.asked.set(key, { 到: list.at(-1)!.序号, 时间: value })
        return value
      }
      return undefined
    } catch { return undefined } })() // 设置有问题、打不开的：当没找过，不连累整份名册
    if (!at) return undefined
    return this.day(at)
  }
  private day(at: string): string {
    const t = new Date(at)
    const old = this.d.now().getTime() - t.getTime() > 180 * 86400_000 // 半年以前的才写年份
    return `${old ? `${t.getFullYear()} 年 ` : ''}${t.getMonth() + 1} 月 ${t.getDate()} 日`
  }

  private find(name: string, all = this.people()): Who {
    const hit = all.filter(p => p.名字 === name || full(p) === name)
    const one = hit.length === 1 ? hit[0] : hit.length ? undefined : all.find(p => p.id === name)
    if (one) return one
    if (name === '总管' || name === this.d.chief()) throw new Error('总管自己不能分部门，也不能删')
    if (hit.length) throw new Error(`叫「${name}」的有 ${hit.length} 位，先问老板是哪位，再照这样写：${hit.map(full).join('、')}`)
    const like = all.filter(p => p.名字.includes(name) || name.includes(p.名字)).map(p => p.名字)
    throw new Error(`没有叫「${name}」的员工${like.length ? `，像的有：${like.join('、')}。先问老板是哪位` : ''}`)
  }
  private person(id: string): DeptPerson {
    const 身份 = folderMark(path.join(rootDirs(this.d.place.root).employees, id))
    if (!身份) throw new Error('它的文件夹这会儿读不出')
    return { 员工: id, 身份 }
  }
  private dept(name: string): Dept {
    const { 存档, 部门 } = this.d.departments.read()
    if (存档 !== '好') throw new Error('部门的记录这会儿读不出来，没改成')
    const d = 部门.find(x => deptKey(x.名字) === deptKey(name))
    if (!d) throw new Error(`没有叫「${name}」的部门，现在有：${部门.map(x => x.名字).join('、') || '还没分过'}`)
    return d
  }

  private handle(ask: Ask, turn: Turn): Record<string, unknown> {
    switch (ask.操作) {
      case '分部门': return this.move(ask.改, turn)
      case '建部门': {
        const names = [...new Set(ask.部门.map(n => n.trim()))]
        return this.deptCard(turn, { 题: names.length === 1 ? `建了部门「${names[0]}」` : `建了 ${names.length} 个部门`, 说: names.length === 1 ? '里面还没有人' : `${names.map(n => `「${n}」`).join('')}，里面还没有人`, 行: [] },
          () => this.d.departments.act({ 做: '放', 人: [], 新: names }))
      }
      case '改部门名': {
        const d = this.dept(ask.部门)
        return this.deptCard(turn, { 题: `${d.名字} → ${ask.改成}`, 说: `部门改了名，里面 ${d.名单.length} 位都还在`, 行: [] },
          () => this.d.departments.act({ 做: '改', id: d.id, 名字: ask.改成, 原名: d.名字, 加: [], 减: [], 该有: [...d.名单, ...(d.缺 ?? [])] }))
      }
      case '删部门': {
        const d = this.dept(ask.部门)
        return this.deptCard(turn, { 题: `删掉了部门「${d.名字}」`, 说: d.名单.length ? `里面 ${d.名单.length} 位都还在，先放在「没分部门」` : '里面没有人', 行: [] },
          () => this.d.departments.act({ 做: '删', id: d.id, 原名: d.名字, 名单: d.名单 }))
      }
      case '删除': {
        const people = this.people()
        const who = [...new Map(ask.谁.map(n => this.find(n, people)).map(p => [p.id, p])).values()]
          .map((p): Asked => { const { 身份 } = this.person(p.id), 因 = turn.asked.get(身份)?.因 ?? this.d.busy(p.id); return { id: p.id, 身份, 名字: p.名字, ...(因 ? { 因 } : {}) } })
        const say = (p: Asked) => twins(people, p.名字) ? full(p) : p.名字
        const busy = who.filter(p => p.因)
        const 先不删 = busy.length ? { 在忙先不删: busy.map(p => ({ 名字: say(p), 为什么: p.因 })) } : {}
        for (const p of who) turn.asked.set(p.身份, p) // 这一轮答复过「这次不删」的，再写一遍也不放进来
        if (busy.length === who.length) return { 办成: false, ...先不删, 怎么说: '都在忙，现在不能删，所以不出卡。等做完，或者老板停掉，再说一声' }
        return { 这一轮说完出卡: who.filter(p => !p.因).map(say), ...先不删, 怎么说: '还没删。你说完会出一张卡，老板点了「删除」才删' }
      }
      case '找回': {
        const rows = this.wanted(ask.谁)
        for (const k of rows) turn.back.set(k.留, k)
        return { 这一轮说完出卡: rows.map(k => k.名字), 怎么说: '还没回来。你说完会出卡，一位一张，老板点了「找回来」才回来' }
      }
      case '招人放部门': return this.plan(ask.草稿, ask.部门)
    }
  }

  /* ── 分部门 ── */
  private move(list: { 谁: string; 到: string }[], turn: Turn) {
    const people = this.people()
    const { 存档, 部门 } = this.d.departments.read()
    if (存档 === '读不出') throw new Error('部门的记录这会儿读不出来，没改成')
    const seen = new Set<string>()
    const rows = list.map(({ 谁, 到 }) => {
      const p = this.find(谁, people)
      if (seen.has(p.id)) throw new Error(`「${p.名字}」写了两次，只能放一个部门`)
      seen.add(p.id)
      const who = this.person(p.id)
      const to = deptKey(到) === deptKey('没分部门') ? '' : 到
      const now = 部门.find(d => deptKey(d.名字) === deptKey(to))
      return { who, 名字: p.名字, 原: 部门.find(d => d.名单.some(x => samePerson(x, who)))?.名字 ?? '', 到: now?.名字 ?? to, ...(to && !now ? { 新建: true as const } : {}) }
    })
    const real = rows.filter(r => r.原 !== r.到)
    if (!real.length) return { 说明: '本来就在那儿，没有要改的' }
    const 行 = real.map(({ who: _, ...r }) => r)
    return this.deptCard(turn, { 题: real.length === 1 ? `${行[0]!.名字} → ${行[0]!.到 || '没分部门'}` : `${real.length} 位换了部门`, 行 },
      () => this.d.departments.act({ 做: '放', 人: real.map(r => ({ ...r.who, 到: r.到 })) }))
  }

  private deptCard(turn: Turn, card: Pick<DeptCard, '题' | '说' | '行'>, act: () => ReturnType<Departments['act']>) {
    const reply = act()
    if (reply.没成) throw new Error(reply.没成)
    if (!reply.写了) return { 说明: '本来就是这样，没有要改的' }
    const last = this.d.departments.last! // 就是刚才那一次写的
    const c: DeptCard = { ...this.newCard(), 类: '部门', ...card, 版: last.版, 后: mark(last.后), 前: last.前, 没收轮: true }
    this.load().卡.push(c)
    turn.cards.push(c.卡)
    this.keepCards()
    this.d.changed(true)
    return { 做了: card.行.length ? card.行.map(r => `${r.名字}：${r.原 || '没分部门'} → ${r.到 || '没分部门'}${r.新建 ? '（新建的部门）' : ''}`) : [card.题, card.说], 说明: '对话里会出一张卡，老板点「撤销」能全部回去' }
  }

  /** 已经办了的事，卡没存上也不能当没办：先照内存里的出，说一声。 */
  private keepCards() {
    try { this.save() } catch (err) { console.error(`[crewdeck] 管员工的卡没存上：${(err as Error).message}`) }
  }

  /* ── 招人时说好的部门 ── */
  private draftKey(id: string): string | undefined {
    for (const name of [id, `.做-${id}`]) {
      const mark = folderMark(path.join(draftsDir(this.d.place.root), name))
      if (mark) return mark
    }
    return undefined
  }
  private plan(draft: string, dept: string) {
    const key = this.draftKey(draft)
    if (!key) throw new Error(`桌面上没有「${draft}」这份草稿，先起草好再写`)
    const { 存档, 部门 } = this.d.departments.read()
    if (存档 === '读不出') throw new Error('部门的记录这会儿读不出来，没记下')
    const d = 部门.find(x => deptKey(x.名字) === deptKey(dept))
    const bad = d ? '' : deptNameProblem(dept, [])
    if (bad) throw new Error(`「${dept}」做不了部门名：${bad}。跟老板换一个再写`)
    this.load().草稿[key] = { 部门: d?.名字 ?? dept, ...(d ? { id: d.id } : {}) }
    this.save()
    this.d.changed(false)
    return { 入职后进: d?.名字 ?? `${dept}（到时候新建）` }
  }
  withDept<T extends DraftSummary>(drafts: T[]): T[] {
    const plans = this.load().草稿
    if (!Object.keys(plans).length) return drafts
    const { 部门 } = this.d.departments.read()
    return drafts.map(d => {
      const p = plans[this.draftKey(d.id) ?? '']
      return p ? { ...d, 部门: this.planned(p, 部门)?.名字 ?? p.部门 } : d
    })
  }
  /** 说好的那个部门这会儿是哪个：改过名照编号认，删了又建了同名的也算。 */
  private planned(p: Plan, list: Dept[]) { return list.find(x => x.id === p.id) ?? list.find(x => deptKey(x.名字) === deptKey(p.部门)) }
  /** 入职了：放进说好的部门。那时部门已经没了就不放，卡上说一声；放不进去不影响入职。 */
  hired(id: string): void {
    try {
      const who = this.person(id)
      const data = this.load()
      const p = data.草稿[who.身份]
      if (!p) return
      delete data.草稿[who.身份]
      const { 存档, 部门 } = this.d.departments.read()
      const d = this.planned(p, 部门)
      const gone = !!p.id && !d && 存档 === '好'
      const reply = gone || 存档 !== '好' ? undefined : this.d.departments.act({ 做: '放', 人: [{ ...who, 到: d?.名字 ?? p.部门 }] })
      const ok = !!reply && !reply.没成
      noteHiredDept(this.d.place, id, d?.名字 ?? p.部门, ok ? undefined : gone ? '没了' : '没放成')
      if (reply?.写了) this.carry(who)
      this.keepCards()
    } catch (err) {
      console.error(`[crewdeck] ${id} 入职后没放进部门：${(err as Error).message}`)
    }
  }
  /** 招人不算部门变过：还能撤销的那张，原样里补上新来的这位，撤销时他留在原地。原样里有同名部门的（改名、删掉后又建的）就跟它合一个。 */
  private carry(who: DeptPerson) {
    const { 版, 前, 后: 部门 } = this.d.departments.last!
    const c = this.load().卡.find((x): x is DeptCard => x.类 === '部门' && this.fits(x, { 存档: '好', 版: 版 - 1, 部门: 前 }))
    const home = 部门.find(d => d.名单.some(p => samePerson(p, who)))
    if (!c?.前 || !home) return
    const old = c.前.find(d => d.id === home.id) ?? c.前.find(d => deptKey(d.名字) === deptKey(home.名字))
    if (old) old.名单.push(who)
    else c.前.push({ id: home.id, 名字: home.名字, 名单: [who] })
    c.版 = 版
    c.后 = mark(部门)
  }

  /* ── 找回来 ── */
  /** 一位一张。还没点的那位又说了一遍：挪到最下面，不多出一张。 */
  private askBack(k: Kept) {
    const data = this.load()
    data.卡 = data.卡.filter(c => c.类 !== '找回' || c.态 !== '等' || c.谁.留 !== k.留)
    data.卡.push({ ...this.newCard(), 类: '找回', 态: '等', 谁: { id: k.id, 留: k.留, 放在: k.放在, 身份: k.身份, 名字: k.名字, ...(k.外形 ? { 外形: k.外形 } : {}), 小字: `${this.day(k.删于)}删的` } })
  }
  private recall(p: Mark & { 留?: string }, see: Glance, 放在?: string) {
    if (see.unsure(p)) throw new NotYet(UNSURE)
    const { rows, 全 } = see.kept(), k = rows.find(x => x.留 === p.留)
    if (k && 放在 && k.放在 !== 放在) throw new Moved()
    if (!k) throw new Error(全 ? '它的资料不在「删掉的员工」里了' : '「删掉的员工」这会儿读不全，等一下再点')
    this.back(k)
  }
  private actBack(c: BackCard, a: RosterAct, see: Glance): RosterCard[] {
    if (a.做 === '算了' && c.态 === '等') {
      if (see.unsure(c.谁)) throw new NotYet(UNSURE) // 记成没找回以后就不再核对了
      c.态 = '没找'
      this.save()
    } else if (a.做 === '找回' && (c.态 === '等' || c.态 === '没回来')) {
      try { this.recall(c.谁, see, a.放在) } catch (err) {
        if (err instanceof NotYet || err instanceof Moved) throw err
        c.态 = '没回来'
        c.谁.原因 = (err as Error).message
        this.keepCards()
      }
    } else throw new Error('这张卡已经点过了')
    this.d.changed(false)
    return this.cards()
  }
  /** 挪完没来得及记就关了：照实写上。资料换了位置的，记下新位置。 */
  private settleBack(c: BackCard, see: Glance): boolean {
    if (c.态 !== '等' && c.态 !== '没回来') return false
    if (see.where(c.谁) === '在') {
      this.cameBack(c, c.谁.id)
      return true
    }
    const 放在 = see.kept().rows.find(k => k.留 === c.谁.留)?.放在
    if (!放在 || 放在 === c.谁.放在) return false
    c.谁.放在 = 放在
    return true
  }
  private cameBack(c: BackCard, id: string, more?: string) {
    c.态 = '回来了'
    c.谁.id = id // 备份读不出时名字是猜的，以真放回的那个文件夹为准
    if (more) c.谁.提示 = more
    delete c.谁.原因
  }
  /** 说的是删掉的哪几位；对不上、对上几位的报错说清。 */
  private wanted(names: string[]): Kept[] {
    const { rows: kept, 全 } = this.d.kept.look()
    return [...new Set(names)].map(n => {
      const hit = kept.filter(k => k.留 === n || k.名字 === n || k.id === n)
      if (!全 && hit[0]?.留 !== n) throw new Error(`「删掉的员工」里有资料这会儿看不清，说不准「${n}」是哪位，先没动。告诉老板等一下再找`)
      if (hit.length === 1) return hit[0]!
      if (hit.length) throw new Error(`删掉过 ${hit.length} 位「${n}」（${hit.map(k => `${k.删于.slice(0, 10)} 删的，编号 ${k.留}`).join('；')}），先问老板要哪位，再写编号`)
      if (this.people().some(p => p.名字 === n || p.id === n)) throw new Error(`「${n}」就在名册里，没删过`)
      throw new Error(`没有删掉过「${n}」。删掉的有：${kept.map(k => k.名字).join('、') || '还没有'}`)
    })
  }
  private back(k: Kept): void {
    const { id, 提示 } = this.d.kept.restore(k.留, this.d.list(), () => this.d.release(k.id), k.放在)
    for (const c of this.load().卡) {
      if (c.类 === '删除') for (const p of c.人) if (p.留 === k.留 && p.态 !== '回来了') {
        p.id = id
        this.returned(p, 提示)
      }
      if (c.类 === '找回' && c.谁.留 === k.留 && (c.态 === '等' || c.态 === '没回来')) this.cameBack(c, id, 提示)
    }
    this.keepCards()
    this.d.changed(true)
  }
  private returned(p: Person, more?: string) {
    Object.assign(p, { 态: '回来了', 留: this.d.kept.idOf(p.身份), ...(more ? { 提示: more } : {}) })
    delete p.不明
  }
  /** 回来以后在哪个部门：每次照现在的写，那会儿读不出的，读得出了自己就对了。 */
  private backText(p: { id: string; 身份: string; 提示?: string }, { 存档, 部门 }: ReturnType<Departments['saved']>) {
    const home = 部门.find(d => d.名单.some(x => samePerson(x, { 员工: p.id, 身份: p.身份 })))?.名字, more = p.提示
    return `${home ? `回来了，在「${home}」` : 存档 === '好' ? '回来了，没分部门' : '回来了，在哪个部门这会儿看不清'}${more ? `。${more}` : ''}`
  }
  /** 卡上写着回来了的，只有这会儿认准那个文件夹还是他，才给「去找它」：他后来又删了、看不清的时候，都可能找到占了位置的别人。 */
  private left(p: Mark, see: Glance) {
    if (see.where(p) === '在') return undefined
    return { 态: '走了' as const, 小字: see.unsure(p) ? '找回来过，现在还在不在这会儿看不清' : see.kept().rows.some(k => k.身份 === p.身份) ? '找回来过，后来又删了' : '找回来过，现在不在名册里了' }
  }

  /* ── 删除卡 ── */
  /** 同时只有一张没点的：又说了一批，旧的那几位并进新卡。 */
  private ask(asked: Asked[]) {
    const last = this.pending()
    const old = last && !this.doing.has(last.卡) ? last : undefined
    const all = new Map<string, Asked>([...(old?.人 ?? []), ...asked].map(p => [p.身份, p])) // 又说了一遍的照新说的
    const people = this.people()
    const 人 = [...all.values()].flatMap((a): Person[] => {
      if (this.where(a) === '不在') return []
      const e = people.find(x => x.id === a.id)
      const was = old?.人.find(p => p.身份 === a.身份)
      const 因 = a.因 ?? this.d.busy(a.id) // 说过这次不删的，这会儿闲下来了也不自己放进来
      const 外形 = e?.e.外形 ?? was?.外形
      return [{ id: a.id, 身份: a.身份, 名字: a.名字, ...(was?.原名 ? { 原名: was.原名 } : {}), ...(外形 ? { 外形 } : {}), 态: 因 ? '忙' : '等', ...(因 ? { 因 } : {}), 小字: 因 ? `这次不删：${因}，做完才能删` : this.about(a.id) }]
    })
    if (!人.some(p => p.态 === '等')) return
    if (old) old.态 = '换了'
    人.sort((a, b) => Number(a.态 === '忙') - Number(b.态 === '忙'))
    this.load().卡.push({ ...this.newCard(), 类: '删除', 态: '等', 人 })
  }
  private about(id: string): string {
    const last = this.lastAsked(id)
    const raw = (() => { try { return (JSON.parse(fs.readFileSync(path.join(employeeDirOf(this.d.place, id), '员工.json'), 'utf8')) as { 工作目录?: string }).工作目录 } catch { return undefined } })()
    const own = raw && !raw.startsWith('{根}/') && fs.existsSync(resolveWorkDir(raw, this.d.place.root) ?? '')
    return [last ? `上次找它：${last}` : '还没找过它', own ? '你给它的桌面文件夹不动' : ''].filter(Boolean).join(' · ')
  }
  private pending(): RemoveCard | undefined {
    return this.load().卡.findLast((c): c is RemoveCard => c.类 === '删除' && c.态 === '等')
  }
  /** 那位还在不在名册里。整个员工文件夹一时读不出（没权限、硬盘没接上）是「看不清」，不当成没了。 */
  private where(p: Mark): '在' | '不在' | '看不清' {
    const base = rootDirs(this.d.place.root).employees
    const now = folderMark(path.join(base, p.id))
    if (now) return now === p.身份 ? '在' : '不在'
    try { return fs.readdirSync(base).includes(p.id) && !!fs.lstatSync(path.join(base, p.id)) ? '看不清' : '不在' } catch { return '看不清' }
  }

  private glance(): Glance {
    const once = <T>(f: () => T) => { let v: { x: T } | undefined; return () => (v ??= { x: f() }).x }
    const kept = once(() => this.d.kept.scan()), at = new Map<string, ReturnType<RosterDesk['where']>>()
    const where = (p: Mark) => {
      const key = `${p.id}\n${p.身份}`
      if (!at.has(key)) at.set(key, this.where(p))
      return at.get(key)!
    }
    return { where, kept, people: once(() => this.people()), unsure: p => where(p) === '看不清' && !kept().rows.some(k => k.身份 === p.身份) }
  }

  /** 左边「等你的」：没点的删除卡、找回卡各挂一行（几张找回卡合成一行），点完就没了。 */
  sidebar(id: string): SidebarAction[] {
    if (id !== this.d.chief()) return []
    const cards = this.cards().filter(c => c.类 !== '部门' && c.态 === '等')
    return (['删除', '找回'] as const).flatMap(label => {
      const list = cards.filter(c => c.类 === label)
      const people = list.flatMap((c): Parameters<typeof askText>[0] => c.类 === '删除' ? c.人 : c.类 === '找回' ? [{ 名字: c.谁.名字, 态: '等' }] : [])
      return list.length ? [{ label, text: askText(people), at: Date.parse(list[0]!.时间), seq: ROSTER_SEQ[label] }] : []
    })
  }

  /** 开着、或者上次没写完的删除卡，照这会儿的实情理一遍。 */
  private settle(c: RemoveCard, { where, kept, people }: Glance): boolean {
    if (this.doing.has(c.卡)) return false
    const before = JSON.stringify(c)
    if (c.在删) { // 点了「删除」，没记完 Crewdeck 就关了：挪走了的写删了，没挪的写没删
      const 点于 = c.点于 ?? c.时间
      for (const p of c.人) if (p.态 === '等' || p.态 === '忙' || (p.态 === '没删' && c.在删.includes(p.身份))) {
        // 一位一位看：认不准的单独记着，不耽误别人，整张也不再开着让人重点
        Object.assign(p, { 态: '没删', 小字: '没删：Crewdeck 中途关了，要删就点「再试」', 不明: 点于 })
      }
      c.态 = '完'
      delete c.在删
    }
    if (c.态 === '等' && c.人.some(p => where(p) === '不在')) { // 自己在资料里已经删掉的、换了人的去掉；一位都不剩就收掉
      const left = c.人.filter(p => where(p) !== '不在')
      if (left.some(p => p.态 === '等')) c.人 = left
      else c.态 = '没删'
    }
    if (c.态 === '等' || c.态 === '完') for (const p of c.人) {
      if (p.态 === '等' || p.态 === '忙' || p.态 === '没删') {
        const now = where(p) === '在' && people().find(x => x.id === p.id)?.名字
        if (now && now !== p.名字) Object.assign(p, { 原名: p.原名 ?? p.名字, 名字: now })
        const { 不明 } = p
        if (!不明) continue
        const here = where(p) === '在', k = here ? undefined : kept().rows.find(x => x.身份 === p.身份)
        if (!here && !k) continue
        // 人在：后来出过它的找回卡，说明那次真挪走了，是找回来的；不能当成没删成、再删一次
        if (k) Object.assign(p, { 态: '删了', 小字: '资料留着', 留: k.留 })
        else if (this.load().卡.some(x => x.类 === '找回' && x.谁.身份 === p.身份 && x.时间 >= 不明)) this.returned(p)
        else if (!p.小字.includes('中途关了')) p.小字 = '没删成，它还在原来的地方，照样能用'
        delete p.不明
      } else if ((p.态 === '删了' || p.态 === '重名') && p.留 && where(p) === '在') this.returned(p) // 找回来了，没来得及记
    }
    return JSON.stringify(c) !== before
  }

  /** 给窗口的卡。 */
  cards(see = this.glance()): RosterCard[] {
    const data = this.load()
    const { kept, people } = see
    let dirty = false
    for (const c of data.卡) if (c.类 !== '部门') dirty = (c.类 === '找回' ? this.settleBack(c, see) : this.settle(c, see)) || dirty
    if (dirty) this.keepCards()
    const now = this.d.departments.saved()
    /** 整份数据从备份恢复、搬过家以后，文件夹身份都变了：旧卡说的是哪份资料认不出来，不给按钮，也不凭同名认人。 */
    const adrift = (p: Mark, 留?: string) => see.where(p) === '不在' && kept().全 && !kept().rows.some(k => k.留 === 留)
    const ADRIFT = '资料对不上号了，回没回来认不准。要找回就跟总管说'
    return data.卡.flatMap((c): RosterCard[] => {
      if (c.类 === '部门') return c.没收轮 ? [] : [{ 卡: c.卡, 时间: c.时间, 类: '部门', 题: c.题, ...(c.说 ? { 说: c.说 } : {}), 行: c.行, 态: c.撤了 ? '撤了' : this.fits(c, now) ? '能撤' : '撤不了' }]
      if (c.类 === '找回') {
        const { 身份: _, 留, 放在, 提示: __, ...who } = c.谁
        const card = (态: typeof c.态 | '走了' | '看不清', more: object = {}): RosterCard[] => [{ 卡: c.卡, 时间: c.时间, 类: '找回', 态, 谁: { ...who, ...more } }]
        if (c.态 === '没找') return card(c.态)
        if (c.态 === '回来了') {
          const gone = this.left(c.谁, see)
          return card(gone?.态 ?? c.态, { 小字: gone?.小字 ?? this.backText(c.谁, now) })
        }
        if (see.unsure(c.谁)) return card(c.态 === '等' ? '等' : '看不清', { 原因: '它回没回来，这会儿看不清' })
        if (adrift(c.谁, 留)) return card('看不清', { 原因: ADRIFT })
        if (!放在 || (kept().全 && !twins(kept().rows, who.名字))) return card(c.态) // 看不全、说不准有没有同名的，也写上资料在哪
        return card(c.态, { 放在, 小字: `${who.小字} · ${kept().rows.some(k => k.留 === 留) ? '' : '上次看到时，'}资料在「${放在}」` })
      }
      return [{ 卡: c.卡, 时间: c.时间, 类: '删除', 态: this.doing.has(c.卡) ? '删着' : c.态, 人: c.人.map(({ 身份, 留, 因: __, 原名, 提示, 不明, ...p }) => {
        const who = { id: p.id, 身份, ...(提示 ? { 提示 } : {}) }
        if (p.态 === '回来了') return { ...p, 分身: [], 小字: this.backText(who, now), ...this.left(who, see) }
        if (不明) return { ...p, 分身: [], 态: '看不清', 小字: '在不在，这会儿看不清' }
        if ((p.态 === '删了' || p.态 === '重名') && see.unsure(who)) return { ...p, 分身: [], 态: '看不清', 小字: '回没回来，这会儿看不清' }
        if ((p.态 === '删了' || p.态 === '重名') && adrift(who, 留)) return { ...p, 分身: [], 态: '看不清', 小字: ADRIFT }
        const open = p.态 === '等' || p.态 === '没删'
        const 分身 = open ? this.d.clones(p.id) : []
        const same = c.人.some(x => x.身份 !== 身份 && x.名字 === p.名字) || (c.态 === '等' && people().some(x => x.id !== p.id && x.名字 === p.名字))
        return { ...p, 分身, 小字: [same ? `文件夹叫「${p.id}」` : '', 原名 && open ? `原来叫「${原名}」` : '', p.小字, 分身.length ? `还有 ${分身.length} 个分身，会一起关掉` : ''].filter(Boolean).join(' · ') }
      }) }]
    })
  }

  async act(a: RosterAct): Promise<RosterCard[]> {
    const c = this.load().卡.find(x => x.卡 === a.卡)
    if (!c) throw new Error('这张卡找不到了')
    if (c.类 === '部门') {
      if (a.做 !== '撤销' || !c.前 || !this.fits(c)) throw new Error('后来又改过，撤销不了')
      const reply = this.d.departments.act({ 做: '还原', 版: c.版, 部门: c.前 })
      if (reply.没成) throw new Error(reply.没成)
      c.撤了 = true
      this.keepCards()
      this.d.changed(true)
      return this.cards()
    }
    const see = this.glance()
    if (c.类 === '找回' || a.做 === '算了' || a.做 === '找回' || c.在删) this.cards(see) // 在别处已经删了、回来了的，上次没记完的，先理清；点「删除」时少了谁要照实写，不先去掉
    if (c.类 === '找回') return this.actBack(c, a, see)
    if (this.doing.has(c.卡)) throw new Error('正在删，等一下')
    if (a.做 === '算了' || a.做 === '去掉' || a.做 === '删除') {
      if (c.态 !== '等') throw new Error('这张卡已经点过了')
      if (a.做 === '算了') c.态 = '没删'
      else if (a.做 === '去掉') {
        if (c.人.filter(p => p.态 === '等').length < 2) throw new Error('只剩这一位了，不删就点「算了」')
        c.人 = c.人.filter(p => p.id !== a.谁)
      } else return this.removeAll(c, a.人)
      this.save()
      this.d.changed(false)
      return this.cards()
    }
    const p = c.人.find(x => x.id === (a as { 谁: string }).谁)
    if (!p) throw new Error('卡上没有这一位')
    if (a.做 === '再试' && p.态 === '没删' && !p.不明) return this.removeAll(c, [{ id: p.id, 名字: a.名字, 分身: a.分身 }], [p])
    if (a.做 === '找回' && p.留 && (p.态 === '删了' || p.态 === '重名')) {
      try { this.recall(p, see) } catch (err) { // 有同名的写在那一行，别的不成抛错
        if (!(err instanceof SameName)) throw err
        Object.assign(p, { 态: '重名', 小字: err.message })
        this.keepCards()
        this.d.changed(false)
      }
      return this.cards()
    }
    throw new Error('这张卡刚变过，看一下现在的再点')
  }

  /** 点下去再核对一遍：忙着的、换了人改了名的、分身多了的都不删，别的照删；删一位记一位。 */
  private async removeAll(c: RemoveCard, asked: { id: string; 名字: string; 分身: string[] }[], only?: Person[]): Promise<RosterCard[]> {
    const no = (p: Person, 小字: string) => Object.assign(p, { 态: '没删', 小字: `没删：${小字}` })
    this.doing.add(c.卡)
    c.在删 = (only ?? c.人).map(p => p.身份)
    c.点于 = this.d.now().toISOString()
    try { this.save() } catch (err) { // 记不下点了谁，中途关了就说不清：先不动手
      delete c.在删
      this.doing.delete(c.卡)
      throw new Error(`没删：这张卡存不上（${(err as Error).message}），他们都还在`)
    }
    this.d.changed(false)
    try {
      for (const p of only ?? c.人) {
        const say = asked.find(x => x.id === p.id)
        const why = this.d.busy(p.id)
        const here = this.where(p)
        const name = this.people().find(x => x.id === p.id)?.名字 ?? p.名字 // 前面几位关大脑要等一会儿，轮到谁就看谁现在叫什么
        if (here !== '在') no(p, here === '不在' ? '它已经不在名册里，或者换了人' : '它的文件夹这会儿读不出，等一下再点「再试」')
        else if (p.态 === '忙' || why) no(p, why ? `${why}，等它做完再点「再试」` : '刚才它在忙。现在能删了，要删就点「再试」')
        else if (!say) no(p, '卡刚变过，要删就点「再试」')
        else if (say.名字 !== name) no(p, '它刚改了名，看清是不是它，要删就点「再试」')
        else try {
          await this.d.remove(p.id, say.分身, { 身份: p.身份, 名字: name })
          Object.assign(p, { 态: '删了', 小字: '资料留着', 留: this.d.kept.idOf(p.身份) })
        } catch (err) {
          const now = this.glance(), at = now.where(p), k = now.kept().rows.find(x => x.身份 === p.身份)
          if (k) Object.assign(p, { 态: '删了', 小字: '资料留着', 留: k.留 }) // 已经挪走了，只是后面哪一步报了错
          else Object.assign(p, { 态: '没删', 小字: `没删成：${(err as Error).message}${at === '在' ? '。它还在原来的地方，照样能用' : ''}`, ...(now.unsure(p) || (at === '不在' && !now.kept().全) ? { 不明: this.d.now().toISOString() } : {}) })
        }
        delete p.因
        this.keepCards()
      }
      c.态 = '完'
      delete c.在删
    } finally {
      this.doing.delete(c.卡)
      this.keepCards()
      this.d.changed(true)
    }
    return this.cards()
  }
}
