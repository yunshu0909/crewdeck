import { connectivity } from '../connectivity'
import fs from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import type { LogEntry, RoutineItem } from '../../shared/types'
import { employeeDirOf, rootDirs, rootKey, type Place } from '../paths'
import { atomicWrite } from '../usage/day'
import { readInside, safePath } from '../employees/writer'
import { redact } from '../conversation/redact'
import { latestSlot, parseRoutines, withoutRoutine, type Routine } from './parse'

// 例行任务的调度：Crewdeck 主进程自己看时间（关窗口照跑），每个员工每条开着的例行任务到点就替你给它发一句话。
// 状态记在 Crewdeck 自己的状态目录里（处理到哪、停用的、排着的队、正在跑的），不写员工文件夹、不写员工.json。

const STATE_FILE = '例行任务状态.json'
export const ROUTINE_FILE = '例行任务.md'
/** 晚了这么久才发现（没开着、睡眠）的，标「补跑」。 */
const LATE_MS = 90 * 1000
/** 上次看过到现在隔了这么久，就说明中间 Crewdeck 没开着或在睡眠（正常每 30 秒看一次）。 */
const GAP_MS = 75 * 1000

interface Item {
  id: string
  事: string
  时刻: string
  补跑: boolean
}
interface EmpState {
  处理到: Record<string, string>
  停用: string[]
  队列: Item[]
  正在跑?: { id: string; 事: string; 时刻: string }
  /** 记录坏了、开没开说不清，先都停着：还没跟老板说。 */
  记不清?: true
}

export interface RoutineDeps {
  changed?: (id: string) => void
  place: Place
  now: () => Date
  /** 能用的员工（设置有问题的不在里面）。 */
  employees: () => Array<{ id: string; dir: string }>
  /** 这会儿在干什么：空闲、在干活、等你确认、删除中。 */
  status: (id: string) => string
  /** 员工上一句问了你、你还没回答。 */
  waiting: (id: string) => boolean
  /** 照你自己发话那样发（走对话、占住这一轮）；发不出去要抛错。 */
  send: (id: string, text: string, meta: { 事: string; 补跑?: boolean; 时刻: string }) => Promise<void>
  /** 在员工对话里记一笔标记。 */
  mark: (id: string, text: string) => void
  /** 到这个时刻的那次例行任务：对话里没有这句话（没发出去）、已经跑完、还是跑到一半被关掉了（Crewdeck 被关掉后下次打开时问）。 */
  finished: (id: string, 时刻: string, 事: string) => 'none' | 'done' | 'cut'
}

type All = Record<string, Record<string, EmpState>>

/** 存的时候把内容的校验值一起写进去：坏了一位、还能解析的也看得出来。以前存的没有这一栏，照常认。 */
const CHECK = '校验'
/** 记录坏过的记号：没有单独记着的人，例行任务都先停着。 */
const LOST = '坏过'

const checksum = (all: All) => createHash('sha256').update(JSON.stringify(all)).digest('hex').slice(0, 16)
const isMap = (o: unknown): o is Record<string, unknown> => !!o && typeof o === 'object' && !Array.isArray(o)

/** 没有这份算空的；一时读不出要报错——当成空的写回去，别人关着的任务就全开了。坏了的里面说什么都不信。write：要写回去，坏的那份先留个底。 */
function readAll(place: Place, write = false): All {
  const file = path.join(place.state, STATE_FILE)
  let text: string
  try { text = fs.readFileSync(file, 'utf8') } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw new Error('例行任务的记录这会儿读不出', { cause: err })
  }
  try {
    const whole = JSON.parse(text) as unknown
    const { [CHECK]: sum, ...all } = isMap(whole) ? whole : { [CHECK]: null }
    if (Object.values(all).every(x => isMap(x) && Object.values(x).every(isMap)) && (sum === undefined || sum === checksum(all as All))) return all as All
  } catch { /* 解析不了 */ }
  if (write) fs.copyFileSync(file, `${file}.坏了`)
  return { [LOST]: {} }
}

/** 这个数据目录里各位的。记录坏过、又没有他们的：现有的每一条都当关着，老板自己打开才跑。 */
function mine(place: Place, all: All): Record<string, EmpState> {
  const own = all[rootKey(place)]
  if (own || !all[LOST]) return own ?? {}
  const base = rootDirs(place.root).employees
  return Object.fromEntries(fs.readdirSync(base, { withFileTypes: true }).filter(d => d.isDirectory()).flatMap(({ name: id }) => {
    const dir = path.join(base, id)
    if (!fs.lstatSync(path.join(dir, ROUTINE_FILE), { throwIfNoEntry: false })?.isFile()) return []
    const list = readRoutinesStrict(dir)
    if (!list) throw new Error(`${id} 的例行任务这会儿读不出`)
    return list.length ? [[id, { 处理到: {}, 停用: list.map(r => r.id), 队列: [], 记不清: true as const }]] : []
  }))
}

/** 一次换上整份：存不进去就还是原来那份，开关和排着的都不会只改了一半。 */
function writeAll(place: Place, all: All): void {
  atomicWrite(path.join(place.state, STATE_FILE), JSON.stringify({ [CHECK]: checksum(all), ...all }, null, 2))
}

function empState(place: Place, id: string, all = readAll(place)): EmpState {
  const list = mine(place, all)
  const s = Object.hasOwn(list, id) ? list[id] : undefined
  return {
    处理到: s?.处理到 && typeof s.处理到 === 'object' ? s.处理到 : {},
    停用: Array.isArray(s?.停用) ? s!.停用.filter((x): x is string => typeof x === 'string') : [],
    队列: Array.isArray(s?.队列) ? s!.队列 : [],
    ...(s?.正在跑 ? { 正在跑: s.正在跑 } : {}),
    ...(s?.记不清 ? { 记不清: true as const } : {})
  }
}

function saveEmp(place: Place, id: string, st: EmpState): void {
  const all = readAll(place, true)
  all[rootKey(place)] = { ...mine(place, all), [id]: st }
  writeAll(place, all)
}

/** 员工文件夹里的例行任务.md：没有这个文件是 []；读不出来（链接、不是普通文件、读失败）是 undefined（这一次先不动它的队列）。 */
export function readRoutinesStrict(dir: string): Routine[] | undefined {
  try {
    const text = readInside(dir, ROUTINE_FILE)
    if (text === undefined) return []
    const st = fs.statSync(path.join(dir, ROUTINE_FILE))
    if (!st.isFile()) return undefined
    return parseRoutines(text)
  } catch {
    return undefined
  }
}

/** 同上，读不出当没有（资料里列清单用）。 */
export function readRoutines(dir: string): Routine[] {
  return readRoutinesStrict(dir) ?? []
}

function fileMtime(dir: string): number {
  try {
    return fs.statSync(path.join(dir, ROUTINE_FILE)).mtimeMs
  } catch {
    return Date.now()
  }
}

/** 资料要的清单。 */
export function listRoutines(place: Place, id: string, dir: string): RoutineItem[] {
  let st: EmpState
  try { st = empState(place, id) } catch { return readRoutines(dir).map(r => ({ id: r.id, 时间: r.时间, 事: redact(r.事), 开着: false, 问题: '开没开这会儿读不出，先没在跑' })) }
  return readRoutines(dir).map((r) => ({ id: r.id, 时间: r.时间, 事: redact(r.事), 开着: !st.停用.includes(r.id), ...(r.问题 ? { 问题: redact(r.问题) } : {}) }))
}

/** 员工删了：它的例行任务状态不留。 */
export function forgetRoutines(place: Place, id: string): void {
  const all = readAll(place, true)
  const list = mine(place, all)
  if (!Object.hasOwn(list, id)) return
  delete list[id]
  all[rootKey(place)] = list
  writeAll(place, all)
}

/** 删员工时留下关着的是哪几条；读不出、坏了返回空，不当成「都开着」（#168）。 */
export function heldRoutines(place: Place, id: string): string[] | undefined {
  try {
    const st = empState(place, id)
    return st.记不清 ? undefined : st.停用
  } catch { return undefined }
}

/** 找回来时照旧关着，别的从现在算起，不在的那几天不补。停用说不准的先全关着。存不进去要报错。 */
export function resumeRoutines(place: Place, id: string, dir: string, 停用: string[] | undefined, now: Date): void {
  const all = readRoutinesStrict(dir)
  if (!all) throw new Error('它的例行任务这会儿读不出')
  const slots = all.flatMap(r => {
    const slot = r.排程 && latestSlot(r, now)
    return slot ? [[r.id, slot.toISOString()] as const] : []
  })
  saveEmp(place, id, { 处理到: Object.fromEntries(slots), 停用: 停用 ?? all.map(r => r.id), 队列: [] })
}

function seenFile(place: Place): string {
  return path.join(place.state, '例行任务看过.json')
}
function lastSeen(place: Place): number | undefined {
  try {
    const v = (JSON.parse(fs.readFileSync(seenFile(place), 'utf8')) as Record<string, unknown>)[rootKey(place)]
    return typeof v === 'string' && !Number.isNaN(new Date(v).getTime()) ? new Date(v).getTime() : undefined
  } catch {
    return undefined
  }
}
function saveSeen(place: Place, now: Date): void {
  try {
    let all: Record<string, unknown> = {}
    try {
      all = JSON.parse(fs.readFileSync(seenFile(place), 'utf8')) as Record<string, unknown>
    } catch {
      all = {}
    }
    all[rootKey(place)] = now.toISOString()
    fs.mkdirSync(place.state, { recursive: true })
    const tmp = `${seenFile(place)}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(all))
    fs.renameSync(tmp, seenFile(place))
  } catch {
    // 记不下：只影响重开后「补跑」的标法
  }
}

/** 对话中的例行轮紧跟发话记录，下一轮不能替它结算。 */
export function routineEnded(entries: LogEntry[], at: number): boolean {
  const mark = (i: number, text: string) => entries[i]?.类 === '标记' && entries[i]?.内容 === text
  if (!mark(at + 1, '开始')) return false
  for (let i = at + 2; i < entries.length && !mark(i, '开始'); i++) if (mark(i, '结束')) return true
  return false
}

export const routineText = (事: string) => `到点了：${事}。这是例行任务，做完直接告诉老板结果`

export class Routines {
  private inFlight = new Set<string>()
  private firstTick = true
  /** 打开时上次那条还没核对成的（记录一时读不出、写不进）：核对完才往下走，不能当成跑完了。 */
  private unsettled = new Set<string>()

  constructor(private d: RoutineDeps) {}

  /** 打开 Crewdeck 时：上次发到一半被关掉的——话根本没发出去的，放回队里再发；发出去了没跑完的，在对话里记一笔、不自动重跑。 */
  start(): void {
    for (const e of this.d.employees()) {
      this.unsettled.add(e.id)
      try { this.settle(e.id) } catch (err) {
        console.error(`[crewdeck] ${e.id} 例行任务启动时出错：${(err as Error).message}`)
      }
    }
  }

  /** 先存好再记一笔：没存上的下一遍重来，不会记两次。 */
  private settle(id: string): void {
    const st = empState(this.d.place, id)
    const was = st.正在跑
    if (was) {
      if (this.d.status(id) !== '空闲') return // 这会儿在忙别的：空下来再核对
      const how = this.d.finished(id, was.时刻, was.事)
      if (how === 'none') st.队列.unshift({ ...was, 补跑: true })
      delete st.正在跑
      saveEmp(this.d.place, id, st)
      if (how === 'cut') this.d.mark(id, `例行任务「${was.事}」上次跑到一半被打断了，没有自动重跑`)
    }
    this.unsettled.delete(id)
  }

  /** 开关：只记在 Crewdeck 的状态里。重新打开时从现在算起（不倒补停用期间的）。 */
  setEnabled(id: string, taskId: string, on: boolean, dir?: string): void {
    const st = empState(this.d.place, id)
    const has = st.停用.includes(taskId)
    if (on && has) {
      st.停用 = st.停用.filter((x) => x !== taskId)
      const r = dir ? readRoutines(dir).find((x) => x.id === taskId) : undefined
      const slot = r ? latestSlot(r, this.d.now()) : undefined
      if (slot) st.处理到[taskId] = slot.toISOString()
    } else if (!on && !has) {
      st.停用.push(taskId)
      st.队列 = st.队列.filter((q) => q.id !== taskId) // 停用的从队里撤掉
    } else return
    saveEmp(this.d.place, id, st)
    if (connectivity.blocked) this.d.changed?.(id)
  }

  /** 确认时重新认行。同指纹的另一行还在时，它仍要沿用原来的开关和进度。 */
  remove(id: string, taskId: unknown) {
    if (typeof taskId !== 'string' || !/^[0-9a-f]{10}$/.test(taskId)) throw new Error('例行任务编号不对')
    const { place } = this.d
    const dir = employeeDirOf(place, id)
    const file = safePath(dir, ROUTINE_FILE)
    const result = (deleted: boolean) => ({ deleted, list: listRoutines(place, id, dir) })
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!stat) return result(false)
    if (!stat.isFile()) throw new Error('例行任务.md 不是普通文件')
    const bytes = fs.readFileSync(file)
    const text = bytes.toString('utf8')
    if (!bytes.equals(Buffer.from(text))) throw new Error('例行任务.md 不是有效的 UTF-8 文本')
    const next = withoutRoutine(text, taskId)
    if (next === undefined) return result(false)
    if (!(stat.mode & 0o222)) throw new Error('例行任务.md 写不进去（文件被设成了只读）')
    fs.accessSync(file, fs.constants.W_OK)

    const tmp = file + '.' + randomUUID() + '.tmp'
    try {
      fs.writeFileSync(tmp, next, { flag: 'wx', mode: stat.mode & 0o777 })
      if (!fs.lstatSync(file).isFile() || !fs.readFileSync(file).equals(bytes)) {
        throw new Error('员工刚改过例行任务')
      }
      fs.renameSync(tmp, file)
    } finally {
      fs.rmSync(tmp, { force: true })
    }

    // 先删行再清状态，中途退出也不会让停用的任务重新开启。调度时会撤掉文件里已没有的队列项。
    if (parseRoutines(next).some(r => r.id === taskId)) return result(true)
    try {
      const st = empState(place, id)
      const before = JSON.stringify(st)
      delete st.处理到[taskId]
      st.停用 = st.停用.filter(x => x !== taskId)
      st.队列 = st.队列.filter(q => q.id !== taskId)
      if (st.正在跑?.id === taskId) delete st.正在跑
      if (JSON.stringify(st) !== before) {
        saveEmp(place, id, st)
        if (connectivity.blocked) this.d.changed?.(id)
      }
    } catch (err) {
      console.error(redact(`[crewdeck] ${id} 例行任务已删除，清理状态失败：${err instanceof Error ? err.message : String(err)}`))
    }
    return result(true)
  }

  pending(id: string) {
    try { return empState(this.d.place, id).队列.length > 0 } catch { return false }
  }

  forget(id: string): void {
    try { forgetRoutines(this.d.place, id) } catch (err) { console.error(`[crewdeck] ${id} 的例行任务状态没清掉：${(err as Error).message}`) } // 不挡入职
  }

  /** 看一遍。forceAway：睡眠刚醒来，上次看过之后到点的都算补跑。 */
  async tick(forceAway = false): Promise<void> {
    const now = this.d.now()
    // 上次看过到现在隔得久（或这是打开 Crewdeck 后的第一遍、睡眠刚醒）：看过之后到点的都算补跑
    const seen = lastSeen(this.d.place)
    const away = seen !== undefined && (this.firstTick || forceAway || now.getTime() - seen > GAP_MS)
    this.firstTick = false
    // 有员工的上一遍还没走完（比如大脑登录慢）时不更新「看过」：那位员工之后到点的，下一遍还要按补跑认
    if (this.inFlight.size === 0) saveSeen(this.d.place, now)
    // 每位员工各走各的（一位的大脑起得慢不挡别人，也不挡他自己下一遍之外的人）；同一位员工里是一条一条来
    await Promise.all(
      this.d.employees().map(async (e) => {
        if (this.inFlight.has(e.id)) return
        this.inFlight.add(e.id)
        try {
          await this.one(e.id, e.dir, away ? seen : undefined)
        } catch (err) {
          console.error(`[crewdeck] ${e.id} 例行任务这一轮出错：${(err as Error).message}`)
        } finally {
          this.inFlight.delete(e.id)
        }
      })
    )
  }

  private async one(id: string, dir: string, awaySince?: number): Promise<void> {
    if (this.unsettled.has(id)) this.settle(id)
    if (this.unsettled.has(id)) return
    const st = empState(this.d.place, id)
    const routines = readRoutinesStrict(dir)
    if (!routines) return // 这会儿读不出：先不动它的队列和处理进度，下次再看
    const mtime = fileMtime(dir)
    const byId = new Map(routines.map((r) => [r.id, r]))
    const now = this.d.now()
    const before = JSON.stringify(st)
    // 队里的：停用了、从文件里删了、读不懂的，撤掉
    st.队列 = st.队列.filter((q) => byId.get(q.id)?.排程 && !st.停用.includes(q.id))
    for (const r of routines) {
      if (!r.排程) continue
      const slot = latestSlot(r, now)
      if (!slot) continue
      const prev = st.处理到[r.id]
      // 第一次看到：文件是在那个时刻之后才写的，就不倒补以前的时刻；文件在那个时刻之前就写好了、
      // 只是还没来得及看（比如到点前几秒才写、Crewdeck 刚好没开着），那一次算错过的，照常发
      if (!prev) {
        if (mtime >= slot.getTime()) {
          st.处理到[r.id] = slot.toISOString()
          continue
        }
      } else if (slot.getTime() <= new Date(prev).getTime()) continue
      st.处理到[r.id] = slot.toISOString()
      if (st.停用.includes(r.id)) continue // 停用的：时刻过去就过去，不补
      // 错过好几次只补一次：同一条已在队里就换成最新的一次
      const item: Item = { id: r.id, 事: redact(r.事), 时刻: slot.toISOString(), 补跑: now.getTime() - slot.getTime() > LATE_MS || (awaySince !== undefined && slot.getTime() > awaySince) }
      const at = st.队列.findIndex((q) => q.id === r.id)
      if (at >= 0) st.队列[at] = item
      else st.队列.push(item)
    }
    // 先到点的先发；同一个时刻的照文件里的先后（排序是稳定的）
    st.队列.sort((a, b) => new Date(a.时刻).getTime() - new Date(b.时刻).getTime())
    const status = this.d.status(id)
    if (st.记不清 && status === '空闲') { // 先存好再说，没存上的下一遍重来，不会说两次
      delete st.记不清
      saveEmp(this.d.place, id, st)
      this.d.mark(id, '例行任务开没开的记录坏了，先都停着。要用的，在它资料里打开')
    }
    if (st.正在跑 && status === '空闲') delete st.正在跑 // 上一条跑完了
    // 空闲、没在等你回答、没有上一条还在跑，才发队头那一条（一次只发一条）
    if (!connectivity.blocked && st.队列.length && !st.正在跑 && status === '空闲' && !this.d.waiting(id)) {
      const item = st.队列.shift()!
      st.正在跑 = { id: item.id, 事: item.事, 时刻: item.时刻 }
      saveEmp(this.d.place, id, st)
      // 发的是文件里现在这一条的原话（状态里只留了打过码的一份）
      const what = routines.find((r) => r.id === item.id)?.事 ?? item.事
      let failed: string | undefined
      try {
        await this.d.send(id, routineText(what), { 事: redact(what), 补跑: item.补跑, 时刻: item.时刻 })
      } catch (err) {
        failed = (err as Error).message
      }
      // 发的这段时间你可能点了开关、员工又排进了新的队：重读最新的，只改这一条的结果，不拿旧的盖上去
      const cur = empState(this.d.place, id)
      if (cur.正在跑?.id !== item.id || cur.正在跑.时刻 !== item.时刻) return // 发送期间已删除
      cur.队列 = cur.队列.filter((q) => q.id !== item.id)
      if (failed !== undefined) {
        delete cur.正在跑
        try {
          this.d.mark(id, `例行任务「${item.事}」没跑成：${failed}`)
        } catch {
          // 记不下就算了
        }
      } else cur.正在跑 = st.正在跑
      saveEmp(this.d.place, id, cur)
      return
    }
    if (JSON.stringify(st) !== before) {
      saveEmp(this.d.place, id, st)
      if (connectivity.blocked) this.d.changed?.(id)
    }
  }
}
