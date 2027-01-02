import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Look } from '../../shared/types'
import { employeeIdentity, folderMark } from '../brains/current'
import { newChatFile } from '../conversation/new-chat'
import { heldLook, resumeLook } from '../employees/look'
import { readEmployee } from '../employees/store'
import { plans, savePlan } from '../memory/daily-files'
import { workDay } from '../memory/daily-material'
import { isSafeId, rootDirs, type Place } from '../paths'
import { heldRoutines, readRoutinesStrict, resumeRoutines } from '../routines/scheduler'
import { atomicWrite } from '../usage/day'

// 删掉的员工留底（#168）：文件夹整个挪到数据目录的「删掉的员工」，不进废纸篓、不自动清。
// Crewdeck 自己记的那几样（会话、当前大脑、过目、见过、新开对话的撤回）各抄一份，找回来时放回原处：接着聊、不用再过目。
// 部门不用抄：部门记录按文件夹身份认人，同一块盘上挪走再挪回，身份不变。
//
// 哪一步断了都不丢：
// - 每位一份自己的「记录」，按文件夹身份起名，状态目录和「删掉的员工/.记录」各存一份；一位坏了不连累别人，坏一份还有一份。
// - 删：先抄好、记下，最后才挪文件夹。断在挪之前，它还在名册里；断在挪之后，留底已经齐了。
// - 两头挪文件夹都先进中转处：那里名册、例行任务都看不见，认准是他才往下走；断在中转处的，下次看留底时收回留底。
// - 找回：先把各样放回并核对，最后才进名册。断在挪之前，它还在留底里、备份没动，再找一次就行；挪完它就是齐的，不会先冒出一个开关全开着的它。

/** 按员工文件夹真实路径记的状态文件。 */
const PARTS = [['会话', '.json'], ['当前大脑', '.json'], ['确认过', '.json'], ['见过', ''], ['搬来的', '']] as const
/** 按文件夹身份记的：新开了对话、还能撤回。 */
const NEW_CHAT = '待新开'
const RECORD = '记录.json'
const SPARE = '.记录'
/** 中转处：名册、例行任务都不看这里。删除先进「删-编号」、找回先进「找-编号」，认准是他再往下走。里面「.错-文件夹名」是记号：当场认出挪错了人，得送回名册。 */
const HALL = '.挪着'
const ORIGINAL = '原名'
/** 上次没用上、没清掉的备份，和挡了路的旧记录：说不准是谁的、还要不要，只挪到这儿，不清，也不再自动用。 */
const OLD = '.旧'

export interface Kept {
  /** 编号：照文件夹身份算出来的，记录坏了也还是这个。 */
  留: string
  /** 原来的文件夹名，找回来还叫这个。 */
  id: string
  名字: string
  头衔: string
  外形?: Look
  删于: string
  /** 在「删掉的员工」里的哪儿：多半就是文件夹名，停在中转处的连中转处一起写。 */
  放在: string
  身份: string
}
/** 停用、日报、盯不写：删的那会儿就读不出，找回来时先都关着。 */
interface Saved extends Kept { 位置: number; 停用?: string[]; 日报?: boolean; 盯?: unknown; /** 抄了哪几样：找回时少了要说。 */ 有: string[]; /** 记录还在、这会儿读不出：不能当没有，先不放回。 */ 读不出?: true; /** 原来的文件夹名没处查，先照留底里的叫。 */ 猜的?: true; /** 文件夹这会儿的路径：多半在留底里，挪到一半断了的在中转处。 */ 在: string }
/** 盯盘的开关在它自己手里：留什么、怎么放回去由接线的人给。 */
export interface WatchHold { held(id: string): unknown; resume(id: string, dir: string, held: never): void }

/** 找回来时名册里已经有同名的：不覆盖。 */
export class SameName extends Error {
  constructor() { super('现在有一位同名的，旧的先没放回来，资料还留着') }
}

/** 点下去以后资料换过位置：不是说好的那一份，先不动。 */
export class Moved extends Error {
  constructor() { super('它的资料换过位置了，看一下卡上现在写的再点') }
}

const fold = (s: string) => s.normalize('NFC').toLowerCase()
const keyOf = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 32)
const gone = (err: unknown) => ['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '')

export class KeptEmployees {
  watch?: WatchHold
  /** 删除卡点下去时认准的那位：挪的那一刻已经换了人、改了名就不挪。 */
  readonly only = new Map<string, { 身份: string; 名字: string }>()
  /** 两份记录都坏了时，问删除卡记着它原来的文件夹叫什么。 */
  hint?: (身份: string) => string | undefined
  constructor(private place: Place, private now: () => Date = () => new Date()) {}

  /** 这个身份的留底是哪个编号。 */
  idOf(身份: string): string { return keyOf(身份) }
  private copies(留: string) { return path.join(this.place.state, '删掉的员工', 留) }
  /** 两处各一份：记录，旁边还有一个空文件，名字就是原来的文件夹名——里面写坏了也认得。 */
  private homes(留: string) { return [this.copies(留), path.join(rootDirs(this.place.root).kept, SPARE, 留)] }
  private records(留: string) { return this.homes(留).map(dir => path.join(dir, RECORD)) }
  /** 记录里写的。一份没有、坏了、读不出：看另一份。 */
  private saved(留: string, 身份: string): { row?: Omit<Saved, '在'>; 读不出: boolean } {
    let 读不出 = false
    for (const file of this.records(留)) try {
      const o = JSON.parse(fs.readFileSync(file, 'utf8')) as Omit<Saved, '在'>
      if (o?.身份 === 身份 && typeof o.id === 'string' && isSafeId(o.id) && typeof o.名字 === 'string' && typeof o.删于 === 'string' && Array.isArray(o.有)) return { row: o, 读不出 }
    } catch (err) { 读不出 ||= !(err instanceof SyntaxError) && !gone(err) }
    return { 读不出 }
  }
  private originally(留: string, 身份: string): string | undefined {
    for (const dir of this.homes(留)) try {
      const [name] = fs.readdirSync(path.join(dir, ORIGINAL))
      if (isSafeId(name)) return name
    } catch { /* 看下一处 */ }
    const name = this.hint?.(身份)
    return isSafeId(name) ? name : undefined
  }

  /** 留底的文件夹。是链接、被文件占了就不用：不然资料会落到别处。还没有又不让建的返回空。 */
  private base(make: boolean): string | undefined {
    const dir = rootDirs(this.place.root).kept
    if (make) try { fs.mkdirSync(dir) } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw new Error(plain(err)) }
    for (const p of [dir, path.join(dir, SPARE), path.join(dir, HALL)]) {
      let st: fs.Stats | undefined
      try { st = fs.lstatSync(p, { throwIfNoEntry: false }) } catch { throw new Error('「删掉的员工」文件夹这会儿读不出') }
      if (!st && p === dir) return undefined
      if (st && !st.isDirectory()) throw new Error(`「删掉的员工」${p === dir ? '那个位置' : `里的「${path.basename(p)}」`}${st.isSymbolicLink() ? '是个链接，资料会落到别处' : '被别的文件占了'}，先把它挪走`)
    }
    return dir
  }

  /** 资料还在的那些，最近删的在前。自己拖进来的也列。整个文件夹读不出要报错，不当成没有。 */
  list(): Kept[] { return this.look().rows }
  /** 同上，连「是不是每一份都看清了」一起给：没看清就不能说某个名字只有一位。 */
  look(): { rows: Kept[]; 全: boolean } {
    const { rows, 全 } = this.rows()
    return { rows: rows.sort((a, b) => b.删于.localeCompare(a.删于)), 全 }
  }
  /** 给删除卡核对用：全＝每一份都看清了，才能说谁不在里面。 */
  scan(): { rows: Kept[]; 全: boolean } {
    try { return this.rows() } catch { return { rows: [], 全: false } }
  }

  private rows(): { rows: Saved[]; 全: boolean } {
    const base = this.base(false)
    if (!base) return { rows: [], 全: true }
    let names: string[]
    try { names = fs.readdirSync(base) } catch { throw new Error('「删掉的员工」文件夹这会儿读不出') }
    let 全 = true
    const waiting = this.waiting(base)
    if (!waiting.全) 全 = false
    const rows = [...names.filter(x => !x.startsWith('.')), ...waiting.在].flatMap((放在): Saved[] => {
      const dir = path.join(base, 放在)
      const 身份 = folderMark(dir)
      if (!身份) { // 是个散文件就不算；是文件夹、刚才没读出来的记一笔
        try { if (fs.lstatSync(dir).isDirectory()) 全 = false } catch (err) { if (!gone(err)) 全 = false }
        return []
      }
      const 留 = this.idOf(身份)
      const { row, 读不出 } = this.saved(留, 身份)
      if (row) return [{ ...row, 留, 放在, 在: dir }]
      const cfg = readEmployee(放在, dir).config
      const id = this.originally(留, 身份)
      if (!cfg && !id) {
        if (fs.existsSync(path.join(dir, '员工.json'))) 全 = false
        return []
      }
      return [{ 留, id: id ?? path.basename(dir), 名字: cfg?.名字 ?? id ?? path.basename(dir), 头衔: cfg?.头衔 ?? '', 删于: fs.statSync(dir).ctime.toISOString(), 放在, 在: dir, 身份, 位置: -1, 有: [], ...(id ? {} : { 猜的: true as const }), ...(读不出 ? { 读不出: true as const } : {}) }]
    })
    return { rows, 全 }
  }

  /** 删员工时代替废纸篓：先把要留的抄好、记下，再挪文件夹。哪一步不成都当没删，文件夹还在原处。 */
  readonly keep = async (dir: string): Promise<void> => {
    const id = path.basename(dir)
    const real = fs.realpathSync(dir)
    const 身份 = folderMark(dir)
    if (!身份) throw new Error('它的文件夹这会儿读不出')
    const cfg = readEmployee(id, dir).config
    const who = this.only.get(id)
    if (who && who.身份 !== 身份) throw new Error('它的文件夹已经换了人')
    if (who && !cfg) throw new Error('它这会儿叫什么读不出，说不准是不是它')
    if (who && cfg && cfg.名字 !== who.名字) throw new Error(`它刚改名叫「${cfg.名字}」，看清是不是它`)
    const 留 = this.idOf(身份)
    const base = this.base(true)!
    let fresh = false
    try {
      const 放在 = this.free(base, id)
      for (const home of this.homes(留)) this.aside(home) // 挪不开就不删
      fresh = true
      for (const home of this.homes(留)) {
        fs.mkdirSync(path.join(home, ORIGINAL), { recursive: true })
        fs.writeFileSync(path.join(home, ORIGINAL, id), '')
      }
      const 有 = this.files(real, dir).flatMap(([name, from]) => {
        try { fs.copyFileSync(from, path.join(this.copies(留), name)) } catch (err) {
          if (gone(err)) return []
          throw err
        }
        return [name]
      })
      const look = heldLook(this.place, id)
      const 停用 = heldRoutines(this.place, id), 日报 = this.daily(id), 盯 = this.watch ? this.watch.held(id) : {}
      const row: Omit<Saved, '在'> = {
        留, id, 名字: cfg?.名字 ?? id, 头衔: cfg?.头衔 ?? '', ...(look.外形 ? { 外形: look.外形 } : {}), 删于: this.now().toISOString(), 放在, 身份,
        位置: look.位置, ...(停用 ? { 停用 } : {}), ...(日报 === undefined ? {} : { 日报 }), ...(盯 ? { 盯 } : {}), 有
      }
      for (const file of this.records(留)) atomicWrite(file, JSON.stringify(row, null, 2))
      const hall = this.pick('删', dir, 留, 身份, new Error('它的文件夹已经换了人'))
      try { fs.renameSync(hall, path.join(base, 放在)) } catch (err) {
        fs.renameSync(hall, dir)
        throw err
      }
      this.sweep(留)
    } catch (err) {
      if (fresh && folderMark(dir) === 身份) this.clear(留) // 认准他还好好在名册里，才清掉刚抄的那几份
      throw new Error(plain(err))
    }
  }

  private aside(p: string, to = path.join(path.dirname(p), OLD)) {
    if (!fs.lstatSync(p, { throwIfNoEntry: false })) return
    fs.mkdirSync(to, { recursive: true })
    fs.renameSync(p, path.join(to, `${path.basename(path.dirname(p))}-${path.basename(p)}-${crypto.randomUUID()}`))
  }
  private free(base: string, name: string): string {
    const taken = new Set(fs.readdirSync(base).map(fold))
    let to = name
    for (let n = 2; taken.has(fold(to)); n++) to = `${name} ${n}`
    return to
  }
  private hall(way: '删' | '找', 留: string) { return path.join(rootDirs(this.place.root).kept, HALL, `${way}-${留}`) }
  /** 把 from 挪进中转处，在那儿认准是不是他（路径上随时可能被人换成别的文件夹）。不是他、认不出就送回去，抛 wrong；送不回去的留在中转处，下次看留底时再送。 */
  private pick(way: '删' | '找', from: string, 留: string, 身份: string, wrong: Error): string {
    const hall = path.join(this.hall(way, 留), path.basename(from))
    if (folderMark(from) !== 身份) throw wrong
    if (from === hall) return hall
    fs.mkdirSync(path.dirname(hall), { recursive: true })
    if (!fs.existsSync(hall)) fs.rmSync(this.wrongly(hall), { force: true }) // 上次没清掉的记号
    fs.renameSync(from, hall)
    const mark = folderMark(hall)
    if (mark === 身份) return hall
    if (way === '删' && mark) { // 挪错的是名册里的另一位：说清是谁、这会儿在哪
      const name = readEmployee(path.basename(hall), hall).config?.名字 ?? '另一位'
      try { fs.writeFileSync(this.wrongly(hall), '') } catch { /* 记不下就当留底收着，还能找回来 */ }
      let at: string
      try { at = `已经放回名册，文件夹叫「${this.home(hall)}」` } catch { at = `资料先停在「删掉的员工/${path.relative(rootDirs(this.place.root).kept, hall)}」，能放回时会自己回名册` }
      throw new Error(`${wrong.message}：刚才那个位置换成了「${name}」，没删它，${at}`)
    }
    if (!fs.lstatSync(from, { throwIfNoEntry: false })) { // 原处又有了别的就不覆盖
      fs.renameSync(hall, from)
      this.sweep(留)
    }
    throw wrong
  }
  private wrongly(at: string) { return path.join(path.dirname(at), `.错-${path.basename(at)}`) }
  /** 挪错的送回名册：原来的名字有人占了就往后排一个号。 */
  private home(at: string): string {
    const employees = rootDirs(this.place.root).employees, name = this.free(employees, path.basename(at))
    fs.renameSync(at, path.join(employees, name))
    fs.rmSync(this.wrongly(at), { force: true })
    this.sweep(path.basename(path.dirname(at)).slice(2))
    return name
  }
  private sweep(留: string) {
    for (const way of ['删', '找'] as const) try { fs.rmdirSync(this.hall(way, 留)) } catch { /* 没有，或者还有东西 */ }
  }
  /** 上次断在中转处的，一份一份来：记着挪错了的送回名册，没送成也不算删掉的；别的都收回留底，收不回的照原处列——从备份恢复的文件夹身份会变，光凭身份对不上不能说是挪错。有一份看不清就不算全，不耽误别人。 */
  private waiting(base: string): { 在: string[]; 全: boolean } {
    let 全 = true
    const ls = (dir: string) => { try { return fs.readdirSync(path.join(base, dir)).filter(x => !x.startsWith('.')) } catch (err) { if (!gone(err)) 全 = false; return [] } }
    const 在 = ls(HALL).flatMap(sub => {
      const 留 = sub.slice(2)
      const left = ls(path.join(HALL, sub)).flatMap(name => {
        const here = path.join(HALL, sub, name), at = path.join(base, here)
        if (fs.existsSync(this.wrongly(at))) {
          try { this.home(at) } catch { /* 名册这会儿写不进，下次再送 */ }
          return []
        }
        try {
          const to = this.free(base, name)
          fs.renameSync(at, path.join(base, to))
          return [to]
        } catch { return [here] }
      })
      this.sweep(留)
      return left
    })
    return { 在, 全 }
  }

  /** 它在状态目录里的那几份：real 是在名册里的真实路径，dir 是文件夹这会儿在哪（按身份认的用）。 */
  private files(real: string, dir: string): [string, string][] {
    return [...PARTS.map(([sub, ext]): [string, string] => [sub, path.join(this.place.state, sub, keyOf(real) + ext)]), [NEW_CHAT, newChatFile(this.place.state, employeeIdentity(dir))]]
  }
  private clear(留: string) {
    try {
      for (const home of this.homes(留)) fs.rmSync(home, { recursive: true, force: true })
    } catch (err) { console.error(`[crewdeck] 留底的备份没清掉，不碍事：${(err as Error).message}`) } // 照文件夹列人，多一份记录不算数
  }

  private daily(id: string): boolean | undefined {
    try { return plans(this.place).has(id) } catch { return undefined }
  }

  /**
   * 放回名册。名册里已经有同名的（文件夹名或员工名）就不动，抛 SameName。
   * at：说好的是放在哪的那一份，这会儿不在那儿了就不动，抛 Moved。
   * release：查完同名、确定能放回了，才放掉这个编号的旧实例。哪样没放成就整个不放回、备份不动，抛错说清。
   */
  restore(留: string, roster: { id: string; 名字: string }[], release: () => void = () => undefined, at?: string): Kept & { dir: string; 提示?: string } {
    const { rows, 全 } = this.rows(), row = rows.find(x => x.留 === 留)
    if (!row) throw new Error(全 ? '它的资料不在「删掉的员工」里了' : '「删掉的员工」这会儿读不全，等一下再点')
    if (at !== undefined && row.放在 !== at) throw new Moved()
    if (row.读不出) throw new Error('它的备份这会儿读不出，先没放回来，等一下再找一次')
    const employees = rootDirs(this.place.root).employees
    let id = row.id, dir = path.join(employees, id)
    const taken = [row.id, row.名字].map(fold)
    if (fs.lstatSync(dir, { throwIfNoEntry: false }) || roster.some(e => taken.includes(fold(e.id)) || taken.includes(fold(e.名字)))) throw new SameName()
    release()
    fs.mkdirSync(employees, { recursive: true })
    const base = rootDirs(this.place.root).kept
    let from: string
    try { from = this.pick('找', row.在, 留, row.身份, new Moved()) } catch (err) {
      if (err instanceof Moved) throw err
      throw new Error(`没放回来：${plain(err)}。资料和备份都还在，弄好了再找一次`)
    }
    let files: [string, string][] = [], lost: string[] = [], sure = true
    const wrote = new Set<string>() // 只收回自己写的：还没轮到的那几样可能是别人的
    const undo = () => { for (const to of wrote) { fs.rmSync(to, { force: true }); wrote.delete(to) } }
    /** 照备份写好这个文件夹名下的那几样。 */
    const put = (id: string, at: string) => {
      files = this.files(path.join(fs.realpathSync(employees), id), at)
      lost = []
      for (const [name, to] of files) {
        this.aside(to, path.join(this.place.state, '删掉的员工', OLD)) // 同名的后来者留下的不算它的
        wrote.add(to)
        const copy = path.join(this.copies(留), name)
        let bytes: Buffer
        try { bytes = fs.readFileSync(copy) } catch (err) {
          if (!gone(err)) throw err
          if (row.有.includes(name)) lost.push(name)
          continue
        }
        fs.mkdirSync(path.dirname(to), { recursive: true })
        fs.writeFileSync(to, bytes, { mode: 0o600 })
        if (!fs.readFileSync(to).equals(bytes)) throw new Error('写进去的和备份对不上')
      }
      resumeRoutines(this.place, id, at, row.停用, this.now())
      if (row.日报) savePlan(this.place, id, { identity: employeeIdentity(at), from: workDay(this.now()) })
      this.watch?.resume(id, at, row.盯 as never)
    }
    try {
      put(id, from)
      fs.renameSync(from, dir)
      this.sweep(留)
      const mark = folderMark(dir)
      if (mark !== row.身份) { // 刚落地，那个名字又被外头换给了别人：写在这个名字下的收回、都关着，跟着他现在的名字重写一遍
        if (mark) {
          undo()
          resumeRoutines(this.place, id, dir, undefined, this.now())
          savePlan(this.place, id)
          this.watch?.resume(id, dir, undefined as never)
          const at = fs.readdirSync(employees).find(x => folderMark(path.join(employees, x)) === row.身份)
          if (!at) throw new Error('刚放回去，它的文件夹又被挪走了')
          dir = path.join(employees, id = at)
          const theirs = roster.some(e => fold(e.id) === fold(at)) || this.files(path.join(fs.realpathSync(employees), at), from).some(([, to]) => fs.existsSync(to))
          if (!theirs) put(id, dir)
          else { // 这个名字原来是别人的，名下的记录也是别人的：一样都不动，他的备份留着
            lost = ['会话']
            sure = false
          }
        } else sure = false // 只是这会儿读不出：备份先留着
      }
    } catch (err) {
      try { undo() } catch { /* 它不在名册里，留着也没人用；再找回时会换掉 */ }
      // 它留在中转处，下次看留底时收回去
      throw new Error(`没放回来：${plain(err, '有一样写不进去，电脑不让写')}。资料和备份都还在，弄好了再找一次`)
    }
    try { resumeLook(this.place, id, { 位置: row.位置, ...(row.外形 ? { 外形: row.外形 } : {}) }) } catch (err) {
      console.error(`[crewdeck] ${id} 找回来了，位置和脸没放回：${(err as Error).message}`) // 只是排在最后、换张脸
    }
    if (sure) this.clear(留)
    const off = !row.停用 && readRoutinesStrict(dir)?.length ? '例行任务' : ''
    const quiet = this.watch && !row.盯 && fs.existsSync(path.join(dir, '在盯.md')) ? '盯盘' : ''
    const 提示 = [
      row.猜的 && / \d+$/.test(row.id) ? `原来的文件夹名查不到了，先叫「${row.id}」，原来的部门要重新放` : '',
      lost.includes('会话') ? '以前聊到哪的记号没了，对话都在，会从新的一段接着聊' : '',
      off || quiet ? `${[off, quiet].filter(Boolean).join('和')}原来开没开记不清了，先都关着，要用在它资料里打开` : ''
    ].filter(Boolean).join('。')
    const { 在: _, ...who } = row
    return { ...who, id, dir, ...(提示 ? { 提示 } : {}) }
  }
}

function plain(err: unknown, denied = '电脑不让挪它的文件夹'): string {
  const code = (err as NodeJS.ErrnoException).code
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return denied
  if (code === 'EEXIST' || code === 'ENOTDIR') return '「删掉的员工」那个位置被别的文件占了，先把那个文件挪走'
  if (code === 'ENOSPC') return '硬盘满了，挪不了它的文件夹'
  if (code === 'EXDEV') return '它的文件夹在另一块硬盘上，挪不过去'
  return (err as Error).message
}
