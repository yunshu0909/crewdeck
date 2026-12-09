import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { confirmBrainSwitch, launch, tmp, type Launched } from './helpers'

// 点发送就清空输入框和等着发的附件；没发出去（报错、还没接上就停下）原样放回

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})
const brain = (page: Page) => page.getByRole('button', { name: '大脑', exact: true })
const panel = (page: Page) => page.getByRole('dialog', { name: '大脑详情' })
const box = (page: Page) => page.getByLabel('输入框')
const chips = (page: Page) => page.getByLabel('要发的附件')

async function setup(env: Record<string, string> = {}) {
  L = await launch({ env })
  const { page } = L
  await page.getByRole('button', { name: '建演练员工' }).click()
  await brain(page).click()
  await page.getByRole('button', { name: '换成 Claude Code' }).click()
  await confirmBrainSwitch(page)
  await expect(brain(page)).toContainText('Claude Code')
  return L
}

async function pick(page: Page, field: string, value: string) {
  if (!(await panel(page).isVisible())) await brain(page).click()
  await panel(page).getByLabel(field, { exact: true }).selectOption(value)
  await expect(panel(page).getByLabel(field, { exact: true })).toHaveValue(value)
  await brain(page).click() // 收起面板，露出输入框
}

function file(name = '稿子.txt', body = '附件的正文') {
  const f = path.join(tmp('files'), name)
  fs.writeFileSync(f, body)
  return f
}

async function attach(page: Page, f: string) {
  await page.getByLabel('选择文件').setInputFiles(f)
  await expect(chips(page).getByText(path.basename(f))).toBeVisible()
}

test('P1 点发送就清空输入框和附件，不等它接上', async () => {
  const { page, fake } = await setup({ FAKE_CLAUDE_SETTING_DELAY: '1200' })
  await pick(page, '模型', 'fable')
  await attach(page, file())
  const text = '第一行\n第二行，带时间戳 2026-11-30 01:00'
  await box(page).fill(text)
  await box(page).press('Enter')
  await expect(box(page)).toHaveValue('', { timeout: 400 })
  await expect(chips(page).locator('.att-chip')).toHaveCount(0, { timeout: 400 })
  expect(fake.read().filter((row) => row.类 === '一轮')).toHaveLength(0)
  await expect(page.locator('.say').last()).toContainText('收到：')
  await expect(page.locator('.say').last()).toContainText('第二行')
  await expect(page.locator('.me').last()).toContainText('稿子.txt')
  await expect(page.locator('.me').last()).toContainText('第二行')
  await expect(chips(page).locator('.att-chip')).toHaveCount(0)
})

test('P2 没发出去：原话和附件放回，改掉设置后能直接重发', async () => {
  const { page, fake } = await setup({ FAKE_CLAUDE_SETTING_DELAY: '1200', FAKE_CLAUDE_REJECT_EFFORT: 'max' })
  await pick(page, '模型', 'opus')
  await pick(page, '思考等级', 'max')
  await attach(page, file('带附件的稿子.txt'))
  const text = '这句会没存下\n第二行'
  await box(page).fill(text)
  await box(page).press('Enter')
  await expect(box(page)).toHaveValue('', { timeout: 400 })
  await expect(chips(page).locator('.att-chip')).toHaveCount(0, { timeout: 400 })
  await expect(page.locator('.input-note.bad')).toContainText('没存下')
  await expect(page.locator('.input-note.bad')).toContainText('effort rejected')
  await expect(box(page)).toHaveValue(text)
  await expect(chips(page).locator('.att-chip')).toHaveCount(1)
  await expect(chips(page)).toContainText('带附件的稿子.txt')
  expect(fake.read().filter((row) => row.类 === '一轮')).toHaveLength(0)
  await pick(page, '思考等级', 'low')
  await box(page).press('Enter')
  await expect(page.locator('.say').last()).toContainText('收到：')
  await expect(chips(page).locator('.att-chip')).toHaveCount(0)
})

test('P3 还没接上就停下：字和附件回到框里', async () => {
  const { page, fake } = await setup({ FAKE_CLAUDE_SETTING_DELAY: '1200' })
  await pick(page, '模型', 'sonnet')
  await attach(page, file('停下的稿子.txt'))
  const text = '还没接上就停'
  await box(page).fill(text)
  await box(page).press('Enter')
  await expect(box(page)).toHaveValue('', { timeout: 400 })
  await expect.poll(() => fake.read().filter((row) => row.类 === '选项控制').length).toBeGreaterThan(0)
  await page.getByRole('button', { name: '停下' }).click()
  await expect(page.locator('.input-note.bad')).toContainText('字和附件还在框里')
  await expect(box(page)).toHaveValue(text)
  await expect(chips(page).locator('.att-chip')).toHaveCount(1)
})

test('P4 发送途中写的新草稿：成功不清、也不被旧句盖掉', async () => {
  const { page } = await setup({ FAKE_CLAUDE_SETTING_DELAY: '1200' })
  await pick(page, '模型', 'fable')
  await box(page).fill('旧的一句')
  await box(page).press('Enter')
  await box(page).fill('新写的一句')
  await expect(page.locator('.say').last()).toContainText('收到：旧的一句')
  await expect(box(page)).toHaveValue('新写的一句')
})