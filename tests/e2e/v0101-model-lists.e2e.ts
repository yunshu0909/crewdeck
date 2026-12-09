import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { confirmBrainSwitch, launch, tmp, type Launched } from './helpers'

// cd-model-lists：Claude Code 的模型列表问它自己要；打开大脑面板时重新问；选的下架了面板标出来、这一句照默认发并说一声

let app: Launched | undefined
test.afterEach(async () => {
  await app?.app.close().catch(() => undefined)
  app = undefined
})
const brain = (page: Page) => page.getByRole('button', { name: '大脑', exact: true })
const panel = (page: Page) => page.getByRole('dialog', { name: '大脑详情' })
const select = (page: Page) => panel(page).getByLabel('模型', { exact: true })
const FIVE = ['low', 'medium', 'high', 'xhigh', 'max']
const item = (value: string, resolvedModel: string, displayName: string, efforts = FIVE) => ({ value, resolvedModel, displayName, supportsEffort: true, supportedEffortLevels: efforts })
/** 关上面板（开着的话），改一下它报的列表，再打开。 */
async function reopen(page: Page, change: () => void) {
  if (await panel(page).isVisible()) await brain(page).click()
  await expect(panel(page)).toBeHidden()
  change()
  await brain(page).click()
  await expect(panel(page)).toBeVisible()
}
const values = (page: Page) => select(page).locator('option').evaluateAll((nodes) => nodes.map((n) => (n as HTMLOptionElement).value))

test('L1 出新系列：打开面板重新问就多一项；选的被下架：面板标已下架，下一句照默认发、对话里说一声', async () => {
  const file = path.join(tmp('claude-models'), 'models.json')
  const write = (extra: object[]) => fs.writeFileSync(file, JSON.stringify([
    item('default', 'claude-opus-9-1', 'Default'), item('opus', 'claude-opus-9-1', 'Opus 9.1'), item('sonnet', 'claude-sonnet-9-1', 'Sonnet 9.1'), ...extra
  ]))
  write([])
  app = await launch({ env: { FAKE_CLAUDE_MODELS_FILE: file, CLAUDE_CONFIG_DIR: tmp('claude-config') } })
  const { page, fake } = app
  await page.getByRole('button', { name: '建演练员工' }).click()
  await brain(page).click()
  await page.getByRole('button', { name: '换成 Claude Code' }).click()
  await confirmBrainSwitch(page)
  await expect(brain(page)).toContainText('Claude Code')
  // 关上再打开：打开时重新问
  await reopen(page, () => write([item('nova', 'claude-nova-1-0', 'Nova 1', ['low', 'high'])]))
  await expect.poll(() => values(page)).toEqual(['', 'opus', 'sonnet', 'nova'])
  await expect(select(page).locator('option[value="nova"]')).toHaveText('nova（claude-nova-1-0）')
  await select(page).selectOption('nova')
  await expect.poll(() => panel(page).getByLabel('思考等级').locator('option').evaluateAll((nodes) => nodes.map((n) => (n as HTMLOptionElement).value))).toEqual(['', 'low', 'high'])

  // nova 下架了：再打开面板就标出来
  await reopen(page, () => write([]))
  await expect(select(page).locator('option[value="nova"]')).toHaveText('nova（已下架）')
  await expect(panel(page)).toContainText('这个模型已下架，下一句起先用 Claude Code 自己的默认模型。')
  await brain(page).click()
  await page.getByLabel('输入框').fill('你好')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.getByText('已选的模型 nova 已下架，这一句先用 Claude Code 自己的默认模型')).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => fake.read().filter((row) => row.类 === '一轮').length, { timeout: 30_000 }).toBe(1)
  expect(fake.read().filter((row) => row.类 === '选项控制').map((row) => (row.请求 as { model?: string }).model)).not.toContain('nova')
})
