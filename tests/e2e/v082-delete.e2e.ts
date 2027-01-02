import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { BEFORE_FALLBACK, config, launch, seedEmployee, tmp, type Launched, profileTab } from './helpers'

// 0.8.2 第 2 件：删除员工。只在临时目录里删；删掉的挪到数据目录的「删掉的员工」（#168，以前是废纸篓）。

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

function seed() {
  const root = tmp('root')
  const state = tmp('state')
  for (const n of ['甲', '乙']) {
    seedEmployee(root, n, config({ 名字: `${n}员工`, 能换成: [] }), `我是${n}员工。`)
    acceptGuard({ root, state }, n)
  }
  return { root, state, env: { CREWDECK_CHIEF: '1' } }
}

test('E1 资料最下面红字删除：确认框写清；算了不动；确认后侧栏没了、资料留着、左下角说一声、重开也没了', async () => {
  const s = seed()
  L = await launch({ root: s.root, state: s.state, env: s.env })
  const { page } = L
  await page.locator('.row[data-emp="甲"]').click()
  await page.locator('.pill').click()
  await profileTab(page, '设置')
  const panel = page.getByRole('complementary', { name: '员工资料' })
  const del = panel.getByRole('button', { name: '删除这个员工' })
  await expect(del).toBeEnabled()
  await del.click()
  const dlg = page.getByRole('dialog', { name: '删除员工' })
  await expect(dlg).toContainText('对话、记忆都挪到「删掉的员工」文件夹，一直留着，跟总管说一声就能找回来。例行任务会停。')
  await dlg.getByRole('button', { name: '算了' }).click()
  await expect(dlg).toHaveCount(0)
  expect(fs.existsSync(path.join(s.root, '员工', '甲'))).toBe(true)
  await del.click()
  await dlg.getByRole('button', { name: '删除', exact: true }).click()
  await expect(page.locator('.row[data-emp="甲"]')).toHaveCount(0)
  await expect(page.locator('.row[data-emp="乙"]')).toHaveCount(1)
  await expect(page.locator('.dept-toast')).toHaveText('「甲员工」删了，资料留着。要找回来，跟总管说一声。')
  expect(fs.existsSync(path.join(s.root, '员工', '甲'))).toBe(false)
  expect(fs.existsSync(path.join(s.root, '删掉的员工', '甲', '员工.json'))).toBe(true)
  await L.app.close()
  L = await launch({ root: s.root, state: s.state, env: s.env })
  await expect(L.page.locator('.row[data-emp="甲"]')).toHaveCount(0)
  await expect(L.page.locator('.row[data-emp="乙"]')).toHaveCount(1)
})

test('E2 总管资料里没有删除这一行', async () => {
  const s = seed()
  L = await launch({ root: s.root, state: s.state, env: s.env })
  const { page } = L
  await page.locator('.chief').click()
  await page.locator('.pill').click()
  await profileTab(page, '设置')
  await expect(page.getByRole('complementary', { name: '员工资料' })).toBeVisible()
  await expect(page.getByRole('button', { name: '删除这个员工' })).toHaveCount(0)
})

test('E3 它在干活：按钮灰着、旁边写「它在干活，先让它停下」；停下后能点', async () => {
  const s = seed()
  L = await launch({ root: s.root, state: s.state, env: s.env })
  const { page } = L
  await page.locator('.row[data-emp="甲"]').click()
  await page.getByLabel('输入框').fill('慢慢来慢')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.getByRole('button', { name: '停下' })).toBeVisible()
  await page.locator('.pill').click()
  await profileTab(page, '设置')
  const panel = page.getByRole('complementary', { name: '员工资料' })
  await expect(panel.getByRole('button', { name: '删除这个员工' })).toBeDisabled()
  await expect(panel).toContainText('它在干活，先让它停下')
  await page.getByRole('button', { name: '停下' }).click()
  await expect(panel.getByRole('button', { name: '删除这个员工' })).toBeEnabled(BEFORE_FALLBACK)
})

test('E4 挪不动：确认框里红字写原因，框不关，员工还在', async () => {
  const s = seed()
  fs.writeFileSync(path.join(s.root, '删掉的员工'), '') // 该是文件夹的地方被一个文件占了：挪不过去
  L = await launch({ root: s.root, state: s.state, env: s.env })
  const { page } = L
  await page.locator('.row[data-emp="甲"]').click()
  await page.locator('.pill').click()
  await profileTab(page, '设置')
  await page.getByRole('button', { name: '删除这个员工' }).click()
  const dlg = page.getByRole('dialog', { name: '删除员工' })
  await dlg.getByRole('button', { name: '删除', exact: true }).click()
  await expect(dlg.locator('.bad-text')).toContainText('「删掉的员工」那个位置被别的文件占了') // 具体的失败原因，不是点之前就有的说明
  await expect(dlg.getByRole('button', { name: '删除', exact: true })).toBeEnabled() // 能原地再试
  await expect(page.locator('.row[data-emp="甲"]')).toHaveCount(1)
  expect(fs.existsSync(path.join(s.root, '员工', '甲', '员工.json'))).toBe(true)
})
