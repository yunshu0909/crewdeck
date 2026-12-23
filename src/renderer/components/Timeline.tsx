import { PageReview } from './LongPage'
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { BRAIN_NAMES } from '../../shared/types'
import { resetSuffix } from '../../shared/chatQuota'
import type { CardAnswer, EmployeeDetail, EmployeeSummary, LogEntry, MessageChoice, SelfWork, WaitView } from '../../shared/types'
import { selfChecking, selfLive } from './selfWork'
import { providerTag } from './BrainBadge'
import { Avatar } from './Avatar'
import { ApprovalCard, type CardContent } from './ApprovalCard'
import { LinkOwner, Markdown } from './Markdown'
import { SentAttachments } from './Attachments'
import { bareCommand, DeliveryCards, ErrorBlock, realSteps, ResumeButton, StepsLine, Typing } from './Cards'
export { bareCommand } from './Cards'
import { friendlyBrainError, turnOutcome, withoutProgressLines, type TurnOutcome } from '../../shared/outcome'
import { choiceState, withoutChoiceLines } from '../../shared/choice'

// 对话一律当文字显示：React 只插文字，不插网页代码。员工的话按 Markdown 拆成元素排版（也不插网页代码）。

const asText = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v, null, 2))

/** 旧记录里例行任务没跑成的小字：原因那段也照写锁翻成人话（前缀不动）。 */
const shownMark = (text: string): string => {
  const m = /^(例行任务「.*?」没跑成[:：]\s*)(.+)$/s.exec(text)
  return m ? `${m[1]}${friendlyBrainError(m[2]!.trim())}` : text
}

/** 跑了多久：「45 秒」「3 分钟」「1 小时 5 分」。 */
export function since(ms: number): string {
  const s = Math.floor(ms / 1000)
  if (s < 60) return `${s} 秒`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} 分钟`
  return `${Math.floor(m / 60)} 小时 ${m % 60} 分`
}

export function time(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  const today = new Date().toDateString() === d.toDateString()
  return `${today ? '' : `${p(d.getMonth() + 1)}-${p(d.getDate())} `}${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 居中那行时间（设计规范 12 节）：「今天 15:02」「昨天 9:00」「11-27 23:41」。 */
export function stamp(iso: string, now = new Date()): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  const hm = `${d.getHours()}:${p(d.getMinutes())}`
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((day(now) - day(d)) / 86400000)
  if (diff === 0) return `今天 ${hm}`
  if (diff === 1) return `昨天 ${hm}`
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${hm}`
}

/** 两条之间隔这么久，中间出一行居中的时间。 */
const GAP_MS = 10 * 60 * 1000

/** 一条记录在对话里排在哪：我说的（右边）、员工那边的（话、过程、卡）、居中小字、不显示。 */
type Side = 'me' | 'side' | 'center' | 'none'
function sideOf(e: LogEntry): Side {
  switch (e.类) {
    case '你':
      return 'me'
    case '员工':
    case '过程':
      return 'side'
    case '确认':
      return (e.内容 as { 状态?: string })?.状态 === '等你' ? 'side' : 'none'
    case '标记':
      // 答题和重试的送达确认不单独占一行
      return e.内容 === '开始' || e.内容 === '结束' || (typeof e.内容 === 'string' && /^(?:答了题|重试已送达) #\d+$/.test(e.内容)) ? 'none' : 'center'
    default:
      return 'center'
  }
}

interface StepContent {
  种类?: string
  标题?: string
  结果?: string
  输出?: string
  文件?: string[]
}

const STEP_VERB: Record<string, string> = { 命令: '跑命令', 读文件: '读文件', 改文件: '改文件', 进度: '进度', 其他: '做了' }
const DONE_VERB: Record<string, string> = { 命令: '刚跑完命令', 读文件: '刚读完文件', 改文件: '刚改完文件', 其他: '刚做完' }

const CARD_END: Record<string, string> = { 你允许了: '你允许了这一次', 你拒绝了: '你拒绝了', 你回答了: '你回答了', 作废: '已作废' }

function Row(props: {
  e: LogEntry
  name: string
  cards: Map<string, { 状态: string; 原因?: string; 回答?: Record<string, string>; 时间: string }>
  pending: Set<string>
  answered: Record<string, string>
  onAnswer: (card: string, a: CardAnswer) => Promise<void>
  onHandoff?: (file: string) => void
}) {
  const { e, name } = props
  switch (e.类) {
    case '你':
      return (
        <div className="me" data-seq={e.序号}>
          {e.例行任务 && (
            <div className="rt-tag" data-routine-tag>
              例行任务{e.例行任务.补跑 ? ' · 补跑' : ''}
            </div>
          )}
          <SentAttachments e={e} />
          {asText(e.内容) && <span>{asText(e.内容)}</span>}
        </div>
      )
    case '员工':
      return (
        <div className="say md" data-seq={e.序号}>
          {typeof e.内容 === 'string' ? <Markdown text={e.内容} /> : asText(e.内容)}
        </div>
      )
    case '记住':
      return <div className="mem marker" data-seq={e.序号}>记住了：{asText(e.内容)}</div>
    case '确认': {
      const c = e.内容 as CardContent & { 状态?: string }
      if (c.状态 !== '等你') return null // 结果并到卡片那一行
      const end = props.cards.get(c.卡)
      if (end && end.状态 !== '等你') {
        const label = CARD_END[end.状态] ?? end.状态
        return (
          <div className={`card-done ${end.状态 === '你拒绝了' ? 'bad-text' : end.状态 === '作废' ? 'muted' : ''}`} data-card-done={c.卡} data-seq={e.序号}>
            {label}：{c.命令 ?? c.文件?.map((f) => f.路径).join('、') ?? c.问题?.[0]?.问题 ?? '看不清的请求'}
            {c.目录 ? `（在 ${c.目录}）` : ''}
            {end.原因 ? `（${end.原因}）` : ''}
            {end.回答 ? `：${Object.values(end.回答).join('、')}` : ''} · {time(end.时间)}
          </div>
        )
      }
      if (props.answered[c.卡])
        return (
          <div className="card-done" data-card-done={c.卡} data-seq={e.序号}>
            {CARD_END[props.answered[c.卡]!] ?? props.answered[c.卡]}：{c.命令 ?? c.文件?.map((f) => f.路径).join('、') ?? '这张卡'}（记录暂时没写进去，下次打开补记）
          </div>
        )
      if (!props.pending.has(c.卡))
        return (
          <div className="card-done muted" data-card-done={c.卡} data-seq={e.序号}>
            已作废：{c.命令 ?? '这张卡'}（大脑那边已经不等了）
          </div>
        )
      return <ApprovalCard seq={e.序号} c={c} who={name} time={time(e.时间)} onAnswer={(a) => props.onAnswer(c.卡, a)} />
    }
    case '标记':
      if (e.内容 === '开始' || e.内容 === '结束') return null
      if (e.内容 === '被打断')
        return (
          <div className="marker cut" data-seq={e.序号}>
            这一轮被打断了（{time(e.时间)}），没有自动接着做
          </div>
        )
      {
        // 「换成了 X · 交接要点：交接/0002-….md」「…新开了一段 · 交接要点：交接/….md」：点开看交接要点，不露路径
        const m = typeof e.内容 === 'string' ? /^(.*?)\s*·\s*交接要点[:：]\s*交接\/(\d{4}-[^/\\]+\.md)$/.exec(e.内容) : null
        if (m && props.onHandoff && m[1]!.startsWith('换成了 ')) {
          const [name] = m[1]!.split(' · ')
          // 保留旧记录当时未送达的事实。原来记录的件数、模型等细节可悬停查看。
          const note = m[1]!.includes('第三方未收到交接') ? '这次交接仅保存在本机'
            : m[1]!.includes('这次用的是简版交接') ? '这次用的是简版交接' : '手上的事已经交接'
          return (
            <div className="marker handoff-card" data-seq={e.序号} title={m[1]}>
              <button type="button" className="link" aria-label="查看交接要点" onClick={() => props.onHandoff!(m[2]!)}>
                {name} · {note} ›
              </button>
            </div>
          )
        }
        if (m && props.onHandoff)
          return (
            <div className="marker" data-seq={e.序号}>
              <button type="button" className="link" onClick={() => props.onHandoff!(m[2]!)}>
                {m[1]} · 交接要点
              </button>
            </div>
          )
      }
      return <div className="marker" data-seq={e.序号}>{shownMark(asText(e.内容))}</div>
    default:
      return (
        <div className="marker" data-seq={e.序号}>
          （这一条记录这版不认识）{asText(e.内容)}
        </div>
      )
  }
}

export interface LiveView {
  /** 尚在连接，收到「你」的正式记录或回到空闲即撤下。 */
  发送预览?: string
  唤醒中?: boolean
  连接供应商?: string
  /** #118：新建会话时等大脑的真实步骤（只剩「在想」时没有）。 */
  等待?: WaitView
  text: string
  /** 正在跑的步骤；第：这一轮里它是第几步。 */
  steps: Array<{ itemId: string; 种类: string; 标题: string; 最后一行: string; 开始?: number; 第?: number }>
  /** 这一轮已经开始了几步（侧栏「第 N 步」）。 */
  n?: number
  /** 这一轮员工最近写的「进度：」那句，和写它的时候已经开始了几步（之后又开始了新的一步，这句就旧了）。 */
  进度?: string
  进度在第?: number
  /** 最近做完的一步：两步之间没在跑、也没写新「进度：」时，用它说清刚才干完什么。 */
  last?: { 种类: string; 标题: string; 结束: number; 结果?: string; 第?: number }
}

/** 干活那一行拆成「在干什么」和「第几步、多久」：侧栏把后半截留成不省略的，命令太长只省略前半截。 */
export interface DoingParts {
  what: string
  tail: string
  /** 侧栏用的短状态词（跑完、没跑成…）；不写就是「正在干活」。 */
  st?: string
}

const failedResult = (r: string) => /失败|没做成|出错/.test(r)
const skippedResult = (r: string) => /^(没做|.*拒绝|.*作废)/.test(r)

function doneLabel(种类: string, 结果?: string): string {
  const r = 结果 ?? ''
  if (种类 === '命令') return failedResult(r) ? '命令没做成' : skippedResult(r) ? '没跑命令' : /打断/.test(r) ? '命令没跑完' : '刚跑完命令'
  if (种类 === '读文件') return failedResult(r) ? '读文件没做成' : skippedResult(r) ? '没读文件' : /打断/.test(r) ? '文件没读完' : '刚读完文件'
  if (种类 === '改文件') return failedResult(r) ? '改文件没做成' : skippedResult(r) ? '没改文件' : /打断/.test(r) ? '文件没改完' : '刚改完文件'
  return failedResult(r) ? '没做成' : skippedResult(r) ? '没做' : /打断/.test(r) ? '没做完' : '刚做完'
}

function shortLabel(种类: string, 结果?: string): string {
  const r = 结果 ?? ''
  if (种类 === '命令') return failedResult(r) ? '没跑成' : skippedResult(r) ? '没跑' : '跑完'
  if (种类 === '读文件') return failedResult(r) ? '没读成' : skippedResult(r) ? '没读' : '读完'
  if (种类 === '改文件') return failedResult(r) ? '没改成' : skippedResult(r) ? '没改' : '改完'
  return failedResult(r) ? '没做成' : skippedResult(r) ? '没做' : '做完'
}

/**
 * 侧栏「正在干活」后面那句：以正在跑的那一步为准——这一步开始之后员工写了「进度：」就用那句，
 * 不然用这一步本身（「跑命令 npm test」）；后面跟「第 N 步」。没在跑时用刚做完的一步补空档
 * （「刚跑完命令 npm test · 第 66 步（已经 8 秒）」）。还没开始做事写「在想」。
 */
export function doingParts(l: LiveView | undefined, now = Date.now(), side = false): DoingParts {
  if (l?.连接供应商) return { what: `正在连接 ${l.连接供应商}…`, tail: '' }
  const n = l?.n ?? 0
  const step = l?.steps.at(-1)
  // 「进度：」写完以后没再开始新的一步，才算说的是眼下这件事
  const fresh = l?.进度 && (l.进度在第 ?? 0) >= n ? l.进度 : undefined
  if (fresh) return side ? { st: '正在干活', what: fresh, tail: n ? `第 ${n} 步` : '' } : { what: fresh, tail: n ? `第 ${n} 步` : '' }
  if (step) {
    const at = step.第 ?? n
    const target = step.种类 === '命令' ? bareCommand(step.标题) : step.标题
    if (side) return { st: '正在干活', what: target, tail: at ? `第 ${at} 步` : '' }
    return { what: `${STEP_VERB[step.种类] ?? '做'} ${target}`, tail: at ? `第 ${at} 步` : '' }
  }
  const last = l?.last
  if (last) {
    const at = last.第 ?? n
    const ago = now - last.结束
    const target = last.种类 === '命令' ? bareCommand(last.标题) : last.标题
    if (side) {
      return { st: shortLabel(last.种类, last.结果), what: target, tail: `${at ? `第 ${at} 步` : ''}${ago >= 1000 ? ` · ${since(ago)}` : ''}` }
    }
    return { what: `${doneLabel(last.种类, last.结果)} ${target}`, tail: `${at ? `第 ${at} 步` : ''}${ago >= 1000 ? `（已经 ${since(ago)}）` : ''}` }
  }
  if (l?.等待?.开会话中 && !l.等待.步骤.length && !l.text) return { what: '正在干活', tail: '' }
  if (l?.等待 && !l.text) return { what: l.等待.步骤[l.等待.到] ?? '在想', tail: '' }
  if (l?.唤醒中 && !l.text) return { what: '正在叫醒大脑', tail: '' }
  if (!n) return side ? { st: '正在干活', what: '在想', tail: '' } : { what: '在想', tail: '' }
  return side ? { st: '正在干活', what: '', tail: `第 ${n} 步` } : { what: '', tail: `第 ${n} 步` }
}

export function doingLine(l: LiveView | undefined, now = Date.now()): string {
  const p = doingParts(l, now)
  return p.what ? `${p.what}${p.tail ? ` · ${p.tail}` : ''}` : p.tail
}

/** 对话里一轮：从「开始」到「结束 / 被打断」（截里没有「开始」的从截的开头算）；e 是 -1 表示还没结束。 */
interface Turn {
  s: number
  e: number
  steps: LogEntry[]
  outcome?: TurnOutcome
}

// 旧记录及没有额度卡的接头仍可能在报错里给过恢复时间。
function errorReset(reason: string) {
  const time = /^额度用完了，(?:约 )?((?:\d{4}-\d{2}-\d{2} )?\d{1,2}:\d{2}) (?:恢复|刷新)/.exec(reason)
  return time ? ' · ' + time[1] + ' 刷新' : ''
}

const ERROR_MARK = /^(这一轮没做成[:：]|大脑没接上[:：]|大脑报错[:：]|停不下来，关掉了大脑$|被打断$|.*退出了$)/

/** 把对话切成一轮一轮（只认标记，不看内容）。 */
function turnsOf(entries: LogEntry[]): { turns: Turn[]; at: Map<number, Turn> } {
  const turns: Turn[] = []
  const at = new Map<number, Turn>()
  let cur: Turn | undefined
  entries.forEach((e, i) => {
    const mark = e.类 === '标记' ? e.内容 : undefined
    if (mark === '开始') {
      cur = { s: i, e: -1, steps: [] }
      turns.push(cur)
      at.set(i, cur)
      return
    }
    if ((mark === '结束' || mark === '被打断') && !cur) {
      // 大脑自己中断：先「被打断」再「结束」，「结束」也算上一轮的
      const last = turns.at(-1)
      if (mark === '结束' && last && last.e === i - 1 && entries[i - 1]?.内容 === '被打断') {
        last.e = i
        at.set(i, last)
        return
      }
      // 截里没有这一轮的「开始」（长的一轮被 200 条切开）：从截的开头算到这里
      if (!last) {
        const t: Turn = { s: -1, e: i, steps: entries.slice(0, i).filter((x) => x.类 === '过程'), outcome: turnOutcome(entries.slice(0, i + 1)) }
        turns.push(t)
        for (let j = 0; j <= i; j++) at.set(j, t)
      }
      return
    }
    if (!cur && e.类 === '过程') {
      // 截里没有这一轮的「开始」
      cur = { s: -1, e: -1, steps: [] }
      turns.push(cur)
    }
    if (!cur) return
    at.set(i, cur)
    if (e.类 === '过程') cur.steps.push(e)
    if (mark === '结束' || mark === '被打断') {
      cur.e = i
      cur.outcome = turnOutcome(entries.slice(Math.max(cur.s, 0), i + 1))
      cur = undefined
    }
  })
  for (const t of turns) if (t.e >= 0 && !t.outcome) t.outcome = turnOutcome(entries.slice(Math.max(t.s, 0), t.e + 1))
  return { turns, at }
}

interface Segment {
  steps: LogEntry[]
  /** 这一段挂在哪条员工话后面（序号）；第一段挂在这一轮开始处，是 -1。 */
  after: number
}

/** 把一轮的过程按“真正显示出来的员工话”切成段：话之前的步骤归上一段，话之后的归下一段。 */
function segmentsOf(turn: Turn, entries: LogEntry[], visible: Set<number>, end: number, live: boolean): Segment[] {
  const segments: Segment[] = [{ steps: [], after: -1 }]
  const start = turn.s >= 0 ? turn.s : 0
  for (let i = start; i < end; i++) {
    const e = entries[i]
    if (!e) continue
    if (e.类 === '员工' && visible.has(e.序号)) segments.push({ steps: [], after: e.序号 })
    if (e.类 === '过程') segments.at(-1)!.steps.push(e)
  }
  // 正在流式显示、还没归档的员工话也算一条封口：它前面的步骤已经可以出摘要了
  if (live) segments.push({ steps: [], after: -2 })
  return segments
}

interface StepLine {
  steps: LogEntry[]
  用时?: number
  after: number
}

/**
 * 一轮要出的灰字行：每段一行，挂在上一段话（或这一轮开头）后面；只有「进度」的段不出。
 * 还在干的最后一轮只出已经被后一句员工话（含正在流式显示的）封口的段。
 * 总用时挂在这一轮最后一条真出了的行上；缺「结束」标的历史轮次不出用时。
 */
function linesOf(turn: Turn, entries: LogEntry[], visible: Set<number>, opts: { end: number; open: boolean; live: boolean }): StepLine[] {
  const segments = segmentsOf(turn, entries, visible, opts.end, opts.live)
  const usable = opts.open ? segments.slice(0, -1) : segments
  const shown = usable.filter((s) => realSteps(s.steps).length > 0)
  if (!shown.length) return []
  const ms = turn.s >= 0 && turn.e >= 0 ? new Date(entries[turn.e]!.时间).getTime() - new Date(entries[turn.s]!.时间).getTime() : NaN
  return shown.map((s, i) => ({ steps: s.steps, after: s.after, ...(i === shown.length - 1 && Number.isFinite(ms) ? { 用时: ms } : {}) }))
}

/** 重读详情（只有最后 200 条）：已经往上翻出来的更早内容接在前面，不丢。 */
export function keepEarlier(old: EmployeeDetail | undefined, d: EmployeeDetail): EmployeeDetail {
  if (!old || old.概要.id !== d.概要.id || !old.对话.length || !d.对话.length) return d
  const first = d.对话[0]!.序号
  const earlier = old.对话.filter((e) => e.序号 < first)
  return earlier.length ? { ...d, 对话: [...earlier, ...d.对话], 还有更早: old.还有更早 ?? false } : d
}

/** 大脑正式问、只有一道题、给了选项、不保密的：出成一句话 + 一排选项按钮（设计规范 7.2「它问我」）。 */
export function isChoice(c: CardContent): boolean {
  const qs = c.问题 ?? []
  return c.种类 === '选择题' && qs.length === 1 && !qs[0]!.保密 && qs[0]!.选项.length > 0
}

function Choice(props: { seq: number; c: CardContent; onAnswer: (a: CardAnswer) => Promise<void> }) {
  const q = props.c.问题![0]!
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string>()
  return (
    <>
      <div className="say" data-seq={props.seq}>{q.问题 || q.标题}</div>
      <div className="opts card-ask choice" role="group" aria-label="它问你" data-card={props.c.卡}>
        {q.选项.map((o, i) => (
          <button
            type="button"
            key={o}
            className="btn"
            disabled={busy}
            title={q.说明?.[i] || undefined}
            onClick={() => {
              setBusy(true)
              setErr(undefined)
              props.onAnswer({ 回答: { [q.id]: o } }).catch((e) => {
                setErr(String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
                setBusy(false)
              })
            }}
          >
            {o}
          </button>
        ))}
        {q.可自填 && <span className="note">也可以直接在下面打字回答</span>}
        {err && <span className="bad-text">{err}</span>}
      </div>
    </>
  )
}

/** 回话里带的选择题：原话下面一排按钮。单题点一下直接发；多题选全再发。 */
function MessageChoices(props: {
  choices: MessageChoice[]
  /** 原话里没有题面（或不止一题）时，在按钮上方把题面写出来。 */
  showTitle: boolean
  disabled: boolean
  /** 上一次点失败的原因（按钮因为「你」那一句先收起、又回来时，这条原因还在）。 */
  error?: string
  onPick: (answers: string[]) => Promise<void>
}) {
  const [picks, setPicks] = useState<Record<number, string>>({})
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string>()
  const only = props.choices.length === 1
  const all = props.choices.every((_, i) => (picks[i] ?? '').trim())
  const go = async (answers: string[]) => {
    if (busy || props.disabled) return
    setBusy(true)
    setErr(undefined)
    try {
      await props.onPick(answers)
    } catch (e) {
      setErr(String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
      setBusy(false)
    }
  }
  return (
    <div className="msg-choice" data-choice={props.choices.map((q) => q.标题).join('|')} role="group" aria-label="它问你">
      {props.choices.map((q, i) => (
        <div key={`${q.标题}-${i}`} className="choice-q">
          {(props.showTitle || props.choices.length > 1) && q.标题 && <div className="choice-t">{q.标题}</div>}
          <div className="opts">
            {q.选项.map((o) => (
              <button
                type="button"
                key={o}
                className={`btn${picks[i] === o ? ' on' : ''}`}
                disabled={busy || props.disabled}
                onClick={() => {
                  if (only) void go([o])
                  else setPicks((p) => ({ ...p, [i]: o }))
                }}
              >
                {o}
              </button>
            ))}
          </div>
        </div>
      ))}
      {!only && (
        <div className="opts">
          <button type="button" className="btn" disabled={busy || props.disabled || !all} onClick={() => void go(props.choices.map((_, i) => picks[i]!))}>
            发送回答
          </button>
        </div>
      )}
      {props.disabled && <span className="note">它还在干活，等这一轮做完再选</span>}
      {(err ?? props.error) && <span className="bad-text">{err ?? props.error}</span>}
    </div>
  )
}

export function Timeline(props: {
  detail: EmployeeDetail
  /** 侧栏里的这位员工（头像用：外形、头像图）。 */
  face?: EmployeeSummary
  pending: string[]
  answered?: Record<string, string>
  /** 点「换成了…」「新开了一段…」那行：看那份交接要点。 */
  onHandoff?: (file: string) => void
  live?: LiveView
  /** 这会儿在干活（这一轮的过程先不收成一行，最下面出「正在干」的小块）。 */
  working?: boolean
  /** 写死的一句（「在看后台的活」），或后台活交回后员工自己那一轮在干什么（#139）。 */
  busyText?: string | SelfWork
  onAnswer: (card: string, a: CardAnswer) => Promise<void>
  /** 点回话里的选择题：序号是那条回话，answers 是每题选的选项。 */
  onPick?: (序号: number, answers: string[]) => Promise<void>
  /** 点交付卡的「打开」。 */
  onOpen?: (href: string) => void
  /** 「看原始记录」。 */
  onRaw?: (steps: LogEntry[]) => void
  /** 「接着做」（只给最后一轮出错停住的）。 */
  onResume?: () => Promise<void>
  /** 没发出去时「重试」最后一句（只给最后一轮出错停住的）。 */
  onRetry?: () => Promise<void>
  /** 你在对话里做了一件事（发一句、回答、接着做、重试）就加一：聊天区回到最底下、接着跟。 */
  jump?: number
  notice?: { seq: number }
  /** 写锁时「换大脑」：打开大脑面板（只给最后一轮出错停住的）。 */
  onSwitchBrain?: () => void
  /** 往上翻到顶：再往前取一段。 */
  onOlder?: () => Promise<void>
  /** 总管对话里的卡（起草的、已入职的）：按时间排进对话；时间是空的排最后。 */
  extras?: Array<{ key: string; 时间?: string; node: ReactNode }>
  /** 排在最后的系统卡（设定被改了、设置有问题、大脑没登录）。 */
  tail?: ReactNode
}) {
  // 正在跑的步骤、或两步之间只有刚做完的一步时，每 5 秒刷一次「已经多久」
  // （送审这类一跑十几分钟的，看得到它还在跑；两步之间也看得到离上一步过了多久）
  const [now, setNow] = useState(Date.now())
  const [pickErrors, setPickErrors] = useState<Record<number, string>>({})
  // #139 后台活交回后那一轮：满 20 秒、开始做事了，就拿员工这一轮的步骤当「正在干」那行，写法和普通一轮一样
  const busy = props.busyText
  const selfLiveView = typeof busy === 'object' ? selfLive(busy) : undefined
  const shown = typeof busy === 'object' ? selfLiveView : props.live
  const running = shown?.steps.length ?? 0
  const ticking = running > 0 || (!!props.working && (!!shown?.last || !!props.live?.等待))
  // 正在跑时 5 秒够用；两步之间只有刚做完的一步时每秒看一下，短空档也说得出「已经 N 秒」
  const period = running > 0 ? 5000 : 1000
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), period)
    return () => clearInterval(t)
  }, [ticking, period, shown?.last?.结束])
  const { detail } = props
  const box = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  // 跟着底部：你在最底下时，底下变长（新消息、流出来的字、「正在干」那行、图片晚到）就跟着滚到底。
  // 你往上翻了（哪怕一点点）、或点开了一份过程清单，就不动；滑回最底下（差 40px 以内）再接着跟。
  // 换了员工、你自己做了一件事（发一句、回答、接着做、重试：props.jump 加一），不管翻到哪都回到最底下。
  const follow = useRef(true)
  const lastTop = useRef(0) // 上一次看到的滚动位置：比它靠上又不在底，就是你往上翻了（滚动事件可能还没发出来）
  const loading = useRef(false)
  const keep = useRef<number | undefined>(undefined)
  const gapOf = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight
  const toBottom = () => {
    const el = box.current
    if (!el || !follow.current || keep.current !== undefined) return
    if (el.scrollTop < lastTop.current - 0.5 && gapOf(el) > 2) {
      follow.current = false
      return
    }
    el.scrollTop = el.scrollHeight
    lastTop.current = el.scrollTop
  }
  const backToBottom = () => {
    follow.current = true
    lastTop.current = 0
    keep.current = undefined // 正在往前取旧话也不再恢复旧位置：你后来的操作优先
  }
  const empId = detail.概要.id
  const seen = useRef<{ id: string; jump: number } | undefined>(undefined)
  useLayoutEffect(() => {
    const prev = seen.current
    const now = { id: empId, jump: props.jump ?? 0 }
    seen.current = now
    if (!prev || prev.id !== now.id || prev.jump !== now.jump) backToBottom()
  }, [empId, props.jump])
  // 往上翻：滚到顶就往前取一段，载进来以后看着的那一条不跳
  const firstSeq = detail.对话[0]?.序号
  useLayoutEffect(() => {
    const el = box.current
    if (el && keep.current !== undefined) {
      el.scrollTop = el.scrollHeight - keep.current
      lastTop.current = el.scrollTop
      keep.current = undefined
    }
  }, [firstSeq])
  const scrolledNotice = useRef<typeof props.notice>(undefined)
  useLayoutEffect(() => {
    const target = props.notice
    if (!target || target === scrolledNotice.current) return
    const row = box.current?.querySelector<HTMLElement>(`[data-seq="${target.seq}"]`)
    if (!row) return
    scrolledNotice.current = target
    follow.current = false
    keep.current = undefined
    row.scrollIntoView({ block: 'center' })
    lastTop.current = box.current!.scrollTop
    row.classList.add('notice-target')
    row.addEventListener('animationend', () => row.classList.remove('notice-target'), { once: true })
  })
  // 每次画到屏幕之前：跟着就滚到底
  useLayoutEffect(toBottom)
  // 不经过重画的变长（图片加载完、字体晚到）和聊天区自己变矮（输入框变高）：跟着就滚到底。
  // 你点开一份过程清单是要从头读：先不跟，免得清单撑高时把你点的那行推上去
  useEffect(() => {
    const el = box.current
    const body = inner.current
    if (!el || !body) return
    // 点下去那一刻就停（展开后的「toggle」事件比撑高晚一步，等它就已经被拽走了）；键盘回车、空格也是点
    const onClick = (ev: Event) => {
      const head = ev.target instanceof Element ? ev.target.closest('summary') : null
      const box_ = head?.parentElement
      if (!(box_ instanceof HTMLDetailsElement)) return
      if (!box_.open) follow.current = false
      else
        // 收起：收完以后又在最底下，就接着跟（贴底时收起不一定发滚动事件）
        requestAnimationFrame(() => {
          if (gapOf(el) > 40) return
          follow.current = true
          lastTop.current = el.scrollTop
          toBottom()
        })
    }
    el.addEventListener('click', onClick, true)
    // 滚轮、触控板往上推：不管推了多少，马上不跟（轻推的位移可能小到被下一次刷新抵消）
    const onWheel = (ev: WheelEvent) => {
      if (ev.deltaY < 0 && el.scrollHeight > el.clientHeight) follow.current = false
    }
    el.addEventListener('wheel', onWheel, { passive: true })
    const ro = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => toBottom())
    ro?.observe(el)
    ro?.observe(body)
    return () => {
      el.removeEventListener('click', onClick, true)
      el.removeEventListener('wheel', onWheel)
      ro?.disconnect()
    }
    // toBottom 只读 ref，挂一次就行
  }, [])
  const older = () => {
    const el = box.current
    if (!el || loading.current || !props.onOlder) return
    follow.current = false // 你是要往上看
    loading.current = true
    keep.current = el.scrollHeight - el.scrollTop
    props.onOlder().finally(() => (loading.current = false))
  }
  const onScroll = () => {
    const el = box.current
    if (!el) return
    const gap = gapOf(el)
    if (el.scrollTop < lastTop.current - 0.5 && gap > 2) follow.current = false // 往上翻了（哪怕 1px，触控板慢慢挪也算）
    else if (el.scrollTop >= lastTop.current - 0.5 && gap <= 40) {
      // 往下滑回最底下：接着跟；还在等的旧话不再恢复旧位置（往上推的那一下不算回来）
      follow.current = true
      keep.current = undefined
    }
    lastTop.current = el.scrollTop
    if (el.scrollTop > 80 || !detail.还有更早) return
    older()
  }
  const cards = new Map<string, { 状态: string; 原因?: string; 回答?: Record<string, string>; 时间: string }>()
  for (const e of detail.对话) {
    if (e.类 !== '确认') continue
    const c = e.内容 as { 卡?: string; 状态?: string; 原因?: string; 回答?: Record<string, string> }
    if (c.卡 && c.状态) cards.set(c.卡, { 状态: c.状态, ...(c.原因 ? { 原因: c.原因 } : {}), ...(c.回答 ? { 回答: c.回答 } : {}), 时间: e.时间 })
  }
  const pending = new Set(props.pending)
  const choices = choiceState(detail.对话)
  const first = detail.我是谁.split(/\n\s*\n/)[0]?.trim()
  const name = detail.概要.名字
  const face = props.face ?? detail.概要
  const { turns, at } = turnsOf(detail.对话)
  const lastTurn = turns.at(-1)
  // 正在说、还没归档的字也算员工话；它前面的步骤先出摘要。只有「进度：」的流式字不算话
  const liveRaw = props.live?.text ?? ''
  const liveText = withoutProgressLines(liveRaw, props.live?.进度 ?? null)
  const liveSay = !!props.working && liveRaw.split('\n').some((l) => l.trim() && !/^\s*进度[:：]/.test(l))
  // 真正显示出来的员工话：正文为空（只写了「进度：」）的不算，不当段边界
  const visible = new Set<number>()
  const shownBody = new Map<number, string>()
  for (const e of detail.对话) {
    if (e.类 !== '员工') continue
    if (typeof e.内容 !== 'string') {
      visible.add(e.序号)
      continue
    }
    const showChoice = !!e.选择?.length && !!props.onPick && !choices.answered.has(e.序号) && !choices.stale.has(e.序号)
    const body = withoutProgressLines(showChoice ? withoutChoiceLines(e.内容, e.选择!) : e.内容)
    if (body.trim()) {
      visible.add(e.序号)
      shownBody.set(e.序号, body)
    }
  }
  const startLine = new Map<Turn, StepLine>()
  const afterLine = new Map<number, StepLine>()
  for (let k = 0; k < turns.length; k++) {
    const t = turns[k]!
    const next = turns[k + 1]
    // 上一轮缺「结束」时，下一轮「开始」就是它的边界；有后续轮次的不算还在干
    const end = t.e >= 0 ? t.e : next && next.s >= 0 ? next.s : detail.对话.length
    const open = t.e < 0 && k === turns.length - 1
    for (const line of linesOf(t, detail.对话, visible, { end, open, live: open && liveSay })) {
      if (line.after < 0) startLine.set(t, line)
      else afterLine.set(line.after, line)
    }
  }
  // 员工连着说的一串（话、过程、卡）最前面一行「小头像 + 名字」；我插了话、居中小字、时间之后它再说，再出一行
  const who = (key: string) => (
    <div className="who" key={key}>
      <Avatar e={face} size="sm" />
      {name}
    </div>
  )
  const rows: ReactElement[] = []
  let prev: Side = 'none'
  let prevTime: number | undefined
  const put = (side: Side, key: string, node: ReactElement, iso?: string) => {
    const t = iso ? new Date(iso).getTime() : NaN
    if (!Number.isNaN(t) && (prevTime === undefined || t - prevTime >= GAP_MS)) {
      rows.push(
        <div className="time" key={`t${key}`}>
          {stamp(iso!)}
        </div>
      )
      prev = 'none'
    }
    if (!Number.isNaN(t)) prevTime = t
    if (side === 'side' && prev !== 'side') rows.push(who(`w${key}`))
    rows.push(node)
    prev = side
  }
  // 没有快照的旧记录按它之前的切换标记还原，不能套用今天的选择。
  let priorBrain = detail.概要.主脑 && BRAIN_NAMES[detail.概要.主脑]
  const quotaRow = (entry: LogEntry, snapshot: LogEntry['额度用完'], reason = '') => {
    const provider = typeof snapshot?.供应商 === 'string' && snapshot.供应商
    const brain = provider ? providerTag(provider) : snapshot ? BRAIN_NAMES[snapshot.脑] : priorBrain
    const reset = resetSuffix(snapshot?.刷新于, Date.parse(entry.时间)) || errorReset(reason)
    if (snapshot?.已提醒) {
      return (
        <div key={'quota' + entry.序号} className="quota-retry" data-seq={entry.序号}>
          <span>{provider ? brain + ' ' : ''}额度仍用完{reset}</span>
          <button type="button" className="link" onClick={props.onSwitchBrain}>换个大脑</button>
        </div>
      )
    }
    const text = (brain ? brain + ' ' : '') + '额度已用完' + reset
    return (
      <div key={'quota' + entry.序号} className="quota-alert" data-seq={entry.序号}>
        <strong title={text}>{text}</strong>
        {!provider && <button type="button" className="link" onClick={() => void window.crewdeck.openSettings('quota')}>看额度</button>}
        <button type="button" className="btn pri" onClick={props.onSwitchBrain}>换个大脑</button>
      </div>
    )
  }
  const extras = [...(props.extras ?? [])]
  const flushExtras = (before?: string) => {
    while (extras.length && extras[0]!.时间 && (before === undefined || extras[0]!.时间 <= before)) {
      const x = extras.shift()!
      put('side', x.key, <div key={x.key} className="extra">{x.node}</div>, x.时间)
    }
  }
  detail.对话.forEach((e, i) => {
    flushExtras(e.时间)
    if (e.类 === '标记' && typeof e.内容 === 'object' && e.内容 && '命令递话' in e.内容) {
      const note = e.内容.命令递话 as { 主句: string; 后文: string; 失败: boolean }
      if (typeof note?.主句 === 'string' && typeof note.后文 === 'string') {
        put('center', `cmd${e.序号}`, <div key={e.序号} className={`command-note${note.失败 ? ' bad' : ''}`} data-seq={e.序号}>
          <b>{note.主句}</b>{note.后文}
        </div>, e.时间)
      }
      return
    }
    if (e.分身开场) {
      put('center', `m${e.序号}`, <div key={e.序号} className="marker" data-seq={e.序号}>{asText(e.内容)} · {stamp(e.时间)}</div>)
      prevTime = new Date(e.时间).getTime()
      return
    }
    const turn = at.get(i)
    // 这一轮第一段（第一句员工话之前）的灰字：挂在员工这一串的开头，后续话和卡片都排在它下面
    const start = turn ? startLine.get(turn) : undefined
    if (turn && start) {
      startLine.delete(turn)
      // 键用记录序号，不用列表下标：往上翻加载更早的记录时展开状态不会跑到别的轮次上
      const key = `lstart${turn.s >= 0 ? detail.对话[turn.s]!.序号 : e.序号}`
      // 时间分隔按这一段第一步自己的时间算；灰字本身不另占一格时间
      put('side', key, <StepsLine key={key} steps={start.steps} {...(start.用时 !== undefined ? { 用时: start.用时 } : {})} onRaw={(s) => props.onRaw?.(s)} />, start.steps[0]!.时间)
    }
    const failed = turn?.outcome?.结果 === '出错停住'
    // 自动草稿检查那一轮里有一句 Crewdeck 自己落的检查小字：不给「重试 / 接着做」，由检查逻辑自己接着走
    const autoTurn =
      !!turn && turn.s >= 0 && turn.e >= 0 && detail.对话.slice(turn.s, turn.e + 1).some((x) => x.类 === '标记' && typeof x.内容 === 'string' && x.内容.startsWith('Crewdeck 检查草稿：'))
    const canRetry = !autoTurn
    if (e.类 === '过程') return
    if (e.类 === '标记' && typeof e.内容 === 'string') {
      if (e.内容 === '开始') return
      if (e.内容.startsWith('换成了 ')) priorBrain = e.内容.slice(4).split(' · ')[0]
      if (e.额度用完 && !ERROR_MARK.test(e.内容)) {
        put('side', 'quota' + e.序号, quotaRow(e, e.额度用完), e.时间)
        return
      }
      // 出错停住的一轮：出错那几句并进最后的红块，不再单独出一遍
      if (failed && turn && ERROR_MARK.test(e.内容) && i !== turn.e) return
      if (turn && i === turn.e) {
        // 只是被打断（Crewdeck 关掉了、没说别的原因）：照设计是一行居中小字，最后一轮照样给「接着做」
        if (failed && turn.outcome!.一句 === '这一轮被打断了，没有自动接着做') {
          put('center', `x${e.序号}`, <div key={e.序号} className="marker cut" data-seq={e.序号}>{turn.outcome!.一句}</div>, e.时间)
          if (turn === lastTurn && !props.working && props.onResume && canRetry) put('center', `r${e.序号}`, <ResumeButton key={`r${e.序号}`} onResume={props.onResume} />)
          return
        }
        if (failed && turn.outcome?.一句?.startsWith('额度用完了')) {
          const snapshot = detail.对话.slice(Math.max(0, turn.s), i + 1).find(x => x.额度用完)?.额度用完
          put(snapshot?.已提醒 ? 'me' : 'side', 'quota' + e.序号, quotaRow(e, snapshot, turn.outcome.一句), e.时间)
          return
        }
        if (failed)
          put(
            'side',
            `x${e.序号}`,
            <ErrorBlock
              key={`x${e.序号}`}
              seq={e.序号}
              reason={turn.outcome!.一句 ?? ''}
              steps={turn.steps}
              {...(turn === lastTurn && !props.working && props.onResume && canRetry ? { onResume: props.onResume } : {})}
              unsent={detail.对话.slice(Math.max(turn.s, 0), i).some(x => x.类 === '标记' && /^大脑没接上[:：]/.test(String(x.内容)))}
              {...(turn === lastTurn && !props.working && props.onRetry && canRetry ? { onRetry: props.onRetry } : {})}
              {...(turn === lastTurn && !props.working && props.onSwitchBrain ? { onSwitchBrain: props.onSwitchBrain } : {})}
            />,
            e.时间
          )
        return
      }
      if (e.内容 === '结束') return
      if (e.内容.startsWith('你停下了')) {
        put('center', `m${e.序号}`, <div key={e.序号} className="marker" data-seq={e.序号}>{e.内容.replace(/^你停下了/, '你让它停下了')}</div>, e.时间)
        return
      }
    }
    const side = sideOf(e)
    if (side === 'none') return
    if (e.类 === '确认') {
      const c = e.内容 as CardContent & { 状态?: string }
      if (isChoice(c)) {
        const end = cards.get(c.卡)
        const ans = end?.回答 ? Object.values(end.回答).join('、') : undefined
        if (ans) {
          put('side', `q${e.序号}`, <div key={e.序号} className="say" data-seq={e.序号}>{c.问题![0]!.问题 || c.问题![0]!.标题}</div>, e.时间)
          put('me', `a${e.序号}`, <div key={`a${e.序号}`} className="me" data-card-done={c.卡}>{ans}</div>, end!.时间)
          return
        }
        if (pending.has(c.卡) && !(end && end.状态 !== '等你')) {
          put('side', `q${e.序号}`, <Choice key={e.序号} seq={e.序号} c={c} onAnswer={(a) => props.onAnswer(c.卡, a)} />, e.时间)
          return
        }
      }
    }
    const showChoice = e.类 === '员工' && !!e.选择?.length && !!props.onPick && !choices.answered.has(e.序号) && !choices.stale.has(e.序号)
    const isEmpText = e.类 === '员工' && typeof e.内容 === 'string'
    const raw = showChoice && typeof e.内容 === 'string' ? withoutChoiceLines(e.内容, e.选择!) : typeof e.内容 === 'string' ? e.内容 : ''
    const body = isEmpText ? (shownBody.get(e.序号) ?? '') : raw // 进度句不在员工的气泡里再占一遍（给段里的灰字清单）
    const hide = isEmpText && !body.trim() // 员工只说了进度：不出空气泡（你只发附件、没打字的那种照常显示）
    if (!hide) {
      const shown = isEmpText ? { ...e, 内容: body } : e
      put(
        side,
        String(e.序号),
        <Row key={e.序号} e={shown} name={name} cards={cards} pending={pending} answered={props.answered ?? {}} onAnswer={props.onAnswer} {...(props.onHandoff ? { onHandoff: props.onHandoff } : {})} />,
        e.时间
      )
    }
    if (showChoice) {
      const showTitle = e.选择!.length > 1 || !e.选择!.every((q) => body.includes(q.标题))
      put('side', `c${e.序号}`, <MessageChoices key={`c${e.序号}`} choices={e.选择!} showTitle={showTitle} disabled={false} error={pickErrors[e.序号]} onPick={async (answers) => {
        try {
          await props.onPick!(e.序号, answers)
          setPickErrors((m) => {
            if (!(e.序号 in m)) return m
            const next = { ...m }
            delete next[e.序号]
            return next
          })
        } catch (err) {
          setPickErrors((m) => ({ ...m, [e.序号]: String((err as Error).message ?? err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }))
          throw err
        }
      }} />, e.时间)
    }
    // 交付卡照旧从原话找链接：正文气泡里藏掉的进度行、选项行里也可能是交付文件
    if (e.类 === '员工' && typeof e.内容 === 'string' && props.onOpen) put('side', `d${e.序号}`, <DeliveryCards key={`d${e.序号}`} text={e.内容} body={body} onOpen={props.onOpen} />)
    // 这一段做完的步骤：挂在上一句话（和它的选项、交付卡）下面，不借用步骤自己的时间做分隔
    const after = e.类 === '员工' ? afterLine.get(e.序号) : undefined
    if (after)
      put(
        'side',
        `l${e.序号}`,
        <StepsLine key={`l${e.序号}`} steps={after.steps} {...(after.用时 !== undefined ? { 用时: after.用时 } : {})} onRaw={(s) => props.onRaw?.(s)} />
      )
  })
  flushExtras()
  // 等你确认时灰色那行收起了、过程清单要等这一轮结束才出：最新进度在这儿留一处
  if (!props.working && pending.size > 0 && props.live?.进度) put('side', 'progress-now', <div className="marker progress-now">进度：{props.live.进度}</div>)
  for (const x of extras) put('side', x.key, <div key={x.key} className="extra">{x.node}</div>)
  const step = shown?.steps.at(-1)
  const preview = props.live?.发送预览
  return (
    <LinkOwner.Provider value={detail.概要.id}>
      <div className="log" aria-label="对话" ref={box} onScroll={onScroll}>
        <div className="log-in" ref={inner}>
          {detail.还有更早 && (
            <button type="button" className="older" onClick={older}>
              往上翻看更早的对话
            </button>
          )}
          {detail.对话.length === 0 && first && (
            <>
              {who('intro')}
              <div className="say">{first}</div>
            </>
          )}
          {rows}
          {props.working && (
            <>
              {preview && <div className="me" aria-label="正在发送">{preview}</div>}
              {(preview || (prev as Side) !== 'side') && who('live')}
              {liveText && (
                <div className="say md live">
                  <Markdown text={liveText} />
                </div>
              )}
              <Typing wait={props.busyText === undefined && !liveText && !props.live?.连接供应商 && props.live?.等待?.步骤.length ? props.live.等待 : undefined} now={now}
                text={typeof busy === 'string' ? busy : busy && !selfLiveView ? selfChecking(busy) : `${doingLine(shown, now)}${step?.开始 !== undefined && now - step.开始 >= 10000 ? `（已经 ${since(now - step.开始)}）` : ''}${step?.最后一行 ? `　${step.最后一行.slice(0, 60)}` : ''}`}
              />
            </>
          )}
          {detail.对话出错.map((m) => (
            <div key={m} className="marker">
              {m}
            </div>
          ))}
          {detail.读不出的行 > 0 && <div className="marker">对话记录里有 {detail.读不出的行} 行读不出，已跳过</div>}
          {!detail.概要.分身 && <PageReview key={empId} seq={detail.对话.at(-1)?.序号} id={empId} name={name} view={detail.长期页} />}
          {props.tail}
        </div>
      </div>
    </LinkOwner.Provider>
  )
}
