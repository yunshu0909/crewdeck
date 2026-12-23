import fs from 'node:fs'
import path from 'node:path'
import { readFileLines } from '../lines'
import type { Attachment, EntryKind, LogEntry, MessageChoice } from '../../shared/types'
import { appendInside, safePath } from '../employees/writer'
import { maskedValues, redactDeep, redactLike } from './redact'

// 对话记录：员工文件夹 `对话/0001.jsonl`、`0002.jsonl`……每行一条，只追加。
// 序号在整个员工里连续，取「最后一条读得出的 + 1」。

const SEG = /^(\d{4,})\.jsonl$/

function segments(dir: string): string[] {
  let names: fs.Dirent[]
  try {
    names = fs.readdirSync(path.join(dir, '对话'), { withFileTypes: true })
  } catch {
    return []
  }
  return names
    .filter((d) => SEG.test(d.name) && (d.isFile() || d.isSymbolicLink()))
    .map((d) => d.name).sort((a, b) => Number(SEG.exec(a)![1]) - Number(SEG.exec(b)![1]))
}

const segName = (n: number) => `${String(n).padStart(4, '0')}.jsonl`

export function parseLine(line: string): LogEntry | undefined {
  try {
    const o = JSON.parse(line) as Record<string, unknown>
    if (!Number.isSafeInteger(o.序号) || (o.序号 as number) < 1 || typeof o.时间 !== 'string' || typeof o.类 !== 'string' || !('内容' in o)) return undefined
    return o as unknown as LogEntry
  } catch {
    return undefined
  }
}

function readSegment(dir: string, name: string): { entries: LogEntry[]; bad: number; error?: string } {
  let text: string
  try {
    text = fs.readFileSync(safePath(dir, path.join('对话', name)), 'utf8')
  } catch (err) {
    return { entries: [], bad: 0, error: `对话/${name} 读不出：${(err as Error).message}` }
  }
  const entries: LogEntry[] = []
  let bad = 0
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const e = parseLine(line)
    if (e) entries.push(e)
    else bad++
  }
  entries.sort((a, b) => a.序号 - b.序号)
  return { entries, bad }
}

export function lastSeq(dir: string): number {
  const segs = segments(dir)
  for (let i = segs.length - 1; i >= 0; i--) {
    const { entries } = readSegment(dir, segs[i]!)
    let max = 0
    for (const e of entries) if (e.序号 > max) max = e.序号
    if (max) return max
  }
  return 0
}

function currentSegment(dir: string): string {
  const segs = segments(dir)
  return segs.length ? segs[segs.length - 1]! : segName(1)
}

/** 追加一条；写之前打码。返回存下的那条（已打码）。 */
export function appendEntry(
  dir: string,
  kind: EntryKind,
  content: unknown,
  now: Date = new Date(),
  extra: { 额度用完?: LogEntry['额度用完']; 交付依据?: LogEntry['交付依据']; 分身开场?: true; 外部模型?: true; 交接起点?: number; 附件?: Attachment[]; 例行任务?: { 事: string; 补跑?: boolean; 时刻?: string }; 选择?: MessageChoice[]; 会话?: string; 轮?: string; 答题?: number; 消息ID?: string; 原文?: string } = {}
): LogEntry {
  const safeContent = redactDeep(content)
  const rawText = typeof content === 'string' ? content : ''
  const safeText = typeof safeContent === 'string' ? safeContent : ''
  // 正文里因为有上下文才认出来的值：题面、选项里嵌着同一个值时也打掉
  const secrets = maskedValues(rawText, safeText)
  const safeChoices = extra.选择?.length
    ? extra.选择.map((c) => ({
        标题: redactLike(c.标题, secrets),
        选项: c.选项.map((o) => redactLike(o, secrets)),
        ...(c.说明?.some(Boolean) ? { 说明: c.说明.map((o) => redactLike(o, secrets)) } : {})
      }))
    : undefined
  const entry: LogEntry = {
    序号: lastSeq(dir) + 1,
    时间: now.toISOString(),
    类: kind,
    内容: safeContent,
    ...(extra.额度用完 ? { 额度用完: extra.额度用完 } : {}),
    ...(extra.交付依据 ? { 交付依据: extra.交付依据 } : {}),
    ...(extra.分身开场 ? { 分身开场: true } : {}),
    ...(extra.外部模型 ? { 外部模型: true } : {}),
    ...(extra.交接起点 !== undefined ? { 交接起点: extra.交接起点 } : {}),
    ...(extra.附件?.length ? { 附件: redactDeep(extra.附件) as Attachment[] } : {}),
    ...(extra.例行任务 ? { 例行任务: redactDeep(extra.例行任务) as { 事: string; 补跑?: boolean; 时刻?: string } } : {}),
    ...(safeChoices?.length ? { 选择: redactDeep(safeChoices) as MessageChoice[] } : {}),
    ...(extra.会话 ? { 会话: extra.会话 } : {}),
    ...(extra.轮 ? { 轮: extra.轮 } : {}),
    ...(extra.消息ID ? { 消息ID: extra.消息ID } : {}),
    ...(extra.原文 ? { 原文: redactDeep(extra.原文) as string } : {}),
    ...(extra.答题 !== undefined ? { 答题: extra.答题 } : {})
  }
  appendInside(dir, path.join('对话', currentSegment(dir)), JSON.stringify(entry) + '\n', { alreadyRedacted: true })
  return entry
}

/** 开新的一段（换大脑时用）。当前段还是空的就接着用它。 */
export function startSegment(dir: string): string {
  const segs = segments(dir)
  if (!segs.length) {
    appendInside(dir, path.join('对话', segName(1)), '')
    return segName(1)
  }
  const last = segs[segs.length - 1]!
  if (readSegment(dir, last).entries.length === 0) return last
  const next = segName(Number(SEG.exec(last)![1]) + 1)
  appendInside(dir, path.join('对话', next), '')
  return next
}

/** 读对话。带 limit 的从最后一段往前读，够数就停（长对话打开不读整份历史）。 */
export function readLog(dir: string, opts: { limit?: number } = {}): { entries: LogEntry[]; bad: number; errors: string[] } {
  const segs = segments(dir)
  let entries: LogEntry[] = []
  let bad = 0
  const errors: string[] = []
  for (let i = segs.length - 1; i >= 0; i--) {
    const r = readSegment(dir, segs[i]!)
    entries = r.entries.concat(entries)
    bad += r.bad
    if (r.error) errors.push(r.error)
    if (opts.limit && entries.length >= opts.limit) break
  }
  if (opts.limit && entries.length > opts.limit) entries = entries.slice(-opts.limit)
  return { entries, bad, errors }
}

/** 按行流过对话归档，边读边交出去，不把整份文件或全部条目拿在手里。
 *  全程异步读，主进程定时回调能插进来；任一份读不出就 ok=false，调用方不标完成、下轮重试。 */
export async function forEachLogEntry(dir: string, fn: (entry: LogEntry) => void): Promise<{ ok: boolean; errors: string[] }> {
  const errors: string[] = []
  let ok = true
  let names: string[]
  try {
    const dirEntries = fs.readdirSync(path.join(dir, '对话'), { withFileTypes: true })
    names = dirEntries
      .filter((d) => SEG.test(d.name) && (d.isFile() || d.isSymbolicLink()))
      .map((d) => d.name).sort((a, b) => Number(SEG.exec(a)![1]) - Number(SEG.exec(b)![1]))
  } catch (err) {
    // 没有对话目录：本来就没归档，算读成功；目录在却枚举不了：不能当空归档标完成，留给下轮重试。
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { ok: true, errors }
    return { ok: false, errors: [`对话 目录读不出：${(err as Error).message}`] }
  }
  for (const name of names) {
    let file: string
    try {
      file = safePath(dir, path.join('对话', name))
    } catch (err) {
      ok = false
      errors.push(`对话/${name} 读不出：${(err as Error).message}`)
      continue
    }
    const stream = fs.createReadStream(file)
    try {
      let oversized = false
      await readFileLines(stream, line => {
        if (!line.trim()) return
        const e = parseLine(line)
        if (e) fn(e)
      }, () => { oversized = true })
      if (oversized) {
        ok = false
        errors.push(`对话/${name} 有超长记录，未完整读取`)
      }
    } catch (err) {
      ok = false
      errors.push(`对话/${name} 读不出：${(err as Error).message}`)
    } finally {
      stream.destroy()
    }
  }
  return { ok, errors }
}

/** 启动时：最后一个「开始」之后没有「结束」，补一条「被打断」（只补一次）。 */
export function markInterruptedIfNeeded(dir: string, now: Date = new Date()): boolean {
  const { entries } = readLog(dir)
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!
    if (e.类 !== '标记') continue
    if (e.内容 === '开始') {
      appendEntry(dir, '标记', '被打断', now)
      return true
    }
    if (e.内容 === '结束' || e.内容 === '被打断') return false
  }
  return false
}

/**
 * 只读对话末尾一段（最后一份文件的末尾 maxBytes，不够再往前一份）：侧栏的一句话、上一轮的结果用，
 * 长对话不用整份读。开头半行丢掉。
 */
export function readTail(dir: string, maxBytes = 2 * 1024 * 1024): LogEntry[] {
  const segs = segments(dir)
  let entries: LogEntry[] = []
  let budget = maxBytes
  for (let i = segs.length - 1; i >= 0 && budget > 0; i--) {
    let fd: number | undefined
    try {
      const file = safePath(dir, path.join('对话', segs[i]!))
      fd = fs.openSync(file, 'r')
      const size = fs.fstatSync(fd).size
      const len = Math.min(size, budget)
      const buf = Buffer.alloc(len)
      fs.readSync(fd, buf, 0, len, size - len)
      budget -= len
      let text = buf.toString('utf8')
      if (len < size) text = text.slice(text.indexOf('\n') + 1) // 从半行开始的：丢掉这半行
      const got: LogEntry[] = []
      for (const line of text.split('\n')) {
        if (!line.trim()) continue
        const e = parseLine(line)
        if (e) got.push(e)
      }
      got.sort((a, b) => a.序号 - b.序号)
      entries = got.concat(entries)
      if (len < size) break // 这一份都没读完：再往前不连续，不读了
    } catch {
      break
    } finally {
      if (fd !== undefined) fs.closeSync(fd)
    }
  }
  return entries
}
