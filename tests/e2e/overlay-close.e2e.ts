import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, launch, seedEmployee, tmp, type Launched } from './helpers'

// 窄窗口时文件卡、资料盖在对话上，盖住了对话顶上那条拖窗口的区域。
// macOS 按拖动区算点击，不管上面盖了什么：盖上来的卡要声明自己不是拖动区，关闭钮才点得动。

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

const region = (page: Launched['page'], sel: string) => page.locator(sel).first().evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region'))

test('O1 窄窗口：盖在对话上的文件卡和资料不是拖窗口区，关闭钮点得动', async () => {
  const root = tmp('root')
  const state = tmp('state')
  const d = tmp('docs')
  const md = path.join(d, 'a.md')
  fs.writeFileSync(md, '# 甲')
  seedEmployee(root, '甲', config({ 名字: '甲员工', 工作目录: '{根}/项目' }), '我是甲员工。', [
    { 序号: 1, 时间: new Date().toISOString(), 类: '员工', 内容: `做完了：[a.md](${md})` }
  ])
  fs.mkdirSync(path.join(root, '项目'), { recursive: true })
  acceptGuard({ root, state }, '甲')
  L = await launch({ root, state })
  const { page, app } = L
  await page.locator('.row[data-emp="甲"]').click()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(950, 700))
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(1000)
  await expect.poll(() => region(page, '.top')).toBe('drag') // 对话顶上那条本来就是拖动区

  await page.locator('.log').getByRole('link', { name: 'a.md', exact: true }).click()
  await expect(page.getByRole('complementary', { name: '文件卡' })).toBeVisible()
  expect(await region(page, '.filecard')).toBe('no-drag')
  expect(await region(page, '.filecard .round.x')).toBe('no-drag')

  await page.keyboard.press('Meta+i')
  await expect(page.getByRole('complementary', { name: '员工资料' })).toBeVisible()
  expect(await region(page, '.panel')).toBe('no-drag')
})
