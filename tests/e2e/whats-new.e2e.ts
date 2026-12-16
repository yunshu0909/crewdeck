import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { rootKey } from '../../src/main/paths'
import { compareVersions, parseChangelog } from '../../src/shared/whats-new'
import { config, launch, REPO, seedEmployee, tmp, type Launched } from './helpers'

// 更新内容（#113，定稿 specs/更新内容/定稿）：更新后第一次打开弹卡说这版改了什么，设置「关于」里列最近 5 版。
// 只用假更新日志（CREWDECK_TEST_CHANGELOG）和临时状态目录；测试模式要设 CREWDECK_WHATS_NEW=1 才弹。

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

const VERSION = (JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')) as { version: string }).version
const REPO_LOG = fs.readFileSync(path.join(REPO, '更新日志.md'), 'utf8')
/** 当前版和往前 6 版（共 7 版）：往前的版本号取仓库更新日志里确实更早的（跨小版本如 0.10.0 也不出负数），条目全用假的。 */
function versionsFor(current: string): string[] {
  const earlier = parseChangelog(REPO_LOG).map((v) => v.版本).filter((v) => compareVersions(v, current) < 0)
  return [current, ...earlier.slice(0, 6)]
}
const VERSIONS = versionsFor(VERSION)
const PREV = VERSIONS[1]!
const LONG = '这一条特别长，' + '要把三行都占满还要多出来一截，看截断和展开是不是对的；'.repeat(14) + '最后一句。'

function changelogText(versions: string[]): string {
  const sections = versions.map((v, i) => {
    const items = i === 0
      ? ['- 修复：按发送后你那句马上出现在对话里。', '- 新功能：重启后第一次打开新版，会弹一张卡说这一版改了什么，用 `更新日志.md` 里的 **原话**。']
      : i === 1
        ? [`- 新功能：${LONG}`, ...Array.from({ length: 10 }, (_, k) => `- ${k % 3 ? '新功能' : '修复'}：第 ${k + 1} 条普通改动，写得稍微长一点让它占两行左右的位置看看排版。`)]
        : ['- 新功能：一条新功能。', '- 修复：一条修复。']
    return `## ${v} · 2026-12-${String(16 - i).padStart(2, '0')}\n\n${items.join('\n')}\n`
  })
  return `# 更新日志\n\n## 还没发版\n\n- 新功能：还没发的不显示。\n\n${sections.join('\n')}`
}

function fakeChangelog(): string {
  const file = path.join(tmp('changelog'), '更新日志.md')
  fs.writeFileSync(file, changelogText(VERSIONS))
  return file
}

function oldUser(seen?: string) {
  const root = tmp('root')
  const state = tmp('state')
  seedEmployee(root, '研发员工', config({ 名字: '研发员工' }), '我是研发员工。')
  if (seen) fs.writeFileSync(path.join(state, '更新内容.json'), JSON.stringify({ 上次看过: seen }))
  return { root, state }
}

const seenIn = (state: string) => {
  try {
    return (JSON.parse(fs.readFileSync(path.join(state, '更新内容.json'), 'utf8')) as { 上次看过?: string }).上次看过
  } catch {
    return undefined
  }
}

async function start(place: { root: string; state: string }, theme: 'light' | 'dark' = 'light', changelog = fakeChangelog(), env: Record<string, string> = {}) {
  L = await launch({ ...place, theme, env: { CREWDECK_WHATS_NEW: '1', CREWDECK_TEST_CHANGELOG: changelog, ...env } })
  return L
}

const card = (page: Page) => page.locator('.wn-card')
/** 卡的进场缩放结束：量尺寸要在这之后（缩放中画面宽度会小于 520）。 */
const settled = (page: Page) => card(page).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)).then(() => undefined))
const focusInCard = (page: Page) => page.evaluate(() => !!document.activeElement?.closest('.wn-card'))

test('U1 升一版的老用户：卡随首帧出现，焦点在「知道了」，底层不可操作，Tab 只在卡里转，⌘K 不叠层；回车关掉后记下，重启不再弹', async () => {
  const place = oldUser(PREV)
  const changelog = fakeChangelog()
  const { page } = await start(place, 'light', changelog)
  // launch 等到 .app 出来就返回：这时卡已经在了（和主界面同一帧，不延迟）
  expect(await card(page).count()).toBe(1)
  await expect(card(page).getByRole('heading')).toHaveText(`Crewdeck 已更新到 ${VERSION}`)
  await expect(card(page).locator('.wn-sub')).toHaveText(`从 ${PREV} 升上来 · 12 月 16 日`)
  await expect(card(page).locator('.wn-tag')).toHaveText('已更新')
  // 只升一版：不再重复印版本号；新功能在前、修复在后，各写条数
  await expect(card(page).locator('.wn-ver-t')).toHaveCount(0)
  await expect(card(page).locator('.wn-kind')).toHaveText(['新功能', '修复'])
  await expect(card(page).locator('.wn-count')).toHaveText(['1 条', '1 条'])
  await expect(card(page).locator('.wn-items li').first()).toContainText('重启后第一次打开新版')
  await expect(card(page).locator('.wn-items code')).toHaveText('更新日志.md')
  await expect(card(page).locator('.wn-items b')).toHaveText('原话')
  await expect(card(page).getByRole('button', { name: '知道了' })).toBeFocused()
  // 底层 inert；遮罩和卡不是拖窗口区；卡里的字能选
  expect(await page.locator('.app').evaluate((el) => !!el.closest('[inert]'))).toBe(true)
  expect(await page.locator('.wn-scrim').evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region'))).toBe('no-drag')
  expect(await card(page).evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region'))).toBe('no-drag')
  expect(await card(page).locator('.wn-items li').first().evaluate((el) => getComputedStyle(el).userSelect)).toBe('text')
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('Tab')
    expect(await focusInCard(page)).toBe(true)
  }
  await page.keyboard.press('Shift+Tab')
  expect(await focusInCard(page)).toBe(true)
  await page.keyboard.press('Meta+k')
  await expect(page.locator('.search')).toHaveCount(0)
  await card(page).getByRole('button', { name: '知道了' }).focus()
  await page.keyboard.press('Enter')
  await expect(card(page)).toHaveCount(0)
  expect(await page.locator('.app').evaluate((el) => !!el.closest('[inert]'))).toBe(false)
  await expect.poll(() => seenIn(place.state)).toBe(VERSION)

  await L!.app.close()
  const again = await start(place, 'light', changelog)
  await again.page.waitForTimeout(300)
  expect(await card(again.page).count()).toBe(0)
})

test('U2 跳超过 5 版：副行写共几版、只列最近 5 版，每版有静态小标题；超 3 行的条目截断，Tab 到「展开」回车展开；没滚到底有渐隐；Esc 关', async () => {
  const place = oldUser('0.0.1')
  const { page } = await start(place)
  await expect(card(page).locator('.wn-sub')).toHaveText('从 0.0.1 升上来 · 共 7 版，只列最近 5 版')
  await expect(card(page).locator('.wn-ver-t .wn-n')).toHaveText(VERSIONS.slice(0, 5))
  await expect(card(page).locator('.wn-ver-t .wn-d').first()).toHaveText('12 月 16 日')
  await expect(card(page).locator('.wn-ver-t .wn-now')).toHaveCount(0)
  // 卡最高 560，内容区自己滚，渐隐提示在（进场缩放结束后再量）
  await settled(page)
  const box = await card(page).boundingBox()
  expect(box!.height).toBeLessThanOrEqual(560.5)
  expect(box!.width).toBeCloseTo(520, 0)
  await expect(page.locator('.wn-fade')).toHaveClass(/on/)
  const open = card(page).getByRole('button', { name: '展开' })
  await expect(open).toHaveCount(1)
  const long = card(page).locator('.wn-items li', { hasText: '这一条特别长' }).locator('.wn-t')
  const lh = await long.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight))
  expect((await long.boundingBox())!.height).toBeLessThanOrEqual(lh * 3 + 1)
  // Tab 能到「展开」（在「设置 › 关于」「知道了」之前）
  let reached = false
  for (let i = 0; i < 4 && !reached; i++) {
    await page.keyboard.press('Tab')
    reached = await page.evaluate(() => document.activeElement?.textContent === '展开')
  }
  expect(reached).toBe(true)
  await page.keyboard.press('Enter')
  await expect(open).toHaveCount(0)
  expect((await long.boundingBox())!.height).toBeGreaterThan(lh * 3 + 1)
  await expect(card(page)).toHaveCount(1)
  // 滚到底渐隐收起；标题和「知道了」不动
  await page.locator('.wn-body').evaluate((el) => { el.scrollTop = el.scrollHeight })
  await expect(page.locator('.wn-fade')).not.toHaveClass(/on/)
  await expect(card(page).getByRole('button', { name: '知道了' })).toBeInViewport()
  await expect(card(page).getByRole('heading')).toBeInViewport()
  await page.keyboard.press('Escape')
  await expect(card(page)).toHaveCount(0)
  await expect.poll(() => seenIn(place.state)).toBe(VERSION)
})

test('U3 点「设置 › 关于」：收卡记下，设置窗口打开到关于页，列最近 5 版、当前版带标签；页头固定、内容区自己滚', async () => {
  const place = oldUser(PREV)
  const { app, page } = await start(place)
  const next = app.waitForEvent('window', { predicate: (p) => p.url().includes('settings.html') })
  await card(page).getByRole('button', { name: '设置 › 关于' }).click()
  const settings = await next
  await expect(card(page)).toHaveCount(0)
  await expect.poll(() => seenIn(place.state)).toBe(VERSION)
  await expect(settings.getByRole('heading', { name: '关于' })).toBeVisible()
  await expect(settings.getByRole('button', { name: '关于', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(settings.getByRole('heading', { name: '更新内容 · 最近 5 版' })).toBeVisible()
  await expect(settings.locator('.wn-ver-t .wn-n')).toHaveText(VERSIONS.slice(0, 5))
  await expect(settings.locator('.wn-ver').first().locator('.wn-now')).toHaveText('当前版本')
  await expect(settings.locator('.wn-now')).toHaveCount(1)
  // 页头不在滚动区里；关于页的内容区自己滚
  const body = settings.locator('.about-body')
  expect(await body.evaluate((el) => getComputedStyle(el).overflowY)).toBe('auto')
  expect(await settings.locator('.sw-head').evaluate((el) => !el.closest('.about-body'))).toBe(true)
  expect(await settings.locator('.wn-items li').first().evaluate((el) => getComputedStyle(el).userSelect)).toBe('text')
  // 滚动区里的卡按内容撑开，不被压扁裁掉（版本那行、更新内容都完整）
  await settings.setViewportSize({ width: 820, height: 560 })
  for (const box of await settings.locator('.about-body > .box, .about-log .box').all()) {
    expect(await box.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1)
  }
})

test('U4 设置窗口已经开在关于页并滚下去了：卡上按 ⌘, 也收卡、切到关于并滚到顶', async () => {
  const place = oldUser(PREV)
  const { app, page } = await start(place)
  const next = app.waitForEvent('window', { predicate: (p) => p.url().includes('settings.html') })
  await page.evaluate(() => window.crewdeck.openSettings())
  const settings = await next
  await settings.waitForSelector('.sw-win')
  await settings.setViewportSize({ width: 820, height: 560 })
  await settings.getByRole('button', { name: '关于', exact: true }).click()
  const body = settings.locator('.about-body')
  await expect(settings.locator('.wn-ver')).toHaveCount(5)
  await body.evaluate((el) => { el.scrollTop = el.scrollHeight })
  expect(await body.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  await settings.getByRole('button', { name: '用量', exact: true }).click()
  await settings.getByRole('button', { name: '关于', exact: true }).click()
  await body.evaluate((el) => { el.scrollTop = el.scrollHeight })
  await expect(card(page)).toHaveCount(1)
  await page.keyboard.press('Meta+,')
  await expect(card(page)).toHaveCount(0)
  await expect.poll(() => seenIn(place.state)).toBe(VERSION)
  await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBe(0)
  await expect(settings.getByRole('button', { name: '关于', exact: true })).toHaveAttribute('aria-pressed', 'true')

  // 已开在别的页：再走一次卡上的入口（这里直接叫同一个口）也切回关于
  await settings.getByRole('button', { name: '用量', exact: true }).click()
  await page.evaluate(() => window.crewdeck.openSettings('about'))
  await expect(settings.getByRole('button', { name: '关于', exact: true })).toHaveAttribute('aria-pressed', 'true')
})

test('U5 老用户第一次碰到（没记过版本）：只列当前版、副行只写日期；点卡外关掉也记下', async () => {
  const place = oldUser()
  const { page } = await start(place)
  await expect(card(page).locator('.wn-sub')).toHaveText('12 月 16 日')
  await expect(card(page).locator('.wn-ver')).toHaveCount(1)
  await page.mouse.click(5, 300)
  await expect(card(page)).toHaveCount(0)
  await expect.poll(() => seenIn(place.state)).toBe(VERSION)
})

test('U6 真新装不弹、记下当前版；老用户点系统通知跳到员工会先收卡并记下', async () => {
  const fresh = { root: tmp('root'), state: tmp('state') }
  const first = await start(fresh)
  await first.page.waitForTimeout(300)
  expect(await card(first.page).count()).toBe(0)
  expect(seenIn(fresh.state)).toBe(VERSION)
  await first.app.close()

  const place = oldUser(PREV)
  const { app, page } = await start(place)
  await expect(card(page)).toHaveCount(1)
  await app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('crewdeck:live', { 员工: '研发员工', t: 'go' })
  })
  await expect(card(page)).toHaveCount(0)
  await expect.poll(() => seenIn(place.state)).toBe(VERSION)
})

test('U7 深色：卡有一圈细边框，截图留档', async ({}, info) => {
  const place = oldUser('0.0.1')
  const { page } = await start(place, 'dark')
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(card(page)).toHaveCount(1)
  const shadow = await card(page).evaluate((el) => getComputedStyle(el).boxShadow)
  // --border 深色 #35363b 的 1 像素描边
  expect(shadow).toContain('rgb(53, 54, 59) 0px 0px 0px 1px')
  await page.screenshot({ path: info.outputPath('更新内容-深色.png') })
})

test('U0 假更新日志跨小版本也是 7 个合法版本（0.10.0 往前不出 0.10.-1）', () => {
  for (const current of [VERSION, '0.9.30', '0.10.0', '0.10.1', '0.10.5']) {
    const got = parseChangelog(changelogText(versionsFor(current))).map((v) => v.版本)
    expect(got).toHaveLength(7)
    expect(got[0]).toBe(current)
    for (let i = 1; i < got.length; i++) expect(compareVersions(got[i]!, got[i - 1]!)).toBeLessThan(0)
  }
})

/** 升级前留下甲的一轮没看的汇报；甲、乙两位员工，默认显示甲。 */
function withUnread() {
  const root = tmp('root')
  const state = tmp('state')
  for (const n of ['甲', '乙']) {
    seedEmployee(root, n, config({ 名字: `${n}员工`, 工作目录: '{根}/项目' }), `我是${n}员工。`)
    acceptGuard({ root, state }, n)
  }
  fs.mkdirSync(path.join(root, '项目'), { recursive: true })
  fs.writeFileSync(path.join(state, '更新内容.json'), JSON.stringify({ 上次看过: PREV }))
  fs.writeFileSync(path.join(state, '没看.json'), JSON.stringify({ [rootKey({ root, state })]: { unseen: ['甲'], counts: { 甲: 1 }, items: [] } }))
  return { root, state }
}
const unread = (page: Page) => page.evaluate(async () => (await window.crewdeck.unseen()).数目)

test('U8 卡挡着时底层默认员工不算看过：甲的未读留着；关卡后甲真显示出来才清掉（审核 1-2）', async () => {
  const place = withUnread()
  const { page } = await start(place)
  await expect(card(page)).toHaveCount(1)
  // 卡底下已经画出甲的对话（默认选中甲），但被卡挡着：未读还在
  await expect(page.locator('.pill')).toContainText('甲员工')
  await expect(page.locator('.wait-row[data-wait="甲"] .dot')).toHaveText('1')
  expect(await unread(page)).toEqual({ 甲: 1 })
  await card(page).getByRole('button', { name: '知道了' }).click()
  await expect(card(page)).toHaveCount(0)
  await expect(page.locator('.wait-row[data-wait="甲"] .dot')).toHaveCount(0)
  await expect.poll(() => unread(page)).toEqual({})
})

test('U9 卡挡着时点乙的系统通知：收卡切到乙并记下，甲的未读不被清掉（审核 1-2）', async () => {
  const place = withUnread()
  const log = path.join(tmp('notify'), 'log.jsonl')
  const { app, page } = await start(place, 'light', fakeChangelog(), { CREWDECK_NOTIFY_LOG: log })
  const notices = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter((l) => l.includes('"通知"')) : [])
  await expect(card(page)).toHaveCount(1)
  await expect(page.locator('.pill')).toContainText('甲员工')
  // 乙回了一句：卡挡着，谁都不算正看着，乙的通知照弹
  await page.evaluate(() => window.crewdeck.send('乙', '你好'))
  await expect.poll(() => notices().length, { timeout: 30000 }).toBe(1)
  await app.evaluate(() => (globalThis as unknown as { __crewdeckClickNotice: () => void }).__crewdeckClickNotice())
  await expect(card(page)).toHaveCount(0)
  await expect.poll(() => seenIn(place.state)).toBe(VERSION)
  await expect(page.locator('.pill')).toContainText('乙员工')
  await expect(page.locator('[data-seq].notice-target')).toContainText('收到：你好')
  await expect.poll(() => unread(page)).toEqual({ 甲: 1 })
  await expect(page.locator('.wait-row[data-wait="甲"] .dot')).toHaveText('1')
})
