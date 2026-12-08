import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { 显示窗口 } from '../../src/shared/quota'
import { quotaOf, quotaPreview } from '../../src/main/quota'
import { setQuotaDir } from '../../src/main/quota/store'
import { FAKE_CODEX, fakeEnv } from './brain-helpers'

// 问题池 #66 后续：真机里 Antigravity 一直存不下数。它自己的日志（2026-12-07 22:06:52）：令牌过期先刷新、
// 第一次连 Google 被重置又重试，要 10 秒多；Crewdeck 10 秒一到就把它掐了，所以从没写过 agy.json。
// 改成：官方程序后台最多等 60 秒，查到就记旧数；页面 10 秒内收起转圈（页面那头在 tests/e2e/quota-progress.e2e.ts）。
// 「多久内重开不重查」从 60 秒改成 10 分钟。

const FAKE_AGY = fileURLToPath(new URL('../fakes/fake-agy.mjs', import.meta.url))
const NOW = Date.parse('2026-12-07T22:06:52+08:00')
const MIN = 60_000
const tmp = (tag: string) => fs.mkdtempSync(path.join(os.tmpdir(), `crewdeck-quota-cold-${tag}-`))
afterEach(() => setQuotaDir(undefined))

function fake(extra: Record<string, string> = {}) {
  const f = fakeEnv(extra)
  const env: NodeJS.ProcessEnv = { ...f.env, CREWDECK_TEST: '1', CREWDECK_BRAIN_CODEX: FAKE_CODEX, CREWDECK_BRAIN_AGY: FAKE_AGY, FAKE_BRAIN_PIDS: tmp('pids') }
  const 启动数 = (arg: string) => f.read().filter((r) => r.类 === '环境' && Array.isArray(r.参数) && (r.参数 as string[]).includes(arg)).length
  return { env, 启动数 }
}

describe('Antigravity 冷启动要 10 秒多：不掐掉，查到就记旧数', () => {
  it('R1/R7 照真机：过 10.5 秒才报剩 0%，照样拿到数、写出 agy.json（剩 0），再打开先给这份', async () => {
    const dir = tmp('cold')
    setQuotaDir(dir)
    const f = fake({ FAKE_AGY_USAGE_DELAY: '10500', FAKE_AGY_LEFT: '0', FAKE_AGY_RESET: '2026-12-13T08:29:06Z' })
    const c = await quotaOf('agy', { env: f.env, now: () => NOW })
    expect(c).toMatchObject({ 状态: '有数', 窗口: [{ 名: '每周', 剩: 0 }] })
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'agy.json'), 'utf8')) as { 窗口: Array<{ 名: string; 剩: number }> }
    expect(saved.窗口).toEqual([{ 名: '每周', 剩: 0, 刷新于: Date.parse('2026-12-13T08:29:06Z') }])

    // 重开 Crewdeck：内存没了，磁盘上这份 0% 还在，先给出来、不用转圈
    setQuotaDir(tmp('other'))
    setQuotaDir(dir)
    const p = quotaPreview('agy', { env: f.env, now: () => NOW + MIN })
    expect(p.卡).toMatchObject({ 状态: '有数', 窗口: [{ 名: '每周', 剩: 0 }] })
    const w = p.卡?.状态 === '有数' ? 显示窗口(p.卡.窗口[0]!, NOW + MIN, '查的') : undefined
    expect(w).toMatchObject({ 剩: '0', 级别: '用完' })
    expect(w?.刷新).toMatch(/^已用完 · /)
  }, 20000)
})

describe('R5 10 分钟内重开不重查', () => {
  it('成功查过后 9 分钟内不再起程序、页面也不要更新；过了 10 分钟才重查', async () => {
    const f = fake({ FAKE_AGY_LEFT: '62' })
    await quotaOf('agy', { env: f.env, now: () => NOW })
    expect(f.启动数('usage')).toBe(1)
    expect(quotaPreview('agy', { env: f.env, now: () => NOW + 61_000 }).更新).toBe(false)
    expect(await quotaOf('agy', { env: f.env, now: () => NOW + 9 * MIN })).toMatchObject({ 状态: '有数' })
    expect(f.启动数('usage')).toBe(1)
    expect(quotaPreview('agy', { env: f.env, now: () => NOW + 10 * MIN + 1000 }).更新).toBe(true)
    await quotaOf('agy', { env: f.env, now: () => NOW + 10 * MIN + 1000 })
    expect(f.启动数('usage')).toBe(2)
  })

  it('失败不锁 10 分钟：Codex 查不到后 30 秒内不重起，过了 60 秒就重试', async () => {
    const f = fake({ FAKE_CODEX_RATE: 'error' })
    expect((await quotaOf('codex', { env: f.env, now: () => NOW })).状态).toBe('查不到')
    expect((await quotaOf('codex', { env: f.env, now: () => NOW + 30_000 })).状态).toBe('查不到')
    expect(f.启动数('app-server')).toBe(1)
    expect(quotaPreview('codex', { env: f.env, now: () => NOW + 61_000 }).更新).toBe(true)
    await quotaOf('codex', { env: f.env, now: () => NOW + 61_000 })
    expect(f.启动数('app-server')).toBe(2)
  })

  it('没登录不锁 10 分钟：去终端登录回来，过了 60 秒重开就重查', async () => {
    const f = fake({ FAKE_AGY_NO_LOGIN: '1' })
    expect((await quotaOf('agy', { env: f.env, now: () => NOW })).状态).toBe('没登录')
    expect(quotaPreview('agy', { env: f.env, now: () => NOW + 61_000 }).更新).toBe(true)
    expect(await quotaOf('agy', { env: { ...f.env, FAKE_AGY_NO_LOGIN: '0', FAKE_AGY_LEFT: '62' }, now: () => NOW + 61_000 })).toMatchObject({ 状态: '有数' })
    expect(f.启动数('usage')).toBe(2)
  })

  it('查到的数已过刷新时间不锁 10 分钟：过了 60 秒重开就重查（等恢复时来回看）', async () => {
    const dir = tmp('expired')
    setQuotaDir(dir)
    // 报的刷新时间就在查完 30 秒后
    const f = fake({ FAKE_AGY_LEFT: '0', FAKE_AGY_RESET: new Date(NOW + 30_000).toISOString() })
    expect(await quotaOf('agy', { env: f.env, now: () => NOW })).toMatchObject({ 状态: '有数' })
    expect(quotaPreview('agy', { env: f.env, now: () => NOW + 20_000 }).更新).toBe(false)
    expect(quotaPreview('agy', { env: f.env, now: () => NOW + 61_000 }).更新).toBe(true)
    await quotaOf('agy', { env: f.env, now: () => NOW + 61_000 })
    expect(f.启动数('usage')).toBe(2)
    // App 重启后：磁盘上的旧数已过刷新时间，5 分钟前查的也要更新
    setQuotaDir(tmp('other'))
    setQuotaDir(dir)
    expect(quotaPreview('agy', { env: f.env, now: () => NOW + 5 * MIN }).更新).toBe(true)
  })

  it('App 重启后没有尝试记录：旧数 5 分钟前查的不重查；11 分钟前的先给旧数、要后台更新', async () => {
    const dir = tmp('restart')
    setQuotaDir(dir)
    const f = fake({ FAKE_AGY_LEFT: '62' })
    await quotaOf('agy', { env: f.env, now: () => NOW })
    setQuotaDir(tmp('other'))
    setQuotaDir(dir)
    expect(quotaPreview('agy', { env: f.env, now: () => NOW + 5 * MIN }).更新).toBe(false)
    expect(await quotaOf('agy', { env: f.env, now: () => NOW + 5 * MIN })).toMatchObject({ 状态: '有数', 时刻: NOW })
    expect(f.启动数('usage')).toBe(1)
    const stale = quotaPreview('agy', { env: f.env, now: () => NOW + 11 * MIN })
    expect(stale.更新).toBe(true)
    expect(stale.卡).toMatchObject({ 状态: '有数', 时刻: NOW })
  })

  it('审核意见 1：5 小时额度到点、周额度还没：不锁 10 分钟，过了 60 秒就重查（同一次运行、重启后都一样）', async () => {
    const dir = tmp('mixed')
    const rate = path.join(dir, 'rate.json')
    fs.writeFileSync(
      rate,
      JSON.stringify({
        primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: Math.floor((NOW + 30_000) / 1000) },
        secondary: { usedPercent: 30, windowDurationMins: 10080, resetsAt: Math.floor((NOW + 4 * 86400_000) / 1000) },
        planType: 'prolite'
      })
    )
    setQuotaDir(dir)
    const f = fake({ FAKE_CODEX_RATE_FILE: rate })
    expect(await quotaOf('codex', { env: f.env, now: () => NOW })).toMatchObject({ 状态: '有数' })
    expect(quotaPreview('codex', { env: f.env, now: () => NOW + 20_000 }).更新).toBe(false)
    expect(quotaPreview('codex', { env: f.env, now: () => NOW + 61_000 }).更新).toBe(true)
    await quotaOf('codex', { env: f.env, now: () => NOW + 61_000 })
    expect(f.启动数('app-server')).toBe(2)
    // 重启后：磁盘上这份 5 小时窗口已到点，2 分钟前查的也要更新、quotaOf 也真去查
    setQuotaDir(tmp('other'))
    setQuotaDir(dir)
    expect(quotaPreview('codex', { env: f.env, now: () => NOW + 3 * MIN }).更新).toBe(true)
    await quotaOf('codex', { env: f.env, now: () => NOW + 3 * MIN })
    expect(f.启动数('app-server')).toBe(3)
  })
})
