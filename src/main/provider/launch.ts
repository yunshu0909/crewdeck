// 第三方接入 · 只给「明确选了第三方」的那次 Claude 启动构造环境。
// 官方会话不经过这里，仍然是原来的 brainEnv()。
// 规则照 CodePal 2.1.19：先清掉父环境里所有会把请求带去别家、换认证、改模型/能力的变量，
// 再只加这一家的地址、Key、模型；思考等级和上下文/输出上限走 --settings 覆盖。

import path from 'node:path'
import { checkPick, PickBlocked, type Pick } from './guard'
import { PRESETS, type ProviderPreset, type ProviderModel } from './presets'
import type { ProviderStore } from './store'
import { ProviderRefused, verifyThirdParty } from './verify'

/** 主对话和独立交接都按本次选择核对，不能借正在运行的会话或默认登录。 */
export function resolveProviderLaunch(store: ProviderStore | undefined, version: string | undefined, cwd: string, target: Pick, effort?: string) {
  if (!store) throw new ProviderRefused('第三方接入还没接通，先停住')
  const preset = PRESETS[target.providerId]
  const configDir = path.join(store.home, 'claude-home')
  verifyThirdParty({ version, cwd, configDir, preset })
  const check = checkPick(store, target)
  if (!check.ok) throw new PickBlocked(check.reason)
  const key = store.readKey(target.providerId)
  if (!key) throw new ProviderRefused('这家的 Key 读不出，没启动')
  const model = store.modelOf(target.providerId, target.modelName)
  return {
    preset, key, model, configDir, keyVersion: store.keyVersionOf(target.providerId),
    effort: effort && preset.efforts.includes(effort) ? effort : model.effort
  }
}

/** 除了通配的 ANTHROPIC_* / CLAUDE_CODE_* 之外还要单独清掉的变量。 */
const SCRUB_EXTRA = [
  'HTTP_USER_AGENT',
  'MAX_THINKING_TOKENS',
  'ANTHROPIC_CUSTOM_HEADERS',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_SUBAGENT_MODEL',
  'CLAUDE_CODE_EFFORT_LEVEL',
  'CLAUDE_CODE_AUTO_COMPACT_WINDOW',
  'CLAUDE_CODE_MAX_CONTEXT_TOKENS',
  'CLAUDE_CODE_MAX_OUTPUT_TOKENS',
  'CLAUDE_CODE_DISABLE_THINKING',
  'CLAUDE_CODE_DISABLE_1M_CONTEXT',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'ELECTRON_RUN_AS_NODE'
]

const MODEL_VARS = [
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_FABLE_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'CLAUDE_CODE_SUBAGENT_MODEL'
]

export class LaunchRefused extends Error {}

/** 第三方启动要用的环境。parent 应该是 brainEnv() 清过一轮的环境。 */
export function thirdPartyEnv(parent: NodeJS.ProcessEnv, preset: ProviderPreset, model: ProviderModel, key: string, opts: { modelName?: string; configDir?: string; effort?: string | null } = {}): NodeJS.ProcessEnv {
  if (!key || !key.trim()) throw new LaunchRefused(`${preset.name} 的 Key 读不出，没启动`)
  if (!preset.baseUrl.startsWith('https://')) throw new LaunchRefused(`${preset.name} 的地址不对，没启动`)
  const env: NodeJS.ProcessEnv = { ...parent }
  for (const k of Object.keys(env)) {
    if (/^ANTHROPIC_/.test(k) || /^CLAUDE_CODE_/.test(k) || SCRUB_EXTRA.includes(k)) delete env[k]
  }
  // 这些在通配里已经删过；再确认一次，免得以后正则改动漏掉
  for (const k of SCRUB_EXTRA) delete env[k]
  env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '1' // 通配清理后再设，主对话、帮手和交接一致
  env.ANTHROPIC_BASE_URL = preset.baseUrl
  env[preset.authEnv] = key
  const modelName = opts.modelName ?? preset.defaultModel
  for (const k of MODEL_VARS) env[k] = modelName
  const effort = opts.effort ?? model.effort
  if (effort) env.CLAUDE_CODE_EFFORT_LEVEL = effort
  if (opts.configDir) env.CLAUDE_CONFIG_DIR = opts.configDir
  return env
}

/** 单次启动用的 --settings 覆盖。 */
export function settingsOverlay(preset: ProviderPreset, model: ProviderModel, effort?: string | null): string {
  const env: Record<string, string> = {
    CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(model.contextTokens),
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(model.autoCompactWindow),
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(model.maxOutputTokens)
  }
  const eff = effort ?? model.effort
  if (eff) env.CLAUDE_CODE_EFFORT_LEVEL = eff
  return JSON.stringify({
    ...(preset.alwaysThinkingEnabled ? { alwaysThinkingEnabled: true } : {}),
    env
  })
}

/** 在启动时把「这一句实际发去哪、用哪个模型」写进环境，Claude Code 忽略用户 settings 里的模型和地址。 */
export function markProviderManaged(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST = '1'
  env.DISABLE_TELEMETRY = '1'
  return env
}
