import fs from 'node:fs'
import { expect, test } from '@playwright/test'
import { confirmBrainSwitch, launch, type Launched } from './helpers'

// 0.4 第一件：窗口上接 Claude Code（假程序，照它的格式说话）

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

test('W11 演练员工换成 Claude Code：标签写订阅；说话；越界弹卡写清命令，拒绝不执行；选择题原样问', async () => {
  L = await launch()
  const { page } = L
  await page.getByRole('button', { name: '建演练员工' }).click()
  await page.getByRole('button', { name: '大脑' }).click()
  await page.getByRole('button', { name: '换成 Claude Code' }).click()
  await confirmBrainSwitch(page)
  await expect(page.getByRole('button', { name: '大脑' })).toContainText('Claude Code')
  await expect(page.getByRole('button', { name: '大脑' })).toHaveAttribute('data-bill', '订阅')
  const say = async (t: string) => {
    await page.getByLabel('输入框').fill(t)
    await page.getByLabel('输入框').press('Enter')
  }
  await say('你好')
  await expect(page.locator('.say').last()).toHaveText('收到：你好')
  await say('越界')
  const card = page.locator('.card-ask').last()
  await expect(card).toContainText('touch')
  await expect(card).toContainText('在工作目录以外建一个文件')
  await expect(card).not.toContainText('以后')
  await card.getByRole('button', { name: '拒绝', exact: true }).click()
  await expect(page.locator('.say').last()).toHaveText('没建。')
  expect(fs.readdirSync(L.fake.mark)).toEqual([])
  await say('拦下没看懂')
  await expect(card).toContainText('为什么问你：Claude 没能看懂整条命令')
  await expect(card).toContainText('它说要做的事：改小毛病')
  await card.getByRole('button', { name: '允许这一次', exact: true }).click()
  await expect(page.locator('.say').last()).toHaveText('好。')
  // 最窄窗口、超长路径和理由：不裁掉右边，能看到最后一句，两个按钮都在
  await L.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(904, 560))
  await say('拦下长的')
  await expect(card).toContainText('LAST-WARNING')
  const why = card.locator('.why')
  expect(await why.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0)
  await why.evaluate((e) => e.scrollTo(0, e.scrollHeight))
  expect(await why.evaluate((e) => e.scrollHeight - e.clientHeight - e.scrollTop)).toBeLessThanOrEqual(1)
  await expect(card.getByRole('button', { name: '允许这一次', exact: true })).toBeInViewport()
  await card.getByRole('button', { name: '拒绝', exact: true }).click()
  await expect(page.locator('.say').last()).toHaveText('好。')
  await say('选择')
  const q = page.locator('.ask-card')
  await expect(q).toContainText('要哪种颜色？')
  await expect(q).toContainText('安静') // 选项的说明在下面一行
  await q.getByRole('radio', { name: /蓝色/ }).click()
  await page.locator('.ask-go').click()
  await expect(page.locator('.say').last()).toHaveText('你选了蓝色')
})

test('W14 能选几个的题：选两个一起发；自己打字打到和选项同名也不会被清空', async () => {
  L = await launch()
  const { page } = L
  await page.getByRole('button', { name: '建演练员工' }).click()
  await page.getByRole('button', { name: '大脑' }).click()
  await page.getByRole('button', { name: '换成 Claude Code' }).click()
  await confirmBrainSwitch(page)
  await expect(page.getByRole('button', { name: '大脑' })).toContainText('Claude Code')
  await expect(page.getByRole('button', { name: '大脑' })).toHaveAttribute('data-bill', '订阅')
  await page.getByLabel('输入框').fill('选择')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.ask-card')).toBeVisible()
  const box = page.getByLabel('输入框')
  await box.pressSequentially('红色, 蓝色')
  await expect(box).toHaveValue('红色, 蓝色')
  await box.press('Enter')
  await expect(page.locator('.say').last()).toHaveText('你选了红色, 蓝色')
  await box.fill('多选一下')
  await box.press('Enter')
  await page.locator('.ask-card').getByRole('checkbox', { name: /蓝色/ }).click()
  await page.locator('.ask-card').getByRole('checkbox', { name: /红色/ }).click()
  await page.locator('.ask-go').click()
  await expect(page.locator('.say').last()).toHaveText('你选了红色、蓝色')
})

test('W15 员工.json 只给 Codex 写了 SHIPWRIGHT_HOME：从设了它的环境打开 Crewdeck，起 Claude Code 时不带它', async () => {
  const path = await import('node:path')
  const { REPO, tmp } = await import('./helpers')
  const root = tmp('root')
  const dir = path.join(root, '员工', '研发')
  fs.cpSync(path.join(REPO, 'templates', '空白员工'), dir, { recursive: true })
  fs.mkdirSync(path.join(root, '项目'), { recursive: true })
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, '员工.json'), 'utf8'))
  fs.writeFileSync(
    path.join(dir, '员工.json'),
    JSON.stringify({ ...cfg, 名字: '研发员工', 主脑: 'claude', 能换成: ['codex'], 工作目录: '{根}/项目', 环境变量: { codex: { SHIPWRIGHT_HOME: '~/.shipwright-codex' } } })
  )
  L = await launch({ root, env: { SHIPWRIGHT_HOME: '/from/terminal' } })
  const { page } = L
  await page.getByRole('button', { name: '看一眼', exact: true }).click()
  await page.getByRole('button', { name: '用这些' }).click()
  await page.getByLabel('输入框').fill('你好')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say').last()).toHaveText('收到：你好')
  const start = L.fake.read().find((l) => l.类 === '起')!
  expect(start.环境 as string[]).not.toContain('SHIPWRIGHT_HOME')
})

test('W17 照模板填的新员工、预先放了你的记忆、主脑 Claude Code：过目后第一句就能发（不当成搬来的）', async () => {
  const path = await import('node:path')
  const { REPO, tmp } = await import('./helpers')
  const root = tmp('root')
  const dir = path.join(root, '员工', '研发')
  fs.cpSync(path.join(REPO, 'templates', '空白员工'), dir, { recursive: true })
  fs.mkdirSync(path.join(root, '项目'), { recursive: true })
  for (let i = 0; i < 3; i++) fs.writeFileSync(path.join(dir, '记忆', `2026112${i}-000000-记忆${i}.md`), `第 ${i} 条`)
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, '员工.json'), 'utf8'))
  fs.writeFileSync(path.join(dir, '员工.json'), JSON.stringify({ ...cfg, 名字: '研发员工', 主脑: 'claude', 能换成: ['codex'], 工作目录: '{根}/项目' }))
  L = await launch({ root })
  const { page } = L
  await page.getByRole('button', { name: '看一眼', exact: true }).click()
  await page.getByRole('button', { name: '用这些' }).click()
  await page.getByLabel('输入框').fill('你好')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say').last()).toHaveText('收到：你好')
  await expect(page.getByText('这个员工是搬来的')).toHaveCount(0)
})
