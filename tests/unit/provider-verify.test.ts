import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MIN_CLAUDE_VERSION, ProviderRefused, ProviderVerificationError, compareVersions, modelMatches, parseVersion, requireCliVersion, verifyThirdParty } from '../../src/main/provider/verify'
import { PRESETS } from '../../src/main/provider/presets'
import { ProviderStore } from '../../src/main/provider/store'
import { checkPick, parsePick } from '../../src/main/provider/guard'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })

describe('第三方接入 · 启动前核对', () => {
  it('版本门槛 2.1.251；认不出也停', () => {
    expect(MIN_CLAUDE_VERSION).toBe('2.1.251')
    expect(parseVersion('2.1.999 (Claude Code)')).toBe('2.1.999')
    expect(compareVersions('2.1.250', '2.1.251')).toBeLessThan(0)
    expect(requireCliVersion('2.1.251')).toBe('2.1.251')
    expect(requireCliVersion('2.1.999 (Claude Code)')).toBe('2.1.999')
    expect(() => requireCliVersion('2.1.250')).toThrow(ProviderRefused)
    expect(() => requireCliVersion(undefined)).toThrow(ProviderRefused)
  })

  it('settings 冲突时只停第三方入口', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-verify-'))
    dirs.push(root)
    const configDir = path.join(root, 'config')
    const cwd = path.join(root, 'work')
    fs.mkdirSync(configDir, { recursive: true })
    fs.mkdirSync(cwd, { recursive: true })
    const ok = verifyThirdParty({ version: '2.1.999', cwd, configDir, preset: PRESETS.deepseek })
    expect(ok).toBe('2.1.999')
    fs.writeFileSync(path.join(configDir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_CUSTOM_HEADERS: 'x' } }))
    expect(() => verifyThirdParty({ version: '2.1.999', cwd, configDir, preset: PRESETS.deepseek })).toThrow(/绕过这家/)
  })

  it('返回的模型名必须和原生模型名一致', () => {
    expect(modelMatches('deepseek-flash', 'deepseek-flash')).toBe(true)
    expect(modelMatches('DeepSeek-Flash', 'deepseek-flash')).toBe(true)
    expect(modelMatches('default', 'deepseek-flash')).toBe(false)
    expect(modelMatches(undefined, 'deepseek-flash')).toBe(false)
  })
})

describe('第三方接入 · 发送前核对选择', () => {
  it('核对失败仅拦同一模型和档位的立即重试，提示不延长等待，稍后可重新核对', () => {
    const pick = { 模型: 'deepseek/deepseek-flash', 思考: 'max' }
    const failure = new ProviderVerificationError('核对超时', 'deepseek', pick.模型, pick.思考)
    const now = Date.now()
    expect(() => failure.checkRetry(pick, now)).toThrow(/DeepSeek.*秒后/)
    expect(() => failure.checkRetry({ ...pick, 思考: 'high' }, now)).not.toThrow()
    expect(() => failure.checkRetry({ ...pick, 模型: 'deepseek/deepseek-v4-pro' }, now)).not.toThrow()
    expect(() => failure.checkRetry(pick, now + 20000)).toThrow(/DeepSeek.*秒后/)
    expect(() => failure.checkRetry(pick, now + 30000)).not.toThrow()
  })

  it('只把已知供应商的两段值当第三方项，官方简称不碰', () => {
    expect(parsePick('deepseek/deepseek-flash')).toEqual({ providerId: 'deepseek', modelName: 'deepseek-flash' })
    expect(parsePick('zhipu-coding/glm-5.3')).toEqual({ providerId: 'zhipu-coding', modelName: 'glm-5.3' })
    expect(parsePick('sonnet')).toBeUndefined()
    expect(parsePick('unknown/model')).toBeUndefined()
    expect(parsePick('deepseek/')).toBeUndefined()
    expect(parsePick('/x')).toBeUndefined()
  })

  it('没测通、Key 读不出、模型删了都阻塞，不删选择', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-guard-'))
    dirs.push(root)
    const store = new ProviderStore(root)
    store.setKey('deepseek', 'sk-demo-12345678')
    const pick = parsePick('deepseek/deepseek-flash')!
    expect(checkPick(store, pick)).toEqual({ ok: false, reason: '这个模型在重测，先停住' })
    const m = store.modelOf('deepseek', 'deepseek-flash')
    store.writeStatus('deepseek', m, { ok: true, reason: null, message: null }, '2.1.999')
    expect(checkPick(store, pick)).toEqual({ ok: true })
    store.removeModel('deepseek', 'deepseek-flash')
    expect(checkPick(store, pick)).toEqual({ ok: false, reason: '这个模型已经不在这家的列表里，先停住' })
  })
})
