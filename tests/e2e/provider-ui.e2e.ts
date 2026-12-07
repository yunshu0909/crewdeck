import path from 'node:path'
import { expect, test } from '@playwright/test'
import { REPO, launch, openSettings } from './helpers'

// 设置窗口「模型接入」页签：加 Key、看后四位、换 Key 自动重测、失败提示。
// 用假 Claude，不联网、不碰真实 Key。

const FAKE_PROVIDER = path.join(REPO, 'tests', 'fakes', 'fake-claude-provider.mjs')

test('P2 模型接入页签：加 Key、后四位、换 Key 自动重测、测通状态', async () => {
  const L = await launch({ env: { CREWDECK_BRAIN_CLAUDE: FAKE_PROVIDER } })
  try {
    const settings = await openSettings(L)
    await settings.getByRole('button', { name: '模型接入' }).click()
    await expect(settings.getByRole('heading', { name: '模型接入' })).toBeVisible()

    // 第一次加 Key
    await settings.getByRole('button', { name: '添加 Key' }).first().click()
    await expect(settings.locator('.pv-modal')).toBeVisible()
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
