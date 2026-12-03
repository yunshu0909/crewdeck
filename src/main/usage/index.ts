import { scanUsage } from './scan'
import { UsageProcesses } from './processes'
import { noteSession, rememberBrainProcess } from './ledger'
import { recordProcessCheck, recordScan, recordScanFailure } from './selfcheck'
import { startTimeOf } from '../tasks/processes'
import type { BrainProcessNote, ScanResult, SessionNote, UsageOptions } from './types'

export interface UsageStatistics {
  noteSession(note: SessionNote): void
  brainProcess(note: BrainProcessNote): void
  start(): void
  stop(): void
  tickScan(): Promise<void>
  tickProcesses(): void
}

const FIVE_MINUTES = 5 * 60 * 1000
const FIVE_SECONDS = 5 * 1000

export function createUsageStatistics(opts: UsageOptions): UsageStatistics {
  const now = opts.now
  const env = opts.env ?? process.env
  const processes = opts.processes ?? new UsageProcesses({ place: opts.place, now, env })
  const scanEvery = opts.scanEveryMs ?? (Number(env.CREWDECK_USAGE_TICK_MS) || FIVE_MINUTES)
  const processEvery = opts.processEveryMs ?? FIVE_SECONDS

  let scanTimer: NodeJS.Timeout | undefined
  let processTimer: NodeJS.Timeout | undefined
  let scanning = false
  let polling = false
  let started = false

  const ensureProcessTimer = (): void => {
    if (processTimer || !started) return
    if (!processes.hasWork?.()) return
    processTimer = setInterval(() => void tickProcesses(), processEvery)
    processTimer.unref()
  }

  const tickProcesses = async (): Promise<void> => {
    if (polling) return
    if (processes.hasWork && !processes.hasWork()) {
      if (processTimer) clearInterval(processTimer)
      processTimer = undefined
      return
    }
    polling = true
    try {
      const result = await processes.poll()
      if (result) recordProcessCheck(opts.place, result.毫秒, now())
    } catch (error) {
      console.error(`[crewdeck] 用量进程发现没跑成：${(error as Error).message}`)
    } finally {
      polling = false
    }
  }

  const tickScan = async (): Promise<void> => {
    if (scanning) return
    scanning = true
    try {
      const result = opts.spawnScan ? await opts.spawnScan() : await scanUsage({ place: opts.place, now, env })
      if (result) recordScan(opts.place, result.用时毫秒, result.峰值字节 ?? 0, now())
      else recordScanFailure(opts.place, '扫库子进程超时或异常退出，没给摘要', now())
    } catch (error) {
      console.error(`[crewdeck] 用量扫库没跑成：${(error as Error).message}`)
    } finally {
      scanning = false
    }
  }

  return {
    noteSession(note: SessionNote): void {
      try {
        noteSession(opts.place, note, now())
      } catch (error) {
        // 写不进账也绝不挡住开会话。
        console.error(`[crewdeck] 用量会话账没记下：${(error as Error).message}`)
      }
    },
    brainProcess(note: BrainProcessNote): void {
      try {
        const started = note.启动 ? note : { ...note, 启动: startTimeOf(note.进程号) }
        rememberBrainProcess(opts.place, started, now())
        ensureProcessTimer()
      } catch (error) {
        console.error(`[crewdeck] 用量大脑进程没记下：${(error as Error).message}`)
      }
    },
    start(): void {
      if (started) return
      started = true
      scanTimer = setInterval(() => void tickScan(), scanEvery)
      scanTimer.unref()
      ensureProcessTimer()
      void tickScan()
    },
    stop(): void {
      started = false
      if (scanTimer) clearInterval(scanTimer)
      if (processTimer) clearInterval(processTimer)
      scanTimer = undefined
      processTimer = undefined
    },
    tickScan,
    tickProcesses: () => void tickProcesses()
  }
}

export type { BrainProcessNote, ScanResult, SessionNote, UsageOptions } from './types'