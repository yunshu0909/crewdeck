import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { EmployeeSummary } from '../../shared/types'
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
            <button type="button" key={e.id} className="row" onClick={() => props.onPick(e.id)} data-hit={e.id}>
              <Avatar e={e} />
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
