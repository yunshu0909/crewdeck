import { DailySection } from './DailySection'
import { PageSection } from './LongPage'
import { useEffect, useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useAnchoredSheet } from './Overlays'
import { ProfileHelpers } from './ProfileHelpers'
import { ProfileTools } from './ProfileTools'
import { BRAIN_NAMES, DEFAULT_PEER_ACCESS, type PeerAccess, type BrainId, type EmployeeDetail, type EmployeeSummary, type RoutineItem } from '../../shared/types'
import { Avatar } from './Avatar'
import { rowStatus } from './sidebarModel'
import { ContextSummary, FixedRules, MethodsSection, fmt, groupSizes, useProfileContext } from './ProfileContext'

const TABS = [['context', '上下文'], ['library', '资料库'], ['settings', '设置']] as const
type Tab = typeof TABS[number][0]

const errText = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

const Chev = () => (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m6 3 5 5-5 5" />
  </svg>
)

export function Profile(props: {
  pageTarget?: { page: string; daily: boolean }
  writingDaily?: boolean
  detail: EmployeeDetail
  face: EmployeeSummary
  onClose: () => void
  clones: EmployeeSummary[]
  onOpenClone?: () => void
  onCloseClone: (id: string, anchor: HTMLButtonElement) => void
  openingClone: boolean
  onOpenFolder: () => void
  /** 默认在当前会话预填，修改共享名单时交给本人。 */
  onAskChange: (text: string, employee?: string) => void
  onRename?: (name: string) => Promise<void>
  brain?: BrainId
  onAskChief: () => void
  onPeerAccess: (value: PeerAccess) => void
  onRoutines: (list: RoutineItem[]) => void
  /** 「创建例行任务」：往输入框预填半句。 */
  onCreateRoutine?: () => void
  /** 删除这个员工（总管没有这一项）。 */
  onDelete?: () => void
  /** 它在干活或在等你确认：删除按钮灰着。 */
  busy?: boolean
  /** 当前这段对话托盘里的活有几件（资料库只说范围，不推算累计）。 */
  taskCount?: number
}) {
  const { detail } = props
  const [removing, setRemoving] = useState<{ index: number; item: RoutineItem; anchor: HTMLButtonElement }>()
  const [expanded, setExpanded] = useState(false)
  const [naming, setNaming] = useState<string>()
  const [nameErr, setNameErr] = useState<string>()
  const [tab, setTab] = useState<Tab>('context')
  const [refresh, setRefresh] = useState(0)
  const owner = props.face.分身?.本人 ?? props.face.id
  const ctx = useProfileContext(props.face.id, refresh + JSON.stringify(detail.配置?.协作 ?? null))
  // 侧栏、托盘点进来（长期页、日报）：切到上下文再由各块自己滚过去
  useEffect(() => { if (props.pageTarget) setTab('context') }, [props.pageTarget])
  const sizes = groupSizes(ctx)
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
      <div className="ptabs" role="tablist" aria-label="资料分页" onKeyDown={e => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
        const i = TABS.findIndex(([k]) => k === tab), next = TABS[(i + (e.key === 'ArrowRight' ? 1 : 2)) % 3]![0]
        setTab(next)
        e.currentTarget.querySelector<HTMLButtonElement>(`[data-tab="${next}"]`)?.focus()
      }}>
        {TABS.map(([k, label]) => <button key={k} type="button" role="tab" data-tab={k} aria-selected={tab === k}
          tabIndex={tab === k ? 0 : -1} aria-controls={'pane-' + k} onClick={() => setTab(k)}>{label}</button>)}
      </div>
      <div className="ppane" id="pane-context" role="tabpanel" aria-label="上下文" hidden={tab !== 'context'}>
        <ContextSummary ctx={ctx} />
      <ProfileHelpers employee={props.face.id} counts={ctx?.开场 ? '规则 ' + fmt(sizes.helpers ?? 0) + ' · 另附 ' + fmt(ctx.另附) : undefined} onAsk={() => props.onAskChange('帮手名单：', props.face.分身?.本人)} />
      <PageSection visible={tab === 'context'} counts={ctx?.开场 ? fmt((sizes.page || sizes.old) ?? 0) + ' 字' : ctx ? '读不到' : undefined} legacy={!!sizes.old} id={props.face.分身?.本人 ?? props.face.id} target={props.pageTarget?.daily ? undefined : props.pageTarget} view={detail.长期页} ask={() => props.onAskChange('我想改一下你的长期页：')} />
      <section aria-label="它是谁">
        <h4><span>它是谁 <span className="cnt">{sizes.who ? fmt(sizes.who) + ' 字' : ''}</span></span>
          <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? '收起 ▴' : '展开全文 ▾'}</button>
        </h4>
        <div className="box">
          <div className={expanded ? 'whoami' : 'whoami clamp'}>{detail.我是谁 || '（没有我是谁.md）'}</div>
          <button type="button" className="line change-who" onClick={() => props.onAskChange('我想改一下你的设定：')}>
            <span className="grow">想改设定？跟它说</span>
            <Chev />
          </button>
        </div>
      </section>
      <MethodsSection ctx={ctx} />
      <DailySection mode="recent" visible={tab === 'context'} refresh={refresh} target={props.pageTarget?.daily ? props.pageTarget : undefined} owner={props.face.分身?.本人 ?? props.face.id} writing={props.writingDaily} />
      <FixedRules ctx={ctx} />
      </div>
      <div className="ppane" id="pane-library" role="tabpanel" aria-label="资料库" hidden={tab !== 'library'}>
      <div className="lead">平时不带进开场说明，员工需要时自己去翻</div>
      <section aria-label="手上的活">
        <h4>手上的活</h4>
        <div className="box"><div className="line"><span className="grow">{props.taskCount ? `当前员工这段对话的托盘有 ${props.taskCount} 件活` : '当前员工这段对话的托盘里没有活'}<small>别的员工的整理、日报活动也只在对话下方托盘里显示</small></span></div></div>
      </section>
      {!props.face.分身 && (
        <section className="rt-section" aria-label="例行任务">
          <h4>例行任务
            {props.onCreateRoutine && <button onClick={props.onCreateRoutine}>＋ 新建</button>}
          </h4>
          <div className="box">
            {detail.例行任务.length ? (
              detail.例行任务.map((r, i) => (
                <div className="line routine" key={r.id + '-' + i} data-routine={r.id}>
                  <span className="grow">
                    {r.问题 ? <span className="bad-text">读不懂：{r.问题} </span> : <span className="rt-when">{r.时间}</span>}
                    <span className={r.问题 ? 'muted rt-what' : 'rt-what'}>{r.事}</span>
                  </span>
                  <button type="button" className="rt-del" aria-label={`删除例行任务：${r.事}`}
                    aria-expanded={removing?.index === i && removing.item.id === r.id}
                    onClick={e => setRemoving({ index: i, item: r, anchor: e.currentTarget })}>删除</button>
                  {!r.问题 && (
                    <button
                      type="button"
                      role="switch"
                      aria-checked={r.开着}
                      aria-label={`${r.开着 ? '停用' : '开启'}例行任务：${r.事}`}
                      className={`sw${r.开着 ? ' on' : ''}`}
                      onClick={() => void window.crewdeck.setRoutine(props.face.id, r.id, !r.开着)
                        .then(props.onRoutines).catch(e => setNameErr(errText(e)))}
                    />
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
      <section aria-label="旧记忆">
        <h4>旧记忆</h4>
        <div className="box"><div className="line"><span className="grow muted">{ctx?.开场 ? (sizes.old ? `还没用上长期页：开场带最近 ${ctx.旧记忆条数 ?? 0} 条（最多 20 条）` : '不再开场带入') : ctx ? '读不到' : ''}</span></div></div>
      </section>
      <DailySection mode="older" refresh={refresh} owner={owner} writing={props.writingDaily} />
      <section aria-label="对话记录">
        <h4>对话记录</h4>
        <div className="box"><div className="line"><span className="grow muted">保存在员工文件夹 / 对话/ 下，员工需要更早细节时会自己去读</span></div></div>
      </section>
      </div>
      <div className="ppane" id="pane-settings" role="tabpanel" aria-label="设置" hidden={tab !== 'settings'}>
      <div className="lead">协作权限会写入开场说明；其余不给模型看，决定它用什么、能做什么</div>
      {props.brain && <section aria-label="大脑">
        <h4>大脑</h4>
        <div className="box"><div className="line"><span className="grow">{BRAIN_NAMES[props.brain]}</span><span className="muted">在输入框左下切换</span></div></div>
      </section>}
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
      <DailySection mode="switch" refresh={refresh} onToggled={() => setRefresh(v => v + 1)} owner={owner} writing={props.writingDaily} />
      {!props.face.分身 && <Collaboration employee={props.face.id} name={detail.概要.名字}
        access={detail.配置?.协作 ?? DEFAULT_PEER_ACCESS} onChange={props.onPeerAccess} />}
      <ProfileTools owner={props.face.分身?.本人 ?? props.face.id} brain={props.brain} onAsk={props.onAskChief} />
      <section aria-label="能用的密钥">
        <h4>能用的密钥</h4>
        <div className="box"><div className="line"><span className="grow muted">所有员工共用，去设置里的 API 密钥管理</span></div></div>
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
      </div>
      {removing && <RoutineDeleteSheet {...removing} employee={props.face.id}
        onRoutines={props.onRoutines} onClose={() => setRemoving(undefined)} />}
    </aside>
  )
}

function Collaboration(props: {
  employee: string
  name: string
  access: PeerAccess
  onChange: (value: PeerAccess) => void
}) {
  const { access } = props
  const [anchor, setAnchor] = useState<HTMLButtonElement>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ key: keyof PeerAccess; reason: string }>()
  const save = async (key: keyof PeerAccess, enabled: boolean) => {
    if (busy) return
    setAnchor(undefined)
    setBusy(true)
    setError(undefined)
    try {
      props.onChange(await window.crewdeck.setPeerAccess(props.employee, key, enabled))
    } catch (e) {
      setError({ key, reason: errText(e) })
    } finally {
      setBusy(false)
    }
  }
  const row = (key: keyof PeerAccess, sub: string) => {
    const label = key + '别的员工'
    const disabled = key === '能改' && !access.能看
    return (
      <div className="line">
        <span className="grow">
          <span className={disabled ? 'muted' : undefined}>{label}</span>
          <span className="peer-sub">{disabled ? '先打开「能看」' : sub}</span>
          {error?.key === key && <span className="bad-text" role="alert">没存上：{error.reason}。再点一次试试。</span>}
        </span>
        <button type="button" className={access[key] ? 'sw on' : 'sw'} role="switch" aria-label={label}
          aria-checked={access[key]} disabled={disabled || busy} onClick={e => {
            if (key === '能改' && !access.能改) setAnchor(e.currentTarget)
            else void save(key, !access[key])
          }} />
      </div>
    )
  }
  return (
    <section aria-label="协作" className="peer-access">
      <h4>协作</h4>
      <div className="box">
        {row('能看', '看它们的对话、手上的活、记忆和交付，只当参考')}
        {row('能改', '改它们的例行任务和派活固定交代；「我是谁」、记忆、对话不改')}
      </div>
      {anchor && <PeerEditSheet name={props.name} anchor={anchor}
        onClose={() => setAnchor(undefined)} onConfirm={() => void save('能改', true)} />}
    </section>
  )
}

function useProfileSheet(props: Parameters<typeof useAnchoredSheet>[0]) {
  const { busy, onClose } = props
  const refs = useAnchoredSheet(props)
  const { cancel, sheet } = refs
  useLayoutEffect(() => {
    // 点过说明文字或两个按钮都禁用时，键盘焦点可能已经回到窗口。
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || sheet.current?.closest('[inert]')) return // 被盖住时不抢上面的按键
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        if (!busy) onClose()
      } else if (e.key === 'Tab') {
        e.preventDefault()
        if (!busy) {
          const confirm = sheet.current?.querySelector<HTMLButtonElement>('.danger-btn, .pri')
          if (confirm && document.activeElement === cancel.current) confirm.focus()
          else cancel.current?.focus()
        }
      } else if (busy && e.metaKey) e.stopPropagation()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [busy, onClose, cancel, sheet])
  return refs
}

function PeerEditSheet(props: {
  name: string
  anchor: HTMLButtonElement
  onClose: () => void
  onConfirm: () => void
}) {
  const { sheet, cancel, position, dismiss } = useProfileSheet({ ...props, busy: false, placement: 'below-switch' })
  return createPortal(
    <div className="scrim clear" onMouseDown={dismiss}>
      <div className="clone-close-sheet peer-sheet" role="dialog" aria-modal="true" aria-labelledby="peer-title"
        ref={sheet} style={position}>
        <h3 id="peer-title">让{props.name}能改别的员工？</h3>
        <p>打开后它能改别的员工的例行任务和派活固定交代。「我是谁」、记忆、对话它照样不改。随时可以关掉。</p>
        <div className="clone-close-actions">
          <button type="button" className="btn pri" onClick={props.onConfirm}>让它能改</button>
          <button type="button" className="btn" ref={cancel} onClick={props.onClose}>先不打开</button>
        </div>
      </div>
    </div>, document.body
  )
}

function RoutineDeleteSheet(props: {
  employee: string
  item: RoutineItem
  anchor: HTMLButtonElement
  onRoutines: (list: RoutineItem[]) => void
  onClose: () => void
}) {
  const { item, onClose } = props
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [gone, setGone] = useState(false)
  const { sheet, cancel, position, dismiss } = useProfileSheet({ ...props, busy })
  useLayoutEffect(() => {
    if (!busy) cancel.current?.focus()
  }, [busy, gone, cancel])

  const remove = async () => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      const result = await window.crewdeck.deleteRoutine(props.employee, item.id)
      props.onRoutines(result.list)
      if (result.deleted) onClose()
      else setGone(true)
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }
  return createPortal(
    <div className="scrim clear" onMouseDown={dismiss}>
      <div className="clone-close-sheet rt-sheet" role="dialog" aria-modal="true" aria-labelledby="rt-delete-title" ref={sheet} style={position}>
        <h3 id="rt-delete-title">删掉这条例行任务？</h3>
        <div className="rt-preview"><span>{item.问题 ? '读不懂：' + item.事 : item.时间 + ' · ' + item.事}</span></div>
        {gone ? <p className="bad-text" role="alert">这条已经不在了（员工刚改过例行任务）。列表已刷新，没删别的。</p>
          : error ? <p className="bad-text" role="alert">没删掉：{error}。原文件没动，可以再试一次。</p>
          : <p>删了就不会再按时跑，也找不回来。只想暂停的话，关掉开关就行。</p>}
        <div className="clone-close-actions">
          {!gone && <button type="button" className="btn danger-btn" disabled={busy} onClick={remove}>
            {busy ? '正在删…' : error ? '再删一次' : '删掉'}
          </button>}
          <button type="button" className="btn" disabled={busy} ref={cancel} onClick={onClose}>{gone ? '知道了' : '先不删'}</button>
        </div>
      </div>
    </div>, document.body
  )
}
