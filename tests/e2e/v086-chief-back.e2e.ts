import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { BEFORE_FALLBACK, REPO, config, launch, seedEmployee, tmp, type Launched } from './helpers'
import { rootKey } from '../../src/main/paths'

// 0.8.7 第 3 件（#9）：没有总管时侧栏底下「+ 总管」把它叫回来。

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

function seed(extra: Record<string, string> = {}) {
  const root = tmp('root')
  const state = tmp('state')
  seedEmployee(root, '甲', config({ 名字: '甲员工', 能换成: [] }), '我是甲员工。')
  acceptGuard({ root, state }, '甲')
  return { root, state, env: { ...extra } }
}

test('E1 没有总管：侧栏底下有「+ 总管」；点了总管回来、排最前、被选中、按钮消失、甲还在；重开还在', async () => {
  const s = seed()
  L = await launch({ root: s.root, state: s.state, env: s.env })
  const { page } = L
  const add = page.getByRole('button', { name: '+ 总管' })
  await expect(add).toBeVisible()
  expect(fs.existsSync(path.join(s.root, '员工', '总管'))).toBe(false)
  await add.dblclick() // 连点两下也只建一个
  await expect(page.locator('.chief')).toHaveCount(1)
  await expect(page.locator('.chief')).toContainText('总管')
  await expect(page.locator('.chief.sel')).toHaveCount(1)
  await expect(page.locator('.row[data-emp="甲"]')).toHaveCount(1)
  await expect(page.getByRole('button', { name: '+ 总管' })).toHaveCount(0)
  expect(fs.existsSync(path.join(s.root, '员工', '总管', '员工.json'))).toBe(true)
  await L.app.close()
  L = await launch({ root: s.root, state: s.state, env: s.env })
  await expect(L.page.locator('.chief')).toContainText('总管')
  await expect(L.page.getByRole('button', { name: '+ 总管' })).toHaveCount(0)
})

test('E3 叫回来的是新建的：旧总管输入框里没发出去的草稿不带过去', async () => {
  const s = seed({ CREWDECK_CHIEF: '1' })
  L = await launch({ root: s.root, state: s.state, env: s.env })
  const { page } = L
  await page.locator('.chief').click()
  const input = page.getByLabel('输入框')
  await input.fill('留给旧总管、还没发出去的话')
  fs.renameSync(path.join(s.root, '员工', '总管'), `${s.root}-旧总管`)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  const add = page.getByRole('button', { name: '+ 总管' })
  await expect(add).toBeVisible()
  await add.click()
  await expect(page.locator('.chief')).toContainText('总管')
  await expect(input).toHaveValue('')
})

test('E4 旧总管还在干活时被挪走：叫回来的新总管是空闲的，旧那一轮不会写进新档案', async () => {
  const s = seed({ CREWDECK_CHIEF: '1' })
  L = await launch({ root: s.root, state: s.state, env: s.env })
  const { page } = L
  await page.locator('.chief').click()
  await page.getByLabel('输入框').fill('慢')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.getByRole('button', { name: '停下' })).toBeVisible()
  fs.renameSync(path.join(s.root, '员工', '总管'), `${s.root}-旧总管`)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await page.getByRole('button', { name: '+ 总管' }).click()
  await expect(page.locator('.chief')).toContainText('总管')
  await expect(page.getByRole('button', { name: '停下' })).toHaveCount(0, BEFORE_FALLBACK)
  await page.getByLabel('输入框').fill('收到吗')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say').last()).toContainText('收到：收到吗')
})

test('E5 手动从访达拷回一份新总管：认它，但不接旧草稿/附件和旧例行任务的停用状态', async () => {
  const s = seed({ CREWDECK_CHIEF: '1' })
  L = await launch({ root: s.root, state: s.state, env: s.env })
  const { page } = L
  await page.locator('.chief').click()
  await page.getByLabel('输入框').fill('留给旧总管、还没发出去的话')
  const stateFile = path.join(s.state, '例行任务状态.json')
  fs.writeFileSync(stateFile, JSON.stringify({ [rootKey({ root: s.root, state: s.state })]: { 总管: { 处理到: {}, 停用: ['旧任务'], 队列: [] } } }))
  fs.renameSync(path.join(s.root, '员工', '总管'), `${s.root}-旧总管`)
  fs.cpSync(path.join(REPO, 'templates', '总管', '员工'), path.join(s.root, '员工', '总管'), { recursive: true })
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page.locator('.chief')).toContainText('总管')
  await expect(page.getByLabel('输入框')).toHaveValue('')
  const all = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as Record<string, Record<string, { 停用: string[] }>>
  expect(all[rootKey({ root: s.root, state: s.state })]?.总管).toBeUndefined()
})

test('E2 已经有总管：不出现「+ 总管」', async () => {
  const s = seed({ CREWDECK_CHIEF: '1' })
  L = await launch({ root: s.root, state: s.state, env: s.env })
  const { page } = L
  await expect(page.locator('.chief')).toContainText('总管')
  await expect(page.getByRole('button', { name: '+ 总管' })).toHaveCount(0)
})