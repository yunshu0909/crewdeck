/** 内部轮的静默词：员工跟 Crewdeck 的暗号，任何写法都不能出现在主对话里。 */
export const SILENCE = '无需打扰'

const PROGRESS_LINE = /^\s*进度[:：]\s*(.+?)\s*$/
const MARKS = /[\s。．.！!？?，,、；;：:「」『』“”"'‘’（）()\[\]【】~～…—-]/g

/** 整行去掉空白和标点后正好是静默词。 */
export function isSilence(line: string): boolean {
  return line.replace(MARKS, '') === SILENCE
}

/**
 * 内部轮里给老板看的话：只去掉静默词那一行；「进度：」前缀拿掉、内容照留
 * （内部轮没有「正在干」的过程，写成进度的多半是汇报）。这一轮说过静默词（silent）时进度行不公开。
 * 不猜哪句是自言自语，靠说明书管。「记住：」行照旧留给主对话自己显示。
 */
export function publicText(text: string, silent = false): string {
  return text.split('\n').filter((line) => !isSilence(line) && !(silent && PROGRESS_LINE.test(line)))
    .map((line) => PROGRESS_LINE.exec(line)?.[1] ?? line)
    .join('\n').trim()
}

/** 这一段里有没有真要给老板看的（记住行不算）。 */
export function hasPublic(text: string, silent = false): boolean {
  return !!publicText(text, silent).split('\n').filter((line) => !/^\s*记住[:：]/.test(line)).join('').trim()
}

/**
 * 这一轮进度行要不要藏：说过静默词，或者已经有正式汇报（不是进度、不是记住的话）时都藏；
 * 整轮只写了「进度：」时，那就是汇报，去掉前缀给老板看。
 */
export function saidSilence(words: readonly string[]): boolean {
  const lines = words.flatMap((w) => w.split('\n'))
  return lines.some(isSilence) || lines.some((line) => line.trim() && !PROGRESS_LINE.test(line) && !/^\s*记住[:：]/.test(line))
}
