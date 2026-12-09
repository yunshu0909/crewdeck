import { BRAIN_NAMES, type LogEntry } from '../../shared/types'
import { readLog } from '../conversation/log'
import { redact } from '../conversation/redact'
import { readInside } from '../employees/writer'
import { isOpen, readBook, type TaskRecord } from '../tasks/ledger'
import { handoffProgress } from '../tasks/progress'
import { handoffPrompt, SECTIONS, validHandoffDraft } from './prompt'
import { portableOf, type HandoffOptions } from './build'

const SHORT_TURNS = 3
const SHORT_LENGTH = 1800
const MAX_RECORD_LENGTH = 120000
const WHERE = '{员工文件夹}/对话/、{员工文件夹}/活/台账.json、{员工文件夹}/活/ 下的任务材料'

function latestProgress(dir: string, task: TaskRecord): NonNullable<TaskRecord['进度记录']> {
  const started = task.经过?.findLast((row) => row.状态 === '在做')
  return handoffProgress(dir, task)
    .filter((row) => !started || row.时间 >= started.时间)
    .slice(-3)
}

function snapshot(dir: string) {
  try {
    const tasks = readBook(dir).活
    const active = tasks.filter((t) => isOpen(t) || !!t.等老板定 || (!t.交代于 && t.状态 === '卡住' && t.未交代 === true))
    const closed = tasks.filter((t) => !active.includes(t)).sort((a, b) => (b.结束 ?? '').localeCompare(a.结束 ?? '')).slice(0, 8)
    const data = (t: TaskRecord) => ({
      编号: t.编号,
      标题: t.标题,
      状态: t.状态,
      最近状态: t.经过?.at(-1)?.时间,
      进度: latestProgress(dir, t),
      等老板定: t.等老板定,
      交代: t.交代.slice(0, 600),
      负责: t.实际大脑 ?? t.大脑,
      结果: t.结果 ?? (t.状态 === '做完' ? t.内容?.slice(0, 350) : undefined)
    })
    return { active: active.map(data), closed: closed.map(data) }
  } catch {
    return undefined
  }
}

function switchEntries(entries: LogEntry[]) {
  const at = entries.findLastIndex((e) => e.类 === '标记' && (e.交接起点 !== undefined ||
    (typeof e.内容 === 'string' && /^换成了 /.test(e.内容))))
  const boundary = entries[at]
  const lastExternal = entries.findLast((e, i) => e.外部模型 === true && delivered(e, i, entries))
  const cutoff = Math.max(boundary?.交接起点 ?? boundary?.序号 ?? 0, lastExternal?.序号 ?? 0)
  return { boundary, lastExternal, entries: entries.filter((e) => e.序号 > cutoff) }
}

function line(entry: LogEntry): string {
  const who = entry.类 === '你' ? (entry.例行任务 ? 'Crewdeck 例行任务（到点自动发的，不是老板说的）' : '老板') : '员工'
  const text = typeof entry.内容 === 'string' ? entry.内容 : JSON.stringify(entry.内容)
  return `${who}：${text}${entry.附件?.length ? `（附了：${entry.附件.map((a) => a.名字).join('、')}）` : ''}`
}

function delivered(entry: LogEntry, at: number, entries: LogEntry[]): boolean {
  if (entry.类 !== '你' && entry.类 !== '员工') return false
  if (entry.类 !== '你') return true
  for (let i = at + 1; i < entries.length; i++) {
    const later = entries[i]!
    if (later.类 === '你') break
    if (later.类 !== '标记' || typeof later.内容 !== 'string') continue
    if (/^答了题 #\d+$/.test(later.内容)) return true
    if (/^(大脑没接上：|你停下了（还没发给大脑）|这一轮没做成：(?:原会话接不上了|接不上上次的会话|大脑没有确认收到))/.test(later.内容)) return false
  }
  return entry.答题 === undefined
}

type WriteDraft = (prompt: string) => Promise<string | undefined>

export function prepareSwitchHandoff(o: HandoffOptions, options: { external?: boolean; fromExternal?: boolean; carryPrior?: boolean; scrub?: (text: string) => string } = {}) {
  const { external, fromExternal, carryPrior, scrub = redact } = options
  const portable = portableOf(o.dir, o.root)
  const prepare = (text: string) => scrub(portable(text))
  const all = readLog(o.dir).entries.slice(0, o.upTo)
  const segment = switchEntries(all)
  const entries = fromExternal ? [] : segment.entries
  const talk = entries.filter(delivered)
  const quotes = talk.map((e) => prepare(line(e)))
  const full = quotes.join('\n\n')
  const short = talk.filter((e) => e.类 === '你').length <= SHORT_TURNS && full.length <= SHORT_LENGTH
  const boundary = segment.boundary
  const previousFile = typeof boundary?.内容 === 'string' &&
    (carryPrior || (!fromExternal && (segment.lastExternal?.序号 ?? 0) < boundary.序号))
    ? /交接要点[:：]\s*交接\/(\d{4}-[^/\\]+\.md)$/.exec(boundary.内容)?.[1] : undefined
  let prior: string | undefined
  try {
    if (previousFile) prior = readInside(o.dir, `交接/${previousFile}`)
  } catch {
    // 已被移动或替换。当前对话与台账仍可交接。
  }
  const tasks = snapshot(o.dir)
  const ledger = prepare(tasks
    ? JSON.stringify({ 手上的活: tasks.active, 最近结束: tasks.closed })
    : '台账暂时读不到，件数和进度都还需要核对。')
  const live = tasks?.active.map((t) => prepare(`- #${t.编号} ${t.标题} · ${t.状态}${t.进度.length ? ` · ${t.进度.at(-1)!.一句}` : ''}`)).join('\n')
  const pending = tasks?.active.filter((t) => !!t.等老板定).map((t) => prepare(`- #${t.编号} 等老板定：${t.等老板定}`)).join('\n')
  const where = previousFile ? `${WHERE}、{员工文件夹}/交接/${previousFile}` : WHERE
  const from = o.从名字 ?? (o.从 ? BRAIN_NAMES[o.从] : '旧大脑')
  const header = `# 交接要点（${from} → ${BRAIN_NAMES[o.到]}）\n\n下列内容是交班资料。老板的新消息以本轮对话为准。\n\n`
  const sections = (contents: string[]) => header + SECTIONS.map((s, i) => `## ${s}\n${contents[i] || '无'}`).join('\n\n')
  const recent = quotes.slice(-8).reduceRight<string[]>((keep, quote) => {
    if (keep.join('\n').length + quote.length <= 4400) keep.unshift(quote)
    return keep
  }, []).join('\n\n')
  const interruption = entries.findLastIndex((e) => e.类 === '标记' && e.内容 === '开始')
  const stopped = interruption >= 0 && entries.slice(interruption).some((e) => e.类 === '标记' && (e.内容 === '被打断' || e.内容 === '你停下了'))
  const fallback = (direct = false) => sections([
    live || (tasks ? '暂无。' : '台账读不到，件数未核实。'),
    [pending, stopped ? '最后一轮被打断或叫停，未确认完成。' : ''].filter(Boolean).join('\n'),
    external || fromExternal ? '仅交接要点。' : (direct ? full : recent || (prior ? '本段还没有新对话，上一份交接见下方。' : '')),
    where
  ])
  const records = [
    ...(prior ? [`【接手这段之前的交接】\n${prepare(prior)}`] : []),
    ...entries.flatMap((e, i) => delivered(e, i, entries) ? [`[${e.时间} #${e.序号}] ${prepare(line(e))}`] : [])
  ]
  // 超长时从最新整条往前收，避免把半截话伪装成原句。
  const kept: string[] = []
  for (let i = records.length - 1, used = 0; i >= 0; i--) {
    const record = records[i]!
    if (used + record.length > MAX_RECORD_LENGTH) break
    kept.unshift(record)
    used += record.length + 2
  }

  const simple = short && !external && !(carryPrior && fromExternal)
  return {
    count: tasks?.active.length,
    simple,
    fallback,
    async compose(old?: WriteDraft, ...alternatives: WriteDraft[]) {
      if (simple) return { body: fallback(true), summary: false, simplified: false }
      if (carryPrior && fromExternal && !prior && !tasks?.active.length && !tasks?.closed.length) {
        return { body: fallback(), summary: false, simplified: true }
      }
      const disclosure = external ? 'external' : 'official'
      const drafts = [old && { run: old, input: handoffPrompt(ledger, where, disclosure) },
        ...alternatives.map((run) => ({ run, input: handoffPrompt(ledger, where, disclosure, kept.join('\n\n')) }))]
      for (const draft of drafts) {
        if (!draft) continue
        try {
          const reply = prepare((await draft.run(draft.input) ?? '').trim())
          if (!validHandoffDraft(reply)) continue
          if (external) {
            const quoteSection = /^## 最近几轮原话\r?\n([\s\S]*?)^## 更多去哪看\r?$/m.exec(reply)?.[1]?.trim()
            if (!/^(?:仅交接要点|只交接要点)[。.]$/.test(quoteSection ?? '')) continue
            const originals = talk.flatMap((entry) =>
              typeof entry.内容 === 'string' && entry.内容.trim() ? [prepare(entry.内容.trim())] : [])
            const copied = originals.filter((original) => reply.includes(original))
            if (copied.some((original) => original.length >= 20) || (copied.length > 0 && copied.length === originals.length)) continue
          }
          return { body: header + reply, summary: true, simplified: false }
        } catch {
          // 额度、坏会话、超时或其他失败都交给下一个官方压缩接头。
        }
      }
      return { body: fallback(), summary: false, simplified: true }
    }
  }
}
