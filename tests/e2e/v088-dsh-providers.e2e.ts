import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { demoBadge, confirmBrainSwitch, launch, type Launched } from './helpers'

// 0.8.8 DeepSeek Harness 的模型下拉按桌面版接好的供应商分组，并在原会话里切。
let app: Launched | undefined
test.afterEach(async () => {
  await app?.app.close().catch(() => undefined)
  app = undefined
})

const menu = (page: Page) => page.getByRole('button', { name: '大脑', exact: true })
const panel = (page: Page) => page.getByRole('dialog', { name: '大脑详情' })
const qianfan = 'baiduqianfan/deepseek-v4.1-flash-1017'

async function reply(page: Page, text: string) {
  if (await panel(page).isVisible()) await menu(page).click()
  await page.getByLabel('输入框').fill(text)
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say').last()).toHaveText('收到：' + text)
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
}

async function toDsh(page: Page, dshHome: string) {
  // 桌面版那层在测试的临时 DSH 家目录里放一份，测的是 index.ts 真把路径接上
  const desktop = path.join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml')
  fs.mkdirSync(path.dirname(desktop), { recursive: true })
  fs.writeFileSync(desktop, '[]\n')
  await page.getByRole('button', { name: '建演练员工' }).click()
  await menu(page).click()
  await page.getByRole('button', { name: '换成 DeepSeek Harness' }).click()
  await confirmBrainSwitch(page)
  await expect(menu(page)).toContainText('DeepSeek Harness')
  return desktop
}

test('P5 面板按供应商分组：不发第一句也能看到官方、别的供应商、百度千帆', async () => {
  app = await launch()
  const { page, dshHome, fake } = app
  const desktop = await toDsh(page, dshHome)
  // 只等面板能打开，不发话
  await expect(menu(page)).toHaveAttribute('data-bill', '按量扣钱')
  await menu(page).click()
  const p = panel(page)
  await expect(p.locator('optgroup[label="官方"]')).toHaveCount(1)
  await expect(p.locator('optgroup[label="第三方 · Other Vendor"]')).toHaveCount(1)
  await expect(p.locator('optgroup[label="第三方 · 百度千帆"]')).toHaveCount(1)
  await expect(p.locator(`option[value="${qianfan}"]`)).toHaveText('DeepSeek-V4.1-Flash-1017')
  await expect(p.locator('option[value="other-vendor/other-model"]')).toHaveText('Other Model')
  expect(fake.read().filter((l) => l.类 === '一轮')).toHaveLength(0)
  const env = fake.read().filter((l) => l.类 === '环境' && l.DSH_HOME).at(-1)!
  const args = env.参数 as string[]
  expect(args.slice(0, 4)).toEqual(['--profile', 'acp', '--patch', desktop])
  expect(args[4]).toBe('--patch')
  expect(args[5]).toMatch(/覆盖层\.yml$/)
})

test('P6 选千帆发一句真的走千帆；再选回照它自己的设置走官方，会话不变', async () => {
  app = await launch()
  const { page, dshHome, fake } = app
  await toDsh(page, dshHome)
  await menu(page).click()
  const p = panel(page)
  await p.getByLabel('模型').selectOption(qianfan)
  await expect(p.getByLabel('模型')).toHaveValue(qianfan)
  await reply(page, '走千帆')
  await menu(page).click()
  await expect.poll(() => demoBadge(page)).toMatchObject({ 脑: 'dsh', 供应商: '百度千帆', 计费: '订阅' })
  await expect.poll(() => demoBadge(page)).toMatchObject({ 模型: 'deepseek-v4.1-flash-1017' })
  await p.getByLabel('模型').selectOption('')
  await reply(page, '走官方')
  await menu(page).click()
  await expect.poll(() => demoBadge(page)).toMatchObject({ 脑: 'dsh', 计费: '按量扣钱' })
  await expect.poll(() => demoBadge(page)).toMatchObject({ 模型: 'deepseek-flash' })
  const turns = fake.read().filter((l) => l.类 === '一轮')
  expect(turns.map((l) => [l.供应商, l.模型])).toEqual([
    ['baiduqianfan', 'deepseek-v4.1-flash-1017'],
    ['deepseek-official', 'deepseek-flash']
  ])
  expect(new Set(turns.map((l) => l.会话)).size).toBe(1)
})
