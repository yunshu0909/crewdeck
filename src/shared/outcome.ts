import type { LogEntry } from './types'
import { parseMarkdown, type Block, type Inline } from './markdown'
import { choiceState } from './choice'

// 一轮干完是什么结果：主进程（推给窗口、发通知）和窗口（侧栏状态词）用同一份判法。
// 只看最后一轮：最后一个「开始」到它的「结束」或「被打断」。规则见 0.8 计划 v08-look 的 R1～R5。

export type TurnResult = '做完了' | '问了你' | '出错停住' | '被你停下'

export interface TurnOutcome {
  结果: TurnResult
  /** 出错停住时说清停在哪（原因）。 */
  一句?: string
}

/** 这一轮里说明「没做成」的那几种标记：冒号后面是原因。 */
const FAILED = [/^这一轮没做成[:：]\s*(.+)$/s, /^大脑没接上[:：]\s*(.+)$/s]
const CUT = '这一轮被打断了，没有自动接着做'

/** Codex 的一个对话同一时间只许一个写入者：另一个 Codex 程序（比如 ChatGPT App）拿着锁时它这么回。 */
export const CODEX_WRITER_LOCK_ZH = '这个对话正被另一个 Codex 程序（比如 ChatGPT App）占着，退出它或换个大脑'
const WRITER_LOCK = /already has an active writer/i
const WRITER_LOCK_ZH = /这个对话正被另一个 Codex 程序（比如 ChatGPT App）占着/

/** 这句报错是不是「这个 Codex 对话被别的程序占着」。英文原文和译好的中文都认。 */
export function codexWriterLock(text: string): boolean {
  return WRITER_LOCK.test(text) || WRITER_LOCK_ZH.test(text)
}

/** 只把写锁这一句换成人话；别的原因原样。 */
export function friendlyBrainError(message: string): string {
  return codexWriterLock(message) ? CODEX_WRITER_LOCK_ZH : message
}

/** 末尾不算的记号：引号、括号（中英文、方括号）、Markdown 的粗体斜体代码记号、空白。 */
const TAIL = /[\s"'”’」』）)\]】］〕*_`~]+$/u
/** 「记住：」「进度：」行不算说的话。 */
const NOTE = /^\s*(记住|进度)[:：]/
/** 列表项（多半是选项）：「- 」「1. 」「2)」「3、」「（4）」「A. 」「B)」。「0.8 可以发版了吗？」不算（点后面要有空格）。 */
const ITEM = /^\s*([-*+•]\s+|\d+\.\s+|\d+[)）、]|[（(]\d+[)）]|[A-Za-z]\.\s+|[A-Za-z][)）、])/
const ends = (l: string) => /[？?]$/.test(l.replace(TAIL, ''))

/**
 * 员工这句话是不是在问你：从最后往前一段一段看（空行分段，去掉「记住：」「进度：」行）：
 * 这一段有一行以问号结尾（列表项里的问句也算）就是在问；这一段全是选项就再往前看一段；别的就不是。
 */
export function asksYou(text: string): boolean {
  const paras = text.split(/\n\s*\n/)
  for (let i = paras.length - 1; i >= 0; i--) {
    const lines = paras[i]!.split('\n').filter((l) => l.trim() && !NOTE.test(l))
    if (!lines.length) continue
    if (lines.some(ends)) return true
    if (lines.every((l) => ITEM.test(l))) continue
    return false
  }
  return false
}

/** 这条员工的话里除了「记住：」「进度：」还有没有别的（只有这两样的，认问句时跳过它往前找）。 */
const hasWords = (text: string) => text.split('\n').some((l) => l.trim() && !NOTE.test(l))

const isEnd = (e: LogEntry) => e.类 === '标记' && (e.内容 === '结束' || e.内容 === '被打断')
const isStart = (e: LogEntry) => e.类 === '标记' && e.内容 === '开始'

/**
 * 从对话记录（按序号排好，可以只是末尾一截）认最后一轮的结果：从末尾往前找最后一个「结束」或「被打断」，
 * 它之后又「开始」了（还在干）就没有结果；再往前到这一轮的「开始」（截里没有就到上一轮的「结束」或截的开头）。
 * 一轮里可能先「被打断」再「结束」（大脑自己中断）：都算这一轮。换大脑那一行这类标记不算一轮。
 */
export function turnOutcome(entries: LogEntry[], anchor?: (seq: number) => void): TurnOutcome | undefined {
  let endAt = -1
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!
    if (isStart(e)) return undefined // 最后一轮还没结束
    if (isEnd(e)) {
      endAt = i
      break
    }
  }
  if (endAt < 0) return undefined
  let startAt = endAt - 1
  while (startAt >= 0 && !isStart(entries[startAt]!) && !(entries[startAt]!.类 === '标记' && entries[startAt]!.内容 === '结束')) startAt--
  const body = entries.slice(startAt + 1, endAt + 1)
  const marked = body.filter((e) => e.类 === '标记' && typeof e.内容 === 'string')
  const marks = marked.map((e) => e.内容 as string)
  const atMark = (name: string) => anchor?.(marked.find((e) => e.内容 === name)!.序号)
  // 你点了停下（还没发出去就停的也算）
  const stopped = marks.find((m) => m.startsWith('你停下了'))
  if (marks.includes('停不下来，关掉了大脑')) {
    atMark('停不下来，关掉了大脑')
    return { 结果: '出错停住', 一句: '停不下来，关掉了大脑' }
  }
  if (stopped) {
    atMark(stopped)
    return { 结果: '被你停下' }
  }
  for (const m of marks) {
    for (const re of FAILED) {
      const hit = re.exec(m)
      if (hit) {
        atMark(m)
        return { 结果: '出错停住', 一句: friendlyBrainError(hit[1]!.trim()) }
      }
    }
  }
  if (marks.includes('被打断')) {
    // 大脑中途退出：写清是它退出了；退出前报过具体原因的，原因放最前
    const exit = marks.find((m) => /退出了$/.test(m))
    const raw = marks.map((m) => /^大脑报错[:：]\s*(.+)$/s.exec(m)?.[1]?.trim()).find(Boolean)
    const err = raw ? friendlyBrainError(raw) : undefined
    atMark('被打断')
    return { 结果: '出错停住', 一句: [err, exit, CUT].filter(Boolean).join('，') }
  }
  // 这一轮里带过回话选择题、而且到这一轮结束还没答：问了你（哪怕它后面还补了一句「已经问过了」）
  const asked = body.filter((e) => e.类 === '员工' && Array.isArray(e.选择) && e.选择.length > 0)
  const state = choiceState(body)
  // 「答了题 #」可能因为回执晚到、写在「结束」后面：只要在这一份记录里就算答了
  const confirmed = new Set<number>()
  for (const x of entries) {
    if (x.类 !== '标记' || typeof x.内容 !== 'string') continue
    const m = /^答了题 #(\d+)$/.exec(x.内容)
    if (m) confirmed.add(Number(m[1]))
  }
  const unanswered = asked.findLast((e) => !state.answered.has(e.序号) && !state.stale.has(e.序号) && !confirmed.has(e.序号))
  if (unanswered) {
    anchor?.(unanswered.序号)
    return { 结果: '问了你' }
  }
  // 它最后说的话：只有「进度：」「记住：」、选项的那条跳过，往前找真说了话的那条
  const answeredSeqs = new Set([...state.answered, ...confirmed])
  const askedSeqs = new Set(asked.map((e) => e.序号))
  const said = body
    .filter((e) => e.类 === '员工' && typeof e.内容 === 'string' && !(askedSeqs.has(e.序号) && answeredSeqs.has(e.序号)))
    .findLast((e) => hasWords(e.内容 as string))
  if (said && asksYou(said.内容 as string)) {
    anchor?.(said.序号)
    return { 结果: '问了你' }
  }
  return { 结果: '做完了' }
}

/**
 * 窗口显示用：去掉行首带内容的「进度：」行（和 relay 认进度行的规则一致），再去掉首尾空行；别的字、空行原样。
 * - 只有「进度：」标题、后面跟列表的：不删（relay 也不认成进度，删了会把标题和列表拆散）。
 * - 半截话（带「（没说完）」）：整段照留——那一刻进度句还没有过程记录，是唯一能看到它的地方。
 * - only 是字符串：只删进度内容正好等于这句的行（流式时灰色那行已经显示了它，才去重）。
 * - only 是 null：流式、灰色那行还没有这句——一句都不删。
 */
export function withoutProgressLines(text: string, only?: string | null): string {
  if (text.includes('（没说完）')) return text
  const lines = text.split('\n').filter((l) => {
    const m = /^\s*进度[:：]\s*(.*?)\s*$/.exec(l)
    if (!m || !m[1]) return true
    if (only === null) return true
    return only === undefined ? false : m[1] !== only
  })
  while (lines.length && !lines[0]!.trim()) lines.shift()
  while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop()
  return lines.join('\n')
}

/** 侧栏一句话用：照对话里的 Markdown 拆开，只留看得见的字（链接留文字、行内代码照原文），压成一行。 */
export function plainLine(text: string): string {
  const inl = (xs: Inline[]): string => xs.map((x) => (x.t === 'text' || x.t === 'code' ? x.v : inl(x.c))).join('')
  const block = (b: Block): string => {
    switch (b.t) {
      case 'p':
      case 'h':
      case 'quote':
        return inl(b.c)
      case 'ul':
      case 'ol':
        return b.items.map((it) => [inl(it.c), ...(it.sub ?? []).map(block)].join(' ')).join(' ')
      case 'pre':
        return b.v
      case 'table':
        return [b.head, ...b.rows].map((r) => r.map(inl).join(' ')).join(' ')
    }
  }
  return parseMarkdown(text).map(block).join(' ').replace(/\s+/g, ' ').trim()
}
