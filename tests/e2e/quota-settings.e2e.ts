import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { launch, openSettings, type Launched } from './helpers'

// 问题池 #62 额度页：设置窗口左栏「用量」下面一项「额度」，一家一张卡（定稿：额度设计/定稿/）。
// 数据都来自替身：假 Claude 干活时吐 rate_limit_event、假 Codex 回 account/rateLimits/read、假 agy 跑 usage。

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

const HOUR = 60 * 60 * 1000
/** 假 agy 报的刷新时间放在将来（它默认报真机那天的固定时间，日子过了会按「已刷新」画）。 */
const agyReset = () => new Date(Date.now() + 70 * HOUR).toISOString().replace(/\.\d+Z$/, 'Z')
const clock = (ms: number) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms))

/** 照真机 rate_limit_info 的形状；刷新时间放在将来（过了会按「已刷新」画）。 */
function claudeRate(five: number, week: number) {
  const now = Date.now()
  return JSON.stringify({
    status: 'allowed',
    resetsAt: Math.floor((now + 2 * HOUR) / 1000),
    rateLimitType: 'five_hour',
    unifiedWindows: {
      five_hour: { utilization: five, resetsAt: Math.floor((now + 2 * HOUR) / 1000), status: 'allowed' },
      seven_day: { utilization: week, resetsAt: Math.floor((now + 50 * HOUR) / 1000), status: 'allowed' }
    }
  })
}

async function openQuota(): Promise<Page> {
  const settings = await openSettings(L!)
  const nav = settings.locator('.sw-nav button')
  await expect(nav).toHaveText(['用量', '额度', '通知', '键盘', '关于'])
  await settings.getByRole('button', { name: '额度', exact: true }).click()
  await expect(settings.locator('.sw-head h2')).toHaveText('额度')
  return settings
}

const card = (s: Page, name: string) => s.locator('.quota-card').filter({ has: s.locator('.quota-name', { hasText: name }) })

test('Q1 正常：Claude 两行（干活时报）、Codex 大字 Pro Lite、Antigravity 大字、DeepSeek 灰条；页头写打开时刷新，没有「上次查看」', async () => {
  L = await launch({ env: { FAKE_CLAUDE_RATE: claudeRate(0.3, 0.05), FAKE_AGY_LEFT: '97', FAKE_AGY_RESET: agyReset() } })
  const { page } = L
  // 先让员工用（假）Claude Code 干一句活：它这一轮报的额度被记下
  await page.getByRole('button', { name: '建演练员工' }).click()
  await page.getByRole('button', { name: '大脑' }).click()
  await page.getByRole('button', { name: '换成 Claude Code' }).click()
  await expect(page.getByRole('button', { name: '大脑' })).toContainText('Claude Code')
  await page.getByLabel('输入框').fill('你好')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say').last()).toHaveText('收到：你好')

  const s = await openQuota()
  await expect(s.locator('.sw-head')).toContainText(/打开时刷新 · \d\d:\d\d/)
  await expect(s.locator('.sw-body')).not.toContainText('上次查看')
  await expect(s.locator('.quota-cards-title')).toHaveText('额度 · 还剩多少')
  await expect(s.locator('.quota-card .quota-name')).toHaveText(['Claude Code', 'Codex', 'Antigravity'])

  const claude = card(s, 'Claude Code')
  await expect(claude.locator('.quota-tier')).toHaveText('订阅')
  await expect(claude.locator('.quota-win-row')).toHaveText([/5 小时\s*剩 70%/, /每周\s*剩 95%/])
  await expect(claude.locator('.quota-reset').first()).toHaveText(/(今天|\d+\/\d+ 周.) \d\d:\d\d 刷新/)
  await expect(claude.locator('.quota-src')).toHaveText(/^\d\d:\d\d 干活时报 · 非实时$/)

  const codex = card(s, 'Codex')
  await expect(codex.locator('.quota-tier')).toHaveText('Pro Lite')
  await expect(codex.locator('.quota-pct')).toHaveText('77%剩余')
  await expect(codex.locator('.quota-cycle')).toHaveText('每周')
  await expect(codex.locator('.quota-src')).toHaveText(/^\d\d:\d\d 查的$/)

  const agy = card(s, 'Antigravity')
  await expect(agy.locator('.quota-pct')).toHaveText('97%剩余')
  // 体检意见 9，老板定 A：agy usage 不报档位，Antigravity 卡不画档位标签
  await expect(agy.locator('.quota-tier')).toHaveCount(0)
  await expect(agy.locator('.quota-cycle')).toHaveText('每周')

  await expect(s.locator('.quota-payg')).toContainText('DeepSeek Harness')
  await expect(s.locator('.quota-payg')).toContainText('按量付费')
  await expect(s.locator('.quota-payg')).toContainText('没有额度，按量付费，余额看 DeepSeek 或千帆控制台')
  // 条长 = 剩余：同一卡里剩 70 和剩 95 的条实际宽度不同，和底槽成比例
  const widths = await claude.locator('.quota-win').evaluateAll((ws) =>
    ws.map((w) => (w.querySelector('.quota-bar-fill') as HTMLElement).getBoundingClientRect().width / (w.querySelector('.quota-bar') as HTMLElement).getBoundingClientRect().width)
  )
  expect(widths[0]).toBeCloseTo(0.7, 1)
  expect(widths[1]).toBeCloseTo(0.95, 1)

  // 用量页不受影响
  await s.getByRole('button', { name: '用量', exact: true }).click()
  await expect(s.locator('.sw-head h2')).toHaveText('用量')
})

test('Q2 几种状态：Claude 还没报过、Codex 快用完变橙、Antigravity 没登录写怎么登', async () => {
  L = await launch({ env: { FAKE_CODEX_RATE: JSON.stringify({ primary: { usedPercent: 81, windowDurationMins: 10080, resetsAt: Math.floor((Date.now() + 30 * HOUR) / 1000) }, secondary: null, planType: 'prolite' }), FAKE_AGY_NO_LOGIN: '1' } })
  const s = await openQuota()
  await expect(card(s, 'Claude Code')).toContainText('还没干过活，员工用 Claude Code 干一次活后会顺带报上来')
  const codex = card(s, 'Codex')
  await expect(codex.locator('.quota-pct')).toHaveText('19%剩余')
  await expect(codex).toHaveClass(/quota-warn/)
  const agy = card(s, 'Antigravity')
  await expect(agy).toContainText('没登录：在终端里运行一次 agy，用 Google 账号登录')
  await expect(agy).toHaveClass(/quota-unauth/)
})

test('Q3 用完了：变红，写「已用完 · 今天/哪天 HH:MM 恢复」；Codex 查不到写为什么', async () => {
  const reset = Date.now() + 3 * HOUR
  L = await launch({ env: { FAKE_CODEX_RATE: 'error', FAKE_AGY_LEFT: '0', FAKE_AGY_RESET: agyReset() } })
  // Claude 记下的放进状态目录（等于以前干活时报过：5 小时用完了）
  fs.mkdirSync(path.join(L.state, '额度'), { recursive: true })
  fs.writeFileSync(
    path.join(L.state, '额度', 'claude.json'),
    JSON.stringify({ 时刻: Date.now() - HOUR, 五小时: { 已用: 100, 刷新于: reset }, 每周: { 已用: 40, 刷新于: Date.now() + 40 * HOUR } })
  )
  const s = await openQuota()
  const claude = card(s, 'Claude Code')
  const five = claude.locator('.quota-win').first()
  await expect(five).toHaveClass(/quota-out/)
  await expect(five.locator('.quota-win-val')).toHaveText('剩 0%')
  await expect(five.locator('.quota-reset')).toHaveText(new RegExp(`^已用完 · (今天|\\d+/\\d+ 周.) ${clock(reset)} 恢复$`))
  await expect(claude.locator('.quota-win').nth(1)).not.toHaveClass(/quota-out|quota-warn/)
  await expect(card(s, 'Codex')).toContainText('暂时查不到（Codex 报错：rate limits unavailable），下次打开再查')
  const agy = card(s, 'Antigravity')
  await expect(agy).toHaveClass(/quota-out/)
  await expect(agy.locator('.quota-reset')).toHaveText(/^已用完 · .* 恢复$/)
})

test('Q4 查询中：慢的一家先写「查询中…」，别家查完先出来，不等它', async () => {
  L = await launch({ env: { FAKE_CODEX_RATE_DELAY: '2500', FAKE_AGY_LEFT: '62', FAKE_AGY_RESET: agyReset() } })
  const s = await openQuota()
  await expect(card(s, 'Antigravity').locator('.quota-pct')).toHaveText('62%剩余')
  await expect(card(s, 'Codex')).toContainText('查询中…')
  await expect(card(s, 'Codex').locator('.quota-pct')).toHaveText('77%剩余', { timeout: 15000 })
  // 审核意见 5：离开超过 60 秒再回到窗口重查，这一轮也先写「查询中…」，不留上一轮的数
  await s.clock.install()
  await s.clock.fastForward(61_000)
  await s.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(card(s, 'Codex')).toContainText('查询中…')
  await expect(card(s, 'Codex').locator('.quota-pct')).toHaveText('77%剩余', { timeout: 15000 })
})

test('Q5 审核意见 2：页面开着跨过 Claude 的恢复时刻，回到窗口就不再显示「已用完」', async () => {
  L = await launch()
  const reset = Date.now() + 4000
  fs.mkdirSync(path.join(L.state, '额度'), { recursive: true })
  fs.writeFileSync(path.join(L.state, '额度', 'claude.json'), JSON.stringify({ 时刻: Date.now() - HOUR, 五小时: { 已用: 100, 刷新于: reset }, 每周: { 已用: 40, 刷新于: Date.now() + 40 * HOUR } }))
  const s = await openQuota()
  const five = card(s, 'Claude Code').locator('.quota-win').first()
  await expect(five.locator('.quota-reset')).toHaveText(/^已用完 · /)
  await s.waitForTimeout(Math.max(0, reset - Date.now()) + 300)
  await s.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(five.locator('.quota-reset')).toHaveText('已过刷新时间，等下次干活时报')
  await expect(five.locator('.quota-win-val')).toHaveText('剩 —')
})
