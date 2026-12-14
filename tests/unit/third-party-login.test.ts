import { expect, it } from 'vitest'
import { friendlyBrainError } from '../../src/shared/outcome'

// #106 审核 1-2：第三方 Key 失效时，指向那家的 Key，不叫人去登录官方 Claude

it('接第三方时认证失败：说哪家的 Key 用不了、去哪里换；官方的照旧叫去登录', () => {
  const raw = 'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}'
  const third = friendlyBrainError(raw, { 脑: 'claude', 供应商: '智谱 API' })
  expect(third).toBe('智谱 API 的 Key 用不了了（可能失效或被停用），去「设置 → 大脑接入 → 第三方模型」检查或换 Key，测通后再接着干')
  expect(third).not.toContain('claude')
  expect(friendlyBrainError(third, { 脑: 'claude', 供应商: '智谱 API' })).toBe(third)
  expect(friendlyBrainError(raw, { 脑: 'claude' })).toBe('大脑登录失效了，在终端里跑一次 claude，照它说的登录')
})
