import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'

const START = 4 // 挪过这么多才算拖，不然是点
const EDGE = 30 // 离上下边这么近就自己滚
const SPEED = 0.55 // 贴到边上时每毫秒滚多少

/** 正拿着的那个：从第几格来、按下时鼠标和滚动在哪、一格多高。 */
interface Held { id: string; pid: number; el: HTMLElement; x: number; y: number; scroll: number; from: number; step: number; ids: string; moved: boolean }

/**
 * 部门上下拖。拿着的那格直接改位置，跟着鼠标走，不等界面重画；经过的让开一格。
 * 松手先换成新顺序，再从松手那一刻看到的位置滑过去，所以不闪不跳。
 */
export function useRailDrag(list: RefObject<HTMLDivElement | null>, ids: string[], drop: (id: string, before: string | null) => void) {
  const [drag, setDrag] = useState<{ id: string; from: number; to: number; step: number }>()
  const held = useRef<Held>(undefined)
  const at = useRef({ x: 0, y: 0 })
  const seen = useRef<{ id: string; tops: Map<string, number> }>(undefined)
  const eaten = useRef(false)
  const key = ids.join('\n')

  const middles = () => new Map([...list.current!.querySelectorAll<HTMLElement>('[data-tab]')].map(b => {
    const r = b.getBoundingClientRect()
    return [b.dataset.tab!, r.top + r.height / 2] as const
  }))

  /** 把拿着的摆到鼠标底下，算它现在该落第几格；拖出这一条就是原来那格。 */
  const place = () => {
    const h = held.current!
    const box = list.current!
    const last = ids.length - 1
    const by = Math.min(Math.max(at.current.y - h.y + box.scrollTop - h.scroll, -h.from * h.step), (last - h.from) * h.step)
    h.el.style.translate = `0 ${by}px`
    const r = box.getBoundingClientRect()
    const out = at.current.x < r.left - 20 || at.current.x > r.right + 40
    const to = out ? h.from : Math.min(Math.max(Math.round(h.from + by / h.step), 0), last)
    setDrag(d => (d?.id === h.id && d.to === to ? d : { id: h.id, from: h.from, to, step: h.step }))
    return to
  }

  const end = (commit: boolean) => {
    const h = held.current
    if (!h) return
    const to = h.moved && commit && h.ids === key ? place() : h.from
    held.current = undefined
    if (h.el.hasPointerCapture(h.pid)) h.el.releasePointerCapture(h.pid)
    if (!h.moved) return
    // 拖完可能还补一个点击：吞掉；没补的话马上作废，别吞掉之后按回车的那一下
    eaten.current = true
    setTimeout(() => { eaten.current = false }, 60)
    seen.current = { id: h.id, tops: middles() }
    h.el.style.translate = ''
    setDrag(undefined)
    if (to !== h.from) drop(h.id, ids[to > h.from ? to + 1 : to] ?? null)
  }
  const now = useRef({ place, end })
  now.current = { place, end }

  // 松手后第一次画：每个都从刚才看到的地方滑到新位置
  useLayoutEffect(() => {
    const was = seen.current
    if (!was) return
    seen.current = undefined
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const css = getComputedStyle(list.current!)
    const how = { duration: parseFloat(css.getPropertyValue('--mid')) || 180, easing: css.getPropertyValue('--ease').trim() || 'ease-out' }
    const tops = middles()
    for (const el of list.current!.querySelectorAll<HTMLElement>('[data-tab]')) {
      const id = el.dataset.tab!
      const by = (was.tops.get(id) ?? tops.get(id)!) - tops.get(id)!
      if (id === was.id) el.animate([{ translate: `0 ${by}px`, scale: 1.04, zIndex: 2 }, { translate: '0 0', scale: 1, zIndex: 2 }], how)
      else if (Math.abs(by) > 0.5) el.animate([{ translate: `0 ${by}px` }, { translate: '0 0' }], how)
    }
  })

  // 拖到一半部门变了（别处删了、加了）：不接着拖，回去
  useEffect(() => {
    if (held.current && held.current.ids !== key) now.current.end(false)
  }, [key])

  const dragging = !!drag
  useEffect(() => {
    if (!dragging) return
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      now.current.end(false)
    }
    // 靠近上下边：越近滚得越快，按时间算，快屏慢屏一样快
    let before = performance.now()
    let part = 0
    let raf = requestAnimationFrame(function tick(t) {
      const box = list.current
      const ms = Math.min(Math.max(t - before, 0), 50)
      before = t
      if (box && held.current) {
        const r = box.getBoundingClientRect()
        const up = Math.min(1, (r.top + EDGE - at.current.y) / EDGE)
        const down = Math.min(1, (at.current.y - r.bottom + EDGE) / EDGE)
        part = up > 0 ? part - up * SPEED * ms : down > 0 ? part + down * SPEED * ms : 0
        const whole = Math.trunc(part)
        if (whole) {
          part -= whole
          const was = box.scrollTop
          box.scrollTop += whole
          if (box.scrollTop !== was) now.current.place()
        }
      }
      raf = requestAnimationFrame(tick)
    })
    const away = () => now.current.end(false) // 切去别的软件：放下，不算数
    window.addEventListener('keydown', esc, true)
    window.addEventListener('blur', away)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('keydown', esc, true)
      window.removeEventListener('blur', away)
    }
  }, [dragging])

  const press = (id: string) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      eaten.current = false
      if (e.button !== 0) return
      const el = e.currentTarget
      const next = (el.nextElementSibling ?? el.previousElementSibling) as HTMLElement | null
      held.current = {
        id, pid: e.pointerId, el, x: e.clientX, y: e.clientY, scroll: list.current!.scrollTop, from: ids.indexOf(id),
        step: next ? Math.abs(next.offsetTop - el.offsetTop) : el.offsetHeight, ids: key, moved: false
      }
      el.setPointerCapture(e.pointerId)
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const h = held.current
      if (h?.pid !== e.pointerId) return
      if (!e.buttons) return end(false) // 键早松了，那一下没传进来
      at.current = { x: e.clientX, y: e.clientY }
      if (!h.moved && Math.abs(e.clientY - h.y) < START) return
      h.moved = true
      place()
    },
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => {
      if (held.current?.pid !== e.pointerId) return
      at.current = { x: e.clientX, y: e.clientY }
      end(true)
    },
    onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => { if (held.current?.pid === e.pointerId) end(false) },
    onLostPointerCapture: () => end(false)
  })

  /** 第 i 格让不让：拿着的往下走，中间的往上补一格；往上走就往下让一格。 */
  const shift = (i: number): CSSProperties | undefined => {
    if (!drag || i < 0 || i === drag.from) return undefined
    const by = i > drag.from && i <= drag.to ? -drag.step : i < drag.from && i >= drag.to ? drag.step : 0
    return { translate: `0 ${by}px` }
  }

  return { drag, press, shift, swallow: () => { const was = eaten.current; eaten.current = false; return was } }
}
