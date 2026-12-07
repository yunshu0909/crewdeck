import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { DeepSeek的话, 还没报过的话, 显示窗口, 来源行, 钟点, type 有数卡, type 额度卡, type 额度脑 } from '../../shared/quota'

// 额度分区（问题池 #62，照定稿「额度页-卡片.png」/ 方案A）：一家一张卡，写还剩多少、几点刷新；DeepSeek 一条灰条。
// 切进这一页查一次；窗口重新拿到焦点、离上次查过了 60 秒再查。各家查完各自先出来，不互相等。

const api = window.crewdeck
const CARDS: Array<[额度脑, string]> = [
  ['claude', 'Claude Code'],
  ['codex', 'Codex'],
  ['agy', 'Antigravity']
]
const ALL: 额度脑[] = ['claude', 'codex', 'agy', 'dsh']
const AGAIN_MS = 60_000

type 查询中 = { 状态: '查询中' }
type Shown = 额度卡 | 查询中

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
      {ws.map((w) => (
        <div className={`quota-win${lvClass(w.级别)}`} key={w.名}>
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

function Card({ name, c, now }: { name: string; c: Shown; now: number }) {
  let cls = 'quota-card'
  let tier: string | undefined
  let body: ReactNode
  let src: string | undefined
  if (c.状态 === '有数') {
    tier = c.档位
    src = 来源行(c, now)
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
  const [cards, setCards] = useState<Partial<Record<额度脑, Shown>>>({})
  const [askedAt, setAskedAt] = useState<number>()
  // 页面一直开着也要跟着时间走（跨过刷新时刻换成「已过刷新时间」）：每 15 秒、窗口回到前面时重画一次
  const [, setTick] = useState(0)
  const last = useRef(0)
  const seq = useRef(0)

  const refresh = useCallback(() => {
    const id = ++seq.current
    const t = Date.now()
    last.current = t
    setAskedAt(t)
    // 每轮查询各家先写「查询中…」（R12），各自查完各自换上；已知没装的不再画出来
    setCards((old) => Object.fromEntries(ALL.map((b) => [b, old[b]?.状态 === '没装' ? old[b] : { 状态: '查询中' }])))
    for (const b of ALL) {
      api.quota(b).then(
        (c) => {
          if (id === seq.current) setCards((old) => ({ ...old, [b]: c }))
        },
        () => {
          if (id === seq.current) setCards((old) => ({ ...old, [b]: { 状态: '查不到', 为什么: '暂时查不到（Crewdeck 没问到），下次打开再查' } }))
        }
      )
    }
  }, [])

  useEffect(() => {
    refresh()
    const onFocus = () => {
      setTick((n) => n + 1)
      if (Date.now() - last.current > AGAIN_MS) refresh()
    }
    const tick = setInterval(() => setTick((n) => n + 1), 15_000)
    window.addEventListener('focus', onFocus)
    return () => {
      seq.current++
      clearInterval(tick)
      window.removeEventListener('focus', onFocus)
    }
  }, [refresh])

  const now = Date.now()
  const shown = CARDS.filter(([b]) => cards[b] && cards[b].状态 !== '没装')
  const dsh = cards.dsh?.状态 === '按量'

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
                <Card key={b} name={name} c={cards[b]!} now={now} />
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
