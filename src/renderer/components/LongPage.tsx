import { Fragment, useLayoutEffect, useRef, useState } from 'react'
import { entry, parsePage, type DraftStatus, type PageCard, type PageView } from '../../shared/long-page'
import { errText } from './useBrainDraft'
import '../styles/long-page.css'

function count(body: string) {
  return parsePage(body).reduce((sum, s) => sum + s.lines.length, 0)
}

function Item({ line }: { line: string }) {
  const item = entry(line)
  return item ? <><b>{item.name}</b>：{item.text}</> : <>{line}</>
}

function Document({ body }: { body: string }) {
  return <>
    <div className="doc-t">长期要记的</div>
    {body.split(/\r?\n/).map((line, i) => {
      if (!line.trim() || line.trim() === '# 长期要记的') return null
      if (line.startsWith('### ')) return <div key={i} className="doc-h">{line.slice(4)}</div>
      return /^[-*]\s/.test(line.trim())
        ? <ul key={i}><li><Item line={line} /></li></ul>
        : <div key={i}>{line}</div>
    })}
  </>
}

function modified(ms?: number) {
  if (!ms) return ''
  const d = new Date(ms)
  const day = d.toDateString() === new Date().toDateString() ? '今天' : d.toLocaleDateString()
  return ' · ' + day + ' ' + d.toTimeString().slice(0, 5) + ' 改过'
}

function FirstReview({ id, card }: { id: string; card: PageCard }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const toggle = useRef<HTMLButtonElement>(null)
  async function apply(use: boolean) {
    if (busy) return
    setError('')
    setBusy(true)
    try {
      const stale = await window.crewdeck.decideLongPage(id, card.id, use)
      if (stale) setError(stale)
    } catch (e) {
      setError('没换上：' + errText(e) + '再点一次「' + (use ? '用新的' : '不用') + '」试试。')
    } finally { setBusy(false) }
  }
  useLayoutEffect(() => {
    if (!open) return
    const key = (e: KeyboardEvent) => {
      // 被上面那一页盖住（inert）时，这一下 Esc 是给上面的
      if (e.key !== 'Escape' || e.isComposing || toggle.current?.closest('[inert]')) return
      e.stopPropagation()
      setOpen(false)
      toggle.current?.focus()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [open])
  return <>
    <div className="line">
      <span className="grow">第一版长期页整理好了，等你看一眼
        <small>从以前记的 {card.原条数} 条整理出 {count(card.全文)} 条。点「用新的」后下一句起开场带它</small>
      </span>
      <button ref={toggle} className="btn" disabled={busy} onClick={() => setOpen(!open)} aria-expanded={open}>
        {open && !busy && !error ? '收起' : '看一眼'}
      </button>
    </div>
    {open && <div className="page-doc first-doc" role="dialog" aria-label="第一版长期页全文">
      <div className="first-actions">
        <span>看过选一个：用新的，下一句起开场带它；不用，从空白开始，旧记忆不删</span>
        <button className="btn" disabled={busy} onClick={() => void apply(false)}>不用</button>
        <button className="btn pri" disabled={busy} onClick={() => void apply(true)}>{busy ? '正在换上…' : '用新的'}</button>
      </div>
      {error && <div className="bad-text" role="alert">{error}</div>}
      <Document body={card.全文} />
    </div>}
  </>
}

function DraftLine({ id, draft }: { id: string; draft: DraftStatus }) {
  const [error, setError] = useState('')
  const [retrying, setRetrying] = useState(false)
  const retry = async () => {
    setRetrying(true)
    setError('')
    try { await window.crewdeck.retryLongPage(id) }
    catch (e) { setError(errText(e)) }
    finally { setRetrying(false) }
  }
  if (draft.状态 === '在整理') return <div className="line" role="status">
    <span className="grow">正在整理第一版长期页
      <small>{new Date(draft.时间).toTimeString().slice(0, 5)} 开始，最多 20 分钟。整理时开场照旧带最近 20 条</small>
    </span>
  </div>
  return <div className="line">
    <span className="grow">第一版长期页没整理好<small>{draft.原因}之前开场照旧带最近 20 条</small>
      {error && <span className="bad-text" role="alert">{error}</span>}
    </span>
    <button className="btn pri" disabled={retrying} onClick={() => void retry()}>重新整理</button>
  </div>
}

export function PageSection({ id, target, view, ask, counts, legacy, visible = true }: {
  id: string; target?: { page: string }; view?: PageView; ask: () => void
  /** 三页分流：标题后的字数（开场里这一块实际带了多少）；还没用上长期页时标题换成「旧记忆（过渡）」。 */
  counts?: string; legacy?: boolean
  /** 所在页签看得见了才滚过去（从别的页签跳过来时先切页再滚）。 */
  visible?: boolean
}) {
  const section = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (target && visible) section.current?.scrollIntoView({ block: 'center' })
  }, [target, visible])
  const dialog = useRef<HTMLDialogElement>(null)
  const body = view?.全文 ?? ''
  const total = count(body)
  const empty = !total && !body.replace(/^### .*$/gm, '').trim()
  return <section ref={section} className="long-page" aria-label="长期要记的">
    <h4><span>{legacy ? '旧记忆（过渡）' : '长期要记的'}{counts && <span className="cnt">{counts}</span>}</span><button onClick={ask} title="在输入框里填好半句，你接着说">想改？跟它说 ›</button></h4>
    <div className="box">
      {view?.重建提示 && <div className="line" role="status">{view.重建提示}</div>}
      {view?.读失败 ? <div className="line bad-text">长期页读不出来，请检查员工文件夹。</div>
        : view?.卡?.类型 === '过目' ? <FirstReview key={view.卡.id} id={id} card={view.卡} />
        : view?.整理 ? <DraftLine key={view.整理.时间} id={id} draft={view.整理} />
        : view?.有旧档 ? <div className="line muted">开场照旧带最近 20 条</div>
        : empty ? <div className="line"><span className="grow muted">还是空的。它干活时听到你定的事，会自己记进来。</span></div>
        : <div className="lp">
          <div className="lpt"><span className="n">{total} 条{modified(view?.修改时间)}</span>
            <button onClick={() => dialog.current?.showModal()}>看全部 ›</button></div>
          {parsePage(body).map(({ title, lines }) => lines.length > 0 && <Fragment key={title}>
            <div className="sub">{title} · {lines.length} 条</div>
            {lines.slice(0, title === '项目里定下的' ? 2 : 1).map((line, i) => <div className="it" key={i}><Item line={line} /></div>)}
          </Fragment>)}
        </div>}
    </div>
    {empty && view?.已拒绝 && <div className="page-done">没用这版，从空白长期页开始；以前的记忆留在它文件夹里。</div>}
    <dialog className="page-doc" ref={dialog} aria-label="长期页全文" onKeyDown={e => e.stopPropagation()} onClick={e => {
      if (e.target === dialog.current && !dialog.current?.matches(':hover')) dialog.current?.close()
    }}>
      <button className="back" onClick={() => dialog.current?.close()}>‹ 收起</button>
      <Document body={body} />
    </dialog>
  </section>
}

const source = /（((?:老板|核实) \d{4}-\d{1,2}-\d{1,2})）$/

function Changes({ card }: { card: PageCard }) {
  return <div className="review-b">
    {card.缺标题 && <div className="bad-text">{card.全文.trim() ? '缺少长期页标题' : '长期页被清空了'}</div>}
    {card.变化.map(({ name, before, after }, i) => <div key={i}>
      <div className="memchg">
        {after !== undefined ? <span className="kind mod">改了</span> : <span className="kind del">删了</span>}
        <b>{name}</b><span className="from">{before.match(source)?.[1]}</span>
      </div>
      {after !== undefined ? <div className="pair">
        <div><div className="lbl">之前</div><pre>{before.replace(source, '')}</pre></div>
        <div><div className="lbl">现在</div><pre>{before.match(source)?.[1] === after.match(source)?.[1] ? after.replace(source, '') : after}</pre></div>
      </div> : <pre>{before.replace(source, '')}</pre>}
    </div>)}
    {card.缺标题 && card.全文 && <pre>{card.全文}</pre>}
  </div>
}

function Review({ id, name, card, onDone }: { id: string; name: string; card: PageCard; onDone: (s: string) => void }) {
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const n = card.变化.length
  async function submit(use: boolean) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const stale = await window.crewdeck.decideLongPage(id, card.id, use)
      onDone(stale ?? (use ? `✓ 这次改动已换上（含你定的 ${n} 条）` : '没用这次改动，你定的条目照旧。'))
    } catch (e) {
      setError('没换上：' + errText(e) + '再点一次「' + (use ? '用新的' : '不用') + '」试试。')
    } finally { setBusy(false) }
  }
  return <div className="card guard long-page" role="group" data-seq="0" aria-label="长期页改动">
    <div className="guard-h">
      <span className="grow">{n ? `${name}刚才改长期页，动了你定的 ${n} 条规矩` : `${name}刚才改长期页，${card.全文.trim() ? '缺了标题' : '清空了整页'}`}
        <span className="s">这次改动先没生效。看过点「用新的」才换上；之前照旧。不影响你跟它说话。</span>
      </span>
      <button className="btn" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? '收起' : '看改了什么'}</button>
      <button className="btn" disabled={busy} onClick={() => void submit(false)}>不用</button>
      <button className="btn pri" disabled={busy} onClick={() => void submit(true)}>{busy ? '正在换上…' : '用新的'}</button>
    </div>
    {error && <div className="bad-text pad" role="alert">{error}</div>}
    {open && <Changes card={card} />}
  </div>
}

export function PageReview({ id, name, view, seq }: { id: string; name: string; view?: PageView; seq?: number }) {
  const [done, setDone] = useState<{ seq?: number; text: string }>()
  const card = view?.卡
  if (card?.类型 === '改动') return <Review key={card.id} {...{ id, name, card }} onDone={text => setDone({ seq, text })} />
  const status = view?.提示 || (done?.seq === seq && done?.text)
  return status ? <div className="page-done" role="status">{status}</div> : null
}
