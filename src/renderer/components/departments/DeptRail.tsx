import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import type { DeptDesk } from './desk'
import type { MenuAt } from './DeptMenu'
import { NEW } from './desk'
import { NONE, twoLines } from './model'

/** 左边那条部门。点一下只看那个部门；上下拖换先后；右键能改、能挪。人拖过来由侧栏判断，这里只把那一个标绿。 */
export function DeptRail(props: {
  desk: DeptDesk
  chief: ReactNode
  /** 正拖着的人会落到哪个部门。 */
  target?: string
  onMenu: (at: MenuAt) => void
  onSettings?: () => void
}) {
  const { desk } = props
  const { tab, state, open } = desk.view
  const adding = open === NEW
  const mid = useRef<HTMLDivElement>(null)
  const [fade, setFade] = useState('')
  const [drag, setDrag] = useState<{ id: string; to: number; top: number } | undefined>()
  const press = useRef<{ id: string; pid: number; y: number; moved: boolean; el: HTMLElement } | undefined>(undefined)
  const last = useRef({ x: 0, y: 0 })
  const swallow = useRef(false)

  // 放不下时中间这段自己滚，上下还有没露出来的就虚一下边
  const look = () => {
    const el = mid.current
    if (el) setFade(`${el.scrollTop > 2 ? ' up' : ''}${el.scrollTop + el.clientHeight < el.scrollHeight - 2 ? ' dn' : ''}`)
  }
  useLayoutEffect(look)
  useEffect(() => {
    const seen = new ResizeObserver(look)
    seen.observe(mid.current!)
    return () => seen.disconnect()
  }, [])
  // 选中的（搜到的、刚建好的）要看得见
  useEffect(() => {
    if (tab) mid.current?.querySelector(`[data-tab="${CSS.escape(tab)}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [tab])

  const spot = () => {
    const el = mid.current!
    const r = el.getBoundingClientRect()
    const tabs = [...el.querySelectorAll<HTMLElement>('[data-tab]')].filter(b => b.dataset.tab !== NONE)
    if (last.current.x < r.left - 20 || last.current.x > r.right + 40) return undefined
    const boxes = tabs.map(b => b.getBoundingClientRect())
    const hit = boxes.findIndex(b => last.current.y < b.top + b.height / 2)
    const to = hit < 0 ? tabs.length : hit
    const top = to < tabs.length ? tabs[to]!.offsetTop - 4 : tabs.at(-1)!.offsetTop + tabs.at(-1)!.offsetHeight + 2
    return { to, top }
  }
  const stop = () => {
    const p = press.current
    press.current = undefined
    setDrag(undefined)
    if (p?.el.hasPointerCapture(p.pid)) p.el.releasePointerCapture(p.pid)
    if (p?.moved) {
      // 拖完可能还补一个点击：吞掉；没补的话马上作废，别吞掉之后按回车的那一下
      swallow.current = true
      setTimeout(() => { swallow.current = false }, 60)
    }
    return p
  }
  const down = (e: ReactPointerEvent<HTMLElement>, id: string) => {
    swallow.current = false
    if (e.button !== 0) return
    press.current = { id, pid: e.pointerId, y: e.clientY, moved: false, el: e.currentTarget }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const move = (e: ReactPointerEvent<HTMLElement>) => {
    const p = press.current
    if (!p || p.pid !== e.pointerId) return
    last.current = { x: e.clientX, y: e.clientY }
    if (!p.moved && Math.abs(e.clientY - p.y) < 5) return
    p.moved = true
    const at = spot()
    setDrag({ id: p.id, to: at?.to ?? -1, top: at?.top ?? 0 })
  }
  const up = (e: ReactPointerEvent<HTMLElement>, commit: boolean) => {
    if (press.current?.pid !== e.pointerId) return
    last.current = { x: e.clientX, y: e.clientY }
    const p = stop()
    const at = spot()
    if (!commit || !p?.moved || !at) return
    const from = state.部门.findIndex(d => d.id === p.id)
    if (from < 0 || at.to === from || at.to === from + 1) return
    void desk.sort(p.id, state.部门[at.to]?.id ?? null)
  }
  const dragging = !!drag
  useEffect(() => {
    if (!dragging) return
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      stop()
    }
    let raf = requestAnimationFrame(function tick() {
      const el = mid.current
      if (el && press.current) {
        const r = el.getBoundingClientRect()
        const step = last.current.y < r.top + 22 ? -8 : last.current.y > r.bottom - 22 ? 8 : 0
        if (step) {
          const was = el.scrollTop
          el.scrollTop += step
          const at = el.scrollTop !== was && spot()
          if (at) setDrag(d => d && { ...d, ...at })
        }
      }
      raf = requestAnimationFrame(tick)
    })
    window.addEventListener('keydown', key, true)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('keydown', key, true)
    }
  }, [dragging])

  const button = (id: string, name: string) => {
    const at = state.部门.findIndex(d => d.id === id)
    return (
      <button type="button" key={id} data-tab={id} aria-pressed={tab === id} title={name}
        className={`${tab === id && !adding ? 'on' : ''}${props.target === id ? ' tgt' : ''}${drag?.id === id ? ' drg' : ''}`}
        onClick={() => {
          if (swallow.current) return void (swallow.current = false)
          desk.pick(id)
        }}
        {...(at >= 0 ? {
          onPointerDown: (e: ReactPointerEvent<HTMLElement>) => down(e, id),
          onPointerMove: move,
          onPointerUp: (e: ReactPointerEvent<HTMLElement>) => up(e, true),
          onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => up(e, false),
          onContextMenu: (e: React.MouseEvent) => {
            e.preventDefault()
            const all = state.部门
            props.onMenu({ x: e.clientX, y: e.clientY, items: [
              { label: '改部门', run: () => desk.openEdit(id) },
              { label: '往上挪', off: at === 0, run: () => void desk.sort(id, all[at - 1]?.id ?? null) },
              { label: '往下挪', off: at === all.length - 1, run: () => void desk.sort(id, all[at + 2]?.id ?? null) }
            ] })
          }
        } : {})}>
        {twoLines(name).map((t, i) => <span key={i}>{t}</span>)}
      </button>
    )
  }
  return (
    <div className="rail" role="group" aria-label="部门">
      {props.chief}
      <hr />
      {button('', '全部')}
      <div className={`rail-mid${fade}`} ref={mid} onScroll={look}>
        {desk.tabs.map(t => button(t.id, t.名字))}
        {drag && drag.to >= 0 && <div className="rail-line" style={{ top: drag.top }} aria-hidden="true" />}
      </div>
      <button type="button" className={`rail-add${adding ? ' on' : ''}`} onClick={() => desk.openNew()}>
        ＋部门{desk.kept(NEW) && <Left />}
      </button>
      <span className="rail-grow" />
      {props.onSettings && <button type="button" className="rail-set" onClick={props.onSettings}>设置</button>}
    </div>
  )
}

/** 有没弄完的：入口边上一个小点，提示没了也找得回来。 */
export const Left = () => <i className="left-dot" role="img" aria-label="有没弄完的" title="有没弄完的" />

/** 底下那句：能撤销、能接着弄。放在更新提示上面，不盖住它。 */
export function DeptToast({ desk }: { desk: DeptDesk }) {
  const { tips } = desk.view
  return (
    <div className="dept-toast-at" role="status">
      <div className="dept-toasts">
        {(['知道了', '接着', '撤销', '话'] as const).map(slot => tips[slot] && (
          <div className="dept-toast" key={slot}>
            <span>{tips[slot].话}</span>
            {slot === '撤销' && <button type="button" onClick={() => void desk.undo()}>撤销</button>}
            {slot === '接着' && <button type="button" onClick={() => desk.resume(tips[slot]!.接着!)}>接着弄</button>}
            {slot === '知道了' && <button type="button" onClick={() => desk.hush(slot)}>知道了</button>}
          </div>
        ))}
      </div>
    </div>
  )
}
