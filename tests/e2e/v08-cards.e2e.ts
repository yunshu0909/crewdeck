import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, launch, REPO, seedEmployee, tmp, type Launched } from './helpers'

// 0.8 第 3 件：对话里的东西（计划 v08-cards 的 K1～K8）

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close()
  L = undefined
})

const T = (min: number) => new Date(Date.now() - min * 60000).toISOString()

async function setup(lines: unknown[] = [], opts: { chief?: boolean; root?: string; state?: string; accept?: boolean; env?: Record<string, string> } = {}) {
  const root = opts.root ?? tmp('root')
  const state = opts.state ?? tmp('state')
  if (!opts.root) {
    seedEmployee(root, '甲', config({ 名字: '甲员工', 工作目录: '{根}/项目' }), '我是甲员工。', lines)
    fs.mkdirSync(path.join(root, '项目'), { recursive: true })
    if (opts.accept !== false) acceptGuard({ root, state }, '甲')
  }
  const env = { ...(opts.chief ? { CREWDECK_CHIEF: '1' } : {}), ...(opts.env ?? {}) }
  L = await launch({ root, state, ...(Object.keys(env).length ? { env } : {}) })
  if (!opts.chief) await L.page.locator('.row[data-emp="甲"]').click()
  return { ...L, root, state }
}

test('K1 过程：干完一轮只剩一行按种类写的灰字（带用时），点开是进度 + 每一步，原始记录里有命令原文；干的时候是三个点 + 在干什么', async () => {
  const { page } = await setup([
    { 序号: 1, 时间: T(10), 类: '你', 内容: '跑一下测试' },
    { 序号: 2, 时间: T(10), 类: '标记', 内容: '开始' },
    { 序号: 3, 时间: T(9), 类: '过程', 内容: { 种类: '进度', 标题: '读了首页的代码' } },
    { 序号: 4, 时间: T(9), 类: '过程', 内容: { 种类: '命令', 标题: '/bin/zsh -lc "npm test"', 结果: '成功', 步骤号: 'a', 输出: '5 passed' } },
    { 序号: 5, 时间: T(8), 类: '过程', 内容: { 种类: '命令', 标题: '/bin/zsh -lc "git status"', 结果: '成功', 步骤号: 'b' } },
    { 序号: 6, 时间: T(7), 类: '员工', 内容: '做完了。' },
    { 序号: 7, 时间: T(7), 类: '标记', 内容: '结束' }
  ])
  const steps = page.locator('.steps')
  await expect(steps).toHaveCount(1)
  await expect(steps.locator('summary')).toHaveText('跑了 2 条命令 · 用了 3 分钟')
  await expect(steps.locator('summary')).not.toContainText('npm test')
  expect(await steps.evaluate((el) => (el as HTMLDetailsElement).open)).toBe(false)
  await steps.locator('summary').click()
  await expect(steps.locator('li')).toHaveText(['读了首页的代码', '跑命令 npm test', '跑命令 git status'])
  await steps.getByRole('button', { name: '看原始记录' }).click()
  const raw = page.getByRole('dialog', { name: '原始记录' })
  await expect(raw).toContainText('/bin/zsh -lc "npm test"')
  await expect(raw).toContainText('5 passed')
  await page.keyboard.press('Escape')
  await page.getByLabel('输入框').fill('长命令')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.typing')).toContainText('python3 review.py first x · 第 1 步')
  await expect(page.locator('.typing .dots i')).toHaveCount(3)
  await expect(page.locator('.say').last()).toHaveText('审完了。', { timeout: 20000 })
  await expect(page.locator('.typing')).toHaveCount(0)
  await expect(page.locator('.steps')).toHaveCount(2)
})

test('K2 交付卡：员工的话里有本机页面链接，下面一张卡，点「打开」交给系统默认程序', async () => {
  const dir = tmp('page')
  const file = path.join(dir, '验收页.html')
  fs.writeFileSync(file, '<h1>验收</h1>')
  const openLog = path.join(tmp('log'), 'opened.jsonl')
  const { page, app } = await setup([
    { 序号: 1, 时间: T(5), 类: '标记', 内容: '开始' },
    { 序号: 2, 时间: T(5), 类: '员工', 内容: `做完了，看[验收页](${file})。` },
    { 序号: 3, 时间: T(5), 类: '标记', 内容: '结束' }
  ], { env: { CREWDECK_OPEN_LOG: openLog } })
  const card = page.locator('.card.deliver')
  await expect(card).toHaveCount(1)
  await expect(card).toContainText('验收页')
  await expect(card).toContainText('验收页.html')
  await card.getByRole('button', { name: /打开/ }).click()
  await expect.poll(() => (fs.existsSync(openLog) ? fs.readFileSync(openLog, 'utf8') : '')).toContain(file)
  await page.waitForTimeout(400)
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
})

test('K2b 交付卡：只在本机页面旁显示访达按钮，文件移走有提示，放回后可用键盘再次定位', async () => {
  const name = '场景快测参考'.repeat(9) + ' A.html'
  const file = path.join(tmp('page'), name)
  fs.writeFileSync(file, '<h1>验收</h1>')
  const openLog = path.join(tmp('log'), 'opened.jsonl')
  const opened = () => fs.existsSync(openLog) ? fs.readFileSync(openLog, 'utf8').trim().split('\n').map(s => JSON.parse(s)) : []
  const web = 'https://example.test/page.html'
  const remote = 'file://other-host/page.html'
  const { page } = await setup([
    { 序号: 1, 时间: T(5), 类: '标记', 内容: '开始' },
    { 序号: 2, 时间: T(5), 类: '员工', 内容: `[页面](${pathToFileURL(file)}) [网页](${web}) [远程](${remote})` },
    { 序号: 3, 时间: T(5), 类: '标记', 内容: '结束' }
  ], { env: { CREWDECK_OPEN_LOG: openLog } })
  const card = page.locator('.card.deliver')
  await expect(page.getByRole('link', { name: '网页' })).toBeVisible()
  await expect(page.getByRole('button', { name: /^在访达中显示 / })).toHaveCount(1)
  const reveal = card.getByRole('button', { name: `在访达中显示 ${name}`, exact: true })
  const open = card.getByRole('button', { name: '打开 页面' })
  await expect(reveal).toHaveAttribute('title', '在访达中显示')
  await expect(reveal).toHaveCSS('width', '30px')
  await expect(reveal).toHaveCSS('height', '30px')
  const folder = (await reveal.boundingBox())!
  expect((await open.boundingBox())!.x - folder.x - folder.width).toBeCloseTo(4)
  await expect(card.getByText(name, { exact: true })).toHaveCSS('text-overflow', 'ellipsis')
  expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  const text = path.join(path.dirname(file), '普通文件.txt')
  fs.writeFileSync(text, '正文')
  const rejected = await page.evaluate(links => Promise.all(links.map(href => window.crewdeck.revealDelivery(href))), [web, remote, text])
  expect(rejected).toEqual([false, false, false])
  await reveal.click()
  const target = { 种类: '访达', 目标: file }
  await expect.poll(opened).toEqual([target])
  await page.keyboard.press('Tab')
  await expect(open).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(reveal).toBeFocused()
  await expect(reveal).toHaveCSS('outline-style', 'solid')

  fs.unlinkSync(file)
  await page.keyboard.press('Enter')
  const missing = card.getByText('找不到这个文件')
  await expect(missing).toBeVisible()
  const shownAt = Date.now()
  await expect(missing).toBeHidden({ timeout: 4500 })
  expect(Date.now() - shownAt).toBeGreaterThan(2500)
  expect(opened()).toEqual([target])
  fs.writeFileSync(file, '已恢复')
  await reveal.press('Space')
  await expect.poll(opened).toEqual([target, target])
  await expect(page.locator('.log')).not.toContainText('你打开了')
  await expect(missing).toBeHidden()
})

test('K3 往上翻：450 条先看到最后 200 条，滚到顶再出更早的，能翻到第 1 条', async () => {
  const lines = Array.from({ length: 450 }, (_, i) => ({ 序号: i + 1, 时间: T(500 - i), 类: i % 2 ? '员工' : '你', 内容: `第${i + 1}句` }))
  const { page } = await setup(lines)
  await expect(page.locator('.log')).toContainText('第450句')
  await expect(page.locator('.log')).not.toContainText('第250句')
  for (let k = 0; k < 4; k++) {
    await page.locator('.log').evaluate((el) => (el.scrollTop = 0))
    await page.waitForTimeout(400)
  }
  await expect(page.locator('.log').getByText('第1句', { exact: true })).toHaveCount(1)
  await expect(page.locator('.older')).toHaveCount(0)
})

test('K4 出错：红底块写原因和跑过几条命令，点「接着做」替你说那句；不是最后一轮的没有按钮', async () => {
  const { page } = await setup([
    { 序号: 1, 时间: T(30), 类: '你', 内容: '整理笔记' },
    { 序号: 2, 时间: T(30), 类: '标记', 内容: '开始' },
    { 序号: 3, 时间: T(30), 类: '标记', 内容: '这一轮没做成：旧的原因' },
    { 序号: 4, 时间: T(30), 类: '标记', 内容: '结束' },
    { 序号: 5, 时间: T(5), 类: '你', 内容: '再整理一次' },
    { 序号: 6, 时间: T(5), 类: '标记', 内容: '开始' },
    { 序号: 7, 时间: T(5), 类: '过程', 内容: { 种类: '命令', 标题: 'ls 笔记', 结果: '失败', 步骤号: 'a' } },
    { 序号: 8, 时间: T(5), 类: '标记', 内容: '这一轮没做成：找不到「笔记」文件夹' },
    { 序号: 9, 时间: T(5), 类: '标记', 内容: '结束' }
  ])
  const blocks = page.locator('.err')
  await expect(blocks).toHaveCount(2)
  await expect(blocks.last()).toContainText('出错停住了。')
  await expect(blocks.last()).toContainText('找不到「笔记」文件夹')
  await expect(blocks.last()).toContainText('跑过 1 条命令')
  await expect(blocks.last()).not.toContainText('没动你的东西')
  await expect(page.locator('.log').getByText('这一轮没做成')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '接着做' })).toHaveCount(1)
  await page.getByRole('button', { name: '接着做' }).click()
  await expect(page.locator('.me').last()).toHaveText('先看看刚才做到哪了、哪些已经做完，再接着做')
})

test('K5 招员工：侧栏没有草稿区、没有「+ 演练员工」；总管对话里有草稿卡，看一眼、入职后写「已入职」，重开还是', async () => {
  const root = tmp('root')
  const state = tmp('state')
  const dir = path.join(root, '总管的桌面', '草稿', '笔记员')
  fs.cpSync(path.join(REPO, 'templates', '空白员工'), dir, { recursive: true })
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, '员工.json'), 'utf8'))
  fs.writeFileSync(path.join(dir, '员工.json'), JSON.stringify({ ...cfg, 名字: '笔记员', 头衔: '每周整理笔记', 主脑: 'codex', 工作目录: '{根}/笔记员的桌面' }))
  fs.writeFileSync(path.join(dir, '我是谁.md'), '我是笔记员，每周帮老板整理笔记。')
  const s = await setup([], { chief: true, root, state })
  const { page } = s
  await expect(page.getByRole('navigation', { name: '草稿' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '+ 演练员工' })).toHaveCount(0)
  const hire = page.locator('.todo-row', { hasText: '入职' })
  await expect(hire).toContainText('笔记员')
  await hire.click()
  const card = page.locator('.draft-card')
  await expect(card).toContainText('笔记员')
  await expect(card).toContainText('每周整理笔记')
  await card.getByRole('button', { name: '看一眼' }).click()
  const peek = page.getByRole('dialog', { name: '看一眼' })
  await expect(peek).toContainText('每周帮老板整理笔记')
  await expect(peek).toContainText('没查出问题')
  await page.keyboard.press('Escape')
  await card.getByRole('button', { name: '入职' }).click()
  await expect(page.locator('.row[data-emp="笔记员"]')).toBeVisible()
  await expect(hire).toHaveCount(0)
  await expect(card).toContainText('已入职')
  await s.app.close()
  L = await launch({ root, state, env: { CREWDECK_CHIEF: '1' } })
  await L.page.locator('.chief').click()
  await expect(L.page.locator('.draft-card')).toContainText('已入职')
})

test('K6 设定被改了：对话里一张卡，看改了什么、用新的之后能发话', async () => {
  const s = await setup()
  fs.writeFileSync(path.join(s.root, '员工', '甲', '我是谁.md'), '在外面被改过')
  await s.page.locator('.row[data-emp="甲"]').click()
  await s.page.locator('.todo-row', { hasText: '看一眼' }).click()
  const card = s.page.getByRole('group', { name: '设定' })
  await expect(card).toContainText('它的设定在 Crewdeck 以外被改了（我是谁.md）')
  await expect(s.page.getByLabel('输入框')).toBeDisabled()
  await card.getByRole('button', { name: '看改了什么' }).click()
  await expect(card).toContainText('在外面被改过')
  await card.getByRole('button', { name: '用新的' }).click()
  await expect(card).toHaveCount(0)
  await expect(s.page.getByLabel('输入框')).toBeEnabled()
})

test('K7 它问你：选项按钮点一下答回去、变成我说的话；再问一次，在输入框里打字回车也答回这张卡', async () => {
  const { page, fake } = await setup()
  await page.getByLabel('输入框').fill('选择')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.choice')).toBeVisible()
  await expect(page.locator('.log')).toContainText('船帆用什么颜色？')
  await page.locator('.choice').getByRole('button', { name: '红色' }).click()
  await expect(page.locator('.me').last()).toHaveText('红色')
  await expect(page.locator('.say').last()).toContainText('红色')
  await page.getByLabel('输入框').fill('选择')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.choice')).toBeVisible()
  await page.getByLabel('输入框').fill('蓝色带白边')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say').last()).toContainText('蓝色带白边')
  expect(fake.read().filter((x) => x.类 === '一轮')).toHaveLength(2)
})

test('K8 大脑没登录：红底说清怎么办，输入框不能发', async () => {
  const root = tmp('root')
  const state = tmp('state')
  seedEmployee(root, '甲', config({ 名字: '甲员工', 工作目录: '{根}/项目' }), '我是甲员工。')
  fs.mkdirSync(path.join(root, '项目'), { recursive: true })
  acceptGuard({ root, state }, '甲')
  L = await launch({ root, state, env: { FAKE_CODEX_LOGGED_OUT: '1' } })
  await L.page.locator('.row[data-emp="甲"]').click()
  await expect(L.page.locator('.err')).toContainText('没登录')
  await expect(L.page.getByLabel('输入框')).toBeDisabled()
})

test('K9 首审后补的：只有进度没有步骤写「记了 N 句进度」；你拒绝了的命令不算跑过；一轮被切开也有红块和接着做', async () => {
  const lines: unknown[] = [
    { 序号: 1, 时间: T(20), 类: '标记', 内容: '开始' },
    { 序号: 2, 时间: T(20), 类: '过程', 内容: { 种类: '进度', 标题: '记下了老板的偏好' } },
    { 序号: 3, 时间: T(20), 类: '标记', 内容: '结束' },
    { 序号: 4, 时间: T(10), 类: '你', 内容: '删掉 build' },
    { 序号: 5, 时间: T(10), 类: '标记', 内容: '开始' },
    { 序号: 6, 时间: T(10), 类: '过程', 内容: { 种类: '命令', 标题: 'rm -rf build', 结果: '没做（你拒绝了或作废了）', 步骤号: 'a' } }
  ]
  for (let i = 0; i < 205; i++) lines.push({ 序号: 7 + i, 时间: T(9), 类: '员工', 内容: `第${i + 1}段` })
  lines.push({ 序号: 212, 时间: T(8), 类: '标记', 内容: '这一轮没做成：连接断了' }, { 序号: 213, 时间: T(8), 类: '标记', 内容: '结束' })
  const { page } = await setup(lines)
  await expect(page.locator('.err')).toContainText('连接断了')
  await expect(page.getByRole('button', { name: '接着做' })).toHaveCount(1)
  // 首屏只放最后 200 条：第一轮的进度和被拒绝的命令都还不在页面上
  const log = page.locator('.log')
  await expect(log.locator('.steps')).toHaveCount(0)
  // 滚到顶：自动加载更早的记录，不再点会消失的按钮
  await log.evaluate((el) => { el.scrollTop = el.scrollHeight })
  await log.evaluate((el) => { el.scrollTop = 0 })
  await expect(log.locator('.steps')).toHaveCount(1, { timeout: 10000 })
  await expect(page.locator('.steps')).toHaveCount(1)
  await expect(page.locator('.steps summary')).toContainText('跑了 1 条命令')
  await expect(page.locator('.err')).toHaveCount(1)
  await expect(page.locator('.err')).not.toContainText('跑过')
})
