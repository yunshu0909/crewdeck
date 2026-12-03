import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { BrainId } from '../../shared/types'
import { waitGone } from '../relay'

export interface ProcessInfo {
  pid: number
  ppid: number
  group: number
  started: string
  command: string
}

export type WatchProcess = (pid: number | undefined, ownsGroup: boolean) => void

export interface ProcessOptions {
  snapshot?: () => ProcessInfo[] | undefined
  wait?: (pid: number, stillOwned: () => boolean) => Promise<boolean>
}

interface Record {
  run: string
  brain: BrainId
  groups: number[]
  processes: ProcessInfo[]
}

// comm 只取程序名，不读取命令参数或环境。
const PS_ARGS = ['-axo', 'pid=,ppid=,pgid=,lstart=,comm=']
const PS_OPTIONS = {
  encoding: 'utf8', timeout: 1500, env: { ...process.env, LC_ALL: 'C' }
} as const
// 按记号收后代最多扫几轮：一直有新进程冒出来的，到顶照实报「还没收干净」，交给下一次收尾
const TAG_ROUNDS = 20

export function parseRows(output: string): ProcessInfo[] | undefined {
  const rows: ProcessInfo[] = []
  for (const row of output.trim().split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(.*)$/.exec(row)
    if (!match) return
    rows.push({ pid: Number(match[1]), ppid: Number(match[2]), group: Number(match[3]), started: match[4]!, command: match[5]! })
  }
  return rows
}

export function snapshot(): ProcessInfo[] | undefined {
  try {
    return parseRows(execFileSync('/bin/ps', PS_ARGS, PS_OPTIONS))
  } catch {
    return undefined
  }
}

/**
 * 异步版快照：只把 ps 的原始输出交回来，解析留给调用方在计时区间里做。
 * 用量每 5 秒看一次进程，不把主进程按住；派活自己的同步/轮询行为不变。
 */
export function snapshotOutputAsync(): Promise<string | undefined> {
  return new Promise((resolve) => {
    try {
      execFile('/bin/ps', PS_ARGS, PS_OPTIONS, (error, output) => {
        resolve(error ? undefined : String(output))
      })
    } catch {
      // 有些进程启动错误会同步抛出，当成没读到
      resolve(undefined)
    }
  })
}

/** 和大进程快照同一个 lstart 格式，用来防进程号复用。 */
export function startTimeOf(pid: number): string {
  try {
    return execFileSync('/bin/ps', ['-p', String(pid), '-o', 'lstart='], { encoding: 'utf8', timeout: 1500, env: { ...process.env, LC_ALL: 'C' } }).trim()
  } catch {
    return ''
  }
}

function same(a: ProcessInfo, b?: ProcessInfo): boolean {
  return a.pid === b?.pid && a.started === b.started && a.command === b.command
}

export class TaskProcesses {
  private readonly file: string
  private readonly records = new Map<string, Record>()
  private readonly pending = new Map<string, Map<number, boolean>>()
  private readonly read: NonNullable<ProcessOptions['snapshot']>
  private readonly wait: NonNullable<ProcessOptions['wait']>
  private readonly live: boolean
  private revision = 0
  private polling = false
  private written?: string

  constructor(state: string, options: ProcessOptions = {}) {
    this.file = path.join(state, '子活进程.json')
    this.read = options.snapshot ?? snapshot
    this.wait = options.wait ?? waitGone
    this.live = this.read === snapshot
  }

  async recover(): Promise<void> {
    if (this.records.size) return
    let saved: Record[] = []
    try {
      saved = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Record[]
    } catch {
      return
    }
    if (!Array.isArray(saved)) return
    const rows = this.read()
    if (!rows) return
    // 测试注入的假进程表没有真进程可等，照原来的单次等待走；真机才边等边重扫
    if (!this.live) {
      const leftovers: ProcessInfo[] = []
      for (const record of saved) {
        if (!Array.isArray(record?.processes)) continue
        leftovers.push(...record.processes.filter((p) => Number.isInteger(p?.pid) && p.pid > 1 &&
          typeof p.started === 'string' && typeof p.command === 'string'))
      }
      await Promise.allSettled(leftovers.filter((p) => same(p, rows.find((row) => row.pid === p.pid)))
        .map((p) => this.wait(p.pid, () => same(p, this.read()?.find((row) => row.pid === p.pid)))))
      return
    }
    const runs: string[] = []
    const tokenOnly: string[] = []
    for (const record of saved) {
      if (!record || typeof record.run !== 'string' || !Array.isArray(record.processes)) continue
      const processes = record.processes.filter((p) => Number.isInteger(p?.pid) && p.pid > 1 &&
        typeof p.started === 'string' && typeof p.command === 'string')
      const groups = Array.isArray(record.groups) ? record.groups.filter((g) => Number.isInteger(g) && g > 1) : []
      tokenOnly.push(record.run)
      // 带头进程的身份还对得上的才认这一笔；只认组号不认进程的旧账不再拿来杀（组号可能已分给别人）
      const matching = processes.filter((p) => same(p, rows.find((row) => row.pid === p.pid)))
      if (!matching.length) continue
      this.records.set(record.run, { run: record.run, brain: record.brain, groups, processes })
      this.pending.set(record.run, new Map())
      runs.push(record.run)
    }
    // 上一轮崩溃时还活着的帮手：一边等它退，一边盯着它收尾期新起的后代（哪怕已经换了独立进程组）
    for (const run of runs) await this.drainLive(run)
    // 带头进程已经没了、但收尾期起的后代还活着的：按这一件的记号收（不碰只留旧组号的记录）
    for (const run of tokenOnly) await this.killTagged(run)
    // 只写掉这次收干净的旧账；这期间新派活的登记不能被抹掉
    this.save()
  }

  watch(run: string, brain: BrainId): WatchProcess {
    this.records.set(run, { run, brain, groups: [], processes: [] })
    const pending = new Map<number, boolean>()
    this.pending.set(run, pending)
    return (pid, ownsGroup) => {
      if (!pid || !this.records.has(run)) return
      const rows = this.read()
      if (rows) {
        const row = rows.find((p) => p.pid === pid)
        const record = this.records.get(run)!
        if (row) record.processes.push(row)
      }
      pending.set(pid, ownsGroup)
      this.collect(rows)
    }
  }

  /** 先保住进程身份，再在关闭、重挂与下一次发话之间持续认领后代。 */
  collect(rows = this.read()): boolean {
    this.revision++
    if (!rows) return false
    const byPid = new Map(rows.map((p) => [p.pid, p]))
    for (const record of this.records.values()) {
      const known = new Set(record.processes.filter((p) => same(p, byPid.get(p.pid))).map((p) => p.pid))
      const groups = new Set(record.groups)
      for (const [pid, isolated] of this.pending.get(record.run) ?? []) {
        const row = byPid.get(pid)
        if (!row || (!known.has(pid) && row.ppid !== process.pid)) continue
        known.add(pid)
        if (isolated && row.group === pid) groups.add(pid)
      }
      this.pending.get(record.run)?.clear()
      // A matching member anchors discovery. A numeric group alone might have been reused.
      const anchored = new Set(rows.filter((p) => known.has(p.pid) && groups.has(p.group)).map((p) => p.group))
      for (let added = true; added;) {
        added = false
        for (const row of rows) {
          if (!known.has(row.pid) && (known.has(row.ppid) || anchored.has(row.group))) {
            known.add(row.pid)
            added = true
          }
        }
      }
      record.groups = [...groups].filter((group) => rows.some((p) => p.group === group))
      record.processes = rows.filter((p) => known.has(p.pid))
    }
    this.save()
    return true
  }

  /** 周期扫描不阻塞窗口，且不能覆盖启动或关闭时采到的更新快照。 */
  poll(onScanned: () => void): void {
    if (this.read !== snapshot) {
      if (this.collect()) onScanned()
      return
    }
    if (this.polling) return
    this.polling = true
    const revision = this.revision
    try {
      execFile('/bin/ps', PS_ARGS, PS_OPTIONS, (err, output) => {
        this.polling = false
        if (err || revision !== this.revision) return
        const rows = parseRows(output)
        if (rows && this.collect(rows)) onScanned()
      })
    } catch {
      // 有些进程启动错误会同步抛出，留给下一次扫描重试。
      this.polling = false
    }
  }

  async drain(run: string): Promise<boolean> {
    if (!this.live) {
      if (!this.collect()) return false
      const record = this.records.get(run)
      await Promise.all((record?.processes ?? []).map((p) => this.wait(p.pid, () => {
        return same(p, this.read()?.find((row) => row.pid === p.pid))
      })))
      return this.collect() && this.release(run)
    }
    return this.drainLive(run)
  }

  /** 真机的收尾：先等已知进程，再按这一件的记号把收尾期新起的（含换过进程组的）后代收掉。 */
  private async drainLive(run: string): Promise<boolean> {
    const tracked = new Set<number>()
    let waits: Array<Promise<boolean>> = []
    const waitOne = (p: ProcessInfo) => this.wait(p.pid, () => {
      return same(p, this.read()?.find((row) => row.pid === p.pid))
    })
    const tick = () => {
      this.collect()
      for (const p of this.records.get(run)?.processes ?? []) {
        if (tracked.has(p.pid)) continue
        tracked.add(p.pid)
        waits.push(waitOne(p))
      }
    }
    tick()
    // 常见情况：帮手已经先退了、清单也空了。只补一次记号扫描（收它起完就撒手的后代）
    if (!(this.records.get(run)?.processes.length ?? 0) && !(this.records.get(run)?.groups.length ?? 0) &&
      !(this.pending.get(run)?.size ?? 0)) {
      return await this.killTagged(run) && this.collect() && this.release(run)
    }
    await Promise.allSettled(waits)
    waits = []
    await this.killTagged(run)
    tick()
    if (waits.length) await Promise.allSettled(waits)
    return await this.killTagged(run) && this.collect() && this.release(run)
  }

  /**
   * 后台帮手和它起的后代都带着这一件的记号：收尾时按记号扫一遍，换过进程组的也找得到。
   * 扫全机要零点几秒，异步跑、不按住主进程；扫不了（ps 出错、超时）交回 undefined。
   */
  private scanTagged(run: string): Promise<number[] | undefined> {
    if (!this.live) return Promise.resolve([])
    return new Promise((resolve) => {
      const done = (out: string | undefined) => {
        if (out === undefined) return resolve(undefined)
        const needle = `CREWDECK_TASK_TOKEN=${run}`
        const pids: number[] = []
        for (const line of out.split('\n')) {
          if (!line.includes(needle)) continue
          const pid = Number(line.trim().split(/\s+/)[0])
          if (Number.isInteger(pid) && pid > 1 && pid !== process.pid) pids.push(pid)
        }
        resolve(pids)
      }
      try {
        execFile('/bin/ps', ['eww', '-axo', 'pid=,command='], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 10000 },
          (error, out) => done(error ? undefined : String(out)))
      } catch {
        done(undefined)
      }
    })
  }

  /**
   * ps 先拿进程名单、再一个个读记号：扫到之后、杀掉之前它又起的下一步，这一遍看不见；读到它之前就退了的那一步，
   * 这一遍也没有记号。所以杀过东西之后要连着两遍扫空（中间隔一小会儿）才算干净，最多 TAG_ROUNDS 遍；
   * 到顶还有返回 false，照「还没收干净」报。
   */
  private async killTagged(run: string): Promise<boolean> {
    let killed = false
    let quiet = 0
    for (let round = 0; round < TAG_ROUNDS; round++) {
      const pids = await this.scanTagged(run)
      // 扫不了：还没杀过东西的照旧当没扫到（不卡住收尾）；杀过的确认不了，照「还没收干净」报
      if (!pids) return !killed
      if (!pids.length) {
        if (!killed || ++quiet >= 2) return true
        await new Promise((r) => setTimeout(r, 100))
        continue
      }
      killed = true
      quiet = 0
      for (const pid of pids) {
        try {
          process.kill(pid, 'SIGKILL')
        } catch {
          // 已经没了
        }
      }
      await Promise.all(pids.map((pid) => this.wait(pid, () => true)))
    }
    return false
  }

  release(run: string): boolean {
    const record = this.records.get(run)
    if (record?.processes.length || record?.groups.length || this.pending.get(run)?.size) return false
    this.records.delete(run)
    this.pending.delete(run)
    this.save()
    return true
  }

  private save(): void {
    const records = [...this.records.values()].filter((r) => r.processes.length || r.groups.length)
    if (!records.length && this.written === undefined && !fs.existsSync(this.file)) return
    const text = JSON.stringify(records)
    if (text === this.written) return
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      const tmp = `${this.file}.${process.pid}.tmp`
      fs.writeFileSync(tmp, text, { mode: 0o600 })
      fs.renameSync(tmp, this.file)
      this.written = text
    } catch (error) {
      console.error(`[crewdeck] 子活进程未记下：${(error as Error).message}`)
    }
  }
}
