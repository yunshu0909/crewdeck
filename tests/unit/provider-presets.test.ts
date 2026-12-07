import { describe, expect, it } from 'vitest'
import { MAX_OUTPUT_CAP, PRESETS, PROVIDER_IDS, isProviderId, modelCapabilities, modelDefaults } from '../../src/main/provider/presets'

describe('第三方接入 · 供应商预设', () => {
  it('只认老板定的 5 家，地址和认证变量各是各的', () => {
    expect([...PROVIDER_IDS]).toEqual(['deepseek', 'zhipu-api', 'kimi-api', 'zhipu-coding', 'kimi-coding'])
    expect(PRESETS.deepseek).toMatchObject({ baseUrl: 'https://api.deepseek.com/anthropic', authEnv: 'ANTHROPIC_AUTH_TOKEN', keyPrefix: 'sk-', defaultModel: 'deepseek-flash' })
    expect(PRESETS['zhipu-api']).toMatchObject({ baseUrl: 'https://open.bigmodel.cn/api/anthropic', authEnv: 'ANTHROPIC_API_KEY', defaultModel: 'glm-5.3' })
    expect(PRESETS['kimi-api']).toMatchObject({ baseUrl: 'https://api.moonshot.cn/anthropic', authEnv: 'ANTHROPIC_AUTH_TOKEN', defaultModel: 'kimi-k3' })
    expect(PRESETS['zhipu-coding']).toMatchObject({ baseUrl: 'https://open.bigmodel.cn/api/anthropic', authEnv: 'ANTHROPIC_API_KEY', defaultModel: 'glm-5.3' })
    expect(PRESETS['kimi-coding']).toMatchObject({ baseUrl: 'https://api.kimi.com/coding/', authEnv: 'ANTHROPIC_API_KEY', defaultModel: 'kimi-for-coding' })
  })

  it('只给 Codepal 有过的能力：上下文、输出上限、思考档位照预设，未知模型用这家默认', () => {
    expect(PRESETS.deepseek.defaults).toMatchObject({ contextTokens: 1000000, maxOutputTokens: MAX_OUTPUT_CAP, autoCompactWindow: 786432 })
    expect(modelDefaults(PRESETS.deepseek, 'deepseek-flash')).toEqual(PRESETS.deepseek.defaults)
    expect(modelDefaults(PRESETS.deepseek, 'deepseek-unknown')).toEqual(PRESETS.deepseek.defaults)
    expect(modelDefaults(PRESETS['kimi-api'], 'kimi-k3').maxOutputTokens).toBe(32768)
    expect(PRESETS['zhipu-api'].alwaysThinkingEnabled).toBe(true)
    expect(modelCapabilities(PRESETS['zhipu-api'], 'glm-5.3').alwaysThinkingEnabled).toBe(true)
    expect(modelCapabilities(PRESETS['kimi-coding'], 'kimi-for-coding').efforts).toEqual(['low', 'high', 'max'])
  })

  it('未知供应商不认', () => {
    expect(isProviderId('deepseek')).toBe(true)
    expect(isProviderId('minimax-api')).toBe(false)
    expect(isProviderId('')).toBe(false)
    expect(isProviderId(null)).toBe(false)
  })
})
