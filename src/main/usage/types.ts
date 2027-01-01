import type { BrainId } from '../../shared/types'
import type { Place } from '../paths'
export const ALGORITHM_VERSION = 1
export const TIMEZONE = 'Asia/Shanghai'
export type UsageRoute = '主对话' | '后台帮手' | '另起命令行'
/** 四项互不重叠的 token。 */
export interface Four {
  输入: number
  缓存读: number
  缓存写: number
  输出: number
}
export type RawFields = Record<string, unknown>
export interface Leaf extends Four {
  /** 各家的原始字段，以后改口径还能重算。 */
  原始?: RawFields
}
export interface SessionNote {
  员工: string
  员工身份?: string
  名字?: string
  文件夹?: string
  大脑: BrainId
  会话号: string
  来路: UsageRoute
  记录根目录?: string
  活编号?: string
  /** 这是父会话派出的子代理，不是员工另起的一次命令行；命令行次数不另算。 */
  子代理?: boolean
}
export interface BrainProcessNote {
  员工: string
  员工身份?: string
  文件夹?: string
  名字?: string
  大脑: BrainId
  进程号: number
  启动?: string
}
export interface LedgerEntry {
  时间: string
  员工: string
  员工身份: string
  名字: string
  大脑: BrainId
  会话号: string
  来路: UsageRoute
  记录根目录?: string
  活编号?: string
  子代理?: boolean
}
export interface BrainProcessEntry {
  员工: string
  员工身份: string
  名字: string
  文件夹?: string
  大脑: BrainId
  进程号: number
  启动?: string
  最后看到: string
}
export interface FileState {
  大小: number
  修改: number
  设备: number
  节点: number
  读到: number
  剩余: string
  /** Codex 等文件首行里认出的会话号，省得每次重新读首行。 */
  会话号?: string
}
export interface CluadeMessage {
  文件: string
  员工身份: string
  员工: string
  名字: string
  大脑: BrainId
  会话号: string
  来路: UsageRoute
  天: string
  模型: string
  时间: number
  四项: Four
  原始?: RawFields
  顺序: number
}
export interface CodexSession {
  员工: string
  员工身份: string
  名字: string
  大脑: BrainId
  会话号: string
  来路: UsageRoute
  层级: number
  上一层?: string
  记录根目录?: string
  累计: Four
  /** 原始累计（Codex 的输入含缓存读），求差用；累计是四项归一后的展示口径。 */
  原始累计?: { 输入: number; 缓存读: number; 输出: number }
  模型: string
  首见?: number
  最后时间?: number
  估算?: boolean
  跳过到?: number
  源已不在?: boolean
  文件: string[]
  /** 最近几条累计快照，用来核子会话的回放前缀。 */
  最近快照?: Array<{ 时间: number; 输入: number; 缓存读: number; 输出: number; 原始: { 输入: number; 缓存读: number; 输出: number } }>
  /** 这个会话所有见过的原始累计快照（含回放），用来识别归档副本和续写副本。 */
  已见快照?: Record<string, true>
  /** 只按累计值记的见过集合，用来核子会话的回放前缀（时间可能被重写）。 */
  已见累计?: Record<string, true>
  /** 显式/文件名线索的父会话；子会话先跳过父会话里出现过的回放前缀。 */
  fork父?: string
  /** 分叉前缀还没定完：逐条拿父会话见过的累计值比对。 */
  fork待定?: boolean
}
export interface DshStep {
  天: string
  模型: string
  时间: number
  四项: Four
  原始?: RawFields
  /** 这个步骤实际已计入日账的贡献；更新快照时只撤回这一笔。 */
  已计?: Four
  /** 起算时刻前最后一次累计快照，作为之后增量的基线。 */
  基线?: Four
}
export interface DshSession {
  员工: string
  员工身份: string
  名字: string
  大脑: BrainId
  会话号: string
  来路: UsageRoute
  层级: number
  上一层?: string
  记录根目录?: string
  步骤: Record<string, DshStep>
  源已不在?: boolean
  文件: string[]
}
export interface SessionBucket {
  员工: string
  /** 这个会话小计对应的源文件（子代理用小计自己的文件），用来判断源还在不在。 */
  文件?: string
  员工身份: string
  名字: string
  大脑: BrainId
  会话号: string
  来路: UsageRoute
  层级: number
  上一层?: string
  记录根目录?: string
  /** 天 → 模型 → 四项。来路就是会话本身的来路。 */
  天: Record<string, Record<string, Leaf>>
  源已不在?: boolean
}
export interface LateRecord {
  时间: string
  会话号?: string
  员工: string
  员工身份: string
  名字: string
  大脑: BrainId
  来路: UsageRoute
  模型: string
  天: string
  四项: Four
  原因: string
}
export interface DayStatus {
  状态: '未定稿' | '完整' | '部分源已不在' | '按最后一次快照存档' | '当天没有用量' | '没统计到'
  定稿时刻?: string
}
export interface FinalInfo {
  定稿时刻: string
  状态: Exclude<DayStatus['状态'], '未定稿'>
}
export interface UsageState {
  版本: 1
  文件: Record<string, FileState>
  会话桶: Record<string, SessionBucket>
  claude: Record<string, CluadeMessage>
  codex: Record<string, CodexSession>
  dsh: Record<string, DshSession>
  /** 会话的证据父级（「大脑:会话号」→ 父会话号）；没用量小计的中间层也留着，跨日回认不断。 */
  父子?: Record<string, string>
  /** Antigravity：每个会话记过账的那几句（编号 → 1），文件被换掉从头读也不重算。 */
  agy: Record<string, Record<string, 1>>
  覆盖: Record<string, { 首次: string; 最后: string }>
  迟到: Record<string, LateRecord[]>
  定稿: Record<string, FinalInfo>
  命令行: Record<string, { 认下: number; 没认出: number }>
  codexMeta: Record<string, { id: string; 父?: string; forkedFrom?: string; 时间?: number; 大小?: number; 修改?: number; 模型?: string }>
}
export interface DayBrain {
  模型: Record<string, Record<string, Leaf>>
  合计: Leaf
}
export interface DayEmployee {
  名字: string
  大脑: Record<string, DayBrain>
  合计: Leaf
}
export interface DaySession {
  会话号: string
  员工: string
  员工身份: string
  名字: string
  大脑: BrainId
  来路: UsageRoute
  层级: number
  上一层?: string
  输入: number
  缓存读: number
  缓存写: number
  输出: number
  总量: number
  不含缓存读: number
  最后看到: string
}
export interface DayFile {
  日期: string
  时区: string
  算法版本: number
  状态: DayStatus['状态']
  定稿时刻?: string
  /** 起算那天标明从北京时间几点起。 */
  从时刻?: string
  更新时间: string
  员工: Record<string, DayEmployee>
  总计: Leaf
  会话小计: DaySession[]
  另起命令行: { 认下: number; 没认出: number }
  迟到记录: LateRecord[]
}
/** 「谁用的」只看这两样；一天的日文件、几天加起来的都行。 */
export type DayRows = Pick<DayFile, '员工' | '会话小计'>
export interface ScanOptions {
  place: Place
  now: () => Date
  env?: NodeJS.ProcessEnv
  home?: string
}
export interface ScanResult {
  日期: string
  错误: string[]
  定稿: string[]
  文件: number
  会话: number
  用量: number
  用时毫秒: number
  峰值字节?: number
}
export interface UsageHooks {
  noteSession(note: SessionNote): void
  brainProcess(note: BrainProcessNote): void
}
export interface UsageOptions {
  place: Place
  now: () => Date
  env?: NodeJS.ProcessEnv
  /** 子进程扫库；测试或没有 Electron 时留空，退回主进程里扫。 */
  spawnScan?: () => Promise<ScanResult | undefined>
  /** 进程发现；测试可注入。 */
  processes?: { poll: () => { 认下: number; 没认出: number; 毫秒: number } | Promise<{ 认下: number; 没认出: number; 毫秒: number }> | undefined; hasWork?: () => boolean }
  scanEveryMs?: number
  processEveryMs?: number
}
export const emptyFour = (): Four => ({ 输入: 0, 缓存读: 0, 缓存写: 0, 输出: 0 })
export const fourTotal = (x: Four): number => x.输入 + x.缓存读 + x.缓存写 + x.输出
export const withoutCacheRead = (x: Four): number => x.输入 + x.缓存写 + x.输出
export function addFour(a: Four, b: Four): Four {
  return { 输入: a.输入 + b.输入, 缓存读: a.缓存读 + b.缓存读, 缓存写: a.缓存写 + b.缓存写, 输出: a.输出 + b.输出 }
}
export function subFour(a: Four, b: Four): Four {
  return {
    输入: Math.max(0, a.输入 - b.输入),
    缓存读: Math.max(0, a.缓存读 - b.缓存读),
    缓存写: Math.max(0, a.缓存写 - b.缓存写),
    输出: Math.max(0, a.输出 - b.输出)
  }
}
export function sameFour(a: Four, b: Four): boolean {
  return a.输入 === b.输入 && a.缓存读 === b.缓存读 && a.缓存写 === b.缓存写 && a.输出 === b.输出
}
export function normalizeFour(raw: unknown): Four {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const n = (v: unknown): number => {
    const x = Number(v)
    return Number.isFinite(x) && x > 0 ? Math.floor(x) : 0
  }
  return { 输入: n(o.输入), 缓存读: n(o.缓存读), 缓存写: n(o.缓存写), 输出: n(o.输出) }
}
export const sessionKey = (brain: BrainId, id: string): string => `${brain}:${id}`
