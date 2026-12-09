import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { confirmBrainSwitch, config, launch, seedEmployee, tmp, type Launched } from './helpers'

let instance: Launched | undefined
test.afterEach(async () => { await instance?.app.close(); instance = undefined })

const brain = (page: Page) => page.getByRole('button', { name: '大脑', exact: true })
const panel = (page: Page) => page.getByRole('dialog', { name: '大脑详情' })

test('普通员工大脑菜单默认有 DeepSeek，只有选了才换，并能记住选择', async () => {
  const root = tmp('root')
  const state = tmp('state')
  fs.mkdirSync(path.join(root, '项目'))
  const make = (name: string, main: string, choices: string[]) => {
    const folder = seedEmployee(root, name, config({
      名字: name, 主脑: main, 能换成: choices, 工作目录: '{根}/项目'
    }), '我是测试员工。')
    acceptGuard({ root, state }, name)
    return path.join(folder, '员工.json')
  }
  make('现有研发', 'codex', ['claude'])
  const otherConfig = make('现有编辑', 'claude', [])
  const before = fs.readFileSync(otherConfig, 'utf8')

  instance = await launch({ root, state })
  const { page } = instance
  await page.locator('.row[data-emp="现有研发"]').click()
  await brain(page).click()
  await expect(panel(page).getByRole('button', { name: '现在用 Codex' })).toBeVisible()
  await expect(panel(page).getByRole('button', { name: '换成 Claude Code' })).toBeVisible()
  await expect(panel(page).getByRole('button', { name: '换成 DeepSeek Harness' })).toBeVisible()
  await brain(page).click()

  await page.locator('.row[data-emp="现有编辑"]').click()
  await brain(page).click()
  await expect(panel(page).getByRole('button', { name: '现在用 Claude Code' })).toBeVisible()
  await expect(panel(page).getByRole('button', { name: '换成 Codex' })).toBeVisible()
  await expect(panel(page).getByRole('button', { name: '换成 DeepSeek Harness' })).toBeVisible()
  await panel(page).getByRole('button', { name: '换成 DeepSeek Harness' }).click()
  await confirmBrainSwitch(page)
  await expect(brain(page)).toContainText('DeepSeek Harness')
  await expect(brain(page)).toHaveAttribute('data-bill', '按量扣钱')
  await instance.app.close()

  instance = await launch({ root, state })
  const { page: reopened, fake } = instance
  await reopened.locator('.row[data-emp="现有编辑"]').click()
  await expect(brain(reopened)).toContainText('DeepSeek Harness')
  await brain(reopened).click()
  await panel(reopened).getByLabel('模型', { exact: true }).selectOption('deepseek-v4-pro')
  await panel(reopened).getByLabel('思考等级', { exact: true }).selectOption('low')
  await brain(reopened).click()
  const input = reopened.getByLabel('输入框')
  await input.fill('测试选项')
  await input.press('Enter')
  await expect(reopened.locator('.say').last()).toHaveText('收到：测试选项')
  expect(fake.read().filter((row) => row.类 === '一轮').at(-1)).toMatchObject({
    模型: 'deepseek-v4-pro', 思考: 'low'
  })
  expect(fs.readFileSync(otherConfig, 'utf8')).toBe(before)

  await instance.app.close()
  instance = await launch({ root, state })
  await instance.page.locator('.row[data-emp="现有编辑"]').click()
  await expect(brain(instance.page)).toContainText('DeepSeek Harness')
  await instance.page.locator('.row[data-emp="现有研发"]').click()
  await expect(brain(instance.page)).toContainText('Codex')
})

test('草稿的可选大脑和入职后菜单一致', async () => {
  const root = tmp('root')
  const dir = path.join(root, '总管的桌面', '草稿', '新同事')
  fs.mkdirSync(dir, { recursive: true })
  fs.mkdirSync(path.join(root, '项目'))
  fs.writeFileSync(path.join(dir, '员工.json'), JSON.stringify(config({ 名字: '新同事', 主脑: 'claude', 能换成: [], 工作目录: '{根}/项目' })))
  fs.writeFileSync(path.join(dir, '我是谁.md'), '我是测试员工。')
  instance = await launch({ root, env: { CREWDECK_CHIEF: '1' } })
  const { page } = instance
  await page.locator('.chief').click()
  const draft = page.locator('.draft-card')
  await draft.getByRole('button', { name: '看一眼' }).click()
  await expect(page.getByRole('dialog', { name: '看一眼' })).toContainText('DeepSeek Harness')
  await page.keyboard.press('Escape')
  await draft.getByRole('button', { name: '入职' }).click()
  await page.locator('.row[data-emp="新同事"]').click()
  await brain(page).click()
  await expect(panel(page).getByRole('button', { name: '现在用 Claude Code' })).toBeVisible()
  await expect(panel(page).getByRole('button', { name: '换成 DeepSeek Harness' })).toHaveCount(1)
})


test('三家大脑所有人都能用：名单里没写 Claude Code 也能点过去，重开还记得', async () => {
  const root = tmp('root')
  const state = tmp('state')
  fs.mkdirSync(path.join(root, '项目'))
  const folder = seedEmployee(root, '甲', config({ 名字: '甲员工', 主脑: 'codex', 能换成: [], 工作目录: '{根}/项目' }), '我是测试员工。')
  acceptGuard({ root, state }, '甲')
  instance = await launch({ root, state })
  const { page } = instance
  await page.locator('.row[data-emp="甲"]').click()
  await brain(page).click()
  await expect(panel(page).getByRole('button', { name: '现在用 Codex' })).toBeVisible()
  await expect(panel(page).getByRole('button', { name: '换成 Claude Code' })).toBeVisible()
  await expect(panel(page).getByRole('button', { name: '换成 DeepSeek Harness' })).toBeVisible()
  await panel(page).getByRole('button', { name: '换成 Claude Code' }).click()
  await confirmBrainSwitch(page)
  await expect(brain(page)).toContainText('Claude Code')
  await expect(brain(page)).toHaveAttribute('data-bill', '订阅')
  expect(JSON.parse(fs.readFileSync(path.join(folder, '员工.json'), 'utf8')).能换成).toEqual([])
  await instance.app.close()

  instance = await launch({ root, state })
  await instance.page.locator('.row[data-emp="甲"]').click()
  await expect(brain(instance.page)).toContainText('Claude Code')
  await brain(instance.page).click()
  await expect(panel(instance.page).getByRole('button', { name: '现在用 Claude Code' })).toBeVisible()
  await expect(panel(instance.page).getByRole('button', { name: '换成 Codex' })).toBeVisible()
  await expect(panel(instance.page).getByRole('button', { name: '换成 DeepSeek Harness' })).toBeVisible()
  await brain(instance.page).click()
  await instance.page.locator('.pill').click()
  const profile = instance.page.getByRole('complementary', { name: '员工资料' })
  await expect(profile).toContainText('可选大脑')
  await expect(profile).toContainText('DeepSeek Harness')
  await expect(profile).toContainText('Claude Code')
})


test('同名换人：新员工不接前任的会话；应用开着换也一样', async () => {
  const root = tmp('root')
  const state = tmp('state')
  fs.mkdirSync(path.join(root, '项目'), { recursive: true })
  const dir = seedEmployee(root, '甲', config({ 名字: '甲员工', 主脑: 'codex', 能换成: [], 工作目录: '{根}/项目' }), '我是甲员工。')
  acceptGuard({ root, state }, '甲')
  instance = await launch({ root, state })
  const { page, fake } = instance
  await page.locator('.row[data-emp="甲"]').click()
  await page.getByLabel('输入框').fill('第一句')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say').last()).toHaveText('收到：第一句')
  expect(fake.read().filter((x) => x.类 === '开会话')).toHaveLength(1)

  // 应用还开着，同一个路径换成一位新员工（文件夹重建，身份变了）
  fs.rmSync(dir, { recursive: true, force: true })
  seedEmployee(root, '甲', config({ 名字: '甲员工', 头衔: '换了一个人', 主脑: 'codex', 能换成: [], 工作目录: '{根}/项目' }), '我是新来的甲员工。')
  acceptGuard({ root, state }, '甲')
  await page.evaluate(() => window.crewdeck.send('甲', '第二句'))
  await expect.poll(() => fake.read().filter((x) => x.类 === '开会话').length).toBe(2)
  expect(fake.read().filter((x) => x.类 === '接会话')).toHaveLength(0)
})
