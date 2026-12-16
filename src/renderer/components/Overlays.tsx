import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import type { CloneCloseResult, EmployeeSummary } from '../../shared/types'
import { Avatar } from './Avatar'

type CloseQuestion = Extract<CloneCloseResult, { 状态: '空闲' | '在干活' | '等你回答' }>

/** 关闭询问返回的是不是在等老板决定的框（问的时候不该返回已关，防一手）。 */
export const isCloseQuestion = (r: CloneCloseResult): r is CloseQuestion =>
  r.状态 === '空闲' || r.状态 === '在干活' || r.状态 === '等你回答'

const stuckCount = (q: CloseQuestion) => q.卡住 ?? 0

/** 点关闭时重新问过一次：忙闲变了，或开着框这段时间卡住件数变了，就要换成最新的框让老板再看一眼。 */
export function closeQuestionChanged(fresh: CloseQuestion, seen: CloseQuestion): boolean {
  const freshBusy = fresh.状态 === '在干活' || fresh.状态 === '等你回答'
  const seenBusy = seen.状态 === '在干活' || seen.状态 === '等你回答'
  return (freshBusy && (!seenBusy || fresh.状态 !== seen.状态)) || stuckCount(fresh) !== stuckCount(seen)
}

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

/** 资料里的删除和关分身共用定位、点框外取消、焦点归还。 */
export function useAnchoredSheet(props: { anchor: HTMLButtonElement; busy: boolean; onClose: () => void; placement?: 'below-switch' }) {
  const sheet = useRef<HTMLDivElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const [position, setPosition] = useState({ left: 0, top: 0 })
  useLayoutEffect(() => {
    const trigger = props.anchor
    const layout = () => {
      const node = sheet.current
      // 点出这个框的按钮已经不在页面上（资料收起了、那一页换走了）：框留在原地，不跟着零坐标跳到角上
      if (!node || !trigger.isConnected) return
      const box = trigger.getBoundingClientRect()
      const width = node.offsetWidth
      const height = node.offsetHeight
      const gap = 8
      let left = box.right + gap + width <= window.innerWidth ? box.right + gap : box.left - width - gap
      let top = box.top - gap
      if (props.placement === 'below-switch') {
        // 定稿在开关右下各留 19px，空间不足时向上弹，不盖住开关。
        left = box.right + 19 - width
        top = box.bottom + 19
        if (top + height + gap > window.innerHeight) top = box.top - 19 - height
      }
      setPosition({
        left: Math.max(gap, Math.min(left, window.innerWidth - width - gap)),
        top: Math.max(gap, Math.min(top, window.innerHeight - height - gap))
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
    }
  }, [props.anchor, props.placement])
  // 卸载完成后再还焦点，避免 React 在提交布局时又把焦点移走。
  useEffect(() => {
    const trigger = props.anchor
    return () => {
      if (trigger.isConnected) trigger.focus()
    }
  }, [props.anchor])
  // 点框外收起：先拦住这次按下的默认动作，不然焦点刚还给原按钮又被它点掉
  const dismiss = (e: MouseEvent) => {
    if (e.target !== e.currentTarget || props.busy) return
    e.preventDefault()
    props.onClose()
  }
  return { sheet, cancel, position, dismiss }
}

export function CloneCloseSheet(props: {
  question: Extract<CloneCloseResult, { 状态: '空闲' | '在干活' | '等你回答' }>
  anchor: HTMLButtonElement
  busy: boolean
  error?: string
  onClose: () => void
  /** 空闲框的「关掉」不带时机；忙时的框带 later / now。 */
  onConfirm: (mode?: 'later' | 'now') => void
}) {
  const { sheet, cancel, position, dismiss } = useAnchoredSheet(props)
  const q = props.question
  // 空闲框点「关掉」时分身恰好忙了，框原地换成三按钮的：光标跟到新框的「先不关」
  useEffect(() => cancel.current?.focus(), [q.状态])
  const keep = `它记下的东西会留在${q.本人}的记忆里。`
  if (q.状态 === '空闲') {
    return (
      <div className="scrim clear" onMouseDown={dismiss}>
        <div className="clone-close-sheet" role="dialog" aria-modal="true" aria-labelledby="clone-close-title" ref={sheet} style={position}>
          <h3 id="clone-close-title">关掉 {q.名字}？</h3>
          <p>{keep}</p>
          {q.卡住 ? <p>它还有 {q.卡住} 件卡住的活；关掉后这些活留在记录里，不会再自己接着跑。</p> : null}
          {props.error && <p className="bad-text" role="alert">{props.error}</p>}
          <div className="clone-close-actions">
            <button type="button" className="btn pri" disabled={props.busy} onClick={() => props.onConfirm()}>{props.busy ? '正在关…' : '关掉'}</button>
            <button type="button" className="btn" disabled={props.busy} onClick={props.onClose} ref={cancel}>先不关</button>
          </div>
        </div>
      </div>
    )
  }
  const waiting = q.状态 === '等你回答'
  const description = waiting ? '它问你的还没答。'
    : q.步数 && q.进度 ? `在${q.进度}，第 ${q.步数} 步。` : '在干活。'
  return (
    <div className="scrim clear" onMouseDown={dismiss}>
      <div className="clone-close-sheet" role="dialog" aria-modal="true" aria-labelledby="clone-close-title" ref={sheet} style={position}>
        <h3 id="clone-close-title">{q.名字} {waiting ? '在等你回答' : '还在干活'}</h3>
        <p>{description}{keep}</p>
        {q.卡住 ? <p>它还有 {q.卡住} 件卡住的活；关掉后这些活留在记录里，不会再自己接着跑。</p> : null}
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
