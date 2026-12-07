import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ProviderStore } from '../../src/main/provider/store'

const dirs: string[] = []
function store(): ProviderStore {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-provider-'))
  dirs.push(dir)
  return new ProviderStore(dir)
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

describe('第三方接入 · 本机存储', () => {
  it('第一次存 Key 自动加默认模型；Key 只写不读回界面', () => {
    const s = store()
    s.setKey('deepseek', 'sk-demo-12345678')
    const view = s.providerView('deepseek')
    expect(view.models.map((m) => m.name)).toEqual(['deepseek-flash'])
    expect(view.keyReadable).toBe(true)
    expect(JSON.stringify(view)).not.toContain('demo-12345678')
    expect(s.readKey('deepseek')).toBe('sk-demo-12345678')
  })

  it('目录 0700、文件 0600', () => {
    const s = store()
    s.setKey('zhipu-api', 'zp-demo-12345678')
    expect(fs.statSync(s.home).mode & 0o777).toBe(0o700)
    expect(fs.statSync(path.join(s.home, 'secrets', 'zhipu-api.json')).mode & 0o777).toBe(0o600)
  })

  it('模型名规则、重名、不能和供应商同名', () => {
    const s = store()
    s.setKey('deepseek', 'sk-demo-12345678')
    expect(() => s.addModel('deepseek', 'a b')).toThrow(/只能用/)
    expect(() => s.addModel('deepseek', '../x')).toThrow(/只能用/)
    expect(() => s.addModel('deepseek', 'kimi-api')).toThrow(/同名/)
    s.addModel('deepseek', 'deepseek-reasoner')
    expect(() => s.addModel('deepseek', 'DeepSeek-Reasoner')).toThrow(/已经有/)
  })

  it('每个模型能改默认思考档位；这家不支持的档位拒绝；清空回预设默认', () => {
    const s = store()
    s.setKey('deepseek', 'sk-demo-12345678')
    expect(s.updateModel('deepseek', 'deepseek-flash', 'high').effort).toBe('high')
    expect(() => s.updateModel('deepseek', 'deepseek-flash', 'xhigh')).toThrow(/不支持/)
    expect(s.updateModel('deepseek', 'deepseek-flash', null).effort).toBe(null)
  })

  it('删模型连状态一起删；坏配置不覆盖', () => {
    const s = store()
    s.setKey('deepseek', 'sk-demo-12345678')
    const m = s.addModel('deepseek', 'deepseek-reasoner')
    s.writeStatus('deepseek', m, { ok: true, reason: null, message: null }, '2.1.999')
    expect(Object.keys(s.readStatuses())).toContain('deepseek__deepseek-reasoner')
    s.removeModel('deepseek', 'deepseek-reasoner')
    expect(Object.keys(s.readStatuses())).not.toContain('deepseek__deepseek-reasoner')
    fs.writeFileSync(path.join(s.home, 'models.json'), '{坏')
    expect(() => s.readConfig()).toThrow(/无法解析/)
  })

  it('同名重加是新实例，旧调用结果不认', () => {
    const s = store()
    s.setKey('deepseek', 'sk-demo-12345678')
    const first = s.addModel('deepseek', 'deepseek-reasoner')
    s.removeModel('deepseek', 'deepseek-reasoner')
    const second = s.addModel('deepseek', 'deepseek-reasoner')
    expect(first.uid).not.toBe(second.uid)
    expect(s.isCurrentModel('deepseek', first)).toBe(false)
    expect(s.isCurrentModel('deepseek', second)).toBe(true)
  })

  it('换 Key 作废旧结果；连续换两次只认最后一次；CLI 版本变了不认', () => {
    const s = store()
    s.setKey('deepseek', 'sk-demo-12345678')
    const m = s.modelOf('deepseek', 'deepseek-flash')
    s.writeStatus('deepseek', m, { ok: true, reason: null, message: null }, '2.1.999')
    expect(s.usable('deepseek', 'deepseek-flash')).toBe(true)
    s.setKey('deepseek', 'sk-demo-87654321')
    expect(s.usable('deepseek', 'deepseek-flash')).toBe(false)
    const again = s.modelOf('deepseek', 'deepseek-flash')
    s.writeStatus('deepseek', again, { ok: true, reason: null, message: null }, '2.1.999')
    expect(s.usable('deepseek', 'deepseek-flash')).toBe(true)
    s.setKey('deepseek', 'sk-demo-00001111')
    expect(s.usable('deepseek', 'deepseek-flash')).toBe(false)
    const last = s.modelOf('deepseek', 'deepseek-flash')
    s.writeStatus('deepseek', last, { ok: true, reason: null, message: null }, '2.2.0')
    expect(s.usable('deepseek', 'deepseek-flash')).toBe(true)
    expect(s.usable('deepseek', 'deepseek-flash')).toBe(true)
  })

  it('能用的只算 Key 读得出且最近测试通过', () => {
    const s = store()
    s.setKey('deepseek', 'sk-demo-12345678')
    expect(s.usable('deepseek', 'deepseek-flash')).toBe(false)
    const m = s.modelOf('deepseek', 'deepseek-flash')
    s.writeStatus('deepseek', m, { ok: true, reason: null, message: null }, '2.1.999')
    expect(s.usable('deepseek', 'deepseek-flash')).toBe(true)
    expect(s.usableModels('deepseek').map((x) => x.name)).toEqual(['deepseek-flash'])
    expect(s.usableModels('deepseek').map((x) => x.name)).toEqual(['deepseek-flash'])
    fs.rmSync(path.join(s.home, 'secrets', 'deepseek.json'))
    expect(s.usable('deepseek', 'deepseek-flash')).toBe(false)
  })
})
