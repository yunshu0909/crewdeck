import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { BEFORE_FALLBACK, config, launch, profileTab, seedEmployee, tmp, type Launched } from './helpers'

// 0.8.2 第 3 件：例行任务。时钟用 CREWDECK_NOW / __crewdeckSetNow 拨，不真等；员工目录、状态目录、大脑都是临时的假的。

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

const FILE = '- 每天 11:05 把日报发给我\n- 每周三 9点30分 整理记忆\n- 每天 99:00 坏掉的一条\n'

function seed(text = FILE) {
  const root = tmp('root')
  const state = tmp('state')
  const log = path.join(tmp('notify'), 'log.jsonl')
  const dirs: Record<string, string> = {}
  for (const n of ['甲', '乙']) {
    dirs[n] = seedEmployee(root, n, config({ 名字: `${n}员工`, 工作目录: '{根}/项目' }), `我是${n}员工。`)
    acceptGuard({ root, state }, n)
  }
  fs.mkdirSync(path.join(root, '项目'), { recursive: true })
  fs.writeFileSync(path.join(dirs['甲']!, '例行任务.md'), text)
  return { root, state, log, dirs }
}
const open = async (s: ReturnType<typeof seed>, now: string) => {
  L = await launch({ root: s.root, state: s.state, env: { CREWDECK_NOTIFY_LOG: s.log, CREWDECK_NOW: now } })
  return L
}
const setNowAndTick = async (l: Launched, now: string) => {
  await l.app.evaluate(async (_e, n) => {
    const g = globalThis as unknown as { __crewdeckSetNow: (s: string) => void; __crewdeckTickRoutines: () => Promise<void> }
    g.__crewdeckSetNow(n)
    await g.__crewdeckTickRoutines()
  }, now)
}
const entries = (dir: string) => {
  const f = path.join(dir, '对话', '0001.jsonl')
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { 类: string; 内容: unknown; 例行任务?: { 事: string; 补跑?: boolean } }) : []
}
const routineRuns = (dir: string) => entries(dir).filter((e) => e.类 === '你' && e.例行任务)
const notes = (log: string) => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : [])

test('T1 资料里「例行任务」一块：每条什么时候、干什么、开关；读不懂的写原因没有开关；关掉开关记下；创建例行任务只预填半句', async () => {
  const s = seed()
  const l = await open(s, '2026-11-29T10:00:00')
  const { page } = l
  await page.locator('.row[data-emp="甲"]').click()
  await page.locator('.pill').click()
  await profileTab(page, '资料库')
  const panel = page.getByRole('complementary', { name: '员工资料' })
  const block = panel.getByRole('region', { name: '例行任务' })
  await expect(block).toContainText('每天 11:05')
  await expect(block).toContainText('把日报发给我')
  await expect(block).toContainText('每周三 9:30')
  await expect(block).toContainText('读不懂：时间不对')
  await expect(block).not.toContainText('想加、想改时间，跟它说一句')
  const sw = block.getByRole('switch', { name: '停用例行任务：把日报发给我' })
  await expect(sw).toHaveAttribute('aria-checked', 'true')
  await expect(block.getByRole('switch')).toHaveCount(2) // 读不懂的那条没有开关
  await sw.click()
  await expect(block.getByRole('switch', { name: '开启例行任务：把日报发给我' })).toHaveAttribute('aria-checked', 'false')
  // 员工自己的文件一个字没动
  expect(fs.readFileSync(path.join(s.dirs['甲']!, '例行任务.md'), 'utf8')).toBe(FILE)
  await block.getByRole('button', { name: '＋ 新建' }).click()
  await expect(page.getByLabel('输入框')).toHaveValue('我想要一个例行任务：每天 ')
  // 乙没有例行任务
  await page.locator('.row[data-emp="乙"]').click()
  await profileTab(page, '资料库')
  await expect(panel.getByRole('region', { name: '例行任务' })).toContainText('还没有')
})

test('T2 到点（窗口已关、员工不在眼前）：对话里出现带「例行任务」小标签的话、员工做了、弹了「做完了」通知；不重复', async () => {
  const s = seed()
  const l = await open(s, '2026-11-29T11:04:00')
  const { page } = l
  await page.locator('.row[data-emp="乙"]').click()
  await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close()) // 关窗口不退出
  await l.app.evaluate(() => (globalThis as unknown as { __crewdeckSetFront: (v: boolean) => void }).__crewdeckSetFront(false))
  await setNowAndTick(l, '2026-11-29T11:04:50') // 一直开着，隔得近
  await setNowAndTick(l, '2026-11-29T11:05:20')
  await expect.poll(() => entries(s.dirs['甲']!).filter((e) => e.类 === '员工').length, { timeout: 15000 }).toBeGreaterThan(0)
  const runs = routineRuns(s.dirs['甲']!)
  expect(runs).toHaveLength(1)
  expect(runs[0]!.内容).toBe('到点了：把日报发给我。这是例行任务，做完直接告诉老板结果')
  expect(runs[0]!.例行任务).toMatchObject({ 事: '把日报发给我', 补跑: false })
  await expect.poll(() => notes(s.log).filter((x) => x.通知)).toHaveLength(1)
  expect(notes(s.log).find((x) => x.通知)).toMatchObject({ 通知: { 种类: '例行', 标题: '甲员工 · 例行', 静音: true } })
  await setNowAndTick(l, '2026-11-29T11:06:00')
  await setNowAndTick(l, '2026-11-29T11:30:00')
  expect(routineRuns(s.dirs['甲']!)).toHaveLength(1)
  // 点开它看到小标签
  await l.app.evaluate(() => (globalThis as unknown as { __crewdeckSetFront: (v: boolean) => void }).__crewdeckSetFront(true))
  await page.locator('.row[data-emp="甲"]').click()
  await expect(page.locator('[data-routine-tag]')).toHaveText('例行任务')
})

test('T3 退出（⌘Q）再打开跨过到点：补跑一次，标「补跑」；错过两天也只补一次', async () => {
  const s = seed()
  let l = await open(s, '2026-11-29T11:04:00')
  await setNowAndTick(l, '2026-11-29T11:04:30') // 第一次看到
  await l.app.close()
  L = undefined
  l = await open(s, '2026-12-01T11:30:00') // 错过 11-29（没跑）、11-30、12-01 三次
  await expect.poll(() => entries(s.dirs['甲']!).filter((e) => e.类 === '员工').length, { timeout: 15000 }).toBeGreaterThan(0)
  const runs = routineRuns(s.dirs['甲']!)
  expect(runs).toHaveLength(1)
  expect(runs[0]!.例行任务).toMatchObject({ 事: '把日报发给我', 补跑: true })
  await l.page.locator('.row[data-emp="甲"]').click()
  await expect(l.page.locator('[data-routine-tag]')).toHaveText('例行任务 · 补跑')
})

test('T4 停用了的不跑；它在干活时到点：排队，停下后才发', async () => {
  const s = seed()
  const l = await open(s, '2026-11-29T11:04:00')
  const { page } = l
  await page.locator('.row[data-emp="甲"]').click()
  await page.locator('.pill').click()
  await profileTab(page, '资料库')
  const block = page.getByRole('complementary', { name: '员工资料' }).getByRole('region', { name: '例行任务' })
  await setNowAndTick(l, '2026-11-29T11:04:30')
  await block.getByRole('switch', { name: '停用例行任务：把日报发给我' }).click()
  await setNowAndTick(l, '2026-11-29T11:05:20')
  expect(routineRuns(s.dirs['甲']!)).toHaveLength(0) // 停用的不跑
  await block.getByRole('switch', { name: '开启例行任务：把日报发给我' }).click()
  // 明天 11:05 它正好在干活
  await page.getByLabel('输入框').fill('慢慢来慢')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.getByRole('button', { name: '停下' })).toBeVisible()
  await setNowAndTick(l, '2026-11-30T11:04:50') // 一直开着，隔得近
  await setNowAndTick(l, '2026-11-30T11:05:20')
  expect(routineRuns(s.dirs['甲']!)).toHaveLength(0) // 排着队
  await page.getByRole('button', { name: '停下' }).click()
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible(BEFORE_FALLBACK)
  await setNowAndTick(l, '2026-11-30T11:06:00')
  await expect.poll(() => routineRuns(s.dirs['甲']!).length, { timeout: 15000 }).toBe(1)
  expect(routineRuns(s.dirs['甲']!)[0]!.例行任务!.补跑).toBe(false) // 排队不是补跑
})

async function profile(page: Page) {
  await page.locator('.row[data-emp="甲"]').click()
  await page.locator('.pill').click()
  await profileTab(page, '资料库')
  return page.getByRole('region', { name: '例行任务' })
}

test('D1～D3、D7～D9 常显、键盘和三种取消，坏条目也可删，删光后重开到点不跑', async () => {
  const text = '# 任务\r\n- 每天 11:05 日报\r\n- 读书'
  const s = seed(text)
  const file = path.join(s.dirs['甲']!, '例行任务.md')
  const { page } = await open(s, '2026-11-29T11:04:00')
  const block = await profile(page)
  const del = block.getByRole('button', { name: '删除例行任务：日报' })
  await expect(del).toHaveText('删除')
  const dialog = page.getByRole('dialog', { name: '删掉这条例行任务？' })
  await block.getByRole('button', { name: '＋ 新建' }).focus()
  await page.keyboard.press('Tab')
  await expect(del).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog).toContainText('每天 11:05 · 日报')
  await expect(del).toHaveAttribute('aria-expanded', 'true')
  const cancel = dialog.getByRole('button', { name: '先不删' })
  await expect(cancel).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(del).toBeFocused()
  await del.click()
  await expect(cancel).toBeFocused()
  await page.mouse.click(20, 100)
  await expect(del).toBeFocused()
  await del.click()
  await cancel.click()
  await expect(del).toBeFocused()
  expect(fs.readFileSync(file, 'utf8')).toBe(text)
  await del.click()
  await dialog.getByText('删掉', { exact: true }).click()
  await expect(del).toHaveCount(0)
  expect(fs.readFileSync(file, 'utf8')).toBe('# 任务\r\n- 读书')
  await block.getByRole('button', { name: '删除例行任务：读书' }).click()
  await expect(dialog).toContainText('读不懂：读书')
  await dialog.getByText('删掉', { exact: true }).click()
  await expect(block).toContainText('还没有')
  expect(fs.readFileSync(file, 'utf8')).toBe('# 任务\r\n')
  await L!.app.close()
  const next = await open(s, '2026-11-29T11:04:30')
  await expect(await profile(next.page)).toContainText('还没有')
  await setNowAndTick(next, '2026-11-29T11:06:00')
  expect(routineRuns(s.dirs['甲']!)).toHaveLength(0)
})

test('D5、D6、D10 长原文限两行，员工改行后刷新，写不进可原地重试', async () => {
  const long = '长文abc'.repeat(40)
  const text = '- 每天 9:00 ' + long
  const s = seed(text)
  const file = path.join(s.dirs['甲']!, '例行任务.md')
  const { page } = await open(s, '2026-11-29T10:00:00')
  const block = await profile(page)
  const del = block.getByRole('button', { name: /^删除例行任务/ })
  await expect(del).toBeVisible()
  await del.click()
  const dialog = page.getByRole('dialog', { name: '删掉这条例行任务？' })
  const preview = dialog.getByText('每天 9:00 · ' + long)
  await expect(preview).toBeVisible()
  expect(await preview.evaluate(e => e.scrollHeight > e.clientHeight && e.clientHeight <= 37)).toBe(true)
  const changed = '- 每天 10:00 新任务'
  fs.writeFileSync(file, changed)
  await dialog.getByText('删掉', { exact: true }).click()
  await expect(dialog).toContainText('这条已经不在了')
  await expect(block).toContainText('新任务')
  const ack = dialog.getByText('知道了')
  await expect(ack).toBeFocused()
  await expect(ack).toHaveCSS('outline-style', 'solid')
  await ack.click()
  await del.click()
  fs.chmodSync(file, 0o444)
  await dialog.getByText('删掉', { exact: true }).click()
  await expect(dialog).toContainText('只读')
  await expect(block).toContainText('新任务')
  expect(fs.readFileSync(file, 'utf8')).toBe(changed)
  fs.chmodSync(file, 0o644)
  await dialog.getByText('再删一次').click()
  await expect(block).toContainText('还没有')
  expect(fs.readFileSync(file, 'utf8')).toBe('')
})

test('D4 总管也能删，等待写盘时不能重复确认、Esc 或点外面收起，分身无例行任务', async () => {
  const s = seed()
  const { app, page } = await open(s, '2026-11-29T10:00:00')
  await page.getByRole('button', { name: '+ 总管' }).click()
  await expect(page.locator('.chief.sel')).toBeVisible()
  const file = path.join(s.root, '员工', '总管', '例行任务.md')
  fs.writeFileSync(file, '- 每天 9:00 总管日报')
  await page.locator('.pill').click()
  await profileTab(page, '资料库')
  await page.getByRole('button', { name: '删除例行任务：总管日报' }).click()
  // 只推迟本窗口的调用，放行后仍走真正的主进程处理器。
  await app.evaluate(({ ipcMain }) => {
    const channel = 'crewdeck:delete-routine'
    type Handler = (e: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown
    const handler = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers.get(channel)!
    const wait = new Promise<void>(resolve => { Object.assign(globalThis, { resumeDelete: resolve }) })
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, async (event, ...args) => {
      await wait
      return handler(event, ...args)
    })
  })
  const dialog = page.getByRole('dialog', { name: '删掉这条例行任务？' })
  await dialog.getByText('删掉', { exact: true }).click()
  await expect(dialog.getByText('正在删…')).toBeDisabled()
  await expect(dialog.getByText('先不删')).toBeDisabled()
  await page.keyboard.press('Escape')
  await page.mouse.click(20, 100)
  await expect(dialog).toBeVisible()
  await app.evaluate(() => (globalThis as unknown as { resumeDelete: () => void }).resumeDelete())
  await expect(dialog).toHaveCount(0)
  const block = page.getByRole('region', { name: '例行任务' })
  await expect(block).toContainText('还没有')
  expect(fs.readFileSync(file, 'utf8')).toBe('')
  await page.locator('.row[data-emp="甲"]').click()
  await profileTab(page, '设置')
  await page.getByRole('region', { name: '分身' }).getByRole('button', { name: '开分身' }).click()
  await expect(page.locator('.pill')).toContainText('甲员工 · 2')
  await page.locator('.pill').click()
  await profileTab(page, '设置')
  await expect(page.getByRole('region', { name: '分身' })).toContainText('当前')
  await expect(block).toHaveCount(0)
})
