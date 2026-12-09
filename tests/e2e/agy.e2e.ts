import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { confirmBrainSwitch, launch, type Launched } from './helpers'

// 用例 U1～U4、U9（任务材料 cd-antigravity/计划.md）：在窗口里把演练员工换成 Antigravity，选模型和思考等级、对话、确认卡；没登录时说清怎么登。
// 大脑是照 agy acp 格式说话的假程序（tests/fakes/fake-agy.mjs）。

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

const BRAIN_UP = { timeout: 30_000 }
const menu = (page: Page) => page.getByRole('button', { name: '大脑', exact: true })
const panel = (page: Page) => page.getByRole('dialog', { name: '大脑详情' })
const agyLog = (l: Launched) => l.fake.read().filter((x) => x.脑 === 'agy')

async function say(page: Page, text: string) {
  if (await panel(page).isVisible()) await menu(page).click()
  await page.getByLabel('输入框').fill(text)
  await page.getByLabel('输入框').press('Enter')
}

async function toAgy(page: Page) {
  await page.getByRole('button', { name: '建演练员工' }).click()
  await expect(menu(page)).toHaveAttribute('data-bill', '订阅', BRAIN_UP)
  await menu(page).click()
  await expect(panel(page).getByRole('group', { name: '用哪个大脑' }).getByRole('button')).toHaveCount(4)
  await panel(page).getByRole('button', { name: '换成 Antigravity' }).click()
  await confirmBrainSwitch(page)
  await expect(menu(page)).toContainText('Antigravity', BRAIN_UP)
}

const values = (page: Page, label: string) =>
  panel(page).getByLabel(label, { exact: true }).locator('option').evaluateAll((nodes) => nodes.map((n) => (n as HTMLOptionElement).value))

test('AG1 换成 Antigravity：模型、思考等级列 agy 报的；说明写走 Google 账号额度；选了下一句生效；主对话建文件不弹确认卡、直接建好', async () => {
  L = await launch()
  const { page } = L
  await toAgy(page)
  await expect(menu(page)).toHaveAttribute('data-bill', '账号额度', BRAIN_UP)
  await menu(page).click()
  await expect(panel(page)).toContainText('走你的 Google 账号额度（Antigravity Starter Quota）')
  await expect.poll(() => values(page, '模型'), BRAIN_UP).toEqual(['', 'gemini-4-hydrogen'])
  expect(await values(page, '思考等级')).toEqual(['', 'low', 'medium', 'high', 'xhigh'])
  // 详情里的权限说明跟主对话的实际情况一致：全开，不再写「改文件、跑命令先问你」
  await panel(page).locator('summary').click()
  await expect(panel(page).locator('.kv')).toContainText('全开（什么事要先问你，看它自己的说明和插件）')
  await expect(panel(page).locator('.kv')).not.toContainText('改文件、跑命令先问你')
  await panel(page).getByLabel('思考等级', { exact: true }).selectOption('low')
  await say(page, '你好')
  await expect(page.locator('.say').last()).toHaveText('收到：你好', BRAIN_UP)
  expect(agyLog(L).filter((x) => x.类 === '一轮').at(-1)).toMatchObject({ 思考: 'low' })
  // 员工自己的文件夹用官方 --add-dir 加进它的工作区（读说明、方法不用每次弹卡）；主对话也带官方的全开参数
  const args = agyLog(L).filter((x) => x.类 === '环境').at(-1)!.参数 as string[]
  expect(args.slice(0, 2)).toEqual(['acp', '--add-dir'])
  expect(fs.realpathSync(args[2]!)).toBe(fs.realpathSync(path.join(L.root, '员工', '演练员工')))
  expect(args).toContain('--dangerously-skip-permissions')
  await say(page, '建文件')
  await expect(page.locator('.say').last()).toHaveText('建好了。', BRAIN_UP)
  expect(page.locator('.card-ask')).toHaveCount(0)
  expect(fs.readFileSync(path.join(L.fake.mark, 'hello.txt'), 'utf8')).toBe('hi')
})

test('AG2 没登录：点换成 Antigravity 不换，面板写清怎么登', async () => {
  L = await launch({ env: { FAKE_AGY_NO_LOGIN: '1' } })
  const { page } = L
  await page.getByRole('button', { name: '建演练员工' }).click()
  await expect(menu(page)).toHaveAttribute('data-bill', '订阅', BRAIN_UP)
  await menu(page).click()
  await panel(page).getByRole('button', { name: '换成 Antigravity' }).click()
  await expect(panel(page)).toContainText('Antigravity 没登录：在终端里运行一次 agy，用 Google 账号登录，好了再换', BRAIN_UP)
  await expect(menu(page)).toContainText('Codex')
})

test('AG3 存的模型不在 agy 这次报的列表里（下架了）：这一句照它的默认发，对话里说一声，面板标已下架', async () => {
  L = await launch()
  const { page, root } = L
  await toAgy(page)
  fs.writeFileSync(path.join(root, '员工', '演练员工', '大脑设置.json'), JSON.stringify({ agy: { 模型: 'gemini-3-old' } }))
  await say(page, '你好')
  await expect(page.getByText('已选的模型 gemini-3-old 已下架，这一句先用 Antigravity 自己的默认模型').last()).toBeVisible(BRAIN_UP)
  await expect.poll(() => agyLog(L!).filter((x) => x.类 === '一轮').length, BRAIN_UP).toBe(1)
  await menu(page).click()
  await expect(panel(page)).toContainText('这个模型已下架，下一句起先用 Antigravity 自己的默认模型。')
  await expect(panel(page).getByRole('combobox', { name: '模型' }).locator('option[value="gemini-3-old"]')).toHaveText('gemini-3-old（已下架）')
})

test('AG4 换过去时开会话出错（不是要登录）：不换，留在原来的大脑，面板照实说', async () => {
  L = await launch({ env: { FAKE_AGY_NEW_ERROR: '1' } })
  const { page } = L
  await page.getByRole('button', { name: '建演练员工' }).click()
  await expect(menu(page)).toHaveAttribute('data-bill', '订阅', BRAIN_UP)
  await menu(page).click()
  await panel(page).getByRole('button', { name: '换成 Antigravity' }).click()
  await expect(panel(page)).toContainText('Antigravity 开会话没成，没换：internal error: backend unavailable，请稍后再试', BRAIN_UP)
  await expect(menu(page)).toContainText('Codex')
})
