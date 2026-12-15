import { expect, it, vi } from 'vitest'
import { Connectivity } from '../../src/main/connectivity'

it.each(['API Error: Connection dropped (ECONNRESET).', 'ECONNRESET', 'Connection failed: error sending request',
  'error sending request', 'DeepSeek Messages transport failed', 'fetch failed', 'API connection error'])('只在掉线时接回网络失败 %s', reason => {
  let online = true
  const net = new Connectivity(() => online)
  expect(net.failed('claude', reason)).toBe(false)
  expect(net.failed('claude', reason)).toBe(false)
  net.success()
  expect(net.failed('codex', reason)).toBe(false)
  expect(net.failed('dsh', 'HTTP 429')).toBe(false)
  expect(net.failed('claude', reason)).toBe(false)
  expect(net.failed('dsh', reason)).toBe(true)
  expect(net.blocked).toBe(true)
  online = false
  const other = new Connectivity(() => online)
  expect(other.failed('codex', reason)).toBe(true)
  expect(other.failed('claude', '401 unauthorized')).toBe(false)
})

it('睡眠及断网期间不走静默时钟，醒来先确认，反复掉线重新等足五秒，只恢复一次', () => {
  let now = 100
  let online = true
  const change = vi.fn()
  const net = new Connectivity(() => online, () => now, change)
  net.suspend()
  now += 3600000
  net.check()
  expect(net.blocked).toBe(true)
  net.resume()
  expect(net.waking).toBe(true)
  now += 4900
  online = false
  net.check()
  now += 200
  online = true
  net.check()
  now += 4999
  net.check()
  expect(net.blocked).toBe(true)
  now++
  change.mockClear()
  net.check()
  net.check()
  expect(net.blocked).toBe(false)
  expect(net.activeTime(now)).toBe(100)
  expect(change).toHaveBeenCalledTimes(1)
})

it.each(['terminated', 'DeepSeek Messages stream ended before message_stop'])('DeepSeek 中途断流 %s 仍需系统离线或另一家也连不上', reason => {
  const net = new Connectivity(() => true)
  expect(net.failed('dsh', reason)).toBe(false)
  expect(net.failed('dsh', reason)).toBe(false)
  expect(net.blocked).toBe(false)
  expect(net.failed('codex', 'Connection failed: error sending request')).toBe(true)
  const offline = new Connectivity(() => false)
  expect(offline.failed('dsh', reason)).toBe(true)
  expect(offline.failed('dsh', 'Internal error: turn failed: ' + reason)).toBe(true)
  expect(offline.failed('dsh', 'process terminated by user')).toBe(false)
})
