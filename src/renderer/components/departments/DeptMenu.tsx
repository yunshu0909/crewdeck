import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'

export interface MenuItem { label: string; note?: string; off?: boolean; /** 删东西的：上面隔一条线，橙字。 */ del?: boolean; run: () => void }
export interface MenuAt { x: number; y: number; title?: string; items: MenuItem[] }

/** 右键菜单：点外面、Esc 收起，上下键走，收起后光标回原处。 */
export function DeptMenu({ at, onClose }: { at: MenuAt; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  const [spot, setSpot] = useState({ left: at.x, top: at.y })
  const close = useRef(onClose)
  close.current = onClose
  useLayoutEffect(() => {
    const node = box.current!
    setSpot({
      left: Math.max(8, Math.min(at.x, window.innerWidth - node.offsetWidth - 8)),
      top: Math.max(8, Math.min(at.y, window.innerHeight - node.offsetHeight - 8))
    })
    const back = document.activeElement
    node.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
    return () => { if (back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true }) }
  }, [at])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.isComposing) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation() // 这一次只收菜单
        close.current()
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        e.stopPropagation()
        const all = [...box.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
        const now = all.indexOf(document.activeElement as HTMLButtonElement)
        all[(now + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus()
      } else if (e.metaKey) close.current()
    }
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) close.current() }
    const shut = () => close.current()
    window.addEventListener('keydown', key, true)
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('blur', shut)
    window.addEventListener('resize', shut)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('pointerdown', away, true)
      window.removeEventListener('blur', shut)
      window.removeEventListener('resize', shut)
    }
  }, [])
  return (
    <div className="dept-menu" role="menu" aria-label={at.title} ref={box} style={spot}>
      {at.title && <p>{at.title}</p>}
      {at.items.map((item, i) => (
        <Fragment key={i}>
          {item.del && <hr />}
          <button type="button" role="menuitem" className={item.del ? 'del' : undefined} disabled={item.off} onClick={() => { onClose(); item.run() }}>
            {item.label}{item.note && <em>{item.note}</em>}
          </button>
        </Fragment>
      ))}
    </div>
  )
}
