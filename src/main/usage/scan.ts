import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { rememberCloneSessionByIdentity, syncCloneArchives } from '../clones/store'
import type { Place } from '../paths'
import { claudeRoot, discoverClaude, ingestClaudeLines, markClaudeMissing } from './claude'
import { codexRoot, discoverCodex, ingestCodexLines, markCodexMissing } from './codex'
import { beijingDay, beijingHour, ensureUsageDir, finalizeDay, loadState, readDayFile, saveState, settingsFile, stateFile, usageDir, writeDayFile, dayHasUsage } from './day'
import { discoverDsh, dshRoots, ingestDshLines, markDshMissing, readDshFile } from './dsh'
import { scanAgy } from './agy'
import { processCounts } from './processes'
import { readNewLines, statSafe } from './dedupe'
import { backfillSessions, rememberCloneChains } from './ledger'
import type { LedgerEntry, ScanOptions, ScanResult, UsageState } from './types'

export interface UsageSettings {
  起算时刻: string
  时区: string
  算法版本: number
  警告?: string[]
}

function creationFallback(place: Place): Date {
  for (const file of [stateFile(place), usageDir(place)]) {
    try {
      const st = fs.statSync(file)
      return new Date(st.birthtimeMs || st.mtimeMs || Date.now())
    } catch {
      // 继续往下找
    }
  }
  return new Date()
}

/** 起算时刻第一次写死；文件坏了用状态文件创建时间兜底并记警告，不悄悄重置。 */
export function ensureSettings(place: Place, now: Date): UsageSettings {
  try {
    const o = JSON.parse(fs.readFileSync(settingsFile(place), 'utf8')) as Partial<UsageSettings>
    if (typeof o?.起算时刻 === 'string' && Number.isFinite(Date.parse(o.起算时刻)) && o.时区 === 'Asia/Shanghai') {
      return { 起算时刻: o.起算时刻, 时区: 'Asia/Shanghai', 算法版本: Number(o.算法版本) || 1, ...(Array.isArray(o.警告) ? { 警告: o.警告 } : {}) }
    }
    throw new Error('设置文件内容不对')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      const fallback = creationFallback(place)
      const settings: UsageSettings = {
        起算时刻: fallback.toISOString(),
        时区: 'Asia/Shanghai',
        算法版本: 1,
        警告: [`设置文件坏了，用状态文件创建时间 ${fallback.toISOString()} 兜底：${(error as Error).message}`]
      }
      try {
        fs.renameSync(settingsFile(place), `${settingsFile(place)}.坏-${Date.now()}`)
      } catch {
        // 留不下旧文件的副本也要保住能被读到的设置
      }
      atomicSettings(place, settings)
      return settings
    }
  }
  const settings: UsageSettings = { 起算时刻: now.toISOString(), 时区: 'Asia/Shanghai', 算法版本: 1 }
  atomicSettings(place, settings)
  return settings
}

function atomicSettings(place: Place, settings: UsageSettings): void {
  ensureUsageDir(place)
  const file = settingsFile(place)
  const tmp = `${file}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(settings), { mode: 0o600 })
    fs.renameSync(tmp, file)
  } finally {
    try {
      fs.rmSync(tmp, { force: true })
    } catch {
      // 临时文件清不掉不要紧
    }
  }
}

function markPresent(state: UsageState, brain: 'claude' | 'codex' | 'dsh', session: string): void {
  const key = `${brain}:${session}`
  const bucket = state.会话桶[key]
  if (bucket) bucket.源已不在 = false
  if (brain === 'codex' && state.codex[key]) state.codex[key]!.源已不在 = false
  if (brain === 'dsh' && state.dsh[key]) state.dsh[key]!.源已不在 = false
}

function ledgerMissing(ledger: LedgerEntry[], seen: Set<string>, brain: 'claude' | 'codex' | 'dsh'): string[] {
  return ledger.filter((e) => e.大脑 === brain && !seen.has(e.会话号)).map((e) => e.会话号)
}

function dueDays(state: UsageState, now: Date, startDay: string): string[] {
  const today = beijingDay(now)
  const yesterday = beijingDay(now.getTime() - 24 * 60 * 60 * 1000)
  const hour = beijingHour(now)
  const days = new Set<string>([
    ...Object.keys(state.覆盖),
    ...Object.values(state.会话桶).flatMap((b) => Object.keys(b.天)),
    ...Object.keys(state.迟到)
  ])
  const out: string[] = []
  for (const day of days) {
    if (state.定稿[day]) continue
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue
    if (day < startDay) continue
    if (day >= today) continue
    if (day === yesterday && hour < 1) continue
    out.push(day)
  }
  return out.sort()
}

/** 起算之后、还没到「今天」的空白天：没有扫过、也没有任何草稿，写成「没统计到」。 */
function emptyDays(state: UsageState, now: Date, startDay: string): string[] {
  const today = beijingDay(now)
  const yesterday = beijingDay(now.getTime() - 24 * 60 * 60 * 1000)
  const hour = beijingHour(now)
  const last = hour >= 1 ? yesterday : beijingDay(Date.parse(yesterday + 'T00:00:00+08:00') - 24 * 60 * 60 * 1000)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDay)) return []
  const out: string[] = []
  for (let ms = Date.parse(startDay + 'T00:00:00+08:00'); ; ms += 24 * 60 * 60 * 1000) {
    const day = beijingDay(ms)
    if (!day || day > last) break
    if (state.定稿[day] || state.覆盖[day] || dayHasUsage(state, day)) continue
    out.push(day)
  }
  return out
}

function updateProcessCounts(state: UsageState, place: Place, ledger: LedgerEntry[]): void {
  const fromProcess = processCounts(place)
  const fromLedger: Record<string, number> = {}
  for (const e of ledger) {
    if (e.来路 !== '另起命令行' || e.子代理) continue
    const day = beijingDay(e.时间)
    fromLedger[day] = (fromLedger[day] ?? 0) + 1
  }
  for (const day of new Set([...Object.keys(fromProcess), ...Object.keys(fromLedger)])) {
    state.命令行[day] = {
      认下: fromLedger[day] ?? fromProcess[day]?.认下 ?? 0,
      没认出: fromProcess[day]?.没认出 ?? 0
    }
  }
}

export async function scanUsage(opts: ScanOptions): Promise<ScanResult> {
  const startedAt = Date.now()
  const now = opts.now()
  const at = now.toISOString()
  const env = opts.env ?? process.env
  const home = opts.home ?? os.homedir()
  ensureUsageDir(opts.place)
  const settings = ensureSettings(opts.place, now)
  const startMs = Date.parse(settings.起算时刻)
  const startDay = beijingDay(settings.起算时刻)
  const state = loadState(opts.place)
  const errors: string[] = []
  const ledger = backfillSessions(opts.place, { now })
  // 旧分身的对话归档逐行流过补读：只在扫库子进程里做，主进程关停不再整份同步读。
  try {
    await syncCloneArchives(opts.place)
  } catch {
    // 补读失败不影响扫库；下一轮重试
  }
  const today = beijingDay(now)
  const coverage = state.覆盖[today] ?? (state.覆盖[today] = { 首次: at, 最后: at })
  coverage.最后 = at

  let fileCount = 0
  let usageCount = 0

  const claudeEntries = ledger.filter((e) => e.大脑 === 'claude')
  if (claudeEntries.length) {
    const root = claudeRoot(env, home)
    const found = discoverClaude(root, ledger)
    errors.push(...found.错误)
    let order = 0
    const seenFiles = new Set<string>()
    for (const file of found.文件) {
      const read = readLines(file.文件, state)
      if (read.error) {
        errors.push(read.error)
        continue
      }
      seenFiles.add(file.文件)
      fileCount += 1
      if (read.reset) order = 0
      const got = ingestClaudeLines(state, file, read.lines, startMs, order)
      order = got.顺序
      usageCount += got.用量
      markPresent(state, 'claude', file.分会话号)
    }
    // 每个会话小计各自认自己的源文件：主文件还在不能掩盖子代理文件没了。
    for (const [key, bucket] of Object.entries(state.会话桶)) {
      if (!key.startsWith('claude:')) continue
      if (bucket.文件) bucket.源已不在 = !seenFiles.has(bucket.文件)
      else if (!found.在.has(bucket.会话号)) markClaudeMissing(state, bucket.会话号)
    }
    for (const id of ledgerMissing(ledger, found.在, 'claude')) {
      if (state.会话桶[`claude:${id}`]) markClaudeMissing(state, id)
    }
  }

  const codexEntries = ledger.filter((e) => e.大脑 === 'codex')
  if (codexEntries.length) {
    const root = codexRoot(env, home)
    const found = discoverCodex(root, ledger, state)
    errors.push(...found.错误)
    for (const file of found.文件) {
      const read = readLines(file.文件, state)
      if (read.error) {
        errors.push(read.error)
        continue
      }
      fileCount += 1
      usageCount += ingestCodexLines(state, file, read.lines, startMs, now.getTime()).用量
      markPresent(state, 'codex', file.会话号)
    }
    for (const [key, saved] of Object.entries(state.codex)) {
      if (!key.startsWith('codex:')) continue
      const id = key.slice('codex:'.length)
      if (!saved.文件.length) continue
      if (!found.在.has(id)) markCodexMissing(state, id)
      else {
        saved.源已不在 = false
        if (state.会话桶[key]) state.会话桶[key]!.源已不在 = false
      }
    }
  }

  const dshEntries = ledger.filter((e) => e.大脑 === 'dsh')
  if (dshEntries.length) {
    const roots = dshRoots(opts.place, env, home)
    const found = discoverDsh(roots, ledger, state)
    errors.push(...found.错误)
    for (const file of found.文件) {
      const read = readDshFile(file.文件)
      if (read.error) {
        errors.push(read.error)
        continue
      }
      // 只看第一行判断这份日志解不解得出来；剩下的边解边喂，不堆整个数组。
      const iterator = read.lines[Symbol.iterator]()
      const first = iterator.next()
      if (first.done && (statSafe(file.文件)?.size ?? 0) > 0) {
        errors.push(`DSH 日志解不出内容：${file.文件}`)
        continue
      }
      const remaining = function* (): Generator<string> {
        if (!first.done) yield first.value
        for (let next = iterator.next(); !next.done; next = iterator.next()) yield next.value
      }
      fileCount += 1
      usageCount += ingestDshLines(state, file, remaining(), startMs).用量
      markPresent(state, 'dsh', file.会话号)
    }
    for (const [key, saved] of Object.entries(state.dsh)) {
      if (!key.startsWith('dsh:')) continue
      const id = key.slice('dsh:'.length)
      if (!saved.文件.length) continue
      if (!found.在.has(id)) markDshMissing(state, id)
      else {
        saved.源已不在 = false
        if (state.会话桶[key]) state.会话桶[key]!.源已不在 = false
      }
    }
  }

  // Antigravity：接头逐句记在 Crewdeck 自己状态目录里的用量文件
  const agy = scanAgy(state, opts.place, ledger, startMs)
  errors.push(...agy.错误)
  fileCount += agy.文件
  usageCount += agy.用量

  updateProcessCounts(state, opts.place, ledger)

  // 旧分身主对话派出的子代理：把「父会话 → 分身」的证据留给以后（父会话当天没量、跨日也能认）。
  try {
    rememberCloneChains(opts.place, state)
  } catch {
    // 证据补不下不影响扫库
  }

  const fixed: string[] = []
  if (!errors.length) {
    for (const day of dueDays(state, now, startDay)) {
      if (!dayHasUsage(state, day) && !state.覆盖[day]) continue
      const status = finalizeDay(state, day, at)
      if (status) fixed.push(day)
    }
    for (const day of emptyDays(state, now, startDay)) {
      state.定稿[day] = { 定稿时刻: at, 状态: '没统计到' }
      fixed.push(day)
    }
  }

  saveState(opts.place, state)

  // 定稿的日子只在不改数字的前提下补迟到记录；今天和还没定稿的日子照常刷新。
  const write = new Set<string>([today, ...fixed])
  for (const day of Object.keys(state.覆盖)) if (!state.定稿[day]) write.add(day)
  for (const day of Object.keys(state.迟到)) write.add(day)
  // 上次定稿后日文件没写成、或只留下旧草稿（例如扫库子进程被杀）：照状态投影补回来。
  for (const day of Object.keys(state.定稿)) {
    const existing = readDayFile(opts.place, day)
    if (!existing || existing.状态 !== state.定稿[day]!.状态 || existing.定稿时刻 !== state.定稿[day]!.定稿时刻) write.add(day)
  }
  for (const day of Object.keys(state.会话桶).flatMap((k) => Object.keys(state.会话桶[k]!.天))) {
    if (!state.定稿[day]) write.add(day)
  }
  for (const day of [...write].sort()) {
    writeDayFile(opts.place, day, at, state, day === startDay ? settings.起算时刻 : undefined)
  }

  return {
    日期: today,
    错误: errors,
    定稿: fixed,
    文件: fileCount,
    会话: Object.keys(state.会话桶).length,
    用量: usageCount,
    用时毫秒: Date.now() - startedAt,
    峰值字节: process.resourceUsage().maxRSS * 1024
  }
}

function readLines(file: string, state: UsageState): {
  lines: string[]
  reset: boolean
  error?: string
} {
  const got = readNewLines(file, state.文件[file])
  if (got.state) state.文件[file] = got.state
  return { lines: got.lines, reset: got.reset, ...(got.error ? { error: got.error } : {}) }
}

export function scanSummaryLine(result: ScanResult): string {
  return `USAGE_SCAN_RESULT ${JSON.stringify(result)}`
}