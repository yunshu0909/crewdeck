import { 旧数还能看, 额度脑们, type 额度卡, type 额度脑, type 额度预览 } from '../../shared/quota'
import { locateProgram } from '../brains/locate'
import { queryAgy } from './agy'
import { claudeCard } from './claude'
import { queryCodex } from './codex'
import { AGAIN_MS, 写旧数, 忘尝试, 清旧数, 记尝试, 读旧数, 取尝试, 有尝试记录 } from './last'
import { afterQuotaDirReset } from './store'

// 额度页一家一张卡（问题池 #62）：Claude Code 读它干活时报过的，Codex、Antigravity 打开页面时问它们自己的官方程序，
// DeepSeek 不查（按量付费）。没装的返回「没装」，页面不画。只起你电脑上已经装好、已经登录的官方程序，不碰登录凭证。
//
// 问题池 #66：Codex、Antigravity 成功查到的数记一份旧数（last.ts）。打开页面先拿旧数，60 秒内不重起程序；
// 10 秒没结果就收程序，有旧数继续显示旧数。60 秒按「最近一次尝试」算，失败也算一次，免得开关页面反复起程序。

const TIMEOUT_MS = 10000
const PROGRAM: Record<额度脑, string> = { claude: 'claude', codex: 'codex', agy: 'agy', dsh: 'dsh' }
/** 同一家同时只查一次：几次一起点开共用一个结果。 */
const running = new Map<string, Promise<额度卡>>()
/** Codex 官方回复里带邮箱时，只在这次运行的内存里记住，认出来换号就作废旧数。 */
const accounts = new Map<string, string>()

afterQuotaDirReset(() => accounts.clear())

const isQuotaBrain = (v: unknown): v is 额度脑 => typeof v === 'string' && (额度脑们 as string[]).includes(v)

/** 找程序：测试模式没指定替身的一律算没装（绝不碰你真的程序、不花你的额度）；找不到也算没装。 */
function programOf(脑: 额度脑, env: NodeJS.ProcessEnv): string | undefined {
  if (env.CREWDECK_TEST === '1' && !env[`CREWDECK_BRAIN_${PROGRAM[脑].toUpperCase()}`]) return undefined
  try {
    return locateProgram(PROGRAM[脑], env)
  } catch {
    return undefined
  }
}

export interface QuotaOptions {
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  now?: () => number
}

function rememberAccount(key: string | undefined): void {
  if (!key) return
  const prev = accounts.get('codex')
  if (prev && prev !== key) {
    清旧数('codex')
    忘尝试('codex')
    // 页面手上可能还画着原账号的数：当场叫它撤下来，别等新账号超时
    notifyInvalid?.('codex')
  }
  accounts.set('codex', key)
}

/** 主进程认出换号、旧数作废时通知设置窗口；没开设置窗口就没人听。 */
let notifyInvalid: ((脑: 额度脑) => void) | undefined
export function setQuotaInvalidNotifier(fn: (脑: 额度脑) => void): void {
  notifyInvalid = fn
}

/** 一家的卡。 */
export function quotaOf(脑: unknown, opts: QuotaOptions = {}): Promise<额度卡> {
  if (!isQuotaBrain(脑)) return Promise.resolve({ 状态: '没装' })
  const env = opts.env ?? process.env
  const program = programOf(脑, env)
  if (!program) return Promise.resolve({ 状态: '没装' })
  if (脑 === 'dsh') return Promise.resolve({ 状态: '按量' })
  if (脑 === 'claude') return Promise.resolve(claudeCard())
  const now = opts.now ?? Date.now
  const at = now()
  const 有记录 = 有尝试记录(脑)
  // 60 秒内查过（成功、失败都算）：直接给当时的结果，不再起程序
  const recent = 取尝试(脑, at)
  if (recent) return Promise.resolve(recent)
  // App 重启后内存里的尝试没了，才看旧数自己的查询时刻；这次运行里查过（哪怕过期）就照尝试的起点算
  const fresh = 读旧数(脑)
  if (!有记录 && fresh && 旧数还能看(fresh, at) && at - fresh.时刻 < AGAIN_MS) return Promise.resolve(fresh)
  const key = `${脑}\n${program}`
  const busy = running.get(key)
  if (busy) return busy
  const q = { timeoutMs: opts.timeoutMs ?? TIMEOUT_MS, now }
  const p = (脑 === 'codex' ? queryCodex(program, env, { ...q, onAccount: rememberAccount }) : queryAgy(program, env, q))
    .then((card) => {
      记尝试(脑, at, card)
      if (card.状态 === '有数') 写旧数(脑, card)
      else if (card.状态 === '没登录' || (card.状态 === '查不到' && card.作废旧数)) 清旧数(脑)
      return card
    })
    .finally(() => running.delete(key))
  running.set(key, p)
  return p
}

/** 打开额度页先问一句：先画哪张卡、要不要后台去问官方程序。 */
export function quotaPreview(脑: unknown, opts: QuotaOptions = {}): 额度预览 {
  const env = opts.env ?? process.env
  const now = opts.now ?? Date.now
  if (!isQuotaBrain(脑)) return { 卡: { 状态: '没装' }, 更新: false }
  const program = programOf(脑, env)
  if (!program) return { 卡: { 状态: '没装' }, 更新: false }
  if (脑 === 'dsh') return { 卡: { 状态: '按量' }, 更新: false }
  if (脑 === 'claude') return { 卡: claudeCard(), 更新: false }
  const 有记录 = 有尝试记录(脑)
  const recent = 取尝试(脑, now())
  if (recent) {
    // 普通失败（不是没登录/没订阅额度）且旧数还能看：先接着显示旧数，60 秒内也不重查
    if (recent.状态 === '查不到' && !recent.作废旧数) {
      const disk = 读旧数(脑)
      // 过期也留着：页面要能继续写「已过刷新时间」，不能换成一条「暂时查不到」
      if (disk) return { 卡: disk, 更新: false }
    }
    return { 卡: recent, 更新: false }
  }
  const disk = 读旧数(脑)
  // 过期也交出去：页面要画空条和「已过刷新时间」，不是「查询中…」；要不要更新看尝试/旧数时刻
  if (disk) return { 卡: disk, 更新: 有记录 || now() - disk.时刻 >= AGAIN_MS }
  return { 更新: true }
}
