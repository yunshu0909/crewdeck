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
export const WAIT_CHAT = '网络断了，联网后接着做'
const CUT = '这一轮被打断了，没有自动接着做'

/** Codex 的一个对话同一时间只许一个写入者：另一个 Codex 程序（比如 ChatGPT App）拿着锁时它这么回。 */
export const CODEX_WRITER_LOCK_ZH = '这个对话正被另一个 Codex 程序（比如 ChatGPT App）占着，退出它或换个大脑'
const WRITER_LOCK = /already has an active writer/i
const WRITER_LOCK_ZH = /这个对话正被另一个 Codex 程序（比如 ChatGPT App）占着/

/** 这句报错是不是「这个 Codex 对话被别的程序占着」。英文原文和译好的中文都认。 */
export function codexWriterLock(text: string): boolean {
  return WRITER_LOCK.test(text) || WRITER_LOCK_ZH.test(text)
}

/** 译成中文时可以带的信息。 */
export interface BrainErrorOptions {
  /** 大脑面板里给这位员工的其他大脑选过模型的，写它们的显示名（按想提示的顺序）。 */
  别的大脑?: string[]
  /** 报错的是哪一个大脑：登录失效时按它说清怎么恢复。 */
  脑?: 'claude' | 'codex' | 'dsh' | 'agy'
  /** 这一轮实际接的第三方模型那家的名字（Claude Code 接 DeepSeek、智谱等）：登录失效时指向它的 Key，不叫人去登录官方账号。 */
  供应商?: string
}

/** 千帆 Token Plan 的限流和月额度用尽都报 HTTP 429、`type` 都写 quota_exceeded：
 *  `type` 只是错误类别，不能当额度用尽的证据，先把它从报文里去掉再认额度。 */
const stripType = (s: string) => s.replace(/["']?type["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,}\]]+)/gi, ' ')

/** 余额、赠金真没了：这几句没有歧义。 */
const QUOTA_STRONG = [
  /insufficient[_ ]?(?:balance|quota|funds|credits?)/i,
  /\bout of credits?\b/i,
  /\bcredit balance is too low\b/i,
  /\bcredits? (?:have )?(?:run out|ran out)\b/i,
  /\bspend (?:cap|limit)\b/i,
  /余额不足/
]

/** 明确写了请求频率的词：同句哪怕带 quota_exceeded 也按限流算。 */
const RATE_STRONG = [
  /rate[ _-]?limit/i,
  /\btoo many requests\b/i,
  /请求太频繁/
]

/** 额度/用量真的用尽（先去掉 `type` 类别再看）。 */
const QUOTA = [
  // 只认「你（确实）撞上了…上限」；「你没有撞上用量上限」这种临时限流报文里的否定句不算。
  /you(?:'ve|’ve| have)\s+hit your[^.\n]{0,40}?limit/i,
  /\busage limit (?:reached|exceeded|exhausted)\b/i,
  /\b(?:5-hour|weekly|daily|monthly)[ _-]?limit\b/i,
  // 千帆这类业务编码可能拼在长串里：token_plan_person_quota_exceeded。
  /\bquota (?:exceeded|exhausted)\b/i,
  /quota[_ ][^.\n]{0,16}?(?:exceeded|exhausted)/i,
  // DeepSeek 网关只留 HTTP 状态码时也认 402（要付钱）。
  /(?:request failed|request rejected|http|status|error|code|failed)\s*[:=(]?\s*\b402\b/i
]

/** 只写着恢复时间的（「try again at 2:10」）：最后才认，免得把限流报文里的「过 30 秒再试」当成额度恢复。 */
const QUOTA_RECOVER = [
  /\btry again (?:at|after)\s+(?:\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?|[A-Z][a-z]+\.?\s+\d{1,2})/i
]

/** 只留 HTTP 429 时按请求太频繁算：额度用尽一般另有字样；同句有额度字样时上面的 QUOTA 先认出来。 */
const RATE_429 = [
  /(?:request failed|request rejected|http|status|error|code|failed)\s*[:=(]?\s*\b429\b/i
]

/** 请求太频繁时托盘和员工收到的那一句。 */
export const 限流的话 = '请求太频繁，暂时限流，这一轮已停住'

/** 三家大脑报「登录失效」的说法（只认英文原文；Crewdeck 自己写好的中文不动）。 */
const LOGIN = [
  /please (?:run |use )?[^\n]{0,20}\blog ?in\b/i,
  /\bnot logged in\b/i,
  /\blogin required\b/i,
  /\bauthentication[_ ](?:error|fails|failed)\b/i,
  /\binvalid (?:api[ _-]?key|x-api-key)\b/i,
  /\bunauthorized\b/i,
  /\boauth[^\n]{0,24}(?:expired|invalid|revoked)\b/i,
  /\btoken[^\n]{0,16}expired\b/i,
  /\bsession[^\n]{0,16}expired\b/i,
  // 登录本身到期（不是临时刷新失败）。
  /\blogin[^\n]{0,24}(?:expired|reached its time limit|hit its time limit)\b/i,
  /\bthis login reached its time limit\b/i,
  // Codex 已登录会话里刷新令牌失败的说法：撤销、已被用过、换了账号、未知原因。
  /\brefresh token\b[^\n]{0,80}\b(?:revoked|expired|invalid|used)\b/i,
  /\baccess token\b[^\n]{0,60}(?:could not|can't|failed)[^\n]{0,30}refresh/i,
  /\berror refreshing your authentication token\b/i,
  /\bsigned in (?:to )?another account\b/i,
  // 真登录失效才认；「另一个 Claude Code 进程正在刷新」「磁盘满了」这类同句里带 sign in again 的提示不能当成登录失效。
  /\bauthentication required\b/i,
  /^sign in again to continue\b/i,
  // HTTP 401 只在明确的报文位置认；路径或编号里正好有 401 的普通报错不当登录失效。
  /^API Error:\s*401\b/i,
  /\bHTTP\s*401\b/i,
  /\b401\s+Unauthorized\b/i,
  /(?:request failed|request rejected|http|status|error|code|failed)\s*[:=(]?\s*\b401\b/i
]

/** 已经是我们写好的中文说明：不再翻一遍（重开页面、同一句话反复认时要原样）。 */
const OUR_NOTICE = /^(?:额度用完了|请求太频繁|大脑登录失效了|Antigravity 暂时限流|[^，]{1,40} 的 Key 用不了了)/

/** 登录刷新撞上别的进程、磁盘满：这是临时故障，后面哪怕跟着「重新登录」也不能当成登录失效。 */
const AUTH_TRANSIENT = [
  /could not refresh your login because another claude code process is refreshing it/i,
  /another claude code process is refreshing it or exited mid-refresh/i,
  /could not refresh your login: the disk that holds the claude code config directory/i,
  /failed to refresh oauth token: the disk that holds the claude code config directory/i
]

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12
}
const WEEKDAYS: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 }

interface ResetAt {
  year?: number
  month?: number
  day?: number
  /** 只写了星期几（resets Mon 12:00am）时的 0～6，0 是周日。 */
  weekday?: number
  hour: number
  minute: number
  /** 报错里写的时区；没写就用这台电脑的时区。 */
  zone?: string
}

function zoneOf(raw?: string): string | undefined {
  if (!raw) return undefined
  const s = raw.trim().toLowerCase()
  const named: Record<string, string> = {
    utc: 'UTC',
    gmt: 'UTC',
    'asia/shanghai': 'Asia/Shanghai',
    'asia/chongqing': 'Asia/Shanghai',
    'asia/harbin': 'Asia/Shanghai',
    beijing: 'Asia/Shanghai',
    'china standard time': 'Asia/Shanghai',
    cst: 'Asia/Shanghai',
    pt: 'America/Los_Angeles',
    pst: 'America/Los_Angeles',
    pdt: 'America/Los_Angeles',
    'pacific time': 'America/Los_Angeles',
    'america/los_angeles': 'America/Los_Angeles',
    et: 'America/New_York',
    est: 'America/New_York',
    edt: 'America/New_York',
    'eastern time': 'America/New_York',
    'america/new_york': 'America/New_York',
    jst: 'Asia/Tokyo',
    'asia/tokyo': 'Asia/Tokyo',
    sgt: 'Asia/Singapore',
    'asia/singapore': 'Asia/Singapore',
    cet: 'Europe/Berlin',
    cest: 'Europe/Berlin',
    'europe/berlin': 'Europe/Berlin',
    'gmt+1': 'Europe/London',
    bst: 'Europe/London',
    'europe/london': 'Europe/London'
  }
  if (named[s]) return named[s]
  // 别的 IANA 名字（Asia/…、America/… 之类）交给 Intl 认；认不出会抛，下面接住。
  if (/^[a-z]+(?:\/[a-z_+-]+)+$/.test(s)) return raw.trim()
  return undefined
}

function localZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined
  } catch {
    return undefined
  }
}

function wallClock(date: Date, zone: string): { year: number; month: number; day: number; hour: number; minute: number } {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  })
  const p: Record<string, string> = {}
  for (const part of fmt.formatToParts(date)) if (part.type !== 'literal') p[part.type] = part.value
  return { year: Number(p.year), month: Number(p.month), day: Number(p.day), hour: Number(p.hour), minute: Number(p.minute) }
}

function localClock(date: Date): { year: number; month: number; day: number; hour: number; minute: number } {
  return { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate(), hour: date.getHours(), minute: date.getMinutes() }
}

/** 把「某时区看到的某年某月某日几点」换成那一刻真正的时间点。 */
function instantOf(year: number, month: number, day: number, hour: number, minute: number, zone: string): Date {
  const target = Date.UTC(year, month - 1, day, hour, minute)
  let at = target
  for (let i = 0; i < 4; i++) {
    const seen = wallClock(new Date(at), zone)
    const offset = Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute) - at
    const next = target - offset
    if (next === at) break
    at = next
  }
  return new Date(at)
}

/** 秋季拨钟时同一个钟点会出现两次：把可能的几个时间点都找出来，按先后排。 */
function wallOccurrences(year: number, month: number, day: number, hour: number, minute: number, zone: string): Date[] {
  const base = instantOf(year, month, day, hour, minute, zone)
  const found = new Map<number, Date>()
  for (const delta of [-2 * 3600_000, -3600_000, -1800_000, 0, 1800_000, 3600_000, 2 * 3600_000]) {
    const at = new Date(base.getTime() + delta)
    const w = wallClock(at, zone)
    if (w.year === year && w.month === month && w.day === day && w.hour === hour && w.minute === minute) found.set(at.getTime(), at)
  }
  return [...found.values()].sort((a, b) => a.getTime() - b.getTime())
}

function shiftDay(year: number, month: number, day: number, n: number): { year: number; month: number; day: number } {
  const d = new Date(Date.UTC(year, month - 1, day + n))
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() }
}

function weekdayOf(year: number, month: number, day: number): number {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay()
}

function nextDay(year: number, month: number, day: number): { year: number; month: number; day: number } {
  return shiftDay(year, month, day, 1)
}

/** 只有钟点、没有日期：取报错之后最近的那一次；当天已经过了就用第二天。 */
function nextWallInstant(year: number, month: number, day: number, hour: number, minute: number, zone: string, now: number): Date {
  const today = wallOccurrences(year, month, day, hour, minute, zone)
  const future = today.find((x) => x.getTime() >= now - 60_000)
  if (future) return future
  const next = nextDay(year, month, day)
  return wallOccurrences(next.year, next.month, next.day, hour, minute, zone)[0] ?? instantOf(next.year, next.month, next.day, hour, minute, zone)
}

function hour24(hour: number, meridiem?: string): number {
  if (!meridiem) return hour
  const afternoon = /^p/i.test(meridiem)
  const h = hour % 12
  return afternoon ? h + 12 : h
}

/** 从「resets …」「try again …」那一截里认出恢复的钟点，能认出日期、时区就一起带上。 */
function parseReset(message: string): ResetAt | undefined {
  const clause = /(?:reset(?:s)?|try again|available again|retry after)\b([^\n]{0,100})/i.exec(message)?.[1]
  if (!clause) return undefined
  let hour: number | undefined
  let minute = 0
  let meridiem: string | undefined
  // 先找带冒号的钟点（2:10）；日期里的日号不带冒号，不会被当成钟点。
  const clock = /\b(\d{1,2}):(\d{2})\s*(a\.?m\.?|p\.?m\.?)?/i.exec(clause)
  if (clock) {
    hour = Number(clock[1])
    minute = Number(clock[2])
    meridiem = clock[3]
  } else {
    // 没有冒号的「2am」「11 PM」。
    const bare = /\b(\d{1,2})\s*(a\.?m\.?|p\.?m\.?)\b/i.exec(clause)
    if (!bare) return undefined
    hour = Number(bare[1])
    meridiem = bare[2]
  }
  if (hour > 23 || minute > 59) return undefined

  let zone: string | undefined
  const paren = /\(([^)]{1,40})\)/.exec(clause)
  if (paren) zone = zoneOf(paren[1])
  if (!zone) {
    const named = /\b(UTC|GMT|Asia\/[A-Za-z_+-]+|America\/[A-Za-z_+-]+|Europe\/[A-Za-z_+-]+|PT|PST|PDT|ET|EST|EDT|JST|SGT|CET|CEST|BST|CST)\b/i.exec(clause)
    if (named) zone = zoneOf(named[1])
  }

  let year: number | undefined
  let month: number | undefined
  let day: number | undefined
  // 「Jul 31」「Dec 5th, 2026」「September 1」。
  const monthDay = /\b(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(\d{4}))?/i.exec(clause)
  if (monthDay) {
    month = MONTHS[monthDay[1]!.slice(0, 3).toLowerCase()]
    day = Number(monthDay[2])
    if (monthDay[3]) year = Number(monthDay[3])
  } else {
    const iso = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/.exec(clause)
    if (iso) {
      year = Number(iso[1])
      month = Number(iso[2])
      day = Number(iso[3])
    }
  }
  if (month !== undefined && (month < 1 || month > 12)) month = day = year = undefined
  if (day !== undefined && (day < 1 || day > 31)) month = day = year = undefined
  let weekday: number | undefined
  const namedDay = /\b(Sun(?:day)?|Mon(?:day)?|Tue(?:sday)?|Wed(?:nesday)?|Thu(?:rsday)?|Fri(?:day)?|Sat(?:urday)?)\b/i.exec(clause)
  if (namedDay) weekday = WEEKDAYS[namedDay[1]!.slice(0, 3).toLowerCase()]
  return { year, month, day, weekday, hour: hour24(hour, meridiem), minute, zone }
}

/** 恢复时间换成北京时间几点；认不出的时区、换算不了就照原钟点。 */
function beijingClock(at: ResetAt): { hour: number; minute: number } {
  const zone = at.zone ?? localZone()
  if (!zone || zone === 'Asia/Shanghai') return { hour: at.hour, minute: at.minute }
  try {
    const here = at.zone ? wallClock(new Date(), at.zone) : localClock(new Date())
    const year = at.year ?? here.year
    const month = at.month ?? here.month
    const day = at.day ?? here.day
    const knownDate = at.year !== undefined && at.month !== undefined && at.day !== undefined
    let instant: Date
    if (knownDate) {
      instant = wallOccurrences(year, month, day, at.hour, at.minute, zone)[0] ?? instantOf(year, month, day, at.hour, at.minute, zone)
    } else if (at.weekday !== undefined) {
      // 「resets Mon 12:00am」：下个星期一那一刻，不是今天的同一钟点。
      const now = Date.now()
      const ahead = (at.weekday - weekdayOf(here.year, here.month, here.day) + 7) % 7
      const target = shiftDay(here.year, here.month, here.day, ahead)
      const thisWeek = wallOccurrences(target.year, target.month, target.day, at.hour, at.minute, zone)
      const future = thisWeek.find((x) => x.getTime() >= now - 60_000)
      if (future) instant = future
      else {
        const next = shiftDay(target.year, target.month, target.day, 7)
        instant = wallOccurrences(next.year, next.month, next.day, at.hour, at.minute, zone)[0] ?? instantOf(next.year, next.month, next.day, at.hour, at.minute, zone)
      }
    } else {
      // 只有钟点：取报错之后最近的一次（当天已过、秋季拨钟重复的钟点都算进去）。
      instant = nextWallInstant(here.year, here.month, here.day, at.hour, at.minute, zone, Date.now())
    }
    const bj = wallClock(instant, 'Asia/Shanghai')
    return { hour: bj.hour, minute: bj.minute }
  } catch {
    return { hour: at.hour, minute: at.minute }
  }
}

function quotaNotice(message: string): string {
  const at = parseReset(message)
  if (at) {
    const bj = beijingClock(at)
    return `额度用完了，约 ${bj.hour}:${String(bj.minute).padStart(2, '0')} 恢复`
  }
  return '额度用完了，等它恢复再接着干'
}

function loginNotice(opts: BrainErrorOptions): string {
  if (opts.供应商) return `${opts.供应商} 的 Key 用不了了（可能失效或被停用），去「设置 → 大脑接入 → 第三方模型」检查或换 Key，测通后再接着干`
  const how =
    opts.脑 === 'agy' ? '在终端里运行一次 agy，用 Google 账号登录'
      : opts.脑 === 'dsh' ? '在 DeepSeek Harness 里填好 DeepSeek 钥匙'
      : opts.脑 === 'claude' ? '在终端里跑一次 claude，照它说的登录'
        : opts.脑 === 'codex' ? '在终端里跑一次 codex login'
          : '去终端重新登录'
  return `大脑登录失效了，${how}`
}

function withAlternative(text: string, opts: BrainErrorOptions): string {
  const alt = opts.别的大脑?.find((x) => typeof x === 'string' && x.trim())
  return alt ? `${text}，可以在输入框下面那行换成 ${alt} 接着干` : text
}

/** Antigravity 报额度用完的说法（Google 的 RESOURCE_EXHAUSTED 也算）。只对它用，另外三家照原来的认法。 */
const AGY_QUOTA = /\bresource[_ ]exhausted\b|\bquota\b/i
/** 接头在额度报错后面附的 `agy usage` 那一行：剩百分之几、哪天几点刷新。 */
const AGY_USAGE = /agy usage：[^（）]*?(\d{1,3})%\s+(\d{4}-\d{2}-\d{2} \d{1,2}:\d{2})/

/** Antigravity 额度：刷新时间以它自己的 `agy usage` 为准；还有剩余说明是暂时限流；查不到直说。 */
function agyQuotaNotice(message: string): string {
  const raw = message.replace(/（agy usage：[^）]*）/, '').trim()
  const m = AGY_USAGE.exec(message)
  if (!m) return `额度用完了，它没给刷新时间：${raw}`
  if (Number(m[1]) > 0) return `Antigravity 暂时限流（额度还剩 ${m[1]}%），稍后再试：${raw}`
  return `额度用完了，${m[2]} 刷新（Antigravity 报的）`
}

/** 只把写锁、额度用完、请求太频繁、登录失效这几句换成人话；别的原因原样。 */
export function friendlyBrainError(message: string, opts: BrainErrorOptions = {}): string {
  // 已经是写好的中文（旧记录重读、通知再取一次）：原样，别翻第二遍。
  if (OUR_NOTICE.test(message)) return message
  if (codexWriterLock(message)) return CODEX_WRITER_LOCK_ZH
  if (AUTH_TRANSIENT.some((re) => re.test(message))) return message
  if (LOGIN.some((re) => re.test(message))) return withAlternative(loginNotice(opts), opts)
  // Antigravity 仍先走它自己的判断：额度词、限流词都算，靠它自己的 `agy usage` 说是用完还是暂时限流
  if (
    opts.脑 === 'agy' &&
    (AGY_QUOTA.test(message) ||
      QUOTA_STRONG.some((re) => re.test(message)) ||
      RATE_STRONG.some((re) => re.test(message)) ||
      RATE_429.some((re) => re.test(message)) ||
      QUOTA.some((re) => re.test(message)))
  ) {
    return agyQuotaNotice(message)
  }
  const 去类别 = stripType(message)
  // 先认「额度真用完」：千帆限流报文里的 quota_exceeded 只在 type 里，已被去掉，不会误判
  if (QUOTA_STRONG.some((re) => re.test(去类别))) return withAlternative(quotaNotice(message), opts)
  if (QUOTA.some((re) => re.test(去类别))) return withAlternative(quotaNotice(message), opts)
  if (RATE_STRONG.some((re) => re.test(message))) return withAlternative(限流的话, opts)
  if (RATE_429.some((re) => re.test(message))) return withAlternative(限流的话, opts)
  if (QUOTA_RECOVER.some((re) => re.test(去类别))) return withAlternative(quotaNotice(message), opts)
  return message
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
export const hasWords = (text: string) => text.split('\n').some((l) => l.trim() && !NOTE.test(l))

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
  if (marks.includes(WAIT_CHAT)) return undefined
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
