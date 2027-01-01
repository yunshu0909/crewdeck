import type { ReactNode } from 'react'
import { Face } from '../components/Avatar'
import { 员工区文案, 占比文案, 收短分身, 格式化用量, type 名册结果, type 展开信息, type 日详情 } from '../../shared/usage'

// 「谁用的 · N 位」：通栏排行。点一行在原地展开他每天的小柱子、来路、大脑·模型。
// 默认前 10 位，其余收成「其余 N 位」；在册但这天没干活的人单独一行「另外 N 位这天没用量」。

type Person = { 身份: string; 名字: string; 总量: number }

function faceOf(p: Person, roster: 名册结果 | undefined): { node: ReactNode; name: string; ghost: boolean } {
  const known = roster && !roster.读不出
  const r = known ? roster.名单.find((x) => x.身份 === p.身份) : undefined
  const ghost = !!known && !r
  return {
    ghost,
    name: r?.名字 ?? p.名字,
    node: (
      <Face
        {...(r?.总管 ? { chief: true } : {})}
        {...(r?.外形 ? { look: r.外形 } : {})}
        {...(ghost ? { ghost: true } : {})}
        size="sm"
      />
    )
  }
}

export function EmployeeRows(props: {
  detail: 日详情
  roster?: 名册结果
  expanded?: 展开信息
  open?: string
  /** 按月看：小柱子上面写哪个月；点了某一天时那根深一点，看整月时都深。 */
  month?: { label: string; mark: number }
  /** 看的是整个月，不是某一天。 */
  whole?: boolean
  allExpanded: boolean
  onOpen: (身份: string) => void
  onAll: (v: boolean) => void
}) {
  const all = props.detail.员工
  const max = all[0]?.总量 ?? 1
  const shown = props.allExpanded ? all : all.slice(0, 10)
  const rest = all.slice(shown.length)
  const restSum = rest.reduce((a, p) => a + p.总量, 0)
  const known = props.roster && !props.roster.读不出
  const used = new Set(all.map((p) => p.身份))
  const idle = known ? props.roster!.名单.filter((r) => !used.has(r.身份)).length : 0
  const hasRest = all.length > 10
  const miniMax = Math.max(1, ...(props.expanded?.每天 ?? [0]))

  if (!all.length) {
    return (
      <div className="box elist">
        <div className="restline">{员工区文案(props.detail.种类, props.whole)}</div>
      </div>
    )
  }
  return (
    <div className="box elist">
      {shown.map((p) => {
        const face = faceOf(p, props.roster)
        const isOpen = props.open === p.身份
        return (
          <button type="button" key={p.身份} className={`crow${isOpen ? ' open' : ''}`} onClick={() => props.onOpen(p.身份)}>
            {face.node}
            <span className="nm">
              {face.name}
              {face.ghost && <small>已离职</small>}
            </span>
            <span className="bar">
              <i style={{ width: `${Math.max(0, (p.总量 / max) * 100)}%` }} />
            </span>
            <span className="v">{格式化用量(p.总量)}</span>
            <span className="pc">{占比文案(p.总量, props.detail.总量 ?? 0)}</span>
            {isOpen && (
              <span className="src">
                {props.expanded ? (
                  <>
                    <span className="src-label">{props.month ? `${props.month.label}每天` : '最近 30 天'}</span>
                    <span className="minib">
                      {props.expanded.每天.map((n, i) => (
                        <i key={i} className={props.whole || i === (props.month?.mark ?? props.expanded!.每天.length - 1) ? 't' : ''} style={{ height: `${(n / miniMax) * 100}%` }} />
                      ))}
                    </span>
                    {props.expanded.分身 && props.expanded.分身.length > 1 && (
                      <>
                        <span className="src-label">分身</span>
                        {(props.whole ? 收短分身(props.expanded.分身) : props.expanded.分身).map((m) => (
                          <span className="r" key={m.身份}>
                            <span className="k">
                              <span>{m.名字}</span>
                              <span>{格式化用量(m.总量)}</span>
                            </span>
                          </span>
                        ))}
                      </>
                    )}
                    <span className="src-label">来路</span>
                    {props.expanded.来路.map((r) => (
                      <span className="r" key={r.名}>
                        <span className="k">
                          <span>
                            {r.名}（{r.会话数} 段）
                          </span>
                          <span>{格式化用量(r.总量)}</span>
                        </span>
                      </span>
                    ))}
                    <span className="src-label">大脑 · 模型</span>
                    {props.expanded.大脑模型.map((x) => (
                      <span className="r" key={`${x.大脑}-${x.模型}`}>
                        <span className="k">
                          <span>
                            {x.名字} · {x.模型}
                          </span>
                          <span>{格式化用量(x.总量)}</span>
                        </span>
                      </span>
                    ))}
                  </>
                ) : (
                  <span className="src-label">读取中…</span>
                )}
              </span>
            )}
          </button>
        )
      })}
      {hasRest && !props.allExpanded && (
        <button type="button" className="restline more" onClick={() => props.onAll(true)}>
          其余 {rest.length} 位 · 合计 {格式化用量(restSum)} · 展开
        </button>
      )}
      {hasRest && props.allExpanded && (
        <button type="button" className="restline more" onClick={() => props.onAll(false)}>
          收起
        </button>
      )}
      {idle > 0 && <div className="restline">另外 {idle} 位{props.whole ? '这个月' : '这天'}没用量</div>}
    </div>
  )
}