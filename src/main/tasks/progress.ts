import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BRAIN_NAMES, LEGACY_BRAIN_NAMES, type BrainId, type TrayRecord, type TrayStatus, type TrayTask, type TrayView } from '../../shared/types'
import { readLog, readTail } from '../conversation/log'
import { readBook, type TaskBook, type TaskRecord } from './ledger'

const PROGRESS_LINE = /^\s*进度[:：]\s*(.+?)\s*$/
const FILE_LINE = /(?:^|[\s（(【「：:=])((?:~\/|\/)[^\s，。；、）)】」'"]+)/g
const URL_LINE = /https?:\/\/[^\s，。；、）)】」'"]+/g
const STEP_VERB: Record<string, string> = { 命令: '跑完', 读文件: '读完', 改文件: '改完', 其他: '做完' }
const ORDER: Record<TrayStatus, number> = { 等你回答: 0, 卡住: 1, 在做: 2, 等员工定: 3, 排着: 4, 做完: 5 }
/** 只读末尾这一段：托盘要的是最新进度，长活不用整份档案都读。 */
const TAIL_BYTES = 512 * 1024
const firstSeen = new Map<string, string | undefined>()
const bossSeen = new Map<string, string | undefined>()

const line1 = (text: string | undefined, max = 400): string => {
  const line = (text ?? '').split('\n').map((x) => x.trim()).find(Boolean) ?? ''
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

const brainName = (brain: string): string => BRAIN_NAMES[brain as BrainId] ?? LEGACY_BRAIN_NAMES[brain] ?? brain

/** 帮手对话里的进度句、做完的一步。只看「进度：」和状态点，不列每条命令。 */
function recordsOf(entries: ReturnType<typeof readTail>): { 进度: TrayRecord[]; 最后一步?: TrayRecord } {
  const 进度: TrayRecord[] = []
  let 最后一步: TrayRecord | undefined
  for (const entry of entries) {
    if (entry.类 === '员工' && typeof entry.内容 === 'string') {
      for (const line of entry.内容.split('\n')) {
        const m = PROGRESS_LINE.exec(line)
        if (m?.[1] && m[1].trim()) 进度.push({ 时间: entry.时间, 一句: m[1].trim() })
      }
      continue
    }
    if (entry.类 !== '过程') continue
    const c = (entry.内容 ?? {}) as { 种类?: string; 标题?: string }
    if (!c.标题?.trim()) continue
    if (c.种类 === '进度') 进度.push({ 时间: entry.时间, 一句: c.标题.trim() })
    else 最后一步 = { 时间: entry.时间, 一句: `刚${STEP_VERB[c.种类 ?? ''] ?? '做完'}：${c.标题.trim()}` }
  }
  return { 进度, 最后一步 }
}

const stripTail = (s: string) => s.replace(/[.,;:，。；：、]+$/, '').trim()
const stripWrap = (s: string) => stripTail(s.replace(/^[`'"<\[(（【「]+/, '').replace(/[`'"\]>）)】」]+$/, '').trim())

function existingPage(candidate: string, base: string | undefined): string | undefined {
  let decoded = candidate
  try { decoded = decodeURIComponent(candidate) } catch { /* 不是 URL 编码就照原样 */ }
  const p = decoded.startsWith('~/') ? path.join(os.homedir(), decoded.slice(2)) : decoded
  const file = path.isAbsolute(p) ? p : base ? path.resolve(base, p) : undefined
  if (!file || !/\.html?$/i.test(file) || !fs.existsSync(file)) return undefined
  return file
}

function candidateOf(line: string): string | undefined {
  const at = line.indexOf('验收页')
  const links = [...line.matchAll(/\]\(([^)\n]+)\)/g)]
  // 同一行既有旧预览又有验收页：取「验收页」字后面那个链接（后面的验收页优先）
  let chosen: RegExpMatchArray | undefined
  let prevEnd = 0
  for (const m of links) {
    if (line.slice(prevEnd, m.index ?? 0).includes('验收页')) chosen = m
    prevEnd = (m.index ?? 0) + m[0].length
  }
  if (chosen) return stripWrap(chosen[1]!)
  const after = links.find((m) => (m.index ?? 0) > at)
  if (after) return stripWrap(after[1]!)
  let code: RegExpMatchArray | undefined
  prevEnd = 0
  for (const m of [...line.matchAll(/`([^`\n]+)`/g)]) {
    if (line.slice(prevEnd, m.index ?? 0).includes('验收页')) code = m
    prevEnd = (m.index ?? 0) + m[0].length
  }
  if (code) return stripWrap(code[1]!)
  const rest = /验收页[:：]\s*(.+)$/.exec(line)?.[1]
  if (rest) return stripWrap(rest)
  const before = links.filter((m) => (m.index ?? 0) < at).at(-1)
  if (before) return stripWrap(before[1]!)
  return links[0] ? stripWrap(links[0][1]!) : undefined
}

/**
 * 从结案内容里认验收页：只认明确写着「验收页」的那一行（普通写法、行内代码、Markdown 链接都行），
 * 或带「验收」字样的网址；相对路径按这件活自己的目录算，本机文件要真存在。源码、日志、没标验收的
 * HTML 都不猜。
 */
export function verdictPage(text: string | undefined, base?: string): string | undefined {
  if (!text) return undefined
  const lines = text.split('\n')
  for (const line of lines) {
    if (!line.includes('验收页')) continue
    const first = candidateOf(line)
    if (first && /^https?:\/\//i.test(first)) return stripTail(first)
    for (const raw of [first, ...(line.match(FILE_LINE) ?? [])]) {
      if (!raw) continue
      const hit = existingPage(stripWrap(raw), base)
      if (hit) return hit
    }
    for (const url of line.match(URL_LINE) ?? []) if (url.includes('验收')) return stripTail(url)
  }
  for (const line of lines) for (const url of line.match(URL_LINE) ?? []) if (url.includes('验收')) return stripTail(url)
  // 帮手只写「交付物/交付路径」的：只认其中唯一一个真实存在的 .html，多个不猜
  const delivery = new Set<string>()
  for (const line of lines) {
    if (!/交付物|交付路径|交付文件/.test(line)) continue
    for (const url of line.match(URL_LINE) ?? []) if (/\.html?(?:$|[?#])/i.test(url)) delivery.add(stripTail(url))
    for (const m of line.matchAll(FILE_LINE)) {
      const hit = existingPage(stripWrap(m[1]!), base)
      if (hit) delivery.add(hit)
    }
  }
  return delivery.size === 1 ? [...delivery][0] : undefined
}

function helperDir(dir: string, task: TaskRecord): string {
  return path.join(dir, '活', task.UUID)
}

/** 做了多久从这件第一条帮手记录算；旧活没有开工时间也一样。读一次就记住，刷新时不用回回重读整份。 */
function firstTime(dir: string, task: TaskRecord): string | undefined {
  const key = helperDir(dir, task)
  const known = firstSeen.get(key)
  if (known) return known
  let at: string | undefined
  try {
    at = readLog(key).entries[0]?.时间
  } catch {
    at = undefined
  }
  if (at) firstSeen.set(key, at)
  return at
}

function statusOf(task: TaskRecord): TrayStatus {
  if (task.等老板定) return '等你回答'
  if (task.状态 === '排队') return '排着'
  if (task.状态 === '在做') return '在做'
  if (task.状态 === '等员工回答') return '等员工定'
  if (task.状态 === '卡住') return '卡住'
  return '做完'
}

/** 台账里记的状态变化：几点开工、等员工定、等你回答、老板答过、做完、卡住。 */
function historyOf(task: TaskRecord): TrayRecord[] {
  const out: TrayRecord[] = []
  let started = false
  for (const row of task.经过 ?? []) {
    const question = line1(row.文本 ?? task.内容)
    const 一句 = row.状态 === '在做'
      ? (started ? '接着做' : '开工')
      : row.状态 === '排队'
        ? '排着'
        : row.状态 === '等员工回答'
          ? `等员工定${question ? `：${question}` : ''}`
          : row.状态 === '等老板定'
            ? `等你回答${question ? `：${question}` : ''}`
            : row.状态 === '老板回答'
              ? '老板回答'
              : row.状态 === '卡住'
                ? `卡住${question ? `：${question}` : ''}`
                : row.状态 === '做完'
                  ? `做完${question ? `：${question}` : ''}`
                  : '不做了'
    if (row.状态 === '在做') started = true
    out.push({ 时间: row.时间, 一句 })
  }
  return out
}

function trayTask(dir: string, task: TaskRecord, ownBrain: BrainId, bossAt: string | undefined, work: string | undefined): TrayTask | undefined {
  if (task.状态 === '不做了') return undefined
  let entries: ReturnType<typeof readTail> = []
  try {
    entries = readTail(helperDir(dir, task))
  } catch {
    entries = []
  }
  const lastAt = entries.at(-1)?.时间
  const doneAt = task.结束 ?? lastAt
  if (task.状态 === '做完' && !task.等老板定) {
    const reportAt = task.交代于
    // 2A：员工汇报过、老板在这之后发话才收起。还没汇报（未交代）的新活，老板问别的事不能收。
    if (reportAt && bossAt && bossAt >= reportAt) return undefined
    if (!reportAt && task.未交代 !== true && bossAt && doneAt && bossAt >= doneAt) return undefined
  }
  const mine = recordsOf(entries)
  const saved = (task.进度记录 ?? []).map((row) => ({ 时间: row.时间, 一句: row.一句 }))
  const seen = new Set<string>()
  const 进度 = [...saved, ...mine.进度]
    .filter((row) => {
      const key = row.时间 + '\0' + row.一句
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .sort((a, b) => new Date(a.时间).getTime() - new Date(b.时间).getTime())
  const latest = 进度.at(-1)?.一句
  const 状态 = statusOf(task)
  const ask = line1(task.等老板定)
  const question = line1(task.内容)
  const 一句 = 状态 === '等你回答' && ask
    ? `问你：${ask}`
    : task.状态 === '卡住' && question
      ? `原因：${question}`
      : task.状态 === '等员工回答' && question
        ? `问员工：${question}`
        : latest ?? mine.最后一步?.一句 ?? (task.状态 === '排队' ? '等前一件做完' : '')
  const 开始 = firstTime(dir, task)
  const 结束 = task.状态 === '做完' || task.状态 === '卡住' ? doneAt : undefined
  const history = historyOf(task)
  const records = history.length
    ? [...history, ...进度].sort((a, b) => new Date(a.时间).getTime() - new Date(b.时间).getTime())
    : [
        ...(开始 ? [{ 时间: 开始, 一句: '开工' }] : []),
        ...进度,
        ...(doneAt && (task.状态 === '做完' || task.状态 === '卡住' || task.状态 === '等员工回答')
          ? [{
              时间: doneAt,
              一句: task.等老板定
                ? `等你回答${question ? `：${question}` : ''}`
                : task.状态 === '等员工回答'
                  ? `等员工定${question ? `：${question}` : ''}`
                  : task.状态 === '卡住'
                    ? `卡住${question ? `：${question}` : ''}`
                    : `做完${question ? `：${question}` : ''}`
            }]
          : [])
      ]
  const 大脑 = task.大脑 ?? task.实际大脑 ?? task.会话?.brain
  return {
    编号: task.编号,
    标题: task.标题,
    状态,
    进度: 一句,
    大脑: 大脑 ? brainName(大脑) : BRAIN_NAMES[ownBrain],
    ...(开始 ? { 开始 } : {}),
    ...(结束 ? { 结束 } : {}),
    ...(task.状态 === '做完' && task.内容 ? { 验收页: verdictPage(task.内容, task.目录 ?? work) } : {}),
    记录: records
  }
}

/** 旧账没有「老板上次发话」：从主对话整份找他最后一句的时间（只走旧账，读一次记住）。 */
function lastBossAt(dir: string): string | undefined {
  if (bossSeen.has(dir)) return bossSeen.get(dir)
  let at: string | undefined
  try {
    at = readLog(dir).entries.filter((e) => e.类 === '你').at(-1)?.时间
  } catch {
    at = undefined
  }
  bossSeen.set(dir, at)
  return at
}

/**
 * 一位员工（总管、普通员工、分身都算）手上的活：标题、状态、交给哪家大脑来自它自己的台账；
 * 最新进度和做活时间来自帮手的工作记录；验收页从结案内容里认。整本台账读不出时返回空，不拖垮窗口。
 */
export function readTray(dir: string, ownBrain: BrainId, work?: string): TrayView {
  let book: TaskBook
  try {
    book = readBook(dir)
  } catch {
    return { 任务: [] }
  }
  // 新账有「老板上次发话」就只认它：排队消息记的是老板写下它的时刻，不能拿送达入档的更晚时间盖掉。
  // 旧账没这个字段，才回主对话里找他最后一句。
  const bossAt = book.老板上次发话 ?? lastBossAt(dir)
  const tasks = book.活
    .map((task) => trayTask(dir, task, ownBrain, bossAt, work))
    .filter((task): task is TrayTask => !!task)
    .sort((a, b) => (ORDER[a.状态] - ORDER[b.状态]) || (a.编号 - b.编号))
  return { 任务: tasks }
}
