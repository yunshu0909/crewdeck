import { expect, test, type Page } from '@playwright/test'
import { BEFORE_FALLBACK, BRAIN_UP, demoBadge, confirmBrainSwitch, launch, type Launched } from './helpers'

let app: Launched | undefined
test.afterEach(async () => { await app?.app.close(); app = undefined })
const menu = (page: Page) => page.getByRole('button', { name: '大脑', exact: true })
const panel = (page: Page) => page.getByRole('dialog', { name: '大脑详情' })

async function reply(page: Page, text: string) {
  if (await panel(page).isVisible()) await menu(page).click()
  await page.getByLabel('输入框').fill(text)
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say').last()).toHaveText('收到：' + text, BRAIN_UP)
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
}

async function pick(page: Page, field: string, value: string) {
  if (!(await panel(page).isVisible())) await menu(page).click()
  const select = panel(page).getByLabel(field, { exact: true })
  await select.selectOption(value)
  await expect(select).toHaveValue(value)
}

test('DeepSeek 原会话只选官方模型和等级，两项都能恢复', async () => {
  app = await launch()
  const { page, fake } = app
  await page.getByRole('button', { name: '建演练员工' }).click()
  await menu(page).click()
  await page.getByRole('button', { name: '换成 DeepSeek Harness' }).click()
  await expect(page.getByLabel('切换模型', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '切换到 DeepSeek' })).toBeEnabled(BRAIN_UP)
  const afterPreview = fake.read().length
  await confirmBrainSwitch(page)
  await expect(menu(page)).toContainText('DeepSeek Harness')
  await pick(page, '模型', 'deepseek-v4-pro')
  await pick(page, '思考等级', 'off')
  await reply(page, '使用已选项')
  await menu(page).click()
  const actual = panel(page)
  await expect.poll(() => demoBadge(page)).toMatchObject({ 模型: 'deepseek-v4-pro' })
  expect(await actual.getByLabel('模型').locator('option').evaluateAll((nodes) => nodes.map((node) => (node as HTMLOptionElement).value))).toEqual(['', 'deepseek-flash', 'deepseek-v4-pro', 'other-vendor/other-model', 'baiduqianfan/deepseek-v4.1-flash-1017'])
  await pick(page, '思考等级', '')
  await reply(page, '恢复等级')
  await pick(page, '思考等级', 'low')
  await reply(page, '单改等级')
  await pick(page, '模型', '')
  await reply(page, '恢复模型')
  await pick(page, '思考等级', '')
  await reply(page, '都恢复')
  const logs = fake.read().slice(afterPreview)
  const turns = logs.filter((row) => row.类 === '一轮')
  // 一条是这段对话；另一条是问 deepseek-v4-pro 有哪些档位的临时会话（档位不写死，问它）
  expect(logs.filter((row) => row.类 === '开会话')).toHaveLength(2)
  expect(logs.filter((row) => row.类 === '接会话')).toHaveLength(0)
  expect(logs.filter((row) => row.类 === '环境' && row.DSH_HOME)).toHaveLength(1)
  expect(new Set(turns.map((row) => row.会话)).size).toBe(1)
  expect(turns.map((row) => [row.模型, row.思考])).toEqual([
    ['deepseek-v4-pro', 'off'], ['deepseek-v4-pro', 'high'], ['deepseek-v4-pro', 'low'], ['deepseek-flash', 'low'], ['deepseek-flash', 'high']
  ])
})


test('DeepSeek 设值等待中停下，失败保留原话，改选后还能继续', async () => {
  app = await launch({ env: { FAKE_DSH_CONTROL_DELAY: '1000', FAKE_DSH_REJECT_EFFORT: 'max' } })
  const { page, fake } = app
  await page.getByRole('button', { name: '建演练员工' }).click()
  await menu(page).click()
  await page.getByRole('button', { name: '换成 DeepSeek Harness' }).click()
  await confirmBrainSwitch(page)
  await expect(menu(page)).toContainText('DeepSeek Harness')
  await reply(page, '起点')
  await pick(page, '模型', 'deepseek-v4-pro')
  await menu(page).click()
  const box = page.getByLabel('输入框')
  await box.fill('准备停掉')
  await box.press('Enter')
  await expect.poll(() => fake.read().some((l) => l.类 === '设选项')).toBe(true)
  await page.getByRole('button', { name: '停下' }).click()
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible(BEFORE_FALLBACK)
  await expect(box).toHaveValue('准备停掉')
  expect(fake.read().filter((l) => l.类 === '一轮')).toHaveLength(1)

  await pick(page, '思考等级', 'max')
  await menu(page).click()
  await box.fill('等级失败')
  await box.press('Enter')
  await expect(page.getByText(/已记下，没发出去：.*effort rejected/)).toBeVisible()
  await expect(box).toHaveValue('')
  await expect(page.locator('.me').filter({ hasText: '等级失败' })).toHaveCount(1)
  expect(fake.read().filter((l) => l.类 === '一轮')).toHaveLength(1)

  await pick(page, '思考等级', 'low')
  await reply(page, '改选再发')
  const turns = fake.read().filter((l) => l.类 === '一轮')
  expect(turns.map((l) => [l.模型, l.思考])).toEqual([['deepseek-flash', 'high'], ['deepseek-v4-pro', 'low']])
  expect(new Set(turns.map((l) => l.会话)).size).toBe(1)
})

test('重开应用后接回 DeepSeek 会话，清空的选择仍会恢复默认', async () => {
  app = await launch()
  const { page, root, state, fake } = app
  await page.getByRole('button', { name: '建演练员工' }).click()
  await menu(page).click()
  await page.getByRole('button', { name: '换成 DeepSeek Harness' }).click()
  await confirmBrainSwitch(page)
  await expect(menu(page)).toContainText('DeepSeek Harness')
  await pick(page, '模型', 'deepseek-v4-pro')
  await reply(page, '选过')
  const previous = fake.read().find((l) => l.类 === '一轮')!.会话
  await pick(page, '模型', '')
  await app.app.close()
  app = await launch({ root, state })
  await app.page.locator('.emp[data-emp="演练员工"]').click()
  await expect(menu(app.page)).toContainText('DeepSeek Harness')
  await reply(app.page, '接回')
  const resumed = app.fake.read().filter((l) => l.类 === '一轮')
  expect(resumed).toHaveLength(1)
  expect(resumed[0]).toMatchObject({ 会话: previous, 模型: 'deepseek-flash', 思考: 'high' })
})
