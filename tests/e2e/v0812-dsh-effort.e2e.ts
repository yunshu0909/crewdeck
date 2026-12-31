import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { BRAIN_UP, demoBadge, confirmBrainSwitch, config, launch, seedEmployee, tmp, type Launched } from './helpers'

// 0.8.12 #32：大脑是 DeepSeek Harness、模型选第三方供应商时，思考等级下拉要列出这个模型真正支持的档位；
// 查不到要有中文说明；面板「实际在用」跟着真正用上的模型和档位变。

const QIANFAN = 'baiduqianfan/deepseek-v4.1-flash-1017'
const OTHER = 'other-vendor/other-model'
let app: Launched | undefined
test.afterEach(async () => {
  await app?.app.close().catch(() => undefined)
  app = undefined
})

const menu = (page: Page) => page.getByRole('button', { name: '大脑', exact: true })
const panel = (page: Page) => page.getByRole('dialog', { name: '大脑详情' })
const modelSelect = (page: Page) => panel(page).getByLabel('模型', { exact: true })
const effortSelect = (page: Page) => panel(page).getByLabel('思考等级', { exact: true })

async function openPanel(page: Page) {
  if (!(await panel(page).isVisible())) await menu(page).click()
  await expect(panel(page)).toBeVisible()
}

async function toDsh(page: Page) {
  await page.getByRole('button', { name: '建演练员工' }).click()
  await menu(page).click()
  await page.getByRole('button', { name: '换成 DeepSeek Harness' }).click()
  await confirmBrainSwitch(page)
  await expect(menu(page)).toContainText('DeepSeek Harness')
}

async function reply(page: Page, text: string) {
  if (await panel(page).isVisible()) await menu(page).click()
  await page.getByLabel('输入框').fill(text)
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say').last()).toHaveText('收到：' + text)
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
}

const turns = () => app!.fake.read().filter((l) => l.类 === '一轮')
const effortOptions = (page: Page) =>
  effortSelect(page).locator('option').evaluateAll((nodes) => nodes.map((node) => (node as HTMLOptionElement).value))

test('D1 选千帆模型：还没发话，思考等级就列出它自己的四个档位；发一句后实际在用跟着变', async () => {
  app = await launch()
  const { page } = app
  await toDsh(page)
  await openPanel(page)
  await modelSelect(page).selectOption(QIANFAN)
  await expect.poll(() => effortOptions(page)).toEqual(['', 'off', 'low', 'medium', 'high'])
  expect(turns()).toHaveLength(0)

  await effortSelect(page).selectOption('medium')
  await reply(page, '走千帆')
  await openPanel(page)
  await expect.poll(() => demoBadge(page)).toMatchObject({ 模型: 'deepseek-v4.1-flash-1017', 思考: 'medium' })
  expect(turns().at(-1)).toMatchObject({ 供应商: 'baiduqianfan', 模型: 'deepseek-v4.1-flash-1017', 思考: 'medium' })
})

test('D2 报不出档位的供应商模型：下拉只剩「照它自己的设置」，并写一句暂不支持', async () => {
  app = await launch()
  const { page } = app
  await toDsh(page)
  await openPanel(page)
  await modelSelect(page).selectOption(OTHER)
  await expect(panel(page)).toContainText(/这个模型暂不支持在 Crewdeck 里选思考等级/)
  await expect.poll(() => effortOptions(page)).toEqual([''])
  expect(turns()).toHaveLength(0)
})

test('D3 员工设置里原来只存了第三方模型：打开面板就能补出档位，不用先发话', async () => {
  const root = tmp('dsh-eff-root')
  const state = tmp('dsh-eff-state')
  const dir = seedEmployee(root, '甲', config({ 名字: '甲员工', 主脑: 'dsh', 能换成: ['codex'], 工作目录: '{根}/演练项目' }), '只做测试。')
  fs.writeFileSync(path.join(dir, '大脑设置.json'), JSON.stringify({ dsh: { 模型: QIANFAN } }, null, 2) + '\n')
  acceptGuard({ root, state }, '甲')
  app = await launch({ root, state })
  const { page } = app
  await page.locator('.row[data-emp="甲"]').click()
  await expect(menu(page)).toContainText('DeepSeek Harness')
  await openPanel(page)
  await expect.poll(() => effortOptions(page), BRAIN_UP).toEqual(['', 'off', 'low', 'medium', 'high'])
  expect(turns()).toHaveLength(0)
})

test('D4 选回「照它自己的设置」：实际在用变回 deepseek-flash，档位恢复官方四个', async () => {
  app = await launch()
  const { page } = app
  await toDsh(page)
  await openPanel(page)
  await modelSelect(page).selectOption(QIANFAN)
  await expect.poll(() => effortOptions(page)).toEqual(['', 'off', 'low', 'medium', 'high'])
  await reply(page, '走千帆')

  await openPanel(page)
  await modelSelect(page).selectOption('')
  await expect.poll(() => effortOptions(page)).toEqual(['', 'off', 'low', 'high', 'max'])
  await reply(page, '走官方')
  await openPanel(page)
  await expect.poll(() => demoBadge(page)).toMatchObject({ 模型: 'deepseek-flash' })
  expect(turns().map((l) => [l.供应商, l.模型])).toEqual([
    ['baiduqianfan', 'deepseek-v4.1-flash-1017'],
    ['deepseek-official', 'deepseek-flash']
  ])
  expect(new Set(turns().map((l) => l.会话)).size).toBe(1)
})
test('D5 已存的旧档位供应商已经取消：下拉里标「已下架」、不能选，能清空', async () => {
  const root = tmp('dsh-old-root')
  const state = tmp('dsh-old-state')
  const dir = seedEmployee(root, '甲', config({ 名字: '甲员工', 主脑: 'dsh', 能换成: ['codex'], 工作目录: '{根}/演练项目' }), '只做测试。')
  // 千帆现在只报 off / low / medium / high，这里特意存一个已经取消的 max
  fs.writeFileSync(path.join(dir, '大脑设置.json'), JSON.stringify({ dsh: { 模型: QIANFAN, 思考: 'max' } }, null, 2) + '\n')
  acceptGuard({ root, state }, '甲')
  app = await launch({ root, state })
  const { page } = app
  await page.locator('.row[data-emp="甲"]').click()
  await expect(menu(page)).toContainText('DeepSeek Harness')
  await openPanel(page)
  await expect.poll(() => effortOptions(page), BRAIN_UP).toEqual(['', 'off', 'low', 'medium', 'high', 'max'])
  await expect(effortSelect(page).locator('option[value="max"]')).toBeDisabled()
  await expect(effortSelect(page).locator('option[value="max"]')).toHaveText('最高（已下架）')
  await expect(panel(page)).toContainText('这个思考等级已下架，下一句起先用 DeepSeek Harness 自己的思考等级。')
  expect(turns()).toHaveLength(0)

  await effortSelect(page).selectOption('')
  await expect(panel(page)).not.toContainText('这个思考等级已下架')
  await expect.poll(() => effortOptions(page)).toEqual(['', 'off', 'low', 'medium', 'high'])
})
