import { useState } from 'react'
import { ProfileTools } from './ProfileTools'
import { type BrainId, type EmployeeDetail, type EmployeeSummary } from '../../shared/types'
import { Avatar } from './Avatar'
import { rowStatus } from './sidebarModel'

const errText = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

const Chev = () => (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m6 3 5 5-5 5" />
  </svg>
)

export function Profile(props: {
  detail: EmployeeDetail
  face: EmployeeSummary
  onClose: () => void
  clones: EmployeeSummary[]
  onOpenClone?: () => void
  onCloseClone: (id: string, anchor: HTMLButtonElement) => void
  openingClone: boolean
  onOpenFolder: () => void
  /** 「想改设定？跟它说」：往输入框里预填半句。 */
  onAskChange: () => void
  onRename?: (name: string) => Promise<void>
  brain?: BrainId
  onAskChief: () => void
  /** 例行任务开关。 */
  onToggleRoutine?: (id: string, on: boolean) => Promise<void>
  /** 「创建例行任务」：往输入框预填半句。 */
  onCreateRoutine?: () => void
  /** 删除这个员工（总管没有这一项）。 */
  onDelete?: () => void
  /** 它在干活或在等你确认：删除按钮灰着。 */
  busy?: boolean
}) {
  const { detail } = props
  const [expanded, setExpanded] = useState(false)
  const [all, setAll] = useState(false)
  const memories = [...detail.记忆].reverse()
  const [naming, setNaming] = useState<string>()
  const [nameErr, setNameErr] = useState<string>()
  const save = () => {
    if (naming === undefined || !props.onRename) return
    props.onRename(naming).then(
      () => setNaming(undefined),
      (err) => setNameErr(errText(err))
    )
  }
  return (
    <aside className="panel" aria-label="员工资料">
      <div className="head">
        <button type="button" className="round x" onClick={props.onClose} aria-label="关上资料" title="关上  Esc">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
            <path d="m4 4 8 8M12 4l-8 8" />
          </svg>
        </button>
        <Avatar e={props.face} size="big" />
        <div className="profile-title">
          {naming === undefined ? (
            props.onRename ? (
              <button type="button" className="nm" onClick={() => (setNaming(detail.概要.名字), setNameErr(undefined))} title="点一下改名" aria-label="改名">
                {detail.概要.名字}
              </button>
            ) : (
              <div className="nm">{detail.概要.名字}{props.face.分身 && <small>当前分身</small>}</div>
            )
          ) : (
            <form className="rename" onKeyDown={(e) => {
              if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
              e.stopPropagation()
              setNaming(undefined)
            }} onSubmit={(e) => {
              e.preventDefault()
              save()
            }}>
              <input aria-label="新名字" value={naming} autoFocus onChange={(e) => setNaming(e.target.value)} />
              <div className="row-btns">
                <button type="button" className="btn" onClick={() => setNaming(undefined)}>算了</button>
                <button type="submit" className="btn pri">保存名字</button>
              </div>
            </form>
          )}
          {nameErr && <div className="bad-text">{nameErr}</div>}
          {detail.概要.头衔 && <div className="ti">{detail.概要.头衔}</div>}
        </div>
      </div>
      {detail.概要.问题.length > 0 && (
        <section>
          <h4>设置有问题</h4>
          <div className="box">
            {detail.概要.问题.map((p) => (
              <div className="line bad-text" key={p}>
                {p}
              </div>
            ))}
          </div>
        </section>
      )}
      {!props.face.总管 && (
        <section aria-label="分身">
          <h4>分身
            {props.onOpenClone && <button disabled={props.openingClone} onClick={props.onOpenClone}>＋ 开分身</button>}
          </h4>
          <div className="box">
            {props.clones.map((clone) => {
              const state = rowStatus(clone)
              return (
                <div className="line profile-clone" key={clone.id}>
                  <span className="grow">
                    {clone.名字} <span className="muted">· {clone.id === props.face.id ? '当前' : clone.分身?.做完就关 ? '做完就关' : state.st ?? '空着'}</span>
                  </span>
                  <button type="button" className="btn clone-profile-close"
                    aria-label={`关掉 ${clone.名字}`} onClick={(ev) => props.onCloseClone(clone.id, ev.currentTarget)}>关掉</button>
                </div>
              )
            })}
          </div>
        </section>
      )}
      <ProfileTools owner={props.face.分身?.本人 ?? props.face.id} brain={props.brain} onAsk={props.onAskChief} />
      {!props.face.分身 && (
        <section aria-label="例行任务">
          <h4>例行任务
            {props.onCreateRoutine && <button onClick={props.onCreateRoutine}>＋ 新建</button>}
          </h4>
          <div className="box">
            {detail.例行任务.length ? (
              detail.例行任务.map((r) => (
                <div className="line routine" key={r.id} data-routine={r.id}>
                  {r.问题 ? (
                    <span className="grow">
                      <span className="bad-text">读不懂：{r.问题}</span>
                      <span className="muted rt-what">{r.事}</span>
                    </span>
                  ) : (
                    <>
                      <span className="grow">
                        <span className="rt-when">{r.时间}</span>
                        <span className="rt-what">{r.事}</span>
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={r.开着}
                        aria-label={`${r.开着 ? '停用' : '开启'}例行任务：${r.事}`}
                        className={`sw${r.开着 ? ' on' : ''}`}
                        onClick={() => void props.onToggleRoutine?.(r.id, !r.开着).catch((e) => setNameErr(errText(e)))}
                      />
                    </>
                  )}
                </div>
              ))
            ) : (
              <div className="line">
                <span className="grow muted">还没有</span>
              </div>
            )}
          </div>
        </section>
      )}
      <section aria-label="它是谁">
        <h4>它是谁
          <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? '收起 ▴' : '展开全文 ▾'}</button>
        </h4>
        <div className="box">
          <div className={expanded ? 'whoami' : 'whoami clamp'}>{detail.我是谁 || '（没有我是谁.md）'}</div>
          <button type="button" className="line change-who" onClick={props.onAskChange}>
            <span className="grow">想改设定？跟它说</span>
            <Chev />
          </button>
        </div>
      </section>
      <section aria-label="记忆">
        <h4>它记住的{memories.length > 2 && <>
          {all ? `（共 ${memories.length} 条）` : `（最近 2 / 共 ${memories.length} 条）`}
          <button aria-expanded={all} onClick={() => setAll(!all)}>{all ? '收起 ▴' : `全部 ${memories.length} 条 ▾`}</button>
        </>}</h4>
        <div className="box">
          {(all ? memories : memories.slice(0, 2)).map(m => (
            <div className="line" key={m.文件}><span className={all ? 'grow' : 'grow clamp'}>{m.一句话}</span></div>
          ))}
          {!memories.length && <div className="line muted">还没有</div>}
        </div>
      </section>
      <section>
        <div className="box">
          <button type="button" className="line" onClick={props.onOpenFolder}>
            <span className="grow">在访达里打开它的文件夹</span>
            <Chev />
          </button>
          {props.onDelete && (
            <button type="button" className="line danger" disabled={props.busy} onClick={props.onDelete}>
              删除这个员工
            </button>
          )}
        </div>
        {props.onDelete && props.busy && <div className="note">它在干活，先让它停下</div>}
      </section>
    </aside>
  )
}
