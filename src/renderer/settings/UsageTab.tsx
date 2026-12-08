import { useCallback, useEffect, useRef, useState } from 'react'
import { 右文案, 还能往前, 还能往后, 格式化用量, type 名册结果, type 用量页 } from '../../shared/usage'
import { EmployeeRows } from './EmployeeRows'
import { UsageChart } from './UsageChart'

// 用量分区：取一页数据（30 天 + 选中天 + 展开员工 + 名册 + 自检），点柱子换天、点员工原地展开、
// 右上 ‹ › 挪 30 天。打开、切回这个分区、窗口获得焦点时连名册一起重取；每 60 秒只重取日文件。

const api = window.crewdeck
const DAY_MS = 24 * 60 * 60 * 1000

function labelOf(day: string): string {
  const [, m, d] = day.split('-').map(Number)
  return `${m}月${d}日`
}

function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number)
  const dt = new Date(Date.UTC(y!, m! - 1, d!) + n * DAY_MS)
  const pad = (x: number) => String(x).padStart(2, '0')
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`
}

function selfCheckLine(page: 用量页): string {
  const s = page.自检
  if (!s.扫过吗) return '统计还没跑过'
  const sec = (s.最近一次毫秒 / 1000).toFixed(s.最近一次毫秒 >= 10_000 ? 0 : 1)
  const mb = Math.round(s.最近一次峰值字节 / 1024 / 1024)
  const tail = s.最近24小时警告数 > 0 ? `最近 24 小时有 ${s.最近24小时警告数} 次警告` : '正常'
  return `统计最近一次用了 ${sec} 秒 · 占 ${mb} MB · ${tail}`
}

export function UsageTab() {
  const [roster, setRoster] = useState<名册结果>()
  const [page, setPage] = useState<用量页>()
  const [err, setErr] = useState<string>()
  const [allExpanded, setAllExpanded] = useState(false)
  // 当前窗口末尾、选中哪天、展开谁：定时刷新时照这一份重取，不拿旧范围盖掉你刚点的
  const cursor = useRef<{ end?: string; day?: string; open?: string }>({})
  // 「窗口末日」和「选中哪天」各自会不会跟着今天走：
  // - 初始、› 翻到今天：区间跟着今天（跨过北京时间零点自动滚到新的一天）；‹ 翻历史后不再跟。
  // - 初始不点、点今天：选中哪天也跟着今天；点昨天/更早只换详情，区间照样跟今天（合计不漏新的今天）。
  const followEnd = useRef(true)
  const followDay = useRef(true)
  const seq = useRef(0)

  const pull = useCallback(async (next?: { end?: string; day?: string; open?: string }, mode: 'keep' | 'follow' = 'keep') => {
    const cur =
      mode === 'follow'
        ? {
            ...(followEnd.current ? {} : { end: cursor.current.end }),
            ...(followDay.current ? {} : { day: cursor.current.day }),
            open: cursor.current.open
          }
        : { ...cursor.current, ...next }
    cursor.current = cur
    const id = ++seq.current
    try {
      const r = await api.usagePage({
        ...(cur.end ? { 范围末: cur.end } : {}),
        ...(cur.day ? { 选中日: cur.day } : {}),
        ...(cur.open ? { 展开员工: cur.open } : {})
      })
      if (id !== seq.current) return
      cursor.current = {
        end: r.范围.at(-1)?.日期,
        day: r.选中天.日期,
        open: cur.open && r.展开 ? cur.open : undefined
      }
      setPage(r)
      setErr(undefined)
    } catch (e) {
      if (id === seq.current) setErr(String((e as Error)?.message ?? e))
    }
  }, [])

  useEffect(() => {
    let alive = true
    const refreshRoster = () =>
      api.usageRoster().then(
        (r) => {
          if (alive) setRoster(r)
          return r
        },
        () => {
          if (alive) setRoster({ 读不出: true, 名单: [] })
        }
      )
    const refresh = () => pull(undefined, followEnd.current || followDay.current ? 'follow' : 'keep')
    const refreshAll = async () => {
      await refreshRoster()
      if (alive) await refresh()
    }
    void refreshAll()
    const t = setInterval(() => {
      if (alive) void refresh()
    }, 60_000)
    const onFocus = () => void refreshAll()
    window.addEventListener('focus', onFocus)
    const offUsage = api.onUsageInvalidated(() => void refresh())
    return () => {
      alive = false
      clearInterval(t)
      window.removeEventListener('focus', onFocus)
      offUsage()
    }
  }, [pull])

  const closeOpen = (): string | undefined => {
    cursor.current = { ...cursor.current, open: undefined }
    return undefined
  }
  const pick = (day: string) => {
    // 点柱子只换详情：点今天就在最新那头，点历史那天不把整段窗口钉住
    followDay.current = day === page?.今天
    setAllExpanded(false)
    void pull({ day, open: closeOpen() })
  }
  const openPerson = (身份: string) => {
    const next = cursor.current.open === 身份 ? undefined : 身份
    void pull({ open: next })
  }
  const page30 = (dir: -1 | 1) => {
    if (!page) return
    const head = page.范围[0]?.日期
    const last = page.范围.at(-1)?.日期
    if (!head || !last) return
    // 往前是一整段（新末日在旧头一天）；往后也是一整段，到今天截住，不一天一天挪
    const shifted = dir < 0 ? addDays(head, -1) : addDays(last, 30)
    const end = shifted > page.今天 ? page.今天 : shifted
    const nextHead = addDays(end, -29)
    const keepDay = page.选中天.日期 >= nextHead && page.选中天.日期 <= end ? page.选中天.日期 : undefined
    followEnd.current = end === page.今天
    followDay.current = end === page.今天 && (keepDay === undefined || keepDay === page.今天)
    if (!keepDay) setAllExpanded(false)
    void pull({ end, day: keepDay, open: keepDay ? cursor.current.open : closeOpen() })
  }

  if (!page) {
    return (
      <>
        <div className="sw-head">
          <h2>用量</h2>
        </div>
        <div className="sw-body">{err ? <div className="bad-text">{err}</div> : <div className="sw-empty">读取中…</div>}</div>
      </>
    )
  }

  const sum = page.范围.reduce((a, p) => a + (p.总量 ?? 0), 0)
  const sel = page.选中天
  const big = sel.种类 === '没用量' ? '0' : sel.总量 === null ? '—' : 格式化用量(sel.总量)
  const canPrev = 还能往前(page.范围[0]?.日期 ?? page.今天, page.起算日)
  const canNext = 还能往后(page.范围.at(-1)?.日期 ?? page.今天, page.今天)

  return (
    <>
      <div className="sw-head">
        <h2>用量</h2>
        <span className="sum">
          最近 30 天合计 <b>{格式化用量(sum)}</b>
        </span>
      </div>
      <div className="sw-body">
        {err && <div className="bad-text">{err}</div>}
        <UsageChart
          range={page.范围}
          selected={sel.日期}
          today={page.今天}
          onPick={pick}
          onPrev={() => page30(-1)}
          onNext={() => page30(1)}
          canPrev={canPrev}
          canNext={canNext}
        />
        <div className="day-sec">
          <div className="vsum">
            <span className="t">
              {labelOf(sel.日期)}
              {sel.日期 === page.今天 ? ' · 今天' : ''}
            </span>
            <span className="n">{big}</span>
            <span className="r">{右文案(sel.种类, sel.状态, sel.更新时间)}</span>
          </div>
          {!!sel.大脑.length && (
            <div className="blist">
              {sel.大脑.map((b) => (
                <span key={b.大脑}>
                  {b.名字} <b>{格式化用量(b.总量)}</b>
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="sw-sec">
          <h4>
            谁用的 · {sel.员工.length} 位
          </h4>
          <EmployeeRows
            detail={sel}
            {...(roster ? { roster } : {})}
            {...(page.展开 ? { expanded: page.展开 } : {})}
            {...(cursor.current.open ? { open: cursor.current.open } : {})}
            allExpanded={allExpanded}
            onOpen={openPerson}
            onAll={setAllExpanded}
          />
        </div>
      </div>
      <div className="sw-foot">
        <span className="ok">●</span> {selfCheckLine(page)}
      </div>
    </>
  )
}