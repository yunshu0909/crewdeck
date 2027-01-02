import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { openClone } from '../../src/main/service'
import { BEFORE_FALLBACK, answerAsk, config, launch, seedEmployee, tmp, type Launched } from './helpers'

let run: Launched | undefined
test.afterEach(async () => {
  await run?.app.close()
  run = undefined
})

function setup(names = ['研发员工', '视频讲解员', '记录员']) {
  const root = tmp('sidebar')
  const state = tmp('state')
  for (const name of names) {
    seedEmployee(root, name, config({ 名字: name }), '我是' + name)
    acceptGuard({ root, state }, name)
  }
  return { root, state, env: {
    CREWDECK_TASKS: '1', CREWDECK_CHIEF: '1', CREWDECK_QUIT_ANSWER: '退出',
    CREWDECK_OPEN_LOG: path.join(state, '打开.jsonl')
  } }
}

function deliveries(root: string, who: string, titles: string[]) {
  const dir = path.join(root, '员工', who, '活')
  fs.mkdirSync(dir, { recursive: true })
  const 活 = titles.map((标题, i) => {
    const 验收页 = path.join(root, who + i + '.html')
    fs.writeFileSync(验收页, '<title>查看结果</title>')
    return {
      编号: i + 1, UUID: '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0'),
      标题, 交代: 标题, 方式: '只读', 状态: '做完', 子轮: 1, 已交给: 1, 顺序: i,
      结束: new Date(Date.now() - (i + 1) * 60_000).toISOString(), 验收页
    }
  })
  fs.writeFileSync(path.join(dir, '台账.json'), JSON.stringify({ 版本: 1, 已纠正: false, 内部已接: 0, 活 }))
  return 活
}

async function say(page: Page, who: string, text: string) {
  // 折叠钮跟在名字后面，可能正好在行中间：点名字选人（#104）
  await page.locator(`.row[data-emp="${who}"] .name`).click()
  await expect(page.locator('.pill')).toContainText(who)
  const input = page.getByLabel('输入框')
  await input.fill(text)
  await input.press('Enter')
}

async function capture(page: Page, name: string) {
  const out = process.env.SIDEBAR_EVIDENCE
  if (out) await page.screenshot({ path: path.join(out, name + '.png'), animations: 'disabled' })
}

test('侧栏三组、分身折叠、问题定位与答完即收', async () => {
  const place = setup()
  const clone = openClone(place, '研发员工')
  deliveries(place.root, '记录员', ['新版自动下载安装'])
  run = await launch(place)
  const { page } = run
  await expect(page.locator('.row')).toHaveCount(4)
  await page.clock.install()
  await capture(page, '打开窗口')
  await say(page, '视频讲解员', '选择')
  await expect(page.locator('.ask-card')).toBeVisible({ timeout: 20_000 })
  await say(page, '研发员工', '进度慢')
  await expect(page.locator('.typing')).toBeVisible()
  const side = page.locator('.side')
  await expect(side.locator('.pv')).toHaveCount(0)
  await expect(side.locator('.side-top button')).toHaveText('搜索⌘K') // #147：顶上只多这一个搜索框
  await expect(side.locator('.chief')).toHaveText('总管')
  await expect(side.locator('.side-foot')).not.toContainText('Crewdeck')
  await expect(side.locator('h2')).toHaveText(['等你的2', '在忙1', '待命2'])
  await expect(side.locator('.todo-kind')).toHaveText(['验收', '回答'])
  await expect(side.locator('.todo-row .av').first()).toHaveCSS('width', '28px')
  await expect(side.locator('.clone-row .av')).toHaveCSS('width', '22px')
  await expect(side.locator('.clone-row')).toHaveCSS('height', '30px')
  await expect(side.locator('.busy-meta')).toHaveText('刚开始')
  await capture(page, '主窗口')
  await page.clock.fastForward(59 * 60000)
  await expect(side.locator('.busy-meta')).toHaveText('59 分')
  await page.clock.fastForward(60000)
  await expect(side.locator('.busy-meta')).toHaveText('1 小时')
  await expect(side.locator('.busy-meta.long')).toHaveCount(0)
  await page.clock.fastForward(2 * 3600000)
  await expect(side.locator('.busy-meta.long')).toHaveText('3 小时')
  await capture(page, '超过两小时')
  const fold = side.getByRole('button', { name: '收起分身' })
  const nameBox = (await side.locator('[data-emp="研发员工"] .name').boundingBox())!
  expect((await fold.boundingBox())!.x).toBeGreaterThanOrEqual(nameBox.x + nameBox.width)
  await fold.click()
  await expect(side.locator('.clone-row')).toHaveCount(0)
  await side.getByRole('button', { name: '展开分身' }).click()
  await expect(side.locator('.clone-row')).toHaveAttribute('data-emp', clone)
  await side.locator('.todo-row', { hasText: '船帆用什么颜色' }).click()
  await expect(page.locator('.pill')).toHaveText('视频讲解员')
  await expect(page.locator('.ask-card')).toBeInViewport()
  await answerAsk(page, '白色')
  await expect(side.locator('.todo-kind')).toHaveText(['验收'])
  await page.locator('.row[data-emp="研发员工"] .name').click()
  await page.getByRole('button', { name: '停下' }).click()
  await expect(side.locator('h2')).toHaveText(['等你的1', '待命3'], BEFORE_FALLBACK)
})

test('打开一张只收这一张，重开仍记得，分身发话收起本人余下的验收', async () => {
  const place = setup()
  const clone = openClone(place, '研发员工')
  const pages = deliveries(place.root, '研发员工', ['较晚', '较早', '最早'])
  run = await launch(place)
  const { page } = run
  const rows = page.locator('.todo-row')
  await expect(rows.locator('.todo-what')).toHaveText(['最早', '较早', '较晚'])
  await rows.nth(1).click()
  await expect(page.locator('.pill')).toHaveText('研发员工')
  await expect(rows).toHaveCount(2)
  expect(fs.readFileSync(place.env.CREWDECK_OPEN_LOG, 'utf8')).toContain(pages[1]!.验收页)
  const tray = page.getByLabel('手上的活')
  await expect(tray.locator('.t-row', { hasText: '较早' }).locator('.st-tag')).toHaveText('做完')
  const first = tray.locator('.t-row', { hasText: '最早' })
  await expect(first.locator('.st-tag')).toHaveText('待验收')
  await first.getByRole('button', { name: '验收', exact: true }).click()
  await expect(first.locator('.st-tag')).toHaveText('做完')
  await expect(rows.locator('.todo-what')).toHaveText(['较晚'])
  await run.app.close()
  run = await launch(place)
  await expect(run.page.locator('.todo-what')).toHaveText(['较晚'])
  await run.page.locator(`[data-emp="${clone}"]`).click()
  await expect(run.page.locator('.pill')).toHaveText('研发员工 · 2')
  await run.page.getByLabel('输入框').fill('收到')
  await run.page.getByLabel('输入框').press('Enter')
  await expect(run.page.locator('.say').last()).toContainText('收到')
  await expect(run.page.locator('.todo-empty')).toHaveText('等你的没有')
  await run.app.close()
  run = await launch(place)
  await expect(run.page.locator('.row')).toHaveCount(4)
  await expect(run.page.locator('.todo-empty')).toBeVisible()
})

test('同一对话里侧栏和右侧进度面板互相同步，托盘只收看过的那一张', async () => {
  const place = setup(['研发员工'])
  const pages = deliveries(place.root, '研发员工', ['从侧栏开', '从面板开'])
  run = await launch(place)
  const { page } = run
  await page.locator('.row[data-emp="研发员工"]').click()
  await expect(page.locator('.pill')).toHaveText('研发员工')
  const tags = page.getByLabel('手上的活').locator('.st-tag')
  const pending = page.locator('.todo-what')
  await expect(tags).toHaveText(['待验收', '待验收'])
  await expect(pending).toHaveText(['从面板开', '从侧栏开'])
  await page.getByRole('button', { name: '从面板开，待验收，展开进度记录' }).click()
  const panel = page.getByRole('complementary', { name: '进度记录' })
  await expect(panel.getByRole('heading')).toHaveText('从面板开')
  await capture(page, '侧栏与右侧面板')
  await panel.getByRole('button', { name: /打开验收页/ }).click()
  await expect(pending).toHaveText(['从侧栏开'])
  await expect(tags).toHaveText(['待验收', '做完'])
  await page.locator('.todo-row').click()
  await expect(page.locator('.todo-empty')).toBeVisible()
  await expect(tags).toHaveText(['做完', '做完'])
  await capture(page, '两边打开后')
  const opened = fs.readFileSync(place.env.CREWDECK_OPEN_LOG, 'utf8').trim().split('\n').map(line => JSON.parse(line).目标)
  expect(opened).toEqual([pages[1]!.验收页, pages[0]!.验收页])
  const seen = JSON.parse(fs.readFileSync(path.join(place.state, '文件卡看过.json'), 'utf8'))
  expect(Object.keys(seen)).toHaveLength(2)
  expect(fs.existsSync(path.join(place.state, '侧栏已看.json'))).toBe(false)
})

test('窄窗口与长名单，长名字和长事名不会挤掉标签，深色可滚动', async () => {
  const name = '负责全部项目进度核对的研发员工'
  const place = setup([name, ...Array.from({ length: 30 }, (_, i) => '员工' + i)])
  const clone = openClone(place, name)
  deliveries(place.root, name, ['核对新版本的安装步骤和更新记录'.repeat(6)])
  run = await launch({ ...place, theme: 'dark' })
  const { page, app } = run
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(904, 640))
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('.row')).toHaveCount(32)
  await capture(page, '深色窄窗口')
  const row = page.locator('.todo-row')
  await expect(row.locator('.todo-kind')).toBeInViewport()
  expect(await row.locator('.todo-name').evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true)
  // 事名最多两行，多出来的截掉（#104）
  expect(await row.locator('.todo-what').evaluate(el =>
    el.scrollHeight > el.clientHeight && el.clientHeight <= 2 * parseFloat(getComputedStyle(el).lineHeight) + 1)).toBe(true)
  await page.clock.install()
  await say(page, name, '进度慢')
  const busy = page.locator(`.row[data-emp="${name}"] .busy-meta`)
  await expect(busy).toHaveText('刚开始', { useInnerText: true })
  await page.clock.fastForward(52 * 3600000)
  await expect(busy).toHaveText('2 天', { useInnerText: true })
  const suffix = page.locator(`[data-emp="${clone}"]`).getByText('· 2', { exact: true })
  await expect(suffix).toBeInViewport()
  // 悬停分身出「×」：让出位置，不盖住「· 2」；鼠标点过再移开，「×」收起
  const cloneRow = page.locator(`.clone-row[data-emp="${clone}"]`)
  await cloneRow.hover()
  const x = cloneRow.locator('xpath=following-sibling::button[contains(@class, "clone-x")]')
  await expect(x).toHaveCSS('opacity', '1')
  const tail = (await cloneRow.locator('.name-tail').boundingBox())!
  expect(tail.x + tail.width).toBeLessThanOrEqual((await x.boundingBox())!.x)
  await capture(page, '分身悬停')
  await cloneRow.click()
  await page.mouse.move(700, 300)
  await expect(x).toHaveCSS('opacity', '0')
  await page.locator('.row').last().scrollIntoViewIfNeeded()
  await expect(row).not.toBeInViewport()
})

test('从折叠钮按下、挪出一点在员工行上松手：不选这个员工，也不折叠', async () => {
  const place = setup()
  openClone(place, '研发员工')
  run = await launch(place)
  const { page } = run
  await page.locator('.row[data-emp="记录员"] .name').click()
  await expect(page.locator('.pill')).toContainText('记录员')
  const box = (await page.getByRole('button', { name: '收起分身' }).boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 1)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height + 1)
  await page.mouse.up()
  await expect(page.locator('.pill')).toContainText('记录员')
  await expect(page.locator('.clone-row')).toHaveCount(1)
  // 正常点员工行还是能选
  await page.locator('.row[data-emp="研发员工"] .name').click()
  await expect(page.locator('.pill')).toContainText('研发员工')
})

test('两组各拖一次，停手后合在一起仍按原位置排序，重启也一样', async () => {
  const place = setup(['甲', '乙', '丙', '丁'])
  run = await launch(place)
  const { page } = run
  const ids = () => page.locator('.list .row').evaluateAll(rows => rows.map(r => r.getAttribute('data-emp')!))
  await expect(page.locator('.row')).toHaveCount(4)
  const [a, b, c, d] = (await ids()) as [string, string, string, string]
  for (const who of [a, c]) {
    await say(page, who, '进度慢')
    await expect(page.locator('.typing')).toContainText('读了首页', { timeout: 15000 })
  }
  const move = async (label: string, expected: string[]) => {
    const rows = page.getByRole('region', { name: label }).locator('.row')
    const first = (await rows.first().boundingBox())!
    const last = (await rows.last().boundingBox())!
    await page.mouse.move(last.x + 50, last.y + 12)
    await page.mouse.down()
    await page.mouse.move(first.x + 50, first.y + 2, { steps: 8 })
    await page.mouse.up()
    await expect.poll(ids).toEqual(expected)
  }
  await move('在忙', [c, a, b, d])
  await move('待命', [c, a, d, b])
  for (const who of [a, c]) {
    await page.locator(`.row[data-emp="${who}"]`).click()
    await page.getByRole('button', { name: '停下' }).click()
    await expect(page.locator(`.row[data-emp="${who}"] .busy-meta`)).toHaveCount(0, BEFORE_FALLBACK)
  }
  await expect.poll(ids).toEqual([c, d, a, b])
  await run.app.close()
  run = await launch(place)
  await expect(run.page.locator('.row .name')).toHaveText([c, d, a, b])
})

test('选择题不用点选项，打字答完员工接话，侧栏不再显示旧题，重开也一样', async () => {
  const place = setup(['视频讲解员'])
  run = await launch(place)
  const { page } = run
  await say(page, '视频讲解员', '异步选择')
  await expect(page.locator('.todo-what')).toHaveText('船帆用哪种颜色？')
  await expect(page.getByRole('button', { name: '发送', exact: true })).toBeVisible()
  const input = page.getByLabel('输入框')
  await input.fill('都不要，用绿色')
  await input.press('Enter')
  await expect(page.locator('.say').last()).toHaveText('收到：都不要，用绿色')
  await expect(page.getByRole('button', { name: '发送', exact: true })).toBeVisible()
  await expect(page.locator('.todo-empty')).toHaveText('等你的没有')
  await capture(page, '打字答完')
  await run.app.close()
  run = await launch(place)
  await expect(run.page.locator('.row')).toHaveCount(1)
  await expect.poll(() => run!.page.evaluate(async () => (await window.crewdeck.sidebar('视频讲解员')).actions)).toEqual([])
  await expect(run.page.locator('.todo-empty')).toBeVisible()
})

test('文件卡里从别的对话看过的同版不再提醒，原路径内容更新后重新提醒', async () => {
  const place = setup()
  const [done] = deliveries(place.root, '研发员工', ['版本检查'])
  const file = done!.验收页
  const seen = path.join(place.state, '文件卡看过.json')
  const fingerprint = createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 8)
  fs.writeFileSync(seen, JSON.stringify({ [`记录员\0${file}\0${fingerprint}`]: fingerprint }))
  run = await launch(place)
  const { page } = run
  const read = () => page.evaluate(async () => (await window.crewdeck.sidebar('研发员工')).actions)
  await expect(page.locator('.row')).toHaveCount(3)
  expect(await read()).toEqual([])
  fs.appendFileSync(file, '新版')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page.locator('.todo-what')).toHaveText('版本检查')
  await page.locator('.todo-row').click()
  await expect(page.locator('.todo-empty')).toBeVisible()
  expect(await read()).toEqual([])
  const stored = JSON.parse(fs.readFileSync(seen, 'utf8'))
  const updated = createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 8)
  expect(stored).toEqual({
    [`记录员\0${file}\0${fingerprint}`]: fingerprint,
    [`研发员工\0${file}\0${updated}`]: updated
  })
  expect(fs.existsSync(path.join(place.state, '侧栏已看.json'))).toBe(false)
  fs.appendFileSync(file, '第三版')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page.locator('.todo-what')).toHaveText('版本检查')
  await page.evaluate(file => window.crewdeck.openLink(file, '记录员'), file)
  await expect(page.locator('.todo-empty')).toBeVisible()
})

test('旧验收网址和文件卡共用摘要，普通网页不记，重开后仍收起', async () => {
  const place = setup()
  const [done] = deliveries(place.root, '研发员工', ['网上验收'])
  const url = 'https://example.test/验收页.html'
  const file = path.join(place.root, '员工', '研发员工', '活', '台账.json')
  const book = JSON.parse(fs.readFileSync(file, 'utf8'))
  book.活 = [{ ...done, 验收页: undefined, 内容: '验收页：' + url }]
  fs.writeFileSync(file, JSON.stringify(book))
  run = await launch(place)
  const { page } = run
  await expect(page.locator('.todo-what')).toHaveText('网上验收')
  await page.evaluate(() => window.crewdeck.openLink('https://example.test/参考', '研发员工'))
  await page.locator('.todo-row').click()
  await expect(page.locator('.todo-empty')).toBeVisible()
  const seen = path.join(place.state, '文件卡看过.json')
  expect(JSON.parse(fs.readFileSync(seen, 'utf8'))).toEqual({
    ['验收网址:' + createHash('sha256').update(url).digest('hex')]: '1'
  })
  expect(fs.existsSync(path.join(place.state, '侧栏已看.json'))).toBe(false)
  await run.app.close()
  run = await launch(place)
  expect(await run.page.evaluate(async () => (await window.crewdeck.sidebar('研发员工')).actions)).toEqual([])
})

test('文件卡记录写不进，当前窗口仍能收起，不另写侧栏的页面记录', async () => {
  const place = setup()
  deliveries(place.root, '研发员工', ['看结果'])
  fs.mkdirSync(path.join(place.state, '文件卡看过.json'))
  run = await launch(place)
  await run.page.locator('.todo-row').click()
  await expect(run.page.locator('.todo-empty')).toBeVisible()
  expect(await run.page.evaluate(async () => (await window.crewdeck.sidebar('研发员工')).actions)).toEqual([])
  expect(fs.existsSync(path.join(place.state, '侧栏已看.json'))).toBe(false)
})

/** 看着 viewing 的时候，别人回了一句：等主进程记下它没看。 */
async function replyAway(page: Page, id: string, text = '你好') {
  await page.evaluate(([i, t]) => window.crewdeck.send(i!, t!), [id, text])
  await expect.poll(async () => (await page.evaluate(() => window.crewdeck.unseen())).名单).toContain(id)
}

test('等你的：回了话没看的一人一行、最新在上，超过 5 行收起；点哪行只清哪个会话，点分身展开本人；选中只亮名单', async () => {
  const place = setup(['甲', '乙', '丙', '丁', '戊', '研发员工'])
  const clone = openClone(place, '研发员工')
  run = await launch(place)
  const { page } = run
  const side = page.locator('.side')
  await expect(page.locator('.list .row')).toHaveCount(7)
  await page.clock.install()
  await page.locator('.row[data-emp="甲"] .name').click()
  await expect(page.locator('.pill')).toContainText('甲')
  for (const id of ['乙', '丙', '丁', '戊', '研发员工', clone, '总管']) await replyAway(page, id)
  const waits = side.locator('.wait-row')
  const ids = () => waits.evaluateAll(rows => rows.map(r => r.getAttribute('data-wait')))
  await expect(side.locator('h2').first()).toHaveText('等你的6')
  await expect.poll(ids).toEqual([clone, '研发员工', '戊', '丁', '丙'])
  await expect(side.locator('.wait-sep')).toHaveCount(0)
  // 名单不挂红数字、不因未读加粗；总管的未读只在顶上
  await expect(side.locator('.list .row .dot')).toHaveCount(0)
  await expect(side.locator('.row[data-emp="乙"] .name')).toHaveCSS('font-weight', '500')
  await expect(side.locator('.chief .dot')).toHaveText('1')
  await expect(waits.first().locator('.dot')).toHaveText('1')
  await expect(waits.first().locator('.wait-when')).toHaveText('刚刚')
  await page.clock.fastForward(5 * 60000)
  await expect(waits.first().locator('.wait-when')).toHaveText('5 分前')
  // 尺寸：行高 34、头像 24、文字左缘和下面名单的名字对齐
  await expect(waits.first()).toHaveCSS('height', '34px')
  await expect(waits.first().locator('.av')).toHaveCSS('width', '24px')
  const left = async (sel: string) => (await side.locator(sel).first().boundingBox())!.x
  expect(Math.abs(await left('.wait-row .name') - await left('.list .row .name'))).toBeLessThanOrEqual(1)
  // 展开其余 / 收起：只在这次窗口里记着
  const more = side.locator('.wait-more')
  await expect(more).toHaveText('展开其余 1 人')
  await more.click()
  await expect.poll(ids).toEqual([clone, '研发员工', '戊', '丁', '丙', '乙'])
  await expect(more).toHaveText('收起')
  await more.click()
  await expect(waits).toHaveCount(5)
  // 本人折叠着，点没看行里的分身：切到分身、展开本人；本人那行还在
  await side.getByRole('button', { name: '收起分身' }).click()
  await expect(side.locator('.clone-row')).toHaveCount(0)
  await side.locator(`.wait-row[data-wait="${clone}"]`).click()
  await expect(page.locator('.pill')).toContainText('研发员工 · 2')
  await expect(side.locator(`.clone-row[data-emp="${clone}"]`)).toHaveClass(/\bsel\b/)
  await expect.poll(ids).toEqual(['研发员工', '戊', '丁', '丙', '乙'])
  await expect(side.locator('h2').first()).toHaveText('等你的5')
  await expect(more).toHaveCount(0)
  // 选中只亮下面名单那一行
  await expect(side.locator('.sel')).toHaveCount(1)
  // 点本人：只清本人；点名单行、点总管行：各清各的
  await side.locator('.wait-row[data-wait="研发员工"]').click()
  await expect(page.locator('.pill')).toHaveText('研发员工')
  await expect.poll(ids).toEqual(['戊', '丁', '丙', '乙'])
  await side.locator('.row[data-emp="乙"] .name').click()
  await expect.poll(ids).toEqual(['戊', '丁', '丙'])
  await side.locator('.chief').click()
  await expect(side.locator('.chief .dot')).toHaveCount(0)
  await expect.poll(ids).toEqual(['戊', '丁', '丙'])
  await expect(side.locator('h2').first()).toHaveText('等你的3')
})

test('等你的：有白卡的会话不重复列，白卡在别处处理掉后出现在没看行；560 高窗口白卡 2 张加没看 5 行还看得见「在忙」', async () => {
  const place = setup(['研发员工', '视频讲解员', '记录员', '甲', '乙', '丙', '丁', '戊', '己'])
  deliveries(place.root, '研发员工', ['新版自动下载安装（#95）和更新记录、安装步骤的逐条核对说明'])
  run = await launch(place)
  const { page, app } = run
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1000, 560))
  const side = page.locator('.side')
  await say(page, '视频讲解员', '异步选择')
  await expect(side.locator('.todo-what', { hasText: '船帆用哪种颜色' })).toBeVisible()
  await say(page, '记录员', '进度慢')
  for (const id of ['甲', '乙', '丙', '丁', '戊', '己']) await replyAway(page, id)
  // 白卡在别处答掉（打字答了，没点开看）：它回的话还没看，自动出现在没看行
  await replyAway(page, '视频讲解员', '都不要，用绿色')
  await expect(side.locator('.todo-row')).toHaveCount(1)
  await expect(side.locator('.wait-row').first()).toHaveAttribute('data-wait', '视频讲解员')
  await expect(side.locator('h2').first()).toHaveText('等你的8')
  await expect(side.locator('.wait-sep')).toHaveCount(1)
  // 再挂一张回答白卡：同一会话只出白卡，不重复列没看行
  await replyAway(page, '视频讲解员', '异步选择')
  await expect(side.locator('.todo-row')).toHaveCount(2)
  await expect(side.locator('.wait-row[data-wait="视频讲解员"]')).toHaveCount(0)
  await expect(side.locator('h2').first()).toHaveText('等你的8')
  await expect(side.locator('.wait-row')).toHaveCount(5)
  await expect(side.locator('.wait-more')).toHaveText('展开其余 1 人')
  const gap = await side.evaluate(el => {
    const list = el.querySelector('.list')!.getBoundingClientRect()
    const busy = el.querySelector('section[aria-label="在忙"] h2')!.getBoundingClientRect()
    return list.bottom - busy.bottom
  })
  expect(gap).toBeGreaterThanOrEqual(0)
})
