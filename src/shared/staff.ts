import { 占比文案, type 名册项 } from './usage'
import type { Look } from './types'

// 设置里「员工」页（#165）：主进程按月数好每位员工的几样数，窗口照这里分段、排序、拼文案。
// 只有次数和日期，没有对话内容。日期都是北京时间。
// 「日期」「今天」「起算日」「更新时间」这几个字段名照 api-keys/mask.ts 的标识字段起，回窗口时不会被当正文打码。

export interface 员工账 {
  /** 文件夹名，「去找它」认它。 */
  id: string
  身份: string
  名字: string
  总管?: true
  外形?: Look
  部门?: string
  /** 哪天来的。 */
  日期: string
  /** 最早一条记录（说话、定时、派活、Token）是哪天；一条都没有就不带。 */
  头天?: string
  /** 对话记录读不出或读不全：下面几样都不算数。 */
  没读到?: true
  /** 你亲自发话的那些天，各说了几句。 */
  天: Record<string, number>
  /** 下面几样都按月（YYYY-MM）。 */
  定时: Record<string, number>
  /** 台账读不出就不带。 */
  派活?: Record<string, number>
  /** 开过工、但查不到哪天开的活有几件。哪个月都可能，所以每个月都写明。 */
  派活待查?: number
  /** 那个月你说过话的分身有几个。 */
  分身: Record<string, number>
  量: Record<string, number>
}

export interface 员工情况 {
  /** 员工文件夹打不开；或者名单读到了，每位的记录都读不出。 */
  读不出?: '文件夹' | '记录'
  今天: string
  更新时间: string
  /** Token 从哪天开始统计；还没开始就没有。 */
  起算日?: string
  /** 哪几个月的 Token 没读全；连起算日都读不出就是「全部」。 */
  缺量?: string[]
  /** 部门名，照侧栏的先后。 */
  部门: string[]
  /** 部门的记录坏了或打不开：谁在哪个部门说不准。 */
  部门没读到?: true
  名单: 员工账[]
}

/** 点进来先看的：不用数就说得清的（打不开、没有员工）和今天数过的上次结果放「情况」；没有就先看名单。 */
export interface 员工先看 {
  情况?: 员工情况
  名单: 名册项[]
}

const pad = (n: number) => String(n).padStart(2, '0')
export const 月份 = (day: string): string => day.slice(0, 7)
const 几月 = (month: string) => `${Number(month.slice(5))} 月`
const 短日 = (day: string) => `${Number(day.slice(5, 7))}-${Number(day.slice(8))}`
const 月天数 = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate()

export function 加天(day: string, n: number): string {
  const d = new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000)
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
}

export function 挪月(month: string, n: number): string {
  const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 1 + n, 1))
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`
}

export const 月标题 = (month: string): string => `${month.slice(0, 4)} 年 ${几月(month)}`

/** 有记录的头一天，只有定时、派活的也算；什么都没有就按今天算。 */
export function 最早(x: 员工情况): string {
  let first = x.今天
  for (const e of x.名单) for (const day of [e.头天 ?? first, ...Object.keys(e.天)]) if (day < first) first = day
  return first
}

export type 段号 = 0 | 1 | 2 | 3 | 4
export interface 格 { 日期: string; 句: number; /** 还没到、还没来、还没有记录：空着。 */ 空: boolean; /** 算在「这 7 天」里。 */ 近: boolean }
export interface 员工行 {
  账: 员工账
  段: 段号
  格: 格[]
  天数: number
  句数: number
  /** 上次哪天；过去的月份是那个月最后一天说话的日子。 */
  上次?: string
}

const 段名 = ['这 7 天找过', '这 7 天没找', '这个月没找过', '刚来，还没找过', '没读到'] as const

function 换成行(e: 员工账, x: 员工情况, month: string, first: string): 员工行 {
  const now = month === 月份(x.今天)
  const week = 加天(x.今天, -6)
  const talked = Object.keys(e.天).filter((d) => e.天[d]! > 0).sort()
  const mine = talked.filter((d) => 月份(d) === month)
  const 格 = Array.from({ length: 月天数(month) }, (_, i) => {
    const 日期 = `${month}-${pad(i + 1)}`
    const 句 = e.天[日期] ?? 0
    return { 日期, 句, 空: !句 && (日期 > x.今天 || 日期 < e.日期 || 日期 < first), 近: !now || 日期 >= week }
  })
  const 段: 段号 = e.没读到 ? 4
    : !now ? (mine.length ? 0 : 2)
    : talked.some((d) => d >= week) ? 0
    : mine.length ? 1
    : !talked.length && e.日期 >= week ? 3 : 2
  const 上次 = (now ? talked : mine).at(-1)
  return { 账: e, 段, 格, 天数: mine.length, 句数: mine.reduce((a, d) => a + e.天[d]!, 0), ...(上次 ? { 上次 } : {}) }
}

/** 一拨人里找过几位，标题和部门行都从这里写：一位都没读到就不给数。 */
function 找过几位(rows: 员工行[], span: string): { 字: string; 没读到: number } {
  const bad = rows.filter((r) => r.段 === 4).length
  if (bad && bad === rows.length) return { 字: `，${bad > 1 ? '都' : ''}没读到`, 没读到: 0 }
  return { 字: `，${span}找过 ${rows.filter((r) => r.段 === 0).length} 位`, 没读到: bad }
}

export interface 员工组 { 键: string; 名: string; 右: string; 行: 员工行[] }
export interface 员工月 {
  当月: boolean
  标题: string
  说明: string
  按找: 员工组[]
  按部门: 员工组[]
  /** 占比的分母：在册、读到的员工这个月合计。 */
  总句: number
  总量: number
}

/** 选中的那个月，页面上每个字、每段的先后都从这里出。 */
export function 看这个月(x: 员工情况, month: string): 员工月 {
  const 当月 = month === 月份(x.今天)
  const first = 最早(x)
  const rows = x.名单.filter((e) => 月份(e.日期) <= month).map((e) => 换成行(e, x, month, first))
    .sort((a, b) => a.段 - b.段 || b.天数 - a.天数 || (b.上次 ?? '').localeCompare(a.上次 ?? '') || b.句数 - a.句数)
  const at = (n: 段号) => rows.filter((r) => r.段 === n)
  const read = rows.filter((r) => r.段 !== 4)
  const 总句 = read.reduce((a, r) => a + r.句数, 0)
  const 总量 = read.reduce((a, r) => a + (r.账.量[month] ?? 0), 0)
  const span = 当月 ? '这 7 天' : 几月(month)
  const bad = at(4).length

  const 说明: string[] = []
  if (rows.length && !read.length) 说明.push('对话记录打不开或不完整，这个月找没找过说不准。')
  else if (!总句 && bad) 说明.push(`读到的 ${read.length} 位，这个月${当月 ? '还' : ''}没说过话。`)
  else if (!总句) 说明.push(当月 ? '这个月还没跟员工说过话。说过，这里就有数了。' : '这个月没跟员工说过话。')
  else if (read.length > 1) {
    const top = read.reduce((a, r) => (r.句数 > a.句数 ? r : a))
    说明.push(`${几月(month)}你说的话里，${占比文案(top.句数, 总句)} 是跟${/^[A-Za-z0-9]/.test(top.账.名字) ? ' ' : ''}${top.账.名字}说的。`)
    // 月初几天谁都还没怎么找，点名不准
    const idle = !当月 || Number(x.今天.slice(8)) > 7 ? at(2).map((r) => r.账.名字) : []
    if (idle.length) 说明.push(`${当月 ? '这个月' : ''}没找过的：${idle.slice(0, 2).join('、')}${idle.length > 2 ? ` 等 ${idle.length} 位` : ''}。`)
  }
  if (bad && read.length) 说明.push(`另有 ${bad} 位没读到，没算进来。`)

  const name = (n: 段号) => 当月 || n === 4 ? 段名[n] : `${几月(month)}${n ? '没找过' : '找过'}`
  const 按找 = ([0, 1, 2, 3, 4] as const).map((n) => ({ 键: `段${n}`, 名: name(n), 行: at(n) }))
    .filter((g) => g.行.length).map((g) => ({ ...g, 右: `${g.行.length} 位` }))
  const known = new Set(x.部门)
  const 按部门 = [...x.部门.map((d) => ({ 键: `部门${d}`, 名: d, 行: rows.filter((r) => r.账.部门 === d) })),
    { 键: '没分', 名: '没分部门', 行: rows.filter((r) => !r.账.部门 || !known.has(r.账.部门)) }]
    .filter((g) => g.行.length)
    .map((g) => {
      const 找 = 找过几位(g.行, span)
      return { ...g, 右: `${g.行.length} 位${找.字}${找.没读到 ? `，${找.没读到} 位没读到` : ''}` }
    })
  const 标题 = `${rows.length} 位员工${找过几位(rows, `${span}你`).字}`
  return { 当月, 标题, 说明: 说明.join(''), 按找, 按部门, 总句, 总量 }
}

export function 上次文案(r: 员工行, 今天: string): string {
  if (!r.上次) return '没找过'
  return r.上次 === 今天 ? '今天' : r.上次 === 加天(今天, -1) ? '昨天' : 短日(r.上次)
}

export function 备注(e: 员工账, month: string, 今天: string): string {
  const runs = e.定时[month] ?? 0
  return [e.日期 === 今天 ? '今天来' : 月份(e.日期) === month ? `${短日(e.日期)} 来` : '', runs ? `定时跑 ${runs} 次` : ''].filter(Boolean).join(' · ')
}

/** 柱子占满格高的几分之几：全员同一把尺，一天 100 句及以上顶格。 */
export const 柱高 = (句: number): number => 0.28 + 0.72 * Math.sqrt(Math.min(1, 句 / 100))

export const 点数 = (n: number): string => n.toLocaleString('en-US')

/** 点开一位后的五样，0 也写。每样是 [数, 说明]。 */
export function 细账(r: 员工行, month: string, 看: Pick<员工月, '总句' | '总量'>, 起算日?: string, 缺量: string[] = []): Array<[string, string]> {
  const e = r.账
  const lost = 缺量.includes(month) || 缺量.includes('全部')
  const unsure = e.派活待查
  const started = !!起算日 && month >= 月份(起算日)
  const from = started && month === 月份(起算日!) && !起算日!.endsWith('-01') ? `，${短日(起算日!)} 起` : ''
  return [
    [`${点数(r.句数)} 句`, `${几月(month)}你说的，占 ${占比文案(r.句数, 看.总句) || '0%'}`],
    lost ? ['—', 'Token 占比，没读全'] : started ? [占比文案(e.量[month] ?? 0, 看.总量) || '0%', `Token 占比${from}`] : ['—', 'Token 还没开始统计'],
    e.派活 ? [`${点数(e.派活[month] ?? 0)} 件`, unsure ? `派到后台，${点数(unsure)} 件日期不明` : '派到后台'] : ['—', '派到后台，没读到'],
    [`${e.分身[month] ?? 0} 个`, '开过分身'],
    [`${点数(e.定时[month] ?? 0)} 次`, '自己定时跑']
  ]
}

/** 展开后日期轴上标哪几天：头、十号、二十号、月底，再加今天；挨着今天的不标。 */
export function 轴(month: string, 今天: string): Array<{ 第: number; 字: string }> {
  const n = 月天数(month)
  const now = month === 月份(今天) ? Number(今天.slice(8)) - 1 : -1
  const out = [0, 9, 19, n - 1].filter((i) => now < 0 || Math.abs(i - now) > 2).map((i) => ({ 第: i, 字: `${Number(month.slice(5))}-${i + 1}` }))
  if (now >= 0) out.push({ 第: now, 字: '今天' })
  return out
}
