import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { DeepSeek的话, 还没报过的话, 显示窗口, 来源行, 更新中文案, 钟点, type 有数卡, type 额度卡, type 额度脑 } from '../../shared/quota'

// 额度分区（问题池 #62，照定稿「额度页-卡片.png」/ 方案A）：一家一张卡，写还剩多少、几点刷新；DeepSeek 一条灰条。
// 问题池 #66：打开先画上一次查到的数（主进程说不用更新就不发查询），后台更新时卡底写「上次查于 … · 更新中」；
// 回到窗口只后台更新，不把已有数字撤成「查询中…」；10 秒没结果时主进程给「查不到」，有旧数就继续显示旧数。

const api = window.crewdeck
const CARDS: Array<[额度脑, string]> = [
  ['claude', 'Claude Code'],
  ['codex', 'Codex'],
  ['agy', 'Antigravity']
]
const ALL: 额度脑[] = ['claude', 'codex', 'agy', 'dsh']

type 查询中 = { 状态: '查询中' }
type Shown = 额度卡 | 查询中
type 卡 = { 显示: Shown; 更新中?: boolean }

const lvClass = (lv: '正常' | '快用完' | '用完') => (lv === '用完' ? ' quota-out' : lv === '快用完' ? ' quota-warn' : '')

function Bar({ w }: { w: number }) {
  return (
    <div className="quota-bar">
      <i className="quota-bar-fill" data-w={w > 0 ? undefined : '0'} style={{ width: `${w}%` }} />
    </div>
  )
}

function Numbers({ c, now }: { c: 有数卡; now: number }) {
  const ws = c.窗口.map((w) => 显示窗口(w, now, c.来源))
  if (ws.length === 1) {
    const w = ws[0]!
    return (
      <div className="quota-hero">
        <div className="quota-hero-row">
          <span className="quota-pct">
            {w.剩 === null ? '—' : `${w.剩}%`}
            <span className="quota-pct-sub">剩余</span>
          </span>
          <span className="quota-cycle">{w.名}</span>
        </div>
        <Bar w={w.宽} />
        {w.刷新 && <div className="quota-reset">{w.刷新}</div>}
      </div>
    )
  }
  return (
    <div className="quota-win-list">
      {ws.map((w, i) => (
        <div className={`quota-win${lvClass(w.级别)}`} key={`${w.名}-${i}`}>
          <div className="quota-win-row">
            <span className="quota-win-lab">{w.名}</span>
            <span className="quota-win-val">
              剩 <b>{w.剩 === null ? '—' : `${w.剩}%`}</b>
            </span>
          </div>
          <Bar w={w.宽} />
          {w.刷新 && <div className="quota-reset">{w.刷新}</div>}
        </div>
      ))}
    </div>
  )
}

function Card({ name, c, now, 更新中 }: { name: string; c: Shown; now: number; 更新中?: boolean }) {
  let cls = 'quota-card'
  let tier: string | undefined
  let body: ReactNode
  let src: string | undefined
  if (c.状态 === '有数') {
    tier = c.档位
    src = 更新中 ? 更新中文案(c.时刻, now) : 来源行(c, now)
    // 只有一个窗口：整张卡跟着变色（照方案A）；几个窗口：各窗口自己变色
    if (c.窗口.length === 1) cls += lvClass(显示窗口(c.窗口[0]!, now, c.来源).级别)
    body = <Numbers c={c} now={now} />
  } else if (c.状态 === '没登录') {
    cls += ' quota-unauth'
    body = <div className="quota-msg-box">{c.怎么登}</div>
  } else if (c.状态 === '查不到') {
    cls += ' quota-err'
    body = <div className="quota-msg-box">{c.为什么}</div>
  } else if (c.状态 === '还没报过') {
    body = <div className="quota-msg-box quota-msg-soft">{还没报过的话}</div>
  } else {
    body = (
      <div className="quota-hero">
        <span className="quota-wait">查询中…</span>
      </div>
    )
  }
  return (
    <article className={cls}>
      <div className="quota-card-top">
        <span className="quota-name">{name}</span>
        {tier && <span className="quota-tier">{tier}</span>}
      </div>
      {body}
      {src && <div className="quota-src">{src}</div>}
    </article>
  )
}

export function QuotaTab() {
  const [cards, setCards] = useState<Partial<Record<额度脑, 卡>>>({})
  const [askedAt, setAskedAt] = useState<number>()
  // 页面一直开着也要跟着时间走（跨过刷新时刻换成「已过刷新时间」）：每 15 秒、窗口回到前面时重画一次
  const [, setTick] = useState(0)
  const seq = useRef(0)
  const busy = useRef<Partial<Record<额度脑, boolean>>>({})
  /** 主进程认出换号、旧数作废：这次查询的结果不能再拿旧数兜底。 */
  const invalidated = useRef<Partial<Record<额度脑, boolean>>>({})
  const cardsRef = useRef(cards)
  cardsRef.current = cards

  const put = useCallback((b: 额度脑, 显示: Shown, 更新中 = false) => {
    setCards((old) => ({ ...old, [b]: { 显示, 更新中 } }))
  }, [])

  /** 真去问一次；保留是现在画面上的卡，查不到/超时且它还值得看就继续留着。 */
  const query = useCallback(
    (b: 额度脑, id: number, 保留?: Shown) => {
      if (busy.current[b]) return
      busy.current[b] = true
      // 页头写这一轮查询开始的时刻：回窗口后台重查也要跟着换，不能一直停在第一次打开的时间
      setAskedAt(Date.now())
      api
        .quota(b)
        .then(
          (c) => {
            if (id !== seq.current) return
            const 作废 = c.状态 === '查不到' && c.作废旧数 === true
            if (c.状态 === '查不到' && !作废 && !invalidated.current[b] && 保留 && 保留.状态 === '有数') {
              // 有旧数就留着；过期了也留，卡片要继续写「已过刷新时间」
              put(b, 保留)
              return
            }
            invalidated.current[b] = false
            put(b, c)
          },
          () => {
            if (id !== seq.current) return
            if (!invalidated.current[b] && 保留 && 保留.状态 === '有数') put(b, 保留)
            else put(b, { 状态: '查不到', 为什么: '暂时查不到（Crewdeck 没问到），下次打开再查' })
            invalidated.current[b] = false
          }
        )
        .finally(() => {
          if (id === seq.current) busy.current[b] = false
        })
    },
    [put]
  )

  /** 先问主进程「有没有旧数、要不要更新」，再决定画什么、要不要真去问。 */
  const load = useCallback(
    (b: 额度脑, id: number) => {
      api.quotaPreview(b).then(
        (p) => {
          if (id !== seq.current) return
          const 现在 = cardsRef.current[b]?.显示
          // 主进程的旧数没有 Antigravity 的模型组名：只有它家、窗口一直开着时，画面上这张完整卡优先；
          // 普通失败/还没拿到新卡时，也留着现有旧数（过期了也留，卡片要继续写「已过刷新时间」）
          let 先画: Shown | undefined = p.卡
          if (
            b === 'agy' &&
            现在?.状态 === '有数' &&
            !invalidated.current[b] &&
            (!先画 || 先画.状态 === '有数' || (先画.状态 === '查不到' && !先画.作废旧数))
          ) {
            先画 = 现在
          }
          if (先画) put(b, 先画, p.更新)
          else put(b, { 状态: '查询中' })
          if (p.更新) query(b, id, 先画)
        },
        () => {
          if (id !== seq.current) return
          const 现在 = cardsRef.current[b]?.显示
          if (现在) put(b, 现在, 现在.状态 === '有数')
          else put(b, { 状态: '查询中' })
          query(b, id, 现在)
        }
      )
    },
    [put, query]
  )

  useEffect(() => {
    const id = ++seq.current
    setAskedAt(Date.now())
    for (const b of ALL) load(b, id)
    const offInvalid = api.onQuotaInvalid((b) => {
      invalidated.current[b] = true
      put(b, { 状态: '查询中' })
    })
    const onFocus = () => {
      setTick((n) => n + 1)
      for (const b of ALL) load(b, id)
    }
    const tick = setInterval(() => setTick((n) => n + 1), 15_000)
    window.addEventListener('focus', onFocus)
    return () => {
      seq.current++
      clearInterval(tick)
      window.removeEventListener('focus', onFocus)
      offInvalid()
    }
  }, [load, put])

  const now = Date.now()
  const shown = CARDS.filter(([b]) => {
    const c = cards[b]?.显示
    return c && c.状态 !== '没装'
  })
  const dsh = cards.dsh?.显示.状态 === '按量'

  return (
    <>
      <div className="sw-head">
        <h2>额度</h2>
        {askedAt !== undefined && <span className="sum">打开时刷新 · {钟点(askedAt)}</span>}
      </div>
      <div className="sw-body">
        <section className="quota-cards" aria-label="大脑额度">
          <div className="quota-cards-head">
            <h4 className="quota-cards-title">额度 · 还剩多少</h4>
          </div>
          {!!shown.length && (
            <div className="quota-cards-grid">
              {shown.map(([b, name]) => (
                <Card key={b} name={name} c={cards[b]!.显示} now={now} 更新中={cards[b]!.更新中} />
              ))}
            </div>
          )}
          {dsh && (
            <div className="quota-payg">
              <span className="quota-payg-left">
                <span className="quota-payg-name">DeepSeek Harness</span>
                <span className="quota-tier">按量付费</span>
              </span>
              <span className="quota-payg-right">{DeepSeek的话}</span>
            </div>
          )}
        </section>
      </div>
    </>
  )
}
