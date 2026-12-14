import { expect, test } from 'vitest'
import { chatQuota, resetSuffix } from '../../src/shared/chatQuota'
import type { 额度窗口 } from '../../src/shared/quota'

const time = Date.parse('2026-12-13T05:00:00Z')
const hour = 3600000
const level = (...items: Array<Pick<额度窗口, '剩' | '刷新于'>>) =>
  chatQuota({ 状态: '有数', 来源: '查的', 时刻: time, 窗口: items.map(w => ({ 名: '额度', ...w })) }, time)

test('查不到、到点和剩 15% 不预警，不足 1% 仍是橙点', () => {
  expect(chatQuota({ 状态: '查不到', 为什么: '断线' }, time)).toBeUndefined()
  expect(level({ 剩: 0, 刷新于: time }, { 剩: 15 })).toBeUndefined()
  expect(level({ 剩: 0.01 })?.level).toBe('low')
})

test('红点优先，多个窗口用完取最晚的恢复时间，缺时间不猜', () => {
  const a = { 剩: 0, 刷新于: time + hour }
  expect(level({ 剩: 14 }, a, { 剩: 0, 刷新于: time + hour * 2 })).toEqual({ level: 'out', reset: time + hour * 2 })
  expect(resetSuffix(a.刷新于, time)).toBe(' · 14:00 刷新')
  expect(resetSuffix(level(a, { 剩: 0 })?.reset, time)).toBe('')
})
