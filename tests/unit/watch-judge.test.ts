import { describe, expect, it } from 'vitest'
import { judge, type LineState } from '../../src/main/watch/judge'
import { parseWatch, withoutLine } from '../../src/main/watch/lines'
import { markOf, wakeText } from '../../src/main/watch/words'
import { baseOf, closes, holes, isOpen, needsDays, nextOpen, parseDays, parseQuote, stillMissing, tradeDay, type Bar, type Days, type Quote } from '../../src/main/watch/market'

const at = (s: string) => new Date(`${s}+08:00`).getTime() // 北京时间
const bar = (s: string, 低: number, 高 = 低, 收 = (低 + 高) / 2): Bar => ({ t: at(s), 低, 高, 收 })
const line = (s: string) => parseWatch(`行情：金价\n- ${s}`).行[0]!
const START = at('2026-11-19T21:00:00')
const st = (o: Partial<LineState> = {}): LineState => ({ 名: '', 起: START, ...o })
/** 最新价就是最后一根的收价，那一根已经走完。 */
const quote = (bars: Bar[], o: Partial<Quote> = {}): Quote => ({ 价: bars.at(-1)!.收, 时刻: bars.at(-1)!.t + 300_000, 笔: true, 柱: bars, ...o })
const NONE: Days = { 价: {} }
/** 查的时候：最后一根走完后 6 分钟。 */
const run = (s: string, bars: Bar[], state = st(), days: Days = NONE, o: Partial<Quote> = {}, now = bars.at(-1)!.t + 11 * 60_000) => judge(line(s), state, quote(bars, o), days, now)
const LATE = at('2026-12-31T12:00:00')
/** 11-19 的收盘：3,685.5（纽约 13:30 前最后一根）。 */
const CLOSE = [bar('2026-11-20T02:25:00', 3685.5), bar('2026-11-20T02:35:00', 3690)]

describe('在盯.md 的写法', () => {
  it('认得六种写法，数字带不带逗号一样，打算写在冒号后', () => {
    const f = parseWatch('# 在盯\n行情：金价\n- 涨跌满 2%\n- 碰到 3,620：到了，重新想\n- 跌到 3500\n- 涨到 4,000.5\n- 收盘跌破 3,750\n- 收盘站上 3,900\n')
    expect(f.问题).toBeUndefined()
    expect(f.行.map(x => x.名)).toEqual(['涨跌满 2%', '碰到 3,620', '跌到 3,500', '涨到 4,000.5', '收盘跌破 3,750', '收盘站上 3,900'])
    expect(f.行[1]!.打算).toBe('到了，重新想')
  })
  it('读不懂的行照列出来带原因；不认得的行情说清', () => {
    expect(line('金价便宜了叫我')).toMatchObject({ 类: '不懂', 名: '金价便宜了叫我' })
    expect(line('涨跌满 0%').类).toBe('不懂')
    expect(line('碰到 0').类).toBe('不懂')
    expect(parseWatch('- 涨跌满 2%').问题).toContain('行情：金价')
    expect(parseWatch('行情：constructor\n- 涨跌满 2%').问题).toContain('constructor')
  })
  it('改打算还是同一条，改价就是新的一条；写两遍只算一条', () => {
    expect(line('碰到 3,620：甲').id).toBe(line('碰到 3620：乙').id)
    expect(line('碰到 3,620').id).not.toBe(line('碰到 3,610').id)
    expect(parseWatch('行情：金价\n- 碰到 3620\n- 碰到 3,620').行).toHaveLength(1)
  })
  it('删一条只动那一行', () => {
    const t = '# 在盯\r\n行情：金价\r\n- 碰到 3,620：甲\r\n- 收盘跌破 3,750\r\n随手写的\r\n'
    expect(withoutLine(t, line('碰到 3,620').id)).toBe('# 在盯\r\n行情：金价\r\n- 收盘跌破 3,750\r\n随手写的\r\n')
    expect(withoutLine(t, 'ffffffffff')).toBeUndefined()
  })
})

describe('交易日、收盘、休市', () => {
  it('北京早上 7 点起算新的一天，冬令时夏令时都对', () => {
    expect([tradeDay(at('2026-11-20T06:30:00')), tradeDay(at('2026-11-20T07:05:00'))]).toEqual(['2026-11-19', '2026-11-20'])
    expect([tradeDay(at('2026-07-20T05:30:00')), tradeDay(at('2026-07-20T06:05:00'))]).toEqual(['2026-07-19', '2026-07-20'])
  })
  it('周末和每天歇的一小时算休市，说得出几点开', () => {
    expect(isOpen(at('2026-11-21T05:55:00'))).toBe(true)
    expect(isOpen(at('2026-11-21T06:05:00'))).toBe(false)
    expect(isOpen(at('2026-11-22T12:00:00'))).toBe(false)
    expect(nextOpen(at('2026-11-22T12:00:00'))).toBe(at('2026-11-23T07:00:00'))
    expect(nextOpen(at('2026-11-20T06:10:00'))).toBe(at('2026-11-20T07:00:00'))
  })
  it('收盘只认 13:25 那一根、而且要走完；缺了就不算，不拿早一根的凑', () => {
    const only = (bars: Bar[], o: Partial<Quote> = {}) => closes(quote(bars, o), NONE)
    expect(only([CLOSE[0]!], { 时刻: CLOSE[0]!.t + 60_000 })).toEqual([])
    expect(only(CLOSE)).toEqual([{ 日: '2026-11-19', 价: 3685.5, 时刻: at('2026-11-20T02:30:00') }])
    expect(only([bar('2026-11-20T02:20:00', 3700), bar('2026-11-20T02:30:00', 3650)])).toEqual([])
  })
  it('官方日线：当天那格不算（过零点前还是实时价），记下核到哪天；夏令时的收盘时刻也对', () => {
    const raw = { chart: { result: [{ timestamp: ['2026-12-23T13:00:00', '2026-12-24T13:00:00', '2026-12-28T13:00:00'].map(x => at(x) / 1000), indicators: { quote: [{ close: [3618.60009765625, 3646.7, 3612.6] }] } }] } }
    expect(parseDays(raw, at('2026-12-28T15:00:00'))).toEqual({ 价: { '2026-12-23': 3618.6, '2026-12-24': 3646.7 }, 到: '2026-12-27' })
    expect(closes(quote(CLOSE), { 价: { '2026-07-20': 3000 } })[0]!.时刻).toBe(at('2026-07-21T01:30:00'))
  })
  it('开着市却没有行情的每一段都说得出来，缺一根也算；每天歇的一小时和周末不算；补回来就没了', () => {
    const a = [bar('2026-11-20T05:50:00', 1), bar('2026-11-20T05:55:00', 1), bar('2026-11-20T07:00:00', 1), bar('2026-11-20T07:10:00', 1), bar('2026-11-20T07:30:00', 1)]
    const gap = (x: string, y: string) => ({ 从: at(`2026-11-${x}:00`), 到: at(`2026-11-${y}:00`) })
    expect(holes(quote(a), START)).toEqual([gap('20T07:05', '20T07:10'), gap('20T07:15', '20T07:30')])
    expect(holes(quote(a.slice(0, 3)), START)).toEqual([])
    expect(holes(quote(a), at('2026-11-20T07:20:00'))).toEqual([gap('20T07:20', '20T07:30')])
    expect(holes(quote(a.slice(2, 3)), START, at('2026-11-19T22:00:00'))).toEqual([gap('19T22:05', '20T07:00')])
    expect(holes(quote([a[2]!], { 时刻: at('2026-11-20T07:18:00') }), START)).toEqual([gap('20T07:05', '20T07:18')]) // 最新价走在前面，中间没有五分钟线
  })
})

describe('提前收市、放假、缺一天', () => {
  /** 行情接口自己给的日历：12-23 全天、12-24 只到纽约 13:00、25 号没有、28 号全天。 */
  const cal = { '2026-12-23': at('2026-12-24T12:59:00'), '2026-12-24': at('2026-12-25T02:00:00'), '2026-12-28': at('2026-12-29T12:59:00') }
  const S = st({ 起: at('2026-12-23T21:00:00') })
  const eve = [bar('2026-12-24T02:25:00', 3700), bar('2026-12-24T02:30:00', 3700), bar('2026-12-24T22:30:00', 3690), bar('2026-12-25T01:50:00', 3660), bar('2026-12-25T01:55:00', 3650)]
  const monday = [...eve, bar('2026-12-25T02:00:00', 3650), bar('2026-12-28T07:00:00', 3640), bar('2026-12-28T07:05:00', 3550)]
  const official = { 价: { '2026-12-23': 3700, '2026-12-24': 3650 }, 到: '2026-12-26' }
  it('接口给的日历里写着提前几点收：照收市那一刻的成交算，15 分钟内就报，不等下次开市', () => {
    const raw = (d: string, a: string, b: string) => ({ start: at(`${d}T${a}`) / 1000, end: at(b) / 1000 })
    const q = parseQuote({ chart: { result: [{ meta: { tradingPeriods: [[raw('2026-12-23', '13:00:00', '2026-12-24T12:59:00')], [raw('2026-12-24', '22:30:00', '2026-12-25T02:00:00')]] },
      timestamp: eve.map(b => b.t / 1000), indicators: { quote: [{ high: eve.map(b => b.高), low: eve.map(b => b.低), close: eve.map(b => b.收) }] } }] } })
    expect(q.场).toEqual({ '2026-12-23': cal['2026-12-23'], '2026-12-24': cal['2026-12-24'] })
    const see = (now: string) => judge(line('收盘跌破 3,680'), S, q, NONE, at(`2026-12-25T${now}`))
    expect(see('02:12:30').hits).toEqual([]) // 只有最后五分钟那根，没有收市那一笔
    const done = { ...q, 价: 3646, 时刻: at('2026-12-25T02:00:00'), 笔: true as const }
    for (const x of [done, { ...q, 柱: [...eve, bar('2026-12-25T02:00:00', 3646)] }]) expect(judge(line('收盘跌破 3,680'), S, x, NONE, at('2026-12-25T02:10:30')).hits).toMatchObject([{ 价: 3646, 时刻: at('2026-12-25T02:00:00') }])
  })
  it('没有日历：收盘线自己说缺，到点就去要官方日线，拿到只补一次', () => {
    const q = quote(eve)
    const see = (now: string, days = NONE, state = S) => judge(line('收盘跌破 3,680'), state, q, days, at(now))
    expect([needsDays(q, NONE, at('2026-12-25T02:45:00')), needsDays(q, NONE, at('2026-12-25T02:55:00'))]).toEqual([false, true])
    expect(see('2026-12-25T02:55:00').st.缺).toBe(true)
    const got = see('2026-12-25T13:15:00', official)
    expect([got.hits.length, got.st.缺]).toEqual([1, undefined])
    expect(see('2026-12-25T13:20:00', official, got.st).hits).toEqual([])
  })
  it('提前收市缺最后五分钟：不拿前一根顶，标缺、不记算过、也不当第二天的基准；补上那根或官方日线来了，按真的收盘算一次', () => {
    const cut = (last: number) => [...eve.slice(0, 3), bar('2026-12-25T01:50:00', last)]
    for (const [early, real] of [[3650, 3700], [3700, 3650]] as const) {
      const see = (now: string, bars: Bar[], state: LineState, days = NONE) => judge(line('收盘跌破 3,680'), state, quote(bars, { 场: cal }), days, at(now))
      const a = see('2026-12-25T02:12:30', cut(early), S)
      expect([a.hits, a.st.算过]).toEqual([[], ['2026-12-23']])
      const b = see('2026-12-25T02:25:00', cut(early), a.st)
      expect([b.hits, b.st.缺, b.st.到过]).toEqual([[], true, undefined])
      const next = [...cut(early), bar('2026-12-28T07:00:00', 3400)]
      expect(run('涨跌满 2%', next, S, NONE, { 场: cal })).toMatchObject({ hits: [], st: { 缺: true } })
      const want = real === 3650 ? [{ 价: 3650, 时刻: at('2026-12-25T02:00:00') }] : []
      for (const [bars, days] of [[[...cut(early), bar('2026-12-25T01:55:00', real)], NONE], [cut(early), { 价: { '2026-12-23': 3700, '2026-12-24': real }, 到: '2026-12-24' }]] as const) {
        const c = see('2026-12-25T13:15:00', [...bars], b.st, days)
        expect(c.hits).toHaveLength(want.length)
        expect([c.hits, !!c.st.到过, c.st.缺]).toMatchObject([want, real === 3650, undefined])
        expect(c.hits[0]?.日).toBeUndefined() // 日历写着几点收，时间是准的
        expect(see('2026-12-25T13:20:00', [...bars], c.st, days).hits).toEqual([])
      }
    }
  })
  it('收市那一笔先到、只差一跳：在最新价里还是五分钟线里都按它算，当场报；后来补线、补日线、第二天的基准都一样', () => {
    for (const [last, final] of [[3679.9, 3680], [3680, 3679.9], [undefined, 3680], [undefined, 3679.9]] as const) {
      const bars = [...eve.slice(0, 4), ...(last ? [bar('2026-12-25T01:55:00', last)] : [])]
      const end = at('2026-12-25T02:00:00')
      const see = (now: string, state: LineState, o: Partial<Quote>, more: Bar[] = [], days = NONE) => judge(line('收盘跌破 3,680'), state, quote([...bars, ...more], { 场: cal, ...o }), days, at(now))
      const a = see('2026-12-25T02:10:30', S, { 价: final, 时刻: end })
      const want = final < 3680 ? [{ 价: final, 时刻: end }] : []
      expect([a.hits, !!a.st.到过]).toMatchObject([want, final < 3680])
      const b = see('2026-12-25T02:12:30', a.st, {}, [bar('2026-12-25T02:00:00', final)])
      const c = see('2026-12-25T13:15:00', b.st, {}, [bar('2026-12-25T02:00:00', final)], { 价: { '2026-12-24': final }, 到: '2026-12-24' })
      expect([b.hits, c.hits, c.st.停]).toEqual([[], [], undefined])
      const next = quote([...bars, bar('2026-12-25T02:00:00', final), bar('2026-12-28T07:00:00', 3700)], { 场: cal })
      expect(baseOf('2026-12-28', next, closes(next, NONE), NONE)?.价).toBe(final)
    }
  })
  it('没拿到收市那一笔：再近的价也不抢着报，写明缺；那一笔补到、或官方日线来了，才按它定，只报一次', () => {
    for (const [last, trade, final] of [[3679.9, 3680, 3680], [3679.9, 3679.9, 3680], [3680, 3680, 3679.9], [3650, 3650, 3650]] as const) {
      const bars = [...eve.slice(0, 4), bar('2026-12-25T01:55:00', last)]
      const end = at('2026-12-25T02:00:00')
      const see = (now: string, state: LineState, o: Partial<Quote> = {}, more: Bar[] = [], days = NONE) =>
        judge(line('收盘跌破 3,680'), state, quote([...bars, ...more], { 场: cal, 价: trade, 时刻: at('2026-12-25T01:59:50'), ...o }), days, at(now))
      const a = see('2026-12-25T02:12:30', S)
      const b = see('2026-12-25T02:22:30', a.st)
      expect([a.hits, b.hits, b.st.算过, b.st.缺]).toEqual([[], [], ['2026-12-23'], true])
      const want = final < 3680 ? [{ 价: final, 时刻: end }] : []
      const day = { 价: { '2026-12-24': final }, 到: '2026-12-24' }
      for (const c of [see('2026-12-25T02:24:30', b.st, { 价: final, 时刻: end }), see('2026-12-25T02:24:30', b.st, {}, [bar('2026-12-25T02:00:00', final)]), see('2026-12-25T13:15:00', b.st, {}, [], day)]) {
        expect(c.hits).toHaveLength(want.length)
        expect([c.hits, c.st.缺]).toMatchObject([want, undefined])
        expect(see('2026-12-25T13:20:00', c.st, {}, [], day).hits).toEqual([])
      }
      // 第二天的涨跌也不拿它当基准
      const next = quote([...bars, bar('2026-12-28T07:00:00', 3400)], { 场: cal })
      expect(baseOf('2026-12-28', next, closes(next, NONE), NONE)).toBeUndefined()
      expect(baseOf('2026-12-28', next, closes(next, day), day)?.价).toBe(final)
      expect(needsDays(next, NONE, at('2026-12-28T07:11:00'))).toBe(true)
    }
  })
  it('价和时刻要成对：接口只给收市时间没给价、差一秒，都不算收市那一笔；五分钟线里有就按它', () => {
    const end = '2026-12-25T02:00:00'
    const see = (last: number, meta: object, more: Array<[string, number]> = []) => {
      const rows: Array<[number, number]> = [...eve.slice(0, 4).map((b): [number, number] => [b.t / 1000, b.收]), [at('2026-12-25T01:55:00') / 1000, last], ...more.map(([t, v]): [number, number] => [at(t) / 1000, v])]
      const price = rows.map(r => r[1])
      const period = { start: at('2026-12-24T22:30:00') / 1000, end: at(end) / 1000 }
      const q = parseQuote({ chart: { result: [{ meta: { tradingPeriods: [[period]], ...meta }, timestamp: rows.map(r => r[0]), indicators: { quote: [{ high: price, low: price, close: price }] } }] } })
      const r = judge(line('收盘跌破 3,680'), S, q, NONE, at('2026-12-25T02:22:30'))
      return { q, r, done: r.st.算过?.includes('2026-12-24') ?? false, hits: r.hits.map(h => h.价), 缺: r.st.缺 }
    }
    const T = (s: string) => at(s) / 1000
    for (const last of [3679.9, 3680]) {
      const other = last === 3680 ? 3679.9 : 3680
      const hit = (v: number) => (v < 3680 ? [v] : [])
      for (const bad of [{ regularMarketTime: T(end) }, { regularMarketTime: T(end), regularMarketPrice: null }, { regularMarketPrice: other }, { regularMarketTime: T(end) - 1, regularMarketPrice: other }, { regularMarketTime: T(end) + 1, regularMarketPrice: other }]) {
        const none = see(last, bad)
        expect([none.hits, none.done, none.缺]).toEqual([[], false, true])
        // 五分钟线里有收市那一格：按它，不被旁边那一秒盖掉
        const real = see(last, bad, [[end, last]])
        expect([real.hits, real.done, real.缺]).toEqual([hit(last), true, undefined])
      }
      expect(see(last, { regularMarketTime: T(end), regularMarketPrice: other })).toMatchObject({ hits: hit(other), done: true })
    }
    // 退回最后一根时，价和时刻都用它的，也不当成一笔成交
    const { q } = see(3679.9, { regularMarketTime: T(end) })
    expect([q.价, q.时刻, q.笔]).toEqual([3679.9, at('2026-12-25T01:55:00'), undefined])
  })
  it('平时也一样：最新价先过了 13:30、五分钟线还没跟上，那根的收价不当成收盘', () => {
    const stale = [bar('2026-11-20T02:20:00', 3700), bar('2026-11-20T02:25:00', 3700)]
    const a = run('收盘跌破 3,680', stale, st(), NONE, { 价: 3650, 时刻: at('2026-11-20T02:31:00') })
    expect([a.hits, a.st.算过]).toEqual([[], undefined])
    expect(run('收盘跌破 3,680', [stale[0]!, bar('2026-11-20T02:25:00', 3650), bar('2026-11-20T02:30:00', 3650)], a.st).hits).toHaveLength(1)
    // 刚开始盯那根也是
    const S = st({ 起: at('2026-11-19T21:34:00') })
    expect(run('跌到 3,620', [bar('2026-11-19T21:30:00', 3610)], S, NONE, { 价: 3640, 时刻: at('2026-11-19T21:36:00') }).hits).toEqual([])
  })
  it('没有日历、只有官方日线：只说哪天，对谁都不说几点；分不清先后的写明、开关还开着，不是平时的缺一根', () => {
    const q = quote(eve)
    const now = at('2026-12-25T13:15:00')
    const see = (起: string, bars = eve) => judge(line('收盘跌破 3,680：认错'), st({ 起: at(起) }), quote(bars), official, now)
    const sure = see('2026-12-24T21:00:00')
    expect(sure.hits).toMatchObject([{ 日: '2026-12-24', 价: 3650 }])
    expect(sure.st.到过?.日).toBe('2026-12-24')
    expect(markOf('金价', sure.hits, now)).toBe('纽约 12 月 24 日 金价收盘跌破 3,680')
    const text = wakeText('金价', sure.hits, { 现价: 3650, 价时: q.时刻, now })
    expect(text).toContain('- 纽约 12 月 24 日 金价收盘跌破 3,680（只有官方日线，不知道几点收的，别说几点；收在 3,650）')
    expect(text).not.toContain('02:30')
    // 收市后 10 分钟才加的线
    const vague = see('2026-12-25T02:10:00')
    expect([vague.hits, vague.st.到过, vague.st.算过, vague.st.存疑日]).toEqual([[], undefined, undefined, { 日: '2026-12-24', 于: now }])
    expect(judge(line('收盘跌破 3,680'), vague.st, q, official, now + 600_000).st.存疑日).toEqual({ 日: '2026-12-24', 于: now })
    expect(judge(line('收盘跌破 3,680'), vague.st, { ...q, 场: cal }, official, now).st.存疑日).toBeUndefined() // 日历来了，分得清了
    expect(see('2026-12-25T02:35:00').st.存疑日).toBeUndefined()
    // 平时那天只缺 13:25 一根，后面还有行情：就是 13:30 收的
    const normal = see('2026-12-24T21:00:00', [...eve.slice(0, 3), bar('2026-12-25T03:00:00', 3650)])
    expect(normal.hits).toMatchObject([{ 时刻: at('2026-12-25T02:30:00') }])
    expect(normal.hits[0]!.日).toBeUndefined()
  })
  it('节后第一天：跳过放假那天，跟最近确认的收盘比；有日历、没日历都一样', () => {
    for (const [场, days] of [[cal, NONE], [undefined, official]] as const) {
      const r = run('涨跌满 2%', monday, S, days, 场 ? { 场 } : {})
      expect(r.hits.at(-1)).toMatchObject({ 上个收盘: 3650, 向: '跌', 档: 2 })
      expect(r.st.缺).toBeUndefined()
    }
    expect(run('涨跌满 2%', monday, S).st.缺).toBe(true) // 两样都没有：不猜
  })
  it('那天有成交、只缺收盘那根，官方日线也没列：不当放假跳过去', () => {
    const bars = [bar('2026-11-19T02:25:00', 3700), bar('2026-11-19T02:30:00', 3700), bar('2026-11-19T22:00:00', 3690), bar('2026-11-20T07:05:00', 3620)]
    const r = run('涨跌满 2%', bars, st({ 起: at('2026-11-19T07:30:00') }), { 价: { '2026-11-18': 3700, '2026-11-20': 3650 }, 到: '2026-11-20' })
    expect([r.hits.filter(h => tradeDay(h.时刻) === '2026-11-20'), r.st.缺]).toEqual([[], true])
    const base = baseOf('2026-11-20', quote(bars), closes(quote(bars), NONE), NONE)
    expect(base).toBeUndefined()
  })
})

describe('涨跌满 2%', () => {
  it('跟上一个收盘比，没满不叫，满了叫，满 4% 再叫，之后不再叫', () => {
    const bars = [...CLOSE, bar('2026-11-20T07:30:00', 3630, 3640), bar('2026-11-20T07:35:00', 3594, 3630), bar('2026-11-20T08:00:00', 3590, 3600), bar('2026-11-20T10:20:00', 3536, 3560), bar('2026-11-20T11:00:00', 3400, 3500)]
    const first = run('涨跌满 2%', bars.slice(0, 5))
    expect(first.hits).toHaveLength(1)
    expect(first.hits[0]).toMatchObject({ 时刻: at('2026-11-20T07:35:00'), 价: 3594, 向: '跌', 档: 2, 上个收盘: 3685.5 })
    const next = judge(line('涨跌满 2%'), first.st, quote(bars), NONE, bars.at(-1)!.t + 660_000)
    expect(next.hits.map(h => [h.档, h.价])).toEqual([[4, 3536]])
  })
  it('同一根后来跌得更深也认得出，不重复叫', () => {
    const a = run('涨跌满 2%', [...CLOSE, bar('2026-11-20T07:35:00', 3620)])
    expect(a.hits).toEqual([])
    const grown = [...CLOSE, bar('2026-11-20T07:35:00', 3600, 3620)]
    const b = judge(line('涨跌满 2%'), a.st, quote(grown), NONE, grown.at(-1)!.t + 660_000)
    expect(b.hits).toHaveLength(1)
    expect(judge(line('涨跌满 2%'), b.st, quote(grown), NONE, grown.at(-1)!.t + 660_000).hits).toEqual([])
  })
  it('涨跌两个方向各算各的；第二天重新算', () => {
    const bars = [...CLOSE, bar('2026-11-20T07:35:00', 3594), bar('2026-11-20T20:00:00', 3765), bar('2026-11-21T02:25:00', 3700), bar('2026-11-21T02:40:00', 3700), bar('2026-11-23T07:35:00', 3620)]
    expect(run('涨跌满 2%', bars).hits.map(h => h.向 + tradeDay(h.时刻))).toEqual(['跌2026-11-20', '涨2026-11-20', '跌2026-11-23'])
  })
  it('电脑合了半天才打开：同一天同一方向只说最重的一次', () => {
    const bars = [...CLOSE, bar('2026-11-20T07:35:00', 3594), bar('2026-11-20T10:20:00', 3536)]
    expect(run('涨跌满 2%', bars).hits.map(h => h.档)).toEqual([4])
  })
})

describe('碰到和收盘', () => {
  it('碰到只叫一次，来回穿不再叫；开始盯之前到过的不算', () => {
    const bars = [bar('2026-11-19T20:00:00', 3610, 3630), bar('2026-11-19T21:05:00', 3700), bar('2026-11-20T07:35:00', 3615, 3640), bar('2026-11-20T07:40:00', 3610, 3650)]
    const r = run('碰到 3,620：再看一眼', bars)
    expect(r.hits).toHaveLength(1)
    expect(r.hits[0]).toMatchObject({ 时刻: at('2026-11-20T07:35:00'), 向: '跌', 打算: '再看一眼' })
    expect(judge(line('碰到 3,620'), r.st, quote(bars), NONE, bars.at(-1)!.t + 660_000).hits).toEqual([])
  })
  it('中间跳空越过去也算到了', () => {
    expect(run('碰到 3,620', [bar('2026-11-19T20:55:00', 3700), bar('2026-11-20T07:00:00', 3580, 3590)]).hits).toHaveLength(1)
  })
  it('价在下面时，碰到是往上碰', () => {
    expect(run('碰到 3,620', [bar('2026-11-19T20:55:00', 3600), bar('2026-11-19T21:05:00', 3590), bar('2026-11-19T21:10:00', 3625)]).hits[0]!.向).toBe('涨')
  })
  it('收盘跌破：盘中到过又回来不叫，收盘在下面才叫', () => {
    const dip = [bar('2026-11-19T22:00:00', 3740), bar('2026-11-20T02:25:00', 3751), bar('2026-11-20T02:35:00', 3745)]
    expect(run('收盘跌破 3,750', dip).hits).toEqual([])
    expect(run('收盘跌破 3,750', CLOSE).hits[0]).toMatchObject({ 类: '收', 价: 3685.5, 时刻: at('2026-11-20T02:30:00') })
  })
  it('重新打开时还在线下面：先等它回去；回去那一根看几遍都不算又到，新一轮再跌才叫', () => {
    const armed = st({ 先回: true, 重: true })
    const back = [bar('2026-11-19T21:05:00', 3600), bar('2026-11-19T21:10:00', 3600, 3645, 3640)]
    const a = run('跌到 3,620', back, armed)
    const b = run('跌到 3,620', back, a.st)
    expect([a.hits, b.hits]).toEqual([[], []])
    expect(run('碰到 3,620', back, st({ 先回: true, 重: true, 向: '跌' })).hits).toEqual([]) // 反弹本身不算往上碰
    const again = [...back, bar('2026-11-19T21:15:00', 3619)]
    expect(run('跌到 3,620', again, b.st).hits.map(h => h.时刻)).toEqual([at('2026-11-19T21:15:00')])
  })
  it('重新盯：回到线外那一笔正好在整五分钟，或者五分钟线已经走到它前面，都认得它的时刻', () => {
    const now = at('2026-11-19T21:23:00')
    for (const [name, 向, out, past] of [['跌到 3,620', undefined, 3621, 3619], ['涨到 3,620', undefined, 3619, 3621], ['碰到 3,620', '跌', 3621, 3619], ['碰到 3,620', '涨', 3619, 3621]] as const) {
      for (const sec of ['00', '01', '50']) for (const ahead of [false, true]) {
        const S = st({ 先回: true, 重: true, ...(向 ? { 向 } : {}) })
        const old = bar('2026-11-19T21:05:00', past)
        const t0 = at(`2026-11-19T21:10:${sec}`)
        const t1 = at('2026-11-19T21:12:50')
        const see = (state: LineState, bars: Bar[], o: Partial<Quote>) => judge(line(name), state, quote(bars, o), NONE, now)
        const grown: Bar = { t: at('2026-11-19T21:10:00'), 低: 3619, 高: 3621, 收: out }
        const next = bar('2026-11-19T21:15:00', out)
        const a = see(S, ahead ? [old, grown, next] : [old, bar('2026-11-19T21:10:00', out)], { 价: out, 时刻: t0 })
        expect([a.hits, a.st.回于]).toEqual([[], t0])
        const b = see(a.st, ahead ? [old, grown, next] : [old, grown], { 价: past, 时刻: t1 })
        expect(b.hits).toMatchObject([{ 时刻: t1, 价: past }])
        expect(see(b.st, [old, grown, next], { 价: out, 时刻: at('2026-11-19T21:16:00') }).hits).toEqual([])
        // 只回去、反复看到同一笔、那根的低点分不清先后：不叫
        for (const bars of [[old, bar('2026-11-19T21:10:00', out)], [old, grown, next]]) expect(see(a.st, bars, { 价: out, 时刻: t0 }).hits).toEqual([])
      }
    }
  })
  it('重新盯：先后分得清的两笔、整根里先高后收在下面，都算回去过又到了；分不清的不算', () => {
    const [t0, t1] = [at('2026-11-19T21:10:50'), at('2026-11-19T21:12:50')]
    const now = at('2026-11-19T21:23:00')
    for (const [name, 向, out, past] of [['跌到 3,620', undefined, 3621, 3619], ['涨到 3,620', undefined, 3619, 3621], ['碰到 3,620', '跌', 3621, 3619], ['碰到 3,620', '涨', 3619, 3621]] as const) {
      const S = st({ 先回: true, 重: true, ...(向 ? { 向 } : {}) })
      const old = bar('2026-11-19T21:05:00', past)
      const see = (state: LineState, bars: Bar[], 价: number, 时刻: number) => judge(line(name), state, quote(bars, { 价, 时刻 }), NONE, now)
      const forming = (收: number): Bar => ({ t: at('2026-11-19T21:10:00'), 低: 3619, 高: 3621, 收 })
      // 只有最新价；五分钟线也跟着更新：两种都一样
      for (const live of [false, true]) {
        const a = see(S, live ? [old, { ...forming(out), 低: out, 高: out }] : [old], out, t0)
        expect([a.hits, a.st.回于]).toEqual([[], t0])
        expect(see(a.st, [old], out, t0).hits).toEqual([])
        const b = see(a.st, live ? [old, forming(past)] : [old], past, t1)
        expect(b.hits).toMatchObject([{ 时刻: t1, 价: past }])
        expect(see(b.st, [old, forming(past), bar('2026-11-19T21:15:00', past)], past, t1 + 300_000).hits).toEqual([])
      }
      // 一根里两边都到过、还没走完：分不清先后；走完收在线那边，就是回去过又到了
      const c = see(S, [old, forming(past)], past, t1)
      expect(c.hits).toEqual([])
      const whole = [old, forming(past), bar('2026-11-19T21:15:00', past)]
      expect(see(c.st, whole, past, at('2026-11-19T21:15:30')).hits).toMatchObject([{ 时刻: at('2026-11-19T21:10:00'), 价: past }])
      expect(see(S, whole, past, at('2026-11-19T21:15:30')).hits).toHaveLength(1) // 中间两笔都没看到，补齐后也认得
      // 走完收在外面：只是回去了，之前的低点不算
      const d = see(S, [old, forming(out), bar('2026-11-19T21:15:00', out)], out, at('2026-11-19T21:15:30'))
      expect([d.hits, d.st.到过]).toEqual([[], undefined])
      // 一直没回去：不叫
      expect(see(S, [old, bar('2026-11-19T21:10:00', past), bar('2026-11-19T21:15:00', past)], past, at('2026-11-19T21:15:30')).hits).toEqual([])
    }
  })
  it('关掉的不看', () => {
    expect(run('碰到 3,620', [bar('2026-11-19T21:05:00', 3500)], st({ 停: true })).hits).toEqual([])
  })
})

describe('行情缺一段、晚到、差几分', () => {
  it('中间那几根后来才补回来：照样叫，只叫一次', () => {
    const [a, b, c] = [bar('2026-11-19T21:30:00', 3680), bar('2026-11-19T21:35:00', 3600, 3670, 3660), bar('2026-11-19T21:40:00', 3680)]
    const first = run('跌到 3,620', [a!, c!])
    expect(first.hits).toEqual([])
    const second = run('跌到 3,620', [a!, b!, c!], first.st)
    expect(second.hits).toMatchObject([{ 时刻: b!.t, 价: 3600, 约: true }])
    expect(run('跌到 3,620', [a!, b!, c!], second.st).hits).toEqual([])
  })
  it('最新价先到、五分钟线还没跟上：按最新价叫', () => {
    const late = at('2026-11-19T21:44:00')
    const r = run('跌到 3,620', [bar('2026-11-19T21:30:00', 3680)], st(), NONE, { 价: 3600, 时刻: late })
    expect(r.hits).toMatchObject([{ 时刻: late, 价: 3600 }])
    expect(r.hits[0]!.约).toBeUndefined()
  })
  it('开始盯以前的价不算：接口晚到的旧成交不算，那五分钟里分不清先后的说一声、接着盯', () => {
    const S = st({ 起: at('2026-11-19T21:34:00') })
    const now = at('2026-11-19T21:40:30')
    // 最新一口是 21:30:30 的，明确在开始之前
    const old = run('跌到 3,620', [bar('2026-11-19T21:30:00', 3610)], S, NONE, { 价: 3610, 时刻: at('2026-11-19T21:30:30') }, now)
    expect([old.hits, old.st.到过, old.st.存疑]).toEqual([[], undefined, undefined])
    // 那五分钟走完：低点到过、收在线上面
    const first = bar('2026-11-19T21:30:00', 3610, 3650, 3640)
    const vague = run('跌到 3,620', [first, bar('2026-11-19T21:35:00', 3640)], old.st)
    expect([vague.hits, vague.st.存疑]).toEqual([[], first.t])
    const real = run('跌到 3,620', [first, bar('2026-11-19T21:35:00', 3640), bar('2026-11-19T21:50:00', 3618, 3640)], vague.st)
    expect(real.hits).toMatchObject([{ 时刻: at('2026-11-19T21:50:00') }])
    // 收价一定在开始之后：收在线下面就是到了
    expect(run('跌到 3,620', [bar('2026-11-19T21:30:00', 3610, 3650, 3615), bar('2026-11-19T21:35:00', 3640)], S).hits).toMatchObject([{ 时刻: at('2026-11-19T21:35:00'), 价: 3615 }])
    const pct = run('涨跌满 2%', [...CLOSE, bar('2026-11-20T07:30:00', 3594, 3660, 3650), bar('2026-11-20T07:35:00', 3650)], st({ 起: at('2026-11-20T07:31:00') }))
    expect([pct.hits, pct.st.存疑]).toEqual([[], at('2026-11-20T07:30:00')])
  })
  it('叫过的记得比往回重看的一个月更久：同一根不会几周后又叫一遍', () => {
    const bars = [bar('2026-11-03T02:25:00', 3700), bar('2026-11-03T02:30:00', 3700), bar('2026-11-03T07:20:00', 3600)]
    const a = run('涨跌满 2%', bars, st({ 起: at('2026-11-02T21:00:00') }))
    expect(a.hits).toHaveLength(1)
    const only = run('涨跌满 2%', [bar('2026-11-16T07:20:00', 3700)], a.st)
    expect(run('涨跌满 2%', [...bars, bar('2026-11-20T07:05:00', 3700)], only.st).hits).toEqual([])
  })
  it('收盘价缺着：不拿别的凑、说一声缺；补回来按对的算，该补的收盘线补上', () => {
    const bars = [bar('2026-11-20T02:20:00', 3700), bar('2026-11-20T02:30:00', 3650), bar('2026-11-20T07:05:00', 3620)]
    const a = run('涨跌满 2%', bars)
    expect([a.hits, a.st.缺]).toEqual([[], true])
    const c = run('收盘跌破 3,680', bars)
    expect(c.hits).toEqual([])
    const full = [bars[0]!, bar('2026-11-20T02:25:00', 3650), ...bars.slice(1)]
    expect(run('涨跌满 2%', full, a.st)).toMatchObject({ hits: [] })
    expect(run('涨跌满 2%', full, a.st).st.缺).toBeUndefined()
    expect(run('收盘跌破 3,680', full, c.st).hits).toMatchObject([{ 价: 3650 }])
    expect(run('涨跌满 2%', bars, a.st, { 价: { '2026-11-19': 3710 } }).hits).toMatchObject([{ 上个收盘: 3710 }])
  })
  it('单独一笔成交夹在缺口中间：不能把缺口切开或当成补上了', () => {
    expect(holes(quote([bar('2026-11-20T07:30:00', 1), bar('2026-11-20T07:50:00', 1)], { 时刻: at('2026-11-20T07:44:00') }), START)).toEqual([{ 从: at('2026-11-20T07:35:00'), 到: at('2026-11-20T07:50:00') }])
  })
  it('记下的缺口扣掉补回来的：中间补一根断成两段，只隔着没开市的还是一段', () => {
    const h = (a: string, b: string) => ({ 从: at(`2026-11-${a}:00`), 到: at(`2026-11-${b}:00`) })
    expect(stillMissing(h('20T07:35', '20T07:50'), quote([bar('2026-11-20T07:40:00', 1)]))).toEqual([h('20T07:35', '20T07:40'), h('20T07:45', '20T07:50')])
    expect(stillMissing(h('20T05:50', '20T07:10'), quote([bar('2026-11-20T07:20:00', 1)]))).toEqual([h('20T05:50', '20T07:10')])
  })
  it('接口在末尾多给的一格最新成交不当成一根：不冒出假缺口，时刻也准', () => {
    const t = ['2026-11-19T21:50:00', '2026-11-19T21:55:20'].map(x => at(x) / 1000)
    const parse = (meta: object) => parseQuote({ chart: { result: [{ meta, timestamp: t, indicators: { quote: [{ high: [3700, 3600], low: [3700, 3600], close: [3700, 3600] }] } }] } })
    // 接口两处都给了：认晚的那一笔
    expect(parse({ regularMarketPrice: 3590, regularMarketTime: t[1]! + 9 })).toMatchObject({ 价: 3590, 时刻: (t[1]! + 9) * 1000 })
    for (const q of [parse({ regularMarketPrice: 3600, regularMarketTime: t[1] }), parse({}), parse({ regularMarketPrice: 3590, regularMarketTime: t[1]! - 9 })]) {
      expect(q).toMatchObject({ 价: 3600, 时刻: t[1]! * 1000, 柱: [{ t: t[0]! * 1000 }] })
      expect(holes(q, START)).toEqual([])
      const h = judge(line('跌到 3,620'), st(), q, NONE, at('2026-11-19T22:05:30')).hits[0]!
      expect([h.时刻, h.约]).toEqual([t[1]! * 1000, undefined])
    }
  })
  it('接口给的 3614.89990234375 就是 3614.9：相等不算跌破，算涨到', () => {
    const v = 3614.89990234375
    const q = parseQuote({ chart: { result: [{ meta: { regularMarketPrice: v, regularMarketTime: at('2026-11-20T02:35:00') / 1000 }, timestamp: ['2026-11-20T02:25:00', '2026-11-20T02:30:00'].map(x => at(x) / 1000), indicators: { quote: [{ high: [v, v], low: [v, v], close: [v, v] }] } }] } })
    const hit = (s: string) => judge(line(s), st({ 向: undefined }), q, NONE, LATE).hits.length
    expect([hit('收盘跌破 3614.9'), hit('收盘跌破 3,615'), hit('涨到 3614.9'), hit('涨到 3,615'), hit('跌到 3614.9')]).toEqual([0, 1, 1, 0, 1])
  })
  it('两位小数的价标红说清，不和别的行混成一条', () => {
    const t = '行情：金价\n- 跌到 3620.01：一\n- 跌到 3620.04：二\n'
    expect(parseWatch(t).行.map(l => l.类)).toEqual(['不懂', '不懂'])
    expect(withoutLine(t, parseWatch(t).行[0]!.id)).toBe('行情：金价\n- 跌到 3620.04：二\n')
  })
  it('重新盯要写几点几分：同一天两次分得开，没写的标红', () => {
    const id = (x: string) => line(`跌到 3,620：甲（12-28 ${x}重新盯）`)
    expect(id('14:05 ').id).not.toBe(id('16:20 ').id)
    expect(id('14:05 ')).toMatchObject({ 名: '跌到 3,620', 打算: '甲', 重盯: true })
    expect(id('')).toMatchObject({ 类: '不懂', 问题: expect.stringContaining('几点几分') })
  })
})

describe('行情接口的返回', () => {
  it('空的那几根跳过，一口价都没有就报错', () => {
    const raw = (close: unknown[]) => ({ chart: { result: [{ meta: { regularMarketPrice: 3600, regularMarketTime: 1000, shortName: 'Gold Feb 27' }, timestamp: [600, 900], indicators: { quote: [{ high: close, low: close, close }] } }] } })
    expect(parseQuote(raw([null, 3601]))).toMatchObject({ 价: 3600, 时刻: 1_000_000, 合约: 'Gold Feb 27', 柱: [{ t: 900_000 }] })
    for (const bad of [raw([null, null]), {}, undefined, { chart: { result: null } }, 'x']) expect(() => parseQuote(bad)).toThrow('没有价')
  })
})
