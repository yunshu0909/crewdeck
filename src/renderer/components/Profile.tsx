import { useState } from 'react'
import { BRAIN_IDS, BRAIN_NAMES, type EmployeeDetail, type EmployeeSummary } from '../../shared/types'
import { Avatar } from './Avatar'
import { rowStatus } from './Sidebar'

// 资料（设计规范 7.4）：从右边滑出来的第二张卡。关闭钮、大头像、名字（点一下改名）、头衔；
// 它是谁（「我是谁」原文 +「想改？跟它说」）；它记住的；在访达里打开它的文件夹；最下面照实列出不在它文件夹里的、
// 要装的软件、各家大脑全局共用的。例行任务这一版不出现（定时开工是 0.9）。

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
  /** 「想改？跟它说」：往输入框里预填半句。 */
  onAskChange: () => void
  onRename?: (name: string) => Promise<void>
  /** 点一份交接要点（换大脑时写的）。 */
  onHandoff?: (file: string) => void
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
        <Avatar e={props.face} size="huge" />
        {naming === undefined ? (
          props.onRename ? (
            <button type="button" className="nm" onClick={() => (setNaming(detail.概要.名字), setNameErr(undefined))} title="点一下改名" aria-label="改名">
              {detail.概要.名字}
            </button>
          ) : (
            <div className="nm">{detail.概要.名字}</div>
          )
        ) : (
          <form
            className="rename"
            onKeyDown={(e) => {
              // 改名时按 Esc：只退出改名，不关资料；输入法选字时的 Esc 归输入法
              if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
              e.stopPropagation()
              setNaming(undefined)
            }}
            onSubmit={(e) => {
              e.preventDefault()
              save()
            }}
          >
            <input
              aria-label="新名字"
              value={naming}
              autoFocus
              onChange={(e) => setNaming(e.target.value)}
            />
            <div className="row-btns">
              <button type="button" className="btn" onClick={() => setNaming(undefined)}>
                算了
              </button>
              <button type="submit" className="btn pri">
                保存名字
              </button>
            </div>
          </form>
        )}
        {nameErr && <div className="bad-text">{nameErr}</div>}
        {detail.概要.头衔 && <div className="ti">{detail.概要.头衔}</div>}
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
          <h4>分身</h4>
          <div className="box">
            {props.clones.map((clone) => {
              const state = rowStatus(clone, undefined, [])
              return (
                <div className="line profile-clone" key={clone.id}>
                  <Avatar e={clone} state={state.av} size="sm" />
                  <span className="grow">
                    <span className="profile-clone-name">
                      {clone.名字}{clone.id === props.face.id && <small>这个</small>}
                    </span>
                    <span className="note">{clone.分身?.做完就关 ? '做完就关' : state.st ?? '空着'}</span>
                  </span>
                  <button type="button" className="btn clone-profile-close"
                    aria-label={`关掉 ${clone.名字}`} onClick={(ev) => props.onCloseClone(clone.id, ev.currentTarget)}>关掉</button>
                </div>
              )
            })}
            {props.onOpenClone && (
              <button type="button" className="line clone-open" disabled={props.openingClone} onClick={props.onOpenClone}>
                ＋ 开一个分身
              </button>
            )}
          </div>
          <div className="note">分身和它共用记忆和做事方法，忙完关掉就行。</div>
        </section>
      )}
      {!props.face.分身 && (
        <section aria-label="例行任务">
          <h4>例行任务</h4>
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
            {props.onCreateRoutine && (
              <button type="button" className="line" onClick={props.onCreateRoutine}>
                <span className="grow">创建例行任务</span>
                <Chev />
              </button>
            )}
          </div>
          <div className="note">想加、想改时间，跟它说一句。</div>
        </section>
      )}
      <section>
        <h4>它是谁</h4>
        <div className="box">
          <div className="whoami">{detail.我是谁 || '（没有我是谁.md）'}</div>
          <button type="button" className="line" onClick={props.onAskChange}>
            <span className="grow">想改？跟它说</span>
            <Chev />
          </button>
        </div>
      </section>
      <section>
        <h4>它记住的</h4>
        <div className="box">
          {detail.记忆.length ? (
            [...detail.记忆].reverse().map((m) => (
              <div className="line" key={m.文件}>
                <span className="grow">{m.一句话}</span>
              </div>
            ))
          ) : (
            <div className="line">
              <span className="grow muted">还没有。跟它说「记住：…」</span>
            </div>
          )}
        </div>
      </section>
      <section>
        <div className="box">
          <button type="button" className="line" onClick={props.onOpenFolder}>
            <span className="grow">在访达里打开它的文件夹</span>
            <Chev />
          </button>
        </div>
      </section>
      {detail.交接.length > 0 && (
        <section aria-label="交接要点">
          <h4>交接要点</h4>
          <div className="box">
            {detail.交接.map((f) =>
              /^\d{4}-[^/\\]+\.md$/.test(f) ? (
                <button type="button" className="line" key={f} onClick={() => props.onHandoff?.(f)}>
                  <span className="grow">{f.replace(/\.md$/, '')}</span>
                  <Chev />
                </button>
              ) : (
                <div className="line" key={f} title="不是 Crewdeck 写的交接（名字不是编号开头），这里不打开；在员工文件夹里自己看">
                  <span className="grow muted">{f}</span>
                </div>
              )
            )}
          </div>
          <div className="note">换大脑时写给新大脑的。对话里「换成了…」那行也能点开。</div>
        </section>
      )}
      <section aria-label="可选大脑">
        <h4>可选大脑</h4>
        <div className="box">
          <div className="line col">
            <span>{BRAIN_IDS.map((b) => `${BRAIN_NAMES[b]}${b === detail.概要.主脑 ? '（主脑）' : ''}`).join('、')}</span>
            <span className="muted">都在输入框的「大脑」菜单里，点选才切换。</span>
          </div>
        </div>
      </section>
      {detail.文件夹外.length > 0 && (
        <section aria-label="不在它文件夹里的">
          <h4>不在它文件夹里的</h4>
          <div className="box">
            {detail.文件夹外.map((o) => (
              <div className="line col" key={o.是什么 + o.在哪}>
                <span>{o.是什么}</span>
                <span className="path">{o.在哪}</span>
              </div>
            ))}
          </div>
        </section>
      )}
      {detail.要装的软件?.length ? (
        <section aria-label="要装的软件">
          <h4>要装的软件</h4>
          <div className="box">
            {detail.要装的软件.map((s) => (
              <div className="line col" key={s.名字 + s.在哪}>
                <span>
                  {s.名字} {s.装了 ? <span className="muted">（装了）</span> : <span className="bad-text">（没找到）</span>}
                </span>
                <span className="path">{s.在哪}</span>
              </div>
            ))}
          </div>
          <div className="note">它要用、但不归 Crewdeck 管的软件：你自己装、自己升级。</div>
        </section>
      ) : null}
      <section aria-label="全局共用、隔不开的">
        <h4>全局共用、隔不开的</h4>
        <div className="box">
          {detail.全局共用.length ? (
            detail.全局共用.map((o) => (
              <div className="line col" key={o.是什么 + o.在哪}>
                <span>{o.是什么}</span>
                <span className="path">{o.在哪}</span>
                {o.有?.length ? <span className="muted">有：{o.有.join('、')}</span> : null}
              </div>
            ))
          ) : (
            <div className="line">
              <span className="grow muted">没有</span>
            </div>
          )}
        </div>
        <div className="note">这些在你电脑上是所有员工共用的，Crewdeck 隔不开。大脑本身也能读你电脑上别的文件；Crewdeck 只把它自己的记忆和对话交给它。</div>
      </section>
      {props.face.分身 && (
        <section>
          <div className="box">
            <button type="button" className="line" onClick={(ev) => props.onCloseClone(props.face.id, ev.currentTarget)}>
              关掉这个分身
            </button>
          </div>
        </section>
      )}
      {props.onDelete && (
        <section aria-label="删除">
          <div className="box">
            <button type="button" className="line danger" disabled={props.busy} onClick={props.onDelete}>
              <span className="grow">删除这个员工</span>
            </button>
          </div>
          {props.busy && <div className="note">它在干活，先让它停下</div>}
        </section>
      )}
    </aside>
  )
}
