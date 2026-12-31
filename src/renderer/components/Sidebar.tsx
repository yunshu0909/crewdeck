import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactElement } from 'react'
import { flushSync } from 'react-dom'
import { bossTodoClassName, type DraftSummary, type EmployeeSummary, type SidebarAction, type SidebarInfo, type UnseenState } from '../../shared/types'
import { Avatar } from './Avatar'
import { SidebarReleaseUpdate } from './ReleaseUpdateButton'
import type { DeptDesk } from './departments/desk'
import { DeptMenu, type MenuAt } from './departments/DeptMenu'
import { Ghost } from './departments/DeptPage'
import { DeptRail, DeptToast, Left } from './departments/DeptRail'
import { Lens } from './departments/icons'
import type { DeptMove } from '../../shared/departments'
import { deptOf, dropAt, dropMissed, NONE, ownerOf, reordered, type Box } from './departments/model'
import { actionsFor, agoText, doingLine, rowStatus, shortDuration, waitingFor, workload } from './sidebarModel'

/** 在忙的时长：只到分钟（刚开始 / N 分 / N 小时 / N 天），满 2 小时变橙；半分钟刷新一次就够。 */
function BusyTime({ work }: { work: ReturnType<typeof workload> }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const ms = work.start ? Math.max(0, now - work.start) : 0
  return <span className={`busy-meta${ms >= 7200000 ? ' long' : ''}`}>{shortDuration(work.start ? ms : undefined)}</span>
}

/** 没看行右边的时间：刚刚 / N 分前 / N 小时前 / N 天前，按分钟走就够，半分钟刷一次。 */
function WaitTime({ at }: { at: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000)
    return () => clearInterval(timer)
  }, [])
  return <span className="wait-when">{agoText(Math.max(now, Date.now()) - at)}</span>
}

/** 名字后面的红色数字：上次看过以后新来几轮，最多 99+。 */
const Badge = ({ n }: { n: number }) => <i className="dot badge" aria-label={`${n} 条没看`}>{n > 99 ? '99+' : n}</i>

/** 「等你的」里的没看行最多先露几行，多的收在「展开其余 N 人」里。 */
const WAIT_SHOWN = 5

/** 名字。分身叫「本人名字 · 2」：名字太长时只截前面，「· 2」总看得见，分得清是哪个分身。 */
function Name({ e }: { e: EmployeeSummary }) {
  const tail = e.分身 ? / · \d+$/.exec(e.名字) : null
  if (!tail) return <span className="name">{e.名字}</span>
  return (
    <span className="name split">
      <span className="name-base">{e.名字.slice(0, tail.index)}</span>
      {/* 序号前面的空格留在文字里：读屏、复制出来还是「研发员工 · 2」 */}
      <span className="name-tail">{tail[0]}</span>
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
  /** 没看的会话（谁、新来几轮、最后一条新回复几时）：进「等你的」，总管的挂在顶上总管行；点开就消失。 */
  unseen?: UnseenState
  /** 侧栏明细快照：主界面取一份，侧栏和搜索共用。 */
  sidebarInfo: Record<string, SidebarInfo>
  desk: DeptDesk
  onFind: () => void
  /** 拖完一行：把它插到第 to 位（to 是拖之前在列表里的落点，0 是第一个员工上面）再松手。 */
  onReorder?: (id: string, to: number, group: string[]) => void
}) {
  const drafts = props.drafts ?? []
  const chief = props.emps.find((e) => e.总管)
  const rest = props.emps.filter((e) => !e.总管 && !e.分身)
  const info = props.sidebarInfo
  const { desk } = props
  const { tab, see } = desk.view
  // 右边开着部门那一页：名单里不亮谁，免得以为还在跟他说话
  const sel = desk.page ? undefined : props.sel
  const actions = actionsFor(props.emps, info, drafts)
  const waiting = waitingFor(props.emps, props.unseen, actions)
  const [folded, setFolded] = useState<string[]>([])
  // 没看行超过 5 行时展没展开：只在这次打开窗口里记着
  const [moreWaiting, setMoreWaiting] = useState(false)
  // 选中了一个分身（点没看行、白卡、通知）：本人折叠着就展开，让选中的那行看得见
  const owner = props.emps.find(c => c.id === props.sel)?.分身?.本人
  useEffect(() => {
    if (owner) setFolded(ids => ids.includes(owner) ? ids.filter(id => id !== owner) : ids)
  }, [props.sel, owner, see.n])
  // 选了部门，在忙和待命只留这个部门的人；「等你的」不跟着变
  const shown = rest.filter(e => desk.shows(e.id))
  const families = shown.map(e => {
    const clones = props.emps.filter(c => c.分身?.本人 === e.id)
    const busy = [e, ...clones].some(c => workload(c).count > 0)
    return { e, clones, busy }
  })
  // 按住员工一行上下拖：只认指针事件，不引第三方库。4 像素以内算单击，照常选中。
  // 落点是「插到第几行上面」：0 就是第一个员工上面（总管在另一个块里，拖不到它上面）。
  // 提示线是列表里的一条绝对定位细线，跟着滚动；松手永远按最后一帧同一个落点算，不按松手时的旧坐标重算。
  const side = useRef<HTMLElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const column = useRef<HTMLDivElement>(null)
  // 换了部门从头看起；搜到的、按数字键去的人要在名单里看得见
  useEffect(() => { if (list.current) list.current.scrollTop = 0 }, [tab])
  useEffect(() => {
    if (see.id) list.current?.querySelector(`.row[data-emp="${CSS.escape(see.id)}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [see.n, see.id])
  const [menu, setMenu] = useState<MenuAt>()
  const press = useRef<{ id: string; who?: DeptMove; tabs: string; pid: number; x: number; y: number; moved: boolean; el: HTMLElement } | undefined>(undefined)
  const last = useRef({ x: 0, y: 0 })
  const swallow = useRef<string | undefined>(undefined)
  const [drag, setDrag] = useState<{ id: string }>()
  const [drop, setDrop] = useState<{ over: number; top: number } | { dept: string }>()
  // 屏幕上正绿着的部门：松手就认它，不再重新量
  const lit = useRef<string>(undefined)
  // 指针最后停的地方像不像要放进部门：部门那条后来没了，也还答得出他当时往哪拖
  const toward = useRef(false)
  // 跟着指针走的那个人：只有分了部门、能拖到别处时才画
  const [at, setAt] = useState<{ x: number; y: number }>()
  const inside = (x: number, y: number): boolean => {
    const r = side.current?.getBoundingClientRect()
    return !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
  }
  // 指针落在员工列表的哪两行之间，提示线画在列表内容里的哪个高度（上下都限制在看得见的范围里）。
  // 指针到了列表顶上/底下（包括总管身上）就按「看得见的第一行前 / 最后一行后」算，不能拿看不见的行当前后，
  // 否则提示线卡在边缘不动，松手却插到视口外面去了。
  const spotAt = (y: number): { over: number; top: number; only?: boolean } => {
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
    return { over, top: shown - lr.top + el.scrollTop, only: rows.length < 2 }
  }
  // 部门格子、名单这一列现在各在哪
  const spots = () => {
    const p = press.current
    if (!p || !side.current || !column.current) return undefined
    const rail = side.current.querySelector<HTMLElement>('.rail-mid')
    const box = (el: Element): Box => el.getBoundingClientRect()
    return {
      side: box(side.current), column: box(column.current), now: deptOf(desk.view.state, p.id),
      ...(rail ? { rail: box(rail) } : {}),
      tabs: rail ? [...rail.querySelectorAll<HTMLElement>('[data-tab]')].map(el => ({ id: el.dataset.tab!, box: box(el) })) : []
    }
  }
  // 这会儿松手算什么：换部门、排先后，还是不算（预览和松手都问它）
  const meaning = (x: number, y: number) => {
    const at = spots()
    const what = at && dropAt(x, y, at)
    return what && '部门' in what && !press.current?.who ? undefined : what // 认不出他是谁就换不了，不给绿
  }
  // 每一帧照指针现在的纵坐标、现在的滚动位置重算一次；滚轮滚动、按住不动也会跟上
  const refreshDrop = () => {
    const what = meaning(last.current.x, last.current.y)
    const dept = what && '部门' in what ? what.部门 : undefined
    toward.current = fellShort(last.current.x, last.current.y)
    if (dept !== lit.current) {
      lit.current = dept
      return flushSync(() => setDrop(dept ? { dept } : undefined)) // 当场画出来：看到的绿和松手放进去的永远是同一个
    }
    if (!what) return setDrop(undefined)
    if ('部门' in what) return
    const next = spotAt(last.current.y)
    if (next.only) return setDrop(undefined) // 就他一个，没有先后可排，不画线
    setDrop((cur) => (cur && 'over' in cur && cur.over === next.over && cur.top === next.top ? cur : next))
  }
  const onDown = (e: ReactPointerEvent<HTMLElement>, id: string) => {
    if (e.button !== 0 || !props.onReorder) return
    swallow.current = undefined // 新的一次按下：上一次拖动留下的「吞一次点击」不再算数
    last.current = { x: e.clientX, y: e.clientY }
    toward.current = false
    press.current = { id, who: desk.who(id), tabs: desk.order, pid: e.pointerId, x: e.clientX, y: e.clientY, moved: false, el: e.currentTarget }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const onMove = (e: ReactPointerEvent<HTMLElement>) => {
    const p = press.current
    if (!p || p.pid !== e.pointerId) return
    if (!e.buttons) return letGo(true) // 键早松了，那一下没传进来
    last.current = { x: e.clientX, y: e.clientY }
    if (!p.moved) {
      // 有部门那条时横着也能拖出去
      if ((desk.rail ? Math.hypot(e.clientX - p.x, e.clientY - p.y) : Math.abs(e.clientY - p.y)) < 4) return
      p.moved = true
      desk.forget()
      setDrag({ id: p.id })
    }
    if (desk.rail) setAt(last.current)
    refreshDrop()
  }
  // 在名单里松手会不会真的换了先后
  const sorting = (x: number, y: number) => {
    const what = meaning(x, y)
    const group = press.current?.el.closest('section')
    if (!group || !what || !('排' in what)) return undefined
    const ids = Array.from(group.querySelectorAll<HTMLElement>('.employee-family > .row'), row => row.dataset.emp!)
    const { over } = spotAt(y)
    return reordered(props.emps, press.current!.id, over, ids) && { over, ids }
  }
  // 在这松手，像是要放进部门却没放成
  const fellShort = (x: number, y: number) => {
    const at = spots()
    return !!at && dropMissed(press.current!.x, x, y, at) && !sorting(x, y)
  }
  const endDrag = (e: ReactPointerEvent<HTMLElement>, commit: boolean) => {
    const p = press.current
    if (!p || p.pid !== e.pointerId) return
    if (!commit) return letGo(true)
    const dept = lit.current
    const sort = sorting(e.clientX, e.clientY)
    const missed = !dept && fellShort(e.clientX, e.clientY)
    press.current = undefined
    lit.current = undefined
    if (p.el.hasPointerCapture(e.pointerId)) p.el.releasePointerCapture(e.pointerId)
    setDrag(undefined)
    setDrop(undefined)
    setAt(undefined)
    if (!p.moved) return
    // 拖到侧栏外面（右边对话区、窗口外）松手算取消；拖到总管身上算插到列表最上面，总管还是第一
    if (dept) void desk.move(p.who, dept)
    else if (sort) props.onReorder?.(p.id, sort.over, sort.ids)
    else if (missed && p.who) desk.missed()
    else if (missed) void desk.move(undefined, '') // 他的文件夹读不出来，本来就换不了：说这个原因
    // 拖完松手浏览器可能还会补一个 click：吞掉；没有补也没关系，下一次按下会清掉
    swallow.current = p.id
  }
  /** 不拖了，什么都不改：按 Esc、切去别的软件、松手那一下没传进来，都走这里。broken：不是老板自己取消的，正往部门拖就说一声。 */
  const letGo = (broken = false) => {
    const p = press.current
    if (!p) return
    const missed = broken && p.moved && toward.current
    press.current = undefined
    lit.current = undefined
    if (p.el.hasPointerCapture(p.pid)) p.el.releasePointerCapture(p.pid)
    setDrag(undefined)
    setDrop(undefined)
    setAt(undefined)
    if (!p.moved) return
    swallow.current = p.id
    if (missed) desk.missed()
  }
  const latest = useRef(letGo)
  latest.current = letGo // 下面只挂一次的监听要用最新的名单
  // 拖动中按 Esc：当场取消，松手也不保存；松手补的 click 也不许选中它
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !press.current) return
      e.preventDefault()
      // 这次 Esc 只用来取消拖动：别传下去让主窗口顺手把文件卡关了
      e.stopPropagation()
      latest.current()
    }
    window.addEventListener('keydown', onKey, { capture: true })
    const away = () => latest.current(true)
    window.addEventListener('blur', away)
    return () => {
      window.removeEventListener('keydown', onKey, { capture: true })
      window.removeEventListener('blur', away)
    }
  }, [])
  // 名单长的时候拖到上下边：按住不动也自己滚；滚轮滚了也每一帧重算落点
  const dragging = drag !== undefined
  useEffect(() => {
    if (!dragging) return
    let raf = 0
    const tick = () => {
      // 指针在哪一块就只滚哪一块；已经横着移出侧栏（要取消）就都不滚
      const { x, y } = last.current
      const rail = side.current?.querySelector<HTMLElement>('.rail-mid')
      const el = rail && column.current && x < column.current.getBoundingClientRect().left ? rail : list.current
      if (el && (el === rail || inside(x, y))) {
        const r = el.getBoundingClientRect()
        const d = y < r.top + 24 ? -8 : y > r.bottom - 24 ? 8 : 0
        if (d) el.scrollTop += d
      }
      refreshDrop()
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [dragging])
  // 拖到一半他换了部门、部门多了少了：绿的那格已经不作数了，当场放下
  useLayoutEffect(() => {
    const p = press.current
    if (!p || desk.same(p.who, p.tabs)) return
    const missed = p.moved && toward.current
    letGo()
    if (missed) desk.shifted()
  })
  // 分组变化会卸载原来的按钮，指针捕获随之失效，不能再提交旧落点。
  useEffect(() => {
    if (press.current && !press.current.el.isConnected) letGo(true)
  })
  // 从折叠钮按下的这一次：哪怕在钮外面松手，浏览器把点击发给员工行，也不算选人
  const fromFold = useRef(false)
  const rowCls = (e: EmployeeSummary) =>
    `row emp${e.id === sel ? ' sel' : ''}${drag?.id === e.id ? ' dragging' : ''}`
  // 出错停住、设置有问题：名字后面浅红底的字。下面名单不挂未读红数字（#114：红数字只在「等你的」和顶上总管行）。
  const errTag = (e: EmployeeSummary) => {
    const status = rowStatus(e)
    return status.av === 'error' ? <i className="row-err">{status.st === '出错了' ? '出错' : status.st}</i> : null
  }

  // 一行的内容：第一行 名字 →（折叠钮）→ 未读数字 → 最右边时长；第二行 待命写签名、在忙写「在做 事名 等 N 件」
  const contents = (e: EmployeeSummary, fold?: ReactElement) => {
    const work = workload(e, info[e.id])
    const doing = e.分身 ? undefined : doingLine(e)
    const sig = !e.分身 && !doing ? e.头衔?.trim() : undefined
    return (
      <>
        <Avatar e={e} state={rowStatus(e).av} />
        <span className="row-text">
          <span className="row-l1">
            <Name e={e} />
            {fold}
            {errTag(e)}
            {work.count > 0 && <BusyTime work={work} />}
          </span>
          {doing && (
            <span className="doing">
              {/* 满两小时变橙：跟着右边时长一起变，样式里看 .busy-meta.long */}
              {!doing.在想 && <b>在做</b>}
              <span className="doing-what">{doing.what}</span>
              {doing.count > 1 && <span className="doing-more">等 {doing.count} 件</span>}
            </span>
          )}
          {sig && <span className="sig">{sig}</span>}
        </span>
      </>
    )
  }

  // 在人身上点右键：换到哪个部门。分身换的是本人
  const askDept = (ev: { preventDefault: () => void; clientX: number; clientY: number }, who: EmployeeSummary) => {
    const e = rest.find(x => x.id === ownerOf(who))
    if (!desk.rail || !e) return
    ev.preventDefault()
    const now = deptOf(desk.view.state, e.id)
    const person = desk.who(e.id)
    setMenu({ x: ev.clientX, y: ev.clientY, title: `${e.名字} 换到`, items: desk.tabs.filter(t => t.id !== NONE).map(t => ({
      label: t.名字, ...(t.id === now ? { note: '现在在这' } : {}), run: () => void desk.move(person, t.id)
    })) })
  }

  function renderFamily({ e, clones }: typeof families[number]) {
    const collapsed = folded.includes(e.id)
    const select = () => {
      if (fromFold.current) {
        fromFold.current = false
        return
      }
      if (swallow.current) {
        const id = swallow.current
        swallow.current = undefined
        if (id === e.id) return
      }
      props.onSelect(e.id)
    }
    // 折叠钮跟在名字后面。行本身不是 <button>（按钮里不能再放按钮），用 role=button 的 div 接点击、键盘和拖动；
    // 折叠钮自己接点击，按下时不往上传，免得被当成拖动或选中。
    const fold = clones.length ? (
      <button type="button" className="fold" aria-expanded={!collapsed}
        aria-label={collapsed ? '展开分身' : '收起分身'}
        onPointerDown={(ev) => {
          ev.stopPropagation()
          fromFold.current = true
        }}
        onClick={(ev) => {
          ev.stopPropagation()
          setFolded(ids => collapsed ? ids.filter(id => id !== e.id) : [...ids, e.id])
        }}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" style={{ transform: collapsed ? 'rotate(-90deg)' : undefined }}>
          <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    ) : undefined
    const two = !!(doingLine(e) || e.头衔?.trim())
    return (
      <div className="employee-family" key={e.id} onContextMenu={(ev) => askDept(ev, e)}>
        <div
          role="button"
          tabIndex={0}
          className={`${rowCls(e)}${two ? '' : ' one'}`}
          title={[e.名字, rowStatus(e).st, ...(e.后台在做 ?? [])].filter(Boolean).join(' · ')}
          aria-label={[e.名字, rowStatus(e).st].filter(Boolean).join(' · ')}
          onClick={select}
          onKeyDown={(ev) => {
            if (ev.target !== ev.currentTarget || (ev.key !== 'Enter' && ev.key !== ' ')) return
            ev.preventDefault()
            props.onSelect(e.id)
          }}
          onPointerDown={(ev) => {
            fromFold.current = false
            onDown(ev, e.id)
          }}
          onPointerMove={onMove}
          onPointerUp={(ev) => endDrag(ev, true)}
          onPointerCancel={(ev) => endDrag(ev, false)}
          onLostPointerCapture={() => letGo(true)}
          onDragStart={(ev) => ev.preventDefault()}
          data-emp={e.id}
        >
          {contents(e, fold)}
          {tab === NONE && (
            <button type="button" className="put" aria-haspopup="menu" aria-label={`把${e.名字}放到部门里`}
              onPointerDown={(ev) => {
                // 从这两个字上起手也能拖人；挪动、松手由外面那一行接着处理
                ev.stopPropagation()
                fromFold.current = false
                onDown(ev, e.id)
              }}
              onClick={(ev) => {
                ev.stopPropagation()
                const dragged = swallow.current === e.id
                swallow.current = undefined
                if (dragged && ev.detail) return // 拖完补的那一下；键盘按的不算
                const r = ev.currentTarget.getBoundingClientRect()
                askDept({ preventDefault: () => ev.preventDefault(), clientX: r.left, clientY: r.bottom + 4 }, e)
              }}>放到</button>
          )}
        </div>
        {!!clones.length && !collapsed && (
          <div className="clone-rows">
            {clones.map(clone => (
              <div className="clone-slot" key={clone.id}>
                <button type="button" className={`${rowCls(clone)} one clone-row`} data-emp={clone.id}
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

  const chiefBadge = chief && (errTag(chief) ?? (props.unseen?.名单.includes(chief.id) && <Badge n={props.unseen.数目[chief.id] ?? 1} />))
  const addChief = !chief && props.onAddChief && (
    <button type="button" className={desk.rail ? undefined : 'textbtn'} onClick={props.onAddChief} disabled={props.addingChief} title="把总管叫回来">
      + 总管
    </button>
  )
  return (
    <nav className="side" aria-label="员工" ref={side}>
      <div className="side-top">
        <button type="button" className="find-btn" aria-label="搜索" title="搜员工、部门、在做的事  ⌘K" onClick={props.onFind}><Lens />搜索<em>⌘K</em></button>
      </div>
      {chief && !desk.rail && (
        <div className="chief-bar">
          <button type="button" className={`chief one emp${chief.id === sel ? ' sel' : ''}`} onClick={() => props.onSelect(chief.id)} data-emp={chief.id}>
            <Avatar e={chief} state={rowStatus(chief).av} />
            <span className="row-text"><span className="row-l1"><span className="name">{chief.名字}</span>
              {chiefBadge}
            </span></span>
          </button>
          <div className="chief-sep" />
        </div>
      )}
      <div className="side-cols">
      {desk.rail && (
        <DeptRail desk={desk} onMenu={setMenu} target={drop && 'dept' in drop ? drop.dept : undefined} from={at && drag ? deptOf(desk.view.state, drag.id) : undefined} onSettings={props.onSettings}
          chief={chief ? (
            <button type="button" className={`rail-chief emp${chief.id === sel ? ' on' : ''}`} data-emp={chief.id} aria-label={chief.名字} title={chief.名字} onClick={() => props.onSelect(chief.id)}>
              <Avatar e={chief} state={rowStatus(chief).av} />{chiefBadge}
            </button>
          ) : addChief} />
      )}
      <div className="side-main" ref={column}>
      <div className="list" ref={list}>
        {drop && 'top' in drop && <div className="drop-line" style={{ top: drop.top }} aria-hidden="true" />}
        {/* 等你的（#114）：上面要你拍板的白卡，细线下面回了话没看的会话（最新在上）。都不出选中底，选中只亮下面名单 */}
        <section aria-label="等你的">
          {actions.length + waiting.length ? (
            <>
              <h2>等你的<span>{actions.length + waiting.length}</span></h2>
              {actions.map((a, i) => (
                <button type="button" className="todo-row" data-long-page={a.longPage || undefined}
                  key={`${a.employee.id}:${a.label}:${i}`} title={a.text} onContextMenu={(ev) => askDept(ev, a.employee)} onClick={() => props.onAction(a.employee.id, a)}>
                  <Avatar e={a.employee} />
                  <span className="todo-main">
                    <span className="todo-top">
                      <span className="todo-name">{a.employee.名字}</span>
                      <span className={bossTodoClassName(a.label)}>{a.label}</span>
                    </span>
                    <span className="todo-what">{a.text}</span>
                  </span>
                </button>
              ))}
              {actions.length > 0 && waiting.length > 0 && <div className="wait-sep" />}
              {(moreWaiting ? waiting : waiting.slice(0, WAIT_SHOWN)).map(w => (
                <button type="button" className="wait-row" data-wait={w.employee.id} key={w.employee.id} title={w.employee.名字} onContextMenu={(ev) => askDept(ev, w.employee)}
                  onClick={() => props.onSelect(w.employee.id)}>
                  <Avatar e={w.employee} />
                  <Name e={w.employee} />
                  <Badge n={w.count} />
                  {w.at > 0 && <WaitTime at={w.at} />}
                </button>
              ))}
              {waiting.length > WAIT_SHOWN && (
                <button type="button" className="wait-more" aria-expanded={moreWaiting} onClick={() => setMoreWaiting(v => !v)}>
                  {moreWaiting ? '收起' : `展开其余 ${waiting.length - WAIT_SHOWN} 人`}
                  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" style={{ transform: moreWaiting ? 'rotate(180deg)' : undefined }}>
                    <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              )}
            </>
          ) : (
            <div className="todo-empty">等你的<span>没有</span></div>
          )}
        </section>
        {tab && (
          <div className="dept-head">{desk.nameOf(tab)}<span>{shown.length} 人</span>
            {tab !== NONE && <button type="button" onClick={() => desk.openEdit(tab)}>改部门{desk.kept(tab) && <Left />}</button>}
          </div>
        )}
        {tab && !families.length && <div className="nobody">这个部门还没有人。</div>}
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
      <DeptToast desk={desk} />
      <SidebarReleaseUpdate />
      </div>
      </div>
      {!desk.rail && (
        <div className="side-foot">
          <span className="foot-left">
            {addChief}
            {props.onSettings && (
              <button type="button" className="textbtn" onClick={props.onSettings}>
                设置
              </button>
            )}
          </span>
          {rest.length > 0 && (
            <button type="button" className="textbtn" onClick={() => void desk.first()}>
              分部门{(desk.kept('plan') || desk.kept('new')) && <Left />}
            </button>
          )}
        </div>
      )}
      {at && drag && rest.filter(e => e.id === drag.id).map(e => <Ghost key={e.id} e={e} x={at.x} y={at.y} />)}
      {menu && <DeptMenu at={menu} onClose={() => setMenu(undefined)} />}
    </nav>
  )
}
