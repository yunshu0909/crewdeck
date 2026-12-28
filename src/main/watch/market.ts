// 行情：从 Yahoo 的免费接口取五分钟一根的价，晚 10 分钟左右；五分钟线缺了收盘那一根才再取官方日线。请求里只有品种代号，不带别的。
// 交易日照纽约时间：前一天 18:00 开到当天 17:00，13:30 定当天的收盘价；周五 17:00 到周日 18:00 休市。

export interface Market { 名: string; 代号: string }
export const MARKETS: Record<string, Market | undefined> = Object.assign(Object.create(null), { 金价: { 名: '金价', 代号: 'GC=F' } })

/** 一根五分钟：起始时刻（毫秒）、最高、最低、收。 */
export interface Bar { t: number; 高: number; 低: number; 收: number }
/** 场：行情接口自己给的交易日历，年-月-日（纽约）→ 那天几点收；提前收市的写着提前的时刻，放假的没有。 */
/** 笔：价和时刻是接口成对给的一笔成交；没有时只是拿最后一根顶着看，不能证明哪一刻成交在哪个价。 */
export interface Quote { 价: number; 时刻: number; 笔?: true; 合约?: string; 柱: Bar[]; 场?: Record<string, number> }
/** 官方每日收盘。到：查的时候已经过完的最后一天，这天以前没列的就是没有收盘价。 */
export interface Days { 价: Record<string, number>; 到?: string }
/** 最早：只知道那天收在多少、不知道几点收的（只有官方日线、也看不出提没提前收市）；真正收的时候在 最早～时刻 之间。 */
export interface Close { 日: string; 价: number; 时刻: number; 最早?: number }

const MIN = 60_000
const BAR = 5 * MIN
const HOUR = 60 * MIN
const SETTLE = 13 * 60 + 30
/** 平时取 5 天；隔了好几天没看才取一个月。 */
export type Range = '5d' | '1mo'
/** 金价一跳是 0.1，接口给的 3614.89990234375 就是 3614.9。 */
const tick = (n: number) => Math.round(n * 10) / 10
const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
const offsets = new Map<number, number>()

/** 纽约当地时间，借 UTC 的取法读（getUTCHours 就是纽约的几点）。换夏令时只在整点，按小时记住就够。 */
function newYork(ms: number): Date {
  const hour = Math.floor(ms / HOUR)
  let off = offsets.get(hour)
  if (off === undefined) {
    const p = Object.fromEntries(fmt.formatToParts(hour * HOUR).map(x => [x.type, Number(x.value)]))
    off = Date.UTC(p.year!, p.month! - 1, p.day, p.hour, p.minute) - hour * HOUR
    if (offsets.size > 5000) offsets.clear()
    offsets.set(hour, off)
  }
  return new Date(ms + off)
}
const minuteOf = (ms: number) => { const d = newYork(ms); return d.getUTCHours() * 60 + d.getUTCMinutes() }

/** 这一刻算哪个交易日（年-月-日）。 */
export const tradeDay = (ms: number) => new Date(newYork(ms).getTime() + 6 * HOUR).toISOString().slice(0, 10)

export function isOpen(ms: number): boolean {
  const day = newYork(ms).getUTCDay()
  const m = minuteOf(ms)
  if (day === 6) return false
  if (day === 0) return m >= 18 * 60
  if (day === 5) return m < 17 * 60
  return m < 17 * 60 || m >= 18 * 60
}

/** 休市时，下一次几点开。 */
export function nextOpen(ms: number): number {
  let t = Math.ceil(ms / HOUR) * HOUR
  while (!isOpen(t)) t += HOUR
  return t
}

/** 从 a 到 b 之间开着市的分钟数，按五分钟一格数，数到 max 就停。 */
export function openMinutes(a: number, b: number, max = Infinity): number {
  let n = 0
  for (let t = a; t < b && n < max; t += 5 * MIN) if (isOpen(t)) n += 5
  return n
}

/** 那个交易日 13:30（纽约）是什么时刻。 */
function settleAt(日: string): number {
  const t = Date.parse(`${日}T17:30:00Z`)
  return minuteOf(t) === SETTLE ? t : t + HOUR
}

/** 那个交易日实际几点定收盘价：平时 13:30，提前收市就是收市那一刻。 */
const closeAt = (日: string, q: Quote) => Math.min(settleAt(日), q.场?.[日] ?? Infinity)

/** 白天有行情的那些天（纽约日期；傍晚开的算下一个交易日，不在内）→ 那天白天最后一根。 */
const daytime = new WeakMap<Quote, Map<string, number>>()
function traded(q: Quote): Map<string, number> {
  let days = daytime.get(q)
  if (!days) daytime.set(q, days = new Map(q.柱.filter(b => minuteOf(b.t) < 17 * 60).map(b => [tradeDay(b.t), b.t])))
  return days
}

/** 这一根走完了没有：后面已经有新的一根才算。最新价会比五分钟线先到，不能拿它的时间证明这一根不会再变。 */
export const whole = (b: Bar, q: Quote) => q.柱.at(-1)!.t >= b.t + BAR

/** 提前收市那天的收盘价：只认收市那一刻的成交，在最新价里或五分钟线里都一样，早一秒晚一秒都不算。没拿到就等官方日线，不拿之前的价抢着报。 */
function earlyClose(q: Quote, end: number): number | undefined {
  return q.时刻 === end ? q.价 : q.柱.find(b => b.t === end)?.收
}

/** 确认得了的收盘价，从早到晚：平时是五分钟线里 13:25 那一根，提前收市照 earlyClose；缺了就等官方日线，不拿更早的凑。 */
export function closes(q: Quote, days: Days): Close[] {
  const out = new Map<string, number>()
  const vague = new Map<string, number>()
  for (const b of q.柱) if (minuteOf(b.t) === SETTLE - 5 && whole(b, q)) out.set(tradeDay(b.t), b.收)
  for (const [日, end] of Object.entries(q.场 ?? {})) {
    if (end >= settleAt(日)) continue
    out.delete(日)
    const 价 = earlyClose(q, end)
    if (价 !== undefined) out.set(日, 价)
  }
  for (const [日, 价] of Object.entries(days.价)) {
    const early = closeAt(日, q) < settleAt(日)
    if (out.has(日) && !early) continue
    // 官方日线只说收在多少。那天 13:30 以后还有行情才知道是平时的时候收的，不然只知道不早于看到的最后一根
    const last = traded(q).get(日)
    if (!early && !(last !== undefined && last >= settleAt(日))) vague.set(日, last ?? settleAt(日) - SETTLE * MIN)
    out.set(日, 价)
  }
  return [...out].map(([日, 价]) => ({ 日, 价, 时刻: closeAt(日, q), ...(vague.has(日) ? { 最早: vague.get(日)! } : {}) })).sort((x, y) => x.时刻 - y.时刻)
}

const shift = (日: string, n: number) => new Date(Date.parse(`${日}T12:00:00Z`) + n * 24 * HOUR).toISOString().slice(0, 10)
const weekend = (日: string) => [0, 6].includes(new Date(`${日}T12:00:00Z`).getUTCDay())

/** 那个工作日是不是放假：有成交、有官方收盘价的都不是；日历里没有、或官方日线过了那天也没列，才算。 */
function holiday(日: string, q: Quote, days: Days): boolean {
  if (days.价[日] !== undefined || traded(q).has(日)) return false
  const known = Object.keys(q.场 ?? {}).sort()
  if (known.length && 日 > known[0]! && 日 < known.at(-1)!) return q.场![日] === undefined
  return days.到 !== undefined && 日 <= days.到 && Object.keys(days.价).some(k => k < 日)
}

/** 这个交易日该跟哪天的收盘比；那天的收盘还确认不了就返回空，不往更早的找。 */
export function baseOf(日: string, q: Quote, list: Close[], days: Days): Close | undefined {
  for (let i = 1; i < 12; i++) {
    const key = shift(日, -i)
    if (weekend(key)) continue
    const hit = list.find(c => c.日 === key)
    if (hit) return hit
    if (!holiday(key, q, days)) return undefined
  }
  return undefined
}

/** 早该有收盘价、却还没有的那些交易日。sure：放假也要官方日线核过才算。 */
export function lacking(q: Quote, list: Close[], days: Days, now: number, sure = false): Close['日'][] {
  const out: string[] = []
  for (let 日 = tradeDay(q.柱[0]!.t); 日 <= tradeDay(now); 日 = shift(日, 1)) {
    const at = closeAt(日, q)
    if (weekend(日) || at <= q.柱[0]!.t || now < at + 20 * MIN || list.some(c => c.日 === 日)) continue
    if (!holiday(日, q, days) || (sure && !(days.到 !== undefined && 日 <= days.到))) out.push(日)
  }
  return out
}
/** 要不要去取官方日线。 */
export function needsDays(q: Quote, days: Days, now: number): boolean {
  const list = closes(q, days)
  return lacking(q, list, days, now, true).length > 0 || !baseOf(tradeDay(q.时刻), q, list, days)
}
/** 收盘线：从 since 起有没有哪天的收盘价早该有却没有。 */
export const lacksSince = (q: Quote, list: Close[], days: Days, now: number, since: number) => lacking(q, list, days, now).some(日 => closeAt(日, q) >= since)

/** 五分钟线，加上最新那一笔成交（按时刻排，跟某一根的开头同一刻也单独留着）。 */
export function points(q: Quote): Array<Bar & { 点?: true }> {
  if (!q.笔) return q.柱
  const at = q.柱.findLastIndex(b => b.t <= q.时刻) + 1
  return [...q.柱.slice(0, at), { t: q.时刻, 高: q.价, 低: q.价, 收: q.价, 点: true }, ...q.柱.slice(at)]
}

export interface Hole { 从: number; 到: number }
/** 从 since 起，开着市却缺行情的每一段（缺一根也算）。seen：上次看到哪一根，这次取的够不着那里时，中间也算缺。 */
export function holes(q: Quote, since: number, seen?: number): Hole[] {
  const all: Array<{ t: number; 点?: true }> = [...(seen !== undefined && seen < q.柱[0]!.t ? [{ t: seen }] : []), ...(q.时刻 > q.柱.at(-1)!.t ? points(q) : q.柱)]
  const out: Hole[] = []
  for (let i = 1; i < all.length; i++) {
    const 从 = Math.max(all[i - 1]!.t + 5 * MIN, since)
    const 到 = all[i]!.t
    const min = all[i]!.点 ? 10 : 5 // 最新价刚走在五分钟线前面一点是常事
    if (到 > 从 && openMinutes(从, 到, min) >= min) out.push({ 从, 到 })
  }
  return out
}

/** 记下的缺口减去这次有的那几根，还剩哪些；没开市的时候不算缺。最新价只有一笔，不能当成一整根。 */
export function stillMissing(h: Hole, q: Quote): Hole[] {
  const have = new Set(q.柱.map(b => b.t))
  const out: Hole[] = []
  let join = false // 中间只隔着没开市的，还算同一段
  for (let t = Math.floor(h.从 / BAR) * BAR; t < h.到; t += BAR) {
    if (have.has(t)) join = false
    if (have.has(t) || !isOpen(t)) continue
    const 到 = Math.min(t + BAR, h.到)
    if (join) out.at(-1)!.到 = 到
    else out.push({ 从: Math.max(t, h.从), 到 })
    join = true
  }
  return out
}

export function parseQuote(raw: unknown): Quote {
  type R = { meta?: { regularMarketPrice?: unknown; regularMarketTime?: unknown; shortName?: unknown; tradingPeriods?: unknown; currentTradingPeriod?: { regular?: unknown } }; timestamp?: unknown[]; indicators?: { quote?: Array<Record<string, unknown[] | undefined>> } }
  const r = (raw as { chart?: { result?: R[] } } | undefined)?.chart?.result?.[0]
  const q = r?.indicators?.quote?.[0]
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined)
  const price = (v: unknown) => { const n = num(v); return n === undefined ? undefined : tick(n) }
  const 柱: Bar[] = []
  for (const [i, t] of (Array.isArray(r?.timestamp) ? r.timestamp : []).entries()) {
    const [at, 高, 低, 收] = [num(t), price(q?.high?.[i]), price(q?.low?.[i]), price(q?.close?.[i])]
    if (at === undefined || 高 === undefined || 低 === undefined || 收 === undefined) continue // 没成交的那几根是空的
    if (柱.length && at * 1000 <= 柱.at(-1)!.t) continue
    柱.push({ t: at * 1000, 高, 低, 收 })
  }
  // 接口会在末尾多给一格最新成交（时刻不在整五分钟上）：那是最新价，不是一根
  const tail = 柱.at(-1)?.t! % BAR ? 柱.pop() : undefined
  const last = 柱.at(-1)
  if (!last) throw new Error('行情里没有价')
  // 价和时刻要成对：缺一样就不用它，退回末尾那一格，再没有就拿最后一根（价、时刻都用它的）
  const [at, 价] = [num(r?.meta?.regularMarketTime), price(r?.meta?.regularMarketPrice)]
  const told = at !== undefined && 价 !== undefined ? { t: at * 1000, 收: 价 } : undefined
  const trade = told && tail ? (told.t >= tail.t ? told : tail) : told ?? tail
  const 名 = r?.meta?.shortName
  const 场: Record<string, number> = {}
  const periods = r?.meta?.tradingPeriods as { regular?: unknown } | unknown[] | undefined
  for (const p of [...[Array.isArray(periods) ? periods : periods?.regular].flat(3), r?.meta?.currentTradingPeriod?.regular] as Array<{ start?: unknown; end?: unknown } | undefined>) {
    const [start, end] = [num(p?.start), num(p?.end)]
    if (start !== undefined && end !== undefined && end > start) 场[newYork(start * 1000).toISOString().slice(0, 10)] = end * 1000
  }
  return {
    价: (trade ?? last).收,
    时刻: (trade ?? last).t,
    ...(trade ? { 笔: true as const } : {}),
    ...(typeof 名 === 'string' && 名 ? { 合约: 名.slice(0, 60) } : {}),
    ...(Object.keys(场).length ? { 场 } : {}),
    柱
  }
}

export function parseDays(raw: unknown, now: number): Days {
  const r = (raw as { chart?: { result?: Array<{ timestamp?: unknown[]; indicators?: { quote?: Array<{ close?: unknown[] }> } }> } } | undefined)?.chart?.result?.[0]
  const out: Record<string, number> = {}
  const today = newYork(now).toISOString().slice(0, 10)
  for (const [i, t] of (Array.isArray(r?.timestamp) ? r.timestamp : []).entries()) {
    const v = r?.indicators?.quote?.[0]?.close?.[i]
    if (typeof t === 'number' && typeof v === 'number' && Number.isFinite(v) && v > 0) {
      const 日 = newYork(t * 1000).toISOString().slice(0, 10)
      if (日 < today) out[日] = tick(v) // 当天那格在纽约过零点前还是实时价
    }
  }
  return { 价: out, 到: shift(today, -1) }
}

/** get 用 Electron 的 net.fetch：跟着系统代理走，跟查新版一样。 */
type Get = (url: string, init: RequestInit) => Promise<Response>
async function chart(m: Market, query: string, signal: AbortSignal, get: Get): Promise<unknown> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(m.代号)}?${query}`
  const res = await get(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, credentials: 'omit', cache: 'no-store', signal, redirect: 'error' })
  if (!res.ok) throw new Error(`行情接口回了 ${res.status}`)
  return res.json()
}
export const fetchQuote = async (m: Market, range: Range, signal: AbortSignal, get: Get) => parseQuote(await chart(m, `range=${range}&interval=5m`, signal, get))
export const fetchDays = async (m: Market, now: number, signal: AbortSignal, get: Get) => parseDays(await chart(m, 'range=1mo&interval=1d', signal, get), now)
