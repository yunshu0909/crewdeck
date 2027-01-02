import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { BEFORE_FALLBACK, confirmBrainSwitch, launch, openSettings, tmp, type Launched } from './helpers'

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
  await expect(nav).toHaveText(['用量', '员工', '额度', '大脑接入', '技能与插件', 'API 密钥', '通知', '关于'])
  await settings.getByRole('button', { name: '额度', exact: true }).click()
  await expect(settings.locator('.sw-head h2')).toHaveText('额度')
  return settings
}

const card = (s: Page, name: string) => s.locator('.quota-card').filter({ has: s.locator('.quota-name', { hasText: name }) })

/** 这一轮起的假程序还在不在（pid 记号文件 SIGKILL 后不会自己删，按进程在不在判）。 */
const 进程都没了 = (dir: string): boolean => {
  if (!fs.existsSync(dir)) return true
  return fs.readdirSync(dir).every((pid) => {
    try {
      process.kill(Number(pid), 0)
      return false
    } catch {
      return true
    }
  })
}

/** 假 Codex 的 app-server、假 agy 的 usage 各起了几次。 */
const 数启动 = (脑: 'codex' | 'agy') => {
  const arg = 脑 === 'codex' ? 'app-server' : 'usage'
  return L!.fake.read().filter((r) => r.类 === '环境' && Array.isArray(r.参数) && (r.参数 as string[]).includes(arg)).length
}

test('Q1 正常：Claude 两行（干活时报）、Codex 大字 Pro Lite、Antigravity 大字、DeepSeek 灰条；页头写打开时刷新，没有「上次查看」', async () => {
  L = await launch({ env: { FAKE_CLAUDE_RATE: claudeRate(0.3, 0.05), FAKE_AGY_LEFT: '97', FAKE_AGY_RESET: agyReset() } })
  const { page } = L
  // 先让员工用（假）Claude Code 干一句活：它这一轮报的额度被记下
  await page.getByRole('button', { name: '建演练员工' }).click()
  await page.getByRole('button', { name: '大脑' }).click()
  await page.getByRole('button', { name: '换成 Claude Code' }).click()
  await confirmBrainSwitch(page)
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
  await expect(s.locator('.quota-payg')).toContainText('默认按量付费，余额看 DeepSeek 控制台')
  await expect(s.locator('.quota-payg')).not.toContainText('没有额度')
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

test('Q4 查询中：慢的一家先写「查询中…」，别家查完先出来；回窗口过窗口期只后台更新，不撤数字', async () => {
  // 10 分钟窗口缩到 1.5 秒，测试不用真等
  L = await launch({ env: { FAKE_CODEX_RATE_DELAY: '2500', FAKE_AGY_LEFT: '62', FAKE_AGY_RESET: agyReset(), CREWDECK_QUOTA_AGAIN_MS: '1500' } })
  const s = await openQuota()
  await expect(card(s, 'Antigravity').locator('.quota-pct')).toHaveText('62%剩余')
  await expect(card(s, 'Codex')).toContainText('查询中…')
  await expect(card(s, 'Codex').locator('.quota-pct')).toHaveText('77%剩余', { timeout: 15000 })
  // 问题池 #66：过了窗口期回到窗口，已有数字不撤成「查询中…」，卡底写「上次查于 … · 更新中」
  await s.waitForTimeout(1600)
  await s.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(card(s, 'Codex').locator('.quota-pct')).toHaveText('77%剩余')
  await expect(card(s, 'Codex').locator('.quota-src')).toHaveText(/^上次查于 \d\d:\d\d · 更新中$/)
  await expect(card(s, 'Codex')).not.toContainText('查询中…')
  await expect(card(s, 'Codex').locator('.quota-src')).toHaveText(/^\d\d:\d\d 查的$/, { timeout: 15000 })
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
  await expect(five.locator('.quota-reset')).toHaveText('已过刷新时间，等下次干活时报', BEFORE_FALLBACK)
  await expect(five.locator('.quota-win-val')).toHaveText('剩 —')
})

test('Q6 有旧数再打开：先画旧数并写「更新中」，后台换成新数', async () => {
  const rateFile = path.join(tmp('quota-rate'), 'rate.json')
  const rate = (used: number) =>
    JSON.stringify({ primary: { usedPercent: used, windowDurationMins: 10080, resetsAt: Math.floor((Date.now() + 4 * 24 * HOUR) / 1000) }, secondary: null, planType: 'prolite' })
  fs.writeFileSync(rateFile, rate(23))
  L = await launch({
    env: { FAKE_CODEX_RATE_FILE: rateFile, FAKE_CODEX_RATE_DELAY: '1500', FAKE_AGY_LEFT: '62', FAKE_AGY_RESET: agyReset(), CREWDECK_QUOTA_AGAIN_MS: '1500' }
  })
  const s = await openQuota()
  await expect(card(s, 'Codex').locator('.quota-pct')).toHaveText('77%剩余', { timeout: 15000 })

  // 切走超过窗口期，换成另一份额度再回来
  await s.getByRole('button', { name: '用量', exact: true }).click()
  await s.waitForTimeout(1600)
  fs.writeFileSync(rateFile, rate(60))
  await s.getByRole('button', { name: '额度', exact: true }).click()
  await expect(card(s, 'Codex').locator('.quota-pct')).toHaveText('77%剩余')
  await expect(card(s, 'Codex').locator('.quota-src')).toHaveText(/^上次查于 \d\d:\d\d · 更新中$/)
  await expect(card(s, 'Codex').locator('.quota-pct')).toHaveText('40%剩余', { timeout: 15000 })
  await expect(card(s, 'Codex').locator('.quota-src')).toHaveText(/^\d\d:\d\d 查的$/)
})

test('Q7 10 分钟内切页签再回来：不重起程序，数字不撤', async () => {
  L = await launch({ env: { FAKE_AGY_LEFT: '62', FAKE_AGY_RESET: agyReset() } })
  const s = await openQuota()
  await expect(card(s, 'Codex').locator('.quota-pct')).toHaveText('77%剩余', { timeout: 15000 })
  await expect(card(s, 'Antigravity').locator('.quota-pct')).toHaveText('62%剩余')
  const codexN = 数启动('codex')
  const agyN = 数启动('agy')
  expect(codexN).toBe(1)
  expect(agyN).toBe(1)

  await s.getByRole('button', { name: '用量', exact: true }).click()
  await expect(s.locator('.sw-head h2')).toHaveText('用量')
  await s.getByRole('button', { name: '额度', exact: true }).click()
  await expect(card(s, 'Codex').locator('.quota-pct')).toHaveText('77%剩余')
  await expect(card(s, 'Antigravity').locator('.quota-pct')).toHaveText('62%剩余')
  expect(数启动('codex')).toBe(codexN)
  expect(数启动('agy')).toBe(agyN)
})

test('Q8 中途变成没登录：旧数不显示、写怎么登、缓存文件删掉', async () => {
  const fakeDir = tmp('quota-login')
  const loginFile = path.join(fakeDir, 'no-login')
  L = await launch({
    env: { FAKE_AGY_NO_LOGIN_FILE: loginFile, FAKE_AGY_LEFT: '97', FAKE_AGY_RESET: agyReset(), CREWDECK_QUOTA_AGAIN_MS: '1500' }
  })
  const s = await openQuota()
  await expect(card(s, 'Antigravity').locator('.quota-pct')).toHaveText('97%剩余')
  const cache = path.join(L.state, '额度', 'agy.json')
  expect(fs.existsSync(cache)).toBe(true)

  await s.waitForTimeout(1600)
  fs.writeFileSync(loginFile, '1')
  await s.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(card(s, 'Antigravity')).toContainText('没登录：在终端里运行一次 agy，用 Google 账号登录')
  await expect(card(s, 'Antigravity')).toHaveClass(/quota-unauth/)
  await expect(card(s, 'Antigravity').locator('.quota-pct')).toHaveCount(0)
  await expect.poll(() => fs.existsSync(cache)).toBe(false)
})

test('Q9 后台最长到点（测试里缩到 3 秒）：没有旧数就写暂时查不到；不理退出的进程也收掉', async () => {
  const pids = tmp('quota-pids')
  L = await launch({ env: { FAKE_CODEX_RATE: 'hang', FAKE_CODEX_IGNORE_TERM: '1', FAKE_CODEX_SPAWN_STUBBORN: '1', FAKE_BRAIN_PIDS: pids, CREWDECK_QUOTA_MAX_MS: '3000' } })
  const s = await openQuota()
  await expect(card(s, 'Codex')).toContainText('查询中…')
  await expect(card(s, 'Codex')).toContainText('暂时查不到（Codex 没回话），下次打开再查', { timeout: 20000 })
  await expect.poll(() => 进程都没了(pids), { timeout: 5000 }).toBe(true)
})

test('Q10 查询中退出 Crewdeck：额度程序也收掉', async () => {
  const pids = tmp('quota-quit-pids')
  L = await launch({ env: { FAKE_CODEX_RATE: 'hang', FAKE_CODEX_IGNORE_TERM: '1', FAKE_CODEX_SPAWN_STUBBORN: '1', FAKE_BRAIN_PIDS: pids } })
  await openQuota()
  await expect.poll(() => fs.existsSync(pids) && fs.readdirSync(pids).length > 0, { timeout: 5000 }).toBe(true)
  await L.app.close()
  L = undefined
  await expect.poll(() => 进程都没了(pids), { timeout: 5000 }).toBe(true)
})

test('Q11 刚失败过 10 分钟内切回来：不重起程序，照实写查不到', async () => {
  L = await launch({ env: { FAKE_CODEX_RATE: 'error', FAKE_AGY_LEFT: '62', FAKE_AGY_RESET: agyReset() } })
  const s = await openQuota()
  await expect(card(s, 'Codex')).toContainText('暂时查不到（Codex 报错：rate limits unavailable），下次打开再查')
  const n = 数启动('codex')
  expect(n).toBe(1)
  await s.getByRole('button', { name: '用量', exact: true }).click()
  await s.getByRole('button', { name: '额度', exact: true }).click()
  await expect(card(s, 'Codex')).toContainText('暂时查不到（Codex 报错：rate limits unavailable），下次打开再查')
  expect(数启动('codex')).toBe(n)
})

test('Q12 旧数过了刷新时间：不显示旧百分比，照第一次查', async () => {
  L = await launch({
    env: {
      FAKE_CODEX_RATE: JSON.stringify({ primary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: Math.floor((Date.now() + 4 * 24 * HOUR) / 1000) }, secondary: null, planType: 'prolite' }),
      FAKE_CODEX_RATE_DELAY: '1500',
      FAKE_AGY_LEFT: '62',
      FAKE_AGY_RESET: agyReset()
    }
  })
  fs.mkdirSync(path.join(L.state, '额度'), { recursive: true })
  fs.writeFileSync(
    path.join(L.state, '额度', 'codex.json'),
    JSON.stringify({ 时刻: Date.now() - HOUR, 档位: 'Pro Lite', 窗口: [{ 名: '每周', 剩: 77, 刷新于: Date.now() - 1000 }] })
  )
  const s = await openQuota()
  // 验收第 5 条：过期也把窗口画出来，写「—」和「已过刷新时间」，不是「查询中…」
  await expect(card(s, 'Codex')).toContainText('已过刷新时间，下次打开再查')
  await expect(card(s, 'Codex').locator('.quota-pct')).toHaveText('—剩余')
  await expect(card(s, 'Codex')).not.toContainText('77%剩余')
  await expect(card(s, 'Codex').locator('.quota-pct')).toHaveText('60%剩余', { timeout: 15000 })
})

test('Q13 认出换号：等新号时不显示旧号，超时也不退回旧号', async () => {
  const dir = tmp('quota-account')
  const email = path.join(dir, 'email.txt')
  const rateFile = path.join(dir, 'rate.json')
  const rate = (used: number) =>
    JSON.stringify({ primary: { usedPercent: used, windowDurationMins: 10080, resetsAt: Math.floor((Date.now() + 4 * 24 * HOUR) / 1000) }, secondary: null, planType: 'prolite' })
  fs.writeFileSync(email, 'a@example.com')
  fs.writeFileSync(rateFile, rate(23))
  L = await launch({
    env: {
      FAKE_CODEX_EMAIL_FILE: email,
      FAKE_CODEX_RATE_FILE: rateFile,
      FAKE_AGY_LEFT: '62',
      FAKE_AGY_RESET: agyReset(),
      CREWDECK_QUOTA_AGAIN_MS: '1500',
      // 后台最长缩到 15 秒：页面 10 秒先收起，15 秒主进程才报没回话
      CREWDECK_QUOTA_MAX_MS: '15000'
    }
  })
  const s = await openQuota()
  await expect(card(s, 'Codex').locator('.quota-pct')).toHaveText('77%剩余', { timeout: 15000 })
  const cache = path.join(L.state, '额度', 'codex.json')
  expect(fs.existsSync(cache)).toBe(true)

  // 换账号，新账号的额度查询一直不回
  await s.waitForTimeout(1600)
  fs.writeFileSync(email, 'b@example.com')
  fs.writeFileSync(rateFile, 'hang')
  await s.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(card(s, 'Codex')).toContainText('查询中…')
  await expect(card(s, 'Codex')).not.toContainText('77%剩余', BEFORE_FALLBACK)
  await expect.poll(() => fs.existsSync(cache), BEFORE_FALLBACK).toBe(false)
  // 10 秒页面先收起：不退回旧号的数，写后台还在查
  await expect(card(s, 'Codex')).toContainText('暂时查不到（10 秒没查到），后台还在查，查到就显示', { timeout: 11000 })
  await expect(card(s, 'Codex')).not.toContainText('77%剩余', BEFORE_FALLBACK)
  await expect(card(s, 'Codex')).toContainText('暂时查不到（Codex 没回话），下次打开再查', { timeout: 20000 })
  await expect(card(s, 'Codex')).not.toContainText('77%剩余')
})

test('Q14 换成 API Key：旧数不显示，写没有订阅额度', async () => {
  const dir = tmp('quota-apikey')
  const apikey = path.join(dir, 'apikey')
  const rateFile = path.join(dir, 'rate.json')
  fs.writeFileSync(
    rateFile,
    JSON.stringify({ primary: { usedPercent: 23, windowDurationMins: 10080, resetsAt: Math.floor((Date.now() + 4 * 24 * HOUR) / 1000) }, secondary: null, planType: 'prolite' })
  )
  L = await launch({
    env: {
      FAKE_CODEX_APIKEY_FILE: apikey,
      FAKE_CODEX_RATE_FILE: rateFile,
      FAKE_AGY_LEFT: '62',
      FAKE_AGY_RESET: agyReset(),
      CREWDECK_QUOTA_AGAIN_MS: '1500',
      // 后台最长缩到 15 秒：页面 10 秒先收起，15 秒主进程才报没回话
      CREWDECK_QUOTA_MAX_MS: '15000'
    }
  })
  const s = await openQuota()
  await expect(card(s, 'Codex').locator('.quota-pct')).toHaveText('77%剩余', { timeout: 15000 })
  const cache = path.join(L.state, '额度', 'codex.json')
  expect(fs.existsSync(cache)).toBe(true)

  await s.waitForTimeout(1600)
  fs.writeFileSync(apikey, '1')
  await s.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(card(s, 'Codex')).toContainText('暂时查不到（Codex 不是用 ChatGPT 账号登录的，没有订阅额度），下次打开再查')
  await expect(card(s, 'Codex')).not.toContainText('77%剩余')
  await expect.poll(() => fs.existsSync(cache)).toBe(false)
})

test('Q15 后台普通失败后 10 分钟内重开：旧数还在，不变成暂时查不到', async () => {
  const dir = tmp('quota-fail-old')
  const rateFile = path.join(dir, 'rate.json')
  fs.writeFileSync(
    rateFile,
    JSON.stringify({ primary: { usedPercent: 23, windowDurationMins: 10080, resetsAt: Math.floor((Date.now() + 4 * 24 * HOUR) / 1000) }, secondary: null, planType: 'prolite' })
  )
  L = await launch({ env: { FAKE_CODEX_RATE_FILE: rateFile, FAKE_AGY_LEFT: '62', FAKE_AGY_RESET: agyReset(), CREWDECK_QUOTA_AGAIN_MS: '1500' } })
  const s = await openQuota()
  await expect(card(s, 'Codex').locator('.quota-pct')).toHaveText('77%剩余', { timeout: 15000 })

  await s.waitForTimeout(1600)
  fs.writeFileSync(rateFile, 'error')
  await s.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(card(s, 'Codex').locator('.quota-src')).toHaveText(/^上次查于 .* 更新中$/)
  await expect(card(s, 'Codex').locator('.quota-src')).toHaveText(/^\d\d:\d\d 查的$/, { timeout: 15000 })
  await expect(card(s, 'Codex').locator('.quota-pct')).toHaveText('77%剩余')

  // 冷却期内切页签再回来：仍是旧数，不是「暂时查不到」
  await s.getByRole('button', { name: '用量', exact: true }).click()
  await s.getByRole('button', { name: '额度', exact: true }).click()
  await expect(card(s, 'Codex').locator('.quota-pct')).toHaveText('77%剩余')
  await expect(card(s, 'Codex')).not.toContainText('暂时查不到')
})

test('Q16 旧数过期后临时失败：仍写「已过刷新时间」，不换成暂时查不到', async () => {
  const dir = tmp('quota-expired-fail')
  const rateFile = path.join(dir, 'rate.json')
  const resetSoon = () =>
    JSON.stringify({ primary: { usedPercent: 23, windowDurationMins: 10080, resetsAt: Math.floor((Date.now() + 4000) / 1000) }, secondary: null, planType: 'prolite' })
  fs.writeFileSync(rateFile, resetSoon())
  L = await launch({ env: { FAKE_CODEX_RATE_FILE: rateFile, FAKE_AGY_LEFT: '62', FAKE_AGY_RESET: agyReset(), CREWDECK_QUOTA_AGAIN_MS: '1500' } })
  const s = await openQuota()
  await expect(card(s, 'Codex').locator('.quota-pct')).toHaveText('77%剩余', { timeout: 15000 })

  // 等它报的刷新时间实际过去，再让后台查询普通失败
  await s.waitForTimeout(4200)
  fs.writeFileSync(rateFile, 'error')
  await s.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(card(s, 'Codex').locator('.quota-src')).toHaveText(/^上次查于 .* 更新中$/)
  await expect(card(s, 'Codex').locator('.quota-src')).toHaveText(/^\d\d:\d\d 查的$/, { timeout: 15000 })
  await expect(card(s, 'Codex')).toContainText('已过刷新时间，下次打开再查')
  await expect(card(s, 'Codex').locator('.quota-pct')).toHaveText('—剩余')
  await expect(card(s, 'Codex')).not.toContainText('暂时查不到')

  // 冷却期内切回来也一样
  await s.getByRole('button', { name: '用量', exact: true }).click()
  await s.getByRole('button', { name: '额度', exact: true }).click()
  await expect(card(s, 'Codex')).toContainText('已过刷新时间，下次打开再查')
  await expect(card(s, 'Codex')).not.toContainText('暂时查不到')
})

test('Q17 多组 Antigravity：窗口一直开着时后台更新/失败都不抹掉模型组名', async () => {
  const dir = tmp('quota-agy-multi')
  const emptyFile = path.join(dir, 'empty')
  L = await launch({
    env: {
      FAKE_AGY_MULTI: '1',
      FAKE_AGY_USAGE_DELAY: '1200',
      FAKE_AGY_USAGE_EMPTY_FILE: emptyFile,
      FAKE_AGY_RESET: agyReset(),
      CREWDECK_QUOTA_AGAIN_MS: '1500'
    }
  })
  const s = await openQuota()
  const agy = card(s, 'Antigravity')
  await expect(agy.locator('.quota-win-lab')).toHaveText(['Gemini 模型 · 每周', 'Claude 模型 · 每天'])
  await expect(agy.locator('.quota-win-val').first()).toContainText('62%')

  await s.waitForTimeout(1600)
  fs.writeFileSync(emptyFile, '1')
  await s.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(agy.locator('.quota-src')).toHaveText(/^上次查于 .* 更新中$/)
  await expect(agy.locator('.quota-win-lab')).toHaveText(['Gemini 模型 · 每周', 'Claude 模型 · 每天'])

  await expect(agy.locator('.quota-src')).toHaveText(/^\d\d:\d\d 查的$/, { timeout: 15000 })
  await expect(agy.locator('.quota-win-lab')).toHaveText(['Gemini 模型 · 每周', 'Claude 模型 · 每天'])
  await expect(agy.locator('.quota-win-val').first()).toContainText('62%')
})

test('Q18 员工用 Claude Code 报了新额度：设置窗口停在额度页，回窗口就跟着更新，不用切页签', async () => {
  const dir = tmp('quota-claude-live')
  const rateFile = path.join(dir, 'rate.json')
  fs.writeFileSync(rateFile, claudeRate(0.3, 0.05))
  L = await launch({ env: { FAKE_CLAUDE_RATE_FILE: rateFile } })
  const { page } = L
  await page.getByRole('button', { name: '建演练员工' }).click()
  await page.getByRole('button', { name: '大脑' }).click()
  await page.getByRole('button', { name: '换成 Claude Code' }).click()
  await confirmBrainSwitch(page)
  await expect(page.getByRole('button', { name: '大脑' })).toContainText('Claude Code')
  await page.getByLabel('输入框').fill('你好')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say').last()).toHaveText('收到：你好')

  const s = await openQuota()
  const claude = card(s, 'Claude Code')
  await expect(claude.locator('.quota-win-row')).toHaveText([/5 小时\s*剩 70%/, /每周\s*剩 95%/])

  // 员工继续干活，这一轮报上来新额度
  fs.writeFileSync(rateFile, claudeRate(0.6, 0.2))
  await page.getByLabel('输入框').fill('再干一句')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say').last()).toHaveText('收到：再干一句')

  // 设置窗口回到前面：停在额度页，不切页签也要换成新数
  await s.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(claude.locator('.quota-win-row')).toHaveText([/5 小时\s*剩 40%/, /每周\s*剩 80%/])
  await expect(s.locator('.sw-head h2')).toHaveText('额度')
})

test('Q19 回窗口后台重查：页头「打开时刷新」跟着更新', async () => {
  L = await launch({ env: { FAKE_AGY_LEFT: '62', FAKE_AGY_RESET: agyReset(), CREWDECK_QUOTA_AGAIN_MS: '1500' } })
  const settings = await openSettings(L!)
  // 固定页面时钟，能确定地跨过一分钟
  await settings.clock.install({ time: new Date('2026-12-06T18:00:30+08:00') })
  await settings.getByRole('button', { name: '额度', exact: true }).click()
  await expect(settings.locator('.sw-head')).toContainText('打开时刷新 · 18:00')
  await expect(card(settings, 'Codex').locator('.quota-pct')).toHaveText('77%剩余', { timeout: 15000 })

  // 超过冷却期回到窗口：会重新查，页头也要写成这一轮开始的时刻
  await settings.waitForTimeout(1600)
  await settings.clock.fastForward(61_000)
  await settings.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(settings.locator('.sw-head')).toContainText('打开时刷新 · 18:01')
})
