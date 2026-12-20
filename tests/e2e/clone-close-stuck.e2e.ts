import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, launch, seedEmployee, tmp, type Launched, profileTab } from './helpers'

// #81：卡住的旧任务不再挡住关闭分身；关的时候提醒一句有几件卡住的。对照：还等老板决定的任务仍拦住。

let run: Launched | undefined
test.afterEach(async () => {
  await run?.app.close()
  run = undefined
})

const ENV = { CREWDECK_TASKS: '1' }
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 8, 10, minutes, 0)).toISOString()

function task(n: number, over: Record<string, unknown> = {}) {
  return {
    编号: n, UUID: uuid(n), 标题: `第 ${n} 件`, 交代: '审代码', 方式: '只读',
    状态: '卡住', 子轮: 1, 已交给: 1, 顺序: n, 结束: at(n), ...over
  }
}

/** 给刚开出来的那个分身写台账；写完后重开 Crewdeck，调度启动时才会读到它。 */
function writeCloneLedger(root: string, tasks: unknown[]) {
  const base = path.join(root, '员工', '研发', '分身')
  const dirs = fs.readdirSync(base)
  if (dirs.length !== 1) throw new Error(`分身文件夹应当只有 1 个，实际 ${dirs.length}`)
  const dir = path.join(base, dirs[0]!)
  fs.mkdirSync(path.join(dir, '活'), { recursive: true })
  fs.writeFileSync(path.join(dir, '活', '台账.json'), JSON.stringify({
    版本: 1, 内部已接: 0, 已纠正: false, 活: tasks
  }, null, 2) + '\n')
}

const row = (page: Page, who: string) =>
  page.getByRole('navigation', { name: '员工' }).locator('.row').filter({ has: page.locator('.name', { hasText: new RegExp('^' + who + '$') }) })

async function start() {
  const place = { root: tmp('clone-stuck'), state: tmp('state') }
  seedEmployee(place.root, '研发', config({ 名字: '研发员工', 头衔: '打理演练项目' }), '我是研发员工。')
  acceptGuard(place, '研发')
  run = await launch({ ...place, env: ENV })
  const { page } = run
  await row(page, '研发员工').locator('.name').click()
  await page.locator('.pill').click()
  await profileTab(page, '设置')
  await page.getByRole('complementary', { name: '员工资料' }).getByRole('region', { name: '分身' })
    .getByRole('button', { name: '开分身' }).click()
  await expect(page.locator('.pill')).toContainText('研发员工 · 2')
  return place
}

async function restart(place: { root: string; state: string }) {
  await run!.app.close()
  run = await launch({ ...place, env: ENV })
  return run.page
}

async function clickCloseX(page: Page) {
  const clone = row(page, '研发员工 · 2')
  await clone.locator('..').hover()
  await clone.locator('..').getByRole('button', { name: '关掉 研发员工 · 2' }).click()
  return clone
}

test('两张卡住的旧审核卡不再挡住关闭分身：确认框提醒件数，点关掉就能关', async () => {
  const place = await start()
  writeCloneLedger(place.root, [
    task(1, { 标题: '审 vinext 操作响应部署标识代码', 内容: '额度用完了，约 13:20 恢复' }),
    task(2, { 标题: '审 vinext 图片路由修复代码', 内容: '额度用完了，约 13:20 恢复' })
  ])
  const page = await restart(place)
  const clone = await clickCloseX(page)
  const dialog = page.getByRole('dialog', { name: '关掉 研发员工 · 2？' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('它还有 2 件卡住的活')
  await expect(dialog).toContainText('关掉后这些活留在记录里，不会再自己接着跑。')
  await dialog.getByRole('button', { name: '关掉', exact: true }).click()
  await expect(clone).toHaveCount(0)
  await expect(dialog).toHaveCount(0)
})

test('对照：卡住但还等老板决定的任务，关闭保护继续拦住', async () => {
  const place = await start()
  writeCloneLedger(place.root, [
    task(1, { 标题: '审 vinext 操作响应部署标识代码', 内容: '额度用完了', 等老板定: '要不要换个大脑接着审？' })
  ])
  const page = await restart(place)
  const clone = await clickCloseX(page)
  await expect(page.locator('.banner.bad')).toContainText('它手上还有后台活')
  await expect(page.getByRole('dialog', { name: '关掉 研发员工 · 2？' })).toHaveCount(0)
  await expect(clone).toBeVisible()
})

test('分身还在干活、等你回答时，关闭确认框也同样提醒有几件卡住的', async () => {
  const place = await start()
  writeCloneLedger(place.root, [
    task(1, { 标题: '审 vinext 操作响应部署标识代码', 内容: '额度用完了，约 13:20 恢复' }),
    task(2, { 标题: '审 vinext 图片路由修复代码', 内容: '额度用完了，约 13:20 恢复' })
  ])
  const page = run!.page
  const clone = row(page, '研发员工 · 2')
  const id = (await clone.getAttribute('data-emp'))!

  // 在干活：让分身慢慢说，这一轮会一直开着
  await page.evaluate((who) => window.crewdeck.submit(who, '慢慢说'), id)
  await expect.poll(() => run!.fake.read().some((e) => e.类 === '一轮'), { timeout: 20_000 }).toBe(true)
  await clickCloseX(page)
  const working = page.getByRole('dialog', { name: '研发员工 · 2 还在干活' })
  await expect(working).toBeVisible()
  await expect(working).toContainText('它还有 2 件卡住的活')
  await expect(working).toContainText('关掉后这些活留在记录里，不会再自己接着跑。')
  await working.getByRole('button', { name: '先不关' }).click()
  await page.evaluate((who) => window.crewdeck.stop(who), id)
  await expect.poll(async () => (await page.evaluate((who) => window.crewdeck.runtime(who), id)).状态, { timeout: 20_000 }).toBe('空闲')

  // 等你回答：让它触一张确认卡，这一轮停在等你点
  await page.evaluate((who) => window.crewdeck.submit(who, '越界'), id)
  await expect(page.locator('.card-ask')).toBeVisible()
  await clickCloseX(page)
  const waiting = page.getByRole('dialog', { name: '研发员工 · 2 在等你回答' })
  await expect(waiting).toBeVisible()
  await expect(waiting).toContainText('它还有 2 件卡住的活')
  await waiting.getByRole('button', { name: '先不关' }).click()
  await expect(clone).toBeVisible()
})