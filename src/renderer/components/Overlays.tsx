import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { CloneCloseResult, EmployeeSummary } from '../../shared/types'
import { Avatar } from './Avatar'

// 盖上来的几样：找员工（7.6）、看交接要点。点外面、按 Esc 关上。

export function Sheet(props: { label: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className={`sheet${props.wide ? ' wide' : ''}`} role="dialog" aria-label={props.label}>
        {props.children}
      </div>
    </div>
  )
}

export function Finder(props: { emps: EmployeeSummary[]; onPick: (id: string) => void; onClose: () => void }) {
  const [q, setQ] = useState('')
  const box = useRef<HTMLInputElement>(null)
  useEffect(() => box.current?.focus(), [])
  const hits = props.emps.filter((e) => e.名字.toLowerCase().includes(q.trim().toLowerCase()))
  return (
    <div className="scrim clear" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="search" role="dialog" aria-label="找员工">
        <input
          ref={box}
          aria-label="找员工"
          placeholder="找员工…"
          autoComplete="off"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && hits[0]) props.onPick(hits[0].id)
          }}
        />
        <div className="hits">
          {hits.map((e) => (
            <button type="button" key={e.id} className={`row${e.分身 ? ' clone-hit' : ''}`} onClick={() => props.onPick(e.id)} data-hit={e.id}>
              <Avatar e={e} size={e.分身 ? 'sm' : 'md'} />
              <span className="txt">
                <span className="name">{e.名字}</span>
                <span className="pv">{e.头衔}</span>
              </span>
            </button>
          ))}
          {!hits.length && <div className="note pad">没有叫这个的员工</div>}
        </div>
      </div>
    </div>
  )
}

export function HandoffSheet(props: { file: string; text?: string; error?: string; onClose: () => void }) {
  return (
    <Sheet label="交接要点" onClose={props.onClose} wide>
      <h3>交接要点</h3>
      <div className="note">{props.file}</div>
      {props.error ? <div className="bad-text">{props.error}</div> : <pre className="handoff">{props.text ?? '读取中…'}</pre>}
      <div className="sheet-foot">
        <button type="button" className="btn" onClick={props.onClose}>
          关上
        </button>
      </div>
    </Sheet>
  )
}

export function CloneCloseSheet(props: {
  question: Extract<CloneCloseResult, { 状态: '在干活' | '等你回答' }>
  anchor: HTMLButtonElement
  busy: boolean
  error?: string
  onClose: () => void
  onConfirm: (mode: 'later' | 'now') => void
}) {
  const sheet = useRef<HTMLDivElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const [position, setPosition] = useState({ left: 0, top: 0 })
  useEffect(() => {
    const trigger = props.anchor
    const layout = () => {
      const node = sheet.current
      if (!node) return
      const box = trigger.getBoundingClientRect()
      const width = node.offsetWidth
      const height = node.offsetHeight
      const gap = 8
      const preferred = box.right + gap + width <= window.innerWidth ? box.right + gap : box.left - width - gap
      setPosition({
        left: Math.max(gap, Math.min(preferred, window.innerWidth - width - gap)),
        top: Math.max(gap, Math.min(box.top - 8, window.innerHeight - height - gap))
      })
    }
    const resize = new ResizeObserver(layout)
    if (sheet.current) resize.observe(sheet.current)
    window.addEventListener('resize', layout)
    cancel.current?.focus()
    layout()
    return () => {
      resize.disconnect()
      window.removeEventListener('resize', layout)
      if (trigger.isConnected) trigger.focus()
    }
  }, [props.anchor])
  const q = props.question
  const waiting = q.状态 === '等你回答'
  const description = waiting ? '它问你的还没答。'
    : q.步数 && q.进度 ? `在${q.进度}，第 ${q.步数} 步。` : '在干活。'
  return (
    <div className="scrim clear" onMouseDown={(e) => e.target === e.currentTarget && !props.busy && props.onClose()}>
      <div className="clone-close-sheet" role="dialog" aria-modal="true" aria-labelledby="clone-close-title" ref={sheet} style={position}>
        <h3 id="clone-close-title">{q.名字} {waiting ? '在等你回答' : '还在干活'}</h3>
        <p>{description}它记下的东西会留在{q.本人}的记忆里。</p>
        {props.error && <p className="bad-text" role="alert">{props.error}</p>}
        <div className="clone-close-actions">
          <button type="button" className="btn pri" disabled={props.busy} onClick={() => props.onConfirm('later')}>等它做完再关</button>
          <button type="button" className="btn" disabled={props.busy} onClick={() => props.onConfirm('now')}>现在停下并关掉</button>
          <button type="button" className="btn" disabled={props.busy} onClick={props.onClose} ref={cancel}>先不关</button>
        </div>
      </div>
    </div>
  )
}
