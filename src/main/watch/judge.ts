import type { Line } from './lines'
import { baseOf, closes, lacksSince, points, tradeDay, whole, type Bar, type Days, type Quote } from './market'

// 到没到：只看行情、线和记下的几样，不碰文件和时钟。每次都从开始盯的时刻重看一遍，
// 中间缺了又补回来的那几根自然会看到；叫过没有记在线上，看多少遍都只叫一次。

const BAR = 5 * 60_000

export interface LineState {
  名: string
  /** 从什么时候开始盯：之前的价不算。 */
  起: number
  重?: true
  /** 开始盯的那五分钟里到过，分不清在开始之前还是之后：不算到，说一声。 */
  存疑?: number
  /** 那天的收盘到过线，但只知道哪天、不知道几点收的，分不清在开始盯之前还是之后。 */
  存疑日?: { 日: string; 于: number }
  /** 该有的收盘价还没有，这条先算不全。 */
  缺?: true
  停?: true
  /** 盯盘记录坏过，不知道他原来开没开，等他自己点。 */
  待认?: true
  到过?: { 时刻: number; 价: number; 日?: string }
  /** 没写方向的「碰到」从哪边过来算。 */
  向?: '涨' | '跌'
  /** 重新盯时价已经在线那一边：先等它回去。回于：最早什么时候回去过。 */
  先回?: true
  回于?: number
  /** 涨跌：每个交易日两个方向各叫到第几档。 */
  叫到?: Record<string, { 涨: number; 跌: number }>
  /** 收盘：算过哪几个交易日。 */
  算过?: string[]
}

export interface Hit {
  id: string; 名: string; 类: '涨跌' | '碰' | '收'; 时刻: number; 价: number; 向: '涨' | '跌'; 幅?: number; 档?: number; 上个收盘?: number; 打算?: string
  /** 时刻是五分钟一根的开头，准到这五分钟里。 */
  约?: true
  /** 只知道是哪个交易日（纽约）的收盘，不知道几点：对谁都不说几点。 */
  日?: string
  /** 那几天换过合约，价差可能不全是涨跌。 */
  换月?: true
  没看?: string
  弹过?: true
}

/** 已经叫过的档位留这么久：要比往回重看的最长范围（一个月）长，不然几周前的事会再叫一遍。 */
const KEEP = 45 * 24 * 60 * 60_000

type Seen = Bar & { 点?: true; 疑?: Bar }
/**
 * 开始盯以后的价。开始之前成交的一概不算；开始那一刻所在的五分钟，高低点分不清先后，只认它的收价（一定在开始之后）。
 */
function since(起: number, q: Quote): Seen[] {
  return points(q).flatMap((b): Seen[] => {
    if (b.t >= 起) return [b]
    if (b.点 || b.t + BAR <= 起 || !whole(b, q)) return []
    return [{ t: b.t, 高: b.收, 低: b.收, 收: b.收, 疑: b }]
  })
}
const when = (b: Seen) => (b.疑 ? b.t + BAR : b.t)
const about = (b: Seen) => (b.点 || b.疑 ? {} : { 约: true as const })

/** 看这一条线，返回新到的和更新后的记号。 */
export function judge(line: Line, before: LineState, q: Quote, days: Days, now: number): { hits: Hit[]; st: LineState } {
  const st: LineState = structuredClone(before)
  const hits: Hit[] = []
  delete st.缺
  if (st.停 || st.到过 || line.类 === '不懂') return { hits, st }
  const plan = line.打算 ? { 打算: line.打算 } : {}
  const fresh = since(st.起, q)

  if (line.类 === '涨跌') {
    const done = closes(q, days)
    const first = tradeDay(now - KEEP)
    const told = st.叫到 = Object.fromEntries(Object.entries(st.叫到 ?? {}).filter(([d]) => d >= first))
    const bases = new Map<string, number | undefined>()
    for (const b of fresh) {
      const 日 = tradeDay(b.t)
      if (!bases.has(日)) bases.set(日, baseOf(日, q, done, days)?.价)
      const base = bases.get(日)
      if (base === undefined) continue
      const mine = told[日] ??= { 涨: 0, 跌: 0 }
      const level = (价: number, 向: '涨' | '跌') => {
        const size = (价 / base - 1) * (向 === '跌' ? -100 : 100)
        return size >= line.幅 * 2 - 1e-9 ? 2 : size >= line.幅 - 1e-9 ? 1 : 0
      }
      for (const 向 of ['跌', '涨'] as const) {
        const 价 = 向 === '跌' ? b.低 : b.高
        const 档 = level(价, 向)
        if (b.疑 && !st.重 && level(向 === '跌' ? b.疑.低 : b.疑.高, 向) > Math.max(档, mine[向])) st.存疑 = b.t
        if (档 <= mine[向]) continue
        mine[向] = 档
        // 一次看到好几根时（电脑刚打开），同一天同一方向只留最重的那一档
        const same = hits.findIndex(h => h.向 === 向 && tradeDay(h.时刻) === 日)
        if (same >= 0) hits.splice(same, 1)
        hits.push({ id: line.id, 名: line.名, 类: '涨跌', 时刻: when(b), 价, 向, 幅: (价 / base - 1) * 100, 档: line.幅 * 档, 上个收盘: base, ...about(b), ...plan })
      }
    }
    if (!baseOf(tradeDay(q.时刻), q, done, days)) st.缺 = true
    return { hits, st }
  }

  const reached = (时刻: number, 价: number, 向: '涨' | '跌', 准: { 约?: true; 日?: string }) => {
    st.到过 = { 时刻, 价, ...(准.日 ? { 日: 准.日 } : {}) }
    hits.push({ id: line.id, 名: line.名, 类: line.类 as '碰' | '收', 时刻, 价, 向, ...准, ...plan })
  }

  if (line.类 === '收') {
    const done = closes(q, days)
    const was = st.存疑日
    delete st.存疑日
    for (const c of done) {
      if (c.时刻 < st.起 || st.算过?.includes(c.日)) continue
      const over = line.向 === '跌' ? c.价 < line.价 : c.价 > line.价
      if (c.最早 !== undefined && c.最早 < st.起) { // 分不清先后：说一声、接着盯，也不记成算过
        if (over) st.存疑日 = was?.日 === c.日 ? was : { 日: c.日, 于: now }
        continue
      }
      st.算过 = [...(st.算过 ?? []), c.日].slice(-40)
      if (!over) delete st.先回
      else if (!st.先回) { reached(c.时刻, c.价, line.向, c.最早 === undefined ? {} : { 日: c.日 }); break }
    }
    if (!st.到过 && lacksSince(q, done, days, now, st.起)) st.缺 = true
    return { hits, st }
  }

  // 「碰到」没写方向：看开始盯那会儿价在线的哪边，从那边过来才算
  const was = q.柱.findLast(b => b.t + BAR <= st.起)?.收 ?? fresh[0]?.收
  const 向 = line.向 ?? st.向 ?? (was === undefined ? undefined : was < line.价 ? '涨' : '跌')
  if (!向) return { hits, st }
  st.向 = 向
  const over = (价: number) => (向 === '跌' ? 价 <= line.价 : 价 >= line.价)
  if (st.先回) {
    // 最早什么时候回到过线外：单笔成交准到那一刻，五分钟线里的高低点只知道在这根走完以前
    const back = fresh.flatMap(b => (over(向 === '跌' ? b.高 : b.低) ? [] : [b.点 ? b.t : b.t + BAR - 1]))
    if (back.length) st.回于 = Math.min(st.回于 ?? Infinity, ...back)
    if (st.回于 === undefined) return { hits, st }
  }
  const after = st.先回 ? st.回于! : -Infinity
  for (const b of fresh) {
    const 价 = 向 === '跌' ? b.低 : b.高
    if (b.t > after ? over(价) : !b.点 && b.t + BAR > after && whole(b, q) && over(b.收)) { // 回去过的那根：高低点分不清先后，收价一定在后
      reached(when(b), b.t > after ? 价 : b.收, 向, about(b))
      break
    }
    if (b.疑 && !st.重 && over(向 === '跌' ? b.疑.低 : b.疑.高)) st.存疑 = b.t
  }
  return { hits, st }
}
