import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { launch, openSettings, tmp, type Launched } from './helpers'

// 问题池 #66 后续：真机 Antigravity 冷启动要 10 秒多，被 10 秒掐掉、从没存下数。
// 改成：官方程序后台最多等 60 秒，查到就记旧数；页面上「查询中…」「更新中」10 秒内一定收起；查询时卡片底边一条按 10 秒走的细进度条。
// 主进程那头在 tests/unit/quota-cold.test.ts。

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

const HOUR = 60 * 60 * 1000
const agyReset = () => new Date(Date.now() + 70 * HOUR).toISOString().replace(/\.\d+Z$/, 'Z')
const 还在后台查 = '暂时查不到（10 秒没查到），后台还在查，查到就显示'

async function openQuota(): Promise<Page> {
  const settings = await openSettings(L!)
  await settings.getByRole('button', { name: '额度', exact: true }).click()
  await expect(settings.locator('.sw-head h2')).toHaveText('额度')
  return settings
}

const card = (s: Page, name: string) => s.locator('.quota-card').filter({ has: s.locator('.quota-name', { hasText: name }) })
const 数启动 = (脑: 'codex' | 'agy') => {
  const arg = 脑 === 'codex' ? 'app-server' : 'usage'
  return L!.fake.read().filter((r) => r.类 === '环境' && Array.isArray(r.参数) && (r.参数 as string[]).includes(arg)).length
}
/** 进度条走到哪了（0–1）。 */
const 走到 = (s: Page, name: string) =>
  card(s, name)
    .locator('.quota-progress i')
    .evaluate((el) => el.getBoundingClientRect().width / (el.parentElement as HTMLElement).getBoundingClientRect().width)

test('P1 冷启动 12 秒才出数：有进度条，10 秒内收起转圈，后到的 0% 自己换上、记下，再打开直接有数', async () => {
  test.setTimeout(60_000)
  L = await launch({ env: { FAKE_AGY_USAGE_DELAY: '12000', FAKE_AGY_LEFT: '0', FAKE_AGY_RESET: agyReset() } })
  const s = await openQuota()
  const t0 = Date.now()
  const agy = card(s, 'Antigravity')
  await expect(agy).toContainText('查询中…')
  await expect(agy.locator('.quota-progress')).toHaveCount(1)
  const a = await 走到(s, 'Antigravity')
  await s.waitForTimeout(1500)
  expect(await 走到(s, 'Antigravity')).toBeGreaterThan(a)

  // 10 秒（从开始查算）一到：不再转圈、进度条收掉，写后台还在查
  await expect(agy).not.toContainText('查询中…', { timeout: 10_500 - (Date.now() - t0) })
  await expect(agy).toContainText(还在后台查)
  await expect(agy.locator('.quota-progress')).toHaveCount(0)

  // 12 秒左右官方程序报回来：页面还开着就自己换上，0% 是正常数：红色、写已用完
  await expect(agy.locator('.quota-pct')).toHaveText('0%剩余', { timeout: 8000 })
  await expect(agy).toHaveClass(/quota-out/)
  await expect(agy.locator('.quota-reset')).toHaveText(/^已用完 · /)
  await expect(agy).not.toContainText('暂时查不到')
  const saved = JSON.parse(fs.readFileSync(path.join(L.state, '额度', 'agy.json'), 'utf8')) as { 窗口: Array<{ 剩: number }> }
  expect(saved.窗口[0]!.剩).toBe(0)

  // 切走再回来：直接有数，不转圈、不再起程序
  await s.getByRole('button', { name: '用量', exact: true }).click()
  await s.getByRole('button', { name: '额度', exact: true }).click()
  await expect(agy.locator('.quota-pct')).toHaveText('0%剩余')
  await expect(agy.locator('.quota-progress')).toHaveCount(0)
  await expect(agy).not.toContainText('查询中…')
  expect(数启动('agy')).toBe(1)
})

test('P2 官方程序一直不回：10 秒内收起转圈和进度条', async () => {
  test.setTimeout(40_000)
  L = await launch({ env: { FAKE_AGY_USAGE_HANG: '1' } })
  const s = await openQuota()
  const t0 = Date.now()
  const agy = card(s, 'Antigravity')
  await expect(agy).toContainText('查询中…')
  await expect(agy.locator('.quota-progress')).toHaveCount(1)
  await expect(agy).toContainText(还在后台查, { timeout: 10_500 - (Date.now() - t0) })
  await expect(agy).not.toContainText('查询中…')
  await expect(agy.locator('.quota-progress')).toHaveCount(0)
})

test('P3 有旧数、过了窗口期回窗口：「更新中」时有进度条，查完进度条消失、换新数', async () => {
  L = await launch({ env: { FAKE_CODEX_RATE_DELAY: '2500', FAKE_AGY_LEFT: '62', FAKE_AGY_RESET: agyReset(), CREWDECK_QUOTA_AGAIN_MS: '1500' } })
  const s = await openQuota()
  const codex = card(s, 'Codex')
  await expect(codex.locator('.quota-pct')).toHaveText('77%剩余', { timeout: 15000 })
  await expect(codex.locator('.quota-progress')).toHaveCount(0)
  await s.waitForTimeout(1600)
  await s.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(codex.locator('.quota-src')).toHaveText(/^上次查于 \d\d:\d\d · 更新中$/)
  await expect(codex.locator('.quota-progress')).toHaveCount(1)
  await expect(codex.locator('.quota-src')).toHaveText(/^\d\d:\d\d 查的$/, { timeout: 15000 })
  await expect(codex.locator('.quota-progress')).toHaveCount(0)
})

test('P4 查询进行中回到窗口：不重新转圈计时、不再起程序', async () => {
  L = await launch({ env: { FAKE_CODEX_RATE_DELAY: '5000', FAKE_AGY_LEFT: '62', FAKE_AGY_RESET: agyReset() } })
  const s = await openQuota()
  const codex = card(s, 'Codex')
  await expect(codex).toContainText('查询中…')
  await s.waitForTimeout(2000)
  const 前 = await 走到(s, 'Codex')
  await s.evaluate(() => window.dispatchEvent(new Event('focus')))
  await s.waitForTimeout(300)
  expect(await 走到(s, 'Codex')).toBeGreaterThanOrEqual(前)
  await expect(codex.locator('.quota-pct')).toHaveText('77%剩余', { timeout: 15000 })
  expect(数启动('codex')).toBe(1)
})

test('P5 后台还在查时切页签再回来：进度条接着原来的起点走，10 秒（从开始查算）照样收起', async () => {
  const state = tmp('quota-progress')
  const 可以回数 = path.join(state, 'agy-usage-ready')
  L = await launch({ state, env: { FAKE_AGY_USAGE_READY_FILE: 可以回数, FAKE_AGY_LEFT: '62', FAKE_AGY_RESET: agyReset() } })
  const s = await openSettings(L)
  // 先暂停页面时钟，留出足够的安装余量，再由测试推进查询时间。
  const now = Date.now()
  await s.clock.install({ time: now - HOUR })
  await s.clock.pauseAt(now)
  const 额度 = s.getByRole('button', { name: '额度', exact: true })
  const 用量 = s.getByRole('button', { name: '用量', exact: true })
  const agy = card(s, 'Antigravity')
  const 进度 = agy.locator('.quota-progress i')

  await 额度.click()
  await expect(agy).toContainText('查询中…')
  await expect(进度).toHaveCount(1)
  await expect.poll(() => 数启动('agy')).toBe(1)
  const { 查询起点 } = await s.evaluate(() => window.crewdeck.quotaPreview('agy'))
  expect(查询起点).toBeDefined()

  await 用量.click()
  await s.clock.setSystemTime(查询起点! + 4000)
  await 额度.click()
  await expect(agy).toContainText('查询中…')
  await expect(进度).toHaveCSS('animation-delay', '-4s')
  expect(await 走到(s, 'Antigravity')).toBeGreaterThan(0.3)

  // 从原查询起点算，少一毫秒仍在查询，到十秒才收起。
  await s.clock.runFor(5999)
  await expect(agy).toContainText('查询中…')
  await expect(进度).toHaveCount(1)
  await s.clock.runFor(1)
  await expect(agy).toContainText(还在后台查)
  await expect(进度).toHaveCount(0)

  // 过了十秒再切回来，直接显示收起后的状态；放行后才显示查到的数。
  await 用量.click()
  await 额度.click()
  await expect(agy).toContainText(还在后台查)
  await expect(agy).not.toContainText('查询中…')
  await expect(进度).toHaveCount(0)
  fs.writeFileSync(可以回数, '')
  await expect(agy.locator('.quota-pct')).toHaveText('62%剩余')
  expect(数启动('agy')).toBe(1)
})
