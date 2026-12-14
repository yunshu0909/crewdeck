import { describe, expect, it } from 'vitest'
import { PRESETS, modelDefaults } from '../../src/main/provider/presets'
import { LaunchRefused, settingsOverlay, thirdPartyEnv } from '../../src/main/provider/launch'
import { findSettingsConflicts } from '../../src/main/provider/conflicts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

describe('第三方接入 · 启动环境', () => {
  it('父环境里的旧地址、旧 Key、OAuth、模型变量都被清掉，只留这一家的', () => {
    const parent = {
      PATH: '/usr/bin',
      HOME: '/tmp/home',
      ANTHROPIC_BASE_URL: 'https://old.example',
      ANTHROPIC_API_KEY: 'old-key',
      ANTHROPIC_AUTH_TOKEN: 'old-token',
      ANTHROPIC_MODEL: 'claude-sonnet',
      ANTHROPIC_CUSTOM_HEADERS: 'x-old: 1',
      CLAUDE_CODE_OAUTH_TOKEN: 'oauth-secret',
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1',
      HTTP_USER_AGENT: 'old-agent',
      OTHER: 'keep'
    } as NodeJS.ProcessEnv
    const preset = PRESETS.deepseek
    const env = thirdPartyEnv(parent, preset, modelDefaults(preset, 'deepseek-flash'), 'sk-new-key', { modelName: 'deepseek-flash' })
    expect(env.ANTHROPIC_BASE_URL).toBe('https://api.deepseek.com/anthropic')
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe('sk-new-key')
    expect(env.ANTHROPIC_MODEL).toBe('deepseek-flash')
    expect(env.CLAUDE_CODE_SUBAGENT_MODEL).toBe('deepseek-flash')
    for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST', 'HTTP_USER_AGENT']) {
      expect(env).not.toHaveProperty(k)
    }
    expect(env.HOME).toBe('/tmp/home')
    expect(env.OTHER).toBe('keep')
  })

  it('Git Bash 的位置照留（Windows 上 Claude Code 靠它）；Windows 上大小写不同的旧变量也清掉', () => {
    const preset = PRESETS.deepseek
    const parent = { CLAUDE_CODE_GIT_BASH_PATH: 'C:\\Git\\bin\\bash.exe', ...(process.platform === 'win32' ? { Anthropic_Api_Key: 'old-key' } : {}) } as NodeJS.ProcessEnv
    const env = thirdPartyEnv(parent, preset, modelDefaults(preset, 'deepseek-flash'), 'sk-new-key', { modelName: 'deepseek-flash' })
    expect(env.CLAUDE_CODE_GIT_BASH_PATH).toBe('C:\\Git\\bin\\bash.exe')
    expect(env).not.toHaveProperty('Anthropic_Api_Key')
  })

  it('Key 读不出、地址不对：拒绝启动', () => {
    const preset = PRESETS['zhipu-api']
    expect(() => thirdPartyEnv({}, preset, modelDefaults(preset, 'glm-5.3'), '')).toThrow(LaunchRefused)
    const bad = { ...preset, baseUrl: 'http://insecure.example' }
    expect(() => thirdPartyEnv({}, bad, modelDefaults(preset, 'glm-5.3'), 'key-12345678')).toThrow(LaunchRefused)
  })

  it('思考等级、上下文、输出上限和「要求开思考」写进 --settings 覆盖', () => {
    const overlay = JSON.parse(settingsOverlay(PRESETS['zhipu-api'], modelDefaults(PRESETS['zhipu-api'], 'glm-5.3'))) as { alwaysThinkingEnabled?: boolean; env: Record<string, string> }
    expect(overlay.alwaysThinkingEnabled).toBe(true)
    expect(overlay.env.CLAUDE_CODE_EFFORT_LEVEL).toBe('high')
    const chosen = JSON.parse(settingsOverlay(PRESETS['zhipu-api'], modelDefaults(PRESETS['zhipu-api'], 'glm-5.3'), 'max')) as { env: Record<string, string> }
    expect(chosen.env.CLAUDE_CODE_EFFORT_LEVEL).toBe('max')
    expect(overlay.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS).toBe('1048576')
    expect(overlay.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS).toBe('128000')
  })
})

describe('第三方接入 · settings 冲突检查', () => {
  it('只报字段路径，不读值；被注入覆盖的 ANTHROPIC_* 不算', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-conflict-'))
    try {
      const configDir = path.join(root, 'config')
      const cwd = path.join(root, 'work')
      fs.mkdirSync(configDir, { recursive: true })
      fs.mkdirSync(cwd, { recursive: true })
      fs.writeFileSync(path.join(configDir, 'settings.json'), JSON.stringify({
        env: { ANTHROPIC_CUSTOM_HEADERS: 'secret-value', ANTHROPIC_BASE_URL: 'https://fine.example', HTTP_USER_AGENT: 'secret-agent' },
        apiKeyHelper: 'secret-helper'
      }))
      const found = findSettingsConflicts({ cwd, configDir })
      expect(found).toEqual(['env.ANTHROPIC_CUSTOM_HEADERS', 'env.HTTP_USER_AGENT', 'apiKeyHelper'])
      expect(found.join(' ')).not.toContain('secret')
      fs.writeFileSync(path.join(configDir, 'settings.json'), '{坏')
      expect(findSettingsConflicts({ cwd, configDir }).length).toBeGreaterThan(0)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
