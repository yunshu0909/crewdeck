import { noteAvailableCard } from './available'
import type { 额度卡, 额度窗口 } from '../../shared/quota'
import { readQuotaFile, writeQuotaFile } from './store'

// Claude Code 的额度：不能主动问，只能等它干活。它每轮在 stream-json 里吐一行 rate_limit_event
// （监工 2026-12-06 真机看到：rate_limit_info.unifiedWindows.five_hour / seven_day 的 utilization 是 0–1 的已用比例，resetsAt 是秒），
// Claude 接头见到就交到这里记下最近一次。只记两个窗口的已用、刷新时间和记下的时刻，别的（会话号、账号）一概不记。

type Win = { 已用: number; 刷新于?: number }
/** 记在状态目录 额度/claude.json 的样子。 */
export interface Claude记录 {
  时刻: number
  五小时?: Win
  每周?: Win
}

const FILE = 'claude.json'
const KEYS = { five_hour: '五小时', seven_day: '每周' } as const
type Json = Record<string, unknown>

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

/** 一个窗口：它明说被拒（官方定义：已触达限制）就算用满，不管比例报多少；否则用比例；都没有就不算数。 */
function winOf(o: Json, rejected = false): Win | undefined {
  const u = num(o.utilization)
  const reset = num(o.resetsAt)
  const 已用 = rejected || o.status === 'rejected' ? 100 : u !== undefined ? u * 100 : undefined
  if (已用 === undefined) return undefined
  return { 已用, ...(reset !== undefined ? { 刷新于: reset * 1000 } : {}) }
}

/** 从一行 rate_limit_event 算出新的记录（和上一份合并）；这一行没带任何能用的比例就返回 undefined，不覆盖上一份。 */
export function parseRateLimitEvent(m: unknown, at: number, prev?: Claude记录): Claude记录 | undefined {
  const info = ((m ?? {}) as Json).rate_limit_info
  if (!info || typeof info !== 'object') return undefined
  const i = info as Json
  const next: Claude记录 = { 时刻: at, ...(prev?.五小时 ? { 五小时: prev.五小时 } : {}), ...(prev?.每周 ? { 每周: prev.每周 } : {}) }
  let got = false
  const unified = i.unifiedWindows
  // 顶层说某个窗口被拒：那个窗口算用满（不管嵌套里报没报它）
  const topRejected = i.status === 'rejected' && typeof i.rateLimitType === 'string' ? i.rateLimitType : undefined
  if (unified && typeof unified === 'object') {
    for (const [k, name] of Object.entries(KEYS)) {
      const o = (unified as Json)[k]
      const rejected = topRejected === k
      const w = o && typeof o === 'object' ? winOf(o as Json, rejected) : rejected ? winOf(i, true) : undefined
      if (w) {
        next[name] = w
        got = true
      }
    }
  } else if (typeof i.rateLimitType === 'string' && i.rateLimitType in KEYS) {
    // 老一点的版本只报当前这一个窗口
    const w = winOf(i)
    if (w) {
      next[KEYS[i.rateLimitType as keyof typeof KEYS]] = w
      got = true
    }
  }
  return got ? next : undefined
}

/** Claude 接头每见到一行 rate_limit_event 调一次。出什么错都不挡这一轮。 */
export function noteClaudeRateLimit(m: unknown, at = Date.now()): void {
  try {
    const next = parseRateLimitEvent(m, at, readQuotaFile<Claude记录>(FILE))
    if (next) {
      writeQuotaFile(FILE, next)
      noteAvailableCard('claude', claudeCard(), at)
    }
  } catch {
    // 记不下只是页面少一份数
  }
}

function okWin(w: unknown): w is Win {
  if (!w || typeof w !== 'object') return false
  const o = w as Json
  return num(o.已用) !== undefined && (o.刷新于 === undefined || num(o.刷新于) !== undefined)
}

/** 页面上 Claude Code 那张卡：记下过就是「干活时报」的数，没有就是「还没报过」。 */
export function claudeCard(): 额度卡 {
  const rec = readQuotaFile<Claude记录>(FILE)
  const at = num(rec?.时刻)
  if (!rec || at === undefined) return { 状态: '还没报过' }
  const 窗口: 额度窗口[] = []
  const push = (名: string, 长: number, w: unknown) => {
    if (!okWin(w)) return
    窗口.push({ 名, 长, 剩: 100 - w.已用, ...(w.刷新于 !== undefined ? { 刷新于: w.刷新于 } : {}) })
  }
  push('5 小时', 300, rec.五小时)
  push('每周', 10080, rec.每周)
  if (!窗口.length) return { 状态: '还没报过' }
  return { 状态: '有数', 档位: '订阅', 窗口, 来源: '干活时报', 时刻: at }
}
