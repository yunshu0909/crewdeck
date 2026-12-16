import type { LogEntry, MessageChoice } from './types'

// 回话里带的选择题（Codex 边干边问）怎么显示、算不算答过。主进程和窗口用同一份判法。

/** 主进程点选项成功后补的记号：`答了题 #序号`。 */
const ANSWER = /^答了题 #(\d+)$/
/** 这一句还没真发给大脑的记号：不算答过。 */
const NOT_SENT = /^(大脑没接上：|你停下了（还没发给大脑）)/

export function deliveryReceipt(entry: LogEntry): string {
  return entry.答题 === undefined ? `重试已送达 #${entry.序号}` : `答了题 #${entry.答题}`
}

// 重试沿用原话。失败后只有这一句自己的送达确认才能改变结果，后来的其他回合不算。
export function deliveryStatus(entries: LogEntry[], at: number, extraFailure?: RegExp): '已确认' | '未发出' | undefined {
  const receipt = deliveryReceipt(entries[at]!)
  let status: '已确认' | '未发出' | undefined
  for (let j = at + 1; j < entries.length && entries[j]!.类 !== '你'; j++) {
    const x = entries[j]!
    if (x.类 !== '标记' || typeof x.内容 !== 'string') continue
    if (x.内容 === receipt) status = '已确认'
    else if (NOT_SENT.test(x.内容) || extraFailure?.test(x.内容)) status = '未发出'
  }
  return status
}

export interface ChoiceState {
  /** 已经答过的题（按员工回话的序号）。 */
  answered: Set<number>
  /** 已经过去的题：之后换过大脑，答案回不到原来那个会话。 */
  stale: Set<number>
  /** 还没答、也还没过去的题。 */
  unanswered: number[]
}

/**
 * 看一份对话记录：哪条提问已经答过、哪条已经过去。
 * - 主进程点选项成功后记的「答了题 #序号」算答过。
 * - 老板自己发的一句话，只要那一轮真发出去了（含失败后重试送达），也算答过之前所有没答的题。
 * - 例行任务自动发的那句不算；换过大脑之后，之前的题算过去。
 */
export function choiceState(entries: LogEntry[]): ChoiceState {
  const askedEntries = entries.filter((e) => e.类 === '员工' && Array.isArray(e.选择) && e.选择.length > 0)
  const asked = askedEntries.map((e) => e.序号)
  const answered = new Set<number>()
  const stale = new Set<number>()
  entries.forEach((e, i) => {
    if (e.类 === '标记' && typeof e.内容 === 'string') {
      const m = ANSWER.exec(e.内容)
      if (m) answered.add(Number(m[1]))
      if (e.内容.startsWith('换成了')) for (const q of asked) if (q < e.序号 && !answered.has(q)) stale.add(q)
      // 答案插进去后连接断了，不知道送没送到：收起按钮，别再点一次（可能做两遍）
      const lost = /^答题没确认 #(\d+)$/.exec(e.内容)
      if (lost) stale.add(Number(lost[1]))
    }
    if (e.类 !== '你' || e.例行任务) return
    if (deliveryStatus(entries, i) === '未发出') return
    // 点选项记的那条「你」要等「答了题 #」确认才算；自己打字发的那句，只有整句就是某个选项时才算答了那条
    if (typeof e.答题 === 'number') return
    const typed = typeof e.内容 === 'string' ? e.内容.trim() : ''
    if (!typed) return
    const hit = [...askedEntries]
      .reverse()
      .find((q) => q.序号 < e.序号 && !answered.has(q.序号) && !stale.has(q.序号) && q.选择!.some((c) => c.选项.some((o) => o.trim() === typed)))
    if (hit) answered.add(hit.序号)
  })
  return { answered, stale, unanswered: asked.filter((q) => !answered.has(q) && !stale.has(q)) }
}

/** 选项行的样子：`- 白色`、`1. 白色`、`（2）白色`。 */
const ITEM = /^\s*(?:[-*+•]|\d+[.)、]|[（(]\d+[)）])\s+(.*\S)\s*$/

/**
 * 原话里和按钮重复的选项行不重复显示：只删和某个选项一模一样的列表行，别的字、别的列表不动。
 * 删空了（原话只有选项）就照原样显示。
 */
export function withoutChoiceLines(text: string, choices: MessageChoice[]): string {
  const labels = new Set(choices.flatMap((c) => c.选项).map((s) => s.trim()).filter(Boolean))
  if (!labels.size) return text
  const lines = text.split('\n')
  // 只收最后那一段连续的选项行：前面的交付清单、代码示例里出现同样的词也不动
  let end = lines.length
  while (end > 0 && !lines[end - 1]!.trim()) end--
  let start = end
  while (start > 0) {
    const m = ITEM.exec(lines[start - 1]!)
    if (!m || !labels.has(m[1]!.trim())) break
    start--
  }
  if (start === end) return text
  const out = [...lines.slice(0, start), ...lines.slice(end)].join('\n').trimEnd()
  return out.trim() ? out : text
}
