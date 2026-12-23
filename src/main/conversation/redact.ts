import { maskKeys, KEY_MASK } from '../api-keys/mask'
// 钥匙打码：所有写进员工文件夹的字都先过这里。宁可多打。

export const MASK = '［已打码］'

/**
 * 正文里被整段打掉的值（例如 `password=DemoOnly473` 里的 `DemoOnly473`）。
 * 按打码记号把打码后的正文切开：相邻两段字之间的那一段原文，就是被替换掉的值。
 */
export function maskedValues(source: string, redactedSource: string): string[] {
  if (!source || !redactedSource.includes(MASK)) return []
  const parts = redactedSource.split(MASK)
  if (!source.startsWith(parts[0]!)) return []
  const out: string[] = []
  let si = parts[0]!.length
  for (let i = 1; i < parts.length; i++) {
    const lit = parts[i]!
    if (i === parts.length - 1) {
      const end = source.length - lit.length
      if (end >= si && source.slice(end) === lit) out.push(source.slice(si, end))
      break
    }
    const at = source.indexOf(lit, si)
    if (at < 0) break
    out.push(source.slice(si, at))
    si = at + lit.length
  }
  return [...new Set(out)].filter((v) => v.trim().length > 0)
}

/**
 * 结构化字段（题面、选项）跟着正文一起打码：正文里被识别出来的值，嵌在题面或选项里也要打掉。
 * 只打完整的值：`staging` 只是被打码值 `staging-temporary-db` 的一部分时，不能把正常选项也打掉。
 */
export function redactLike(value: string, secrets: string[]): string {
  const direct = redact(value)
  if (direct !== value) return direct
  let out = value
  for (const s of secrets) if (s.length >= 2 && out.includes(s)) out = out.split(s).join(MASK)
  return out
}

function isUsageName(k: string): boolean {
  if (!/token/i.test(k) || /pass|secret|key|pwd|auth|bearer|access|refresh|api/i.test(k)) return false
  return /usage|count|^(input|output|total|cached|reasoning|prompt|completion|max|context)_?tokens?$|[a-z]Tokens$/i.test(k)
}

const NB = '(?<![A-Za-z0-9_-])' // 前面不能紧跟字母数字（免得把 task-… 当成 sk-…）

type Rule = [RegExp, string | ((...args: string[]) => string)]

const RULES: Rule[] = [
  // 私钥：有结尾打到结尾，没结尾（被截断）打到文末
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, MASK],
  // 网址里的密码：协议://用户:密码@主机
  [/([a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:)[^\s/@]+@/gi, `$1${MASK}@`],
  // 请求头
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{12,}/gi, `$1 ${MASK}`],
  // 常见前缀
  [new RegExp(`${NB}sk-ant-[A-Za-z0-9_-]{10,}`, 'g'), MASK],
  [new RegExp(`${NB}sk-[A-Za-z0-9_-]{16,}`, 'g'), MASK],
  [new RegExp(`${NB}(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}`, 'g'), MASK],
  [new RegExp(`${NB}gh[pousr]_[A-Za-z0-9]{20,}`, 'g'), MASK],
  [new RegExp(`${NB}github_pat_[A-Za-z0-9_]{20,}`, 'g'), MASK],
  [new RegExp(`${NB}xox[abposr]-[A-Za-z0-9-]{10,}`, 'g'), MASK],
  [new RegExp(`${NB}xapp-[A-Za-z0-9-]{10,}`, 'g'), MASK],
  [new RegExp(`${NB}glpat-[A-Za-z0-9_-]{16,}`, 'g'), MASK],
  [new RegExp(`${NB}AIza[0-9A-Za-z_-]{30,}`, 'g'), MASK],
  [new RegExp(`${NB}hf_[A-Za-z0-9]{20,}`, 'g'), MASK],
  [new RegExp(`${NB}npm_[A-Za-z0-9]{30,}`, 'g'), MASK],
  [new RegExp(`${NB}(?:AKIA|ASIA)[0-9A-Z]{16}`, 'g'), MASK],
  [new RegExp(`${NB}eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{6,}`, 'g'), MASK],
  // 键值（值带引号）：引号里整段都打，含空格、分号、转义引号
  [
    /(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]*(?:api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|secret|token|password|passwd|pwd)[A-Za-z0-9_.-]*["']?[ \t]*[:=][ \t]*)(["'])(?:\\.|(?!\2)[^\\]){1,500}?\2/gi,
    `$1$2${MASK}$2`
  ],
  // 键值（值在冒号下一行，排版过的 JSON、YAML）：只认像钥匙的一串（没有空格、6 位以上），普通的一句话不打
  [
    /(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]*(?:api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|secret|token|password|passwd|pwd)[A-Za-z0-9_.-]*["']?[ \t]*[:=][ \t]*\r?\n[ \t]+)(["'])(?:\\.|(?!\2)[^\\\n]){6,500}?\2/gi,
    `$1$2${MASK}$2`
  ],
  // 键值（不带引号）：名字里带 key / token / secret / password 这类，后面跟 : 或 =，值 4 位以上，打到行尾的空白或分隔符。
  // 名字是用量类（tokenUsage、inputTokens……）而值是纯数字的，照留。
  [
    /(?<![A-Za-z0-9_.-])(([A-Za-z0-9_.-]*(?:api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|secret|token|password|passwd|pwd)[A-Za-z0-9_.-]*)["']?[ \t]*[:=][ \t]*)(?![\s"'［•])([^\s"',;，；。、）]{4,})/gi,
    (m: string, head: string, name: string, value: string) => (isUsageName(name) && /^\d+[.,]?$/.test(value) ? m : `${head}${MASK}`)
  ]
]

export function redact(text: string): string {
  return redactPatterns(maskKeys(text))
}

export function redactReference(text: string): string {
  return redactPatterns(maskKeys(text, 'reference'))
}

function redactPatterns(out: string): string {
  for (const [re, to] of RULES) out = typeof to === 'string' ? out.replace(re, to) : out.replace(re, to as (...a: string[]) => string)
  return out
}

const SECRET_KEY = /(api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|secret|token|password|passwd|pwd)/i
/** 名字里带 token、但其实是用量、计数的字段（tokenUsage、inputTokens、tokenCount……）：只认带 token、不带 password / secret / key 的名字。 */
const USAGE_KEY = {
  test: (k: string) => isUsageName(k)
}

/** 字段名像钥匙时用：下面每个 4 位以上的字或数都打掉。 */
function maskAll(v: unknown): unknown {
  if (typeof v === 'string' && maskKeys(v).includes(KEY_MASK)) return KEY_MASK
  if ((typeof v === 'string' || typeof v === 'number') && String(v).length >= 4) return MASK
  if (Array.isArray(v)) return v.map(maskAll)
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskAll(x)]))
  return v
}

/** 对结构里每一层的字都打码；字段名像钥匙（token、password……）的，值不管是字还是数整个打掉。 */
export function redactDeep<T>(value: T): T {
  if (typeof value === 'string') return redact(value) as T
  if (Array.isArray(value)) return value.map((v) => redactDeep(v)) as T
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (!SECRET_KEY.test(k)) out[k] = redactDeep(v)
      else if (USAGE_KEY.test(k))
        // 用量、计数类：只放行纯数字；下面是结构就接着逐项判；是字就照打
        out[k] = typeof v === 'number' ? v : v && typeof v === 'object' ? redactDeep(v) : maskAll(v)
      else out[k] = maskAll(v)
    }
    return out as T
  }
  return value
}

const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g
const LINE_LIMIT = 2000

/**
 * 命令输出落盘前的处理：先在整段上认私钥块（不贵，免得后面丢行丢掉它的开头），
 * 再把超长的一行换成「太长没记」，只留最后 200 行做其余打码（免得卡住窗口），最后取 40 行。
 */
export function redactOutput(out: string, keep = 40): string {
  const lines = maskKeys(out)
    .replace(PRIVATE_KEY, MASK)
    .split('\n')
    .slice(-200)
    .map((l) => (l.length > LINE_LIMIT ? `（这一行有 ${l.length} 个字，太长，没记下）` : l))
  return redact(lines.join('\n')).split('\n').slice(-keep).join('\n')
}

export function scrubText(t: string, secrets: Set<string>): string {
  let out = t
  for (const s of [...secrets].sort((a, b) => b.length - a.length)) out = out.split(s).join(MASK) // 长的先打，免得只遮掉中间一截
  return out
}

/**
 * 你答过的保密值。4 个字起的到处都打；2、3 个字的（短口令）只在给人看、记进对话的字里打：
 * 太短，拿去改你要发给大脑的话或文件位置会误伤。只有 1 个字的认不出来，不打。
 */
export class Secrets extends Set<string> {
  readonly 短 = new Set<string>()
  /** 选项是卡上明写的，不算保密；选了再补充的，拼起来的整句和你写的那段都要认。 */
  learn(answer: string, options: string[] = []): void {
    const open = new Set(options.map((o) => o.trim()))
    for (const line of [answer, ...answer.split('\n')]) for (const part of [line, line.replace(/^补充：/, '')]) {
      const t = part.trim()
      if (open.has(t)) continue
      if (t.length >= 4) this.add(t)
      else if (t.length >= 2) this.短.add(t)
    }
  }
}

/** 给人看的字：长短保密值都打。短的是字母数字时，前后还连着字母数字的不算。 */
export function hideText(t: string, secrets: Set<string>): string {
  let out = scrubText(t, secrets)
  for (const s of [...((secrets as Secrets).短 ?? [])].sort((a, b) => b.length - a.length)) {
    const word = s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    out = out.replace(new RegExp(`${/^[A-Za-z0-9]/.test(s) ? '(?<![A-Za-z0-9])' : ''}${word}${/[A-Za-z0-9]$/.test(s) ? '(?![A-Za-z0-9])' : ''}`, 'g'), MASK)
  }
  return out
}

/** 一个字一个字往外冒时：先遮说全了的，末尾要是还剩保密值的前半截，先不给看，等下一段再定。 */
export function hideStream(t: string, secrets: Set<string>): string {
  const safe = hideText(t, secrets)
  let end = safe.length
  for (const s of [...secrets, ...((secrets as Secrets).短 ?? [])]) for (let n = Math.min(s.length - 1, safe.length); n > 0; n--) if (safe.endsWith(s.slice(0, n))) { end = Math.min(end, safe.length - n); break }
  return safe.slice(0, end)
}

/** 把你答过的保密值从要记的内容里打掉（字、结构里的每一层）。 */
const INTERNAL_KEYS = new Set(['卡', '步骤号', 'id'])

export function scrub(v: unknown, secrets: Set<string>): unknown {
  if (typeof v === 'string') return scrubText(v, secrets)
  if (Array.isArray(v)) return v.map((x) => scrub(x, secrets))
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, INTERNAL_KEYS.has(k) ? x : scrub(x, secrets)])) // 卡编号、步骤号是内部的，不打
  return v
}

/** 编号、位置这类不是给人念的字段：短口令不碰，免得改坏。 */
const PLACE_KEYS = new Set(['路径', '目录', '文件', 't', 'itemId', 'turnId', 'key', '种类', '状态', '结果'])

/** 要显示、要记进对话的内容：和 scrub 一样逐层打，短口令也打。 */
export function hide(v: unknown, secrets: Set<string>): unknown {
  if (typeof v === 'string') return hideText(v, secrets)
  if (Array.isArray(v)) return v.map((x) => hide(x, secrets))
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, INTERNAL_KEYS.has(k) ? x : PLACE_KEYS.has(k) ? scrub(x, secrets) : hide(x, secrets)]))
  return v
}
