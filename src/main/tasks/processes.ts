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

function parseRows(output: string): ProcessInfo[] | undefined {
  const rows: ProcessInfo[] = []
  for (const row of output.trim().split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(.*)$/.exec(row)
    if (!match) return
    rows.push({ pid: Number(match[1]), ppid: Number(match[2]), group: Number(match[3]), started: match[4]!, command: match[5]! })
  }
  return rows
}

function snapshot(): ProcessInfo[] | undefined {
  try {
    return parseRows(execFileSync('/bin/ps', PS_ARGS, PS_OPTIONS))
  } catch {
    return undefined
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
  private revision = 0
  private polling = false
  private written?: string

  constructor(state: string, options: ProcessOptions = {}) {
    this.file = path.join(state, '子活进程.json')
    this.read = options.snapshot ?? snapshot
    this.wait = options.wait ?? waitGone
  }

  async recover(): Promise<void> {
    if (this.records.size) return
    const leftovers: ProcessInfo[] = []
    try {
      const saved: Record[] = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      for (const record of saved) {
        if (!Array.isArray(record?.processes)) continue
        leftovers.push(...record.processes.filter((p) => Number.isInteger(p?.pid) && p.pid > 1 &&
          typeof p.started === 'string' && typeof p.command === 'string'))
      }
    } catch {
      return
    }
    const rows = this.read()
    if (!rows) return
    await Promise.allSettled(leftovers.filter((p) => same(p, rows.find((row) => row.pid === p.pid)))
      .map((p) => this.wait(p.pid, () => same(p, this.read()?.find((row) => row.pid === p.pid)))))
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
    if (!this.collect()) return false
    const record = this.records.get(run)
    await Promise.all((record?.processes ?? []).map((p) => this.wait(p.pid, () => {
      return same(p, this.read()?.find((row) => row.pid === p.pid))
    })))
    return this.collect() && this.release(run)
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
