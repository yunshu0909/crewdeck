import { describe, expect, it } from 'vitest'
import { classifyResult, sanitize } from '../../src/main/provider/classify'

const run = (stdout: string, exitCode: number | null = 0, stderr = '', timedOut = false) => classifyResult({ exitCode, stdout, stderr, timedOut })

describe('第三方接入 · 测试结果判定', () => {
  it('正常的成功 JSON 判可用', () => {
    const out = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'CREWDECK_OK' })
    expect(run(out)).toEqual({ ok: true, reason: null, message: null })
  })

  it('Claude Code 把上游错误包在成功 JSON 里也判失败', () => {
    const apiError = (text: string) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text })
    expect(run(apiError('API Error: 401 {"error":"invalid api key"}'))).toMatchObject({ ok: false, reason: 'key' })
    expect(run(apiError('API Error: 402 余额不足'))).toMatchObject({ ok: false, reason: 'balance' })
    expect(run(apiError('API Error: 404 model not found'))).toMatchObject({ ok: false, reason: 'model' })
    expect(run(apiError('API Error: 500 something broke'))).toMatchObject({ ok: false, reason: 'other', message: 'API Error: 500 something broke' })
  })

  it('超时和连不上算连不上', () => {
    expect(run('', null, '', true)).toEqual({ ok: false, reason: 'net', message: null })
    expect(run('', 1, 'fetch failed')).toEqual({ ok: false, reason: 'net', message: null })
    expect(run(JSON.stringify({ type: 'result', subtype: 'success', result: '' }), 0, 'ECONNRESET')).toMatchObject({ ok: false })
  })

  it('成功 JSON 但没有输出不算测通', () => {
    expect(run(JSON.stringify({ type: 'result', subtype: 'success', result: '' }))).toMatchObject({ ok: false, reason: 'other' })
  })

  it('消息里的 Key 被抹掉、截到 60 字', () => {
    const msg = sanitize('bad key sk-abcdefghijklmnopqrstuvwxyz and more detail ' + 'x'.repeat(80))
    expect(msg).not.toContain('sk-abcdefghijklmnopqrstuvwxyz')
    expect(msg.length).toBeLessThanOrEqual(60)
  })
})
