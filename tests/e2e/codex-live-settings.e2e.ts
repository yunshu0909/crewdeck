import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { demoBadge, launch, tmp, type Launched } from './helpers'

let launched: Launched | undefined

test.afterEach(async () => {
  await launched?.app.close()
  launched = undefined
})

const brainButton = (page: Page) => page.getByRole('button', { name: '大脑', exact: true })
const panel = (page: Page) => page.getByRole('dialog', { name: '大脑详情' })

async function demo() {
  const root = tmp('live-model')
  launched = await launch({ root, env: { FAKE_CODEX_PROJECT_CWD: path.join(root, '演练项目') } })
  const { page } = launched
  await page.getByRole('button', { name: '建演练员工' }).click()
  await expect(brainButton(page)).toHaveAttribute('data-bill', '订阅')
  return launched
}

async function say(page: Page, text: string, waitForReply = true) {
  if (await panel(page).isVisible()) await brainButton(page).click()
  const box = page.getByLabel('输入框')
  await box.fill(text)
  await box.press('Enter')
  if (waitForReply) {
    await expect(page.locator('.say').last()).toHaveText('收到：' + text)
    await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
  }
}

async function choose(page: Page, field: '模型' | '思考等级', value: string) {
  if (!(await panel(page).isVisible())) await brainButton(page).click()
  const select = panel(page).getByLabel(field, { exact: true })
  await select.selectOption(value)
  await expect(select).toHaveValue(value)
  await expect(select).toBeEnabled()
}

test('Codex 改模型、改等级、恢复工作目录默认值时一直用原进程和会话', async () => {
  const { page, fake } = await demo()
  await say(page, '第一句')
  await choose(page, '模型', 'gpt-fake-mini')
  await expect.poll(() => demoBadge(page)).toMatchObject({ 模型: 'gpt-fake-big' })
  expect(fake.read().filter((l) => l.类 === '会话进程')).toHaveLength(1)
  await say(page, '第二句')
  await brainButton(page).click()
  await expect.poll(() => demoBadge(page)).toMatchObject({ 模型: 'gpt-fake-mini' })
  await choose(page, '思考等级', 'low')
  await say(page, '第三句')
  await choose(page, '模型', '')
  await expect(panel(page).getByLabel('思考等级').locator('option')).toHaveText(['跟随默认', '低', '中', '高'])
  await say(page, '第四句')
  const logs = fake.read()
  expect(logs.filter((l) => l.类 === '会话进程')).toHaveLength(1)
  expect(logs.filter((l) => l.类 === '开会话' || l.类 === '接会话').map((l) => l.类)).toEqual(['开会话'])
  const turns = logs.filter((l) => l.类 === '一轮')
  expect(new Set(turns.map((l) => l.线程)).size).toBe(1)
  expect(turns.map((l) => [l.实际模型, l.实际思考])).toEqual([
    ['gpt-fake-big', 'high'],
    ['gpt-fake-mini', 'low'],
    ['gpt-fake-mini', 'low'],
    ['gpt-fake-big', 'high']
  ])
})

test('Codex 等确认时改思考等级，当前轮完成，下一轮才用新等级', async () => {
  const { page, fake } = await demo()
  await say(page, '选择题', false)
  const card = page.locator('.card-ask')
  await expect(card).toBeVisible()
  await choose(page, '思考等级', 'low')
  await expect(brainButton(page)).toContainText('· 低')
  await brainButton(page).click()
  await card.getByRole('button', { name: '红色' }).click()
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
  await say(page, '下一句')
  const logs = fake.read()
  expect(logs.filter((l) => l.类 === '会话进程')).toHaveLength(1)
  const turns = logs.filter((l) => l.类 === '一轮')
  expect(new Set(turns.map((l) => l.线程)).size).toBe(1)
  expect(turns.map((l) => l.实际思考)).toEqual(['high', 'low'])
})
