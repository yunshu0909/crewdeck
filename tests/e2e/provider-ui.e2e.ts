import path from 'node:path'
import { expect, test } from '@playwright/test'
import { REPO, launch, openSettings } from './helpers'

// 设置窗口「大脑接入」页签：加 Key、看后四位、换 Key 自动重测、失败提示。
// 用假 Claude，不联网、不碰真实 Key。

const FAKE_PROVIDER = path.join(REPO, 'tests', 'fakes', 'fake-claude-provider.mjs')

test('P2 大脑接入页签：加 Key、后四位、换 Key 自动重测、测通状态', async () => {
  const L = await launch({ env: { CREWDECK_BRAIN_CLAUDE: FAKE_PROVIDER } })
  try {
    const settings = await openSettings(L)
    await settings.getByRole('button', { name: '大脑接入' }).click()
    await expect(settings.getByRole('heading', { name: '大脑接入' })).toBeVisible()

    const third = settings.getByRole('tab', { name: '第三方模型', exact: true })
    await third.click()
    await expect(settings.locator('.pv-card')).toHaveCount(5)
    await expect(settings.locator('.pv-empty, .pv-model, .pv-note, .pv-foot')).toHaveCount(0)
    await expect(settings.locator('.pv-kind')).toHaveText(['按量', '按量', '按量', '套餐', '套餐'])
    // 第一次加 Key
    await settings.getByRole('button', { name: '添加 Key' }).first().click()
    await expect(settings.locator('.pv-modal')).toBeVisible()
    await expect(settings.locator('.pv-modal')).toContainText('控制台')
    await expect(settings.locator('.pv-modal')).toContainText('本机')
    if (process.env.ACCESS_SHOTS) await settings.screenshot({ path: process.env.ACCESS_SHOTS + '/改后-添加Key.png' })
    await settings.locator('.pv-modal input').fill('sk-demo-12345678')
    await settings.getByRole('button', { name: '保存并重测' }).click()
    await expect(settings.locator('.pv-key').first()).toContainText('5678')
    await expect.poll(async () => (await settings.evaluate(() => window.crewdeck.providerList())).retesting.length, { timeout: 20000 }).toBe(0)
    await expect(settings.locator('.pv-state').first()).toContainText('已测通')

    // 每个模型能配默认思考档位（和 CodePal 一样）
    const effort = settings.locator('.pv-effort').first()
    await expect(effort).toBeVisible()
    await effort.selectOption('high')
    await expect.poll(async () => (await settings.evaluate(() => window.crewdeck.providerList())).providers[0]!.models[0]!.effort, { timeout: 10000 }).toBe('high')

    await settings.getByRole('tab', { name: /官方大脑/ }).click()
    await third.click()
    await expect(effort).toHaveValue('high')
    await expect(settings.locator('.pv-state').first()).toHaveText('已测通')
    await expect(settings.locator('.pv-model-name').first()).toHaveText('deepseek-flash')
    await expect(settings.locator('.pv-card').nth(1).locator('.pv-model')).toHaveCount(0)
    await expect(settings.getByRole('button', { name: '测一下' }).first()).toBeVisible()
    if (process.env.ACCESS_SHOTS) await settings.screenshot({ path: process.env.ACCESS_SHOTS + '/改后-第三方.png' })

    // 换 Key：后四位变了，重测后继续可用
    await settings.getByRole('button', { name: '更换 Key' }).first().click()
    await settings.locator('.pv-modal input').fill('sk-demo-87654321')
    await settings.getByRole('button', { name: '保存并重测' }).click()
    await expect(settings.locator('.pv-key').first()).toContainText('4321')
    await expect.poll(async () => (await settings.evaluate(() => window.crewdeck.providerList())).retesting.length, { timeout: 20000 }).toBe(0)
    await expect(settings.locator('.pv-state').first()).toContainText('已测通')
  } finally {
    await L.app.close().catch(() => undefined)
  }
})
