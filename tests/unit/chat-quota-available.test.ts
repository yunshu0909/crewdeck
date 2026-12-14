import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { lastAvailable, noteAvailable, noteAvailableCard } from '../../src/main/quota/available'
import { setQuotaDir } from '../../src/main/quota/store'
import type { 额度窗口 } from '../../src/shared/quota'

afterEach(() => setQuotaDir(undefined))

test('确认可用按起查时间算，缺数、过期、还有一段用完都不算恢复', () => {
  const now = Date.now()
  const report = (...窗口: 额度窗口[]) =>
    noteAvailableCard('codex', { 状态: '有数', 来源: '查的', 时刻: now, 窗口 }, now - 2000)
  const healthy = { 名: '5 小时', 剩: 0.5 }
  report()
  report(healthy, { 名: '每周', 剩: 0 })
  report(healthy, { 名: '每周', 剩: 60, 刷新于: now })
  noteAvailableCard('codex', { 状态: '查不到', 为什么: '超时' }, now)
  expect(lastAvailable('codex')).toBe(0)
  report(healthy)
  expect(lastAvailable('codex')).toBe(now - 2000)
  expect(lastAvailable('agy')).toBe(0)
})

test('第三方、套餐和官方分开，记录丢失或损坏不猜恢复，写不下也不挡这一轮', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-quota-available-'))
  try {
    const now = Date.now()
    setQuotaDir(dir)
    expect(lastAvailable('zhipu-api')).toBe(0)
    noteAvailable('zhipu-api', now)
    setQuotaDir(dir)
    expect(lastAvailable('zhipu-api')).toBe(now)
    expect(lastAvailable('zhipu-coding')).toBe(0)
    expect(lastAvailable('claude')).toBe(0)
    const file = path.join(dir, fs.readdirSync(dir)[0]!)
    fs.writeFileSync(file, '{')
    expect(lastAvailable('zhipu-api')).toBe(0)
    setQuotaDir(file)
    noteAvailable('zhipu-api', now)
    expect(lastAvailable('zhipu-api')).toBe(now)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('报错前发出的查询即使晚回，也不能覆盖后来成功的一轮', () => {
  const now = Date.now()
  noteAvailable('codex', now - 100)
  noteAvailableCard('codex', { 状态: '有数', 来源: '查的', 时刻: now, 窗口: [{ 名: '每周', 剩: 80 }] }, now - 2000)
  expect(lastAvailable('codex')).toBe(now - 100)
})
