import { choiceState } from '../shared/choice'
import { filesNote, repliesText, replyText, type AskReply } from '../shared/ask'
import type { CardAnswer, LogEntry } from '../shared/types'
import type { AskAnswer, AskQuestion } from './brains/types'
import { MASK } from './conversation/redact'

/**
 * 只做一次的事，出错先收着。大脑一收下你的回答就得当场记（run），晚一拍它紧跟着说的话会排到你前面、你的回答就离开了那道题；
 * 大脑没当场报的，get 时补做。出的错由 get 抛给该处理的人，不丢进大脑读输出的那条路里。
 */
export function atOnce<T>(work: () => T): { run: () => void; get: () => T } {
  let done: { value: T } | { err: unknown } | undefined
  const run = () => {
    if (done) return
    try {
      done = { value: work() }
    } catch (err) {
      done = { err }
    }
  }
  return {
    run,
    get: () => {
      run()
      if ('err' in done!) throw done.err
      return done!.value
    }
  }
}

function readReply(raw: unknown, options: string[]): AskReply {
  const r = (typeof raw === 'string' ? { 选: [raw], 写: '' } : raw ?? {}) as Partial<Record<keyof AskReply, unknown>>
  const 选 = Array.isArray(r.选) ? r.选 : []
  if (选.length > 1 || 选.some((s) => typeof s !== 'string' || !options.includes(s))) throw new Error('选项不对')
  if (选.some((s) => String(s).includes(MASK))) throw new Error('这个选项里有打码的内容，没法替你发；直接打字说明你要哪个')
  const 件 = r.件 ?? 0
  if (typeof 件 !== 'number' || !Number.isInteger(件) || 件 < 0) throw new Error('附件和题对不上，重新打开这段对话再答')
  return { 选: 选 as string[], 写: typeof r.写 === 'string' ? r.写 : '', 件 }
}

/**
 * 核对你对这条提问的回答，写成要发回去的那句话。
 * 同一段会话、只有这一条没答的：只发回答；否则带题面，免得答错题或答到新开的一段。
 */
export function readPick(entries: LogEntry[], 序号: number, answers: unknown, sessionId: string | undefined, files: number): { q: LogEntry; titles: string[]; text: string } {
  const q = entries.find((e) => e.序号 === 序号)
  if (!q || q.类 !== '员工' || !Array.isArray(q.选择) || !q.选择.length) throw new Error('这条提问已经找不到了')
  const state = choiceState(entries)
  if (state.answered.has(序号)) throw new Error('这道题已经答过了')
  if (state.stale.has(序号)) throw new Error('这条提问已经过去了')
  if (!Array.isArray(answers) || answers.length !== q.选择.length) throw new Error('题数对不上，重新打开这段对话再答')
  const replies = q.选择.map((c, i) => readReply(answers[i], c.选项)), texts = replies.map(replyText)
  if (replies.reduce((n, r) => n + r.件!, 0) !== files) throw new Error('附件和题对不上，重新打开这段对话再答')
  if (!files && !texts.some(Boolean)) throw new Error('还没选，也没写')
  const titles = q.选择.map((c) => c.标题)
  const same = !!sessionId && sessionId === q.会话
  const only = state.unanswered.length === 1 && state.unanswered[0] === 序号
  if (texts.length === 1 && same && only) return { q, titles, text: texts[0]! }
  let at = 0
  const full = texts.map((t, i) => {
    const note = filesNote(at, replies[i]!.件!)
    at += replies[i]!.件!
    return t && note ? `${t}\n${note}` : t || note // 只放了图也算答了
  })
  return { q, titles, text: repliesText(titles, full) }
}

/**
 * 核对你在卡上点的，写成交给大脑的回答。选项按第几个传回来、在这里还原成它原来的字：窗口上看到的可能打过码，不能拿去当答案。
 * shown：这个选项在窗口上显示成什么样。
 */
export function readCard(raw: unknown, questions: AskQuestion[] | undefined, shown: (text: string) => string): AskAnswer {
  const a = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<'允许' | '回答', unknown>>
  if (typeof a.允许 === 'boolean') return { 允许: a.允许 }
  if (!a.回答 || typeof a.回答 !== 'object') throw new Error('回答不对')
  const out: Record<string, string> = {}
  for (const [id, v] of Object.entries(a.回答 as Extract<CardAnswer, { 回答: unknown }>['回答'])) {
    let text = v
    if (text && typeof text === 'object') {
      const q = questions?.find((x) => x.id === id), 选 = Array.isArray(text.选) ? text.选 : []
      if (!q || (选.length > 1 && !q.多选) || 选.some((n) => !Number.isInteger(n) || q.选项[n] === undefined)) throw new Error('选项不对')
      const labels = 选.map((n) => q.选项[n]!)
      if (labels.some((l) => q.选项.some((o) => o !== l && shown(o) === shown(l)))) throw new Error('有两个选项打码后分不清，直接打字说明你要哪个')
      text = replyText({ 选: labels, 写: typeof text.写 === 'string' ? text.写 : '' })
    }
    if (typeof text === 'string' && text.trim()) out[id] = text.slice(0, 2000)
  }
  return { 回答: out }
}
