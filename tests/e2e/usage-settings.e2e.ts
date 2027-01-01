import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { config, launch, openSettings, seedEmployee, tmp, type Launched } from './helpers'
import { employeeIdentity } from '../../src/main/brains/current'
import { beijingDay } from '../../src/main/usage/day'
import type { BrainId } from '../../src/shared/types'
import type { DayBrain, DayEmployee, DayFile, DaySession, Four, Leaf } from '../../src/main/usage/types'

// #42 用量页：单独的设置窗口。测试只从真入口点（侧栏「设置」、柱子、员工行、开关），数据都造在临时目录。

const DAY = 24 * 60 * 60 * 1000
let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

const four = (n: number): Four => ({ 输入: n, 缓存读: 0, 缓存写: 0, 输出: 0 })
const dayAdd = (day: string, n: number): string => beijingDay(Date.parse(`${day}T00:00:00+08:00`) + n * DAY)
const label = (day: string): string => {
  const [, m, d] = day.split('-').map(Number)
  return `${m}月${d}日`
}
const today = (): string => beijingDay()

function writeStart(state: string, startDay: string): void {
  fs.mkdirSync(path.join(state, '用量'), { recursive: true })
  fs.writeFileSync(
    path.join(state, '用量', '设置.json'),
    JSON.stringify({ 起算时刻: `${startDay}T00:00:00+08:00`, 时区: 'Asia/Shanghai', 算法版本: 1 })
  )
}

function brainOf(合计: number, 模型: Record<string, Record<string, number>>): DayBrain {
  const out: Record<string, Record<string, Leaf>> = {}
  for (const [model, routes] of Object.entries(模型)) {
    out[model] = {}
    for (const [route, n] of Object.entries(routes)) out[model]![route] = four(n)
  }
  return { 模型: out, 合计: four(合计) }
}

function sessionOf(who: { 身份: string; 名字: string }, 会话号: string, 来路: DaySession['来路'], 层级: number, 总量: number, 大脑: BrainId = 'claude'): DaySession {
  return {
    会话号,
    员工: who.名字,
    员工身份: who.身份,
    名字: who.名字,
    大脑,
    来路,
    层级,
    ...four(总量),
    总量,
    不含缓存读: 总量,
    最后看到: '2026-12-02T07:00:00.000Z'
  }
}

interface Person {
  身份: string
  名字: string
  总量: number
  大脑?: Record<string, DayBrain>
  会话小计?: DaySession[]
}

function writeUsageDay(
  state: string,
  day: string,
  opts: { 状态?: DayFile['状态']; 更新时间?: string; 总计?: number; 员工?: Person[] } = {}
): void {
  const dir = path.join(state, '用量', '日')
  fs.mkdirSync(dir, { recursive: true })
  const 员工: Record<string, DayEmployee> = {}
  const 会话小计: DaySession[] = []
  for (const p of opts.员工 ?? []) {
    员工[p.身份] = { 名字: p.名字, 大脑: p.大脑 ?? {}, 合计: four(p.总量) }
    会话小计.push(...(p.会话小计 ?? []))
  }
  const total = opts.总计 ?? (opts.员工 ?? []).reduce((a, p) => a + p.总量, 0)
  const file: DayFile = {
    日期: day,
    时区: 'Asia/Shanghai',
    算法版本: 1,
    状态: opts.状态 ?? '完整',
    更新时间: opts.更新时间 ?? '2026-12-02T07:00:00.000Z',
    员工,
    总计: four(total),
    会话小计,
    另起命令行: { 认下: 0, 没认出: 0 },
    迟到记录: []
  }
  fs.writeFileSync(path.join(dir, `${day}.json`), JSON.stringify(file))
}

/** 在临时数据根里建一个员工文件夹；返回认人用的身份。 */
function person(root: string, id: string, name: string): { 身份: string; 名字: string; dir: string } {
  const dir = seedEmployee(root, id, config({ 名字: name, 头衔: '试做一件小事', 工作目录: '{根}/项目' }), `我是${name}。`)
  return { 身份: employeeIdentity(dir), 名字: name, dir }
}

async function openNotify(settings: Page): Promise<void> {
  await settings.getByRole('button', { name: '通知', exact: true }).click()
  await expect(settings.getByRole('button', { name: '发一条试试' })).toBeVisible()
}

test('W1 打开：侧栏「设置」出单独窗口、停在用量、八个分区；主窗口没有设置弹层；再点还是同一个窗口', async () => {
  const root = tmp('root')
  const state = tmp('state')
  L = await launch({ root, state })
  const s = L
  const settings = await openSettings(s)
  const nav = settings.locator('.sw-nav button')
  // #62 用量下面多了一项「额度」；#87 去掉「键盘」
  await expect(nav).toHaveCount(8)
  await expect(nav.nth(0)).toHaveText('用量')
  await expect(nav.nth(1)).toHaveText('员工')
  await expect(nav.nth(2)).toHaveText('额度')
  await expect(nav.nth(3)).toHaveText('大脑接入')
  await expect(nav.nth(4)).toHaveText('技能与插件')
  await expect(nav.nth(5)).toHaveText('API 密钥')
  await expect(nav.nth(6)).toHaveText('通知')
  await expect(nav.nth(7)).toHaveText('关于')
  await expect(settings.locator('.sw-main')).toContainText('用量')
  await expect(s.page.locator('.sheet')).toHaveCount(0)
  await settings.getByRole('button', { name: '关于', exact: true }).click()
  await expect(settings.locator('.sw-main')).toContainText(path.join(root, '员工'))

  const id1 = await s.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('settings.html'))!.webContents.id
  )
  await s.page.getByRole('button', { name: '设置' }).click()
  const id2 = await s.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('settings.html'))!.webContents.id
  )
  expect(id2).toBe(id1)
  expect(
    await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.webContents.getURL().includes('settings.html')).length)
  ).toBe(1)
})

test('W2 真数据：合计、30 根柱子、今天深色带数；点昨天换那天，大数字/已存档/员工排行跟着变', async () => {
  const root = tmp('root')
  const state = tmp('state')
  const now = today()
  const yesterday = dayAdd(now, -1)
  const before = dayAdd(now, -2)
  const a = person(root, '甲', '甲员工')
  const b = person(root, '乙', '乙员工')
  writeStart(state, dayAdd(now, -10))
  writeUsageDay(state, now, { 状态: '未定稿', 更新时间: new Date().toISOString(), 员工: [
    { ...a, 总量: 12_700_000 },
    { ...b, 总量: 10_000_000 }
  ] })
  writeUsageDay(state, yesterday, { 员工: [
    { ...a, 总量: 6_000_000 },
    { ...b, 总量: 4_000_000 }
  ] })
  writeUsageDay(state, before, { 员工: [
    { ...a, 总量: 3_000_000 },
    { ...b, 总量: 2_000_000 }
  ] })
  L = await launch({ root, state })
  const settings = await openSettings(L)

  await expect(settings.locator('.sw-head .sum')).toContainText('37.7M')
  await expect(settings.locator('.chart .col')).toHaveCount(30)
  await expect(settings.locator('.chart .col.sel .lab')).toHaveText('22.7M')
  await expect(settings.locator('.vsum .t')).toHaveText(`${label(now)} · 今天`)
  await expect(settings.locator('.vsum .n')).toHaveText('22.7M')
  await expect(settings.locator('.vsum .r')).toContainText('更新')

  await settings.locator(`.chart .col[data-day="${yesterday}"]`).click()
  await expect(settings.locator('.vsum .t')).toHaveText(label(yesterday))
  await expect(settings.locator('.vsum .n')).toHaveText('10.0M')
  await expect(settings.locator('.vsum .r')).toHaveText('已存档')
  await expect(settings.locator('.crow').first()).toContainText('6.0M')

  // 点昨天只换详情：区间末日仍跟今天走（跨日刷新才不会被钉在昨天）
  await settings.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(settings.locator('.chart .cap h4')).toContainText(label(now))
  await expect(settings.locator('.vsum .t')).toHaveText(label(yesterday))
})

test('W3 员工展开：点第一行出 30 根小柱子、来路四项、大脑·模型；再点收起', async () => {
  const root = tmp('root')
  const state = tmp('state')
  const now = today()
  const a = person(root, '甲', '甲员工')
  const b = person(root, '乙', '乙员工')
  const brainsA = {
    claude: brainOf(6_000_000, { fable: { 主对话: 4_000_000, 后台帮手: 2_000_000 } }),
    codex: brainOf(4_000_000, { gpt: { 主对话: 4_000_000 } }),
    dsh: brainOf(2_700_000, { flash: { 另起命令行: 2_700_000 } })
  }
  writeStart(state, dayAdd(now, -10))
  writeUsageDay(state, now, { 状态: '未定稿', 员工: [
    {
      ...a,
      总量: 12_700_000,
      大脑: brainsA,
      会话小计: [
        sessionOf(a, 's1', '主对话', 1, 4_000_000),
        sessionOf(a, 's2', '后台帮手', 1, 2_000_000),
        sessionOf(a, 's3', '主对话', 2, 2_000_000),
        sessionOf(a, 's4', '后台帮手', 2, 2_000_000),
        sessionOf(a, 's5', '另起命令行', 1, 2_700_000)
      ]
    },
    { ...b, 总量: 10_000_000 }
  ] })
  L = await launch({ root, state })
  const settings = await openSettings(L)

  await settings.locator('.crow').first().click()
  const open = settings.locator('.crow.open')
  await expect(open).toHaveCount(1)
  await expect(open.locator('.minib i')).toHaveCount(30)
  const src = open.locator('.src')
  for (const t of ['主对话', '后台帮手', '子代理', '另起命令行', 'Claude Code · fable', 'Codex · gpt']) await expect(src).toContainText(t)
  await open.click()
  await expect(settings.locator('.crow.open')).toHaveCount(0)
  await expect(settings.locator('.minib')).toHaveCount(0)
})

test('W4 其余 N 位：40 位用量的员工默认 10 行 +「其余 30 位」；展开 40 行，自己刷新不收，换了日子、月份、看法再回来是收着的；另外 N 位只算在册的人', async () => {
  const root = tmp('root')
  const state = tmp('state')
  const now = today()
  const people = Array.from({ length: 45 }, (_, i) => person(root, `e${String(i + 1).padStart(2, '0')}`, `员工${String(i + 1).padStart(2, '0')}`))
  writeStart(state, dayAdd(now, -40))
  writeUsageDay(state, now, {
    员工: people.slice(0, 40).map((p, i) => ({ ...p, 总量: (40 - i) * 1_000_000 }))
  })
  L = await launch({ root, state })
  const settings = await openSettings(L)

  await expect(settings.locator('.sw-head .sum')).toContainText('820.0M')
  await expect(settings.locator('.crow')).toHaveCount(10)
  const more = settings.locator('.restline.more')
  await expect(more).toHaveText('其余 30 位 · 合计 465.0M · 展开')
  await expect(settings.locator('.elist')).toContainText('另外 5 位这天没用量')
  const rows = settings.locator('.crow')
  const by = (name: string) => settings.locator('.chart').getByRole('button', { name, exact: true })
  const bar = (day: string) => settings.locator(`.chart .col[data-day="${day}"]`)
  const expand = async () => {
    await expect(rows).toHaveCount(10)
    await more.click()
    await expect(rows).toHaveCount(40)
    await expect(more).toHaveText('收起')
  }
  await expand()
  const asked = await watchQueries(L)
  await refocus(settings)
  await expect.poll(asked).toEqual({})
  await expect(rows).toHaveCount(40)

  await bar(dayAdd(now, -1)).click()
  await expect(rows).toHaveCount(0)
  await bar(now).click()
  await expand()
  await by('按月').click()
  await expect(settings.locator('.vsum .t')).toContainText('到今天')
  await expand()
  await bar(now).click()
  await expect(settings.locator('.vsum .t')).toContainText('今天')
  await expect(rows).toHaveCount(10)
  await settings.getByRole('button', { name: '看整月' }).click()
  await expect(settings.locator('.vsum .t')).toContainText('到今天')
  await expand()
  await by('近 30 天').click()
  await expect(settings.locator('.chart .col')).toHaveCount(30)
  await expect(rows).toHaveCount(10)
  await by('按月').click()
  await expect(settings.locator('.vsum .t')).toContainText('到今天')
  await expand()
  await settings.getByRole('button', { name: '上个月' }).click()
  await expect(rows).toHaveCount(0)
  await settings.getByRole('button', { name: '下个月' }).click()
  await expect(rows).toHaveCount(10)
  await expect(more).toHaveText('其余 30 位 · 合计 465.0M · 展开')
})

test('W5 通知：切过去三个开关默认开；关「员工做完了」存进设置；关窗再开还关着；主窗口没有弹层', async () => {
  const root = tmp('root')
  const state = tmp('state')
  L = await launch({ root, state })
  let settings = await openSettings(L)
  await openNotify(settings)
  for (const n of ['要你回的事', '做完与例行汇报', '程序坞数字']) {
    await expect(settings.getByRole('switch', { name: n })).toHaveAttribute('aria-checked', 'true')
  }
  await settings.getByRole('switch', { name: '做完与例行汇报' }).click()
  await expect(settings.getByRole('switch', { name: '做完与例行汇报' })).toHaveAttribute('aria-checked', 'false')
  await expect.poll(() => JSON.parse(fs.readFileSync(path.join(state, '设置.json'), 'utf8')).通知.做完了).toBe(false)
  await settings.close()
  await expect(L.page.locator('.sheet')).toHaveCount(0)

  settings = await openSettings(L)
  await openNotify(settings)
  await expect(settings.getByRole('switch', { name: '做完与例行汇报' })).toHaveAttribute('aria-checked', 'false')
  await expect(settings.getByRole('switch', { name: '要你回的事' })).toHaveAttribute('aria-checked', 'true')
})

test('W6 一起关：主窗口 close 时设置窗口一起关（主窗口还藏着）；再点只把已有的叫到前面', async () => {
  const root = tmp('root')
  const state = tmp('state')
  L = await launch({ root, state })
  const s = L
  await openSettings(s)
  await s.app.evaluate(({ BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('index.html'))
    main?.close()
  })
  await expect
    .poll(async () => s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.webContents.getURL().includes('settings.html')).length))
    .toBe(0)
  expect(await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
  await expect(s.page.locator('.app')).toHaveCount(1)
})

test('W7 深浅色：窗口底色、body 背景、柱子主色都跟着系统走', async () => {
  for (const theme of ['light', 'dark'] as const) {
    const root = tmp('root')
    const state = tmp('state')
    const now = today()
    const a = person(root, '甲', '甲员工')
    writeStart(state, dayAdd(now, -10))
    writeUsageDay(state, now, { 员工: [{ ...a, 总量: 5_000_000 }] })
    const run = await launch({ root, state, theme })
    L = run
    const settings = await openSettings(run)
    await settings.emulateMedia({ colorScheme: theme })
    const win = theme === 'dark' ? '#17181a' : '#f5f3ee'
    const accent = theme === 'dark' ? '#2dd4bf' : '#0f766e'
    const bg = await run.app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('settings.html'))!.getBackgroundColor().toLowerCase()
    )
    expect(bg).toBe(win)
    expect(await settings.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--win').trim())).toBe(win)
    expect(await settings.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim())).toBe(accent)
    const bar = await settings.locator('.chart .col.sel i').evaluate((el) => getComputedStyle(el).backgroundColor)
    const [r, g, b] = [parseInt(accent.slice(1, 3), 16), parseInt(accent.slice(3, 5), 16), parseInt(accent.slice(5, 7), 16)]
    expect(bar).toBe(`rgb(${r}, ${g}, ${b})`)
    await run.app.close()
    L = undefined
  }
})

test('W8 状态：没统计到是虚线框、当天没用量贴底、起算前是空位点不动', async () => {
  const root = tmp('root')
  const state = tmp('state')
  const now = today()
  const a = person(root, '甲', '甲员工')
  const start = dayAdd(now, -3)
  writeStart(state, start)
  writeUsageDay(state, dayAdd(now, -3), { 员工: [{ ...a, 总量: 1_000_000 }] })
  writeUsageDay(state, dayAdd(now, -1), { 状态: '没统计到', 总计: 0, 员工: [] })
  writeUsageDay(state, dayAdd(now, -2), { 状态: '当天没有用量', 总计: 0, 员工: [] })
  writeUsageDay(state, now, { 状态: '未定稿', 员工: [{ ...a, 总量: 5_000_000 }] })
  L = await launch({ root, state })
  const settings = await openSettings(L)

  const miss = settings.locator('.chart .col.miss')
  await expect(miss).toHaveCount(1)
  await expect(settings.locator('.chart .col.zero')).toHaveCount(1)
  await expect(settings.locator('.chart .col.before')).toHaveCount(26)
  expect(await miss.locator('i').evaluate((el) => getComputedStyle(el).borderTopStyle)).toBe('dashed')
  await expect(settings.locator('.chart .col.before').first()).toHaveAttribute('title', /还没开始统计/)
  await expect(settings.locator('.chart .col.before[data-day]')).toHaveCount(0)

  await miss.click()
  await expect(settings.locator('.vsum .r')).toHaveText('没统计到')
  await expect(settings.locator('.vsum .n')).toHaveText('—')
  await expect(settings.locator('.chart .col.sel.miss')).toHaveCount(1)

  await settings.locator('.chart .col.zero').click()
  await expect(settings.locator('.vsum .r')).toHaveText('已存档')
  await expect(settings.locator('.vsum .n')).toHaveText('0')
})

test('W9 快捷键：主窗口 ⌘, 打开设置、默认落在用量；中文输入法报全角也认', async () => {
  const root = tmp('root')
  const state = tmp('state')
  L = await launch({ root, state })
  const s = L
  const wait = s.app.waitForEvent('window', { predicate: (p) => p.url().includes('settings.html') })
  await s.page.keyboard.down('Meta')
  await s.page.keyboard.press(',')
  await s.page.keyboard.up('Meta')
  const settings = await wait
  await settings.waitForSelector('.sw-win')
  await expect(settings.locator('.sw-main')).toContainText('用量')
  const nav = settings.locator('.sw-nav button')
  await expect(nav).toHaveCount(8)
  await expect(nav).toHaveText(['用量', '员工', '额度', '大脑接入', '技能与插件', 'API 密钥', '通知', '关于'])
  await expect(settings.getByRole('button', { name: '键盘', exact: true })).toHaveCount(0)

  await settings.close()
  const wait2 = s.app.waitForEvent('window', { predicate: (p) => p.url().includes('settings.html') })
  await s.page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: '，', code: 'Comma', metaKey: true, bubbles: true })))
  const again = await wait2
  await again.waitForSelector('.sw-win')
  await expect(again.locator('.sw-win')).toHaveCount(1)
})

test('W10 空：一份日文件都没有也不报错，0 / 今天还没统计 / 今天还没统计到', async () => {
  const root = tmp('root')
  const state = tmp('state')
  L = await launch({ root, state })
  const settings = await openSettings(L)
  await expect(settings.locator('.sw-head .sum')).toContainText('最近 30 天合计')
  await expect(settings.locator('.sw-head .sum')).toContainText('0')
  await expect(settings.locator('.vsum .r')).toHaveText('还没统计')
  await expect(settings.locator('.vsum .n')).toHaveText('—')
  await expect(settings.locator('.elist')).toContainText('今天还没统计到')
  await expect(settings.locator('.chart .col')).toHaveCount(30)
})
test('W11 翻 30 天：‹ 退一整段，› 回一整段并停到今天', async () => {
  const root = tmp('root')
  const state = tmp('state')
  const now = today()
  const a = person(root, '甲', '甲员工')
  writeStart(state, dayAdd(now, -60))
  writeUsageDay(state, now, { 状态: '未定稿', 员工: [{ ...a, 总量: 5_000_000 }] })
  writeUsageDay(state, dayAdd(now, -1), { 员工: [{ ...a, 总量: 3_000_000 }] })
  L = await launch({ root, state })
  const settings = await openSettings(L)
  const cap = settings.locator('.chart .cap h4')

  await expect(cap).toContainText(`${label(dayAdd(now, -29))} – ${label(now)}`)
  await expect(settings.locator('.chart .col.sel')).toHaveAttribute('data-day', now)
  await settings.getByRole('button', { name: '往前 30 天' }).click()
  await expect(cap).toContainText(`${label(dayAdd(now, -59))} – ${label(dayAdd(now, -30))}`)
  await expect(settings.locator('.vsum .t')).toHaveText(label(dayAdd(now, -30)))
  await settings.getByRole('button', { name: '往后 30 天' }).click()
  await expect(cap).toContainText(`${label(dayAdd(now, -29))} – ${label(now)}`)
  await expect(settings.locator('.vsum .t')).toHaveText(`${label(now)} · 今天`)
})

const refocus = (settings: Page) => settings.evaluate(() => window.dispatchEvent(new Event('focus')))

/** 记下设置窗口问主进程要了什么，照旧交给真的去读；返回最近一次问的。 */
async function watchQueries(L: Launched): Promise<() => Promise<unknown>> {
  await L.app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => Promise<unknown>> })._invokeHandlers
    const real = handlers.get('crewdeck:usage-page')!
    ipcMain.removeHandler('crewdeck:usage-page')
    ipcMain.handle('crewdeck:usage-page', (...a) => {
      ;(globalThis as unknown as { asked: unknown }).asked = a[1]
      return real(...a)
    })
  })
  return () => L.app.evaluate(() => (globalThis as unknown as { asked: unknown }).asked)
}

test('W12 按月看：默认还是近 30 天；切到按月看整月谁用的，点一天、回整月、翻上个月、切回来', async () => {
  const root = tmp('root')
  const state = tmp('state')
  const now = today()
  const month = now.slice(0, 7)
  const lastDay = dayAdd(`${month}-01`, -1)
  const last = lastDay.slice(0, 7)
  // 从三个月前的 1 号下午开始统计：不管今天几号，近 30 天都能往前翻两次，翻完一定在别的月份
  const before = dayAdd(`${last}-01`, -1).slice(0, 7)
  const first = dayAdd(`${before}-01`, -1).slice(0, 7)
  const start = `${first}-01`
  const a = person(root, '甲', '甲员工')
  const b = person(root, '乙', '乙员工')
  person(root, '丙', '丙员工')
  const days = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)), 0)).getUTCDate()
  const short = (m: string) => `${Number(m.slice(5))}月`
  fs.mkdirSync(path.join(state, '用量'), { recursive: true })
  fs.writeFileSync(path.join(state, '用量', '设置.json'), JSON.stringify({ 起算时刻: `${start}T15:00:00+08:00`, 时区: 'Asia/Shanghai', 算法版本: 1 }))
  writeUsageDay(state, `${last}-10`, { 员工: [{ ...a, 总量: 3_000_000 }, { ...b, 总量: 8_000_000 }] })
  writeUsageDay(state, `${last}-12`, { 员工: [{ ...a, 总量: 9_000_000 }] })
  writeUsageDay(state, now, { 状态: '未定稿', 更新时间: new Date().toISOString(), 员工: [{ ...a, 总量: 5_000_000 }] })
  L = await launch({ root, state })
  const settings = await openSettings(L)
  const cap = settings.locator('.chart .cap h4')
  const sum = settings.locator('.sw-head .sum')
  const by = (name: string) => settings.locator('.chart').getByRole('button', { name, exact: true })

  await expect(sum).toContainText('最近 30 天合计')
  await expect(by('近 30 天')).toHaveAttribute('aria-pressed', 'true')

  await by('按月').click()
  await expect(by('按月')).toHaveAttribute('aria-pressed', 'true')
  await expect(cap).toContainText(`${month.slice(0, 4)} 年 ${Number(month.slice(5))} 月`)
  await expect(settings.locator('.chart .xl span')).toHaveCount(days(month))
  await expect(settings.locator('.vsum .t')).toHaveText(`${short(month)} · 到今天`)
  await expect(settings.getByRole('button', { name: '下个月' })).toBeDisabled()
  await expect(settings.getByRole('button', { name: '下个月' })).toHaveCSS('opacity', '0.4')
  // 看着这个月刷新时不点名月份：跨月那一刻主进程就给新的一个月。点了某一天、翻到以前的月份就钉住
  const asked = await watchQueries(L)
  await refocus(settings)
  await expect.poll(asked).toEqual({ 按月: true })
  await settings.locator(`.chart .col[data-day="${now}"]`).click()
  await expect(settings.locator('.vsum .t')).toHaveText(`${label(now)} · 今天`)
  await refocus(settings)
  await expect.poll(asked).toEqual({ 按月: true, 月份: month, 选中日: now })

  await settings.getByRole('button', { name: '上个月' }).click()
  await expect(sum).toHaveText(`${short(last)}合计 20.0M`)
  await expect(settings.locator('.vsum .t')).toHaveText(`${short(last)} · 整月`)
  await expect(settings.locator('.vsum .n')).toHaveText('20.0M')
  await expect(settings.locator('.crow').nth(0)).toContainText('甲员工')
  await expect(settings.locator('.crow').nth(0)).toContainText('12.0M')
  await expect(settings.locator('.crow').nth(1)).toContainText('8.0M')
  await expect(settings.locator('.elist')).toContainText('另外 1 位这个月没用量')
  await settings.locator('.crow').first().click()
  await expect(settings.locator('.crow.open .minib i')).toHaveCount(days(last))

  // 点一天只看那天；点「看整月」、再点同一根，都回到整月。翻着旧月份时刷新，不跳回这个月
  const bar = settings.locator(`.chart .col[data-day="${last}-10"]`)
  await bar.click()
  await expect(settings.locator('.vsum .n')).toHaveText('11.0M')
  await expect(settings.locator('.elist')).toContainText('另外 1 位这天没用量')
  await settings.getByRole('button', { name: '看整月' }).click()
  await expect(settings.locator('.vsum .n')).toHaveText('20.0M')
  await bar.click()
  await expect(settings.locator('.vsum .t')).toHaveText(label(`${last}-10`))
  await bar.click()
  await expect(settings.locator('.vsum .t')).toHaveText(`${short(last)} · 整月`)
  await refocus(settings)
  await expect.poll(asked).toEqual({ 按月: true, 月份: last })
  await expect(settings.locator('.vsum .t')).toHaveText(`${short(last)} · 整月`)

  await by('近 30 天').click()
  await expect(sum).toContainText('最近 30 天合计')
  await expect(settings.locator('.vsum .t')).toHaveText(`${label(now)} · 今天`)
  await expect(settings.locator('.chart .col')).toHaveCount(30)
  // 近 30 天翻到以前再切「按月」，去图上最后一天所在的那个月，不是这个月
  await settings.getByRole('button', { name: '往前 30 天' }).click()
  await expect(cap).toContainText(`– ${label(dayAdd(now, -30))}`)
  await settings.getByRole('button', { name: '往前 30 天' }).click()
  const end = dayAdd(now, -60)
  expect(end.slice(0, 7)).not.toBe(month)
  await expect(cap).toContainText(`– ${label(end)}`)
  await by('按月').click()
  await expect(cap).toContainText(`${end.slice(0, 4)} 年 ${Number(end.slice(5, 7))} 月`)

  // 翻到开始统计的那个月：写明从哪天起，再往前点不动
  for (let m = end.slice(0, 7); m > first; ) {
    m = dayAdd(`${m}-01`, -1).slice(0, 7)
    await settings.getByRole('button', { name: '上个月' }).click()
    await expect(cap).toContainText(`${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月`)
  }
  await expect(sum).toHaveText(`${short(first)}合计 0 · ${label(start)}起`)
  await expect(settings.getByRole('button', { name: '上个月' })).toBeDisabled()
  await expect(settings.getByRole('button', { name: '上个月' })).toHaveCSS('opacity', '0.4')
})
