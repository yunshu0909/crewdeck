import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { DraftSummary, EmployeeSummary } from '../../shared/types'
import type { DoingParts } from './Timeline'
import { Avatar, type AvState } from './Avatar'
import { SidebarReleaseUpdate } from './ReleaseUpdateButton'

// 侧栏（设计规范 7.1）：直接坐在窗口底色上。顶上右边加号；总管在最上（大头像居中）；
// 员工照入职先后排，每行头像 + 名字 + 一句话，有状态先写加粗的状态词。

export interface RowStatus {
  /** 加粗的状态词（正在干活、等你回答、等你入职、出错了……）。 */
  st?: string
  text: string
  /** 正在干活时后面那截「第 N 步（已经 N 秒）」：不省略，命令太长只省略 text。 */
  tail?: string
  bad?: boolean
  av: AvState
  /** 鼠标放上去看的全文（后台在做的事名）。 */
  full?: string
}

/** 一个员工这会儿在侧栏写什么（状态词先到先得，见 0.8 计划 v08-look）。doing 是正在干的那一步。 */
export function rowStatus(e: EmployeeSummary, doing: DoingParts | undefined, drafts: DraftSummary[]): RowStatus {
  const last = e.最后?.一句 ?? e.头衔
  if (e.问题.length) return { st: '设置有问题', text: e.问题[0]!, bad: true, av: 'error' }
  if (e.核对.状态 === '新来的') return { st: '等你看一眼', text: e.头衔, av: 'asking' }
  if (e.核对.状态 === '改过') return { st: '设定被改了', text: e.核对.变化.map((c) => c.文件).join('、'), av: 'asking' }
  // 员工本人在忙时，后台在做的事也留着：放在后面，鼠标放上去看全名
  const bg = e.后台在做?.length ? { tail: `后台 ${e.后台在做.length} 件`, full: e.后台在做.join('\n') } : {}
  if (e.状态 === '在看后台的活') return { st: e.状态, text: e.后台在做?.join('、') ?? '', av: 'working', ...(bg.full ? { full: bg.full } : {}) }
  if (e.状态 === '在干活') return { st: doing?.st ?? '正在干活', text: doing?.what ?? '', ...(doing?.tail ? { tail: doing.tail } : {}), ...bg, ...(doing?.tail && bg.tail ? { tail: `${doing.tail} · ${bg.tail}` } : {}), av: 'working' }
  if (e.状态 === '等你确认' || (e.等你回答 ?? e.结果?.结果 === '问了你')) return { st: '等你回答', text: last, av: 'asking', ...bg }
  if (e.结果?.结果 === '出错停住') return { st: '出错了', text: e.结果.一句 ?? '', bad: true, av: 'error' }
  const ready = e.总管 ? drafts.filter((d) => d.出卡 ?? !d.问题.length) : []
  if (ready.length) return { st: '等你入职', text: ready.map((d) => d.名字).join('、'), av: 'asking' }
  if (e.后台活) {
    const names = e.后台在做 ?? []
    const rest = e.后台活 - names.length
    // 件数在前，名字截断也看得出几件；鼠标放上去看全名
    if (!names.length) return { st: '排着', text: `${e.后台活} 件`, av: 'idle', full: `${e.后台活} 件排着，还没开工` }
    const text = `${names.length} 件：${names.join('、')}` + (rest > 0 ? `，${rest} 件排着` : '')
    return { st: '在做', text, av: 'working', full: names.join('\n') + (rest > 0 ? `\n还有 ${rest} 件排着` : '') }
  }
  return { text: last, av: 'idle' }
}

const Plus = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
    <path d="M8 3v10M3 8h10" />
  </svg>
)

function Preview({ s }: { s: RowStatus }) {
  return (
    <span className={`pv${s.bad ? ' bad' : ''}`} {...(s.full ? { title: s.full } : {})}>
      {s.st && <b className="st">{s.st}</b>}
      <span className="what">{s.text}</span>
      {s.tail && <span className="tail">{s.text ? ' · ' : ''}{s.tail}</span>}
    </span>
  )
}

export function Sidebar(props: {
  emps: EmployeeSummary[]
  sel?: string
  onSelect: (id: string) => void
  closingClone?: string
  onCloseClone?: (id: string, anchor: HTMLButtonElement) => void
  /** 每个员工正在干的那一步（侧栏「正在干活」后面那句），拆成可省略的前半截和不省略的后半截。 */
  doing: Record<string, DoingParts>
  /** 加号：跳到总管、预填「我想要一个新员工：」。没有总管时不出现。 */
  onNew?: () => void
  /** 找员工（⌘K）、设置。 */
  onFind?: () => void
  onSettings?: () => void
  /** 没有总管时侧栏底下的「+ 总管」：点了照模板把总管叫回来。 */
  onAddChief?: () => void
  /** 正在叫回来：按钮先禁着，防止连点。 */
  addingChief?: boolean
  drafts?: DraftSummary[]
  /** 有没看的新消息的员工：右边一个主色的点，点开就消失。 */
  unseen?: string[]
  /** 拖完一行：把它插到第 to 位（to 是拖之前在列表里的落点，0 是第一个员工上面）再松手。 */
  onReorder?: (id: string, to: number) => void
}) {
  const drafts = props.drafts ?? []
  const chief = props.emps.find((e) => e.总管)
  const rest = props.emps.filter((e) => !e.总管 && !e.分身)
  const cs = chief ? rowStatus(chief, props.doing[chief.id], drafts) : undefined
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
    const rows = Array.from(el.querySelectorAll<HTMLElement>('.employee-family'))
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
    press.current = undefined
    if (p.el.hasPointerCapture(e.pointerId)) p.el.releasePointerCapture(e.pointerId)
    setDrag(undefined)
    setDrop(undefined)
    if (!p.moved) return
    // 拖到侧栏外面（右边对话区、窗口外）松手算取消；拖到总管身上算插到列表最上面，总管还是第一
    if (commit && inside(e.clientX, e.clientY)) props.onReorder?.(p.id, spotAt(e.clientY).over)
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
  const rowCls = (e: EmployeeSummary) =>
    `row emp${e.id === props.sel ? ' sel' : ''}${drag?.id === e.id ? ' dragging' : ''}`
  return (
    <nav className="side" aria-label="员工" ref={side}>
      <div className="side-top">
        {props.onFind && (
          <button type="button" className="round" onClick={props.onFind} aria-label="找员工" title="找员工  ⌘K">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              <circle cx="7" cy="7" r="4.5" />
              <path d="m10.5 10.5 3.5 3.5" strokeLinecap="round" />
            </svg>
          </button>
        )}
        {props.onNew && chief && (
          <button type="button" className="round" onClick={props.onNew} aria-label="要个新员工" title="跟总管说要个新员工  ⌘N">
            <Plus />
          </button>
        )}
      </div>
      {chief && cs && (
        <button type="button" className={`chief emp${chief.id === props.sel ? ' sel' : ''}`} onClick={() => props.onSelect(chief.id)} data-emp={chief.id}>
          <Avatar e={chief} state={cs.av} size="big" />
          <span className="name">
            {chief.名字}
            {props.unseen?.includes(chief.id) && <i className={`dot${cs.bad ? ' bad' : ''}`} aria-label="有没看的" />}
          </span>
          <Preview s={cs} />
        </button>
      )}
      <div className="list" ref={list}>
        {drop && <div className="drop-line" style={{ top: drop.top }} aria-hidden="true" />}
        {rest.map((e) => {
          const s = rowStatus(e, props.doing[e.id], drafts)
          const clones = props.emps.filter((clone) => clone.分身?.本人 === e.id)
          return (
            <div className="employee-family" key={e.id}>
              <button
                type="button"
                className={rowCls(e)}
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
                <Avatar e={e} state={s.av} />
                <span className="txt">
                  <span className="name">{e.名字}</span>
                  <Preview s={s} />
                </span>
                {props.unseen?.includes(e.id) && <i className={`dot${s.bad ? ' bad' : ''}`} aria-label="有没看的" />}
              </button>
              {!!clones.length && (
                <div className="clone-rows">
                  {clones.map((clone) => {
                    const state = rowStatus(clone, props.doing[clone.id], drafts)
                    const preview = clone.分身?.做完就关 ? { ...state, st: '做完就关' } : state
                    return (
                      <div className="clone-slot" key={clone.id}>
                        <button type="button" className={`${rowCls(clone)} clone-row`} data-emp={clone.id} onClick={() => props.onSelect(clone.id)}>
                          <Avatar e={clone} state={state.av} />
                          <span className="txt">
                            <span className="name">{clone.名字}</span>
                            <Preview s={preview} />
                          </span>
                          {props.unseen?.includes(clone.id) && <i className={`dot${state.bad ? ' bad' : ''}`} aria-label="有没看的" />}
                        </button>
                        <button type="button" className="clone-x" aria-label={`关掉 ${clone.名字}`}
                          aria-haspopup="dialog" aria-expanded={props.closingClone === clone.id} onClick={(ev) => props.onCloseClone?.(clone.id, ev.currentTarget)}>×</button>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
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
        <span>Crewdeck</span>
      </div>
    </nav>
  )
}
