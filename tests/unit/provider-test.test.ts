import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ProviderStore } from '../../src/main/provider/store'
import { testModel } from '../../src/main/provider/test'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })

function fake(dir: string, ok: boolean): string {
  const file = path.join(dir, 'fake-claude.cjs')
  fs.writeFileSync(file, `#!/usr/bin/env node
const fs = require('node:fs')
if (process.env.FAKE_ENV_LOG) fs.writeFileSync(process.env.FAKE_ENV_LOG, JSON.stringify(process.env))
process.stdin.resume()
process.stdin.on('end', () => {
  console.log(JSON.stringify(${ok
    ? `{ type: 'result', subtype: 'success', is_error: false, result: 'CREWDECK_OK' }`
    : `{ type: 'result', subtype: 'success', is_error: false, result: 'API Error: 401 invalid api key' }`}))
  process.exit(0)
})
`)
  fs.chmodSync(file, 0o755)
  return file
}

describe('第三方接入 · 测一下', () => {
  it('测通：环境只有这一家的地址/Key/原生模型，结果绑定 Key 版本、模型 UID、CLI 版本', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-test-'))
    dirs.push(dir)
    const store = new ProviderStore(dir)
    store.setKey('deepseek', 'sk-demo-12345678')
    const envLog = path.join(dir, 'env.json')
    const status = await testModel({
      program: fake(dir, true),
      store,
      baseEnv: { ...process.env, ANTHROPIC_BASE_URL: 'https://old.example', CLAUDE_CODE_OAUTH_TOKEN: 'oauth', FAKE_ENV_LOG: envLog },
      configDir: path.join(dir, 'claude-home'),
      cwd: dir,
      providerId: 'deepseek',
      modelName: 'deepseek-flash',
      cliVersion: '2.1.999',
      timeoutMs: 10000
    })
    expect(status.ok).toBe(true)
    expect(status.cliVersion).toBe('2.1.999')
    expect(status.endpoint).toBe('https://api.deepseek.com/anthropic')
    const env = JSON.parse(fs.readFileSync(envLog, 'utf8')) as Record<string, string>
    expect(env.ANTHROPIC_BASE_URL).toBe('https://api.deepseek.com/anthropic')
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe('sk-demo-12345678')
    expect(env.ANTHROPIC_MODEL).toBe('deepseek-flash')
    expect(env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN')
    expect(store.usable('deepseek', 'deepseek-flash')).toBe(true)
  })

  it('401 判 Key 无效，结果不解锁', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-test-'))
    dirs.push(dir)
    const store = new ProviderStore(dir)
    store.setKey('deepseek', 'sk-demo-12345678')
    const status = await testModel({
      program: fake(dir, false),
      store,
      baseEnv: { ...process.env },
      configDir: path.join(dir, 'claude-home'),
      cwd: dir,
      providerId: 'deepseek',
      modelName: 'deepseek-flash',
      cliVersion: '2.1.999',
      timeoutMs: 10000
    })
    expect(status.ok).toBe(false)
    expect(status.reason).toBe('key')
    expect(store.usable('deepseek', 'deepseek-flash')).toBe(false)
  })
})
