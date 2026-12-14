// 第三方接入 · 启动前核对。
// 只核对「第三方入口」：版本、用户/项目/组织托管 settings 冲突、上游模型。
// 核对不了就停第三方入口并说明，不静默继续；官方入口不经过这里，照旧。

import { findSettingsConflicts } from './conflicts'
import { PRESETS, type ProviderId, type ProviderPreset } from './presets'
import type { BrainSetting } from '../employees/brain-settings'

/** CodePal 实测过的最低 Claude Code 版本。 */
export const MIN_CLAUDE_VERSION = '2.1.251'

export class ProviderRefused extends Error {}

// 由员工自己的运行时暂存。只记选择和时间，不持有整份启动参数、对话或 Key。
export class ProviderVerificationError extends ProviderRefused {
  private readonly retryAt = Date.now() + 30000

  constructor(message: string, private readonly provider: ProviderId, private readonly model: string, private readonly effort?: string) {
    super(message)
  }

  checkRetry(pick: BrainSetting, now = Date.now()): void {
    if (pick.模型 !== this.model || pick.思考 !== this.effort || now >= this.retryAt) return
    const seconds = Math.ceil((this.retryAt - now) / 1000)
    throw new ProviderRefused(`${PRESETS[this.provider].name} 刚才没通过模型核对，这句还没发。可以调整思考档位、换模型，或 ${seconds} 秒后再试。`)
  }
}

export function parseVersion(text: string | undefined): string | undefined {
  return /(\d+\.\d+\.\d+)/.exec(String(text || ''))?.[1]
}

/** a < b 返回负数。 */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0)
  }
  return 0
}

export function requireCliVersion(version: string | undefined): string {
  const v = parseVersion(version)
  if (!v) throw new ProviderRefused(`认不出 Claude Code 的版本，第三方模型先停住（至少要 ${MIN_CLAUDE_VERSION}）`)
  if (compareVersions(v, MIN_CLAUDE_VERSION) < 0) {
    throw new ProviderRefused(`Claude Code 是 ${v}，第三方模型要 ${MIN_CLAUDE_VERSION} 以上；先升级，官方模型照常能用`)
  }
  return v
}

/**
 * 第三方启动前核对：版本、settings 冲突、预设。
 * 只停这一家第三方入口；官方会话不受影响。
 */
export function verifyThirdParty(input: { version: string | undefined; cwd: string; configDir: string; preset: ProviderPreset }): string {
  const version = requireCliVersion(input.version)
  const conflicts = findSettingsConflicts({ cwd: input.cwd, configDir: input.configDir })
  if (conflicts.length) {
    throw new ProviderRefused(`你的 Claude Code 设置里有会让请求绕过这家的项（${conflicts.join('、')}），第三方模型先停住；官方模型照常能用`)
  }
  return version
}

/** Claude 回报的 applied.model 和我们要的原生模型名对不上：停。 */
export function modelMatches(applied: unknown, nativeName: string): boolean {
  return typeof applied === 'string' && applied.length > 0 && applied.toLowerCase() === nativeName.toLowerCase()
}
