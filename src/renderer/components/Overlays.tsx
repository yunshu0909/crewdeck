import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { EmployeeSummary, NotifySettings } from '../../shared/types'
import { Avatar } from './Avatar'

// 盖上来的几样：设置（规范 7.5）、找员工（7.6）、看交接要点。点外面、按 Esc 关上。

export function Sheet(props: { label: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className={`sheet${props.wide ? ' wide' : ''}`} role="dialog" aria-label={props.label}>
        {props.children}
      </div>
    </div>
  )
}

const KEYS: Array<[string, string]> = [
  ['⌘1 – ⌘9', '切到第几位员工'],
  ['⌘K', '找员工'],
  ['⌘N', '跟总管说要个新员工'],
  ['⌘I', '看这位员工的资料'],
  ['⌘.', '让它停下'],
  ['Esc', '关上弹出来的、再关资料'],
  ['回车 / ⇧回车', '发送 / 换行']
]

const NOTIFY: Array<[keyof NotifySettings, string]> = [
  ['问了你', '员工问了你'],
  ['做完了', '员工做完了'],
  ['出错', '员工出错停住了'],
  ['程序坞', '程序坞图标上显示没看的数']
]

export function SettingsSheet(props: { value?: NotifySettings; onChange: (v: NotifySettings) => Promise<void>; onClose: () => void }) {
  const [err, setErr] = useState<string>()
  const v = props.value
  return (
    <Sheet label="设置" onClose={props.onClose}>
      <h3>设置</h3>
      <h4>什么时候叫你</h4>
      <div className="box">
        {NOTIFY.map(([k, t]) => (
          <div className="line" key={k}>
            <span className="grow">{t}</span>
            <button
              type="button"
              role="switch"
              aria-checked={!!v?.[k]}
              aria-label={t}
              className={`sw${v?.[k] ? ' on' : ''}`}
              disabled={!v}
              onClick={() => {
                if (!v) return
                setErr(undefined) // 这一下存成了就不再挂着上一次的错
                props.onChange({ ...v, [k]: !v[k] }).catch((e) => setErr(String((e as Error).message ?? e)))
              }}
            />
          </div>
        ))}
      </div>
      {err && <div className="bad-text">{err}</div>}
      <h4 className="gap">键盘</h4>
      <div className="box">
        {KEYS.map(([k, t]) => (
          <div className="line" key={k}>
            <span className="grow">{t}</span>
            <span className="kbd">{k}</span>
          </div>
        ))}
      </div>
      <div className="note">外观跟着系统的浅色、深色走。</div>
      <div className="sheet-foot">
        <button type="button" className="btn" onClick={props.onClose}>
          关上
        </button>
      </div>
    </Sheet>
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
