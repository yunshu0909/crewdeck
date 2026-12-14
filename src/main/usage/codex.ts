import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { LedgerEntry } from './types'
import { readFirstLine, readJsonLine, safeRealpath, walkFiles } from './dedupe'
import { contribute, lateRecord } from './day'
import {
  emptyFour,
  fourTotal,
  sessionKey,
  type CodexSession,
  type Four,
  type RawFields,
  type UsageState
} from './types'

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const UUID_AT_END = new RegExp(`(${UUID})$`, 'i')
const TWO_AT_END = new RegExp(`(${UUID})_(${UUID})$`, 'i')
const REPLAY_WINDOW_MS = 5000

export function codexRoot(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  const raw = env.CODEX_HOME?.trim()
  return raw ? path.resolve(raw) : path.join(home, '.codex')
}

/** 从文件首行认真正的会话号；读不出才退回文件名。命令行认会话时用它，避免把续写副本的后缀当成新会话。 */
export function codexFileSessionId(file: string): string {
  return parseMeta(readFirstLine(file), file).id
}

export function extractCodexSessionId(file: string): string {
  const stem = path.basename(file).replace(/\.jsonl$/i, '')
  return (stem.match(UUID_AT_END)?.[1] ?? stem).toLowerCase()
}

function filenameParent(file: string): { parent: string; child: string } | undefined {
  const stem = path.basename(file).replace(/\.jsonl$/i, '')
  const m = stem.match(TWO_AT_END)
  if (!m) return undefined
  return { parent: m[1]!.toLowerCase(), child: m[2]!.toLowerCase() }
}

interface CodexMeta {
  id: string
  父?: string
  forkedFrom?: string
  时间?: number
}

function parseMeta(line: string | undefined, file: string): CodexMeta {
  const o = readJsonLine(line ?? '')
  const payload = (o?.payload && typeof o.payload === 'object' ? o.payload : {}) as Record<string, unknown>
  const id = typeof payload.id === 'string' ? payload.id
    : typeof payload.session_id === 'string' ? payload.session_id
      : typeof payload.sessionId === 'string' ? payload.sessionId
        : typeof o?.id === 'string' ? o.id
          : extractCodexSessionId(file)
  const forkedFrom = typeof payload.forked_from_id === 'string' ? payload.forked_from_id
    : typeof payload.forkedFromId === 'string' ? payload.forkedFromId
      : undefined
  const ts = o?.timestamp ?? payload.timestamp
  const time = typeof ts === 'number' ? ts : typeof ts === 'string' ? Date.parse(ts) : undefined
  const hint = filenameParent(file)
  return {
    id: id.toLowerCase(),
    ...(hint ? { 父: hint.parent } : {}),
    ...(forkedFrom ? { forkedFrom: forkedFrom.toLowerCase() } : {}),
    ...(Number.isFinite(time) ? { 时间: time } : {})
  }
}

export interface CodexFileInfo {
  文件: string
  会话号: string
  父?: string
  forkedFrom?: string
  员工: string
  员工身份: string
  名字: string
  来路: LedgerEntry['来路']
  层级: number
  上一层?: string
  记录根目录: string
}

export interface CodexDiscovery {
  文件: CodexFileInfo[]
  在: Set<string>
  错误: string[]
}

/** 扫 sessions 和 archived_sessions；按 session_meta.id 归并，子会话顺着 forked_from / 文件名接上去。 */
export function discoverCodex(root: string, ledger: LedgerEntry[], state: UsageState): CodexDiscovery {
  const out: CodexDiscovery = { 文件: [], 在: new Set(), 错误: [] }
  const known = new Map<string, LedgerEntry>()
  for (const e of ledger) if (e.大脑 === 'codex' && !known.has(e.会话号.toLowerCase())) known.set(e.会话号.toLowerCase(), e)
  if (!known.size) return out
  const realRoot = safeRealpath(root)
  const roots = [path.join(realRoot, 'sessions'), path.join(realRoot, 'archived_sessions')]
  const all: Array<{ file: string; meta: CodexMeta }> = []
  const seen = new Set<string>()
  for (const base of roots) {
    if (!fs.existsSync(base)) continue
    const walked = walkFiles(base, (name) => name.toLowerCase().endsWith('.jsonl'))
    out.错误.push(...walked.errors)
    for (const file of walked.files) {
      let real = file
      try {
        real = fs.realpathSync.native(file)
      } catch {
        continue
      }
      if (seen.has(real)) continue
      seen.add(real)
      let meta = state.codexMeta[real]
      let stat: fs.Stats | undefined
      try {
        stat = fs.statSync(real)
      } catch {
        continue
      }
      if (!meta || meta.大小 !== stat.size || meta.修改 !== stat.mtimeMs) {
        const first = readFirstLine(real)
        const parsed = parseMeta(first, real)
        meta = { ...parsed, 大小: stat.size, 修改: stat.mtimeMs, ...(meta?.模型 ? { 模型: meta.模型 } : {}) }
        state.codexMeta[real] = meta
      }
      all.push({ file: real, meta: { id: meta.id, ...(meta.父 ? { 父: meta.父 } : {}), ...(meta.forkedFrom ? { forkedFrom: meta.forkedFrom } : {}), ...(meta.时间 ? { 时间: meta.时间 } : {}) } })
    }
  }

  interface Resolved {
    id: string
    entry: LedgerEntry
    level: number
    parent?: string
    forkedFrom?: string
  }
  const resolved = new Map<string, Resolved>()
  for (const [id, entry] of known) resolved.set(id, { id, entry, level: 1 })

  let changed = true
  while (changed) {
    changed = false
    for (const item of all) {
      const id = item.meta.id
      if (resolved.has(id)) continue
      const parentId = item.meta.forkedFrom ?? item.meta.父
      // 同一 session_meta.id 的续写文件：已经是这个会话。
      if (parentId && resolved.has(parentId)) {
        const parent = resolved.get(parentId)!
        resolved.set(id, { id, entry: parent.entry, level: parent.level + 1, parent: parentId, ...(item.meta.forkedFrom ? { forkedFrom: item.meta.forkedFrom } : {}) })
        changed = true
        continue
      }
      // 文件名提示父会话，但 meta.id 可能等于父（续写副本）：按续写算同一个会话。
      // 这里不认新会话，别碰 changed：清成 false 会盖掉本轮前面认下的，不动点提前停。
      if (item.meta.父 && resolved.has(item.meta.父) && item.meta.id === item.meta.父) continue
      if (item.meta.父 && resolved.has(item.meta.父)) {
        const parent = resolved.get(item.meta.父)!
        resolved.set(id, { id, entry: parent.entry, level: parent.level + 1, parent: item.meta.父 })
        changed = true
        continue
      }
      // 文件名里带已知会话号：归到那个会话，避免把续写副本当成新会话。
      const stem = path.basename(item.file).replace(/\.jsonl$/i, '')
      const suffix = stem.match(UUID_AT_END)?.[1]?.toLowerCase()
      if (suffix && resolved.has(suffix) && item.meta.id === suffix) continue
    }
  }

  for (const item of all) {
    const hit = resolved.get(item.meta.id)
    if (!hit) continue
    out.在.add(hit.id)
    out.文件.push({
      文件: item.file,
      会话号: hit.id,
      父: hit.parent,
      ...(item.meta.forkedFrom ? { forkedFrom: item.meta.forkedFrom } : {}),
      员工: hit.entry.员工,
      员工身份: hit.entry.员工身份,
      名字: hit.entry.名字,
      来路: hit.entry.来路,
      层级: hit.level,
      ...(hit.parent ? { 上一层: hit.parent } : {}),
      记录根目录: realRoot
    })
  }
  out.文件.sort((a, b) => a.层级 - b.层级 || a.文件.localeCompare(b.文件))
  return out
}

interface TokenSnapshot {
  时间: number
  输入: number
  缓存读: number
  缓存写: number
  输出: number
  总: number
  原始: RawFields
}

function snapshotOf(o: Record<string, unknown>): TokenSnapshot | undefined {
  if (o.type !== 'event_msg') return undefined
  const payload = (o.payload && typeof o.payload === 'object' ? o.payload : {}) as Record<string, unknown>
  if (payload.type !== 'token_count') return undefined
  const info = (payload.info && typeof payload.info === 'object' ? payload.info : {}) as Record<string, unknown>
  const usage = (info.total_token_usage && typeof info.total_token_usage === 'object' ? info.total_token_usage : undefined) as Record<string, unknown> | undefined
  if (!usage) return undefined
  const ts = o.timestamp
  const time = typeof ts === 'number' ? ts : typeof ts === 'string' ? Date.parse(ts) : NaN
  if (!Number.isFinite(time)) return undefined
  const n = (v: unknown): number => {
    const x = Number(v)
    return Number.isFinite(x) && x > 0 ? Math.floor(x) : 0
  }
  const input = n(usage.input_tokens)
  const cached = Math.min(n(usage.cached_input_tokens), input)
  const output = n(usage.output_tokens)
  const four: Four = {
    输入: Math.max(0, input - cached),
    缓存读: cached,
    缓存写: 0,
    输出: output
  }
  return {
    时间: time, ...four,
    总: fourTotal(four),
    原始: {
      input_tokens: input,
      cached_input_tokens: cached,
      output_tokens: output,
      total_tokens: n(usage.total_tokens)
    }
  }
}

// 共用一个格式器：每条事件新建一个会攒下大量原生内存（#48）。
const BEIJING_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
})

function beijingDayOf(ms: number): string {
  const p = BEIJING_DAY.formatToParts(new Date(ms))
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? '00'
  return `${get('year')}-${get('month')}-${get('day')}`
}

function totalOf(x: Four): number {
  return fourTotal(x)
}

function initialize(state: UsageState, info: CodexFileInfo, first: TokenSnapshot, now: number): CodexSession {
  const key = sessionKey('codex', info.会话号)
  const forkParent = info.父 ?? info.forkedFrom
  const parent = forkParent ? state.codex[sessionKey('codex', forkParent)] : undefined
  let estimate = false
  let skipTo: number | undefined
  if (forkParent && !info.forkedFrom) {
    // 只有文件名线索：核不出前缀就按 5 秒窗兜底，标估算。
    estimate = true
    skipTo = first.时间 + REPLAY_WINDOW_MS
  } else if (forkParent && !parent) {
    // 显式分叉但父会话文件不在这轮扫描里：只能从自己的首条算，标估算。
    estimate = true
  }
  const session: CodexSession = {
    员工: info.员工,
    员工身份: info.员工身份,
    名字: info.名字,
    大脑: 'codex',
    会话号: info.会话号,
    来路: info.来路,
    层级: info.层级,
    ...(info.上一层 ? { 上一层: info.上一层 } : {}),
    记录根目录: info.记录根目录,
    累计: emptyFour(),
    原始累计: { 输入: 0, 缓存读: 0, 输出: 0 },
    模型: '未知模型',
    首见: first.时间,
    最后时间: first.时间,
    ...(estimate ? { 估算: true } : {}),
    ...(skipTo ? { 跳过到: skipTo } : {}),
    ...(forkParent ? { fork父: forkParent, fork待定: true } : {}),
    文件: [info.文件],
    最近快照: [],
    已见快照: {},
    已见累计: {}
  }
  state.codex[key] = session
  if (info.上一层) {
    state.父子 ??= {}
    state.父子[key] = info.上一层
  }
  now
  return session
}

export interface CodexIngestResult {
  用量: number
}

/** 喂 Codex 行：先求累计差，再按快照自己的时间切天；同一会话跨文件/续写按高水位去重。 */
export function ingestCodexLines(
  state: UsageState,
  info: CodexFileInfo,
  lines: string[],
  startMs: number,
  now: number
): CodexIngestResult {
  let session = state.codex[sessionKey('codex', info.会话号)]
  if (session?.上一层) {
    state.父子 ??= {}
    state.父子[sessionKey('codex', session.会话号)] = session.上一层
  }
  let count = 0
  const meta = state.codexMeta[info.文件]
  let contextModel = meta?.模型 ?? '未知模型'
  for (const line of lines) {
    const o = readJsonLine(line)
    if (!o) continue
    if (o.type === 'turn_context') {
      const payload = (o.payload && typeof o.payload === 'object' ? o.payload : {}) as Record<string, unknown>
      if (typeof payload.model === 'string' && payload.model.trim()) {
        contextModel = payload.model
        if (state.codexMeta[info.文件]) state.codexMeta[info.文件]!.模型 = contextModel
      }
      continue
    }
    if (o.type === 'session_meta') {
      const payload = (o.payload && typeof o.payload === 'object' ? o.payload : {}) as Record<string, unknown>
      if (typeof payload.forked_from_id === 'string' && session) {
        info.forkedFrom = payload.forked_from_id
      }
      continue
    }
    const snap = snapshotOf(o)
    if (!snap) continue
    if (!session) {
      session = initialize(state, info, snap, now)
      if (contextModel !== '未知模型') session.模型 = contextModel
    }
    if (!session.文件.includes(info.文件)) session.文件.push(info.文件)
    if (state.codexMeta[info.文件] && contextModel !== '未知模型') state.codexMeta[info.文件]!.模型 = contextModel
    if (!session.模型 || session.模型 === '未知模型') {
      // turn_context 可能在这条后面才出现；先留未知模型，后续快照会跟上。
    }
    const rawNow = {
      输入: Number(snap.原始.input_tokens) || 0,
      缓存读: Number(snap.原始.cached_input_tokens) || 0,
      输出: Number(snap.原始.output_tokens) || 0
    }
    const rawKey = `${rawNow.输入}:${rawNow.缓存读}:${rawNow.输出}`
    const snapKey = `${snap.时间}:${rawKey}`
    const seen = session.已见快照 ?? (session.已见快照 = {})
    const seenRaw = session.已见累计 ?? (session.已见累计 = {})
    if (seen[snapKey]) continue
    if (session.fork待定 && session.fork父) {
      const parent = state.codex[sessionKey('codex', session.fork父)]
      if (parent?.已见累计?.[rawKey]) {
        // 父会话里出现过的累计值：这是回放前缀，只把它当基线，不计用量。
        session.累计 = { 输入: snap.输入, 缓存读: snap.缓存读, 缓存写: 0, 输出: snap.输出 }
        session.原始累计 = rawNow
        session.最后时间 = snap.时间
        seen[snapKey] = true
        seenRaw[rawKey] = true
        const recent = session.最近快照 ?? (session.最近快照 = [])
        recent.push({ 时间: snap.时间, 输入: snap.输入, 缓存读: snap.缓存读, 输出: snap.输出, 原始: rawNow })
        continue
      }
      session.fork待定 = false
      if (!info.forkedFrom) session.估算 = true
    }
    seen[snapKey] = true
    seenRaw[rawKey] = true
    if (session.跳过到 !== undefined && snap.时间 < session.跳过到) {
      session.累计 = { 输入: snap.输入, 缓存读: snap.缓存读, 缓存写: 0, 输出: snap.输出 }
      session.原始累计 = rawNow
      session.最后时间 = snap.时间
      continue
    }
    let prev = session.累计
    let prevRaw = session.原始累计 ?? { 输入: 0, 缓存读: 0, 输出: 0 }
    if (rawNow.输入 < prevRaw.输入 || rawNow.输出 < prevRaw.输出) {
      // 计数器重置：从零重新起基线，这一条自己算新增，不从负数里倒扣。
      prev = emptyFour()
      prevRaw = { 输入: 0, 缓存读: 0, 输出: 0 }
    }
    const nextRaw = {
      输入: Math.max(prevRaw.输入, rawNow.输入),
      缓存读: Math.max(prevRaw.缓存读, rawNow.缓存读),
      输出: Math.max(prevRaw.输出, rawNow.输出)
    }
    const addedCache = Math.min(nextRaw.输入 - prevRaw.输入, nextRaw.缓存读 - prevRaw.缓存读)
    const nextInput = Math.max(prev.输入, nextRaw.输入 - nextRaw.缓存读)
    const nextCache = Math.max(prev.缓存读, nextRaw.缓存读)
    const nextOutput = Math.max(prev.输出, nextRaw.输出)
    const delta: Four = {
      输入: Math.max(0, nextRaw.输入 - prevRaw.输入 - addedCache),
      缓存读: Math.max(0, addedCache),
      缓存写: 0,
      输出: Math.max(0, nextRaw.输出 - prevRaw.输出)
    }
    const rawDelta: RawFields = {
      input_tokens: Math.max(0, nextRaw.输入 - prevRaw.输入),
      cached_input_tokens: Math.max(0, nextRaw.缓存读 - prevRaw.缓存读),
      output_tokens: Math.max(0, nextRaw.输出 - prevRaw.输出),
      total_tokens: Math.max(0, nextRaw.输入 - prevRaw.输入) + Math.max(0, nextRaw.输出 - prevRaw.输出)
    }
    session.累计 = { 输入: nextInput, 缓存读: nextCache, 缓存写: 0, 输出: nextOutput }
    session.原始累计 = nextRaw
    session.最后时间 = snap.时间
    const recent = session.最近快照 ?? (session.最近快照 = [])
    recent.push({ 时间: snap.时间, 输入: nextInput, 缓存读: nextCache, 输出: nextOutput, 原始: nextRaw })
    if (recent.length > 40) recent.splice(0, recent.length - 40)
    if (snap.时间 < startMs || fourTotal(delta) <= 0) continue
    const meta = {
      员工: session.员工,
      员工身份: session.员工身份,
      名字: session.名字,
      大脑: 'codex' as const,
      会话号: session.会话号,
      来路: session.来路,
      层级: session.层级,
      ...(session.上一层 ? { 上一层: session.上一层 } : {}),
      记录根目录: session.记录根目录
    }
    const day = beijingDayOf(snap.时间)
    if (state.定稿[day]) {
      lateRecord(state, day, {
        员工: session.员工,
        员工身份: session.员工身份,
        名字: session.名字,
        大脑: 'codex',
        会话号: session.会话号,
        来路: session.来路,
        模型: contextModel || '未知模型',
        时间: new Date(snap.时间).toISOString(),
        四项: delta,
        原因: '定稿后收到会话累计新增，定稿数字不改'
      })
    } else if (contribute(state, meta, day, contextModel || '未知模型', delta, rawDelta)) {
      count += 1
    }
  }
  return { 用量: count }
}

export function markCodexMissing(state: UsageState, session: string): void {
  const bucket = state.会话桶[sessionKey('codex', session)]
  if (bucket) bucket.源已不在 = true
  const saved = state.codex[sessionKey('codex', session)]
  if (saved) saved.源已不在 = true
}
