import { parseBrainEnv, parseSoftware } from './extras'
import { AVATAR_COLORS, type BrainId, type EmployeeConfig } from '../../shared/types'

// 员工.json 第一版的校验表：每一项的类型、允许值、必不必填、出错怎么说。

const BRAINS: BrainId[] = ['codex', 'dsh', 'claude']
export const isBrain = (v: unknown): v is BrainId => typeof v === 'string' && (BRAINS as string[]).includes(v)
const show = (v: unknown) => (typeof v === 'string' ? `「${v}」` : JSON.stringify(v))

export function parseConfig(text: string): { config?: EmployeeConfig; problems: string[] } {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { problems: ['员工.json 读不出来（不是合法的 JSON）'] }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { problems: ['员工.json 应当是一个 { } 对象'] }
  const o = raw as Record<string, unknown>
  const problems: string[] = []

  if (o.格式 === undefined) problems.push('缺「格式」，第一版写 1')
  else if (o.格式 !== 1) problems.push(`「格式」是 ${show(o.格式)}，这版只认 1，只能看不能用`)

  if (typeof o.名字 !== 'string' || !o.名字.trim()) problems.push('缺「名字」，或者它不是一段文字')
  else if (o.名字.length > 40) problems.push('「名字」太长，最多 40 个字')

  if (o.头衔 !== undefined && typeof o.头衔 !== 'string') problems.push('「头衔」应当是一段文字')

  if (o.主脑 === undefined) problems.push('缺「主脑」，写 codex、dsh 或 claude')
  else if (!isBrain(o.主脑)) problems.push(`「主脑」写的是 ${show(o.主脑)}，只认 codex、dsh、claude`)

  let canSwitch: BrainId[] = []
  if (o.能换成 !== undefined) {
    if (!Array.isArray(o.能换成)) problems.push('「能换成」应当是一个列表，比如 ["dsh"]')
    else {
      const bad = o.能换成.filter((b) => !isBrain(b))
      if (bad.length) problems.push(`「能换成」里有不认识的：${bad.map(show).join('、')}`)
      else canSwitch = o.能换成 as BrainId[]
    }
  }

  // 「权限档」（0.5 以前的字段）：0.6 起权限一律全开，写了也不再起作用，不报错

  if (typeof o.工作目录 !== 'string' || !o.工作目录.trim()) problems.push('缺「工作目录」')
  else if (!/^(\/|~\/|\{根\}\/)/.test(o.工作目录)) problems.push('「工作目录」要以 /、~/ 或 {根}/ 开头')

  const color =
    typeof o.颜色 === 'string' && ((AVATAR_COLORS as readonly string[]).includes(o.颜色) || /^#[0-9a-fA-F]{6}$/.test(o.颜色))
      ? o.颜色
      : undefined

  const env = parseBrainEnv(o.环境变量)
  const sw = parseSoftware(o.要装的软件)
  problems.push(...env.问题, ...sw.问题)

  if (problems.length) return { problems }
  return {
    problems,
    config: {
      格式: 1,
      名字: (o.名字 as string).trim(),
      头衔: typeof o.头衔 === 'string' ? o.头衔 : '',
      ...(color ? { 颜色: color } : {}),
      主脑: o.主脑 as BrainId,
      能换成: canSwitch,
      工作目录: o.工作目录 as string,
      ...(env.值 ? { 环境变量: env.值 } : {}),
      ...(sw.值 ? { 要装的软件: sw.值 } : {})
    }
  }
}

/** 头像颜色：写了用写的，没写按名字挑一个。 */
export function avatarColor(name: string, color?: string): string {
  if (color) return color
  let h = 0
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) >>> 0
  return AVATAR_COLORS[h % AVATAR_COLORS.length]!
}
