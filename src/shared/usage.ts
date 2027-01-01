// 用量页：窗口和主进程共用的数据样子，外加只跟数字、日期打交道的纯函数。
// 不 import React、不 import 主进程（这里只放能被两边一起用的东西）。

import type { BrainId, Look } from './types'

export type 日种类 = '有量' | '没用量' | '没统计到' | '起算前' | '还没统计' | '还没到'
export type 来路名 = '主对话' | '后台帮手' | '子代理' | '另起命令行'

/** 窗口跟主进程要一页用量数据时带的选择。 */
export interface 用量查询 {
  /** 范围最后一天（YYYY-MM-DD）；不传按今天，传给未来的按今天算。 */
  范围末?: string
  /** 按自然月看（#167）：范围是一整个月，范围末不用。 */
  按月?: boolean
  /** 按月时看哪个月（YYYY-MM）；不传按这个月，超出统计过的月份截到头。 */
  月份?: string
  /** 下面那块详情看哪天；不在范围里就给范围末，按月时给整个月。 */
  选中日?: string
  /** 点开了哪位员工（身份）；换天时窗口会传空。 */
  展开员工?: string
}

export interface 日点 {
  日期: string
  种类: 日种类
  /** 没有数字的种类给 null；「没用量」给 0。 */
  总量: number | null
  状态?: string
  更新时间?: string
}

export interface 大脑总量 {
  大脑: BrainId
  名字: string
  总量: number
}

export interface 员工总量 {
  身份: string
  名字: string
  总量: number
}

export interface 日详情 {
  日期: string
  种类: 日种类
  状态?: string
  总量: number | null
  更新时间?: string
  定稿时刻?: string
  从时刻?: string
  /** 按量降序。 */
  大脑: 大脑总量[]
  /** 按量降序，同量按名字。 */
  员工: 员工总量[]
}

export interface 来路项 {
  名: 来路名
  会话数: number
  总量: number
}

export interface 大脑模型项 {
  大脑: BrainId
  名字: string
  模型: string
  总量: number
}

export interface 分身用量 {
  身份: string
  名字: string
  /** 这一项是本人（不是分身）。 */
  本人?: boolean
  总量: number
}

export interface 展开信息 {
  身份: string
  来路: 来路项[]
  大脑模型: 大脑模型项[]
  /** 范围里每天的量，和柱子一一对应（没量的日子给 0）。 */
  每天: number[]
  /** 主人点开后的分列：本人 + 各分身；没有分身（或这天没用量）时不出现。 */
  分身?: 分身用量[]
}

export interface 名册项 {
  身份: string
  /** 读得到 员工.json 的名字才给；读不出时由窗口用日文件里的名字，不标已离职。 */
  名字?: string
  外形?: Look
  总管?: boolean
}

/** 名册单独取；读不出来时「读不出」为 true，和「名册是空的」分开。 */
export interface 名册结果 {
  读不出: boolean
  名单: 名册项[]
}

export interface 自检概要 {
  扫过吗: boolean
  最近一次毫秒: number
  最近一次峰值字节: number
  最近24小时警告数: number
  最近一条警告时间?: string
}

export interface 用量页 {
  今天: string
  起算时刻?: string
  起算日?: string
  /** 按月看时才有：范围是哪个月。 */
  月份?: string
  范围: 日点[]
  /** 按月又没点某一天：「选中天」是整个月加起来的。 */
  整月?: true
  选中天: 日详情
  展开?: 展开信息
  名册: 名册结果
  自检: 自检概要
}

export interface 关于信息 {
  版本: string
  员工文件夹: string
  /** 更新日志里最近 5 版，新的在前；读不出是空的。 */
  更新内容?: import('./whats-new').版本记录[]
}

const M = 1_000_000

/** 0 / <0.1M / 22.7M / 1.20B */
export function 格式化用量(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0'
  const m = n / M
  if (m >= 1000) return `${(n / 1_000_000_000).toFixed(2)}B`
  if (m < 0.1) return '<0.1M'
  return `${m.toFixed(1)}M`
}

/** 部分占整体的百分之几（0–100）；整体是 0 时给 null。 */
export function 占比(部分: number, 整体: number): number | null {
  if (!Number.isFinite(部分) || !Number.isFinite(整体) || 整体 <= 0) return null
  return (部分 / 整体) * 100
}

/** 四舍五入到整数；大于 0 但不到 1 写「<1%」。 */
export function 占比文案(部分: number, 整体: number): string {
  const p = 占比(部分, 整体)
  if (p === null) return ''
  if (p > 0 && p < 1) return '<1%'
  return `${Math.round(p)}%`
}

/** 选中天右边那句话（hh:mm 更新 / 已存档 / 没统计到 / …）。 */
export function 右文案(种类: 日种类, 状态?: string, 更新时间?: string): string {
  if (种类 === '起算前') return '还没开始统计'
  if (种类 === '没统计到') return '没统计到'
  if (种类 === '还没统计') return '还没统计'
  if (状态 === '未定稿') {
    const t = 时刻(更新时间)
    return t ? `${t} 更新` : '已存档'
  }
  return '已存档'
}

/** 看整个月时右边那句话：先说缺了几天，再说这个月今天几点更新的；过去的月写已存档。 */
export function 整月右文案(范围: 日点[], 今天: string): string {
  const 缺 = 范围.filter((p) => p.种类 === '没统计到').length
  const t = 范围.find((p) => p.日期 === 今天)
  const 更新 = !t ? '已存档' : t.种类 === '还没统计' ? '今天还没统计' : t.种类 === '没统计到' ? '' : 右文案(t.种类, t.状态, t.更新时间)
  return [缺 ? `有 ${缺} 天没统计到` : '', 更新].filter(Boolean).join(' · ')
}

/** 一个月开过的分身常有几十个：本人照列，分身只列用得最多的 5 个，剩下的合成一行，加起来还是他那一行的数。 */
export function 收短分身(全部: 分身用量[]): 分身用量[] {
  const 排 = 全部.filter((m) => !m.本人).toSorted((a, b) => b.总量 - a.总量)
  if (排.length <= 6) return 全部
  const 剩 = 排.slice(5)
  return [...全部.filter((m) => m.本人), ...排.slice(0, 5), { 身份: '其余', 名字: `其余 ${剩.length} 个`, 总量: 剩.reduce((n, m) => n + m.总量, 0) }]
}

/** 「谁用的」区没有行时写什么。 */
export function 员工区文案(种类: 日种类, 整月 = false): string {
  const 这段 = 整月 ? '这个月' : '这天'
  if (种类 === '起算前') return '起算之前没统计'
  if (种类 === '没统计到') return `${这段}没统计到`
  if (种类 === '没用量') return `${这段}员工没干活`
  if (种类 === '还没统计') return '今天还没统计到'
  return ''
}

/** ISO 时间换北京时间的 hh:mm。 */
export function 时刻(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d)
  const h = p.find((x) => x.type === 'hour')?.value
  const m = p.find((x) => x.type === 'minute')?.value
  return h && m ? `${h}:${m}` : ''
}

/** ‹ 能不能往前翻：窗口头一天已经到起算日（或更早）、或读不到起算日时不能。 */
export function 还能往前(范围头: string, 起算日?: string): boolean {
  if (!起算日) return false
  return 范围头 > 起算日
}

/** › 能不能往后翻：范围末已经是今天就不能。 */
export function 还能往后(范围末: string, 今天: string): boolean {
  return 范围末 < 今天
}