import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { DraftSummary, EmployeeSummary, SidebarAction } from '../../shared/types'
import { since } from './Timeline'
import { Avatar } from './Avatar'
import { SidebarReleaseUpdate } from './ReleaseUpdateButton'
import { actionsFor, rowStatus, useSidebarInfo, workload } from './sidebarModel'

function BusyTime({ work, clone }: { work: ReturnType<typeof workload>; clone?: boolean }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const ms = work.start ? Math.max(0, now - work.start) : 0
  return (
    <span className={`busy-meta${ms > 7200000 ? ' long' : ''}`}>
      <i />{!clone && `${work.count} 件 · `}{work.start ? since(ms).replace('分钟', '分') : '—'}
    </span>
  )
}

export function Sidebar(props: {
  emps: EmployeeSummary[]
  sel?: string
  onSelect: (id: string) => void
  closingClone?: string
  onCloseClone?: (id: string, anchor: HTMLButtonElement) => void
  onAction: (id: string, action: SidebarAction) => void
  onSettings?: () => void
  /** 没有总管时侧栏底下的「+ 总管」：点了照模板把总管叫回来。 */
  onAddChief?: () => void
  /** 正在叫回来：按钮先禁着，防止连点。 */
  addingChief?: boolean
  drafts?: DraftSummary[]
  /** 有没看的新消息的员工：右边一个主色的点，点开就消失。 */
  unseen?: string[]
  /** 拖完一行：把它插到第 to 位（to 是拖之前在列表里的落点，0 是第一个员工上面）再松手。 */
  onReorder?: (id: string, to: number, group: string[]) => void
}) {
  const drafts = props.drafts ?? []
  const chief = props.emps.find((e) => e.总管)
  const rest = props.emps.filter((e) => !e.总管 && !e.分身)
  const info = useSidebarInfo(props.emps)
  const actions = actionsFor(props.emps, info, drafts)
  const [folded, setFolded] = useState<string[]>([])
  const families = rest.map(e => {
    const clones = props.emps.filter(c => c.分身?.本人 === e.id)
    const busy = [e, ...clones].some(c => workload(c).count > 0)
    return { e, clones, busy }
  })
  // 按住员工一行上下拖：只认指针事件，不引第三方库。4 像素以内算单击，照常选中。
  // 落点是「插到第几行上面」：0 就是第一个员工上面（总管在另一个块里，拖不到它上面）。
  // 提示线是列表里的一条绝对定位细线，跟着滚动；松手永远按最后一帧同一个落点算，不按松手时的旧坐标重算。
  const side = useRef<HTMLElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const press = useRef<{ id: string; pid: number; y: number; moved: boolean; el: HTMLButtonElement } | undefined>(undefined)
  const last = useRef({ x: 0, y: 0 })
  const swallow = useRef<string | undefined>(undefined)
  const [drag, setDrag] = useState<{ id: string }>()
  const [drop, setDrop] = useState<{ over: number; top: number }>()
  const inside = (x: number, y: number): boolean => {
    const r = side.current?.getBoundingClientRect()
    return !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
  }
  // 指针落在员工列表的哪两行之间，提示线画在列表内容里的哪个高度（上下都限制在看得见的范围里）。
  // 指针到了列表顶上/底下（包括总管身上）就按「看得见的第一行前 / 最后一行后」算，不能拿看不见的行当前后，
  // 否则提示线卡在边缘不动，松手却插到视口外面去了。
  const spotAt = (y: number): { over: number; top: number } => {
    const el = list.current
    if (!el) return { over: 0, top: 0 }
    const group = press.current?.el.closest('section')
    const rows = Array.from(group?.querySelectorAll<HTMLElement>('.employee-family') ?? [])
    const lr = el.getBoundingClientRect()
    const boxes = rows.map((r) => r.getBoundingClientRect())
    // 看得见的第一行和最后一行：落在边缘时只能插到这两条线之间，不能插到视口外面
    const first = boxes.findIndex((b) => b.bottom > lr.top)
    let lastVisible = -1
    for (let i = 0; i < boxes.length; i++) if (boxes[i]!.top < lr.bottom) lastVisible = i
    let over = rows.length
    if (!rows.length || first < 0) over = 0
    else if (y < lr.top) over = first
    else if (y >= lr.bottom) over = lastVisible + 1
    else {
      for (let i = 0; i < rows.length; i++) {
        if (y < boxes[i]!.top + boxes[i]!.height / 2) {
          over = i
          break
        }
      }
      // 边缘夹住：上不过第一条看得见的行、下不过最后一条看得见的行之后
      if (over < first) over = first
      if (lastVisible >= 0 && over > lastVisible + 1) over = lastVisible + 1
      if (lastVisible < 0) over = 0
    }
    const edge =
      over < rows.length
        ? boxes[over]!.top
        : boxes.length
          ? boxes[boxes.length - 1]!.bottom
          : lr.top
    const shown = Math.max(lr.top + 1, Math.min(edge, lr.bottom - 3))
    return { over, top: shown - lr.top + el.scrollTop }
  }
  // 每一帧照指针现在的纵坐标、现在的滚动位置重算一次；滚轮滚动、按住不动也会跟上
  const refreshDrop = () => {
    if (!inside(last.current.x, last.current.y)) return setDrop(undefined)
    const next = spotAt(last.current.y)
    setDrop((cur) => (cur && cur.over === next.over && cur.top === next.top ? cur : next))
  }
  const onDown = (e: ReactPointerEvent<HTMLButtonElement>, id: string) => {
    if (e.button !== 0 || !props.onReorder) return
    swallow.current = undefined // 新的一次按下：上一次拖动留下的「吞一次点击」不再算数
    last.current = { x: e.clientX, y: e.clientY }
    press.current = { id, pid: e.pointerId, y: e.clientY, moved: false, el: e.currentTarget }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const onMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const p = press.current
    if (!p || p.pid !== e.pointerId) return
    last.current = { x: e.clientX, y: e.clientY }
    if (!p.moved) {
      if (Math.abs(e.clientY - p.y) < 4) return
      p.moved = true
      setDrag({ id: p.id })
    }
    refreshDrop()
  }
  const endDrag = (e: ReactPointerEvent<HTMLButtonElement>, commit: boolean) => {
    const p = press.current
    if (!p || p.pid !== e.pointerId) return
    const over = spotAt(e.clientY).over
    const group = p.el.closest('section')
    press.current = undefined
    if (p.el.hasPointerCapture(e.pointerId)) p.el.releasePointerCapture(e.pointerId)
    setDrag(undefined)
    setDrop(undefined)
    if (!p.moved) return
    // 拖到侧栏外面（右边对话区、窗口外）松手算取消；拖到总管身上算插到列表最上面，总管还是第一
    if (commit && group && inside(e.clientX, e.clientY)) {
      const ids = Array.from(group.querySelectorAll<HTMLElement>('.employee-family > .row'), row => row.dataset.emp!)
      props.onReorder?.(p.id, over, ids)
    }
    // 拖完松手浏览器可能还会补一个 click：吞掉；没有补也没关系，下一次按下会清掉
    swallow.current = p.id
  }
  // 拖动中按 Esc：当场取消，松手也不保存；松手补的 click 也不许选中它
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const p = press.current
      if (e.key !== 'Escape' || !p) return
      e.preventDefault()
      // 这次 Esc 只用来取消拖动：别传下去让主窗口顺手把文件卡关了
      e.stopPropagation()
      press.current = undefined
      if (p.el.hasPointerCapture(p.pid)) p.el.releasePointerCapture(p.pid)
      setDrag(undefined)
      setDrop(undefined)
      if (p.moved) swallow.current = p.id
    }
    window.addEventListener('keydown', onKey, { capture: true })
    return () => window.removeEventListener('keydown', onKey, { capture: true })
  }, [])
  // 名单长的时候拖到上下边：按住不动也自己滚；滚轮滚了也每一帧重算落点
  const dragging = drag !== undefined
  useEffect(() => {
    if (!dragging) return
    let raf = 0
    const tick = () => {
      const el = list.current
      // 指针已经横着移出侧栏（要取消）：别再自动滚名单
      if (el && inside(last.current.x, last.current.y)) {
        const r = el.getBoundingClientRect()
        const d = last.current.y < r.top + 24 ? -8 : last.current.y > r.bottom - 24 ? 8 : 0
        if (d) el.scrollTop += d
      }
      refreshDrop()
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [dragging])
  // 分组变化会卸载原来的按钮，指针捕获随之失效，不能再提交旧落点。
  useEffect(() => {
    if (press.current && !press.current.el.isConnected) {
      press.current = undefined
      setDrag(undefined)
      setDrop(undefined)
    }
  })
  const rowCls = (e: EmployeeSummary) =>
    `row emp${e.id === props.sel ? ' sel' : ''}${drag?.id === e.id ? ' dragging' : ''}`
  const dot = (e: EmployeeSummary) => props.unseen?.includes(e.id) &&
    <i className={`dot${rowStatus(e).av === 'error' ? ' bad' : ''}`} aria-label="有没看的" />

  const contents = (e: EmployeeSummary) => {
    const work = workload(e, info[e.id])
    return (
      <>
        <Avatar e={e} state={rowStatus(e).av} />
        <span className="name">{e.名字}</span>
        {dot(e)}
        {work.count > 0 && <BusyTime work={work} clone={!!e.分身} />}
      </>
    )
  }

  function renderFamily({ e, clones }: typeof families[number]) {
    const collapsed = folded.includes(e.id)
    return (
      <div className="employee-family" key={e.id}>
        <button
          type="button"
          className={rowCls(e)}
          title={[e.名字, rowStatus(e).st, ...(e.后台在做 ?? [])].filter(Boolean).join(' · ')}
          onClick={() => {
            if (swallow.current) {
              const id = swallow.current
              swallow.current = undefined
              if (id === e.id) return
            }
            props.onSelect(e.id)
          }}
          onPointerDown={(ev) => onDown(ev, e.id)}
          onPointerMove={onMove}
          onPointerUp={(ev) => endDrag(ev, true)}
          onPointerCancel={(ev) => endDrag(ev, false)}
          onDragStart={(ev) => ev.preventDefault()}
          data-emp={e.id}
        >
          {contents(e)}
        </button>
        {!!clones.length && (
          <button type="button" className="fold" aria-expanded={!collapsed}
            aria-label={collapsed ? '展开分身' : '收起分身'}
            onClick={() => setFolded(ids => collapsed ? ids.filter(id => id !== e.id) : [...ids, e.id])}>
            {collapsed ? '▸' : '▾'}
          </button>
        )}
        {!!clones.length && !collapsed && (
          <div className="clone-rows">
            {clones.map(clone => (
              <div className="clone-slot" key={clone.id}>
                <button type="button" className={`${rowCls(clone)} clone-row`} data-emp={clone.id}
                  title={clone.名字 + (clone.分身?.做完就关 ? ' · 做完就关' : '')} onClick={() => props.onSelect(clone.id)}>
                  {contents(clone)}
                </button>
                <button type="button" className="clone-x" aria-label={`关掉 ${clone.名字}`}
                  aria-haspopup="dialog" aria-expanded={props.closingClone === clone.id} onClick={(ev) => props.onCloseClone?.(clone.id, ev.currentTarget)}>×</button>
              </div>
            ))}
          </div>
        )}
      </div>
    )
  }

  return (
    <nav className="side" aria-label="员工" ref={side}>
      <div className="side-top" />
      {chief && (
        <button type="button" className={`chief emp${chief.id === props.sel ? ' sel' : ''}`} onClick={() => props.onSelect(chief.id)} data-emp={chief.id}>
          <Avatar e={chief} state={rowStatus(chief).av} size="big" />
          <span className="name">{chief.名字}{dot(chief)}</span>
        </button>
      )}
      <div className="list" ref={list}>
        {drop && <div className="drop-line" style={{ top: drop.top }} aria-hidden="true" />}
        <section aria-label="要你做的">
          <h2>要你做的<span>{actions.length}</span></h2>
          <div className="todo-box">
            {!actions.length && <div className="todo-empty">现在没有要你做的</div>}
            {actions.map((a, i) => (
              <button type="button" className={`todo-row${a.employee.id === props.sel ? ' sel' : ''}`}
                key={`${a.employee.id}:${a.label}:${i}`} title={a.text} onClick={() => props.onAction(a.employee.id, a)}>
                <Avatar e={a.employee} size="sm" />
                <span className="todo-main">
                  <span className="todo-top">
                    <span className="todo-name">{a.employee.名字}</span>
                    <span className={`todo-kind${a.label === '回答' ? ' ask' : ''}`}>{a.label}</span>
                  </span>
                  <span className="todo-what">{a.text}</span>
                </span>
              </button>
            ))}
          </div>
        </section>
        {['在忙', '待命'].map(label => {
          const group = families.filter(f => f.busy === (label === '在忙'))
          return group.length > 0 && (
            <section key={label} aria-label={label}>
              <h2>{label}<span>{group.length}</span></h2>
              {group.map(renderFamily)}
            </section>
          )
        })}
      </div>
      <SidebarReleaseUpdate />
      <div className="side-foot">
        <span className="foot-left">
          {!chief && props.onAddChief && (
            <button type="button" className="textbtn" onClick={props.onAddChief} disabled={props.addingChief} title="把总管叫回来">
              + 总管
            </button>
          )}
          {props.onSettings && (
            <button type="button" className="textbtn" onClick={props.onSettings}>
              设置
            </button>
          )}
        </span>
      </div>
    </nav>
  )
}
