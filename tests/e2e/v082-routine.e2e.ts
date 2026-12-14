import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, launch, seedEmployee, tmp, type Launched } from './helpers'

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
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
  await setNowAndTick(l, '2026-11-30T11:06:00')
  await expect.poll(() => routineRuns(s.dirs['甲']!).length, { timeout: 15000 }).toBe(1)
  expect(routineRuns(s.dirs['甲']!)[0]!.例行任务!.补跑).toBe(false) // 排队不是补跑
})
