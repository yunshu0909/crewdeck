import { Fragment, useRef, useState } from 'react'
import { entry, parsePage, type PageCard, type PageView } from '../../shared/long-page'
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

export function PageSection({ view, ask }: { view?: PageView; ask: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const body = view?.全文 ?? ''
  const total = count(body)
  const empty = !total && !body.replace(/^### .*$/gm, '').trim()
  return <section className="long-page" aria-label="长期要记的">
    <h4>长期要记的<button onClick={ask} title="在输入框里填好半句，你接着说">想改？跟它说 ›</button></h4>
    <div className="box">
      {view?.重建提示 && <div className="line" role="status">{view.重建提示}</div>}
      {view?.卡?.类型 === '过目' ? <div className="line"><span className="grow">第一版长期页等你看一眼<small>在对话里的卡上点「用新的」才生效；之前开场照旧带最近 20 条</small></span></div>
        : view?.读失败 ? <div className="line bad-text">长期页读不出来，请检查员工文件夹。</div>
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
  const first = card.类型 === '过目'
  const n = first ? count(card.全文) : card.变化.length
  async function submit(use: boolean) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const stale = await window.crewdeck.decideLongPage(id, card.id, use)
      onDone(stale ?? (first
        ? use ? `✓ ${name}的长期页已换上，下一次说话起开场带它（${n} 条）` : `没用这版。${name}从空白长期页开始，以后干活时自己往里记；以前的记忆留在它文件夹里。`
        : use ? `✓ 这次改动已换上（含你定的 ${n} 条）` : '没用这次改动，你定的条目照旧。'))
    } catch (e) {
      setError('没换上：' + errText(e) + '再点一次「' + (use ? '用新的' : '不用') + '」试试。')
    } finally { setBusy(false) }
  }
  return <div className="card guard long-page" role="group" data-seq="0" aria-label={first ? '长期页' : '长期页改动'}>
    <div className="guard-h">
      <span className="grow">{first ? `${name}的第一版长期页整理好了，先看一眼`
        : n ? `${name}刚才改长期页，动了你定的 ${n} 条规矩` : `${name}刚才改长期页，${card.全文.trim() ? '缺了标题' : '清空了整页'}`}
        <span className="s">{first
          ? `从它以前记的 ${card.原条数} 条整理出 ${n} 条。看过点「用新的」，下一轮起开场带它；之前照旧带最近 20 条。`
          : '这次改动先没生效。看过点「用新的」才换上；之前照旧。不影响你跟它说话。'}</span>
      </span>
      <button className="btn" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? '收起' : first ? '看一眼' : '看改了什么'}</button>
      <button className="btn" disabled={busy} onClick={() => void submit(false)}>不用</button>
      <button className="btn pri" disabled={busy} onClick={() => void submit(true)}>{busy ? '正在换上…' : '用新的'}</button>
    </div>
    {error && <div className="bad-text pad" role="alert">{error}</div>}
    {open && (first
      ? <div className="review-b"><div className="page-doc"><Document body={card.全文} /></div></div>
      : <Changes card={card} />)}
  </div>
}

export function PageReview({ id, name, view, seq }: { id: string; name: string; view?: PageView; seq?: number }) {
  const [done, setDone] = useState<{ seq?: number; text: string }>()
  const card = view?.卡
  if (card) return <Review key={card.id} {...{ id, name, card }} onDone={text => setDone({ seq, text })} />
  const status = view?.提示 || (done?.seq === seq && done?.text)
  return status ? <div className="page-done" role="status">{status}</div> : null
}
