import type { LogEntry } from './types'

// 「新开对话」在对话记录里的样子：点下去记一条带「分段」号的分隔线，撤回再记一条，写同一个号。
// 只认「分段」这一项，文字是给人看的，被打码也不影响。哪句算哪一段，主进程和窗口都用这里的判法。

export const isChatMark = (e: LogEntry): boolean => e.类 === '标记' && e.分段 !== undefined

export interface Chats {
  /** 这条属于哪一段：那一段分隔线的序号，最早那段是 0。 */
  of: (seq: number) => number
  /** 现在这段。 */
  now: number
  /** 现在这段的分隔线的号；最早那段没有。 */
  号?: string
  /** 现在这段是什么时候新开的；最早那段没有。 */
  从?: string
  /** 还算数（没撤回）的分隔线。 */
  lines: Set<number>
}

export function chats(entries: LogEntry[]): Chats {
  const marks = entries.filter(isChatMark)
  const opened = new Map<string, { 序号: number; before: number }>()
  // 只读了最近一截、分隔线在更早的地方：第一条撤回说的那段，就是这一截开头所在的那段，记成 -1
  const first = marks.find((e) => e.分段!.撤回)
  let now = first && !marks.some((e) => e.分段!.号 === first.分段!.号 && !e.分段!.撤回) ? -1 : 0
  const turns: Array<[number, number]> = [[0, now]]
  const lines = new Set<number>()
  for (const e of marks) {
    const { 号, 撤回 } = e.分段!
    if (!撤回) {
      opened.set(号, { 序号: e.序号, before: now })
      lines.add(e.序号)
      now = e.序号
    } else {
      const line = opened.get(号)
      now = line?.before ?? 0
      if (line) lines.delete(line.序号)
    }
    turns.push([e.序号, now])
  }
  const line = marks.find((e) => e.序号 === now)
  return { of: (seq) => turns.findLast(([from]) => from <= seq)![1], now, ...(line ? { 号: line.分段!.号, 从: line.时间 } : {}), lines }
}

/** 现在这段对话从哪条分隔线算起；没新开过是 0。 */
export const chatStart = (entries: LogEntry[]): number => chats(entries).now

/** 只留现在这段的记录；撤回掉的那段不算。 */
export function currentChat(entries: LogEntry[]): LogEntry[] {
  const c = chats(entries)
  return entries.filter((e) => c.of(e.序号) === c.now)
}
