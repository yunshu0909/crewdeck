import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { confirmBrainSwitch, launch, tmp, type Launched } from './helpers'

// #47 模型下拉每一项都带实际版本号：从本机 Claude Code 的会话记录里认出来，重启后不发话也有

let app: Launched | undefined
test.afterEach(async () => {
  await app?.app.close().catch(() => undefined)
  app = undefined
})
const brain = (page: Page) => page.getByRole('button', { name: '大脑', exact: true })
const panel = (page: Page) => page.getByRole('dialog', { name: '大脑详情' })
const select = (page: Page) => panel(page).getByLabel('模型', { exact: true })
const assistant = (model: string) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', model, content: [] } })

/** 假的 Claude Code 记录目录：opus、fable、sonnet 见过，haiku 没见过。 */
function claudeDir(lines: string[] = [assistant('claude-opus-5-5'), assistant('claude-fable-5-2'), assistant('claude-sonnet-5-5')]): string {
  const dir = tmp('claude-config')
  fs.mkdirSync(path.join(dir, 'projects', 'p'), { recursive: true })
  if (!lines.length) return dir
  const file = path.join(dir, 'projects', 'p', 's.jsonl')
  fs.writeFileSync(file, lines.join('\n') + '\n')
  // 这些是你之前在终端里用的：比员工这次开工报的早
  const before = new Date(Date.now() - 3600_000)
  fs.utimesSync(file, before, before)
  return dir
}

async function openPanel(page: Page) {
  if (!(await panel(page).isVisible())) await brain(page).click()
  await expect(panel(page)).toBeVisible()
}

async function firstRun(env: Record<string, string>) {
  app = await launch({ env })
  const { page } = app
  await page.getByRole('button', { name: '建演练员工' }).click()
  await brain(page).click()
  await page.getByRole('button', { name: '换成 Claude Code' }).click()
  await confirmBrainSwitch(page)
  await expect(brain(page)).toContainText('Claude Code')
  return app
}

async function optionsHave(page: Page, want: Record<string, string>) {
  await openPanel(page)
  for (const [value, text] of Object.entries(want)) await expect(select(page).locator(`option[value="${value}"]`)).toHaveText(text)
}

test('V1 不发话，下拉每一项都带版本号，没见过的只写简称；选了的那项输入框下面那行也带', async () => {
  const { page, fake } = await firstRun({ CLAUDE_CONFIG_DIR: claudeDir() })
  await optionsHave(page, {
    fable: 'fable（claude-fable-5-2）',
    opus: 'opus（claude-opus-5-5）',
    sonnet: 'sonnet（claude-sonnet-5-5）',
    haiku: 'haiku'
  })
  await select(page).selectOption('opus')
  await expect(brain(page)).toContainText('Claude Code · opus（claude-opus-5-5）')
  await select(page).selectOption('haiku')
  await expect(brain(page)).toContainText('Claude Code · haiku')
  await expect(brain(page)).not.toContainText('（')
  expect(fake.read().filter((row) => row.类 === '一轮')).toHaveLength(0)
})

test('V2 重启 Crewdeck 后不发话照样带版本号（记录目录这时读不到也一样）', async () => {
  const first = await firstRun({ CLAUDE_CONFIG_DIR: claudeDir() })
  await optionsHave(first.page, { opus: 'opus（claude-opus-5-5）' })
  await select(first.page).selectOption('sonnet')
  await expect(brain(first.page)).toContainText('sonnet（claude-sonnet-5-5）')
  const { root, state } = first
  await first.app.close()
  app = await launch({ root, state, env: { CLAUDE_CONFIG_DIR: claudeDir([]) } })
  const { page, fake } = app
  await expect(brain(page)).toContainText('Claude Code · sonnet（claude-sonnet-5-5）')
  await optionsHave(page, { fable: 'fable（claude-fable-5-2）', opus: 'opus（claude-opus-5-5）', sonnet: 'sonnet（claude-sonnet-5-5）', haiku: 'haiku' })
  expect(fake.read().filter((row) => row.类 === '一轮')).toHaveLength(0)
})

test('V3 员工开工报的版本和记录不一样时以员工报的为准，重启后也是', async () => {
  const dir = claudeDir()
  const first = await firstRun({ CLAUDE_CONFIG_DIR: dir, FAKE_CLAUDE_REPORT_MODEL: 'claude-fable-5-3' })
  await optionsHave(first.page, { fable: 'fable（claude-fable-5-2）' })
  await select(first.page).selectOption('fable')
  await brain(first.page).click()
  await first.page.getByLabel('输入框').fill('你好')
  await first.page.getByLabel('输入框').press('Enter')
  await expect(first.page.locator('.say').last()).toHaveText('收到：你好')
  await expect(brain(first.page)).toContainText('Claude Code · fable（claude-fable-5-3）')
  await optionsHave(first.page, { fable: 'fable（claude-fable-5-3）', opus: 'opus（claude-opus-5-5）' })
  const { root, state } = first
  await first.app.close()
  app = await launch({ root, state, env: { CLAUDE_CONFIG_DIR: dir } })
  await expect(brain(app.page)).toContainText('Claude Code · fable（claude-fable-5-3）')
  await optionsHave(app.page, { fable: 'fable（claude-fable-5-3）', opus: 'opus（claude-opus-5-5）' })
})

test('V4 没选模型时它报的版本也以它为准，重启后也是', async () => {
  const dir = claudeDir()
  const first = await firstRun({ CLAUDE_CONFIG_DIR: dir, FAKE_CLAUDE_REPORT_MODEL: 'claude-opus-5-6' })
  await optionsHave(first.page, { opus: 'opus（claude-opus-5-5）' })
  await brain(first.page).click()
  await first.page.getByLabel('输入框').fill('你好')
  await first.page.getByLabel('输入框').press('Enter')
  await expect(first.page.locator('.say').last()).toHaveText('收到：你好')
  await expect(brain(first.page)).toContainText('opus（claude-opus-5-6）')
  await openPanel(first.page)
  await expect(select(first.page).locator('option[value=""]')).toHaveText('照它自己的设置 · opus（claude-opus-5-6）')
  await expect(select(first.page).locator('option[value="opus"]')).toHaveText('opus（claude-opus-5-6）')
  const { root, state } = first
  await first.app.close()
  app = await launch({ root, state, env: { CLAUDE_CONFIG_DIR: dir } })
  await optionsHave(app.page, { opus: 'opus（claude-opus-5-6）', fable: 'fable（claude-fable-5-2）' })
})

test('V5 用 fable 说过话以后改选 opus、还没发下一句：输入框那行也带 opus 的版本', async () => {
  const { page } = await firstRun({ CLAUDE_CONFIG_DIR: claudeDir(), FAKE_CLAUDE_REPORT_MODEL: 'claude-fable-5-2' })
  await optionsHave(page, { fable: 'fable（claude-fable-5-2）' })
  await select(page).selectOption('fable')
  await brain(page).click()
  await page.getByLabel('输入框').fill('你好')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say').last()).toHaveText('收到：你好')
  await expect(brain(page)).toContainText('Claude Code · fable（claude-fable-5-2）')
  await openPanel(page)
  await select(page).selectOption('opus')
  await expect(brain(page)).toContainText('Claude Code · opus（claude-opus-5-5）')
})
