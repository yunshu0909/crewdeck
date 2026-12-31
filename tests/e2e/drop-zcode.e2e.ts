import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { BRAIN_UP, config, launch, seedEmployee, tmp, type Launched } from './helpers'

// 不再支持 ZCode：老员工自动换到别的大脑、说明一次；状态目录里的 zcode 副本清掉，绝不动家目录里的。

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

async function say(page: Page, text: string) {
  const box = page.getByLabel('输入框')
  await box.fill(text)
  await box.press('Enter')
}

test('E1 老员工主脑是 zcode：能打开、换成能换成里第一个大脑、面板只有四家、说明一次后照常发话', async () => {
  const root = tmp('root')
  const state = tmp('state')
  fs.mkdirSync(path.join(root, '项目'), { recursive: true })
  seedEmployee(root, '甲', config({ 名字: '甲员工', 主脑: 'zcode', 能换成: ['dsh'], 工作目录: '{根}/项目' }), '我是甲员工。')
  acceptGuard({ root, state }, '甲')
  L = await launch({ root, state })
  const { page } = L

  await page.locator('.row[data-emp="甲"]').click()
  await expect(page.getByRole('button', { name: '大脑' })).toContainText('DeepSeek Harness')
  await page.getByRole('button', { name: '大脑' }).click()
  const pop = page.getByRole('dialog', { name: '大脑详情' })
  await expect(pop).toBeVisible()
  const buttons = pop.getByRole('group', { name: '用哪个大脑' }).getByRole('button')
  await expect(buttons).toHaveCount(4)
  await expect(buttons.locator('.brain-product')).toHaveText(['Claude Code', 'Codex', 'DeepSeek Harness在用', 'Antigravity'])
  await expect(buttons.locator('.nowtag')).toHaveCount(1)
  await expect(buttons.nth(2).locator('.nowtag')).toHaveText('在用')
  await expect(pop).not.toContainText('ZCode')
  await page.getByRole('button', { name: '大脑' }).click()

  await expect(page.getByText(/ZCode 不再支持，换成了 DeepSeek Harness/).first()).toBeVisible()
  await say(page, '你好')
  await expect(page.locator('.say').last()).toHaveText('收到：你好', BRAIN_UP)
})

test('E2 启动清掉 Crewdeck 状态目录里的 zcode 副本，临时家目录的 .zcode 一字不差还在', async () => {
  const root = tmp('root')
  const state = tmp('state')
  const home = tmp('home')
  const zcodeDir = path.join(state, 'zcode')
  fs.mkdirSync(path.join(zcodeDir, 'v2', 'provider'), { recursive: true })
  fs.writeFileSync(path.join(zcodeDir, 'v2', 'provider', 'config.json'), JSON.stringify({ apiKey: '假的钥匙' }))
  const yours = path.join(home, '.zcode', 'v2')
  fs.mkdirSync(yours, { recursive: true })
  const providerFile = path.join(yours, 'provider_config.json')
  fs.writeFileSync(providerFile, JSON.stringify({ 用户自己的: '别动我' }))

  L = await launch({ root, state, env: { HOME: home } })
  await expect.poll(() => fs.existsSync(zcodeDir)).toBe(false)
  expect(fs.readFileSync(providerFile, 'utf8')).toBe(JSON.stringify({ 用户自己的: '别动我' }))
  expect(fs.existsSync(path.join(home, '.zcode'))).toBe(true)
})