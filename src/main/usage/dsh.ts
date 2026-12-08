import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import type { LedgerEntry } from './types'
import { walkFiles } from './dedupe'
import { contribute, lateRecord, removeContribution } from './day'
import { collectGarbage } from './gc'
import { decompressFirstFrame, splitZstdFrames } from './zstd'
import { emptyFour, fourTotal, sessionKey, type DshStep, type Four, type RawFields, type UsageState } from './types'

const LOG_NAME = /^session(?:\.v(\d+))?\.jsonl\.zstd$/i

export function dshRoots(place: { state: string }, env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string[] {
  const roots = [path.join(place.state, 'dsh', 'home', 'sessions')]
  const own = env.DSH_HOME?.trim()
  if (own) roots.push(path.join(path.resolve(own), 'sessions'))
  roots.push(path.join(home, '.dsh', 'sessions'))
  return [...new Set(roots)]
}

export interface DshFileInfo {
  文件: string
  会话号: string
  父?: string
  员工: string
  员工身份: string
  名字: string
  来路: LedgerEntry['来路']
  层级: number
  上一层?: string
  记录根目录: string
  继承事件数: number
}

export interface DshDiscovery {
  文件: DshFileInfo[]
  在: Set<string>
  错误: string[]
}

interface Header {
  id: string
  父?: string
  inherited: number
  depth: number
  cwd?: string
  dir: string
  generation: number
  file: string
  mtime: number
  rootIndex: number
}

const FIRST_FRAME_BYTES = 4 * 1024

/**
 * 只取第一帧：会话头就在第一帧里（本机实测 180～274 字节）。
 * 先读 4 KB，首帧没读完再按 8 倍加；只有首帧大到要整份时才回落整份读。
 */
function readFirstFrame(file: string): Buffer {
  // 打不开要让 headerOf 走原来的跳过分支，不能拿空头去压过同目录还能读的旧代。
  const fd = fs.openSync(file, 'r')
  try {
    const size = fs.fstatSync(fd).size
    let want = Math.min(FIRST_FRAME_BYTES, size)
    for (;;) {
      const buf = Buffer.alloc(want)
      let got = 0
      while (got < want) {
        const n = fs.readSync(fd, buf, got, want - got, got)
        if (n <= 0) break
        got += n
      }
      const prefix = buf.subarray(0, got)
      // 读到实际 EOF（文件被截短或本来就这么大）就返回，不再拿旧 size 重试。
      if (got < want || got >= size || splitZstdFrames(prefix).frames.length) return prefix
      want = Math.min(want * 8, size)
    }
  } finally {
    fs.closeSync(fd)
  }
}

function headerOf(file: string, rootIndex: number): Header | undefined {
  // 只读文件头：以前这里整份读日志，191 份、约 90 MB 全进内存只为拿首帧一行。
  let raw: Buffer
  try {
    raw = readFirstFrame(file)
  } catch {
    return undefined
  }
  const first = decompressFirstFrame(raw).toString('utf8').split('\n').find((line) => line.trim())
  let o: Record<string, unknown> | undefined
  try {
    o = first ? (JSON.parse(first) as Record<string, unknown>) : undefined
  } catch {
    o = undefined
  }
  const dir = path.dirname(file)
  const dirName = path.basename(dir)
  const id = typeof o?.id === 'string' && o.id ? o.id : dirName
  const parent = typeof o?.parentSession === 'string' && o.parentSession ? o.parentSession : undefined
  const inherited = Number(o?.inheritedEventCount ?? 0)
  const depth = Number(o?.delegationDepth ?? 0)
  const base = path.basename(file)
  const m = base.match(LOG_NAME)
  return {
    id,
    父: parent,
    inherited: Number.isFinite(inherited) ? Math.max(0, Math.floor(inherited)) : 0,
    depth: Number.isFinite(depth) ? Math.max(0, Math.floor(depth)) : 0,
    cwd: typeof o?.cwd === 'string' ? o.cwd : undefined,
    dir: path.dirname(dir),
    generation: m?.[1] ? Number(m[1]) : 0,
    file,
    mtime: (() => {
      try {
        return fs.statSync(file).mtimeMs
      } catch {
        return 0
      }
    })(),
    rootIndex
  }
}

/** 扫两处 DSH 会话根：同目录取最高代，Crewdeck 根优先；子会话按 parentSession / 目录线索归到顶层员工。 */
export function discoverDsh(roots: string[], ledger: LedgerEntry[], state: UsageState): DshDiscovery {
  const out: DshDiscovery = { 文件: [], 在: new Set(), 错误: [] }
  const known = new Map<string, LedgerEntry>()
  for (const e of ledger) if (e.大脑 === 'dsh' && !known.has(e.会话号)) known.set(e.会话号, e)
  if (!known.size) return out

  const headers: Header[] = []
  for (let i = 0; i < roots.length; i++) {
    const root = roots[i]!
    if (!fs.existsSync(root)) continue
    const walked = walkFiles(root, (name) => LOG_NAME.test(name))
    out.错误.push(...walked.errors)
    const byDir = new Map<string, Header>()
    for (const file of walked.files) {
      const header = headerOf(file, i)
      if (!header) {
        // 目录名就是已认会话号：这份日志读不了，按读错记。
        const parent = path.basename(path.dirname(file))
        if (known.has(parent)) out.错误.push(`读不了 DSH 日志 ${file}`)
        continue
      }
      const current = byDir.get(path.dirname(file))
      if (!current || header.generation > current.generation) byDir.set(path.dirname(file), header)
    }
    headers.push(...byDir.values())
  }

  // 同一个 session 在两处根都有：Crewdeck 根优先，其次取最后写入的。
  const bySession = new Map<string, Header>()
  for (const header of headers) {
    const prev = bySession.get(header.id)
    if (!prev || header.rootIndex < prev.rootIndex || (header.rootIndex === prev.rootIndex && header.mtime > prev.mtime)) {
      bySession.set(header.id, header)
    }
  }

  interface Resolved {
    header: Header
    entry: LedgerEntry
    level: number
    parent?: string
  }
  const resolved = new Map<string, Resolved>()
  for (const [id, entry] of known) {
    const header = bySession.get(id)
    if (header) resolved.set(id, { header, entry, level: 1 })
  }

  let changed = true
  while (changed) {
    changed = false
    for (const header of bySession.values()) {
      if (resolved.has(header.id)) continue
      if (header.父 && resolved.has(header.父)) {
        const parent = resolved.get(header.父)!
        resolved.set(header.id, { header, entry: parent.entry, level: parent.level + 1, parent: header.父 })
        changed = true
        continue
      }

    }
  }

  for (const r of resolved.values()) {
    out.在.add(r.header.id)
    out.文件.push({
      文件: r.header.file,
      会话号: r.header.id,
      ...(r.parent ? { 父: r.parent } : {}),
      员工: r.entry.员工,
      员工身份: r.entry.员工身份,
      名字: r.entry.名字,
      来路: r.entry.来路,
      层级: r.level,
      ...(r.parent ? { 上一层: r.parent } : {}),
      记录根目录: roots[r.header.rootIndex] ?? '',
      继承事件数: r.header.inherited
    })
  }
  out.文件.sort((a, b) => a.层级 - b.层级 || a.文件.localeCompare(b.文件))
  return out
}

interface DshEvent {
  type: string
  time?: number
  seq?: number
  turn?: unknown
  step?: unknown
  usage?: Record<string, unknown>
  model?: string
  inherited?: number
}

function timeOf(v: unknown): number | undefined {
  const asMs = (n: number): number => n > 0 && n < 1e12 ? n * 1000 : n
  if (typeof v === 'number' && Number.isFinite(v)) return asMs(v)
  if (typeof v === 'string') {
    const n = Number(v)
    if (Number.isFinite(n)) return asMs(n)
    const t = Date.parse(v)
    if (Number.isFinite(t)) return t
  }
  return undefined
}

function n(v: unknown): number {
  const x = Number(v)
  return Number.isFinite(x) && x > 0 ? Math.floor(x) : 0
}

/** DSH 日档原始字段也记「这一笔新增」，不是整步快照。 */
function rawOfFour(four: Four): RawFields {
  return {
    inputTokens: four.输入,
    cacheReadTokens: four.缓存读,
    cacheWriteTokens: four.缓存写,
    outputTokens: four.输出,
    totalTokens: four.输入 + four.缓存读 + four.缓存写 + four.输出
  }
}

export interface DshIngestResult {
  用量: number
}

/** DSH 逐帧流式读：同一步取合计最大的整条快照；继承前缀跳过；按事件时间切天。 */
export function ingestDshLines(
  state: UsageState,
  info: DshFileInfo,
  lines: Iterable<string>,
  startMs: number
): DshIngestResult {
  const key = sessionKey('dsh', info.会话号)
  const session = state.dsh[key] ?? (state.dsh[key] = {
    员工: info.员工,
    员工身份: info.员工身份,
    名字: info.名字,
    大脑: 'dsh',
    会话号: info.会话号,
    来路: info.来路,
    层级: info.层级,
    ...(info.上一层 ? { 上一层: info.上一层 } : {}),
    记录根目录: info.记录根目录,
    步骤: {},
    文件: [info.文件]
  })
  if (!session.文件.includes(info.文件)) session.文件.push(info.文件)
  if (info.上一层) {
    state.父子 ??= {}
    state.父子[key] = info.上一层
  }
  let inherited = Math.max(0, info.继承事件数)
  let eventOrdinal = 0
  let baseSeq: number | undefined
  let model = '未知模型'
  let count = 0
  const meta = {
    员工: session.员工,
    员工身份: session.员工身份,
    名字: session.名字,
    大脑: 'dsh' as const,
    会话号: session.会话号,
    来路: session.来路,
    层级: session.层级,
    ...(session.上一层 ? { 上一层: session.上一层 } : {}),
    记录根目录: session.记录根目录
  }
  for (const line of lines) {
    let o: Record<string, unknown>
    try {
      o = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }
    if (!o || typeof o !== 'object') continue
    if (o.type === 'session') {
      if (typeof o.inheritedEventCount === 'number') inherited = Math.max(0, Math.floor(o.inheritedEventCount))
      continue
    }
    eventOrdinal += 1
    const hasSeq = o.seq !== undefined && Number.isFinite(Number(o.seq))
    const seqPos = hasSeq ? Number(o.seq) : eventOrdinal - 1
    if (baseSeq === undefined) baseSeq = seqPos
    if (o.type === 'request/context') {
      const data = (o.data && typeof o.data === 'object' ? o.data : {}) as Record<string, unknown>
      if (typeof data.model === 'string' && data.model.trim()) model = data.model
      continue
    }
    if (o.type !== 'assistant/message') continue
    const data = (o.data && typeof o.data === 'object' ? o.data : {}) as Record<string, unknown>
    const usage = (data.usage && typeof data.usage === 'object' ? data.usage : undefined) as Record<string, unknown> | undefined
    if (!usage) continue
    // 继承前缀按「从第一条非 header 事件起的位置」算；seq 可能从 0 也可能从 1 开始。
    if (inherited > 0 && seqPos - (baseSeq ?? seqPos) < inherited) continue
    const time = timeOf(o.time)
    if (time === undefined) continue
    const source = (data.message && typeof data.message === 'object' ? data.message : {}) as Record<string, unknown>
    const src = (source.source && typeof source.source === 'object' ? source.source : {}) as Record<string, unknown>
    if (typeof src.model === 'string' && src.model.trim()) model = src.model
    const four: Four = {
      输入: n(usage.inputTokens),
      缓存读: n(usage.cacheReadTokens),
      缓存写: n(usage.cacheWriteTokens),
      输出: n(usage.outputTokens)
    }
    if (fourTotal(four) <= 0) continue
    const raw: RawFields = {
      inputTokens: four.输入,
      cacheReadTokens: four.缓存读,
      cacheWriteTokens: four.缓存写,
      outputTokens: four.输出,
      totalTokens: n(usage.totalTokens)
    }
    const stepKey = data.turn === undefined || data.step === undefined
      ? `seq:${seqPos}`
      : `${String(data.turn)}:${String(data.step)}`
    const previous = session.步骤[stepKey]
    if (previous && fourTotal(previous.四项) >= fourTotal(four)) continue
    const day = beijingDayOf(time)
    const baseline = previous?.基线 ?? (previous && previous.时间 < startMs ? previous.四项 : undefined)
    let contribution: Four
    let nextBaseline: Four | undefined
    if (time < startMs) {
      contribution = emptyFour()
      nextBaseline = four
    } else if (baseline) {
      contribution = {
        输入: Math.max(0, four.输入 - baseline.输入),
        缓存读: Math.max(0, four.缓存读 - baseline.缓存读),
        缓存写: Math.max(0, four.缓存写 - baseline.缓存写),
        输出: Math.max(0, four.输出 - baseline.输出)
      }
      nextBaseline = baseline
    } else {
      contribution = four
      nextBaseline = undefined
    }
    const previousMeta = { ...meta, 来路: session.来路 }
    if (previous) {
      const previousDay = previous.天
      const previousContribution = previous.已计 ?? (previous.时间 >= startMs ? previous.四项 : emptyFour())
      const previousRaw = previous.已计 ? rawOfFour(previous.已计) : previous.原始
      if (state.定稿[previousDay]) {
        if (fourTotal(contribution) > 0) {
          lateRecord(state, previousDay, {
            员工: session.员工,
            员工身份: session.员工身份,
            名字: session.名字,
            大脑: 'dsh',
            会话号: session.会话号,
            来路: session.来路,
            模型: previous.模型,
            时间: new Date(time).toISOString(),
            四项: contribution,
            原因: '定稿后同一步又出现更大的快照，定稿数字不改'
          })
        }
      } else {
        removeContribution(state, previousMeta, previousDay, previous.模型, previousContribution, previousRaw)
        if (fourTotal(contribution) > 0 && contribute(state, meta, day, model, contribution, rawOfFour(contribution))) count += 1
      }
    } else if (time >= startMs && fourTotal(contribution) > 0 && contribute(state, meta, day, model, contribution, rawOfFour(contribution))) {
      count += 1
    }
    const next: DshStep = {
      天: day,
      模型: model,
      时间: time,
      四项: four,
      原始: raw,
      已计: contribution,
      ...(nextBaseline ? { 基线: nextBaseline } : {})
    }
    session.步骤[stepKey] = next
  }
  return { 用量: count }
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

const READ_CHUNK = 1024 * 1024
const COLLECT_EVERY_FRAMES = 100
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
// 整轮扫描共用：每份日志都短的时候，按「每份从头数」回收会一次也不触发。
let framesSinceCollect = 0

/** 按块读压缩文件、逐帧解压；只保留没读完的那一帧的残块，不把整份日志拿在手里。 */
function* framesFromFile(fd: number): Generator<Buffer> {
  const chunk = Buffer.alloc(READ_CHUNK)
  let carry = Buffer.alloc(0)
  for (;;) {
    const n = fs.readSync(fd, chunk, 0, chunk.length, null)
    if (n <= 0) break
    const buf = carry.length ? Buffer.concat([carry, chunk.subarray(0, n)]) : Buffer.from(chunk.subarray(0, n))
    const { frames, tailOffset } = splitZstdFrames(buf)
    for (const frame of frames) {
      let decoded: Buffer
      try {
        decoded = zstdDecompressSync(buf.subarray(frame.start, frame.end))
      } catch {
        return
      }
      framesSinceCollect += 1
      if (framesSinceCollect >= COLLECT_EVERY_FRAMES) {
        framesSinceCollect = 0
        collectGarbage()
      }
      yield decoded
    }
    carry = Buffer.from(buf.subarray(tailOffset))
    // 残块不是帧头：后面接的是坏数据，按原来的「残帧丢掉」收尾；
    // 是帧头就继续等它读全，合法大帧不能被读块边界截断。
    if (carry.length >= 4 && !carry.subarray(0, 4).equals(ZSTD_MAGIC)) return
  }
}

/** 逐帧产出非空行，跨帧保留半行残片，和整份解压时一个口径。 */
function* linesFromFrames(frames: Iterable<Buffer>): Generator<string> {
  let pending = ''
  for (const frame of frames) {
    const parts = String(frame).split('\n')
    parts[0] = pending + (parts[0] ?? '')
    pending = parts.pop() ?? ''
    for (const part of parts) if (part.trim()) yield part
  }
  if (pending.trim()) yield pending
}

/** 逐帧产出，不把整份压缩数据或解压后的行堆在内存里；调用方可以边读边消化。 */
export function readDshFile(file: string): { lines: Iterable<string>; error?: string } {
  let fd: number
  try {
    fd = fs.openSync(file, 'r')
  } catch (error) {
    return { lines: [], error: `读不了 DSH 日志 ${file}：${(error as Error).message}` }
  }
  const frames = (function* (): Generator<Buffer> {
    try {
      yield* framesFromFile(fd)
    } finally {
      fs.closeSync(fd)
    }
  })()
  return { lines: linesFromFrames(frames) }
}

export function markDshMissing(state: UsageState, session: string): void {
  const bucket = state.会话桶[sessionKey('dsh', session)]
  if (bucket) bucket.源已不在 = true
  const saved = state.dsh[sessionKey('dsh', session)]
  if (saved) saved.源已不在 = true
}
