import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { folderMark } from '../brains/current'
import { redact } from '../conversation/redact'
import { readInside, safePath } from '../employees/writer'
import { employeeDirOf, rootDirs, rootKey, type Place } from '../paths'
import type { WatchItem, WatchView } from '../../shared/watch'
import { judge, type Hit, type LineState } from './judge'
import { parseWatch, WATCH_FILE, withoutLine, type Line, type WatchFile } from './lines'
import { baseOf, closes, holes, isOpen, needsDays, nextOpen, stillMissing, tradeDay, type Days, type Hole, type Market, type Quote, type Range } from './market'
import { closeDay, hm, markOf, titleOf, wakeText, whenText } from './words'

// 出事就叫你：每 2 分钟取一次行情，到了线就叫醒员工，由他来跟老板说。
// 线写在员工文件夹的「在盯.md」；到没到过、关没关、话说没说出去记在 Crewdeck 的状态目录。
// 「老板知道了没有」（弹过）和「原因说没说」（在说）分开记：员工查得再慢，事情本身按时先弹，补原因时不再响。

const STATE_FILE = '在盯状态.json'
const MIN = 60_000
const POLL = 2 * MIN
const RETRY = 5 * MIN
/** 取不到这么久才说「看不到行情」；没有新成交这么久才说「停在几点」（行情本身晚 10 分钟左右）。 */
const LOST = 30 * MIN
const STALE = 40 * MIN
/** 隔了这么久才又看到行情，就算中间没人看着。 */
const GAP = 15 * MIN
/** 请员工去说，等这么久还没说完就先弹事情本身。行情晚 10 分钟左右，再等就超过说好的 15 分钟了；真 Codex 平时约 20 秒说完。 */
const PATIENCE = 45_000
/** 说好最晚 15 分钟叫到：按最早可能出事的那一刻算，等不到下一次查看（半分钟一次，留点余量）就先弹。 */
const LIMIT = 15 * MIN
const TICK = 40_000
/** 哪段没有行情，写出来留两天。 */
const KEEP = 48 * 60 * MIN
/** 单子或某一行不见了，隔这么久还不在才算真删了：员工改文件的半道上会短暂不在。 */
const GONE = MIN
/** 五分钟线取 5 天，隔了三天半以上没看就取一个月。 */
const FAR = 3.5 * 24 * 60 * MIN

interface Saved {
  /** 员工文件夹的记号：同名换了一份文件夹，旧的开关不直接沿用。 */
  身份?: string
  线: Record<string, LineState>
  /** 看到哪一根了：只用来决定这次往回取几天、中间有没有空当。 */
  看到?: number
  最近?: { 价: number; 时刻: number; 查于: number }
  断自?: number
  断因?: string
  合约?: string
  /** 换合约是在哪两次查看之间发现的。 */
  换?: { 从: number; 到: number }
  收盘?: number
  /** 老板自己把最后一条在盯的关了、删了：前面缺的也不再去补。 */
  不取?: true
  空当?: Array<Hole & { 记于: number }>
  /** 到了、还没跟老板说成的。 */
  待说: Hit[]
  /** 新开始盯、还没在对话里说一声的。 */
  新加?: string[]
  /** 正在请员工说的那一次；到时刻认对话记录。条：待说里最前面几件。 */
  在说?: { 时刻: string; 条: number; 事: string; 行情: string }
}
type All = Record<string, Record<string, Saved>>
/** 话：说了的那次，它说的是什么。 */
export interface Told { 态: '没发' | '在说' | '没说' | '说了' | '读不出'; 话?: string }

export interface WatchDeps {
  place: Place
  now: () => Date
  employees: () => Array<{ id: string; dir: string }>
  blocked: () => boolean
  quote: (m: Market, range: Range, signal: AbortSignal) => Promise<Quote>
  days: (m: Market, now: number, signal: AbortSignal) => Promise<Days>
  /** 现在能不能说话：空闲、忙着、删除中。有没答的题也算空闲。 */
  free: (id: string) => '空闲' | '忙' | '删除中'
  asking: (id: string) => boolean
  send: (id: string, text: string, meta: { 事: string; 时刻: string; 盯: string }) => Promise<void>
  /** 那一次在对话里走到哪了。 */
  told: (id: string, 时刻: string) => Told
  mark: (id: string, text: string) => void
  pop: (id: string, title: string, body: string, seq?: number) => void
  changed: (id: string, view: WatchView | null) => void
}

export function readWatch(dir: string): WatchFile | null | undefined {
  try {
    const stat = fs.lstatSync(path.join(dir, WATCH_FILE), { throwIfNoEntry: false })
    if (!stat) return null
    if (!stat.isFile()) return undefined
    const text = readInside(dir, WATCH_FILE)
    return text === undefined ? undefined : parseWatch(text)
  } catch {
    return undefined // 这会儿读不出：不动它的状态，页面照实说
  }
}

const broken = (问题: string): WatchView => ({ 行: [], 问题 })
const UNREADABLE = '「在盯.md」这会儿读不出，先没在盯'

export class Watcher {
  private all?: All
  private cache = new Map<string, { at: number; q?: Quote }>()
  private daily = new Map<string, { at: number; days: Days }>()
  private views = new Map<string, string>()
  private abort = new AbortController()
  private running?: Promise<void>
  private slept = false
  private beat?: number
  /** 中间没人看着的原因，等下一次看到行情时用掉。 */
  private away = new Map<string, string>()
  /** 从什么时候起不见的：整份单子记员工，某一行记「员工/行」。 */
  private missing = new Map<string, number>()
  /** 话正在递给大脑、还没收下的：大脑起得慢也不耽误看行情和先弹。 */
  private sending = new Set<string>()
  /** 最近请他说的是哪件事：断网接着做的那一轮晚到时还认得。 */
  private spoke = new Map<string, string>()

  constructor(private d: WatchDeps) {}

  private get file() { return path.join(this.d.place.state, STATE_FILE) }
  private get now() { return this.d.now().getTime() }

  private load(): Record<string, Saved> {
    const root = rootKey(this.d.place)
    if (!this.all) {
      let text = '{}' // 没有就是第一次用；读不出（没权限之类）往外抛，下一遍再读，不当成空的盖掉
      try { text = fs.readFileSync(this.file, 'utf8') } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err }
      try {
        const o = JSON.parse(text) as All
        const ok = (x: unknown) => !!x && typeof x === 'object' && !Array.isArray(x)
        if (!ok(o) || !Object.values(o).every(r => ok(r) && Object.values(r).every(s => ok(s) && ok(s.线) && Array.isArray(s.待说)))) throw new Error('不是一份状态')
        this.all = o
      } catch {
        fs.renameSync(this.file, `${this.file}.坏了-${this.now}`) // 坏了的那份留个底
        this.all = {}
        // 他关过哪条、哪条到过都不知道了：都先停着请他点，不替他打开
        const mine: Record<string, Saved> = this.all[root] = {}
        for (const e of this.d.employees()) {
          const file = readWatch(e.dir)
          if (file) mine[e.id] = this.unsure(e.dir, file)
        }
        this.save()
      }
    }
    return this.all[root] ??= {}
  }

  private unsure(dir: string, file: WatchFile): Saved {
    const 身份 = folderMark(dir)
    return { ...(身份 ? { 身份 } : {}), 待说: [], 线: Object.fromEntries(file.行.filter(l => l.类 !== '不懂').map(l => [l.id, { 名: l.名, 起: this.now, 停: true as const, 待认: true as const }])) }
  }

  private write(): void {
    fs.mkdirSync(this.d.place.state, { recursive: true })
    const tmp = `${this.file}.${process.pid}.tmp`
    try {
      fs.writeFileSync(tmp, JSON.stringify(this.all, null, 2), { mode: 0o600 })
      fs.renameSync(tmp, this.file)
    } finally {
      fs.rmSync(tmp, { force: true })
    }
  }
  private unsaved = false
  /** 自己在后台记的：写不进先照内存里的干，下一遍再写，不挡住该弹的通知。 */
  private save(): void {
    try {
      this.write()
      this.unsaved = false
    } catch (err) {
      this.unsaved = true
      console.error(redact(`[crewdeck] 盯盘记录没写进去：${(err as Error).message}`))
    }
  }

  /** 删员工时留下每条的样子（#168）；读不出返回空，找回来时先都关着。 */
  held(id: string): Saved['线'] | undefined {
    try { return structuredClone(this.load()[id]?.线 ?? {}) } catch { return undefined }
  }
  /** 找回来：关着的照旧关着，到过的接着歇，别的从现在盯，今天叫过的档不再叫。存不进去要报错。 */
  resume(id: string, dir: string, held: Saved['线'] | undefined): void {
    const mine = this.load()
    const old = mine[id]
    const file = readWatch(dir)
    const 身份 = folderMark(dir)
    const 线 = held && Object.fromEntries(Object.entries(held).map(([key, s]) => [key, s.停 || s.到过 ? s
      : { 名: s.名, 起: this.now, ...(s.向 ? { 向: s.向 } : {}), ...(s.叫到 ? { 叫到: s.叫到 } : {}), ...(s.算过 ? { 算过: s.算过 } : {}) }]))
    if (!线 && file === undefined) throw new Error(UNREADABLE)
    if (!线 && file) mine[id] = this.unsure(dir, file)
    else if (线 && Object.keys(线).length) mine[id] = { ...(身份 ? { 身份 } : {}), 线, 待说: [] }
    else delete mine[id]
    try { this.write() } catch (err) {
      if (old) mine[id] = old
      else delete mine[id]
      throw err
    }
  }

  /** 员工删了、换人了：记录清掉，页面上的也收起来。 */
  forget(id: string): void {
    try {
      const mine = this.load()
      this.away.delete(id)
      this.missing.delete(id)
      this.spoke.delete(id)
      if (Object.hasOwn(mine, id)) {
        delete mine[id]
        this.save()
      }
      this.show(id, null)
    } catch (err) {
      console.error(redact(`[crewdeck] ${id} 的盯盘记录没清掉：${(err as Error).message}`)) // 不挡入职和删员工
    }
  }

  stop(): void { this.abort.abort() }

  /** 看一遍。slept：电脑刚睡醒。同一时刻只有一遍在走。 */
  tick(slept = false): Promise<void> {
    if (slept) this.slept = true
    return this.running ??= this.round().finally(() => { this.running = undefined })
  }

  private async round(): Promise<void> {
    const list = this.d.employees()
    const why = this.beat === undefined ? 'Crewdeck 没开着时，' : this.now - this.beat > GAP ? '电脑合着时，' : undefined
    this.beat = this.now
    for (const e of list) {
      if (why) this.away.set(e.id, why)
      try {
        await this.one(e.id, e.dir)
      } catch (err) {
        console.error(redact(`[crewdeck] ${e.id} 盯盘这一遍出错：${(err as Error).message}`))
        if (!this.all && readWatch(e.dir)) this.push(e.id, broken('盯盘的记录读不出，先没在盯'))
      }
    }
    if (!this.all) return
    // 文件夹整个不在了的（在访达里移走的）也清
    const here = this.folders()
    for (const id of Object.keys(this.load())) if (here && !list.some(e => e.id === id) && !here.includes(id) && this.lost(id)) this.forget(id)
    if (this.unsaved) this.save()
  }

  /** 员工文件夹都有哪些；读不出返回空，不当成都删了。 */
  private folders(): string[] | undefined {
    try { return fs.readdirSync(rootDirs(this.d.place.root).employees) } catch { return undefined }
  }

  /** 这一样不见了多久：够久了才算真没了。 */
  private lost(key: string): boolean {
    const since = this.missing.get(key)
    if (since === undefined) this.missing.set(key, this.now)
    else if (this.now - since >= GONE) return this.missing.delete(key)
    return false
  }

  private async one(id: string, dir: string): Promise<void> {
    const file = readWatch(dir)
    if (this.abort.signal.aborted) return
    if (file === undefined) return this.push(id, broken(UNREADABLE))
    if (file === null) {
      if (!this.load()[id]) this.show(id, null)
      else if (this.lost(id)) this.forget(id)
      return
    }
    this.missing.delete(id)
    this.sync(id, dir, file)
    if (file.行情 && (this.watching(id, file) || this.owed(id, file))) {
      if (!this.watching(id, file)) delete this.load()[id]!.断自 // 只等补行情：取不取得到都不算看不到
      if (this.d.blocked()) this.blind(id, this.now, '断网时，')
      else await this.look(id, dir, file.行情)
    } else {
      delete this.load()[id]!.断自 // 没在盯就谈不上看不看得到
    }
    const again = readWatch(dir) // 取行情那几秒里，员工或老板可能刚改过
    if (again && this.same(id, dir) && !this.abort.signal.aborted) {
      this.speak(id, again)
      this.show(id, again)
    }
  }

  /** 记录还是这个文件夹里的人的。取行情那几秒里可能删了、同名换了人：旧的话一句都不能给新人。 */
  private same(id: string, dir: string): boolean {
    const st = this.load()[id]
    return !!st && (!st.身份 || st.身份 === folderMark(dir))
  }

  private watching(id: string, file: WatchFile) {
    return file.行.some(l => l.类 !== '不懂' && !this.load()[id]!.线[l.id]?.停 && !this.load()[id]!.线[l.id]?.到过)
  }

  /** 线都到了、歇着，可前面还有没看全的几段：接着取，补回来就不写了。 */
  private owed(id: string, file: WatchFile): boolean {
    const st = this.load()[id]!
    return !st.不取 && this.lacks(st).length > 0 && file.行.some(l => st.线[l.id]?.到过 && !st.线[l.id]!.停)
  }
  /** 关掉、删掉的是最后一条在盯的，就不再取行情；又有在盯的了再取。before：动之前有没有在盯的。 */
  private rest(id: string, file: WatchFile, before: boolean): void {
    const st = this.load()[id]!
    if (this.watching(id, file)) delete st.不取
    else if (before) st.不取 = true
  }
  private lacks(st: Saved) { return (st.空当 ?? []).filter(h => this.now - h.记于 < KEEP) }

  private blind(id: string, at: number, 断因: string): void {
    const st = this.load()[id]!
    if (st.断自 !== undefined) return
    st.断自 = at
    st.断因 = 断因
    this.save()
  }

  /** 单子变了：新的从现在起盯并在对话里说一声，没了的不留。sure：老板自己点的删，不等。 */
  private sync(id: string, dir: string, file: WatchFile, sure = false): void {
    const mine = this.load()
    const mark = folderMark(dir)
    const before = JSON.stringify(mine[id])
    if (mine[id]?.身份 && mark && mine[id].身份 !== mark) mine[id] = this.unsure(dir, file)
    const st = mine[id] ??= { ...(mark ? { 身份: mark } : {}), 线: {}, 待说: [] }
    const live = Object.values(st.线).some(s => !s.停 && !s.到过)
    const good = file.行.filter(l => l.类 !== '不懂')
    const added = good.filter(l => !st.线[l.id])
    for (const l of added) st.线[l.id] = l.重盯 ? this.again(l, st, Object.values(st.线).findLast(x => x.名 === l.名)) : { 名: l.名, 起: this.now }
    if (added.length) st.新加 = [...(st.新加 ?? []), ...added.map(l => l.名)]
    for (const l of good) this.missing.delete(`${id}/${l.id}`)
    for (const key of Object.keys(st.线)) if (!good.some(l => l.id === key) && (sure || this.lost(`${id}/${key}`))) delete st.线[key]
    this.rest(id, file, live)
    if (JSON.stringify(st) !== before) this.save()
  }

  private async fetch(m: Market, range: Range): Promise<{ at: number; q?: Quote }> {
    const now = this.now
    const key = `${m.代号} ${range}`
    const last = this.cache.get(key)
    const wait = !last?.q ? RETRY : isOpen(now) || isOpen(now - RETRY * 4) ? POLL : LOST
    if (last && now - last.at < wait && now >= last.at && !this.slept) return last
    const signal = () => AbortSignal.any([this.abort.signal, AbortSignal.timeout(15_000)])
    const got: { at: number; q?: Quote } = { at: now }
    this.cache.set(key, got)
    try {
      got.q = await this.d.quote(m, range, signal())
      this.slept = false
    } catch (err) {
      console.error(redact(`[crewdeck] ${m.名}取不到：${(err as Error).message}`))
      return got
    }
    const old = this.daily.get(m.代号)
    if (needsDays(got.q, old?.days ?? { 价: {} }, now) && !(old && now - old.at < LOST && now >= old.at)) {
      const next = { at: now, days: old?.days ?? { 价: {} } }
      this.daily.set(m.代号, next)
      try {
        next.days = await this.d.days(m, now, signal())
      } catch (err) {
        console.error(redact(`[crewdeck] ${m.名}的官方收盘价取不到：${(err as Error).message}`))
      }
    }
    return got
  }

  private async look(id: string, dir: string, m: Market): Promise<void> {
    const far = this.load()[id]!.看到
    const got = await this.fetch(m, far !== undefined && this.now - far > FAR ? '1mo' : '5d')
    const st = this.load()[id]
    const file = readWatch(dir)
    if (!st || !file || !this.same(id, dir)) return
    if (!got.q) return this.blind(id, got.at, '看不到行情时，')
    if (st.最近?.查于 === got.at && st.断自 === undefined && !file.行.some(l => st.线[l.id] && st.线[l.id]!.起 >= got.at)) return // 这一份看过了
    const q = got.q
    const days = this.daily.get(m.代号)?.days ?? { 价: {} }
    const last = st.最近?.查于
    // 中间没人看着：断网和取不到从上次看完就开始的算它，不然就是合盖或没开着
    const gap = last !== undefined && got.at - last > GAP
    const why = !gap ? undefined : st.断自 !== undefined && st.断自 - last < GAP ? st.断因 : this.away.get(id)
    this.away.delete(id)
    if (q.合约 && st.合约 && q.合约 !== st.合约) st.换 = { 从: last ?? got.at, 到: got.at }
    if (q.合约) st.合约 = q.合约
    const rolled = (t: number) => !!st.换 && tradeDay(t) >= tradeDay(st.换.从) && tradeDay(t) <= tradeDay(st.换.到)
    // 这次看之前在盯的：哪怕这次全到了、都歇了，前面没看全的照样要写
    const watched = file.行.filter(l => { const s = st.线[l.id]; return l.类 !== '不懂' && s && !s.停 && !s.到过 }).map(l => l.id)
    for (const line of file.行) {
      const old = st.线[line.id]
      if (!old) continue
      const r = judge(line, old, q, days, got.at)
      st.线[line.id] = r.st
      for (const h of r.hits) st.待说.push({ ...h, ...(rolled(h.时刻) ? { 换月: true as const } : {}), ...(why && h.时刻 <= got.at - GAP ? { 没看: why } : {}) })
    }
    const busy = st.在说?.条 ?? 0
    st.待说 = [...st.待说.slice(0, busy), ...st.待说.slice(busy).sort((a, b) => a.时刻 - b.时刻)]
    // 开着市却没有行情的那几段，写在资料里留两天；补回来就没了
    st.空当 = this.gaps(st, q, watched.map(k => ({ 从: st.线[k]!.起, 到: st.线[k]!.到过?.时刻 ?? Infinity })), got.at)
    st.看到 = q.柱.at(-1)!.t
    st.最近 = { 价: q.价, 时刻: q.时刻, 查于: got.at }
    st.收盘 = baseOf(tradeDay(q.时刻), q, closes(q, days), days)?.价
    delete st.断自
    delete st.断因
    this.save()
  }

  /** 上次记下的减去补回来的，加上每条线在盯的那段里新发现的；上次已经看过的地方不翻旧账。 */
  private gaps(st: Saved, q: Quote, spans: Hole[], now: number): Saved['空当'] {
    type Noted = Hole & { 记于: number }
    const kept = this.lacks(st).flatMap((h): Noted[] => stillMissing(h, q).map(x => ({ ...x, 记于: h.记于 })))
    const fresh = spans.flatMap(s => holes(q, s.从, st.看到).filter(x => x.到 > (st.看到 ?? 0) && x.从 < s.到).map(x => ({ 从: x.从, 到: Math.min(x.到, s.到) })))
    // 接得上的并成一段，按先记下的那次算两天
    const out: Noted[] = []
    for (const x of [...kept, ...fresh.map(h => ({ ...h, 记于: now }))].sort((a, b) => a.从 - b.从)) {
      const last = out.at(-1)
      if (last && x.从 <= last.到) Object.assign(last, { 到: Math.max(last.到, x.到), 记于: Math.min(last.记于, x.记于) })
      else out.push({ ...x })
    }
    return out
  }

  /** 他说完了：通知由这里弹，同一件事只弹一次。返回这一轮的话还要不要另外弹。 */
  ended(id: string, 事: string, text: string, seq?: number): '弹了' | '弹过' | undefined {
    const st = this.all?.[rootKey(this.d.place)]?.[id]
    if (st?.在说?.事 !== 事) return this.spoke.get(id) === 事 ? '弹过' : undefined
    return this.tell(id, st.在说.行情, st.待说.slice(0, st.在说.条), text, undefined, seq) ? '弹了' : '弹过'
  }

  /** 先让老板知道出了什么事：先弹再记，记不进也不会漏弹。 */
  private tell(id: string, 行情: string, hits: Hit[], body: string, note?: string, seq?: number): boolean {
    const fresh = hits.filter(h => !h.弹过)
    if (!fresh.length) return false
    this.d.pop(id, titleOf(行情, fresh, this.now), body, seq)
    for (const h of fresh) h.弹过 = true
    this.save()
    if (note !== undefined) this.d.mark(id, markOf(行情, fresh, this.now) + note)
    return true
  }

  /** 等不得了：查了 45 秒还没说完，或者再等下去就超过 15 分钟（发现时就已经超过的不算）。 */
  private due(hits: Hit[], from: number): boolean {
    return this.now - from >= PATIENCE || hits.some(h => h.时刻 + LIMIT > from && this.now + TICK >= h.时刻 + LIMIT)
  }

  /** 到了的：员工空着就请他说；忙着、断着网、说得慢就先弹一句，回头再补原因。 */
  private speak(id: string, file: WatchFile): void {
    const st = this.load()[id]!
    const m = file.行情
    const now = this.d.free(id)
    const free = now === '空闲' && this.sending.has(id) ? '忙' : now
    if (!m || free === '删除中') return
    if (st.新加 && free === '空闲') {
      const names = st.新加.filter(n => file.行.some(l => l.名 === n))
      delete st.新加
      this.save()
      if (names.length) this.d.mark(id, `开始盯：${names.join('、')}`)
    }
    const offline = this.d.blocked()
    const later = offline ? ['现在断网，联网后告诉你原因。', '，联网后来说原因'] as const : ['它正在忙，忙完马上告诉你原因。', '，它忙完手上的就来说原因'] as const
    if (st.在说) {
      const { 时刻, 条 } = st.在说
      const { 态: how, 话 } = this.d.told(id, 时刻)
      if (how === '读不出' || ((how === '在说' || how === '没发') && (free === '忙' || offline))) {
        const mine = st.待说.slice(0, 条)
        if (this.due(mine, Date.parse(时刻))) this.tell(id, m.名, mine, '它在查原因，说完会写在对话里。')
        this.tell(id, m.名, st.待说.slice(条), later[0], later[1])
        return
      }
      delete st.在说
      if (how !== '没发') {
        const done = st.待说.splice(0, 条)
        this.save()
        // 大脑出错、额度用完、被停下、只说了半截：事情本身照样要让老板知道
        if (how === '说了') this.tell(id, m.名, done, 话 ?? '点开看它说的原因。') // 收尾时没赶上弹的（重开过）
        else if (done.length) {
          this.d.mark(id, `${markOf(m.名, done, this.now)}。这次没说成原因`)
          this.tell(id, m.名, done, '它这次没说成原因，点开看对话。')
        }
      } else this.save()
    }
    if (!st.待说.length) return
    if (free === '忙' || offline) return void this.tell(id, m.名, st.待说, later[0], later[1])
    const hits = [...st.待说]
    const fresh = hits.filter(h => !h.弹过)
    const 事 = titleOf(m.名, hits, this.now)
    const 时刻 = this.d.now().toISOString()
    st.在说 = { 时刻, 条: hits.length, 事, 行情: m.名 }
    this.save()
    const text = wakeText(m.名, hits, { 现价: st.最近?.价 ?? hits.at(-1)!.价, 价时: st.最近?.时刻 ?? hits.at(-1)!.时刻, now: this.now, 上个收盘: st.收盘, 没答: this.d.asking(id) })
    const 盯 = fresh.length ? markOf(m.名, fresh, this.now) : ''
    if (this.due(hits, this.now)) this.tell(id, m.名, hits, '它在查原因，说完会写在对话里。')
    this.spoke.set(id, 事)
    this.sending.add(id)
    void this.d.send(id, text, { 事, 时刻, 盯 }).finally(() => this.sending.delete(id)).catch((err: unknown) => {
      const cur = this.load()[id]
      if (!cur || cur.在说?.时刻 !== 时刻) return
      delete cur.在说
      if (this.d.free(id) !== '忙') { // 忙：刚好被别的话抢先了，下一遍再说
        const done = cur.待说.splice(0, hits.length)
        this.d.mark(id, `${markOf(m.名, done, this.now)}。原因没说成：${(err as Error).message}`)
        this.tell(id, m.名, done, '它这会儿说不了话，点开看原因。')
      }
      this.save()
    })
  }

  private itemOf(l: Line, st: Saved | undefined, now: number): WatchItem {
    if (l.类 === '不懂') return { id: l.id, 名: l.名, 说明: l.问题, 开着: false, 读不懂: true, 能删: true }
    const s = st?.线[l.id]
    const fixed = l.类 === '涨跌'
    const plan = fixed ? `跟上一个收盘比，满 ${l.幅 * 2}% 再叫一次` : l.打算 ?? '到了就叫你'
    const 说明 = s?.待认 ? '盯盘记录坏过，不知道你开没开着，要盯就打开'
      : s?.到过?.日 ? `${closeDay(s.到过.日)}收盘到了，先歇着`
      : s?.到过 ? `${new Date(s.到过.时刻).toDateString() === new Date(now).toDateString() ? '今天 ' : ''}${whenText(s.到过.时刻, now)} 到了，先歇着`
      : s?.停 ? '先不盯' : s?.缺 ? (fixed ? '上一个收盘价还没取到，涨跌先算不了，取到后补看' : '这天的收盘价还没取到，取到后补看')
      : s?.存疑日 && now - s.存疑日.于 < 24 * 60 * MIN ? `${closeDay(s.存疑日.日)}收盘到过，分不清是不是开始盯以前的，还在盯`
      : s?.存疑 !== undefined && now - s.存疑 < 24 * 60 * MIN ? `${whenText(s.存疑, now)}～${hm(s.存疑 + 5 * MIN)} 到过，分不清是不是开始盯以前的，还在盯`
      : s?.先回 && s.回于 === undefined && !fixed ? '现在就在线那边，等它回来以后再盯' : plan
    return { id: l.id, 名: l.名, 说明: redact(说明), 开着: !!s && !s.停 && !s.到过, 能删: !fixed }
  }

  private viewOf(id: string, file: WatchFile): WatchView {
    const st = this.load()[id]
    const now = this.now
    const 缺 = file.行.filter(l => st?.线[l.id]?.缺)
    const 断 = st?.断自 !== undefined && now - st.断自 >= LOST ? st.断自 : undefined
    return {
      行: file.行.map(l => this.itemOf(l, st, now)),
      ...(file.问题 ? { 问题: file.问题 } : {}),
      ...(file.行情 ? { 行情: file.行情.名 } : {}),
      ...(st?.最近 ? { 最近: st.最近 } : {}),
      ...(st && Object.values(st.线).some(s => s.待认) ? { 待认: true as const } : {}),
      ...(st && 缺.length ? { 缺收盘: 缺.some(l => l.类 === '涨跌') ? '涨跌' as const : '收盘' as const } : {}),
      ...(st && this.lacks(st).length ? { 空当: this.lacks(st).map(({ 从, 到 }) => ({ 从, 到 })) } : {}),
      ...(!isOpen(now) ? { 开市: nextOpen(now) } : 断 !== undefined ? { 断自: 断 }
        : st?.最近 && st.最近.查于 - st.最近.时刻 > STALE ? { 停在: st.最近.时刻 } : {})
    }
  }

  view(id: string): WatchView | null {
    const file = readWatch(employeeDirOf(this.d.place, id))
    if (file === undefined) return broken(UNREADABLE)
    try {
      return file && this.viewOf(id, file)
    } catch {
      return broken('盯盘的记录读不出，先没在盯')
    }
  }

  private show(id: string, file: WatchFile | null): void { this.push(id, file && this.viewOf(id, file)) }

  private push(id: string, view: WatchView | null): void {
    const now = JSON.stringify(view)
    if ((this.views.get(id) ?? 'null') === now) return
    this.views.set(id, now)
    this.d.changed(id, view)
  }

  /** 从现在起重新盯，方向跟原来一样；价已经在线那边的，先等它回来。 */
  private again(l: Line, st: Saved, old?: LineState): LineState {
    const at = st.最近?.价
    const 向 = l.类 === '收' || l.类 === '碰' ? l.向 ?? old?.向 : undefined
    const past = at !== undefined && (l.类 === '收' || l.类 === '碰') && (向 === '跌' ? at <= l.价 : 向 === '涨' ? at >= l.价 : false)
    return { 名: l.名, 起: this.now, 重: true, ...(向 && l.类 === '碰' ? { 向 } : {}), ...(past ? { 先回: true as const } : {}) }
  }

  /** 开关：写进去了才算，写不进就退回原样并报出来。 */
  set(id: string, line: unknown, on: boolean): WatchView | null {
    const dir = employeeDirOf(this.d.place, id)
    const file = readWatch(dir)
    const l = file?.行.find(x => x.id === line && x.类 !== '不懂')
    if (!file || !l) throw new Error('单子里没有这一条（可能刚被改过），刷新一下再试')
    this.sync(id, dir, file)
    const st = this.load()[id]!
    const old = st.线[l.id]!
    const { 待认: _, ...rest } = old
    const [live, still] = [this.watching(id, file), st.不取]
    st.线[l.id] = on ? { ...this.again(l, st, old), ...(old.叫到 ? { 叫到: old.叫到 } : {}) } : { ...rest, 停: true }
    this.rest(id, file, live)
    try {
      this.write()
    } catch (err) {
      st.线[l.id] = old
      if (still) st.不取 = true
      else delete st.不取
      throw new Error(`没改成，还是原来的样子：${(err as Error).message}`)
    }
    this.show(id, file)
    return this.viewOf(id, file)
  }

  /** 删一条：重新认行，只去掉那一行；涨跌那条只能关。 */
  remove(id: string, line: unknown): WatchView | null {
    const dir = employeeDirOf(this.d.place, id)
    const target = safePath(dir, WATCH_FILE)
    const stat = fs.lstatSync(target, { throwIfNoEntry: false })
    if (!stat?.isFile()) throw new Error('在盯.md 不在了，或不是普通文件')
    const bytes = fs.readFileSync(target)
    const text = bytes.toString('utf8')
    if (!bytes.equals(Buffer.from(text))) throw new Error('在盯.md 不是有效的 UTF-8 文本')
    if (parseWatch(text).行.find(l => l.id === line)?.类 === '涨跌') throw new Error('涨跌这条只能关，不能删')
    const next = withoutLine(text, String(line))
    if (next === undefined) return this.view(id) // 员工刚删过
    fs.accessSync(target, fs.constants.W_OK)
    const tmp = `${target}.${randomUUID()}.tmp`
    try {
      fs.writeFileSync(tmp, next, { flag: 'wx', mode: stat.mode & 0o777 })
      if (!fs.lstatSync(target).isFile() || !fs.readFileSync(target).equals(bytes)) throw new Error('员工刚改过「在盯.md」，再试一次')
      fs.renameSync(tmp, target)
    } finally {
      fs.rmSync(tmp, { force: true })
    }
    const file = parseWatch(next)
    this.sync(id, dir, file, true)
    this.show(id, file)
    return this.viewOf(id, file)
  }
}
