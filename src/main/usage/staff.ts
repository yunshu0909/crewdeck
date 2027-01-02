import fs from 'node:fs'
import path from 'node:path'
import { 加天, 月份, type 员工情况, type 员工账 } from '../../shared/staff'
import { folderMark } from '../brains/current'
import { parseLine } from '../conversation/log'
import { Departments } from '../employees/departments'
import { hiredList } from '../employees/hired'
import { safePath } from '../employees/writer'
import type { Place } from '../paths'
import { readBook } from '../tasks/ledger'
import { beijingDay, settingsFile, usageDir } from './day'
import { foldersOf } from './roster'
import { fourTotal, normalizeFour, type DayFile } from './types'
import { readStart } from './view'

// 「员工」页（#165）按月数：你哪天找过谁、说了几句，加上派活、分身、定时、Token。
// 只读，一个文件都不写；只往外给次数和日期，对话内容数完就丢。
// 一次把所有月份都数好，换月份不用再读盘。没变过的文件不重读，每分钟重数一遍很轻。

type Counts = Record<string, number>
/** 坏：可能丢了你说的话；最早是还认得出的头一天，只用来定他那时在不在。 */
interface Talk { 天: Counts; 定时: Counts; 坏?: true; 最早?: string }
/** 台账里的一件活。痕迹：台账上最早留下的日子，不是开工的日子，只用来知道他那时在。 */
interface Job { UUID: string; 开过工: boolean; 痕迹: string }
interface Tokens { 天: Array<[string, Map<string, number>]>; 缺: string[] }

const SEG = /^\d{4,}\.jsonl$/
const missing = (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT'
const bump = (to: Counts, key: string, n = 1) => { to[key] = (to[key] ?? 0) + n }

/** 列一个文件夹；没有这个文件夹是空的，别的打不开照样抛。 */
function list(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
  } catch (err) {
    if (missing(err)) return []
    throw err
  }
}

const HEAD = /^\{"序号":\s*\d+,\s*"时间":\s*"([^"]+)",\s*"类":\s*"([^"]+)"/

const SINCE = /^\{"序号":\s*\d+,\s*"时间":\s*"([^"]+)"/

/** 坏掉的一行肯定不是你说的：开头还认得出是别的类，后面也没粘上另一条。 */
const notYours = (line: string): boolean => {
  const kind = HEAD.exec(line)?.[2]
  return !!kind && kind !== '你' && line.indexOf('"序号":', 2) < 0
}

const LF = 10
/** 够装下一行开头的序号、时间、类；装不下的认不出，照旧整行细看。 */
const HEAD_BYTES = 160
const SEQ = Buffer.from('"序号":')

/** 从这里起的一行肯定不是你说的（和 notYours 同一条规矩），不用把整行拆开。员工的回话又长又多，时间都花在这上面。 */
function skippable(file: Buffer, from: number, to: number): boolean {
  const kind = HEAD.exec(file.toString('utf8', from, Math.min(to, from + HEAD_BYTES)))?.[2]
  if (!kind || kind === '你' || kind.includes('\\')) return false // 写成转义的交给 parseLine 认
  const again = file.indexOf(SEQ, from + 2)
  return again < 0 || again >= to
}

/** 一份对话里你说的话，例行任务到点自动发的另计。内部轮不记成「你」，不用另外排除。
 *  可能丢了你说的话就标坏：宁可写没读到，不给一个偏小的数。 */
function countTalk(file: Buffer): Talk {
  const out: Talk = { 天: {}, 定时: {} }
  for (let from = 0, to = 0; from < file.length; from = to + 1) {
    to = file.indexOf(LF, from)
    if (to < 0) to = file.length
    if (skippable(file, from, to)) continue
    const line = file.toString('utf8', from, to)
    if (!line.trim()) continue
    const e = parseLine(line)
    if (!e && notYours(line)) continue
    if (e && e.类 !== '你') continue
    const day = beijingDay(e?.时间 ?? SINCE.exec(line)?.[1] ?? '')
    if (day && (!out.最早 || day < out.最早)) out.最早 = day
    if (!e || !day) out.坏 = true
    else bump(e.例行任务 ? out.定时 : out.天, day)
  }
  return out
}

function readJobs(dir: string): Job[] {
  return readBook(dir).活.map((t) => ({
    UUID: t.UUID,
    开过工: !!t.会话 || t.状态 === '做完' || t.状态 === '等员工回答',
    痕迹: [beijingDay(t.经过?.[0]?.时间 ?? ''), beijingDay(t.结束 ?? '')].filter(Boolean).sort()[0] ?? ''
  }))
}

/** 一天里每个文件夹用了多少 Token。认文件夹不带卷号，重启后卷号变了也接得上。 */
function countTokens(text: string): Map<string, number> {
  const out = new Map<string, number>()
  const file = JSON.parse(text) as Partial<DayFile> | null
  const rows = file?.员工
  if (file?.状态 === '没统计到') throw new Error('这一天没统计到')
  if (!rows || typeof rows !== 'object' || Array.isArray(rows)) throw new Error('这一天的用量格式不对')
  for (const [identity, row] of Object.entries(rows)) {
    const four = row?.合计 as unknown as Record<string, unknown> | undefined
    if (!four || !['输入', '缓存读', '缓存写', '输出'].every((k) => Number.isFinite(four[k]))) throw new Error('这一天的用量格式不对')
    const mark = identity.slice(identity.indexOf(':') + 1)
    out.set(mark, (out.get(mark) ?? 0) + fourTotal(normalizeFour(row.合计)))
  }
  return out
}

export class StaffCounter {
  private readonly seen = new Map<string, { 样子: string; 数: unknown }>()
  /** 每位最早的记录是哪天：对话读不出时，还知道他那时在不在。 */
  private readonly since = new Map<string, string>()
  /** 每件活的对话什么时候开头：只会往后加，记住就不用再读。 */
  private readonly starts = new Map<string, string>()

  constructor(private readonly place: Place) {}

  read(now: Date): 员工情况 {
    const 今天 = beijingDay(now)
    const base = { 今天, 更新时间: now.toISOString() }
    const folders = foldersOf(this.place)
    if (folders.读不出) return { ...base, 读不出: '文件夹', 部门: [], 名单: [] }
    const start = readStart(this.place)?.起算日
    const { 存档, 部门: departments } = new Departments(this.place, () => folders.名单.find((x) => x.项.总管)?.id).read()
    const deptOf = new Map(departments.flatMap((d) => d.名单.map((p) => [p.员工, d.名字] as const)))
    const hired = new Map(hiredList(this.place).map((h) => [h.id, h.时间]))
    const tokens = this.tokenDays(start, 今天)
    const 名单 = folders.名单.map(({ id, dir, 项 }): 员工账 => {
      const e: 员工账 = {
        id, 身份: 项.身份, 名字: 项.名字 ?? id, 日期: 今天, 天: {}, 定时: {}, 分身: {}, 量: {},
        ...(项.总管 ? { 总管: true as const } : {}), ...(项.外形 ? { 外形: 项.外形 } : {}),
        ...(deptOf.has(id) ? { 部门: deptOf.get(id)! } : {})
      }
      let read = false
      try {
        read = this.fill(e, dir, 今天, tokens)
      } catch { /* 文件夹列不出来，也是没读到 */ }
      if (read) {
        if (e.头天) this.since.set(e.身份, e.头天)
      } else {
        // 数到一半读不出的，前面数到的也不算；只留下最早哪天，免得翻着的那个月没了
        const days = [e.头天, this.since.get(e.身份)].filter((d): d is string => !!d).sort()
        Object.assign(e, { 没读到: true, 天: {}, 定时: {}, 分身: {}, 量: {} }, days[0] ? { 头天: days[0] } : {})
        delete e.派活
        delete e.派活待查
        if (days[0]) this.since.set(e.身份, days[0]) // 接着又读不出，也还记得
      }
      e.日期 = this.cameOn(e, dir, hired.get(id), 今天)
      return e
    })
    return {
      ...base, ...(start ? { 起算日: start } : {}), ...(tokens.缺.length ? { 缺量: tokens.缺 } : {}),
      部门: departments.map((d) => d.名字), ...(存档 === '好' ? {} : { 部门没读到: true as const }), 名单,
      ...(名单.length && 名单.every((e) => e.没读到) ? { 读不出: '记录' as const } : {})
    }
  }

  /** 数一位；对话读不全就返回 false。 */
  private fill(e: 员工账, dir: string, today: string, tokens: Tokens): boolean {
    const clones = list(path.join(dir, '分身')).filter((x) => x.isDirectory() && !x.name.startsWith('.')).map((x) => path.join(dir, '分身', x.name))
    const marks: string[] = []
    const known = (day: string | undefined) => { if (day && day <= today && (!e.头天 || day < e.头天)) e.头天 = day }
    const add = (to: Counts, day: string, n: number) => {
      if (day > today) return false
      bump(to, 月份(day), n)
      known(day)
      return true
    }
    let whole = true
    let 派活: Counts | undefined = {}
    let unsure = 0
    for (const who of [dir, ...clones]) {
      const mark = folderMark(who)
      if (mark) marks.push(mark)
      const months: Counts = {}
      for (const talk of this.talks(who)) {
        if (talk.坏) whole = false
        known(talk.最早)
        for (const [day, n] of Object.entries(talk.天)) if (add(months, day, n)) bump(e.天, day, n)
        for (const [day, n] of Object.entries(talk.定时)) add(e.定时, day, n)
      }
      if (who !== dir) for (const month of Object.keys(months)) bump(e.分身, month)
      if (派活) try {
        // 每件活算在它头一次开工的那天，就是那件活自己的对话头一条：只会往后加，续做、搬家都不会变。
        // 不拿台账的「经过」定日子：它只留最近 40 条，续做多了头一条会被挤掉。还没开工就撤掉的不算派到后台。
        for (const job of this.jobs(who)) {
          const at = this.began(who, job.UUID)
          if (at) add(派活, beijingDay(at), 1)
          else if (at === '' || job.开过工) {
            unsure++
            known(job.痕迹)
          }
        }
      } catch {
        派活 = undefined // 台账坏了只少这一样，写「没读到」，不写 0
      }
    }
    for (const [day, by] of tokens.天) for (const mark of marks) if (by.get(mark)) add(e.量, day, by.get(mark)!)
    if (!派活) return whole
    e.派活 = 派活
    if (unsure) e.派活待查 = unsure
    return whole
  }

  private talks(dir: string): Talk[] {
    return list(path.join(dir, '对话')).filter((x) => SEG.test(x.name)).map((x): Talk => {
      try {
        return this.once(safePath(dir, path.join('对话', x.name)), (file) => countTalk(fs.readFileSync(file)))
      } catch {
        return { 天: {}, 定时: {}, 坏: true }
      }
    })
  }

  /** 只记台账本身；开没开工、哪天开的每次现看，单独补回一件活的对话也跟得上。 */
  private jobs(dir: string): Job[] {
    try {
      return this.once(path.join(dir, '活', '台账.json'), () => readJobs(dir))
    } catch (err) {
      if (missing(err)) return [] // 没派过活；没权限、坏了照样抛
      throw err
    }
  }

  /** 一件活的对话头一条是什么时候。还没开工（没有对话）是 undefined，头一条认不出是空字，没权限照样抛。 */
  private began(dir: string, uuid: string): string | undefined {
    const file = path.join(dir, '活', uuid, '对话', '0001.jsonl')
    const old = this.starts.get(file)
    if (old) return old
    let fd: number
    try {
      fd = fs.openSync(file, 'r')
    } catch (err) {
      if (missing(err)) return undefined
      throw err
    }
    try {
      const head = Buffer.alloc(256)
      const at = SINCE.exec(head.toString('utf8', 0, fs.readSync(fd, head)))?.[1] ?? ''
      if (!beijingDay(at)) return ''
      this.starts.set(file, at)
      return at
    } finally {
      fs.closeSync(fd)
    }
  }

  /** 从起算那天起每天的 Token。过去的日子每天都该有一份（没用也有），缺一天、读不出、标着没统计到，那个月就算缺数。 */
  private tokenDays(start: string | undefined, today: string): Tokens {
    const out: Tokens = { 天: [], 缺: [] }
    if (!start) return this.startBroken() ? { 天: [], 缺: ['全部'] } : out
    const dir = path.join(usageDir(this.place), '日')
    const lost = new Set<string>()
    for (let day = start; day <= today; day = 加天(day, 1)) {
      try {
        out.天.push([day, this.once(path.join(dir, `${day}.json`), (file) => countTokens(fs.readFileSync(file, 'utf8')))])
      } catch (err) {
        if (day < today || !missing(err)) lost.add(月份(day)) // 今天的可能还没开始统计
      }
    }
    return { ...out, 缺: [...lost].sort() }
  }

  /** 起算日没读出来：是还没开始统计，还是记它的文件坏了。 */
  private startBroken(): boolean {
    try {
      fs.lstatSync(settingsFile(this.place))
      return true
    } catch (err) {
      return !missing(err)
    }
  }

  /** 入职记录只认文件夹名，同名的旧人也在里面：文件夹比那次入职还晚才有的，那条就不是他的，看文件夹哪天建的。
   *  搬来的文件夹比自己的记录还新，照最早那条记录算。 */
  private cameOn(e: 员工账, dir: string, hired: string | undefined, today: string): string {
    let born = ''
    try {
      const made = fs.statSync(dir).birthtimeMs
      born = beijingDay(hired && Date.parse(hired) >= made ? hired : made)
    } catch { /* 文件夹刚没了 */ }
    return [born, e.头天].filter((d): d is string => !!d && d <= today).sort()[0] ?? today
  }

  /** 文件没变过就用上次数好的。 */
  private once<T>(file: string, count: (file: string) => T): T {
    const st = fs.statSync(file, { bigint: true })
    const 样子 = `${st.ino}:${st.size}:${st.mtimeNs}`
    const old = this.seen.get(file)
    if (old?.样子 === 样子) return old.数 as T
    const 数 = count(file)
    this.seen.set(file, { 样子, 数 })
    return 数
  }
}
