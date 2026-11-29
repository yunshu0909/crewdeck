import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { FAKE_DSH, launch, type Launched } from './helpers'

// 0.2 第一件：主脑是 DeepSeek Harness 的员工，在窗口里对话、确认、拒绝。大脑是照 ACP 格式说话的假程序。

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

async function dshDemo(page: Page, root: string) {
  await page.getByRole('button', { name: '建演练员工' }).click()
  const f = path.join(root, '员工', '演练员工', '员工.json')
  const cfg = JSON.parse(fs.readFileSync(f, 'utf8'))
  cfg.主脑 = 'dsh'
  cfg.能换成 = ['codex']
  fs.writeFileSync(f, JSON.stringify(cfg, null, 2))
  await page.locator('.emp[data-emp="演练员工"]').click()
  await page.getByRole('button', { name: '看改了什么' }).click()
  await page.getByRole('button', { name: '用新的' }).click()
  await expect(page.getByLabel('输入框')).toBeEnabled()
}
async function say(page: Page, text: string) {
  await page.getByLabel('输入框').fill(text)
  await page.getByLabel('输入框').press('Enter')
}

test('S1 主脑是 DeepSeek Harness：标签写按量扣钱、程序和版本；对话；越界卡写清命令和要的权限，拒绝不执行', async () => {
  L = await launch()
  const { page, root } = L
  await dshDemo(page, root)
  await expect(page.getByRole('button', { name: '大脑' })).toContainText('DeepSeek Harness')
  await expect(page.getByRole('button', { name: '大脑' })).toHaveAttribute('data-bill', '按量扣钱')
  await page.getByRole('button', { name: '大脑' }).click()
  await expect(page.getByRole('dialog', { name: '大脑详情' })).toContainText(FAKE_DSH)
  await expect(page.getByRole('dialog', { name: '大脑详情' })).toContainText('0.0.0-fake-dsh')
  await page.getByRole('button', { name: '大脑' }).click()
  await say(page, '你好')
  await expect(page.locator('.say').last()).toHaveText('收到：你好')
  await say(page, '越界')
  const card = page.locator('.card-ask')
  await expect(card.locator('.cmd')).toContainText('touch')
  await expect(card).toContainText('另外要的权限：danger-full-access')
  await expect(card).toContainText('为什么：要在工作目录以外建一个文件')
  await card.getByRole('button', { name: '拒绝' }).click()
  await expect(page.locator('.say').last()).toHaveText('你拒绝了，没建。')
  expect(fs.readdirSync(L.fake.mark)).toEqual([])
  const turns = L.fake.read().filter((x) => x.类 === '一轮').map((x) => String(x.内容))
  expect(turns[0]).toContain('我是演练员工') // 员工说明放在第一句前面
  expect(turns[1]).toBe('越界')
})

test('S2 它给了「总是允许」也只回「这一次允许」；对不上的请求只能拒绝', async () => {
  L = await launch()
  const { page, root } = L
  await dshDemo(page, root)
  await say(page, '越界，总是')
  await page.locator('.card-ask').getByRole('button', { name: '允许这一次' }).click()
  await expect(page.locator('.say').last()).toHaveText('建好了。')
  expect(L.fake.read().filter((x) => x.类 === '回答').at(-1)!.内容).toEqual({ outcome: { outcome: 'selected', optionId: 'allow-once' } })
  await say(page, '看不清')
  await expect(page.locator('.card-ask')).toContainText('看不到要做什么')
  await expect(page.locator('.card-ask').getByRole('button', { name: '允许这一次' })).toHaveCount(0)
})
