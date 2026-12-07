import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Place } from '../paths'
import { contribute } from './day'
import { readNewLines } from './dedupe'
import { sessionKey, type Four, type LedgerEntry, type UsageState } from './types'

// Antigravity 的用量：它每句的回执里带 usage，接头把它逐句追加进 Crewdeck 自己状态目录里的小文件（不读 agy 自己的数据目录）。
// 一行一句：{"编号": 这一句自己的随机编号, "会话": 原始会话号, "时间": ISO, "模型": "...", "用量": { inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens, thoughtTokens, totalTokens }}
// 四项互不重叠：输入=inputTokens、缓存读=cachedReadTokens、缓存写=cachedWriteTokens、输出=outputTokens（思考已含在输出里，真机核过）。

/** 用量文件放哪。 */
export const agyUsageRoot = (place: Pick<Place, 'state'>): string => path.join(place.state, 'agy', '用量')

/** 文件名用会话号的摘要：会话号来自外面（agy 的回执、会话账），不拿它直接拼路径。 */
export function agyUsageName(session: string): string {
  return crypto.createHash('sha256').update(session).digest('hex').slice(0, 32)
}

export const agyUsageFile = (root: string, session: string): string => path.join(root, `${agyUsageName(session)}.jsonl`)

function n(v: unknown): number {
  const x = Number(v)
  return Number.isFinite(x) && x > 0 ? Math.floor(x) : 0
}

/** 记一句的用量（接头调用）。是链接、不是普通文件就不写；写不下只影响统计，抛给调用方吞掉。 */
export function appendAgyUsage(root: string, row: { 编号: string; 会话: string; 时间: string; 模型: string; 用量: Record<string, unknown> }): void {
  fs.mkdirSync(root, { recursive: true })
  const file = agyUsageFile(root, row.会话)
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o600)
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error('用量文件不是普通文件')
    fs.writeSync(fd, JSON.stringify(row) + '\n')
  } finally {
    fs.closeSync(fd)
  }
}

const BEIJING_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' })
function beijingDayOf(ms: number): string {
  const p = BEIJING_DAY.formatToParts(new Date(ms))
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? '00'
  return `${get('year')}-${get('month')}-${get('day')}`
}

/** 扫会话账里大脑是 agy 的会话：读各自用量文件新增的行，按北京时间记进日账。记过的编号存在状态里，文件被换掉从头读也不重算。 */
export function scanAgy(state: UsageState, place: Pick<Place, 'state'>, ledger: LedgerEntry[], startMs: number): { 文件: number; 用量: number; 错误: string[] } {
  const out = { 文件: 0, 用量: 0, 错误: [] as string[] }
  const root = agyUsageRoot(place)
  const seenSession = new Set<string>()
  for (const entry of ledger) {
    if (entry.大脑 !== 'agy' || seenSession.has(entry.会话号)) continue
    seenSession.add(entry.会话号)
    const key = sessionKey('agy', entry.会话号)
    const file = agyUsageFile(root, entry.会话号)
    let st: fs.Stats | undefined
    try {
      st = fs.lstatSync(file)
    } catch {
      st = undefined
    }
    if (!st || !st.isFile()) {
      // 没有文件（还没说过话）或者是链接：不读；记过账的标「源已不在」
      if (state.会话桶[key]) state.会话桶[key]!.源已不在 = true
      continue
    }
    const got = readNewLines(file, state.文件[file])
    if (got.error) {
      out.错误.push(got.error)
      continue
    }
    if (got.state) state.文件[file] = got.state
    out.文件 += 1
    if (state.会话桶[key]) state.会话桶[key]!.源已不在 = false
    const counted = (state.agy[key] ??= {})
    const meta = { 员工: entry.员工, 员工身份: entry.员工身份, 名字: entry.名字, 大脑: 'agy' as const, 会话号: entry.会话号, 来路: entry.来路, 层级: 1, 文件: file }
    for (const line of got.lines) {
      let o: Record<string, unknown>
      try {
        o = JSON.parse(line) as Record<string, unknown>
      } catch {
        continue
      }
      if (!o || typeof o !== 'object' || typeof o.编号 !== 'string' || !o.编号 || counted[o.编号]) continue
      const time = typeof o.时间 === 'string' ? Date.parse(o.时间) : NaN
      if (!Number.isFinite(time) || time < startMs) continue
      const usage = (o.用量 && typeof o.用量 === 'object' ? o.用量 : {}) as Record<string, unknown>
      const four: Four = { 输入: n(usage.inputTokens), 缓存读: n(usage.cachedReadTokens), 缓存写: n(usage.cachedWriteTokens), 输出: n(usage.outputTokens) }
      const model = typeof o.模型 === 'string' && o.模型.trim() ? o.模型 : '未知模型'
      const raw = { inputTokens: four.输入, cachedReadTokens: four.缓存读, cachedWriteTokens: four.缓存写, outputTokens: four.输出, thoughtTokens: n(usage.thoughtTokens), totalTokens: n(usage.totalTokens) }
      if (contribute(state, meta, beijingDayOf(time), model, four, raw)) out.用量 += 1
      counted[o.编号] = 1
    }
  }
  return out
}
