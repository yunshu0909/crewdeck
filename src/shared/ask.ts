import type { MessageChoice } from './types'

// 员工问你问题时那张卡（#150）：选了什么、写了什么，怎么变成一句回答。主进程和窗口用同一份。

export interface AskReply {
  选: string[]
  写: string
  /** 这道题带了几份附件（附件按题的先后排成一列一起交）。 */
  件?: number
}

/** 一起问几道、有的没答：告诉大脑这道跳过了，别让它以为漏了。 */
export const SKIPPED = '（跳过，没答）'
export const SECRET_SHOWN = '已填，不显示'

/** 一道题的回答。没选也没写返回空串。 */
export function replyText(r: AskReply): string {
  const picked = r.选.join('、')
  const wrote = r.写.trim()
  return picked && wrote ? `${picked}\n补充：${wrote}` : picked || wrote
}

/** 几题一起答时，说清哪几份附件是答这一题的；附件清单紧跟在话后面，按同样的先后排。 */
export function filesNote(from: number, count: number): string {
  return count > 0 ? `（附件第 ${Array.from({ length: count }, (_, i) => from + i + 1).join('、')} 份）` : ''
}

/** 对话里显示用：把末尾那句附件说明拆出来，换成第几份（从 0 数）。 */
export function splitFiles(answer: string, total: number): { 答: string; 件: number[] } {
  const m = /(?:^|\n)（附件第 (\d+(?:、\d+)*) 份）$/.exec(answer)
  const at = m ? m[1]!.split('、').map((n) => Number(n) - 1) : []
  return m && at.every((i) => i >= 0 && i < total) ? { 答: answer.slice(0, m.index), 件: at } : { 答: answer, 件: [] }
}

/** 几道题的回答写成一句：每道带题面。 */
export function repliesText(titles: string[], answers: string[]): string {
  return titles.map((t, i) => `${t}：${answers[i] || SKIPPED}`).join('\n')
}

/** 把「题面：回答」拆回一道一道（对话里显示用，旧记录也认）；对不上返回 undefined，照原话显示。 */
export function splitReplies(text: string, titles: string[]): Array<{ 题: string; 答: string }> | undefined {
  const out: Array<{ 题: string; 答: string }> = []
  let at = 0
  for (let i = 0; i < titles.length; i++) {
    const head = `${titles[i]}：`
    if (!titles[i] || !text.startsWith(head, at)) return undefined
    const from = at + head.length
    const next = i + 1 < titles.length ? text.indexOf(`\n${titles[i + 1]}：`, from) : text.length
    if (next < 0) return undefined
    const 答 = text.slice(from, next)
    out.push({ 题: titles[i]!, 答: 答 === SKIPPED ? '' : 答 })
    at = next + 1
  }
  return out
}

/** 选项行的样子：`- 白色`、`1. 白色`、`（2）白色`。 */
const ITEM = /^\s*(?:[-*+•]|\d+[.)、]|[（(]\d+[)）])\s+(.*\S)\s*$/

/**
 * 原话里和卡上重复的题面、选项不再显示一遍。
 * 只收「题面单独占一行、紧跟着它自己的选项」这样的一段；别处出现同样的词（交付清单、代码示例）不动。
 * keepTitle：答完以后题面留在原来的位置，只收选项。
 */
export function withoutAsk(text: string, choices: MessageChoice[], keepTitle = false): string {
  const lines = text.split('\n')
  const drop = new Set<number>()
  let from = 0
  for (const c of choices) {
    const labels = new Set(c.选项.map((o) => o.trim()))
    const at = lines.findIndex((l, i) => i >= from && l.trim() === c.标题.trim())
    if (at < 0) continue
    if (!keepTitle) drop.add(at)
    from = at + 1
    for (let i = at + 1; i < lines.length; i++) {
      if (!lines[i]!.trim()) continue
      const m = ITEM.exec(lines[i]!)
      if (!m || !labels.has(m[1]!.trim())) break
      for (let k = from; k <= i; k++) drop.add(k)
      from = i + 1
    }
  }
  // 题面不是单独一行的：最后那一段连续的选项行还是和卡上重复，照旧收掉
  const all = new Set(choices.flatMap((c) => c.选项).map((o) => o.trim()))
  let end = lines.length
  while (end > 0 && (!lines[end - 1]!.trim() || drop.has(end - 1))) end--
  while (end > 0) {
    const m = ITEM.exec(lines[end - 1]!)
    if (!m || !all.has(m[1]!.trim())) break
    drop.add(--end)
  }
  if (!drop.size) return text
  return lines.filter((_, i) => !drop.has(i)).join('\n').replace(/^(?:[ \t]*\n)+/, '').trimEnd()
}
