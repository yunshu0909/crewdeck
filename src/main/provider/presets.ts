// Claude Code 第三方模型接入 · 供应商预设。
// 地址、认证变量、Key 前缀、默认模型和上下文/输出上限照 CodePal 2.1.19 的预设抄来；
// 这一版只接老板定的 5 家：DeepSeek、智谱 API、Kimi API、智谱 Coding Plan、Kimi Coding Plan。
// 计费：按量，由所选供应商按它的账户收；Crewdeck 不代收、不中转。

export type ProviderId = 'deepseek' | 'zhipu-api' | 'kimi-api' | 'zhipu-coding' | 'kimi-coding'

export interface ProviderModel {
  effort: string | null
  contextTokens: number
  maxOutputTokens: number
  autoCompactWindow: number
}

export interface ProviderPreset {
  id: ProviderId
  name: string
  /** 按量 / 套餐。这一版 5 家都按量。 */
  type: '按量' | '套餐'
  baseUrl: string
  /** 这把 Key 交给 Claude Code 时用的环境变量名。 */
  authEnv: 'ANTHROPIC_AUTH_TOKEN' | 'ANTHROPIC_API_KEY'
  /** 官方 Key 的开头，校验用；空串表示不校验前缀。 */
  keyPrefix: string
  defaultModel: string
  /** 这家支持哪些思考档位（照 Claude Code 的原值）。 */
  efforts: readonly string[]
  defaults: ProviderModel
  /** 已知模型自己的默认参数；没列出的用这家的 defaults。 */
  models: Record<string, ProviderModel>
  /** 这家要求开思考（智谱）。 */
  alwaysThinkingEnabled?: boolean
}

/** Claude Code 发请求时 max_tokens 的上限（CodePal 抓包实测）。 */
export const MAX_OUTPUT_CAP = 128000

const DEEPSEEK_DEFAULTS: ProviderModel = {
  effort: 'max',
  contextTokens: 1000000,
  maxOutputTokens: MAX_OUTPUT_CAP,
  autoCompactWindow: 786432
}

/** 新渠道共享的 Claude Code 参数边界。 */
function channelDefaults(maxOutputTokens = MAX_OUTPUT_CAP): ProviderModel {
  return { effort: 'high', contextTokens: 1048576, maxOutputTokens, autoCompactWindow: 786432 }
}

function preset(config: Omit<ProviderPreset, 'type' | 'efforts' | 'defaults' | 'models'> & {
  efforts?: readonly string[]
  maxOutputTokens?: number
  alwaysThinkingEnabled?: boolean
}): ProviderPreset {
  const defaults = channelDefaults(config.maxOutputTokens)
  const efforts = config.efforts ?? ['low', 'high', 'max']
  return Object.freeze({
    ...config,
    type: '按量',
    efforts: Object.freeze([...efforts]),
    defaults: Object.freeze(defaults),
    models: Object.freeze({ [config.defaultModel]: Object.freeze(defaults) })
  })
}

export const PRESETS: Readonly<Record<ProviderId, ProviderPreset>> = Object.freeze({
  deepseek: Object.freeze({
    id: 'deepseek',
    name: 'DeepSeek',
    type: '按量',
    baseUrl: 'https://api.deepseek.com/anthropic',
    authEnv: 'ANTHROPIC_AUTH_TOKEN',
    keyPrefix: 'sk-',
    defaultModel: 'deepseek-flash',
    efforts: Object.freeze(['low', 'high', 'max']),
    defaults: Object.freeze(DEEPSEEK_DEFAULTS),
    models: Object.freeze({
      'deepseek-flash': DEEPSEEK_DEFAULTS,
      'deepseek-v4-pro': DEEPSEEK_DEFAULTS
    })
  }),
  'zhipu-api': preset({
    id: 'zhipu-api',
    name: '智谱 API',
    baseUrl: 'https://open.bigmodel.cn/api/anthropic',
    authEnv: 'ANTHROPIC_API_KEY',
    keyPrefix: '',
    defaultModel: 'glm-5.3',
    alwaysThinkingEnabled: true
  }),
  'kimi-api': preset({
    id: 'kimi-api',
    name: 'Kimi API',
    baseUrl: 'https://api.moonshot.cn/anthropic',
    authEnv: 'ANTHROPIC_AUTH_TOKEN',
    keyPrefix: '',
    defaultModel: 'kimi-k3',
    maxOutputTokens: 32768
  }),
  'zhipu-coding': preset({
    id: 'zhipu-coding',
    name: '智谱 Coding Plan',
    baseUrl: 'https://open.bigmodel.cn/api/anthropic',
    authEnv: 'ANTHROPIC_API_KEY',
    keyPrefix: '',
    defaultModel: 'glm-5.3',
    alwaysThinkingEnabled: true
  }),
  'kimi-coding': preset({
    id: 'kimi-coding',
    name: 'Kimi Coding Plan',
    baseUrl: 'https://api.kimi.com/coding/',
    authEnv: 'ANTHROPIC_API_KEY',
    keyPrefix: '',
    defaultModel: 'kimi-for-coding',
    maxOutputTokens: 32768
  })
})

export const PROVIDER_IDS = Object.freeze(Object.keys(PRESETS) as ProviderId[])

export function isProviderId(v: unknown): v is ProviderId {
  return typeof v === 'string' && Object.hasOwn(PRESETS, v)
}

/** 取某个模型的默认参数：预设里有就用它自己的，没有用这家的默认。 */
export function modelDefaults(preset: ProviderPreset, name: string): ProviderModel {
  const known = Object.keys(preset.models).find((k) => k.toLowerCase() === name.toLowerCase())
  return { ...(known ? preset.models[known]! : preset.defaults) }
}

/** 这个模型能调哪些思考档位。 */
export function modelCapabilities(preset: ProviderPreset, name: string): { efforts: readonly string[]; alwaysThinkingEnabled?: boolean } {
  return { efforts: preset.efforts, alwaysThinkingEnabled: preset.alwaysThinkingEnabled }
}