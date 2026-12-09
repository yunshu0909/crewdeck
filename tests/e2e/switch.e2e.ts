import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { confirmBrainSwitch, REPO, launch, tmp, type Launched } from './helpers'

// 0.2 第二件：在窗口上换大脑、看交接要点、搬家后先只读。大脑都是假程序。

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})
// 设了 CREWDECK_SHOTS 就顺手截图（给验收说明用）
const shot = async (page: Page, name: string) => {
  if (process.env.CREWDECK_SHOTS) await page.screenshot({ path: path.join(process.env.CREWDECK_SHOTS, `${name}.png`) })
}
async function say(page: Page, text: string) {
  await page.getByLabel('输入框').fill(text)
  await page.getByLabel('输入框').press('Enter')
}

test('W1 W2 标签里换大脑：标签跟着变，下一句交给新大脑并带交接要点；档案里点开交接要点', async () => {
  L = await launch()
  const { page } = L
  await page.getByRole('button', { name: '建演练员工' }).click()
  await say(page, '暗号是蓝鲸')
  await expect(page.locator('.say').last()).toHaveText('收到：暗号是蓝鲸')
  await expect(page.getByText('这个员工是搬来的')).toHaveCount(0) // 刚建的不算搬来的
  await page.getByRole('button', { name: '大脑' }).click()
  await expect(page.getByRole('button', { name: '换成 Claude Code', exact: true })).toBeEnabled() // 0.4 接上了
  await shot(page, '换大脑-标签面板')
  await page.getByRole('button', { name: '换成 DeepSeek Harness' }).click()
  await expect(page.getByRole('button', { name: '大脑' })).toContainText('Codex')
  await expect(page.getByRole('button', { name: '确认切换', exact: true })).toBeDisabled()
  await shot(page, '换大脑-先选模型')
  await confirmBrainSwitch(page, 'deepseek-v4-pro')
  await expect(page.getByRole('button', { name: '大脑' })).toContainText('DeepSeek Harness')
  await expect(page.getByRole('button', { name: '大脑' })).toHaveAttribute('data-bill', '按量扣钱')
  await expect(page.locator('.handoff-card')).toContainText('换成了 DeepSeek Harness')
  await expect(page.locator('.handoff-card')).toContainText('交接 0 件活')
  await shot(page, '换大脑-交接卡')
  await say(page, '刚才的暗号是什么')
  await expect(page.locator('.say').last()).toHaveText('收到：刚才的暗号是什么')
  const turns = L.fake.read().filter((x) => x.类 === '一轮').map((x) => String(x.内容))
  expect(turns.at(-1)).toContain('交接要点')
  expect(turns.at(-1)).toContain('暗号是蓝鲸')
  await page.locator('.log').getByRole('button', { name: '查看交接要点' }).click()
  await expect(page.getByRole('dialog', { name: '交接要点' })).toContainText('Codex → DeepSeek Harness')
  await expect(page.getByRole('dialog', { name: '交接要点' })).not.toContainText('{员工文件夹}')
  await shot(page, '换大脑-档案里的交接要点')
})

test('W3 搬家：只带员工文件夹到干净的地方，过目后照全开干活、带着交接，没有「先只读」横条', async () => {
  const first = await launch()
  await first.page.getByRole('button', { name: '建演练员工' }).click()
  await say(first.page, '暗号是蓝鲸')
  await expect(first.page.locator('.say').last()).toHaveText('收到：暗号是蓝鲸')
  const from = path.join(first.root, '员工', '演练员工')
  await first.app.close()

  const root = tmp('root')
  fs.mkdirSync(path.join(root, '员工'), { recursive: true })
  fs.cpSync(from, path.join(root, '员工', '演练员工'), { recursive: true })
  fs.cpSync(path.join(first.root, '演练项目'), path.join(root, '演练项目'), { recursive: true })
  L = await launch({ root })
  const { page } = L
  await page.getByRole('button', { name: '看一眼', exact: true }).click()
  await page.getByRole('button', { name: '用这些' }).click()
  await say(page, '还记得吗')
  await expect(page.locator('.say').last()).toHaveText('收到：还记得吗')
  await expect(page.getByText('这个员工是搬来的')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '恢复原样权限' })).toHaveCount(0)
  const start = L.fake.read().find((x) => x.类 === '开会话')!.参数 as { sandbox?: string; developerInstructions: string }
  expect(start.sandbox).toBe('danger-full-access')
  expect(start.developerInstructions).toContain('暗号是蓝鲸')
})

test('W4 历史确认卡也写着在哪跑（拒绝后、重开后）', async () => {
  L = await launch()
  await L.page.getByRole('button', { name: '建演练员工' }).click()
  await say(L.page, '越界')
  await L.page.getByRole('button', { name: '拒绝', exact: true }).click()
  await expect(L.page.locator('[data-card-done]').first()).toContainText('（在 /演练项目）')
  const { root, state } = L
  await L.app.close()
  L = await launch({ root, state })
  await expect(L.page.locator('[data-card-done]').first()).toContainText('（在 /演练项目）')
})

test('W5 档案里照实列出全局共用、隔不开的（技能列出名字）', async () => {
  const fakeDir = tmp('fake')
  fs.mkdirSync(path.join(fakeDir, 'codex-home', 'skills', 'github-steward'), { recursive: true })
  fs.writeFileSync(path.join(fakeDir, 'codex-home', 'skills', 'github-steward', 'SKILL.md'), '---\nname: steward\ndescription: d\n---\n')
  L = await launch({ fakeDir })
  await L.page.getByRole('button', { name: '建演练员工' }).click()
  await L.page.locator('.pill').click()
  const box = L.page.getByLabel('全局共用、隔不开的')
  await expect(box).toContainText('Codex 的全局技能')
  await expect(box).toContainText('steward')
  await expect(box).toContainText('DeepSeek Harness 的凭据文件')
  await box.scrollIntoViewIfNeeded()
  await shot(L.page, '档案-全局共用')
})

test('W6 照模板加员工：拷一份空白员工、填好，不改代码就多一个员工，过目后能说话', async () => {
  const root = tmp('root')
  const dir = path.join(root, '员工', '新来的')
  fs.cpSync(path.join(REPO, 'templates', '空白员工'), dir, { recursive: true })
  fs.mkdirSync(path.join(root, '项目'), { recursive: true })
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, '员工.json'), 'utf8'))
  fs.writeFileSync(path.join(dir, '员工.json'), JSON.stringify({ ...cfg, 名字: '新来的员工', 头衔: '试一下', 工作目录: '{根}/项目' }))
  fs.writeFileSync(path.join(dir, '我是谁.md'), '我是新来的员工。')
  L = await launch({ root })
  await expect(L.page.getByText('新来的员工').first()).toBeVisible()
  await L.page.getByRole('button', { name: '看一眼', exact: true }).click()
  await L.page.getByRole('button', { name: '用这些' }).click()
  await say(L.page, '你好')
  await expect(L.page.locator('.say').last()).toHaveText('收到：你好')
  expect(fs.readdirSync(path.join(dir, '对话')).some((f) => f.endsWith('.jsonl'))).toBe(true)
})

test('W7 对话很长时弹的确认卡也完整显示、能点（不被压扁）', async () => {
  const root = tmp('root')
  L = await launch({ root })
  await L.page.getByRole('button', { name: '建演练员工' }).click()
  await say(L.page, '你好')
  await expect(L.page.locator('.say').last()).toHaveText('收到：你好')
  await L.app.close()
  const log = path.join(root, '员工', '演练员工', '对话', '0001.jsonl')
  let seq = JSON.parse(fs.readFileSync(log, 'utf8').trim().split('\n').at(-1)!).序号 as number
  const lines: string[] = []
  for (let i = 0; i < 120; i++) lines.push(JSON.stringify({ 序号: ++seq, 时间: new Date().toISOString(), 类: i % 2 ? '员工' : '你', 内容: `第 ${i} 句：${'很长的一段话。'.repeat(8)}` }))
  fs.appendFileSync(log, lines.join('\n') + '\n')
  L = await launch({ root, state: L.state })
  await say(L.page, '越界')
  const card = L.page.locator('.card-ask').last()
  await expect(card).toBeVisible()
  expect((await card.boundingBox())!.height).toBeGreaterThan(80)
  await card.getByRole('button', { name: '拒绝', exact: true }).click({ timeout: 5000 })
  await expect(L.page.locator('[data-card-done]').last()).toContainText('你拒绝了')
})

test('W9 员工的话按 Markdown 排版：加粗、列表、链接排出来，不露符号；点网页链接走浏览器口子；网页代码只当文字', async () => {
  const fakeDir = tmp('fake')
  const openLog = path.join(fakeDir, 'opened.jsonl')
  L = await launch({ fakeDir, env: { CREWDECK_OPEN_LOG: openLog } })
  await L.page.getByRole('button', { name: '建演练员工' }).click()
  await L.page.getByLabel('输入框').fill('**要紧的事** 看 [你的 fork](https://github.com/x/y) <img src=x onerror=alert(1)>')
  await L.page.getByLabel('输入框').press('Enter')
  const say = L.page.locator('.say').last()
  await expect(say).toContainText('收到：要紧的事 看 你的 fork')
  await expect(say.locator('strong')).toHaveText('要紧的事')
  await expect(say).not.toContainText('**')
  await expect(say.locator('img')).toHaveCount(0)
  await expect(say).toContainText('<img src=x onerror=alert(1)>')
  await say.getByRole('link', { name: '你的 fork' }).click()
  await expect.poll(() => (fs.existsSync(openLog) ? fs.readFileSync(openLog, 'utf8') : '')).toContain('"目标":"https://github.com/x/y"')
  expect(L.page.url()).toMatch(/^crewdeck:\/\/app\//) // 页面自己没跳走
  await shot(L.page, '排版-员工的话')
  // 本机文件（md/txt/json/log 现在在右边文件卡里看，这里用 pdf）：在访达里定位（记成「本机」），不存在的文件不理；javascript: 不理
  const local = path.join(fakeDir, '日报 2026.pdf')
  fs.writeFileSync(local, '# x')
  await L.page.getByLabel('输入框').fill(`[今天日报](<${local}>) [不在的](/nope/x.md) [坏的](javascript:alert(1))`)
  await L.page.getByLabel('输入框').press('Enter')
  const say2 = L.page.locator('.say').last()
  await expect(say2.getByRole('link', { name: '今天日报' })).toBeVisible()
  await say2.getByRole('link', { name: '今天日报' }).click()
  await say2.getByRole('link', { name: '不在的' }).click()
  await say2.getByRole('link', { name: '坏的' }).click()
  // 带行号的文件链接：去掉行号定位到文件
  await L.page.getByLabel('输入框').fill(`[看第 1 行](<${local}:1>)`)
  await L.page.getByLabel('输入框').press('Enter')
  await L.page.locator('.say').last().getByRole('link', { name: '看第 1 行' }).click()
  await expect.poll(() => fs.readFileSync(openLog, 'utf8')).toContain(JSON.stringify({ 种类: '本机', 目标: local }))
  await expect.poll(() => fs.readFileSync(openLog, 'utf8').trim().split('\n').length).toBe(3)
  const opened = fs.readFileSync(openLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { 目标: string })
  expect(opened.map((o) => o.目标)).toEqual(['https://github.com/x/y', local, local]) // 不在的、javascript: 都没打开；带行号的定位到文件
  expect(L.page.url()).toMatch(/^crewdeck:\/\/app\//)
})

test('W10 员工.json 写了头像：侧栏仍是色块加眼睛，不显示这张图（0.8.1）', async () => {
  const root = tmp('root')
  const dir = path.join(root, '员工', '有头像的')
  fs.cpSync(path.join(REPO, 'templates', '演练员工', '员工'), dir, { recursive: true })
  fs.mkdirSync(path.join(root, '项目'), { recursive: true })
  fs.writeFileSync(
    path.join(dir, '头像.png'),
    Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex')
  )
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, '员工.json'), 'utf8'))
  fs.writeFileSync(path.join(dir, '员工.json'), JSON.stringify({ ...cfg, 名字: '有头像的员工', 头像: '头像.png', 工作目录: '{根}/项目' }))
  L = await launch({ root })
  await expect(L.page.locator('.side .row .av svg')).toHaveCount(1)
  await expect(L.page.locator('.side img.av')).toHaveCount(0)
})

test('W12 一步跑得久（像送审）：窗口上写着已经跑了多久、最后一行输出', async () => {
  L = await launch()
  await L.page.getByRole('button', { name: '建演练员工' }).click()
  await say(L.page, '长命令')
  const running = L.page.locator('.typing')
  await expect(running).toContainText('review.py')
  await expect(running).toContainText(/已经 1\d 秒/, { timeout: 15000 })
  await expect(running).toContainText('codex 还在审')
  await expect(L.page.locator('.say').last()).toHaveText('审完了。', { timeout: 15000 })
})

test('W13 员工.json 写了要装的软件：档案里列出装没装', async () => {
  const root = tmp('root')
  const dir = path.join(root, '员工', '研发')
  fs.cpSync(path.join(REPO, 'templates', '空白员工'), dir, { recursive: true })
  fs.mkdirSync(path.join(root, '项目'), { recursive: true })
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, '员工.json'), 'utf8'))
  fs.writeFileSync(path.join(dir, '员工.json'), JSON.stringify({ ...cfg, 名字: '研发员工', 工作目录: '{根}/项目', 要装的软件: [{ 名字: 'Shipwright', 在哪: root }, { 名字: '没装的', 在哪: '/nope/x' }] }))
  L = await launch({ root })
  await L.page.getByRole('button', { name: '看一眼', exact: true }).click()
  await L.page.getByRole('button', { name: '用这些' }).click()
  await L.page.locator('.pill').click()
  const box = L.page.getByLabel('要装的软件')
  await expect(box).toContainText('Shipwright')
  await expect(box).toContainText('（装了）')
  await expect(box).toContainText('（没找到）')
})
