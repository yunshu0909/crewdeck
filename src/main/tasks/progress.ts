import { connectivity } from '../connectivity'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BRAIN_NAMES, LEGACY_BRAIN_NAMES, type BrainId, type TrayRecord, type TrayStatus, type TrayTask, type TrayView } from '../../shared/types'
import { readLog, readTail } from '../conversation/log'
import { readBook, stuckSince, type TaskBook, type TaskRecord } from './ledger'
import type { ModelCatalog } from './models'
import { commandTray } from './command-record'
import { viewablePage } from './pages'

const PROGRESS_LINE = /^\s*进度[:：]\s*(.+?)\s*$/
const KEEP_REPORTED_PROGRESS_MS = 60_000
type LiveProgress = {
  waitRoutine?: boolean
  waitWake?: boolean
  catalog?: Pick<ModelCatalog, 'get'>
  dshStep: (uuid: string) => string | undefined
  now: number
  relatedDirs?: () => string[]
  opened?: (page: string) => boolean
}
const FILE_LINE = /(?:^|[\s（(【「：:=])((?:~\/|\/)[^\s，。；、）)】」'"]+)/g
const URL_LINE = /https?:\/\/[^\s，。；、）)】」'"]+/g
const ORDER: Record<TrayStatus, number> = { 等你回答: 0, 卡住: 1, 被打断: 2, 在做: 3, 等员工定: 4, 排着: 5, 做完: 6, 在跑: 3, 跑完: 6, 没过: 6, 没跑起来: 6, 停掉: 6 }
/** 只读末尾这一段：托盘要的是最新进度，长活不用整份档案都读。 */
const TAIL_BYTES = 512 * 1024
const firstSeen = new Map<string, string | undefined>()
const bossSeen = new Map<string, string | undefined>()

const line1 = (text: string | undefined, max = 400): string => {
  const line = (text ?? '').split('\n').map((x) => x.trim()).find(Boolean) ?? ''
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/** 结案第一行只写「结果：」这种标签时，往下找第一句真正写了结果的。 */
const RESULT_LABEL = /^(?:结果|结论|做完|完成|验收页|交付物|交付路径|交付文件|总结|摘要)[:：]?$/
function resultLine(text: string): string {
  const rows = text.split('\n')
    .map((row) => row.trim().replace(/^#{1,6}\s*/, '').replace(/^[-*+]\s+/, '').trim())
    .filter(Boolean)
  const hit = rows.find((row) => !RESULT_LABEL.test(row))
  return line1(hit ?? rows[0] ?? text)
}

const brainName = (brain: string): string => BRAIN_NAMES[brain as BrainId] ?? LEGACY_BRAIN_NAMES[brain] ?? brain

/** 帮手对话里的进度句：只看「进度：」，不列每条命令（帮手没报时托盘写大白话，不露命令）。 */
function recordsOf(entries: ReturnType<typeof readTail>): TrayRecord[] {
  const 进度: TrayRecord[] = []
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
    if (c.种类 === '进度' && c.标题?.trim()) 进度.push({ 时间: entry.时间, 一句: c.标题.trim() })
  }
  return 进度
}

const stripTail = (s: string) => s.replace(/[.,;:，。；：、]+$/, '').trim()
const stripWrap = (s: string) => stripTail(s.replace(/^[`'"<\[(（【「]+/, '').replace(/[`'"\]>）)】」]+$/, '').trim())

function existingPage(candidate: string, base: string | undefined): string | undefined {
  // 字面的 # / ? 只有在扩展名之后才算页内锚点；`验收报告#2.html` 这种 # 是文件名的一部分。
  // 先处理字面锚点再解码：文件名里的 %23 是 # 本身，不是锚点。
  const cut = candidate.search(/[?#]/)
  const tail = cut >= 0 ? candidate.slice(cut + 1).split(/[?#]/)[0] ?? '' : ''
  const trimmed = cut >= 0 && !/\.html?$/i.test(tail) ? candidate.slice(0, cut) : candidate
  let decoded = trimmed
  try { decoded = decodeURIComponent(trimmed) } catch { /* 不是 URL 编码就照原样 */ }
  const p = decoded.startsWith('~/') ? path.join(os.homedir(), decoded.slice(2)) : decoded
  const file = path.isAbsolute(p) ? p : base ? path.resolve(base, p) : undefined
  if (!file || !/\.html?$/i.test(file) || !fs.existsSync(file)) return undefined
  return file
}

/** 同一份结案里常同时放新版验收页和「上一版」，带这些字样的链接不算最新。 */
const STALE_PAGE = /上一版|旧版|旧预览|旧验收|旧页面|仅供对照|上一轮/
/** 只认明确的新版标记；「更新」「新功能」里的新不算。 */
const NEW_VERSION = /新版|新验收页|最新版|最新验收页|新一版/

/** Markdown 链接：目标可以写成 <...>，也可以带一层括号；只认标签里的字，不把后面的字算进来。 */
const MD_LINK = /\[([^\]\n]*)\]\((?:<([^>\n]+)>|((?:[^()\n]|\([^()\n]*\))+))\)/g
const CODE_SPAN = /`([^`\n]+)`/g
const ABS_PATH = /(?:^|[\s（(【「：:，,；;=])((?:~\/|\/)[^\s，。；、,;）)】」'"]+)/g
/** 相对路径：中文文件名、带 #锚点 的也认；扩展名后面不能再跟 .bak 这类尾巴。 */
const REL_PATH = /(?:^|[\s（(【「：:，,；;=])([^\s，。；、,;：:（）()【「」\[\]<>'"]*\.html?)(?![\w.~-])(?![?#][^\s，。；、,;：:（）()【「」\[\]<>'"]*\.html?)/gi
const URL_PATH = /(https?:\/\/[^\s，。；、）)】」'"]+)/g

interface PageHit {
  target: string
  stale: boolean
  fresh: boolean
  near: boolean
  fallback: boolean
  order: number
}

/** 同一句里从上一个分号/句号之后算起，免得把前一条的「上一版」算到后一条头上。 */
function clauseBefore(line: string, from: number, start: number): string {
  const raw = line.slice(from, start)
  const cut = Math.max(raw.lastIndexOf('；'), raw.lastIndexOf(';'), raw.lastIndexOf('，'), raw.lastIndexOf(','), raw.lastIndexOf('。'))
  return cut >= 0 ? raw.slice(cut + 1) : raw
}

function clauseAfter(line: string, end: number, next: number): string {
  const raw = line.slice(end, next)
  const cut = raw.search(/[；;。]/)
  return cut >= 0 ? raw.slice(0, cut) : raw
}

/** 一行里所有能当验收页的地址，带「旧版/新版」标记；顺序按出现在行里的先后。 */
function pageHits(line: string): PageHit[] {
  const hits: PageHit[] = []
  let order = 0
  const add = (target: string, from: number, start: number, end: number, next: number, label = '', fallback = false) => {
    const before = clauseBefore(line, from, start)
    const self = before + label
    const after = clauseAfter(line, end, next)
    // 逗号后面是「上一版预览：」这种给下一条链接的标签时，不算到当前链接头上
    const tail = after.slice(Math.max(after.lastIndexOf('，'), after.lastIndexOf(',')) + 1)
    const afterMarks = /[:：]\s*$/.test(tail) ? '' : after
    const freshSelf = NEW_VERSION.test(self) || /^新(?:版|页)?$/.test(label.trim())
    const raw = stripWrap(target)
    hits.push({
      target: raw,
      // 链接自己标了新版时，后面括号里「替换上一版」这类说明不算旧版
      stale: STALE_PAGE.test(self) || (STALE_PAGE.test(afterMarks) && !freshSelf),
      fresh: freshSelf || NEW_VERSION.test(afterMarks),
      near: before.includes('验收页') || label.includes('验收页') || (/^https?:\/\//i.test(raw) && raw.includes('验收')),
      fallback,
      order: order++
    })
  }

  const links = [...line.matchAll(MD_LINK)]
  let prevEnd = 0
  for (let i = 0; i < links.length; i++) {
    const m = links[i]!
    const start = m.index ?? 0
    const end = start + m[0].length
    add(m[2] ?? m[3] ?? '', prevEnd, start, end, links[i + 1]?.index ?? line.length, m[1] ?? '')
    prevEnd = end
  }

  const codes = [...line.matchAll(CODE_SPAN)]
  prevEnd = 0
  for (let i = 0; i < codes.length; i++) {
    const m = codes[i]!
    const start = m.index ?? 0
    const end = start + m[0].length
    add(m[1]!, prevEnd, start, end, codes[i + 1]?.index ?? line.length)
    prevEnd = end
  }

  const bare = (pattern: RegExp) => {
    const rows = [...line.matchAll(pattern)]
    let from = 0
    for (let i = 0; i < rows.length; i++) {
      const m = rows[i]!
      const start = (m.index ?? 0) + (m[0].length - m[1]!.length)
      const end = (m.index ?? 0) + m[0].length
      add(m[1]!, from, start, end, rows[i + 1]?.index ?? line.length)
      from = end
    }
  }
  bare(ABS_PATH)
  bare(REL_PATH)
  bare(URL_PATH)

  const rest = /验收页[:：]\s*(.+)$/.exec(line)?.[1]
  if (rest) {
    const start = line.indexOf(rest)
    add(rest, 0, start, start + rest.length, line.length, '', true)
  }
  return hits
}

function resolvePageHit(hit: PageHit, base: string | undefined): PageHit | undefined {
  if (/^https?:\/\//i.test(hit.target)) return { ...hit, target: stripTail(hit.target) }
  const file = existingPage(hit.target, base)
  return file ? { ...hit, target: file } : undefined
}

/** 一行里选最像验收页的那个：先新的，再挨着「验收页」的，最后才是第一个；带旧版字样的不考虑。 */
function bestPage(hits: PageHit[]): PageHit | undefined {
  const usable = hits.filter((hit) => !hit.stale)
  return usable.find((hit) => !hit.fallback && hit.fresh) ?? usable.find((hit) => !hit.fallback && hit.near) ??
    usable.find((hit) => !hit.fallback) ?? usable.find((hit) => hit.near) ?? usable[0]
}

/**
 * 从结案内容里认验收页：只认明确写着「验收页」的那一行（普通写法、行内代码、Markdown 链接都行），
 * 或带「验收」字样的网址；相对路径按这件活自己的目录算，本机文件要真存在。源码、日志、没标验收的
 * HTML 都不猜。同一份结案里新旧两版都写着「验收页」时，挑标了「新」或没被标成旧版的那个。
 */
export function verdictPage(text: string | undefined, base?: string): string | undefined {
  if (!text) return undefined
  const lines = text.split('\n')
  const best: PageHit[] = []
  // 先看明确写「验收页」的行，再看只带「验收」字样的网址：正文里的团队验收索引不能盖过下一行的验收页
  for (const line of [...lines.filter((l) => l.includes('验收页')), ...lines.filter((l) => !l.includes('验收页'))]) {
    // 「验收页更新说明」是附在旁边的说明，不是验收页本身
    if (/^\s*(?:[-*+]\s*)?验收页(?:的)?(?:更新|变更|改动)(?:说明|记录|日志)/.test(line)) continue
    const has = line.includes('验收页')
    const resolved = pageHits(line).map((hit) => resolvePageHit(hit, base)).filter((hit): hit is PageHit => !!hit)
    // 没写「验收页」的行，只认带「验收」字样的网址（帮手的旧写法）
    const usable = resolved.filter((hit) => !hit.stale && (has || (/^https?:\/\//i.test(hit.target) && hit.target.includes('验收'))))
    const one = bestPage(usable)
    if (one) best.push(one)
  }
  const chosen = best.find((hit) => hit.fresh) ?? best.find((hit) => hit.near) ?? best[0]
  if (chosen) return chosen.target
  // 帮手只写「交付物/交付路径」的：把所有交付行放在一起看，去重后只剩一个才出按钮；标了旧版的不算
  const delivery = new Set<string>()
  for (const line of lines) {
    if (!/交付物|交付路径|交付文件/.test(line)) continue
    // 只写一个目标时整段拿来试（中文名、空格、括号都能认）；有列表标点就不猜
    const rest = /(?:交付物|交付路径|交付文件)[:：]\s*(.+)$/.exec(line)?.[1]
    if (rest && !/[；;，,]/.test(rest)) {
      const whole = existingPage(stripWrap(rest), base)
      if (whole) {
        delivery.add(whole)
        continue
      }
    }
    for (const hit of pageHits(line)) {
      if (hit.stale) continue
      const file = resolvePageHit(hit, base)
      if (!file || !/\.html?(?:$|[?#])/i.test(file.target)) continue
      delivery.add(file.target)
    }
  }
  return delivery.size === 1 ? [...delivery][0] : undefined
}

function helperDir(dir: string, task: TaskRecord): string {
  return path.join(dir, '活', task.UUID)
}

/** 做了多久从这件第一条帮手记录算；旧活没有开工时间也一样。读一次就记住，刷新时不用回回重读整份。 */
export function firstTime(dir: string, task: TaskRecord): string | undefined {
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
  if (task.状态 === '被打断') return '被打断'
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
              : row.状态 === '被打断'
                ? '被重启打断'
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

function mergeProgress(task: TaskRecord, entries: ReturnType<typeof readTail>): TrayRecord[] {
  const mine = recordsOf(entries)
  const saved = (task.进度记录 ?? []).map((row) => ({ 时间: row.时间, 一句: row.一句 }))
  const seen = new Set<string>()
  return [...saved, ...mine]
    .filter((row) => {
      const key = row.时间 + '\0' + row.一句
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .sort((a, b) => new Date(a.时间).getTime() - new Date(b.时间).getTime())
}

/** 交接和托盘使用同一份已报告的进度证据。 */
export function handoffProgress(dir: string, task: TaskRecord): TrayRecord[] {
  try {
    return mergeProgress(task, readTail(helperDir(dir, task)))
  } catch {
    return mergeProgress(task, [])
  }
}

function trayTask(dir: string, task: TaskRecord, ownBrain: BrainId, bossAt: string | undefined, work: string | undefined, live?: LiveProgress): TrayTask | undefined {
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
  const 进度 = mergeProgress(task, entries)
  const latest = 进度.at(-1)
  const 状态 = statusOf(task)
  const automatic = 状态 === '在做' && live && (!latest || live.now - Date.parse(latest.时间) >= KEEP_REPORTED_PROGRESS_MS)
    ? live.dshStep(task.UUID)
    : undefined
  // 帮手在结案里明写的验收页（本机 HTML 绝对路径）直接打开；写了字段就只认它，不再退回正文
  const 有页字段 = task.验收页 !== undefined
  const 明写页 = 有页字段 ? viewablePage(task.验收页!) : undefined
  const ask = line1(task.等老板定)
  const question = line1(task.内容)
  const 一句 = 状态 === '等你回答' && ask
    ? `问你：${ask}`
    : task.状态 === '被打断'
      ? '被重启打断，等员工接着安排'
      : task.状态 === '卡住' && question
      ? `原因：${question}`
      : task.状态 === '等员工回答' && question
        ? `问员工：${question}`
        // 做完那行写结案的结果一句（帮手明写的「结果」优先），不写做完前最后一条进度
        : task.状态 === '做完' && task.结果
          ? line1(task.结果)
          : task.状态 === '做完' && task.内容
            ? resultLine(task.内容)
            : automatic ?? latest?.一句 ?? (task.状态 === '排队' ? '等开工' : task.状态 === '在做' ? '在干活（没报进度）' : '')
  const 开始 = firstTime(dir, task) ?? task.经过?.find(row => row.状态 === '在做')?.时间
  const 卡住于 = 状态 === '卡住' ? stuckSince(task) : undefined
  const 结束 = task.状态 === '做完' || task.状态 === '被打断' || task.状态 === '卡住' ? doneAt : undefined
  const history = historyOf(task)
  const records = history.length
    ? [...history, ...进度].sort((a, b) => new Date(a.时间).getTime() - new Date(b.时间).getTime())
    : [
        ...(开始 ? [{ 时间: 开始, 一句: '开工' }] : []),
        ...进度,
        ...(doneAt && (task.状态 === '做完' || task.状态 === '被打断' || task.状态 === '卡住' || task.状态 === '等员工回答')
          ? [{
              时间: doneAt,
              一句: task.等老板定
                ? `等你回答${question ? `：${question}` : ''}`
                : task.状态 === '等员工回答'
                  ? `等员工定${question ? `：${question}` : ''}`
                  : task.状态 === '被打断'
                    ? '被重启打断'
                    : task.状态 === '卡住'
                    ? `卡住${question ? `：${question}` : ''}`
                    : `做完${question ? `：${question}` : ''}`
            }]
          : [])
      ]
  const 大脑 = task.大脑 ?? task.实际大脑 ?? task.会话?.brain ?? ownBrain
  // 点名 Claude 简称时，用这次开工确认的同系列版本，不拿今天的版本补旧活。
  const resolved = 大脑 === 'claude' && task.模型 && task.实际模型?.startsWith(`claude-${task.模型}-`)
  const 模型 = resolved ? task.实际模型 : task.模型 ?? task.实际模型
  const 思考 = task.思考 ?? task.实际思考
  const 模型名 = 模型 && live?.catalog?.get(大脑)?.find(m => m.id === 模型)?.名字
  return {
    编号: task.编号,
    标题: task.标题,
    状态,
    网络提示: 状态 === '在做' || 状态 === '排着' || (状态 === '被打断' && task.等联网)
      ? connectivity.tray(状态 !== '在做' && task.等联网 !== '续接', !!task.自动续接) : undefined,
    进度: 一句,
    大脑: brainName(大脑),
    ...(模型 ? { 模型 } : {}),
    ...(模型名 ? { 模型名 } : {}),
    ...(模型 && 思考 ? { 思考 } : {}),
    ...(开始 ? { 开始 } : {}),
    ...(结束 ? { 结束 } : {}),
    ...(卡住于 ? { 卡住于 } : {}),
    ...(task.状态 === '做完'
      ? { 验收页: 有页字段 ? 明写页 : (task.内容 ? verdictPage(task.内容, task.目录 ?? work) : undefined) }
      : {}),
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
export function readTray(dir: string, ownBrain: BrainId, work?: string, live?: LiveProgress): TrayView {
  let book: TaskBook
  try {
    book = readBook(dir)
  } catch {
    return { 任务: [] }
  }
  // 新账有「老板上次发话」就只认它：排队消息记的是老板写下它的时刻，不能拿送达入档的更晚时间盖掉。
  // 旧账没这个字段，才回主对话里找他最后一句。
  const bossAt = book.老板上次发话 ?? lastBossAt(dir)
  const commands = (book.命令 ?? [])
    .filter(row => !row.交代于 || !bossAt || bossAt < row.交代于)
    .map(commandTray)
  const rank = (t: TrayTask) => t.命令 && t.状态 !== '在跑' ? 6 : ORDER[t.状态]
  const tasks = book.活
    .map((task) => trayTask(dir, task, ownBrain, bossAt, work, live))
    .filter((task): task is TrayTask => !!task)
    .concat(commands)
    .sort((a, b) => (rank(a) - rank(b)) || (a.编号 - b.编号))
  // 同一员工的发话只影响「待验收」，不替另一段对话收起整行。没有候选项就不读其他台账。
  const completed = tasks.filter(task => task.状态 === '做完' && task.验收页)
  if (completed.length) {
    let replied = bossAt
    for (const other of live?.relatedDirs?.() ?? []) {
      if (other === dir) continue
      try {
        const at = readBook(other).老板上次发话 ?? lastBossAt(other)
        if (at && (!replied || at > replied)) replied = at
      } catch {
        // 一份分身台账读不了，不影响当前对话。
      }
    }
    for (const task of completed) {
      if (replied && task.结束 && replied >= task.结束) continue
      if (!live?.opened?.(task.验收页!)) task.待验收 = true
    }
  }
  // 例行任务和内部唤醒不另造台账卡，只在等网时借用同一行状态。台账编号始终为正数。
  const wait = (编号: number, 标题: string) => {
    const 网络提示 = connectivity.tray(true)
    if (网络提示) tasks.push({ 编号, 标题, 状态: '排着', 网络提示, 进度: 网络提示, 大脑: brainName(ownBrain), 记录: [] })
  }
  if (live?.waitRoutine) wait(-1, '例行任务')
  if (live?.waitWake) wait(-2, '后台资料')
  return { 任务: tasks }
}
