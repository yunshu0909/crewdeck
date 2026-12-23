import { useEffect, useRef } from 'react'
import { SECRET_SHOWN, splitFiles, splitReplies } from '../../shared/ask'
import type { LogEntry } from '../../shared/types'
import type { AskView } from '../useAsk'
import { SentAttachments } from './Attachments'
import '../styles/ask.css'

const Icon = ({ d, size = 14 }: { d: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={size < 12 ? 2.6 : 1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
)
const LEFT = 'M10 3.5 5.5 8l4.5 4.5', RIGHT = 'M6 3.5 10.5 8 6 12.5', DOWN = 'M3.5 6 8 10.5 12.5 6', TICK = 'M3.3 8.4 6.7 11.7 12.9 4.8'

/** 输入框上半截：员工问你什么、能选什么。选完不发，等你点「发送」。 */
export function AskCard({ a, name, working }: { a: AskView; name: string; working: boolean }) {
  const n = a.ask.题.length
  const list = useRef<HTMLDivElement>(null), chosen = a.答[a.页]!.选.join('\n')
  useEffect(() => { list.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest' }) }, [a.页, chosen, a.收]) // 用上下键换到看不见的选项，跟着滚过去
  if (a.收)
    return (
      <div className="ask-card min">
        <button type="button" className="ask-open" onClick={() => a.fold(false)}>
          <b>{name}问你 {n} 个问题，还没答</b>
          <span>展开<Icon d={DOWN} /></span>
        </button>
      </div>
    )
  const q = a.ask.题[a.页]!, mine = a.答[a.页]!
  return (
    <div className="ask-card" role="group" aria-label={`${name}问你`} data-ask={a.ask.key}>
      <div className="ask-top">
        <b>{name}问你</b>
        <span className="ask-say">{a.ask.卡 ? '答了才往下做' : working ? '它还在接着干，不急' : ''}{a.后面 > 0 ? `${a.ask.卡 || working ? ' · ' : ''}后面还有 ${a.后面} 个` : ''}</span>
        <i />
        {n > 1 && (
          <>
            <button type="button" className="ask-ic" aria-label="上一题" title="上一题" disabled={!a.页 || a.发} onClick={() => a.turn(-1)}><Icon d={LEFT} /></button>
            <em>{a.页 + 1} / {n}</em>
            <button type="button" className="ask-ic" aria-label="下一题" title="下一题" disabled={a.页 === n - 1 || a.发} onClick={() => a.turn(1)}><Icon d={RIGHT} /></button>
          </>
        )}
        <button type="button" className="ask-ic" aria-label="先收起来" title="先收起来  Esc" disabled={a.发} onClick={() => a.fold(true)}><Icon d={DOWN} /></button>
      </div>
      <div className="ask-in" key={a.页} ref={list}>
        <div className="ask-q">{q.题}</div>
        {q.选项.length > 0 && (
          <div className="ask-opts" role={q.多选 ? 'group' : 'radiogroup'} aria-label={q.题}>
            {q.选项.map((o, i) => {
              const on = mine.选.includes(o)
              return (
                <button key={o} type="button" className={`ask-o${on ? ' on' : ''}${q.多选 ? ' many' : ''}`} role={q.多选 ? 'checkbox' : 'radio'} aria-checked={on} aria-disabled={a.发} onClick={() => a.pick(o)}>
                  <span className="ring">{on && <Icon d={TICK} size={11} />}</span>
                  <span className="t">{o}{q.说明?.[i] ? <small>{q.说明[i]}</small> : null}</span>
                </button>
              )
            })}
          </div>
        )}
      </div>
      {a.错 && <div className="ask-err" role="alert">{a.错}</div>}
    </div>
  )
}

export function askPlaceholder(a: AskView): string {
  const q = a.ask.题[a.页]!
  if (q.保密) return '填在这里，打出来是圆点'
  if (q.只选) return '这题只能从上面选'
  if (!q.选项.length) return '写你的回答'
  return a.答[a.页]!.选.length ? '想补充就接着写，不写也行' : '都不合适就直接写'
}

/** 卡上的主按钮：还有下一题就翻页，最后一题才发。 */
export function AskButton({ a, blocked, go }: { a: AskView; blocked: boolean; go: () => void }) {
  const last = a.页 === a.ask.题.length - 1, has = a.done(a.页), any = a.ask.题.some((_, i) => a.done(i))
  const word = a.发 ? '在发…' : last ? (any && !has ? '跳过并发送' : '发送') : has ? '下一题' : '跳过'
  return <button type="button" className={`btn ask-go${word === '跳过' ? '' : ' pri'}`} disabled={a.发 || (last && (!any || blocked))} onClick={go}>{word}</button>
}

/** 还没答：对话里原来的位置只留一行，题面在下面那张卡上。 */
export function AskMark({ n, seq, waiting }: { n: number; seq: number; waiting: boolean }) {
  return <div className="ask-mark" data-seq={seq}><Icon d={RIGHT} />问了你 {n} 个问题，在下面等你{waiting ? '，答了才往下做' : ''}</div>
}

/** 你的回答：几道题、或者题已经离得远了，才带上题面。 */
export function AskReplyBubble({ rows, e, card }: { rows: Array<{ 题?: string; 答: string }>; e?: LogEntry; card?: string }) {
  const total = e?.附件?.length ?? 0, parts = rows.map((r) => splitFiles(r.答, total))
  const told = parts.some((p) => p.件.length) // 没写明哪题的（只有一题、旧记录）：都放在第一行
  return (
    <div className="me qa" {...(e ? { 'data-seq': e.序号 } : {})} {...(card ? { 'data-card-done': card } : {})}>
      {rows.map((r, i) => {
        const { 答, 件 } = parts[i]!, pics = !!total && (told ? 件.length > 0 : i === 0)
        return (
          <div key={i}>
            {r.题 && <span className="q" title={r.题}>{r.题}</span>}
            {pics && <SentAttachments e={e!} {...(told ? { only: 件 } : {})} />}
            {(答 || !pics) && <span className={答 ? 'a' : 'a none'}>{答 || '跳过了'}</span>}
          </div>
        )
      })}
    </div>
  )
}

/** 边干边问的那条「你」：把「题面：回答」拆开显示。near = 题就在上一行。 */
export function replyRows(text: string, titles: string[], near: boolean): Array<{ 题?: string; 答: string }> {
  const split = splitReplies(text, titles)
  if (titles.length === 1) return [{ ...(near ? {} : { 题: titles[0]! }), 答: split?.[0]!.答 ?? text }]
  return split ?? [{ 答: text }]
}

export function cardRows(qs: Array<{ id: string; 标题: string; 问题: string; 保密?: boolean }>, answers: Record<string, string>): Array<{ 题?: string; 答: string }> {
  return qs.map((q) => ({ ...(qs.length > 1 ? { 题: q.问题 || q.标题 } : {}), 答: answers[q.id] === undefined ? '' : q.保密 ? SECRET_SHOWN : answers[q.id]! }))
}
