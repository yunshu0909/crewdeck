import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, launch, REPO, seedEmployee, tmp, type Launched } from './helpers'

// 聊天区跟着滚：发完消息、AI 干活时，最下面的东西一直在画面里；你往上翻时不硬拽你回去。
// 用例编号见任务 chat-autoscroll 的计划（A1～A9）。

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

const T = (min: number) => new Date(Date.now() - min * 60000).toISOString()

/** 一位员工，带 60 句旧话（够滚几屏）；tail 接在后面。 */
async function setup(tail: unknown[] = [], old = 60) {
  const root = tmp('root')
  const state = tmp('state')
  const lines: unknown[] = []
  for (let i = 0; i < old; i++) lines.push({ 序号: i + 1, 时间: T(200 - i), 类: i % 2 ? '员工' : '你', 内容: `之前的第${i + 1}句` })
  tail.forEach((x, i) => lines.push({ 序号: old + 1 + i, 时间: T(100 - i), ...(x as object) }))
  seedEmployee(root, '甲', config({ 名字: '甲员工', 工作目录: '{根}/项目' }), '我是甲员工。', lines)
  fs.mkdirSync(path.join(root, '项目'), { recursive: true })
  acceptGuard({ root, state }, '甲')
  L = await launch({ root, state })
  await L.page.locator('.row[data-emp="甲"]').click()
  await expect(L.page.locator('.log')).toContainText(`之前的第${old}句`)
  return L
}

/** 离最底下还有多少像素（.log 自己有 18px 底边距：滚到最后一个东西露全时最多 18）。 */
const gap = (page: Page) => page.locator('.log').evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight))
/** 这个东西整个在聊天区看得见的范围里。 */
const inView = (page: Page, selector: string) =>
  page.evaluate((sel) => {
    const log = document.querySelector('.log')!.getBoundingClientRect()
    const el = Array.from(document.querySelectorAll(sel)).at(-1)
    if (!el) return false
    const r = el.getBoundingClientRect()
    return r.top >= log.top - 1 && r.bottom <= log.bottom + 1
  }, selector)
/** 你刚发的那句（最后一个「你」的气泡）整个在画面里。 */
const mineInView = (page: Page, text: string) =>
  page.evaluate((t) => {
    const log = document.querySelector('.log')!.getBoundingClientRect()
    const el = Array.from(document.querySelectorAll('.log .me')).filter((e) => e.textContent?.includes(t)).at(-1)
    if (!el) return false
    const r = el.getBoundingClientRect()
    return r.top >= log.top - 1 && r.bottom <= log.bottom + 1
  }, text)
/** 记下画面中间正在看的那一句，之后量它离聊天区顶多远：没跳就不变。 */
const markReading = (page: Page) =>
  page.evaluate(() => {
    const log = document.querySelector('.log')!.getBoundingClientRect()
    const el = Array.from(document.querySelectorAll('.log .me, .log .say')).find((e) => {
      const r = e.getBoundingClientRect()
      return r.top >= log.top + 60 && r.bottom <= log.bottom - 60
    })
    el?.setAttribute('data-reading', '1')
    return !!el
  })
const readingTop = (page: Page) =>
  page.evaluate(() => {
    const log = document.querySelector('.log')!.getBoundingClientRect()
    return Math.round(document.querySelector('[data-reading]')!.getBoundingClientRect().top - log.top)
  })
const height = (page: Page) => page.locator('.log').evaluate((el) => el.scrollHeight)
const send = async (page: Page, text: string) => {
  await page.getByLabel('输入框').fill(text)
  await page.getByLabel('输入框').press('Enter')
}

test('A1 打开一位上一轮被打断的员工：停在最底下，「接着做」看得见', async () => {
  const { page } = await setup([
    { 类: '你', 内容: '帮我改一下首页' },
    { 类: '标记', 内容: '开始' },
    { 类: '过程', 内容: { 种类: '命令', 标题: 'ls', 结果: '做完了' } },
    { 类: '员工', 内容: '先看了一下目录。' },
    { 类: '标记', 内容: '这一轮被打断了，没有自动接着做' }
  ])
  await expect(page.getByRole('button', { name: /接着做/ }).first()).toBeVisible()
  await page.waitForTimeout(600)
  expect(await inView(page, '.log .marker.cut')).toBe(true)
  expect(await gap(page)).toBeLessThanOrEqual(20)
})

test('A2 发完消息、AI 还在想：自己那句和「正在干」那行都在画面里', async () => {
  const { page } = await setup()
  await send(page, '想很久')
  await expect(page.locator('.log .typing')).toBeVisible()
  // 你那句要等发送回执才进对话（比「正在干」晚几十毫秒）：出来以后连续 1 秒都要看得见
  await expect(page.locator('.log .me').filter({ hasText: '想很久' })).toHaveCount(1)
  for (let i = 0; i < 10; i++) {
    await page.waitForTimeout(100)
    expect(await inView(page, '.log .typing')).toBe(true)
    expect(await mineInView(page, '想很久')).toBe(true)
  }
  expect(await gap(page)).toBeLessThanOrEqual(20)
})

test('A3 AI 一边说一边往下长：一直贴着最底下', async () => {
  const { page } = await setup()
  await send(page, '慢')
  await expect(page.locator('.log .say.live')).toContainText('第3句')
  const h0 = await height(page)
  for (let i = 0; i < 10; i++) {
    await page.waitForTimeout(200)
    expect(await gap(page)).toBeLessThanOrEqual(20)
  }
  // 确实长高了（不是没动静才「贴着底」）
  await expect.poll(() => height(page), { timeout: 15000 }).toBeGreaterThan(h0 + 20)
  expect(await gap(page)).toBeLessThanOrEqual(20)
})

test('A4 AI 说话时你往上翻：一点点往上挪也停得住，正在看的那句不跳；滑回最底下又接着跟', async () => {
  const { page } = await setup()
  await send(page, '慢')
  await expect(page.locator('.log .say.live')).toContainText('第3句')
  const log = page.locator('.log')
  // 像触控板那样一点点往上挪，每次 30px，和流出来的字交错
  for (let i = 0; i < 5; i++) {
    await log.evaluate((el) => el.scrollBy({ top: -30 }))
    await page.waitForTimeout(120)
  }
  expect(await gap(page)).toBeGreaterThan(100)
  // 再往上翻一大段：记下正在看的那句，之后 AI 接着说，它不跳
  await log.evaluate((el) => el.scrollBy({ top: -600 }))
  await page.waitForTimeout(100)
  expect(await markReading(page)).toBe(true)
  const top = await readingTop(page)
  for (let i = 0; i < 8; i++) {
    await page.waitForTimeout(150)
    expect(Math.abs((await readingTop(page)) - top)).toBeLessThanOrEqual(2)
  }
  // 滑回最底下：又跟着往下走（等它确实又长高了再看）
  await log.evaluate((el) => el.scrollTo({ top: el.scrollHeight }))
  await page.waitForTimeout(150)
  const h0 = await height(page)
  await expect.poll(() => height(page), { timeout: 15000 }).toBeGreaterThan(h0 + 20)
  expect(await gap(page)).toBeLessThanOrEqual(20)
})

test('A5 往上翻着的时候自己发一句：跳回最底下，看得到自己这句', async () => {
  const { page } = await setup()
  const log = page.locator('.log')
  await log.evaluate((el) => el.scrollTo({ top: 0 }))
  await page.waitForTimeout(150)
  await send(page, '想很久')
  await expect(page.locator('.log .typing')).toBeVisible()
  await page.waitForTimeout(300)
  expect(await gap(page)).toBeLessThanOrEqual(20)
  expect(await inView(page, '.log .typing')).toBe(true)
})

test('A6 最后一条是你发的截图：小图晚一步出来，也停在最底下，这句整个看得见', async () => {
  const img = path.join(tmp('image'), '截图.png')
  fs.copyFileSync(path.join(REPO, 'assets', 'crewdeck-icon.png'), img)
  const { page } = await setup([
    { 类: '员工', 内容: '你发张图我看看。' },
    { 类: '你', 内容: '看这张图', 附件: [{ 名字: '截图.png', 路径: img, 种类: '图片' }] }
  ])
  // 小图一出来就看：不靠之后别的东西碰巧再滚一次
  await page.locator('.log .att-img').waitFor()
  expect(await gap(page)).toBeLessThanOrEqual(20)
  await page.waitForTimeout(400)
  expect(await gap(page)).toBeLessThanOrEqual(20)
  expect(await mineInView(page, '看这张图')).toBe(true)
})

test('A7 带截图发一句、AI 还在想：小图出来以后，自己这句和「正在干」那行都还在画面里', async () => {
  const img = path.join(tmp('image'), '截图.png')
  fs.copyFileSync(path.join(REPO, 'assets', 'crewdeck-icon.png'), img)
  const { page } = await setup()
  await page.getByLabel('选择文件').setInputFiles([img])
  await send(page, '想很久')
  await expect(page.locator('.log .att-img')).toBeVisible()
  await expect(page.locator('.log .typing')).toBeVisible()
  await page.waitForTimeout(400)
  expect(await inView(page, '.log .typing')).toBe(true)
  expect(await mineInView(page, '想很久')).toBe(true)
  expect(await gap(page)).toBeLessThanOrEqual(20)
})

test('A8 在最底下点开「干了几步」：清单从点的那行往下展开，那行不被推上去', async () => {
  const steps = Array.from({ length: 40 }, (_, i) => ({ 类: '过程', 内容: { 种类: '命令', 标题: `第${i + 1}步的命令`, 结果: '做完了' } }))
  const { page } = await setup([{ 类: '你', 内容: '做点事' }, { 类: '标记', 内容: '开始' }, ...steps, { 类: '员工', 内容: '做完了。' }, { 类: '标记', 内容: '结束' }])
  const head = page.locator('.log details.steps summary').last()
  await expect(head).toBeVisible()
  await page.waitForTimeout(300)
  const before = await head.evaluate((el) => Math.round(el.getBoundingClientRect().top))
  await head.click()
  await expect(page.locator('.log details.steps').last()).toHaveAttribute('open', '')
  await page.waitForTimeout(300)
  expect(Math.abs((await head.evaluate((el) => Math.round(el.getBoundingClientRect().top))) - before)).toBeLessThanOrEqual(2)
})

test('A9 往上翻到顶、更早的对话还在载入时就发一句：最后停在最底下', async () => {
  const { page } = await setup([], 260)
  const log = page.locator('.log')
  await log.evaluate((el) => el.scrollTo({ top: 0 }))
  await send(page, '想很久')
  await expect(page.locator('.log .typing')).toBeVisible()
  await page.waitForTimeout(800)
  expect(await gap(page)).toBeLessThanOrEqual(20)
  expect(await inView(page, '.log .typing')).toBe(true)
  expect(await mineInView(page, '想很久')).toBe(true)
})

test('A10 AI 说话时用触控板一点点往上挪（每次 2px）：累计挪开以后停得住，不被拽回去', async () => {
  const { page } = await setup()
  await send(page, '慢')
  await expect(page.locator('.log .say.live')).toContainText('第3句')
  const box = await page.locator('.log').boundingBox()
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
  for (let i = 0; i < 40; i++) {
    await page.mouse.wheel(0, -2)
    await page.waitForTimeout(15)
  }
  await page.waitForTimeout(150)
  const g = await gap(page)
  expect(g).toBeGreaterThan(40)
  expect(await markReading(page)).toBe(true)
  const top = await readingTop(page)
  for (let i = 0; i < 6; i++) {
    await page.waitForTimeout(150)
    expect(Math.abs((await readingTop(page)) - top)).toBeLessThanOrEqual(2)
  }
})

test('A11 AI 说话时在最底下点开再收起「干了几步」：收起后又接着跟', async () => {
  const steps = Array.from({ length: 8 }, (_, i) => ({ 类: '过程', 内容: { 种类: '命令', 标题: `第${i + 1}步的命令`, 结果: '做完了' } }))
  const { page } = await setup([{ 类: '你', 内容: '做点事' }, { 类: '标记', 内容: '开始' }, ...steps, { 类: '员工', 内容: '做完了。' }, { 类: '标记', 内容: '结束' }])
  await send(page, '慢')
  await expect(page.locator('.log .say.live')).toContainText('第3句')
  const head = page.locator('.log details.steps summary').last()
  await head.scrollIntoViewIfNeeded()
  await page.locator('.log').evaluate((el) => el.scrollTo({ top: el.scrollHeight }))
  await page.waitForTimeout(150)
  await head.click()
  await page.waitForTimeout(100)
  await head.click()
  await expect(page.locator('.log details.steps').last()).not.toHaveAttribute('open', '')
  // 收起以后不再动滚轮：靠它自己接着跟
  const h0 = await height(page)
  await expect.poll(() => height(page), { timeout: 15000 }).toBeGreaterThan(h0 + 20)
  expect(await gap(page)).toBeLessThanOrEqual(20)
})

test('A12 AI 说话时轻推触控板往上（每次 1px，和流出来的字交错）：停得住，不被抹回去', async () => {
  const { page } = await setup()
  await send(page, '慢')
  await expect(page.locator('.log .say.live')).toContainText('第3句')
  const box = await page.locator('.log').boundingBox()
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
  for (let i = 0; i < 8; i++) {
    await page.mouse.wheel(0, -1)
    await page.waitForTimeout(160)
  }
  const h0 = await height(page)
  await expect.poll(() => height(page), { timeout: 15000 }).toBeGreaterThan(h0 + 20)
  expect(await gap(page)).toBeGreaterThan(20)
})
