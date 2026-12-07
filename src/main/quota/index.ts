import { 额度脑们, type 额度卡, type 额度脑 } from '../../shared/quota'
import { locateProgram } from '../brains/locate'
import { queryAgy } from './agy'
import { claudeCard } from './claude'
import { queryCodex } from './codex'

// 额度页一家一张卡（问题池 #62）：Claude Code 读它干活时报过的，Codex、Antigravity 打开页面时问它们自己的官方程序，
// DeepSeek 不查（按量付费）。没装的返回「没装」，页面不画。只起你电脑上已经装好、已经登录的官方程序，不碰登录凭证。

const TIMEOUT_MS = 20000
const PROGRAM: Record<额度脑, string> = { claude: 'claude', codex: 'codex', agy: 'agy', dsh: 'dsh' }
/** 同一家同时只查一次：几次一起点开共用一个结果。 */
const running = new Map<string, Promise<额度卡>>()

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

/** 一家的卡。 */
export function quotaOf(脑: unknown, opts: QuotaOptions = {}): Promise<额度卡> {
  if (!isQuotaBrain(脑)) return Promise.resolve({ 状态: '没装' })
  const env = opts.env ?? process.env
  const program = programOf(脑, env)
  if (!program) return Promise.resolve({ 状态: '没装' })
  if (脑 === 'dsh') return Promise.resolve({ 状态: '按量' })
  if (脑 === 'claude') return Promise.resolve(claudeCard())
  const key = `${脑}\n${program}`
  const busy = running.get(key)
  if (busy) return busy
  const q = { timeoutMs: opts.timeoutMs ?? TIMEOUT_MS, now: opts.now ?? Date.now }
  const p = (脑 === 'codex' ? queryCodex(program, env, q) : queryAgy(program, env, q)).finally(() => running.delete(key))
  running.set(key, p)
  return p
}
