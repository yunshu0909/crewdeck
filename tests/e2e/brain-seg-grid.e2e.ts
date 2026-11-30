import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, launch, seedEmployee, tmp, type Launched } from './helpers'

// 大脑面板里「用哪个大脑」的按钮（现在四家）都在框里，不露到外面

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

test('G1 四家大脑的按钮都在面板里，不超出框', async () => {
  const root = tmp('root')
  const state = tmp('state')
  fs.mkdirSync(path.join(root, '项目'), { recursive: true })
  seedEmployee(root, '甲', config({ 名字: '甲员工', 工作目录: '{根}/项目' }), '我是甲员工。')
  acceptGuard({ root, state }, '甲')
  L = await launch({ root, state })
  const { page } = L
  await page.locator('.row[data-emp="甲"]').click()
  await page.locator('.comp').getByRole('button', { name: '大脑' }).click()
  const pop = page.getByRole('dialog', { name: '大脑详情' })
  await expect(pop).toBeVisible()
  const group = pop.getByRole('group', { name: '用哪个大脑' })
  const box = (await group.boundingBox())!
  const popBox = (await pop.boundingBox())!
  const buttons = group.getByRole('button')
  expect(await buttons.count()).toBeGreaterThanOrEqual(4)
  for (let i = 0; i < (await buttons.count()); i++) {
    const b = (await buttons.nth(i).boundingBox())!
    expect(b.x).toBeGreaterThanOrEqual(box.x - 1)
    expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width + 1)
    expect(b.x + b.width).toBeLessThanOrEqual(popBox.x + popBox.width + 1)
    // 字没被裁掉：按钮里的字不比按钮宽
    const clipped = await buttons.nth(i).evaluate((el) => el.scrollWidth > el.clientWidth + 1)
    expect(clipped).toBe(false)
  }
})
