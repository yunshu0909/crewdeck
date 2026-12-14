import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, launch, seedEmployee, tmp, type Launched } from './helpers'

// 0.8.4：点正文里的文件链接，md/txt/json/log 在窗口右边看（文件卡）

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

const T = (min: number) => new Date(Date.now() - min * 60000).toISOString()

/** 两个员工：甲的对话里有一句带文件链接的话，乙是另一位。 */
async function setup(files: string[], extra: { more?: number; early?: boolean } = {}) {
  const root = tmp('root')
  const state = tmp('state')
  const links = files.map((f) => `[${path.basename(f)}](${f})`).join(' ')
  const lines: unknown[] = []
  const deliver = (n: number) => [{ 序号: n + 1, 时间: T(5), 类: '标记', 内容: '开始' }, { 序号: n + 2, 时间: T(5), 类: '员工', 内容: `做完了：${links}` }, { 序号: n + 3, 时间: T(5), 类: '标记', 内容: '结束' }]
  if (extra.early) lines.push(...deliver(0)) // 交付在最前面，后面还有很多话
  const n0 = lines.length
  for (let i = 0; i < (extra.more ?? 0); i++) lines.push({ 序号: n0 + i + 1, 时间: T(100 - i), 类: i % 2 ? '员工' : '你', 内容: `后面的第${i + 1}句` })
  if (!extra.early) lines.push(...deliver(lines.length))
  seedEmployee(root, '甲', config({ 名字: '甲员工', 工作目录: '{根}/项目' }), '我是甲员工。', lines)
  seedEmployee(root, '乙', config({ 名字: '乙员工', 工作目录: '{根}/项目' }), '我是乙员工。')
  fs.mkdirSync(path.join(root, '项目'), { recursive: true })
  acceptGuard({ root, state }, '甲')
  acceptGuard({ root, state }, '乙')
  const openLog = path.join(tmp('log'), 'opened.jsonl')
  L = await launch({ root, state, env: { CREWDECK_OPEN_LOG: openLog } })
  await L.page.locator('.row[data-emp="甲"]').click()
  return { ...L, openLog }
}
const card = (page: Launched['page']) => page.getByRole('complementary', { name: '文件卡' })
const open = (page: Launched['page'], file: string) =>
  page.locator(`.log .say a[href="${file}"]`).click()
const docs = () => {
  const d = tmp('docs')
  const w = (n: string, t: string) => (fs.writeFileSync(path.join(d, n), t), path.join(d, n))
  return { d, w }
}

test('C1 点正文链接：md 排好版、txt/log 原样、json 缩进；点另一张卡卡里换成那份', async () => {
  const { d, w } = docs()
  const md = w('计划.md', '# 大标题\n\n- 第一条\n- 第二条\n\n正文 **加粗**\n\n![封面](./a.png) ![](https://example.test/b.png)')
  const txt = w('笔记.txt', 'a\n  b')
  const js = w('数据.json', '{"a":1,"b":[1]}')
  const { page } = await setup([md, txt, js])
  await expect(page.locator('.card.deliver')).toHaveCount(0)
  await open(page, md)
  const c = card(page)
  await expect(c).toBeVisible()
  await expect(c).toContainText('计划.md')
  await expect(c.locator('.fc-body h3')).toHaveText('大标题')
  await expect(c.locator('.fc-body li')).toHaveCount(2)
  await expect(c.locator('.fc-body strong')).toHaveText('加粗')
  await expect(c.locator('.fc-body')).toContainText('图：封面')
  await expect(c.locator('.fc-body')).toContainText('图：b.png')
  await expect(c.locator('.fc-body a')).toHaveCount(0) // 图不成链接
  await open(page, txt) // 点另一张卡：卡里换成那份
  await expect(c).toContainText('笔记.txt')
  await expect(c.locator('.fc-body pre')).toHaveText('a\n  b')
  await open(page, js)
  await expect(c.locator('.fc-body pre')).toHaveText('{\n  "a": 1,\n  "b": [\n    1\n  ]\n}')
  expect(fs.existsSync(d)).toBe(true)
})

test('C1b .html 交给系统默认程序，不进卡也不开查看窗口；开着的卡不被顶掉', async () => {
  const { w } = docs()
  const md = w('计划.md', '# 计划')
  const html = w('页.html', '<h1>页</h1>')
  const { page, app, openLog } = await setup([md, html, html])
  await expect(page.locator('.card.deliver')).toHaveCount(1)
  await open(page, md)
  await expect(card(page)).toContainText('计划.md')
  await page.locator('.card.deliver').getByRole('button', { name: '打开 页.html' }).click()
  await expect.poll(() => (fs.existsSync(openLog) ? fs.readFileSync(openLog, 'utf8') : '')).toContain(html)
  await page.waitForTimeout(400)
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
  await expect(card(page)).toContainText('计划.md')
})

test('C2 和资料同一个位置：开卡收资料，开资料收卡', async () => {
  const { w } = docs()
  const md = w('a.md', '# 甲')
  const { page } = await setup([md])
  await page.locator('.top .pill').click() // 名字胶囊开资料
  const panel = page.getByRole('complementary', { name: '员工资料' })
  await expect(panel).toBeVisible()
  await open(page, md)
  await expect(card(page)).toBeVisible()
  await expect(panel).toHaveCount(0)
  await page.keyboard.press('Meta+i')
  await expect(panel).toBeVisible()
  await expect(card(page)).toHaveCount(0)
})

test('C3 关：关闭钮、Esc（先关盖上来的再关卡）、再点同一条链接；关后输入框里的草稿和对话滚动位置都在、光标回输入框', async () => {
  const { w } = docs()
  const md = w('a.md', '# 甲')
  const { page } = await setup([md], { more: 60 })
  const log = page.locator('.log')
  const input = page.getByLabel('输入框')
  await input.fill('还没发出去的话')
  await open(page, md)
  const c = card(page)
  await expect(c).toBeVisible()
  await log.evaluate((el) => (el.scrollTop = Math.floor(el.scrollHeight / 3)))
  const top = await log.evaluate((el) => el.scrollTop)
  expect(top).toBeGreaterThan(0)
  // 1 关闭钮
  await c.getByRole('button', { name: '关闭文件卡' }).click()
  await expect(c).toHaveCount(0)
  await expect(input).toHaveValue('还没发出去的话')
  await expect(input).toBeFocused()
  expect(await log.evaluate((el) => el.scrollTop)).toBe(top)
  // 2 Esc：盖上来的（找员工）先关，卡还在；再按才关卡
  await open(page, md)
  await page.keyboard.press('Meta+k')
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(c).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(c).toHaveCount(0)
  await expect(input).toHaveValue('还没发出去的话')
  // 3 再点同一条链接：关
  await open(page, md)
  await expect(c).toBeVisible()
  await open(page, md)
  await expect(c).toHaveCount(0)
})

test('C4 切员工关掉卡；切回来也不留', async () => {
  const { w } = docs()
  const md = w('a.md', '# 甲')
  const { page } = await setup([md])
  await open(page, md)
  await expect(card(page)).toBeVisible()
  await page.locator('.row[data-emp="乙"]').click()
  await expect(card(page)).toHaveCount(0)
  await page.locator('.row[data-emp="甲"]').click()
  await expect(card(page)).toHaveCount(0)
})

test('C5 一轮干完重读：改了就在卡顶写「刚更新」、阅读位置不动；没改不写；文件没了写「文件已不在」、旧内容留着', async () => {
  const { d, w } = docs()
  const body = Array.from({ length: 150 }, (_, i) => `第${i + 1}行`).join('\n\n')
  const md = w('长.md', `# 开头\n\n${body}`)
  const { page, app } = await setup([md])
  await open(page, md)
  const c = card(page)
  await expect(c.locator('.fc-fresh')).toHaveCount(0)
  const body_ = c.locator('.fc-body')
  await body_.evaluate((el) => (el.scrollTop = 600))
  const before = await body_.evaluate((el) => el.scrollTop)
  expect(before).toBeGreaterThan(300)
  // 一轮干完但文件没变：不写
  await page.getByLabel('输入框').fill('你好')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.log .say').last()).toHaveText('收到：你好')
  await expect(c.locator('.fc-fresh')).toHaveCount(0)
  // 文件改了，再来一轮
  fs.writeFileSync(md, `# 开头\n\n${body}\n\n新加的一行`)
  await page.getByLabel('输入框').fill('再来')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.log .say').last()).toHaveText('收到：再来')
  await expect(c.locator('.fc-fresh')).toHaveText(/^刚更新 \d{2}:\d{2}$/)
  await expect(c.locator('.fc-body')).toContainText('新加的一行')
  expect(await body_.evaluate((el) => el.scrollTop)).toBe(before)
  // 回到窗口时也重读
  fs.writeFileSync(md, `# 开头\n\n又改了`)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(c.locator('.fc-body')).toContainText('又改了')
  // 文件没了
  fs.rmSync(md)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(c.locator('.fc-gone')).toHaveText('文件已不在')
  await expect(c.locator('.fc-body')).toContainText('又改了')
  expect(fs.existsSync(d)).toBe(true)
  void app
})

test('C6 卡里 md 的链接：指到另一份 .md 就在卡里换过去，「← 返回」回上一份；网页链接交给浏览器；指到别的文件走原来的打开方式', async () => {
  const { d, w } = docs()
  fs.mkdirSync(path.join(d, 'sub'))
  const b = path.join(d, 'sub', 'b.md')
  fs.writeFileSync(b, '# 乙文\n\n[回甲](../a.md) [下一份](./c.md)')
  fs.writeFileSync(path.join(d, 'sub', 'c.md'), '# 丙文')
  fs.writeFileSync(path.join(d, 'sub', 'x.png'), 'png')
  const a = w('a.md', `# 甲文\n\n[去乙](sub/b.md) [网页](https://example.test/p) [图](sub/x.png) [没有的](sub/nope.md)`)
  const { page, openLog } = await setup([a])
  const opened = () => (fs.existsSync(openLog) ? fs.readFileSync(openLog, 'utf8') : '')
  await open(page, a)
  const c = card(page)
  await expect(c.getByRole('button', { name: '返回' })).toHaveCount(0)
  await c.getByRole('link', { name: '去乙' }).click()
  await expect(c).toContainText('b.md')
  await expect(c.locator('.fc-body h3')).toHaveText('乙文')
  await c.getByRole('link', { name: '下一份' }).click()
  await expect(c.locator('.fc-body h3')).toHaveText('丙文')
  await c.getByRole('button', { name: '返回' }).click()
  await expect(c.locator('.fc-body h3')).toHaveText('乙文')
  await c.getByRole('link', { name: '回甲' }).click()
  await expect(c.locator('.fc-body h3')).toHaveText('甲文')
  // 网页交给浏览器；图（不是可读文本）照原来的在访达里定位，用的是算好的绝对路径；指到不存在的 md：卡里写「文件已不在」，返回能回来
  await c.getByRole('link', { name: '网页' }).click()
  await expect.poll(opened).toContain('"目标":"https://example.test/p"')
  await c.getByRole('link', { name: '图' }).click()
  await expect.poll(opened).toContain(path.join(d, 'sub', 'x.png'))
  const n = opened().length
  await c.getByRole('link', { name: '没有的' }).click()
  await expect(c.locator('.fc-note')).toHaveText('文件已不在')
  expect(opened().length).toBe(n)
  await c.getByRole('button', { name: '返回' }).click()
  await expect(c.locator('.fc-body h3')).toHaveText('甲文')
  expect(fs.existsSync(b)).toBe(true)
})

test('C7 太大的文件：卡里写一句原因，不是空白卡；窄窗口（≤1200）卡盖在对话上', async () => {
  const { w } = docs()
  const big = w('大.md', 'a'.repeat(2 * 1024 * 1024 + 10))
  const { page, app } = await setup([big])
  await open(page, big)
  const c = card(page)
  await expect(c).toBeVisible()
  await expect(c.locator('.fc-note')).toContainText('2 MB')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1000, 700))
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(1100)
  expect(await c.evaluate((el) => getComputedStyle(el).position)).toBe('absolute')
})

test('C8 对话里记一笔「你打开了…（这一版指纹…）」；同一份同一版再读不重复记，改了才记新的', async () => {
  const { w } = docs()
  const md = w('a.md', '# 一')
  const { page } = await setup([md])
  await open(page, md)
  await expect(page.getByText(/你打开了 .*a\.md（这一版指纹 [0-9a-f]{8}，文件改于 .+）/)).toHaveCount(1)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await page.waitForTimeout(500)
  await expect(page.getByText(/你打开了 .*a\.md（这一版指纹/)).toHaveCount(1)
  fs.writeFileSync(md, '# 二')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page.getByText(/你打开了 .*a\.md（这一版指纹/)).toHaveCount(2)
})

test('C8b 升级前存的是「员工＋文件」的旧指纹：重新打开内容没变的文件卡不再记一笔', async () => {
  const d = tmp('docs')
  const file = path.join(d, 'a.md')
  fs.writeFileSync(file, '# 一')
  const fp = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 8)
  const root = tmp('root')
  const state = tmp('state')
  // 旧版 Crewdeck 留下的状态：键只有员工和文件，值是这一版的指纹
  fs.mkdirSync(state, { recursive: true })
  fs.writeFileSync(path.join(state, '文件卡看过.json'), JSON.stringify({ [`甲\0${file}`]: fp }))
  seedEmployee(root, '甲', config({ 名字: '甲员工', 工作目录: '{根}/项目' }), '我是甲员工。', [
    { 序号: 1, 时间: T(6), 类: '你', 内容: '看文件' },
    { 序号: 2, 时间: T(5), 类: '标记', 内容: '开始' },
    { 序号: 3, 时间: T(5), 类: '员工', 内容: `做完了：[a.md](${file})` },
    { 序号: 4, 时间: T(5), 类: '标记', 内容: '结束' },
    { 序号: 5, 时间: T(5), 类: '标记', 内容: `你打开了 ${file}（这一版指纹 ${fp}）` }
  ])
  fs.mkdirSync(path.join(root, '项目'), { recursive: true })
  acceptGuard({ root, state }, '甲')
  L = await launch({ root, state })
  await L.page.locator('.row[data-emp="甲"]').click()
  const note = L.page.getByText(/你打开了 .*a\.md（这一版指纹/)
  await expect(note).toHaveCount(1)
  await open(L.page, file)
  await expect(card(L.page)).toContainText('a.md')
  await L.page.waitForTimeout(500)
  await expect(note).toHaveCount(1)
})

test('C9 从很早的一条链接点开：对话不被拽到底（滚动位置不丢），关了也还在', async () => {
  const { w } = docs()
  const md = w('a.md', '# 早')
  const { page } = await setup([md], { early: true, more: 80 })
  const log = page.locator('.log')
  await log.evaluate((el) => (el.scrollTop = 0))
  await page.waitForTimeout(300)
  await open(page, md)
  await expect(card(page)).toBeVisible()
  await expect(page.getByText(/你打开了 .*a\.md（这一版指纹/)).toHaveCount(1)
  await page.waitForTimeout(500)
  const gap = () => log.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)
  expect(await gap()).toBeGreaterThan(400)
  await card(page).getByRole('button', { name: '关闭文件卡' }).click()
  expect(await gap()).toBeGreaterThan(400)
})

test('C10 先点 A 再马上点 B：停在 B；点了又关，晚到的不会再开出来', async () => {
  const { w } = docs()
  const a = w('甲.md', '# 甲文')
  const b = w('乙.md', '# 乙文')
  const { page } = await setup([a, b])
  await open(page, a)
  await open(page, b)
  await expect(card(page)).toContainText('乙.md')
  await page.waitForTimeout(400)
  await expect(card(page).locator('.fc-body h3')).toHaveText('乙文')
  await card(page).getByRole('button', { name: '关闭文件卡' }).click()
  await page.waitForTimeout(400)
  await expect(card(page)).toHaveCount(0)
})

test('C11 点开后马上又点同一张来关：关了就不记「你打开了」新版（没摆上卡的版本不记）', async () => {
  const { w } = docs()
  const md = w('a.md', '版本一')
  const { page } = await setup([md])
  await open(page, md)
  await expect(page.getByText(/你打开了 .*a\.md（这一版指纹/)).toHaveCount(1)
  fs.writeFileSync(md, '版本二')
  await open(page, md) // 再点：关
  await expect(card(page)).toHaveCount(0)
  await page.waitForTimeout(500)
  await expect(page.getByText(/你打开了 .*a\.md（这一版指纹/)).toHaveCount(1)
})

test('C12 重开应用后同一份同一版不再重复记', async () => {
  const { w } = docs()
  const md = w('a.md', '# 一')
  const first = await setup([md])
  await open(first.page, md)
  await expect(first.page.getByText(/你打开了 .*a\.md（这一版指纹/)).toHaveCount(1)
  const { root, state } = first
  await first.app.close()
  L = await launch({ root, state })
  await L.page.locator('.row[data-emp="甲"]').click()
  await open(L.page, md)
  await expect(card(L.page)).toBeVisible()
  await L.page.waitForTimeout(600)
  await expect(L.page.getByText(/你打开了 .*a\.md（这一版指纹/)).toHaveCount(1)
})

test('C13 文件不在了：点正文链接写「文件已不在」，再点同一张能关；卡里 md 里的图带 % 的名字、代码块里的图语法都不坏', async () => {
  const { d, w } = docs()
  const md = w('图.md', '![](进度100%.png)\n\n```\n![封面](photo.png)\n```\n\n![带括号](a(1).png) 后面的字')
  const gone = path.join(d, '早没了.md')
  const { page } = await setup([md, gone])
  await open(page, gone)
  await expect(card(page)).toContainText('文件已不在')
  await open(page, gone)
  await expect(card(page)).toHaveCount(0)
  await open(page, md)
  const body = card(page).locator('.fc-body')
  await expect(body).toContainText('图：进度100%.png')
  await expect(body).toContainText('![封面](photo.png)') // 代码块原样
  await expect(body).toContainText('图：带括号')
  await expect(body).toContainText('后面的字')
  await expect(card(page).getByRole('button', { name: '关闭文件卡' })).toBeVisible()
})

test('C14 弹层（找员工）打开时，键盘够不到下面的文件卡', async () => {
  const { w } = docs()
  const md = w('a.md', '[网页](https://example.test/x)')
  const { page } = await setup([md])
  await open(page, md)
  await page.keyboard.press('Meta+k')
  await expect(page.getByRole('dialog', { name: '找员工' })).toBeVisible()
  expect(await card(page).evaluate((el) => !!el.closest('[inert]'))).toBe(true)
})

test('C15 刷新时上面的内容变长，阅读位置也不动；token 名字的设计稿能看；超长 md 照常排版、链接能点、窗口还能关', async () => {
  const { w } = docs()
  const para = (n: number) => Array.from({ length: n }, (_, i) => `第${i + 1}段`).join('\n\n')
  const md = w('长.md', `# 头\n\n${para(160)}`)
  const tok = w('design-tokens.json', '{"space":4}')
  const huge = w('超长.md', '[PASS] check ok\n'.repeat(20000) + '\n[终点](end.md)\n')
  const { page } = await setup([md, tok, huge])
  await open(page, md)
  const c = card(page)
  const sc = c.locator('.fc-body')
  await sc.evaluate((el) => (el.scrollTop = 900))
  const before = await sc.evaluate((el) => el.scrollTop)
  fs.writeFileSync(md, `# 头\n\n${'新加的开头一段\n\n'.repeat(20)}${para(160)}`)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(c.locator('.fc-fresh')).toBeVisible()
  expect(await sc.evaluate((el) => el.scrollTop)).toBe(before)
  await open(page, tok)
  await expect(c.locator('.fc-body pre')).toContainText('"space": 4')
  await open(page, huge)
  await expect(c.getByRole('link', { name: '终点' })).toBeVisible() // 超长也照常排版、链接能点
  await c.getByRole('button', { name: '关闭文件卡' }).click()
  await expect(c).toHaveCount(0)
})

test('C16 文件名带 # 的交付被挪走后刷新：写「文件已不在」，不会换成名字相近的另一份', async () => {
  const { d, w } = docs()
  fs.writeFileSync(path.join(d, 'report.md'), '# 第一版')
  const two = w('report.md#2.md', '# 第二版')
  const { page } = await setup([two])
  await open(page, two)
  await expect(card(page).locator('.fc-body h3')).toHaveText('第二版')
  fs.rmSync(two)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(card(page).locator('.fc-gone')).toHaveText('文件已不在')
  await expect(card(page).locator('.fc-body h3')).toHaveText('第二版')
  await expect(page.getByText(/你打开了 .*report\.md（/)).toHaveCount(0)
})

test('C17 内容没变、只是改了修改时间：重启后再打开也不重复记', async () => {
  const { w } = docs()
  const md = w('a.md', '# 一')
  const first = await setup([md])
  await open(first.page, md)
  await expect(first.page.getByText(/你打开了 .*a\.md（这一版指纹/)).toHaveCount(1)
  const { root, state } = first
  await first.app.close()
  const t = new Date(Date.now() + 60_000)
  fs.utimesSync(md, t, t)
  L = await launch({ root, state })
  await L.page.locator('.row[data-emp="甲"]').click()
  await open(L.page, md)
  await expect(card(L.page)).toBeVisible()
  await L.page.waitForTimeout(600)
  await expect(L.page.getByText(/你打开了 .*a\.md（这一版指纹/)).toHaveCount(1)
})
