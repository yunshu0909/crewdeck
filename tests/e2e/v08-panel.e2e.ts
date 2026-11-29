import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, launch, seedEmployee, tmp, type Launched } from './helpers'

// 0.8 第 2 件：输入框里调大脑、资料、设置、找员工、键盘（计划 v08-panel 的 P1～P6）

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close()
  L = undefined
})

async function setup(opts: { root?: string; state?: string } = {}) {
  const root = opts.root ?? tmp('root')
  const state = opts.state ?? tmp('state')
  if (!opts.root) {
    seedEmployee(root, '甲', config({ 名字: '甲员工', 头衔: '试做一件小事', 能换成: ['dsh'] }), '我是甲员工。\n\n往外发东西先问老板。')
    seedEmployee(root, '乙', config({ 名字: '乙员工', 头衔: '另一件事' }), '我是乙员工。')
    acceptGuard({ root, state }, '甲')
    acceptGuard({ root, state }, '乙')
  }
  L = await launch({ root, state, env: { CREWDECK_CHIEF: '1' } })
  return { ...L, root, state }
}

test('P1 大脑那一行在输入框里；顶上没有大脑标签；面板里选模型和思考等级，那一行跟着变；写着走订阅', async () => {
  const { page } = await setup()
  await page.locator('.row[data-emp="甲"]').click()
  const line = page.locator('.comp').getByRole('button', { name: '大脑' })
  await expect(line).toContainText('Codex')
  await expect(page.locator('.top').getByRole('button', { name: '大脑' })).toHaveCount(0)
  await page.getByLabel('输入框').fill('你好')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say').last()).toHaveText('收到：你好')
  await line.click()
  const pop = page.getByRole('dialog', { name: '大脑详情' })
  await expect(pop).toContainText('走订阅')
  await pop.getByLabel('模型').selectOption('gpt-fake-mini')
  await pop.getByLabel('思考等级').selectOption('low')
  await expect(line).toHaveText('Codex · gpt-fake-mini · 思考低 ▾')
})

test('P2 面板里换大脑：对话里多一行「换成了…」，点它看得到交接要点原文', async () => {
  const { page } = await setup()
  await page.locator('.row[data-emp="甲"]').click()
  await page.getByLabel('输入框').fill('暗号是蓝鲸')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say').last()).toHaveText('收到：暗号是蓝鲸')
  await page.locator('.comp').getByRole('button', { name: '大脑' }).click()
  await page.getByRole('button', { name: '换成 DeepSeek Harness' }).click()
  await expect(page.locator('.comp').getByRole('button', { name: '大脑' })).toContainText('DeepSeek Harness')
  await page.locator('.log').getByRole('button', { name: /换成了 DeepSeek Harness/ }).click()
  const sheet = page.getByRole('dialog', { name: '交接要点' })
  await expect(sheet).toContainText('Codex → DeepSeek Harness')
  await expect(sheet).toContainText('暗号是蓝鲸')
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
})

test('P3 资料：点胶囊从右边出来；名字、头衔、它是谁、在访达里打开；点名字改名；「想改？跟它说」预填；Esc 收起；⌘I 开关', async () => {
  const { page } = await setup()
  await page.locator('.row[data-emp="甲"]').click()
  await page.locator('.pill').click()
  const panel = page.getByRole('complementary', { name: '员工资料' })
  await expect(panel).toContainText('甲员工')
  await expect(panel).toContainText('试做一件小事')
  await expect(panel).toContainText('往外发东西先问老板')
  await expect(panel.getByRole('button', { name: '在访达里打开它的文件夹' })).toBeVisible()
  await expect(panel).toContainText('全局共用')
  await expect(panel).toContainText('例行任务') // 0.8.2 起资料里有「例行任务」一块
  await panel.getByRole('button', { name: '改名' }).click()
  await panel.getByLabel('新名字').fill('小甲')
  await panel.getByRole('button', { name: '保存名字' }).click()
  await expect(page.locator('.row[data-emp="甲"] .name')).toHaveText('小甲')
  await panel.getByRole('button', { name: '想改？跟它说' }).click()
  await expect(page.getByLabel('输入框')).toHaveValue('我想改一下你的设定：')
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  await page.keyboard.press('Meta+I')
  await expect(panel).toBeVisible()
  await page.keyboard.press('Meta+I')
  await expect(panel).toHaveCount(0)
})

test('P4 设置：侧栏底部打开；四个开关默认开；关一个重开还是关；有键盘一览；Esc 关', async () => {
  const s = await setup()
  await s.page.getByRole('button', { name: '设置' }).click()
  const sheet = s.page.getByRole('dialog', { name: '设置' })
  for (const n of ['员工问了你', '员工做完了', '员工出错停住了', '程序坞图标上显示没看的数']) await expect(sheet.getByRole('switch', { name: n })).toHaveAttribute('aria-checked', 'true')
  await sheet.getByRole('switch', { name: '员工做完了' }).click()
  await expect(sheet.getByRole('switch', { name: '员工做完了' })).toHaveAttribute('aria-checked', 'false')
  await expect(sheet).toContainText('⌘K')
  await s.page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  await s.app.close()
  L = undefined
  const again = await setup({ root: s.root, state: s.state })
  await again.page.getByRole('button', { name: '设置' }).click()
  await expect(again.page.getByRole('dialog', { name: '设置' }).getByRole('switch', { name: '员工做完了' })).toHaveAttribute('aria-checked', 'false')
  await expect(again.page.getByRole('dialog', { name: '设置' }).getByRole('switch', { name: '员工问了你' })).toHaveAttribute('aria-checked', 'true')
})

test('P5 找员工：⌘K 出输入框，打字过滤，回车跳到第一位；放大镜钮也能开', async () => {
  const { page } = await setup()
  await page.locator('.row[data-emp="甲"]').click()
  await page.keyboard.press('Meta+K')
  const box = page.getByRole('dialog', { name: '找员工' })
  await box.getByLabel('找员工').fill('乙')
  await expect(box.locator('[data-hit]')).toHaveCount(1)
  await box.getByLabel('找员工').press('Enter')
  await expect(page.locator('.pill')).toContainText('乙员工')
  await expect(box).toHaveCount(0)
  await page.getByRole('button', { name: '找员工' }).click()
  await expect(page.getByRole('dialog', { name: '找员工' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: '找员工' })).toHaveCount(0)
})

test('P6 键盘：⌘2 切到第 2 位；⌘N 跳到总管预填；⌘. 让它停下', async () => {
  const { page } = await setup()
  await page.locator('.row[data-emp="乙"]').click()
  await page.keyboard.press('Meta+2')
  await expect(page.locator('.pill')).toContainText('甲员工')
  await page.getByLabel('输入框').fill('慢慢说')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.getByRole('button', { name: '停下' })).toBeVisible()
  await page.keyboard.press('Meta+.')
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
  await page.keyboard.press('Meta+N')
  await expect(page.locator('.pill')).toContainText('总管')
  await expect(page.getByLabel('输入框')).toHaveValue('我想要一个新员工：')
})

test('P7 首审后补的：设置盖着时 Tab 进不到底下的输入框；连按两下 ⌘. 不会误停下一轮；挂着卡时 ⌘. 也能停；⌘2 选中时设定被改了马上看得到', async () => {
  const s = await setup()
  const { page } = s
  await page.locator('.row[data-emp="甲"]').click()
  await page.getByLabel('输入框').fill('仅草稿')
  await page.getByRole('button', { name: '设置' }).click()
  for (let i = 0; i < 6; i++) await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  await expect(page.getByLabel('输入框')).toHaveValue('仅草稿')
  expect(s.fake.read().filter((x) => x.类 === '一轮')).toHaveLength(0)
  await page.getByLabel('输入框').fill('')

  await page.getByLabel('输入框').fill('越界')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.card-ask')).toBeVisible()
  await page.keyboard.press('Meta+.')
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible()

  await page.getByLabel('输入框').fill('第一轮慢慢说')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say.live')).toContainText('第1句')
  await page.keyboard.press('Meta+.')
  await page.keyboard.press('Meta+.')
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
  await page.getByLabel('输入框').fill('第二轮慢慢说')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say.live')).toContainText('第3句', { timeout: 15000 })
  await page.waitForTimeout(1500)
  await expect(page.getByRole('button', { name: '停下' })).toBeVisible()
  await page.getByRole('button', { name: '停下' }).click()

  const fs = await import('node:fs')
  const path = await import('node:path')
  fs.writeFileSync(path.join(s.root, '员工', '乙', '我是谁.md'), '在外面改过')
  await page.keyboard.press('Meta+3')
  await expect(page.getByLabel('输入框')).toBeDisabled()
})
