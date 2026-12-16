import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { dayText, inlineParts, type 更新卡, type 更新条目, type 版本记录 } from '../../shared/whats-new'

// 更新内容（#113，定稿 specs/更新内容/定稿）：更新后第一次打开时主窗口正中弹的卡，和设置「关于」共用的版本列表。
// 卡在的时候底下整个主界面 inert（和现有弹窗一样），键盘只在卡里转；任何一种关法都记为看过。

const api = window.crewdeck

/** R5：只认行内代码和粗体，其余原样当文字。 */
function Inline({ text }: { text: string }) {
  return (
    <>
      {inlineParts(text).map((p, i) => (p.样子 === '代码' ? <code key={i}>{p.字}</code> : p.样子 === '粗' ? <b key={i}>{p.字}</b> : p.字))}
    </>
  )
}

/** 一条：超过 3 行截到 3 行，后面「展开」（回车也能展开）。 */
function Item({ it, onGrow }: { it: 更新条目; onGrow?: () => void }) {
  const text = useRef<HTMLSpanElement>(null)
  const [long, setLong] = useState(false)
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    const el = text.current
    if (!el || open) return
    const measure = () => setLong(el.scrollHeight > parseFloat(getComputedStyle(el).lineHeight) * 3.5)
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [open])
  const clamp = long && !open
  return (
    <li>
      <span ref={text} className={`wn-t${clamp ? ' clamp' : ''}`}>
        <Inline text={it.文字} />
      </span>
      {clamp && (
        <button type="button" className="wn-open" onClick={() => { setOpen(true); onGrow?.() }}>
          展开
        </button>
      )}
    </li>
  )
}

/** 一版：先「新功能」后「修复」，各写条数，没有的那组不出。titles=false 时（卡上只升一版）不再印版本号。 */
export function ChangeList(props: { versions: 版本记录[]; titles: boolean; current?: string; onGrow?: () => void }) {
  return (
    <div className="wn-list">
      {props.versions.map((v) => (
        <div className="wn-ver" key={v.版本}>
          {props.titles && (
            <div className="wn-ver-t">
              <span className="wn-n">{v.版本}</span>
              <span className="wn-d">{dayText(v.日期)}</span>
              {v.版本 === props.current && <span className="wn-now">当前版本</span>}
            </div>
          )}
          {(['新功能', '修复'] as const).map((kind) => {
            const items = v.条目.filter((x) => x.类型 === kind)
            if (!items.length) return null
            return (
              <div key={kind}>
                <div className="wn-grp">
                  <span className={`wn-kind${kind === '修复' ? ' fix' : ''}`}>{kind}</span>
                  <span className="wn-count">{items.length} 条</span>
                </div>
                <ul className="wn-items">
                  {items.map((it, i) => <Item key={i} it={it} {...(props.onGrow ? { onGrow: props.onGrow } : {})} />)}
                </ul>
              </div>
            )
          })}
        </div>
      ))}
    </div>
  )
}

function WhatsNewCard({ card, onClose }: { card: 更新卡; onClose: (to?: 'settings') => void }) {
  const box = useRef<HTMLElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const ok = useRef<HTMLButtonElement>(null)
  const [fade, setFade] = useState(false)
  const check = useCallback(() => {
    const el = body.current
    if (el) setFade(el.scrollHeight - el.scrollTop - el.clientHeight > 4)
  }, [])
  useLayoutEffect(() => {
    ok.current?.focus()
    const el = body.current
    if (!el) return
    check()
    const watch = new ResizeObserver(check)
    watch.observe(el)
    if (el.firstElementChild) watch.observe(el.firstElementChild)
    return () => watch.disconnect()
  }, [check])
  // R3/R4：Esc 关、⌘, 收卡去「关于」、Tab 只在卡里转、焦点不在按钮上时回车也关；别的键不往底下（⌘K、⌘I 等）传
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.isComposing) return
      e.stopPropagation()
      const k = e.key.toLowerCase()
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      } else if (e.metaKey && !e.ctrlKey && !e.altKey && (k === ',' || k === '，' || e.code === 'Comma')) {
        e.preventDefault()
        onClose('settings')
      } else if (e.key === 'Tab') {
        e.preventDefault()
        const list = [...(box.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
        const at = list.indexOf(document.activeElement as HTMLButtonElement)
        const next = at < 0 ? (e.shiftKey ? list.length - 1 : 0) : (at + (e.shiftKey ? -1 : 1) + list.length) % list.length
        list[next]?.focus()
      } else if (e.key === 'Enter' && !(document.activeElement instanceof HTMLButtonElement && box.current?.contains(document.activeElement))) {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', on, true)
    return () => window.removeEventListener('keydown', on, true)
  }, [onClose])
  const single = card.版本们.length === 1
  return (
    <div className="wn-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <section ref={box} className="wn-card" role="dialog" aria-modal="true" aria-labelledby="wn-title">
        <div className="wn-head">
          <span className="wn-tag">已更新</span>
          <h2 id="wn-title">Crewdeck 已更新到 {card.版本}</h2>
          <div className="wn-sub">{card.副行}</div>
        </div>
        <div ref={body} className="wn-body" onScroll={check}>
          <ChangeList versions={card.版本们} titles={!single} onGrow={() => requestAnimationFrame(check)} />
          <div className={`wn-fade${fade ? ' on' : ''}`} aria-hidden="true" />
        </div>
        <div className="wn-foot">
          <div className="wn-hint">
            以后在 <button type="button" onClick={() => onClose('settings')}>设置 › 关于</button> 里也能看
          </div>
          <button ref={ok} type="button" className="btn pri wn-ok" onClick={() => onClose()}>
            知道了
          </button>
        </div>
      </section>
    </div>
  )
}

// 卡挡着主界面时，底层不算「正在看」谁（不清未读、不压通知）。App 报给主进程的「在看谁」先过这一道；
// 卡收起后按真显示出来的那位算（点通知去别人时，收卡和切到那人在同一次刷新里，卡底下那位不会被报成看过）。
const cover = { on: false, tick: 0 }
const watchers = new Set<() => void>()
const watch = (f: () => void) => {
  watchers.add(f)
  return () => void watchers.delete(f)
}
const uncover = () => {
  Object.assign(cover, { on: false, tick: cover.tick + 1 })
  for (const f of watchers) f()
}

/** App 里真显示出来的员工：卡挡着时给空。 */
export function useShownPastCard(id: string | undefined): string | undefined {
  useSyncExternalStore(watch, () => cover.tick)
  return cover.on ? undefined : id
}

/** 包住整个主界面：有卡时底下 inert，卡盖在最上面；关卡、点系统通知跳到员工都记为看过。 */
export function WhatsNewHost({ card, children }: { card: 更新卡 | undefined; children: ReactNode }) {
  const [open, setOpen] = useState(() => {
    if (card) cover.on = true
    return !!card
  })
  const done = useRef(false)
  const close = useCallback((to?: 'settings') => {
    if (!done.current) {
      done.current = true
      void api.whatsNew('seen').catch(() => undefined)
    }
    uncover()
    setOpen(false)
    if (to === 'settings') void api.openSettings('about').catch(() => undefined)
  }, [])
  useEffect(() => (open ? api.onLive((l) => l.t === 'go' && close()) : undefined), [open, close])
  return (
    <>
      <div className="wn-under" inert={open}>
        {children}
      </div>
      {open && card && <WhatsNewCard card={card} onClose={close} />}
    </>
  )
}
