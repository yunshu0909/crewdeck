import fs from 'node:fs'
import path from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import { confirmBrainSwitch, launch, REPO, tmp, type Launched } from './helpers'

let run: Launched
test.afterEach(async () => { await run?.app.close().catch(() => undefined) })

async function shot(page: Page, label: string) {
  if (process.env.CHAT_SHOTS) await page.screenshot({ path: path.join(process.env.CHAT_SHOTS, label + '.png'), animations: 'disabled' })
}

async function send(page: Page, text: string) {
  const input = page.getByLabel('输入框')
  await input.fill(text)
  await input.press('Enter')
  await expect(page.locator('.me').last()).toContainText(text)
  await expect.poll(() => page.evaluate(async () => (await window.crewdeck.runtime('演练员工')).状态)).toBe('空闲')
}

async function expectRetry(page: Page, label: string | RegExp) {
  const row = page.locator('.me + .quota-retry').last()
  await expect(row.locator('span')).toHaveText(label)
  await expect(row.getByRole('button')).toHaveText(['换个大脑'])
  await expect(page.locator('.quota-alert')).toHaveCount(1)
  await row.getByRole('button', { name: '换个大脑' }).click()
  await expect(page.locator('.brain-pop')).toBeVisible()
  await page.keyboard.press('Escape')
}

const turnError = "You've hit your usage limit."
for (const { name, brain, env, message } of [
  { name: 'Codex 查询失败', brain: 'codex', env: { FAKE_CODEX_RATE: 'error' }, message: '出错' },
  { name: 'Codex API Key', brain: 'codex', env: { FAKE_CODEX_APIKEY: '1' }, message: '出错' },
  { name: 'Claude Code', brain: 'claude', env: { FAKE_CLAUDE_LOGIN: 'apikey' }, message: '额度用完' },
  { name: 'Antigravity', brain: 'agy', env: { FAKE_AGY_USAGE_EMPTY: '1' }, message: '额度' }
] as const) {
  test(name + ' 查不到额度，用完后成功一轮，再用完要出第二行', async () => {
    const claudeRate = path.join(tmp('rate'), 'claude')
    run = await launch({ env: { ...env, FAKE_CODEX_TURN_ERROR: turnError, FAKE_CLAUDE_RATE_FILE: claudeRate } })
    const { page } = run
    await page.getByRole('button', { name: '建演练员工' }).click()
    if (brain !== 'codex') {
      await page.locator('.comp .brain').click()
      await page.getByRole('button', { name: '换成 ' + name }).click()
      await confirmBrainSwitch(page)
    }
    expect(await page.evaluate(async b => (await window.crewdeck.quota(b)).状态, brain)).not.toBe('有数')
    const alerts = page.locator('.quota-alert')
    await send(page, message)
    await expect(alerts).toHaveCount(1)
    await send(page, '你好')
    await expect(page.locator('.say').last()).toContainText('收到：你好')
    await expect(alerts).toHaveCount(1)
    await send(page, message + '第二次')
    await shot(page, name + '-成功后再用完')
    await expect(alerts).toHaveCount(2)
    await expect(page.locator('.quota-retry')).toHaveCount(0)
    await send(page, message + '再试')
    await shot(page, name + '-不知道刷新时间')
    await expect(page.locator('.me + .quota-retry span')).toHaveText('额度仍用完')
    await expect(alerts).toHaveCount(2)
    if (brain === 'claude') {
      // 先报错不带刷新时间，后续一轮才报出数字。旧行不改，新小字带时间。
      fs.writeFileSync(claudeRate, JSON.stringify({ rateLimitType: 'five_hour', status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + 7200 }))
      await send(page, '额度用完再问一次')
      await expect(page.locator('.me + .quota-retry span')).toHaveText(['额度仍用完', /^额度仍用完 · .*刷新$/])
      await expect(alerts).toHaveCount(2)
      await shot(page, 'Claude Code-后报刷新时间')
    }
  })
}

test('Claude Code 同轮报用完仍提示，下一轮成功后旧卡不能再提醒', async () => {
  const rate = path.join(tmp('claude-rate'), 'rate')
  const reset = Math.floor(Date.now() / 1000) + 7200
  fs.writeFileSync(rate, JSON.stringify({ rateLimitType: 'five_hour', status: 'rejected', resetsAt: reset }))
  run = await launch({ env: { FAKE_CLAUDE_RATE_FILE: rate } })
  const { page } = run
  await page.getByRole('button', { name: '建演练员工' }).click()
  await page.locator('.comp .brain').click()
  await page.getByRole('button', { name: '换成 Claude Code' }).click()
  await confirmBrainSwitch(page)
  await send(page, '最后一条能做的事')
  await expect(page.locator('.quota-alert strong')).toHaveText(/Claude Code 额度已用完 · .*刷新/)
  fs.unlinkSync(rate)
  await send(page, '额度用完')
  await shot(page, 'Claude Code-先查询')
  await expectRetry(page, /^额度仍用完 · .*\d:\d\d 刷新$/)
  await send(page, '你好')
  await expect(page.locator('.say').last()).toContainText('收到：你好')
  await page.evaluate(() => window.crewdeck.noteQuota('演练员工', 'claude'))
  await expect(page.locator('.quota-alert')).toHaveCount(1)
  await send(page, '额度用完第二次')
  await expect(page.locator('.quota-alert strong')).toHaveText([/Claude Code 额度已用完 · .*刷新/, 'Claude Code 额度已用完'])
})

for (const brain of ['codex', 'agy'] as const) {
  const name = brain === 'codex' ? 'Codex' : 'Antigravity'
  const message = brain === 'codex' ? '出错' : '额度'
  async function start(left: number, cache = '10') {
    const rate = path.join(tmp('rate'), 'quota')
    const reset = Math.floor(Date.now() / 1000) + 7200
    const set = (n: number) => fs.writeFileSync(rate, brain === 'codex'
      ? JSON.stringify({ primary: { usedPercent: 100 - n, windowDurationMins: 300, resetsAt: reset } })
      : String(n))
    set(left)
    const env = {
      FAKE_CODEX_RATE_FILE: brain === 'codex' ? rate : '',
      FAKE_CODEX_TURN_ERROR: turnError,
      FAKE_AGY_LEFT_FILE: brain === 'agy' ? rate : '',
      FAKE_AGY_SESSIONS: tmp('agy-sessions'),
      FAKE_AGY_RESET: new Date(reset * 1000).toISOString().replace('.000Z', 'Z'),
      CREWDECK_QUOTA_AGAIN_MS: cache
    }
    run = await launch({ env })
    const page = run.page
    await page.getByRole('button', { name: '建演练员工' }).click()
    const menu = page.locator('.comp .brain')
    await expect(menu).toHaveAttribute('data-bill', '订阅')
    if (brain === 'agy') {
      await menu.click()
      await page.getByRole('button', { name: '换成 Antigravity' }).click()
      await confirmBrainSwitch(page)
    }
    await expect.poll(() => page.evaluate(async b => {
      const card = await window.crewdeck.quota(b)
      return card.状态 === '有数' && card.窗口[0]?.剩
    }, brain)).toBe(left)
    return { page, set, env }
  }

  async function query(page: Page, out: boolean) {
    // 红点消失也可能是刚重开、还没查到，先等这一家确实报出预期的数。
    await expect.poll(() => page.evaluate(async b => {
      window.dispatchEvent(new Event('focus'))
      const card = await window.crewdeck.quota(b)
      return card.状态 === '有数' && card.窗口[0]?.剩
    }, brain)).toBe(out ? 0 : 50)
    const dot = page.locator('.comp .brain-dot')
    if (out) await expect(dot).toHaveAttribute('data-level', 'out')
    else await expect(dot).toHaveCount(0)
    await page.evaluate(b => window.crewdeck.noteQuota('演练员工', b), brain)
  }

  test(name + ' 先报错，后查到用完和刷新时间，重启仍只有一行', async () => {
    const { page, set, env } = await start(50)
    await expect(page.locator('.comp .brain-dot')).toHaveCount(0)
    set(0)
    await send(page, message)
    const alerts = page.locator('.quota-alert')
    await expect(alerts.first()).toContainText(name + ' 额度已用完')
    const seq = await alerts.first().getAttribute('data-seq')
    await query(page, true)
    await shot(page, name + '-先报错')
    await expect(alerts).toHaveCount(1)
    const { root, state } = run
    await run.app.close()
    run = await launch({ root, state, env })
    await run.page.locator('.row[data-emp="演练员工"]').click()
    await query(run.page, true)
    await expect(run.page.locator('.quota-alert')).toHaveAttribute('data-seq', seq!)
    await shot(run.page, name + '-重启')
    await send(run.page, message + '再试')
    await shot(run.page, name + '-先报错再试')
    await expectRetry(run.page, /^额度仍用完 · .*\d:\d\d 刷新$/)
  })

  test(name + ' 先查到用完，再报错只留原行，确实恢复再用完才添一行', async () => {
    const { page, set, env } = await start(0)
    const alerts = page.locator('.quota-alert')
    await expect(alerts).toContainText(name + ' 额度已用完')
    const seq = await alerts.getAttribute('data-seq')
    await send(page, message)
    await shot(page, name + '-先查询')
    await expect(alerts).toHaveCount(1)
    await expect(alerts).toHaveAttribute('data-seq', seq!)
    await expectRetry(page, /^额度仍用完 · .*\d:\d\d 刷新$/)
    // 先收完这轮报错前后仍在路上的查询，再让下一次查询报恢复。
    await query(page, true)
    set(50)
    await query(page, false)
    const { root, state } = run
    await run.app.close()
    set(0)
    run = await launch({ root, state, env })
    await run.page.locator('.row[data-emp="演练员工"]').click()
    await query(run.page, true)
    const history = run.page.locator('.quota-alert')
    await expect(history).toHaveCount(2)
    await expect(history.first()).toHaveAttribute('data-seq', seq!)
    await shot(run.page, name + '-恢复后再用完')
  })

  test(name + ' 报错前查到的余额不能当成恢复', async () => {
    const { page, set } = await start(50, '600000')
    set(0)
    await send(page, message)
    await expect(page.locator('.quota-alert')).toHaveCount(1)
    await query(page, false)
    await send(page, message + '再试')
    await shot(page, name + '-旧缓存再试')
    await expectRetry(page, brain === 'codex' ? '额度仍用完' : /^额度仍用完 · .*刷新$/)
  })
}

test('Claude Code 第三方余额不足显示智谱，只留换个大脑', async () => {
  const fault = path.join(tmp('provider'), 'error')
  fs.writeFileSync(fault, '余额不足')
  run = await launch({ env: {
    CREWDECK_BRAIN_CLAUDE: path.join(REPO, 'tests', 'fakes', 'fake-claude-provider.mjs'),
    FAKE_PROVIDER_TURN_ERROR_FILE: fault
  } })
  const { page } = run
  page.on('dialog', d => void d.accept())
  await page.evaluate(() => window.crewdeck.providerSetKey('zhipu-api', 'demo-12345678'))
  await expect.poll(() => page.evaluate(async () => (await window.crewdeck.providerList()).retesting.length)).toBe(0)
  await page.getByRole('button', { name: '建演练员工' }).click()
  await page.locator('.comp .brain').click()
  await page.getByRole('button', { name: '换成 Claude Code' }).click()
  await confirmBrainSwitch(page, 'zhipu-api/glm-5.3')
  await expect(page.locator('.brain-provider')).toHaveText('智谱')
  await send(page, '试一试')
  const alert = page.locator('.quota-alert')
  await expect(alert).toBeVisible()
  await shot(page, '第三方余额不足')
  await send(page, '再试一遍')
  await shot(page, '智谱-余额不足再试')
  await expectRetry(page, '智谱 额度仍用完')
  await expect(alert).toHaveCount(1)
  await expect(alert.locator('strong')).toHaveText('智谱 额度已用完')
  await expect(alert.getByText('看额度')).toHaveCount(0)
  await alert.getByText('换个大脑').click()
  await expect(page.locator('.brain-pop')).toBeVisible()
  await page.reload()
  await expect(alert.locator('strong')).toHaveText('智谱 额度已用完')
  await expect(alert.getByText('看额度')).toHaveCount(0)
  await expect(page.locator('.quota-retry span')).toHaveText('智谱 额度仍用完')
  fs.unlinkSync(fault)
  await send(page, '已经充值')
  await expect(page.locator('.say').last()).toContainText('收到')
  fs.writeFileSync(fault, 'quota exceeded')
  await send(page, '下一次用完')
  await expect(alert.locator('strong')).toHaveText(['智谱 额度已用完', '智谱 额度已用完'])
  await expect(alert.getByText('看额度')).toHaveCount(0)
})
