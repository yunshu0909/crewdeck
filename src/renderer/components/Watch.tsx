import { useEffect, useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { holeText, watchLabel, type WatchItem, type WatchView } from '../../shared/watch'
import { useProfileSheet } from './Overlays'
import '../styles/watch.css'

// 出事就叫你（定稿 specs/出事就叫你/定稿/）：名字旁那行小字、资料「资料库」里的「在盯」。没有「在盯.md」的员工两样都不出现。

const errText = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

/** 这位员工在盯什么：先问一次，之后主进程变了推过来。 */
function useWatch(id: string): [WatchView | null, (v: WatchView | null) => void] {
  const [view, setView] = useState<{ id: string; v: WatchView | null }>()
  useEffect(() => {
    let closed = false
    let pushed = false
    const off = window.crewdeck.onLive(l => {
      if (l.t !== 'watch' || l.员工 !== id) return
      pushed = true
      setView({ id, v: l.在盯 })
    })
    window.crewdeck.watch(id).then(v => { if (!closed && !pushed) setView({ id, v }) }, () => undefined)
    return () => { closed = true; off() }
  }, [id])
  return [view?.id === id ? view.v : null, v => setView({ id, v })]
}

export function WatchLine({ employee, onOpen }: { employee: string; onOpen: () => void }) {
  const [view] = useWatch(employee)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!view) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 20_000) // 「几分钟前看过」自己往前走
    return () => clearInterval(timer)
  }, [view])
  if (!view) return null
  const label = watchLabel(view, now)
  return <button type="button" className={`watchline${label.提醒 ? ' warn' : ''}`} title="看它在盯什么" onClick={onOpen}>{label.字}</button>
}

export function WatchSection({ employee, onAsk }: { employee: string; onAsk: () => void }) {
  const [view, setView] = useWatch(employee)
  const [error, setError] = useState<string>()
  const [removing, setRemoving] = useState<{ item: WatchItem; anchor: HTMLButtonElement }>()
  if (!view) return null
  const flip = (l: WatchItem) => window.crewdeck.setWatch(employee, l.id, !l.开着)
    .then(v => { setView(v); setError(undefined) }, e => setError(errText(e)))
  const since = view.断自 !== undefined ? new Date(view.断自) : undefined
  return <section className="rt-section watch" aria-label="在盯">
    <h4>在盯 <button type="button" onClick={onAsk}>＋ 加一条</button></h4>
    <div className="box">
      {view.问题 && <div className="line bad-text">{view.问题}</div>}
      {view.行.map(l => <div className={`line${l.开着 || l.读不懂 ? '' : ' off'}`} key={l.id} data-watch={l.id}>
        <span className="grow"><span className="rt-what">{l.名}</span><small className={l.读不懂 ? 'bad-text' : undefined}>{l.说明}</small></span>
        {l.能删 && <button type="button" className="rt-del" aria-label={`删除：${l.名}`} aria-expanded={removing?.item.id === l.id}
          onClick={e => setRemoving({ item: l, anchor: e.currentTarget })}>删除</button>}
        {!l.读不懂 && <button type="button" role="switch" aria-checked={l.开着} aria-label={`${l.开着 ? '先不盯' : '重新盯'}：${l.名}`}
          className={`sw${l.开着 ? ' on' : ''}`} onClick={() => void flip(l)} />}
      </div>)}
      {!view.行.length && !view.问题 && <div className="line"><span className="grow muted">还没有</span></div>}
    </div>
    {error && <div className="note bad-text" role="alert">{error}</div>}
    {since ? <div className="note">从 {String(since.getHours()).padStart(2, '0')}:{String(since.getMinutes()).padStart(2, '0')} 起取不到{view.行情}，每 5 分钟再试。取到后，中间到过的线会补告诉你。</div>
      : !view.行.some(l => l.能删) && <div className="note">还没定过价位。想到哪个价要它叫你，点「加一条」跟它说。</div>}
    {view.空当 && <div className="note">{holeText(view.空当)}</div>}
    <div className="note">免费行情晚 10 分钟左右，出事后 10～15 分钟叫到你。电脑合着时不盯，打开后补告诉你。</div>
    {removing && <DeleteSheet {...removing} employee={employee} onDone={v => { setView(v); setRemoving(undefined) }} onClose={() => setRemoving(undefined)} />}
  </section>
}

function DeleteSheet(props: {
  employee: string; item: WatchItem; anchor: HTMLButtonElement
  onDone: (v: WatchView | null) => void; onClose: () => void
}) {
  const { item, onClose } = props
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const { sheet, cancel, position, dismiss } = useProfileSheet({ anchor: props.anchor, onClose, busy })
  useLayoutEffect(() => { if (!busy) cancel.current?.focus() }, [busy, cancel])
  const remove = () => {
    if (busy) return
    setBusy(true)
    window.crewdeck.deleteWatch(props.employee, item.id).then(props.onDone, e => { setError(errText(e)); setBusy(false) })
  }
  return createPortal(
    <div className="scrim clear" onMouseDown={dismiss}>
      <div className="clone-close-sheet rt-sheet" role="dialog" aria-modal="true" aria-labelledby="watch-delete-title" ref={sheet} style={position}>
        <h3 id="watch-delete-title">不再盯「{item.名}」？</h3>
        {error ? <p className="bad-text" role="alert">没删掉：{error}。可以再试一次。</p> : <p>删掉后到了也不叫你。对话里说过的话还在。</p>}
        <div className="clone-close-actions">
          <button type="button" className="btn danger-btn" disabled={busy} onClick={remove}>{busy ? '正在删…' : error ? '再删一次' : '删掉这条'}</button>
          <button type="button" className="btn" disabled={busy} ref={cancel} onClick={onClose}>留着</button>
        </div>
      </div>
    </div>, document.body
  )
}
