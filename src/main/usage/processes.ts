import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { BrainId } from '../../shared/types'
import type { Place } from '../paths'
import { parseRows, snapshotOutputAsync, type ProcessInfo } from '../tasks/processes'
import { readClaudeProcessSession, claudeRoot } from './claude'
import { codexFileSessionId, codexRoot, extractCodexSessionId } from './codex'
import { dshRoots } from './dsh'
import { beijingDay, processLedgerFile } from './day'
import { forEachLine } from './dedupe'
import { collectGarbage } from './gc'
import { noteSession, processLedgerLine, readBrainProcesses } from './ledger'
import type { BrainProcessEntry, UsageRoute } from './types'

// 一看程序名就知道是大脑的命令行：没认出来也照旧记一条「没认出」。
const BRAIN_PROGRAMS = /^(claude|codex|dsh|deepseek-harness|deepseek)$/i
// node / bun 只是可能被大脑当运行时：查到大脑会话目录里的文件才进账，员工跑的普通小程序一条不记。
const RUNTIME_PROGRAMS = /^(node|bun)$/i
const LSOF_CHUNK = 20
const RETRY_MS = 5_000

export interface ProcessPollResult {
  认下: number
  没认出: number
  毫秒: number
}

export interface ProcessDiscoveryOptions {
  place: Place
  now: () => Date
  env?: NodeJS.ProcessEnv
  home?: string
  snapshot?: () => ProcessInfo[] | undefined | Promise<ProcessInfo[] | undefined>
  lsof?: (pids: number[]) => string | undefined | Promise<string | undefined>
}

interface Tracked {
  员工: string
  员工身份: string
  名字: string
  程序: string
  进程号: number
  启动时刻: string
  最后看到: string
  会话号?: string
  大脑?: BrainId
  认下: boolean
  /** 有大脑凭据、但没认出会话号：才算「没认出」。 */
  疑似?: boolean
  已查?: boolean
  上次查询?: number
}

interface LedgerLine extends Partial<Tracked> {
  时间?: string
  大脑?: BrainId
}

function isPromise<T>(value: T | Promise<T> | undefined): value is Promise<T> {
  return typeof (value as { then?: unknown } | undefined)?.then === 'function'
}

function programOf(info: ProcessInfo): string {
  const name = path.basename(info.command.trim().split(/\s+/)[0] ?? '')
  return name.toLowerCase()
}

function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function defaultLsof(pids: number[]): Promise<string | undefined> {
  // 放到子进程里查，别把主进程按住；lsof 有些进程没打开目标文件时也会以非 0 退出，stdout 照样收。
  // p 进程号、f 文件描述符（cwd/txt 等也在这列）、n 路径、a 打开方式：只把「写打开的普通文件」当凭据，
  // 员工跑脚本把会话目录当工作目录、或只读打开一份日志，都不算大脑。
  return new Promise((resolve) => {
    execFile('/usr/sbin/lsof', ['-a', '-p', pids.join(','), '-F', 'pfna'], {
      encoding: 'utf8',
      timeout: 1500,
      maxBuffer: 2 * 1024 * 1024,
      env: { ...process.env, LC_ALL: 'C' }
    }, (_error, stdout) => resolve(typeof stdout === 'string' ? stdout : undefined))
  })
}

function safePath(file: string): string {
  try {
    return fs.realpathSync.native(file)
  } catch {
    return path.resolve(file)
  }
}

function insideReal(rootReal: string, realFile: string): boolean {
  const rel = path.relative(rootReal, realFile)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}

/** 每轮只算一次大脑会话目录的真实路径；每个候选文件也只解析一次。 */
function brainRoots(place: Place, env: NodeJS.ProcessEnv, home: string): { codex: string[]; dsh: string[] } {
  const root = codexRoot(env, home)
  return {
    // sessions / archived_sessions 自己也可能是指向别处的链接，两个子目录各自解析一次（不只在 CODEX_HOME 顶层解析）。
    codex: [safePath(path.join(root, 'sessions')), safePath(path.join(root, 'archived_sessions'))],
    dsh: dshRoots(place, env, home).map((x) => safePath(x))
  }
}

function underAny(roots: string[], realFile: string): boolean {
  return roots.some((root) => insideReal(root, realFile))
}

interface LsofEntry {
  名字: string
  /** lsof 的文件描述符：普通打开的文件是数字，工作目录/程序库是 cwd、txt 这类。 */
  描述符?: string
  /** 打开方式：r 读、w 写、u 读写；cwd 这类是空的。 */
  模式?: string
}

/** 只认「写打开的普通文件」；替身只给文件名、没给描述符的，按普通文件算。 */
function writableFile(entry: LsofEntry): boolean {
  if (!entry.名字) return false
  if (entry.描述符 === undefined) return true
  if (!/^\d/.test(entry.描述符)) return false
  if (entry.模式 === undefined) return true
  return /[wu]/.test(entry.模式)
}

function parseLsof(output: string | undefined): Map<number, LsofEntry[]> {
  const map = new Map<number, LsofEntry[]>()
  if (!output) return map
  let pid: number | undefined
  let entry: LsofEntry | undefined
  for (const line of output.split('\n')) {
    if (!line) continue
    const tag = line[0]
    if (tag === 'p') {
      const n = Number(line.slice(1))
      if (Number.isInteger(n)) {
        pid = n
        entry = undefined
        if (!map.has(n)) map.set(n, [])
      }
    } else if (pid !== undefined && tag === 'f') {
      entry = { 名字: '', 描述符: line.slice(1) }
      map.get(pid)!.push(entry)
    } else if (pid !== undefined && tag === 'a' && entry) {
      entry.模式 = line.slice(1).trim()
    } else if (pid !== undefined && tag === 'n') {
      if (entry) {
        entry.名字 = line.slice(1)
        entry = undefined
      } else if (line.slice(1)) {
        // 老输出/测试替身只给了路径，没有 f、a 行：按普通文件算。
        map.get(pid)!.push({ 名字: line.slice(1) })
      }
    }
  }
  return map
}

function readProcessLedger(place: Place): Map<string, Tracked> {
  const out = new Map<string, Tracked>()
  let text = ''
  try {
    text = fs.readFileSync(processLedgerFile(place), 'utf8')
  } catch {
    return out
  }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    let o: LedgerLine
    try {
      o = JSON.parse(line) as LedgerLine
    } catch {
      continue
    }
    if (typeof o.进程号 !== 'number' || typeof o.启动时刻 !== 'string' || typeof o.员工 !== 'string') continue
    const key = `${o.进程号}:${o.启动时刻}`
    const prev = out.get(key)
    out.set(key, {
      员工: o.员工,
      员工身份: typeof o.员工身份 === 'string' ? o.员工身份 : prev?.员工身份 ?? o.员工,
      名字: typeof o.名字 === 'string' ? o.名字 : prev?.名字 ?? o.员工,
      程序: typeof o.程序 === 'string' ? o.程序 : prev?.程序 ?? '',
      进程号: o.进程号,
      启动时刻: o.启动时刻,
      最后看到: typeof o.最后看到 === 'string' ? o.最后看到 : prev?.最后看到 ?? new Date().toISOString(),
      会话号: typeof o.会话号 === 'string' ? o.会话号 : prev?.会话号,
      大脑: o.大脑 ?? prev?.大脑,
      认下: o.认下 === true || prev?.认下 === true,
      疑似: o.疑似 === true || prev?.疑似 === true ||
        BRAIN_PROGRAMS.test(typeof o.程序 === 'string' ? o.程序 : prev?.程序 ?? '')
    })
  }
  return out
}

/** 认员工另起的命令行：复用 tasks 的 ps 快照，新进程才查一条合并 lsof，不存命令行。 */
export class UsageProcesses {
  private readonly place: Place
  private readonly now: () => Date
  private readonly env: NodeJS.ProcessEnv
  private readonly home: string
  private readonly read?: () => ProcessInfo[] | undefined | Promise<ProcessInfo[] | undefined>
  private readonly readText: () => Promise<string | undefined>
  private readonly lsof: (pids: number[]) => string | undefined | Promise<string | undefined>
  private tracked: Map<string, Tracked> | undefined

  constructor(opts: ProcessDiscoveryOptions) {
    this.place = opts.place
    this.now = opts.now
    this.env = opts.env ?? process.env
    this.home = opts.home ?? os.homedir()
    this.read = opts.snapshot
    this.readText = snapshotOutputAsync
    this.lsof = opts.lsof ?? defaultLsof
  }

  private trackedMap(): Map<string, Tracked> {
    if (!this.tracked) this.tracked = readProcessLedger(this.place)
    return this.tracked
  }

  /** 有没有活的大脑或认过的进程；用 kill(0) 查，空闲时不跑 ps。 */
  hasWork(): boolean {
    for (const entry of readBrainProcesses(this.place).进程) if (alive(entry.进程号)) return true
    for (const entry of this.trackedMap().values()) if (alive(entry.进程号)) return true
    return false
  }

  async poll(): Promise<ProcessPollResult> {
    const startedAt = Date.now()
    // 自检只算主进程真正被占用的时间：await 等待子进程的时间不算。
    let waited = 0
    const wait = async <T>(pending: Promise<T>): Promise<T> => {
      const before = Date.now()
      try {
        return await pending
      } finally {
        waited += Date.now() - before
      }
    }
    let rows: ProcessInfo[] | undefined
    if (this.read) {
      const pendingRead = this.read()
      rows = isPromise(pendingRead) ? await wait(pendingRead) : pendingRead
    } else {
      // 等 ps 的时间不算；拿到输出后的解析仍算主进程占用，不能漏计。
      const output = await wait(this.readText())
      rows = output === undefined ? undefined : parseRows(output)
    }
    if (!rows) return { 认下: 0, 没认出: 0, 毫秒: Math.max(0, Date.now() - startedAt - waited) }
    const byPid = new Map(rows.map((p) => [p.pid, p]))
    const tracked = this.trackedMap()
    for (const [key, entry] of tracked) if (!byPid.has(entry.进程号)) tracked.delete(key)

    const children = new Map<number, ProcessInfo[]>()
    for (const row of rows) {
      const list = children.get(row.ppid) ?? []
      list.push(row)
      children.set(row.ppid, list)
    }

    interface Root {
      entry: Pick<BrainProcessEntry, '员工' | '员工身份' | '名字' | '文件夹' | '大脑'>
    }
    const roots: Array<{ pid: number; root: Root }> = []
    const brain = readBrainProcesses(this.place)
    for (const entry of brain.进程) {
      const row = byPid.get(entry.进程号)
      if (!row) continue
      if (entry.启动 && row.started !== entry.启动) continue
      roots.push({ pid: entry.进程号, root: { entry } })
    }
    for (const entry of tracked.values()) {
      if (!entry.认下) continue
      const row = byPid.get(entry.进程号)
      if (!row || row.started !== entry.启动时刻) continue
      roots.push({
        pid: entry.进程号,
        root: { entry: { 员工: entry.员工, 员工身份: entry.员工身份, 名字: entry.名字, 大脑: entry.大脑 ?? 'claude' } }
      })
    }

    const owner = new Map<number, Root>()
    for (const { pid, root } of roots) {
      if (owner.has(pid)) continue
      owner.set(pid, root)
      const queue = [...(children.get(pid) ?? [])]
      while (queue.length) {
        const child = queue.pop()!
        if (owner.has(child.pid)) continue
        owner.set(child.pid, root)
        queue.push(...(children.get(child.pid) ?? []))
      }
    }

    const candidates: ProcessInfo[] = []
    for (const [pid, root] of owner) {
      if (roots.some((r) => r.pid === pid)) continue
      const row = byPid.get(pid)
      if (!row) continue
      const program = programOf(row)
      if (!BRAIN_PROGRAMS.test(program) && !RUNTIME_PROGRAMS.test(program)) continue
      // 原来要活过 5 秒才查；采样也是 5 秒一次，5～10 秒就结束的命令会整条漏掉。
      // 换成看到候选就立即试一次凭据，没认出的再按 30 秒重查。
      const saved = tracked.get(`${pid}:${row.started}`)
      if (saved?.认下) continue
      candidates.push(row)
    }

    let recognized = 0
    const unresolved: ProcessInfo[] = []
    const claudeRoots = new Set<string>([claudeRoot(this.env, this.home)])
    for (const row of candidates) {
      const root = owner.get(row.pid)!
      const entry = root.entry
      const program = programOf(row)
      const key = `${row.pid}:${row.started}`
      const saved = tracked.get(key)
      let sessionId: string | undefined
      for (const base of claudeRoots) {
        const got = readClaudeProcessSession(base, row.pid)
        if (got?.会话号) {
          sessionId = got.会话号
          break
        }
      }
      if (sessionId) {
        if (!this.record(entry, row, sessionId, 'claude')) continue
        tracked.set(key, {
          员工: entry.员工,
          员工身份: entry.员工身份,
          名字: entry.名字,
          程序: program,
          进程号: row.pid,
          启动时刻: row.started,
          最后看到: this.now().toISOString(),
          会话号: sessionId,
          认下: true
        })
        recognized += 1
        continue
      }
      // Claude 进程只认 sessions/<pid>.json，不走 lsof；没查到会话也照「真像大脑」记一条没认出，之后每轮再试。
      if (/^claude$/i.test(program)) {
        if (!saved) {
          tracked.set(key, {
            员工: entry.员工,
            员工身份: entry.员工身份,
            名字: entry.名字,
            程序: program,
            进程号: row.pid,
            启动时刻: row.started,
            最后看到: this.now().toISOString(),
            认下: false,
            疑似: true
          })
          this.recordUnresolved(entry, row)
        } else {
          saved.最后看到 = this.now().toISOString()
          saved.已查 = true
        }
        continue
      }
      const nowMs2 = this.now().getTime()
      if (!saved?.上次查询 || nowMs2 - saved.上次查询 >= RETRY_MS) unresolved.push(row)
      if (!saved) {
        const fresh: Tracked = {
          员工: entry.员工,
          员工身份: entry.员工身份,
          名字: entry.名字,
          程序: program,
          进程号: row.pid,
          启动时刻: row.started,
          最后看到: this.now().toISOString(),
          认下: false
        }
        tracked.set(key, fresh)
        // 程序名本身就是大脑：认不出会话也算「真像大脑却没认出来」。
        // node / bun 先不写账，等 lsof 查到大凭据再说；普通小程序到此为止。
        if (BRAIN_PROGRAMS.test(program)) {
          this.recordUnresolved(entry, row)
          fresh.疑似 = true
        }
      } else {
        saved.最后看到 = this.now().toISOString()
        saved.已查 = true
      }
    }

    let found = 0
    // 先查最久没查过的，进程超过 20 个时每轮轮着来。
    unresolved.sort((a, b) => (tracked.get(`${a.pid}:${a.started}`)?.上次查询 ?? 0) - (tracked.get(`${b.pid}:${b.started}`)?.上次查询 ?? 0))
    const chunk = unresolved.slice(0, LSOF_CHUNK)
    if (chunk.length) {
      const pendingPaths = this.lsof(chunk.map((x) => x.pid))
      const entries = parseLsof(isPromise(pendingPaths) ? await wait(pendingPaths) : pendingPaths)
      const roots = brainRoots(this.place, this.env, this.home)
      for (const row of chunk) {
        const t = tracked.get(`${row.pid}:${row.started}`)
        if (t) t.上次查询 = this.now().getTime()
        const root = owner.get(row.pid)!
        const entry = root.entry
        const seen = entries.get(row.pid) ?? []
        let sessionId: string | undefined
        let brain: BrainId | undefined
        let brainFile = false
        for (const file of seen) {
          // 工作目录、程序库、只读打开的文件都不算：必须是这个进程自己写打开的大脑文件。
          if (!writableFile(file)) continue
          const real = safePath(file.名字)
          const inCodex = underAny(roots.codex, real)
          const inDsh = underAny(roots.dsh, real)
          if (inCodex && /\.jsonl$/i.test(real)) {
            brainFile = true
            sessionId = codexFileSessionId(real) || extractCodexSessionId(real)
            brain = 'codex'
            break
          }
          if (inDsh && /\/session\.lock$/i.test(real)) {
            brainFile = true
            sessionId = path.basename(path.dirname(real))
            brain = 'dsh'
            break
          }
          // 会话目录里别的文件（比如 Codex 的状态文件）：认不出会话号，但这条进程确实像大脑。
          if (inCodex || inDsh) brainFile = true
        }
        if (sessionId && brain && this.record(entry, row, sessionId, brain)) {
          const t = tracked.get(`${row.pid}:${row.started}`)
          if (t) {
            t.会话号 = sessionId
            t.认下 = true
            t.大脑 = brain
          }
          found += 1
        } else if (brainFile) {
          // 找到了大脑的会话目录却对不上会话：这才是真的「没认出」，记一条，别每轮重复记。
          const t = tracked.get(`${row.pid}:${row.started}`)
          if (t && !t.疑似) {
            this.recordUnresolved(entry, row)
            t.疑似 = true
          }
        }
      }
    }
    recognized += found

    let unresolvedCount = 0
    for (const entry of tracked.values()) {
      if (!entry.认下 && entry.疑似 && byPid.has(entry.进程号)) unresolvedCount += 1
    }
    return { 认下: recognized, 没认出: unresolvedCount, 毫秒: Math.max(0, Date.now() - startedAt - waited) }
  }

  /** 记一条「真像大脑、但没认出会话号」；只记一次，重启后靠账行里的「疑似」不再重复。 */
  private recordUnresolved(entry: RootEntry, row: ProcessInfo): void {
    try {
      processLedgerLine(this.place, {
        时间: this.now().toISOString(),
        员工: entry.员工,
        员工身份: entry.员工身份,
        名字: entry.名字,
        程序: programOf(row),
        进程号: row.pid,
        启动时刻: row.started,
        最后看到: this.now().toISOString(),
        疑似: true,
        认下: false
      })
    } catch {
      // 进程账写不下不影响主流程
    }
  }

  private record(entry: RootEntry, row: ProcessInfo, sessionId: string, brain: BrainId): boolean {
    const route: UsageRoute = '另起命令行'
    try {
      noteSession(this.place, {
        员工: entry.员工,
        员工身份: entry.员工身份,
        名字: entry.名字,
        大脑: brain,
        会话号: sessionId,
        来路: route
      }, this.now())
    } catch {
      // 会话账写不下也不能挡住这一轮；下一轮再认。
      return false
    }
    try {
      const rootDir = brain === 'claude' ? claudeRoot(this.env, this.home) : codexRoot(this.env, this.home)
      processLedgerLine(this.place, {
        时间: this.now().toISOString(),
        员工: entry.员工,
        员工身份: entry.员工身份,
        名字: entry.名字,
        程序: programOf(row),
        进程号: row.pid,
        启动时刻: row.started,
        最后看到: this.now().toISOString(),
        会话号: sessionId,
        大脑: brain,
        认下: true,
        记录根目录: rootDir
      })
    } catch {
      // 进程账写不下不影响主流程
    }
    return true
  }
}

interface RootEntry {
  员工: string
  员工身份: string
  名字: string
  文件夹?: string
  大脑: BrainId
}

// 进程账只增不减（#48）：不再把每个进程都记进一张表。先用一张定长的位图找出「出现过不止一次」的进程，
// 只有这些（加上位图偶尔认错的几个）进表按最后一行算；只出现一次的进程直接计数。位图只会多认、不会漏认，数出来和逐个记一样。
const BLOOM_MIN_BYTES = 256 * 1024
const BLOOM_MAX_BYTES = 8 * 1024 * 1024

class SeenBits {
  private readonly bits: Uint32Array
  private readonly mask: number

  constructor(bytes: number) {
    let words = 1
    while (words * 4 < bytes) words *= 2
    this.bits = new Uint32Array(words)
    this.mask = words * 32 - 1
  }

  /** 记下这个键；之前（可能）记过就返回 true。 */
  testAndSet(key: string): boolean {
    let h1 = 0x811c9dc5
    let h2 = 0x9747b28c
    for (let i = 0; i < key.length; i++) {
      const c = key.charCodeAt(i)
      h1 = Math.imul(h1 ^ c, 0x01000193)
      h2 = Math.imul(h2 ^ c, 0x5bd1e995)
      h2 ^= h2 >>> 13
    }
    h2 |= 1
    let all = true
    for (let k = 0; k < 4; k++) {
      const bit = (h1 + Math.imul(k, h2)) & this.mask
      const word = bit >>> 5
      const flag = 1 << (bit & 31)
      if (!(this.bits[word]! & flag)) {
        all = false
        this.bits[word]! |= flag
      }
    }
    return all
  }
}

interface ProcessLine {
  key: string
  时间: string
  认下: boolean
}

function parseProcessLine(line: string): ProcessLine | undefined {
  if (!line.trim()) return undefined
  let o: LedgerLine
  try {
    o = JSON.parse(line) as LedgerLine
  } catch {
    return undefined
  }
  // 单独一行 null、数组这类：当坏行跳过，不能让整份账算成空的。
  if (!o || typeof o !== 'object') return undefined
  if (typeof o.进程号 !== 'number' || typeof o.启动时刻 !== 'string' || typeof o.时间 !== 'string') return undefined
  return { key: `${o.进程号}:${o.启动时刻}`, 时间: o.时间, 认下: o.认下 === true }
}

// 1992 年起北京时间一直是 UTC+8、没有夏令时：这段里同一个 UTC 小时一定落在同一天，按小时记住算过的日子，
// 不用每行都让时区格式器算一遍（几十万行时又慢又攒垃圾）。这段以外照旧逐个算。
const FIXED_FROM = Date.UTC(1992, 0, 1)
const FIXED_TO = Date.UTC(2100, 0, 1)
const HOUR_MS = 60 * 60 * 1000

function dayCache(): (time: string) => string {
  const byHour = new Map<number, string>()
  return (time) => {
    const ms = new Date(time).getTime()
    if (!(ms >= FIXED_FROM && ms < FIXED_TO)) return beijingDay(time)
    const hour = Math.floor(ms / HOUR_MS)
    let day = byHour.get(hour)
    if (day === undefined) {
      day = beijingDay(ms)
      byHour.set(hour, day)
    }
    return day
  }
}

// 逐行解析会攒下大量短命垃圾；几十万行一口气跑完时 V8 来不及收，隔一段手动收一次。
const COLLECT_EVERY_LINES = 20_000

export function processCounts(place: Place, bloomBytes?: number): Record<string, { 认下: number; 没认出: number }> {
  const file = processLedgerFile(place)
  let size: number
  try {
    size = fs.statSync(file).size
  } catch {
    return {}
  }
  const bits = new SeenBits(bloomBytes ?? Math.min(BLOOM_MAX_BYTES, Math.max(BLOOM_MIN_BYTES, Math.ceil(size / 16))))
  // 第一遍：哪些进程（可能）不止一行。
  const repeated = new Set<string>()
  // 第二遍：只出现一次的直接计数；其余同一进程以最后一行为准（第几天 × 2 + 认下）。
  const days: string[] = []
  const dayIndex = new Map<string, number>()
  const tally: Array<{ first: number; 认下: number; 没认出: number }> = []
  const last = new Map<string, { first: number; value: number }>()
  const indexOf = (day: string): number => {
    let index = dayIndex.get(day)
    if (index === undefined) {
      index = days.push(day) - 1
      dayIndex.set(day, index)
    }
    return index
  }
  const add = (index: number, at: number, ok: boolean): void => {
    const row = tally[index] ?? (tally[index] = { first: at, 认下: 0, 没认出: 0 })
    if (at < row.first) row.first = at
    if (ok) row.认下 += 1
    else row.没认出 += 1
  }
  const dayOf = dayCache()
  let lines = 0
  const tick = (): void => {
    lines += 1
    if (lines % COLLECT_EVERY_LINES === 0) collectGarbage()
  }
  try {
    // 进程账只增不减：逐行读，不把整份文本拿在手里。
    // 两遍都只读到开读前那一刻的大小：扫着时主程序还在往账里补行，两遍看到的不一样就会把同一进程算两次。
    forEachLine(file, (line) => {
      tick()
      const got = parseProcessLine(line)
      if (got && bits.testAndSet(got.key)) repeated.add(got.key)
    }, undefined, size)
    let at = 0
    forEachLine(file, (line) => {
      tick()
      const got = parseProcessLine(line)
      if (!got) return
      at += 1
      const index = indexOf(dayOf(got.时间))
      if (!repeated.has(got.key)) {
        add(index, at, got.认下)
        return
      }
      const prev = last.get(got.key)
      last.set(got.key, { first: prev?.first ?? at, value: index * 2 + (got.认下 ? 1 : 0) })
    }, undefined, size)
  } catch {
    // 读不了进程账：和以前一样当空的。
    return {}
  }
  for (const x of last.values()) add(x.value >> 1, x.first, (x.value & 1) === 1)
  // 日子的先后照「这一天第一个进程第一次出现」排，和逐个记时一样。
  const counts: Record<string, { 认下: number; 没认出: number }> = {}
  const order = tally.map((row, index) => ({ row, index })).filter((x) => x.row).sort((a, b) => a.row.first - b.row.first)
  for (const { row, index } of order) counts[days[index]!] = { 认下: row.认下, 没认出: row.没认出 }
  return counts
}

