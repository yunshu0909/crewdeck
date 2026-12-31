import fs from 'node:fs'
import path from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import { BRAIN_UP, confirmBrainSwitch, launch, tmp, type Launched, profileTab } from './helpers'

let run: Launched
test.afterEach(async () => { await run?.app.close().catch(() => undefined) })

async function start(env: Record<string, string>, theme: 'dark' | 'light' = 'light') {
  run = await launch({ env, theme })
  const page = run.page
  await page.emulateMedia({ colorScheme: theme })
  await page.getByRole('button', { name: '建演练员工' }).click()
  const menu = page.locator('.comp .brain')
  await expect(menu).toHaveAttribute('data-bill', '订阅')
  return { page, menu, pop: page.locator('.brain-pop'), input: page.getByLabel('输入框') }
}

async function shot(page: Page, label: string) {
  if (process.env.CHAT_SHOTS) await page.screenshot({ path: path.join(process.env.CHAT_SHOTS, label + '.png'), animations: 'disabled' })
}

for (const theme of ['light', 'dark'] as const) {
  test(theme + ' 四家图标、第三方短标、额度色点与固定面板', async () => {
    const { page, menu, pop } = await start({
      FAKE_CODEX_RATE: JSON.stringify({ primary: { usedPercent: 86, windowDurationMins: 300 } }),
      FAKE_AGY_LEFT: '0', FAKE_AGY_RESET: new Date(Date.now() + 3600000).toISOString().replace(/\.\d+Z$/, 'Z')
    }, theme)
    await run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(904, 620))
    await menu.click()
    await expect(pop.locator('.seg button')).toHaveCount(4)
    await shot(page, theme + '-面板')
    await expect(menu.locator('.brain-dot')).toHaveAttribute('data-level', 'low')
    await expect(pop.getByRole('button', { name: '换成 Antigravity' })).toContainText(/额度用完 · .*\d\d:\d\d 刷新/)
    await expect(pop.locator('.seg img')).toHaveCount(4)
    expect(await pop.locator('.seg img').evaluateAll(imgs => imgs.every(i => (i as HTMLImageElement).naturalWidth > 0))).toBe(true)
    await shot(page, theme + '-额度')
    await pop.getByRole('button', { name: '换成 DeepSeek Harness' }).click()
    const model = pop.getByLabel('切换模型')
    const key = 'baiduqianfan/deepseek-v4.1-flash-1017'
    await model.selectOption(key)
    await expect(pop).toContainText(/单独计费.*会收到记忆、共享进展和交接原话/)
    await expect(model.locator('optgroup[label="第三方 · 百度千帆"] option:checked')).toHaveCount(1)
    await expect(model.locator('optgroup[label="官方"]')).toHaveCount(1)
    await pop.getByLabel('切换思考等级').selectOption('high')
    await shot(page, theme + '-预选')
    await pop.getByRole('button', { name: '切换到 DeepSeek' }).click()
    await expect(pop).toBeHidden(BRAIN_UP)
    await expect(menu.locator('.brain-provider')).toHaveText('千帆')
    await expect(menu.locator('.brain-dot')).toHaveCount(0)
    await expect(menu.locator('.brain-icon')).toHaveCSS('width', '18px')
    await expect(menu.locator('.brain-icon')).toHaveCSS('height', '18px')
    await menu.click()
    await menu.click()
    await expect(menu).toHaveCSS('outline-style', 'none')
    await shot(page, theme + '-千帆')
    await menu.evaluate(el => { el.style.width = '180px' })
    expect(await menu.evaluate(el => {
      const model = el.querySelector('.brain-model')!
      return model.scrollWidth > model.clientWidth && el.scrollWidth <= el.clientWidth &&
        ['.brain-provider', '.brain-effort', 'svg'].every(sel => el.querySelector(sel)!.getBoundingClientRect().right <= el.getBoundingClientRect().right)
    })).toBe(true)
  })

  test(theme + ' 额度报错原位换家，重开还看得到原来的额度和交接', async () => {
    const time = Math.floor(Date.now() / 1000) + 7200
    const { page, menu, pop, input } = await start({
      FAKE_CLAUDE_RATE: JSON.stringify({ rateLimitType: 'five_hour', status: 'rejected', ...(theme === 'light' ? { resetsAt: time } : {}) })
    }, theme)
    await menu.click()
    await pop.getByRole('button', { name: '换成 Claude Code' }).click()
    await confirmBrainSwitch(page)
    await input.fill('额度用完')
    await input.press('Enter')
    await expect(page.locator('.log .err, .log .quota-alert')).toContainText(/额度.*用完/)
    await shot(page, theme + '-用完')
    const alert = page.locator('.quota-alert')
    const message = theme === 'light' ? /Claude Code 额度已用完 · .*\d\d:\d\d 刷新/ : /Claude Code 额度已用完$/
    await expect(alert.locator('strong')).toHaveText(message)
    await expect(menu.locator('.brain-dot')).toHaveAttribute('data-level', 'out')
    await expect(page.locator('.log')).not.toContainText('等它恢复再接着干')
    await shot(page, theme + '-提示')
    const next = run.app.waitForEvent('window')
    await alert.getByText('看额度').click()
    const settings = await next
    await expect(settings.locator('.sw-main h2').first()).toHaveText('额度')
    await settings.getByRole('button', { name: '用量', exact: true }).click()
    await alert.getByText('看额度').click()
    await expect(settings.locator('.sw-main h2').first()).toHaveText('额度')
    await alert.getByText('换个大脑').click()
    const current = pop.getByRole('button', { name: '现在用 Claude Code' })
    await expect(current).toContainText('额度用完')
    if (theme === 'dark') await expect(current).not.toContainText('刷新')
    await pop.getByRole('button', { name: '换成 Codex' }).click()
    await confirmBrainSwitch(page)
    await input.fill('继续')
    await input.press('Enter')
    await expect(page.locator('.say').last()).toContainText('收到：继续')
    await expect(alert).toHaveCount(1)
    await expect(menu.locator('.brain-dot')).toHaveCount(0)
    const { root, state } = run
    await run.app.close()
    run = await launch({ root, state, theme })
    await run.page.emulateMedia({ colorScheme: theme })
    await run.page.locator('.row[data-emp="演练员工"]').click()
    await expect(run.page.locator('.comp .brain')).toHaveAttribute('data-bill', '订阅')
    await expect(run.page.locator('.quota-alert strong')).toHaveText(message)
    const line = run.page.locator('.handoff-card').last()
    await expect(line).toHaveText('换成了 Codex · 手上的事已经交接 ›')
    await shot(run.page, theme + '-重开')
    await line.getByRole('button').click()
    await expect(run.page.getByRole('dialog', { name: '交接要点' })).toContainText('Claude Code → Codex')
  })
}

test('查不到额度不猜，连接失败收起仍有提示，附件草稿保留', async () => {
  const flag = path.join(tmp('fault'), 'fail')
  const { page, menu, pop, input } = await start({ FAKE_CODEX_RATE: 'error', FAKE_AGY_ERROR_FILE: flag })
  await input.fill('保留草稿')
  const file = path.join(run.root, '附件.txt')
  fs.writeFileSync(file, '演练附件')
  await page.getByLabel('选择文件').setInputFiles(file)
  await menu.click()
  await pop.getByRole('button', { name: '换成 Antigravity' }).click()
  const go = pop.getByRole('button', { name: '切换到 Antigravity' })
  await expect(go).toBeEnabled()
  fs.writeFileSync(flag, '1')
  await go.click()
  await expect(menu).toContainText('未切换，仍用 Codex')
  await menu.click()
  await expect(pop).toContainText('无法连接')
  await page.keyboard.press('Escape')
  await expect(menu).toContainText('未切换，仍用 Codex')
  await expect(menu.locator('.brain-dot')).toHaveCount(0)
  await expect(input).toHaveValue('保留草稿')
  await expect(page.locator('.att-chip')).toContainText('附件.txt')
  await shot(page, '连接失败')
})

test('总管和分身共用同样的大脑入口和面板', async () => {
  const { page } = await start({})
  await page.getByRole('button', { name: '+ 总管' }).click()
  const check = async (who: string) => {
    await expect(page.locator('.comp .brain-icon')).toBeVisible()
    await page.locator('.comp .brain').click()
    await expect(page.locator('.brain-pop .seg img')).toHaveCount(4)
    await shot(page, who)
    await page.keyboard.press('Escape')
  }
  await expect(page.locator('.pill')).toContainText('总管')
  await check('总管')
  await page.locator('.row[data-emp="演练员工"]').click()
  await page.locator('.pill').click()
  await profileTab(page, '设置')
  await page.getByRole('button', { name: '＋ 开分身', exact: true }).click()
  await expect(page.locator('.pill')).toContainText('· 2')
  await check('分身')
})

test('查询已用完时直接提醒一次，恢复后旧行留在原位，15% 不预警', async () => {
  const rate = path.join(tmp('rate'), 'quota')
  const set = (usedPercent: number) => fs.writeFileSync(rate, JSON.stringify({ primary: { usedPercent, windowDurationMins: 300 } }))
  set(100)
  const { page, menu, input } = await start({ FAKE_CODEX_RATE_FILE: rate, CREWDECK_QUOTA_AGAIN_MS: '10' })
  await expect(menu.locator('.brain-dot')).toHaveAttribute('data-level', 'out')
  const line = page.locator('.quota-alert')
  await expect(line.locator('strong')).toHaveText('Codex 额度已用完')
  await menu.click()
  await menu.click()
  const seq = await line.getAttribute('data-seq')
  set(85)
  await input.fill('恢复了')
  await input.press('Enter')
  await expect(page.locator('.say').last()).toContainText('收到：恢复了')
  await expect(menu.locator('.brain-dot')).toHaveCount(0)
  await expect(line).toHaveCount(1)
  await expect(line).toHaveAttribute('data-seq', seq!)
  await page.reload()
  await expect(line).toHaveAttribute('data-seq', seq!)
})
