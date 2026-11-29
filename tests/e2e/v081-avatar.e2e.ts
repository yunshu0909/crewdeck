import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, launch, seedEmployee, tmp, type Launched } from './helpers'

// 0.8.1：员工设置里写了头像图、图也在，窗口里每个地方显示的仍是色块加眼睛

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex')

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close()
  L = undefined
})

test('头像一律色块加眼睛：写了头像图、图也在，侧栏、胶囊、对话里名字前、资料都不显示图；没有提示', async () => {
  const root = tmp('root')
  const state = tmp('state')
  const dir = seedEmployee(root, '甲', config({ 名字: '甲员工', 头衔: '试做一件小事', 头像: '头像.png' }), '我是甲员工。')
  fs.writeFileSync(path.join(dir, '头像.png'), PNG)
  const before = fs.readFileSync(path.join(dir, '头像.png'))
  acceptGuard({ root, state }, '甲')
  L = await launch({ root, state, env: { CREWDECK_CHIEF: '1' } })
  const { page } = L
  const row = page.locator('.row[data-emp="甲"]')
  await expect(row.locator('.av svg')).toHaveCount(1)
  await row.click()
  await expect(page.locator('.pill .av svg')).toHaveCount(1)
  const box = page.getByLabel('输入框')
  await box.fill('你好')
  await box.press('Enter')
  await expect(page.locator('.say').last()).toHaveText('收到：你好')
  await expect(page.locator('.who .av svg')).toHaveCount(1)
  await page.locator('.pill').click()
  await expect(page.getByRole('complementary', { name: '员工资料' }).locator('.av svg')).toHaveCount(1)
  await expect(page.locator('img.av')).toHaveCount(0)
  await expect(page.getByText('头像没用上')).toHaveCount(0)
  expect(fs.readFileSync(path.join(dir, '头像.png')).equals(before)).toBe(true)
})
