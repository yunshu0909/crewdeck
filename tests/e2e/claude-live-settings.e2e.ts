import { expect, test, type Page } from '@playwright/test'
import { BEFORE_FALLBACK, demoBadge, confirmBrainSwitch, launch, type Launched } from './helpers'

let app: Launched | undefined
test.afterEach(async () => { await app?.app.close(); app = undefined })
const brain = (page: Page) => page.getByRole('button', { name: '大脑', exact: true })
const panel = (page: Page) => page.getByRole('dialog', { name: '大脑详情' })

async function setup(env: Record<string, string> = {}) {
  app = await launch({ env })
  const { page } = app
  await page.getByRole('button', { name: '建演练员工' }).click()
  await brain(page).click()
  await page.getByRole('button', { name: '换成 Claude Code' }).click()
  await confirmBrainSwitch(page)
  await expect(brain(page)).toContainText('Claude Code')
  return app
}

async function say(page: Page, text: string, wait = true) {
  if (await panel(page).isVisible()) await brain(page).click()
  await page.getByLabel('输入框').fill(text)
  await page.getByLabel('输入框').press('Enter')
  if (wait) {
    await expect(page.locator('.say').last()).toHaveText('收到：' + text)
    await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
  }
}

async function pick(page: Page, field: string, value: string) {
  if (!(await panel(page).isVisible())) await brain(page).click()
  await panel(page).getByLabel(field, { exact: true }).selectOption(value)
  await expect(panel(page).getByLabel(field, { exact: true })).toHaveValue(value)
}

test('Claude Code 原会话每轮用新的模型与等级，恢复默认也不开新会话', async () => {
  const { page, fake } = await setup()
  await say(page, '原设置')
  await pick(page, '模型', 'opus')
  await pick(page, '思考等级', 'high')
  await say(page, '新设置')
  await brain(page).click()
  await expect.poll(() => demoBadge(page)).toMatchObject({ 模型: 'opus' })
  await pick(page, '思考等级', '')
  await say(page, '恢复等级')
  await pick(page, '模型', '')
  await say(page, '恢复模型')
  const events = fake.read()
  expect(events.filter((row) => row.类 === '起')).toHaveLength(1)
  const turns = events.filter((row) => row.类 === '一轮')
  expect(new Set(turns.map((row) => row.会话)).size).toBe(1)
  expect(turns.map((row) => [row.模型, row.思考])).toEqual([
    ['claude-fake', 'default'], ['opus', 'high'], ['opus', 'default'], ['claude-fake', 'default']
  ])
})

test('Claude Code 等设置应答时停下，不发送这一句', async () => {
  const { page, fake } = await setup({ FAKE_CLAUDE_SETTING_DELAY: '1200' })
  await pick(page, '模型', 'sonnet')
  await say(page, '原设置')
  const settingCount = () => fake.read().filter((row) => row.类 === '选项控制').length
  const previousSettings = settingCount()
  await pick(page, '模型', 'opus')
  await say(page, '准备停掉', false)
  await expect.poll(settingCount).toBeGreaterThan(previousSettings)
  await page.getByRole('button', { name: '停下' }).click()
  await expect(page.getByText(/你让它停下了（还没发给大脑）/)).toBeVisible(BEFORE_FALLBACK)
  await expect(page.getByLabel('输入框')).toHaveValue('准备停掉')
  expect(fake.read().filter((row) => row.类 === '一轮').map((row) => row.内容)).toEqual(['原设置'])
  await pick(page, '模型', 'sonnet')
  await say(page, '接着试')
  expect(fake.read().filter((row) => row.类 === '起')).toHaveLength(1)
  expect(fake.read().filter((row) => row.类 === '一轮').map((row) => row.模型)).toEqual(['sonnet', 'sonnet'])
})

test('Claude Code 拒绝这一轮的等级时保留原话，改选后接着原对话', async () => {
  const { page, fake } = await setup({ FAKE_CLAUDE_REJECT_EFFORT: 'max' })
  await say(page, '原设置')
  await pick(page, '模型', 'opus')
  await pick(page, '思考等级', 'max')
  await say(page, '确认设置', false)
  await expect(page.getByText(/已记下，没发出去：.*effort rejected/)).toBeVisible()
  await expect(page.getByLabel('输入框')).toHaveValue('')
  await expect(page.locator('.me').filter({ hasText: '确认设置' })).toHaveCount(1)
  expect(fake.read().filter((row) => row.类 === '一轮')).toHaveLength(1)
  await pick(page, '思考等级', 'low')
  await say(page, '接着说')
  const events = fake.read()
  const turns = events.filter((row) => row.类 === '一轮')
  expect(events.filter((row) => row.类 === '起')).toHaveLength(1)
  expect(new Set(turns.map((row) => row.会话)).size).toBe(1)
  expect(turns.at(-1)).toMatchObject({ 模型: 'opus', 思考: 'low' })
})
