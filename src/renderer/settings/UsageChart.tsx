import { 月标题 } from '../../shared/staff'
import { 格式化用量, type 日点 } from '../../shared/usage'

// 每天一根柱子：所有员工每天总量，近 30 天或一整个月（#167）。左边三档刻度（0、一半、上限），底下隔 5 天标日期、最右写「今天」。
// 选中那根深、顶上写数值；点一根换下面那天。没统计到是虚线框，没用量是贴底细线，起算前、还没到是空位。

const M = 1_000_000

function labelOf(day: string): string {
  const [, m, d] = day.split('-').map(Number)
  return `${m}月${d}日`
}
function slashOf(day: string): string {
  const [, m, d] = day.split('-').map(Number)
  return `${m}/${d}`
}

/** 坐标上限：1/2/2.5/4/5/6/8/10 × 10 的整数幂，至少 10M；超过 200M 向上取整到 100M。 */
function niceMax(n: number): number {
  const m = n / M
  if (m > 200) return Math.ceil(m / 100) * 100 * M
  for (const s of [10, 20, 25, 40, 50, 60, 80, 100, 200]) if (m <= s) return s * M
  return 200 * M
}

function tipOf(p: 日点): string {
  const head = `${labelOf(p.日期)} · `
  if (p.种类 === '起算前') return `${head}还没开始统计`
  if (p.种类 === '还没到') return `${head}还没到`
  if (p.种类 === '没统计到') return `${head}没统计到`
  if (p.种类 === '还没统计') return `${head}还没统计`
  if (p.种类 === '没用量') return `${head}没用量`
  const partial = p.状态 === '部分源已不在' || p.状态 === '按最后一次快照存档' ? '；部分原始记录已不在了，这天可能偏少' : ''
  return `${head}${格式化用量(p.总量 ?? 0)}${partial}`
}

export function UsageChart(props: {
  range: 日点[]
  /** 按月看整个月时没有选中哪天。 */
  selected?: string
  today: string
  /** 按月看时是哪个月。 */
  month?: string
  onMode: (byMonth: boolean) => void
  onPick: (day: string) => void
  onPrev: () => void
  onNext: () => void
  canPrev: boolean
  canNext: boolean
}) {
  if (!props.range.length) return null
  const max = Math.max(0, ...props.range.map((p) => p.总量 ?? 0))
  const top = niceMax(max)
  const first = props.range[0]!.日期
  const last = props.range.at(-1)!.日期
  const grid = [0, 0.5, 1].map((f) => (
    <span key={f} className="yl" style={{ bottom: `${f * 100}%`, transform: 'translateY(50%)' }}>
      {f ? 格式化用量(top * f) : '0'}
    </span>
  ))
  const cols = props.range.map((p, i) => {
    const sel = p.日期 === props.selected
    const title = tipOf(p)
    const isToday = p.日期 === props.today
    if (p.种类 === '起算前' || p.种类 === '还没到') return <div key={p.日期} className="col before" title={title} />
    if (p.种类 === '没统计到') {
      return (
        <button type="button" key={p.日期} className={`col miss${sel ? ' sel' : ''}`} data-day={p.日期} title={title} onClick={() => props.onPick(p.日期)}>
          <i />
        </button>
      )
    }
    if (p.种类 === '没用量' || p.种类 === '还没统计') {
      return (
        <button
          type="button"
          key={p.日期}
          className={`col zero${sel ? ' sel' : ''}${p.种类 === '还没统计' ? ' pending' : ''}`}
          data-day={p.日期}
          title={title}
          onClick={() => props.onPick(p.日期)}
        >
          <i />
        </button>
      )
    }
    const h = top > 0 ? Math.min(100, ((p.总量 ?? 0) / top) * 100) : 0
    return (
      <button type="button" key={p.日期} className={`col${sel ? ' sel' : ''}`} data-day={p.日期} title={title} onClick={() => props.onPick(p.日期)}>
        <i style={{ height: `${h}%` }} />
        {sel && <span className="lab" style={{ bottom: `${h}%` }}>{格式化用量(p.总量 ?? 0)}</span>}
      </button>
    )
  })
  const byMonth = props.month !== undefined
  const at = props.range.findIndex((p) => p.日期 === props.today)
  const xl = props.range.map((p, i) => {
    const isToday = i === at
    // 按月时「今天」会落在中间，紧挨着的日期让开
    const show = isToday || (i % 5 === 0 && !(byMonth && at >= 0 && Math.abs(i - at) < 2))
    return (
      <span key={p.日期} className={isToday ? 't' : ''}>
        {show ? (isToday ? '今天' : slashOf(p.日期)) : ''}
      </span>
    )
  })
  return (
    <div className="chart">
      <div className="cap">
        <h4>
          所有员工每天总量 · {props.month ? 月标题(props.month) : `${labelOf(first)} – ${labelOf(last)}`}
        </h4>
        <span>
          <div className="seg" role="group" aria-label="怎么看">
            {[false, true].map((m) => (
              <button type="button" key={String(m)} className={byMonth === m ? 'on' : ''} aria-pressed={byMonth === m} onClick={() => props.onMode(m)}>
                {m ? '按月' : '近 30 天'}
              </button>
            ))}
          </div>
          <button type="button" className="round" aria-label={byMonth ? '上个月' : '往前 30 天'} title={byMonth ? '上个月' : '再往前 30 天'} disabled={!props.canPrev} onClick={props.onPrev}>
            ‹
          </button>
          <button type="button" className="round" aria-label={byMonth ? '下个月' : '往后 30 天'} title={byMonth ? '下个月' : '往后 30 天'} disabled={!props.canNext} onClick={props.onNext}>
            ›
          </button>
        </span>
      </div>
      <div className="plot">
        {[0.5, 1].map((f) => (
          <div key={f} className="grid" style={{ bottom: `${f * 100}%` }} />
        ))}
        {grid}
        <div className={`cols${byMonth && !props.selected ? ' whole' : ''}`}>{cols}</div>
      </div>
      <div className="xl">{xl}</div>
    </div>
  )
}