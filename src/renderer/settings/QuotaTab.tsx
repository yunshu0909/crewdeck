import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { 还没报过的话, 显示窗口, 来源行, 更新中文案, 钟点, type DeepSeek计费, type 有数卡, type 额度卡, type 额度脑 } from '../../shared/quota'

// 额度分区（问题池 #62，照定稿「额度页-卡片.png」/ 方案A）：一家一张卡，写还剩多少、几点刷新；DeepSeek 一条灰条。
// 问题池 #66：打开先画上一次查到的数（主进程说不用更新就不发查询），后台更新时卡底写「上次查于 … · 更新中」；
// 回到窗口只后台更新，不把已有数字撤成「查询中…」。
// 问题池 #84：几小时前的旧数在后台重查期间不按现状标红/标橙，一直写到这次查询真回来。
// #66 后续：官方程序后台最多跑 60 秒（主进程），页面上的「查询中…」「更新中」从这次查询开始最多 10 秒：
// 到点有旧数照旧显示旧数，没有就写「后台还在查」；后到的结果页面还开着就换上。查询时卡片底边一条按 10 秒走的细进度条。

const api = window.crewdeck
const CARDS: Array<[额度脑, string]> = [
  ['claude', 'Claude Code'],
  ['codex', 'Codex'],
  ['agy', 'Antigravity']
]
const ALL: 额度脑[] = ['claude', 'codex', 'agy', 'dsh']
const DeepSeek计费文案: Record<DeepSeek计费, { 徽标: string; 说明: string }> = {
  'Token Plan': { 徽标: '套餐', 说明: '默认走千帆 Token Plan 套餐，额度看千帆控制台' },
  'Coding Plan': { 徽标: '套餐', 说明: '默认走千帆 Coding Plan 套餐，额度看千帆控制台' },
  按量: { 徽标: '按量付费', 说明: '默认按量付费，余额看 DeepSeek 控制台' },
  千帆按量: { 徽标: '按量付费', 说明: '默认按量付费，余额看千帆控制台' },
  不知道: { 徽标: '这里不查', 说明: '额度看 DeepSeek 或千帆控制台（这里不查）' }
}

type 查询中 = { 状态: '查询中' }
type Shown = 额度卡 | 查询中
/** 起点：这次查询从什么时候开始（转圈、进度条、10 秒保底都按它算）；不在查就没有。 */
type 卡 = { 显示: Shown; 更新中?: boolean; 起点?: number }

/** 页面最多转圈多久。 */
const 页面等 = 10_000
const 还在后台查: 额度卡 = { 状态: '查不到', 为什么: '暂时查不到（10 秒没查到），后台还在查，查到就显示' }
const 在查 = (c: 卡 | undefined): c is 卡 & { 起点: number } =>
  !!c && c.起点 !== undefined && (c.显示.状态 === '查询中' || (c.更新中 === true && c.显示.状态 === '有数'))

const lvClass = (lv: '正常' | '快用完' | '用完') => (lv === '用完' ? ' quota-out' : lv === '快用完' ? ' quota-warn' : '')

function Bar({ w }: { w: number }) {
  return (
    <div className="quota-bar">
      <i className="quota-bar-fill" data-w={w > 0 ? undefined : '0'} style={{ width: `${w}%` }} />
    </div>
  )
}

function Numbers({ c, now, 旧数 }: { c: 有数卡; now: number; 旧数?: boolean }) {
  const ws = c.窗口.map((w) => 显示窗口(w, now, c.来源))
  // 后台还在查：这些数字是上次查的，不当现状标红/橙
  const lvOf = (lv: '正常' | '快用完' | '用完') => (旧数 ? '正常' : lv)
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
        <div className={`quota-win${lvClass(lvOf(w.级别))}`} key={`${w.名}-${i}`}>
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

/** 卡片底边的细进度条：从起点按 10 秒匀速走满。挂上时算好已经走了多久，之后重画不改，动画不会跳。 */
function Progress({ 起点 }: { 起点: number }) {
  const [挂上] = useState(() => Date.now())
  const 已走 = Math.min(页面等, Math.max(0, 挂上 - 起点))
  return (
    <div className="quota-progress" aria-hidden="true">
      <i style={{ animationDuration: `${页面等}ms`, animationDelay: `-${已走}ms` }} />
    </div>
  )
}

function Card({ name, c, now, 更新中, 起点 }: { name: string; c: Shown; now: number; 更新中?: boolean; 起点?: number }) {
  let cls = 'quota-card'
  let tier: string | undefined
  let body: ReactNode
  let src: string | undefined
  if (c.状态 === '有数') {
    tier = c.档位
    src = 更新中 ? 更新中文案(c.时刻, now) : 来源行(c, now)
    // 只有一个窗口：整张卡跟着变色（照方案A）；几个窗口：各窗口自己变色。后台还在查时不按旧数变色
    if (c.窗口.length === 1 && !更新中) cls += lvClass(显示窗口(c.窗口[0]!, now, c.来源).级别)
    body = <Numbers c={c} now={now} 旧数={更新中} />
  } else if (c.状态 === '没登录') {
    cls += ' quota-unauth'
    body = <div className="quota-msg-box">{c.怎么登}</div>
  } else if (c.状态 === '查不到') {
    cls += ' quota-err'
    body = <div className="quota-msg-box">{c.为什么}</div>
  } else if (c.状态 === '离线') {
    body = <div className="quota-msg-box quota-msg-soft">—</div>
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
      {起点 !== undefined && <Progress key={起点} 起点={起点} />}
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
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())

  /** 10 秒保底：到点这张卡还是同一轮在转，就收起来（有旧数显示旧数，没有写后台还在查）。不靠主进程回话。 */
  const settle = useCallback((b: 额度脑, 起点: number) => {
    setCards((old) => {
      const c = old[b]
      if (!在查(c) || c.起点 !== 起点) return old
      // 有旧数：10 秒只收起进度条，卡底继续写「更新中」到这次查询真回来
      return { ...old, [b]: c.显示.状态 === '查询中' ? { 显示: 还在后台查 } : { 显示: c.显示, ...(c.更新中 ? { 更新中: true } : {}) } }
    })
  }, [])

  /** 起点：这张卡开始转圈的时刻（查询中、更新中才给），10 秒后自动收。 */
  const put = useCallback(
    (b: 额度脑, 显示: Shown, 更新中 = false, 起点?: number) => {
      setCards((old) => ({ ...old, [b]: { 显示, 更新中, ...(起点 !== undefined ? { 起点 } : {}) } }))
      if (起点 === undefined) return
      const t = setTimeout(() => {
        timers.current.delete(t)
        settle(b, 起点)
      }, Math.max(0, 起点 + 页面等 - Date.now()))
      timers.current.add(t)
    },
    [settle]
  )

  /** 真去问一次；保留是现在画面上的卡，查不到且它还值得看就继续留着。这家已经在查就不再问，画面也不动。
   *  已在查：主进程说后台这次从几点开始查的（切页签、重开设置窗口时），进度条和 10 秒接着它算，已过 10 秒直接收起。 */
  const query = useCallback(
    (b: 额度脑, id: number, 保留?: Shown, 已在查?: number) => {
      if (busy.current[b]) return
      busy.current[b] = true
      const 起点 = Math.min(Date.now(), 已在查 ?? Date.now())
      // 页头写这一轮查询开始的时刻：回窗口后台重查也要跟着换，不能一直停在第一次打开的时间
      setAskedAt(起点)
      const 有旧数 = 保留?.状态 === '有数'
      // 已在查且过了 10 秒：进度条收起；有旧数就继续写「更新中」到这个查询真回来
      if (Date.now() - 起点 >= 页面等) put(b, 有旧数 ? 保留! : 还在后台查, 有旧数)
      else if (保留 && 保留.状态 !== '查询中') put(b, 保留, 有旧数, 有旧数 ? 起点 : undefined)
      else put(b, { 状态: '查询中' }, false, 起点)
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

  /** 先问主进程「有没有旧数、要不要更新」，再决定画什么、要不要真去问。这家正在查（回窗口时）就不动它。 */
  const load = useCallback(
    (b: 额度脑, id: number) => {
      if (busy.current[b]) return
      api.quotaPreview(b).then(
        (p) => {
          if (id !== seq.current || busy.current[b]) return
          const 现在 = cardsRef.current[b]?.显示
          // Antigravity 旧数落盘时已经带着组名；窗口一直开着时仍以画面上这张完整卡优先（时刻更新）；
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
          if (p.更新) query(b, id, 先画, p.查询起点)
          else if (先画) put(b, 先画)
          else query(b, id, undefined, p.查询起点)
        },
        () => {
          if (id !== seq.current) return
          query(b, id, cardsRef.current[b]?.显示)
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
      // 撤下原账号的数：还在 10 秒内就接着原来的起点转，已经收起了就直接写后台还在查
      const 原 = cardsRef.current[b]
      if (在查(原)) put(b, { 状态: '查询中' }, false, 原.起点)
      else put(b, 还在后台查)
    })
    const onFocus = () => {
      setTick((n) => n + 1)
      for (const b of ALL) load(b, id)
    }
    const tick = setInterval(() => setTick((n) => n + 1), 15_000)
    window.addEventListener('focus', onFocus)
    const pending = timers.current
    return () => {
      seq.current++
      for (const t of pending) clearTimeout(t)
      pending.clear()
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
  const dsh = cards.dsh?.显示
  const dsh文案 = dsh?.状态 === '不查' ? DeepSeek计费文案[dsh.计费] : undefined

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
                <Card key={b} name={name} c={cards[b]!.显示} now={now} 更新中={cards[b]!.更新中} 起点={在查(cards[b]) ? cards[b]!.起点 : undefined} />
              ))}
            </div>
          )}
          {dsh文案 && (
            <div className="quota-payg">
              <span className="quota-payg-left">
                <span className="quota-payg-name">DeepSeek Harness</span>
                <span className="quota-tier">{dsh文案.徽标}</span>
              </span>
              <span className="quota-payg-right">{dsh文案.说明}</span>
            </div>
          )}
        </section>
      </div>
    </>
  )
}
