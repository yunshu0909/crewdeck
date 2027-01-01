import { useEffect, useState } from 'react'
import { 右文案, 整月右文案, 还能往前, 还能往后, 格式化用量, type 名册结果, type 用量页 } from '../../shared/usage'
import { EmployeeRows } from './EmployeeRows'
import { UsageChart } from './UsageChart'
import { usageNav } from './usageNav'

// 用量分区：取一页数据（30 天 + 选中天 + 展开员工 + 名册 + 自检），点柱子换天、点员工原地展开、
// 右上 ‹ › 挪 30 天；切到「按月」（#167）时范围是一个自然月、‹ › 换月份，没点某一天就看整个月。打开、切回这个分区、窗口获得焦点时连名册一起重取；每 60 秒只重取日文件。

const api = window.crewdeck

function labelOf(day: string): string {
  const [, m, d] = day.split('-').map(Number)
  return `${m}月${d}日`
}

const shortMonth = (month: string): string => `${Number(month.slice(5))}月`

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
  const [nav] = useState(() => {
    let seen = ''
    return usageNav((q) => api.usagePage(q), (r) => {
      setErr('err' in r ? r.err : undefined)
      if ('err' in r) return
      // 换了一天、一个月或换了看法，「其余 N 位」收回去；同一页自己刷新、没读成都不动
      const now = `${r.page.月份 ?? ''} ${r.page.选中天.日期}`
      if (now !== seen) setAllExpanded(false)
      seen = now
      setPage(r.page)
    })
  })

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
    const refreshAll = async () => {
      await refreshRoster()
      if (alive) await nav.refresh()
    }
    void refreshAll()
    const t = setInterval(() => {
      if (alive) void nav.refresh()
    }, 60_000)
    const onFocus = () => void refreshAll()
    window.addEventListener('focus', onFocus)
    const offUsage = api.onUsageInvalidated(() => void nav.refresh())
    return () => {
      alive = false
      clearInterval(t)
      window.removeEventListener('focus', onFocus)
      offUsage()
    }
  }, [nav])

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
  const month = page.月份
  const canPrev = 还能往前(page.范围[0]?.日期 ?? page.今天, page.起算日)
  const canNext = 还能往后(page.范围.at(-1)?.日期 ?? page.今天, page.今天)

  return (
    <>
      <div className="sw-head">
        <h2>用量</h2>
        <span className="sum">
          {month ? `${shortMonth(month)}合计` : '最近 30 天合计'} <b>{格式化用量(sum)}</b>
          {month && page.起算日?.startsWith(month) ? ` · ${labelOf(page.起算日)}起` : ''}
        </span>
      </div>
      <div className="sw-body">
        {err && <div className="bad-text">{err}</div>}
        <UsageChart
          range={page.范围}
          {...(page.整月 ? {} : { selected: sel.日期 })}
          {...(month ? { month } : {})}
          onMode={(m) => void nav.setMode(m)}
          today={page.今天}
          onPick={(day) => void nav.pick(day)}
          onPrev={() => void nav.flip(-1)}
          onNext={() => void nav.flip(1)}
          canPrev={canPrev}
          canNext={canNext}
        />
        <div className="day-sec">
          <div className="vsum">
            <span className="t">
              {page.整月 && month ? shortMonth(month) : labelOf(sel.日期)}
              {page.整月 ? (canNext ? ' · 整月' : ' · 到今天') : sel.日期 === page.今天 ? ' · 今天' : ''}
            </span>
            <span className="n">{big}</span>
            {month && !page.整月 && (
              <button type="button" className="back" onClick={() => void nav.wholeMonth()}>
                看整月
              </button>
            )}
            <span className="r">{page.整月 ? 整月右文案(page.范围, page.今天) : 右文案(sel.种类, sel.状态, sel.更新时间)}</span>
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
            {...(page.展开 ? { expanded: page.展开, open: page.展开.身份 } : {})}
            {...(month ? { month: { label: shortMonth(month), mark: page.范围.findIndex((p) => p.日期 === sel.日期) } } : {})}
            whole={!!page.整月}
            allExpanded={allExpanded}
            onOpen={(身份) => void nav.openPerson(身份)}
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