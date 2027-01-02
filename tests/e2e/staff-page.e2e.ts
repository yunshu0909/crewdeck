import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { BRAIN_UP, config, launch, openSettings, seedEmployee, tmp, type Launched } from './helpers'
import { acceptGuard } from '../../src/main/employees/guard'
import { beijingDay } from '../../src/main/usage/day'
import { rootKey } from '../../src/main/paths'

// 设置里「员工」页（#165）：从真入口点进去，数据都造在临时目录。

const NOW = '2026-12-30T22:10:00+08:00'
let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

let seq = 0
const said = (day: string, n = 1) => Array.from({ length: n }, () => ({ 序号: ++seq, 时间: new Date(`${day}T12:00:00+08:00`).toISOString(), 类: '你', 内容: '原话' }))
const person = (root: string, id: string, lines: unknown[] = []) =>
  seedEmployee(root, id, config({ 名字: id, 头衔: '试做一件小事', 工作目录: '{根}/项目' }), `我是${id}。`, lines)
/** 入职那天先有文件夹、再记一笔入职。 */
const hire = (root: string, state: string, rows: Record<string, string>) => {
  for (const [id, day] of Object.entries(rows)) fs.utimesSync(path.join(root, '员工', id), new Date(`${day}T10:00:00+08:00`), new Date(`${day}T10:00:00+08:00`))
  fs.writeFileSync(path.join(state, '入职记录.json'),
    JSON.stringify({ [rootKey({ root, state })]: Object.entries(rows).map(([id, day]) => ({ id, 名字: id, 头衔: '', 时间: `${day}T04:00:00.000Z` })) }))
}

async function openStaff(l: Launched): Promise<Page> {
  const settings = await openSettings(l)
  await settings.getByRole('button', { name: '员工', exact: true }).click()
  return settings
}
const row = (s: Page, name: string) => s.locator('.er', { has: s.locator(`.nm b[title="${name}"]`) })
const group = (s: Page, name: string) => s.getByRole('group', { name, exact: true })
const reads = (l: Launched) => l.app.evaluate(({ app }) => app.getAppMetrics().filter((m) => m.name === 'Crewdeck Staff Page' || m.serviceName === 'Crewdeck Staff Page').length)

test('S1 打开设置还停在用量；「员工」按上次找它分段，点开看细账，换月份、按部门都留得住', async () => {
  const [root, state] = [tmp('root'), tmp('state')]
  person(root, '甲', [...said('2026-11-29', 23), ...said('2026-12-10', 30), ...said('2026-12-30', 99)])
  person(root, '乙', said('2026-12-12', 11))
  person(root, '丙', said('2026-11-30', 7))
  person(root, '丁')
  hire(root, state, { 丁: '2026-12-29', 乙: '2026-12-10' })
  L = await launch({ root, state, env: { CREWDECK_NOW: NOW } })
  const settings = await openSettings(L)
  await expect(settings.locator('.sw-head h2')).toHaveText('用量')
  await settings.getByRole('button', { name: '员工', exact: true }).click()

  await expect(settings.locator('.staff-sum b')).toHaveText('4 位员工，这 7 天你找过 1 位')
  await expect(settings.locator('.staff-sum span')).toContainText('12 月你说的话里，92% 是跟甲说的。这个月没找过的：丙')
  await expect(settings.locator('.sum')).toHaveText('22:10 更新')
  await expect(group(settings, '这 7 天找过').locator('.er')).toHaveText([/甲.*2 天今天/])
  await expect(group(settings, '这 7 天没找').locator('.er')).toHaveText([/乙12-10 来1 天12-12/])
  await expect(group(settings, '这个月没找过')).toContainText(/丙0 天11-30/)
  await expect(group(settings, '刚来，还没找过')).toContainText(/丁12-29 来0 天没找过/)

  await row(settings, '甲').click()
  await expect(settings.locator('.det .fs')).toContainText('129 句12 月你说的，占 92%')
  await expect(settings.locator('.det .fs > span')).toHaveCount(5)
  await expect(settings.locator('.det .ax')).toContainText('今天')

  const back = settings.getByRole('button', { name: '上个月' })
  const next = settings.getByRole('button', { name: '下个月' })
  await expect(next).toBeDisabled()
  await settings.getByRole('button', { name: '按部门' }).click()
  await back.click()
  await expect(settings.locator('.staff-mo b')).toHaveText('2026 年 11 月')
  await expect(settings.locator('.staff-sum b')).toContainText('11 月你找过 2 位')
  await expect(settings.getByRole('button', { name: '按部门' })).toHaveAttribute('aria-pressed', 'true')
  await expect(settings.locator('.det .fs')).toContainText('23 句11 月你说的，占 77%')
  await expect(settings.locator('.det .fs')).toContainText('—Token 还没开始统计')
  await expect(row(settings, '丁')).toHaveCount(0)
  await expect(back).toBeDisabled()
  await next.click()
  await expect(settings.locator('.staff-mo b')).toHaveText('2026 年 12 月')
  await row(settings, '甲').click()
  await expect(settings.locator('.det')).toHaveCount(0)
})

test('S2 去找它：主窗口选中那位、原来没发完的字还在；说过一句再切回来，它挪到最上面一段', async () => {
  const [root, state] = [tmp('root'), tmp('state')]
  const ago = beijingDay(Date.now() - 20 * 86_400_000)
  person(root, '常找', said(beijingDay()))
  person(root, '很久没找', said(ago))
  for (const id of ['常找', '很久没找']) acceptGuard({ root, state }, id)
  L = await launch({ root, state })
  const { page } = L
  const box = page.getByLabel('输入框', { exact: true })
  await page.locator('.list .row', { hasText: '常找' }).first().click()
  await box.fill('还没发完的半句')
  const settings = await openStaff(L)
  const first = group(settings, '这 7 天找过')
  await expect(first.locator('.er')).toHaveCount(1)
  await row(settings, '很久没找').click()
  await settings.getByRole('button', { name: '去找它' }).click()
  await expect(page.locator('.pill-name')).toContainText('很久没找')
  expect(settings.isClosed()).toBe(false)

  await box.fill('【Crewdeck 员工页】最近怎么样')
  await page.keyboard.press('Enter')
  await expect(page.locator('.me[data-seq]', { hasText: '最近怎么样' })).toBeVisible(BRAIN_UP)
  await settings.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(first.locator('.er')).toHaveCount(2)
  await expect(first).toContainText(/很久没找.*今天/)
  await page.locator('.list .row', { hasText: '常找' }).first().click()
  await expect(box).toHaveValue('还没发完的半句')
})

test('S3 有一位没读到：不写 0、单独一段，再读一次能回来；刚被删的点「去找它」有说法，名单跟着更新；整个打不开写原因', async () => {
  const [root, state] = [tmp('root'), tmp('state')]
  person(root, '好的', said('2026-12-30'))
  const bad = person(root, '坏的', said('2026-12-29'))
  const gone = person(root, '要删的', said('2026-12-28'))
  const file = path.join(bad, '对话', '0001.jsonl')
  fs.renameSync(file, path.join(bad, '挪走'))
  fs.symlinkSync(path.join(bad, '挪走'), file)
  L = await launch({ root, state, env: { CREWDECK_NOW: NOW } })
  const settings = await openStaff(L)
  await expect(group(settings, '没读到').locator('.er')).toHaveText(['坏的没读到再读一次'])
  await expect(settings.locator('.staff-sum')).toContainText('另有 1 位没读到，没算进来。')
  fs.rmSync(file)
  fs.renameSync(path.join(bad, '挪走'), file)
  await settings.getByRole('button', { name: '再读一次' }).click()
  await expect(group(settings, '这 7 天找过')).toContainText(/坏的.*昨天/)
  await expect(settings.locator('.staff-sum')).not.toContainText('没读到')

  await row(settings, '要删的').click()
  fs.renameSync(gone, path.join(tmp('trash'), '要删的'))
  await settings.getByRole('button', { name: '去找它' }).click()
  await expect(settings.locator('.det')).toContainText('它刚被删掉了')
  await expect(row(settings, '要删的')).toHaveCount(0, { timeout: 8000 })

  const files = ['好的', '坏的'].map((id) => path.join(root, '员工', id, '对话', '0001.jsonl'))
  const texts = files.map((f) => fs.readFileSync(f, 'utf8'))
  files.forEach((f, i) => fs.writeFileSync(f, texts[i]!.slice(0, 40)))
  await settings.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(settings.locator('.staff-void')).toContainText('名单读到了，可每位的对话记录都打不开或不完整')
  files.forEach((f, i) => fs.writeFileSync(f, texts[i]!))

  fs.renameSync(path.join(root, '员工'), path.join(root, '挪走了'))
  await settings.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(settings.locator('.staff-body')).toContainText('没读到员工的记录')
  await expect(settings.locator('.staff-body')).not.toContainText('0 位')
  fs.renameSync(path.join(root, '挪走了'), path.join(root, '员工'))
  await settings.getByRole('button', { name: '再读一次' }).click()
  await expect(settings.locator('.staff-sum b')).toContainText('你找过 2 位')
})

test('S5 只有定时的上个月翻得到；部门记录坏了只影响按部门；那位读不出时留在上个月；人删了，选中的月份才跟着回来', async () => {
  const [root, state] = [tmp('root'), tmp('state')]
  const timer = { ...said('2026-11-20')[0], 例行任务: { 事: '看一眼' } }
  const old = person(root, '老的', [timer, ...said('2026-12-30')])
  person(root, '新的', said('2026-12-29'))
  hire(root, state, { 新的: '2026-12-20' })
  L = await launch({ root, state, env: { CREWDECK_NOW: NOW } })
  const settings = await openStaff(L)
  const again = () => settings.evaluate(() => window.dispatchEvent(new Event('focus')))
  const sum = settings.locator('.staff-sum')
  await expect(sum).toContainText('2 位员工，这 7 天你找过 2 位')

  const dept = path.join(state, '部门', `${createHash('sha256').update(rootKey({ root, state })).digest('hex').slice(0, 32)}.json`)
  fs.mkdirSync(path.dirname(dept), { recursive: true })
  fs.writeFileSync(dept, '{')
  await again()
  await settings.getByRole('button', { name: '按部门' }).click()
  await expect(settings.locator('.staff-box')).toHaveText('部门的记录没读到，分不出谁在哪个部门再读一次')
  await settings.getByRole('button', { name: '按上次找它' }).click()
  await expect(group(settings, '这 7 天找过').locator('.er')).toHaveCount(2)
  await settings.getByRole('button', { name: '按部门' }).click()
  fs.rmSync(dept)
  await settings.getByRole('button', { name: '再读一次' }).click()
  await expect(group(settings, '没分部门').locator('.er')).toHaveCount(2)
  await settings.getByRole('button', { name: '按上次找它' }).click()

  await settings.getByRole('button', { name: '上个月' }).click()
  await expect(sum).toContainText('1 位员工，11 月你找过 0 位')
  await row(settings, '老的').click()
  await expect(settings.locator('.det .fs')).toContainText('1 次自己定时跑')
  await expect(settings.getByRole('button', { name: '上个月' })).toBeDisabled()

  // 后台活的开工对话坏了：写日期不明；只补回那份对话，切回来就对
  const job = '00000000-0000-4000-8000-000000000010'
  const start = path.join(old, '活', job, '对话', '0001.jsonl')
  fs.mkdirSync(path.dirname(start), { recursive: true })
  fs.writeFileSync(start, '{"序')
  fs.writeFileSync(path.join(old, '活', '台账.json'), JSON.stringify({ 版本: 1, 内部已接: 0, 已纠正: false, 活: [{ 编号: 1, UUID: job, 标题: '一件', 交代: '做', 方式: '只读', 状态: '做完', 子轮: 0, 已交给: 0, 顺序: 0, 经过: [{ 时间: '2026-11-30T15:59:59.999Z', 状态: '排队' }] }] }))
  await again()
  await expect(settings.locator('.det .fs')).toContainText('0 件派到后台，1 件日期不明')
  await settings.getByRole('button', { name: '下个月' }).click()
  await expect(settings.locator('.det .fs')).toContainText('0 件派到后台，1 件日期不明')
  fs.writeFileSync(start, `${JSON.stringify({ ...said('2026-12-01')[0], 时间: '2026-11-30T16:00:01.000Z' })}\n`)
  await again()
  await expect(settings.locator('.det .fs')).toContainText('1 件派到后台')
  await expect(settings.locator('.det .fs')).not.toContainText('日期不明')
  await settings.getByRole('button', { name: '上个月' }).click()
  await expect(settings.locator('.det .fs')).toContainText('0 件派到后台')
  await expect(settings.locator('.det .fs')).not.toContainText('日期不明')

  // 只是读不出，不是人没了：留在 11 月
  const file = path.join(old, '对话', '0001.jsonl')
  const text = fs.readFileSync(file, 'utf8')
  fs.writeFileSync(file, text.slice(0, 10))
  await again()
  await expect(sum).toContainText('1 位员工，没读到')
  await settings.getByRole('button', { name: '按部门' }).click()
  await expect(settings.locator('.staff-body')).toContainText('没分部门1 位，没读到')
  await expect(settings.locator('.staff-body')).not.toContainText('0 位')
  await settings.getByRole('button', { name: '按上次找它' }).click()
  await expect(settings.locator('.staff-mo b')).toHaveText('2026 年 11 月')
  fs.writeFileSync(file, text)
  await settings.getByRole('button', { name: '再读一次' }).click()
  await expect(sum).toContainText('1 位员工，11 月你找过 0 位')
  await expect(settings.locator('.staff-mo b')).toHaveText('2026 年 11 月')

  fs.renameSync(old, path.join(tmp('trash'), '老的'))
  await again()
  await expect(settings.locator('.staff-mo b')).toHaveText('2026 年 12 月')
  await expect(sum).toContainText('1 位员工，这 7 天你找过 1 位')
})

test('S4 数得慢时先出名单、写正在数，数完换成真的；切走就停下，不留后台程序', async () => {
  const [root, state] = [tmp('root'), tmp('state')]
  person(root, '甲', said('2026-12-30'))
  L = await launch({ root, state, env: { CREWDECK_NOW: NOW } })
  await L.app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => Promise<unknown>> })._invokeHandlers
    const real = handlers.get('crewdeck:usage-staff')!
    let first = true
    ipcMain.removeHandler('crewdeck:usage-staff')
    ipcMain.handle('crewdeck:usage-staff', async (...a) => {
      if (first) { first = false; await new Promise((r) => setTimeout(r, 3000)) }
      return real(...a)
    })
  })
  const settings = await openStaff(L)
  await expect(settings.locator('.staff-sum')).toContainText('正在数这个月的记录…')
  await expect(settings.locator('.er')).toHaveText(['甲'])
  await expect(settings.getByRole('button', { name: '按部门' })).toBeDisabled()
  await expect(settings.locator('.staff-body')).not.toContainText('0 天')
  await expect(settings.locator('.staff-sum b')).toHaveText('1 位员工，这 7 天你找过 1 位', { timeout: 8000 })
  await expect.poll(() => reads(L!)).toBe(1)
  await settings.getByRole('button', { name: '额度', exact: true }).click()
  await expect.poll(() => reads(L!)).toBe(0)
  await settings.getByRole('button', { name: '员工', exact: true }).click()
  await expect(settings.locator('.staff-sum b')).toHaveText('1 位员工，这 7 天你找过 1 位')
  await settings.close()
  await expect.poll(() => reads(L!)).toBe(0)
})

/** 数数那一步卡住，放行才往下走；返回怎么放行。 */
const hold = (l: Launched) => l.app.evaluate(({ ipcMain }) => {
  const g = globalThis as unknown as { __let?: () => void }
  const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => Promise<unknown>> })._invokeHandlers
  const real = handlers.get('crewdeck:usage-staff')!
  const gate = new Promise<void>((r) => { g.__let = r })
  ipcMain.removeHandler('crewdeck:usage-staff')
  ipcMain.handle('crewdeck:usage-staff', async (...a) => { await gate; return real(...a) })
})
const release = (l: Launched) => l.app.evaluate(() => (globalThis as unknown as { __let: () => void }).__let())
/** 点「员工」，量到下面出现第一位要多少毫秒（在页面里量，不算测试程序来回的时间）。 */
const firstRow = (s: Page) => s.evaluate(() => new Promise<number>((done) => {
  const t = performance.now()
  const look = () => { if (document.querySelector('.staff-box .er')) { watch.disconnect(); done(performance.now() - t) } }
  const watch = new MutationObserver(look)
  watch.observe(document.body, { childList: true, subtree: true })
  ;[...document.querySelectorAll<HTMLButtonElement>('.sw-nav button')].find((b) => b.textContent === '员工')!.click()
}))

test('S6 点进来不空白：头一次先出名单；切走、关窗口再回来先出上次的数字，数完换成新的；隔天的不拿来用', async () => {
  const [root, state] = [tmp('root'), tmp('state')]
  const dir = person(root, '甲', said('2026-12-30'))
  person(root, '乙', said('2026-12-20'))
  hire(root, state, { 甲: '2026-11-01', 乙: '2026-11-01' })
  L = await launch({ root, state, env: { CREWDECK_NOW: NOW } })
  let settings = await openSettings(L)
  const sum = settings.locator('.staff-sum')

  await hold(L)
  expect(await firstRow(settings)).toBeLessThan(900) // 以前固定等满 1 秒
  await expect(sum).toContainText('正在数这个月的记录…')
  await expect(settings.locator('.er')).toHaveText(['甲', '乙'])
  await release(L)
  await expect(sum).toContainText('2 位员工，这 7 天你找过 1 位')

  // 切走再回来：数数还卡着，也先看到上次的
  await settings.getByRole('button', { name: '额度', exact: true }).click()
  fs.appendFileSync(path.join(dir, '..', '乙', '对话', '0001.jsonl'), said('2026-12-30').map((x) => JSON.stringify(x)).join('\n') + '\n')
  await hold(L)
  expect(await firstRow(settings)).toBeLessThan(900)
  await expect(sum).toContainText('2 位员工，这 7 天你找过 1 位')
  await release(L)
  await expect(sum).toContainText('2 位员工，这 7 天你找过 2 位')

  // 关掉设置再打开，也一样
  await settings.close()
  settings = await openSettings(L)
  await hold(L)
  await firstRow(settings)
  await expect(settings.locator('.staff-sum')).toContainText('2 位员工，这 7 天你找过 2 位')
  await release(L)

  // 过了零点：昨天数的不拿来用，照头一次先出名单
  await settings.getByRole('button', { name: '额度', exact: true }).click()
  await L.app.evaluate(() => (globalThis as unknown as { __crewdeckSetNow(iso: string): void }).__crewdeckSetNow('2026-12-31T00:05:00+08:00'))
  await hold(L)
  await firstRow(settings)
  await expect(settings.locator('.staff-sum')).toContainText('正在数这个月的记录…')
  await release(L)
  await expect(settings.locator('.staff-sum')).toContainText('2 位员工，这 7 天你找过 2 位')
})

test('S7 员工文件夹打不开：点进来直接写原因，不空白、不闪旧数字和 0 位员工；读回来再挪走还认得；真没有员工也马上说清', async () => {
  const [root, state] = [tmp('root'), tmp('state')]
  person(root, '甲', said('2026-12-30'))
  L = await launch({ root, state, env: { CREWDECK_NOW: NOW } })
  const settings = await openSettings(L)
  const [home, away] = [path.join(root, '员工'), path.join(root, '挪走的')]
  const body = settings.locator('.staff-body'), sum = settings.locator('.staff-sum')
  const enter = async () => {
    await settings.getByRole('button', { name: '额度', exact: true }).click()
    await hold(L!)
    await settings.getByRole('button', { name: '员工', exact: true }).click()
  }
  /** 数数还卡着，就已经写着原因、有重试；放行后还是它。 */
  const broken = async () => {
    await enter()
    await expect(body).toContainText('文件夹打不开')
    await expect(body.getByRole('button')).toHaveText('正在读…')
    await expect(body).not.toContainText('位员工')
    await release(L!)
    await expect(body.getByRole('button')).toHaveText('再读一次')
    await expect(body).toContainText('文件夹打不开')
  }
  // 没有上次的数字
  fs.renameSync(home, away)
  await broken()
  fs.renameSync(away, home)
  await body.getByRole('button').click()
  await expect(sum).toContainText('1 位员工，这 7 天你找过 1 位')
  // 有上次的数字
  fs.renameSync(home, away)
  await broken()
  // 文件夹在、真没有员工：不空白，数完还是这句
  fs.mkdirSync(home)
  await enter()
  await expect(sum).toContainText('0 位员工')
  await expect(sum).not.toContainText('正在数')
  await release(L)
  await expect(sum).toContainText('0 位员工')
  // 上次数到 0 位，再挪走
  fs.rmdirSync(home)
  await broken()
})
