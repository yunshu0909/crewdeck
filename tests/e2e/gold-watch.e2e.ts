import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { BEFORE_FALLBACK, config, launch, profileTab, seedEmployee, tmp, type Launched } from './helpers'

// 出事就叫你（定稿 specs/出事就叫你/定稿/）：时钟用 CREWDECK_NOW 拨，行情读临时文件，大脑是假的，全程不联网。

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

const NAME = '行情盯盘研究员'
const TEXT = '行情：金价\n- 涨跌满 2%\n- 碰到 3,620：到了，提醒我再看一眼行情\n- 收盘跌破 3,750：跌破了就重新看看\n'
const at = (s: string) => `2026-11-${s}+08:00`
type B = [string, number, number?]
const CALM: B[] = [['19T02:25:00', 3790], ['19T02:35:00', 3790], ['20T02:25:00', 3685.5], ['20T02:35:00', 3690], ['20T07:20:00', 3680, 3690]]
const DROP: B[] = [...CALM, ['20T07:35:00', 3594, 3630]]

function seed(text: string | null = TEXT) {
  const root = tmp('root')
  const state = tmp('state')
  const s = { root, state, log: path.join(tmp('notify'), 'log.jsonl'), quote: path.join(tmp('quote'), 'q.json'), dirs: {} as Record<string, string> }
  for (const [id, 名字] of [['黄金', NAME], ['乙', '乙员工']] as const) {
    s.dirs[id] = seedEmployee(root, id, config({ 名字, 工作目录: '{根}/项目' }), `我是${名字}。`)
    acceptGuard({ root, state }, id)
  }
  fs.mkdirSync(path.join(root, '项目'), { recursive: true })
  if (text !== null) fs.writeFileSync(path.join(s.dirs['黄金']!, '在盯.md'), text)
  return s
}
type S = ReturnType<typeof seed>
const market = (s: S, bars: B[]) => {
  const t = bars.map(b => new Date(at(b[0])).getTime() / 1000)
  const last = bars.at(-1)!
  fs.writeFileSync(s.quote, JSON.stringify({ chart: { result: [{
    meta: { regularMarketPrice: last[1], regularMarketTime: t.at(-1), shortName: 'Gold Feb 27' }, timestamp: t,
    indicators: { quote: [{ low: bars.map(b => b[1]), high: bars.map(b => b[2] ?? b[1]), close: bars.map(b => b[1]) }] }
  }] } }))
}
const open = async (s: S, now: string, env: Record<string, string> = {}) => {
  L = await launch({ root: s.root, state: s.state, env: { ...env, CREWDECK_NOTIFY_LOG: s.log, CREWDECK_NOW: at(now), CREWDECK_WATCH_QUOTE: s.quote } })
  await L.page.clock.setFixedTime(at(now))
  return L
}
const go = async (l: Launched, now: string) => {
  await l.page.clock.setFixedTime(at(now))
  await l.app.evaluate(async (_e, n) => {
    const g = globalThis as unknown as { __crewdeckSetNow: (s: string) => void; __crewdeckTickRoutines: () => Promise<void> }
    g.__crewdeckSetNow(n)
    await g.__crewdeckTickRoutines()
  }, at(now))
}
const net = (l: Launched, on: boolean) => l.app.evaluate((_e, v) => {
  process.env.CREWDECK_TEST_OFFLINE = v ? '0' : '1'
  ;(globalThis as unknown as { __crewdeckCheckNetwork: () => void }).__crewdeckCheckNetwork()
}, on)
const entries = (dir: string) => {
  const f = path.join(dir, '对话', '0001.jsonl')
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { 类: string; 内容: unknown; 例行任务?: { 盯?: string } }) : []
}
const said = (s: S) => entries(s.dirs['黄金']!).filter(e => e.类 === '员工').length
const wakes = (s: S) => entries(s.dirs['黄金']!).filter(e => e.例行任务?.盯 !== undefined)
const notes = (s: S) => (fs.existsSync(s.log) ? fs.readFileSync(s.log, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { 通知?: Record<string, unknown> }).flatMap(x => (x.通知 ? [x.通知] : [])) : [])
const pick = (l: Launched, id: string) => l.page.locator(`.row[data-emp="${id}"]`).click()

test('平时一行小字、没有的员工不出现；出事时先弹一条，点开是一行小字加它的话', async () => {
  const s = seed()
  market(s, CALM)
  const l = await open(s, '20T07:31:00')
  const { page } = l
  const line = page.locator('.watchline')
  await pick(l, '乙')
  await expect(page.locator('.pill-name')).toHaveText('乙员工')
  await expect(line).toHaveCount(0)
  await pick(l, '黄金')
  await go(l, '20T07:31:00')
  await expect(line).toHaveText('金价 3,680 · 刚看过')
  await expect(page.locator('.marker', { hasText: '开始盯：' })).toHaveText('开始盯：涨跌满 2%、碰到 3,620、收盘跌破 3,750')
  await page.clock.setFixedTime(at('20T07:33:10'))
  await page.clock.runFor(20_000)
  await expect(line).toHaveText('金价 3,680 · 2 分钟前看过')
  expect(notes(s)).toEqual([])

  await pick(l, '乙')
  market(s, DROP)
  await go(l, '20T07:46:00')
  await expect.poll(() => said(s), { timeout: 15000 }).toBe(1)
  await expect.poll(() => notes(s)).toHaveLength(1)
  expect(notes(s)[0]).toMatchObject({ 种类: '盯到了', 标题: '金价碰到 3,620，还跌满了 2%', 静音: false })
  expect(String(notes(s)[0]!.正文)).toContain('金价跌到 3,594')
  await go(l, '20T07:49:00')
  expect(wakes(s)).toHaveLength(1)
  await pick(l, '黄金')
  await expect(page.locator('[data-watch-mark]')).toHaveText('07:35 金价跌满 2%，还碰到了 3,620')
  await expect(page.locator('.say').last()).toContainText('金价跌到 3,594')
  await expect(page.locator('.log')).not.toContainText('【盯到了】')
  await expect(page.locator('[data-routine-tag]')).toHaveCount(0)
})

test('它正忙：先弹一句、写一行，停下后再说原因，一共只响一次，小字不重复', async () => {
  const s = seed()
  market(s, CALM)
  const l = await open(s, '20T07:31:00')
  const { page } = l
  await pick(l, '黄金')
  await go(l, '20T07:31:00')
  await page.getByLabel('输入框').fill('慢慢来慢')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.getByRole('button', { name: '停下' })).toBeVisible()
  await l.app.evaluate(() => (globalThis as unknown as { __crewdeckSetFront: (v: boolean) => void }).__crewdeckSetFront(false))
  market(s, DROP)
  await go(l, '20T07:46:00')
  await expect(page.locator('.marker', { hasText: '它忙完手上的就来说原因' })).toHaveCount(1)
  expect(wakes(s)).toHaveLength(0)
  expect(notes(s)).toMatchObject([{ 种类: '盯到了', 正文: '它正在忙，忙完马上告诉你原因。' }])
  await page.getByRole('button', { name: '停下' }).click()
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible(BEFORE_FALLBACK)
  await go(l, '20T07:48:00')
  await expect.poll(() => wakes(s).length, { timeout: 15000 }).toBe(1)
  await expect(page.locator('.say').last()).toContainText('金价跌到 3,594')
  await expect(page.locator('[data-watch-mark]')).toHaveCount(0)
  expect(wakes(s)[0]!.例行任务!.盯).toBe('')
  await go(l, '20T07:50:00')
  expect(notes(s)).toHaveLength(1)
})

test('它查得慢：不到一分钟先弹出了什么事，另跌满 4% 也马上弹；说完不再响', async () => {
  const s = seed()
  const hold = path.join(tmp('hold'), '先别说完')
  fs.writeFileSync(hold, '')
  market(s, CALM)
  const l = await open(s, '20T07:31:00', { FAKE_WATCH_HOLD: hold })
  await pick(l, '乙')
  await go(l, '20T07:31:00')
  market(s, DROP)
  await go(l, '20T07:46:00')
  await expect.poll(() => said(s), { timeout: 15000 }).toBe(1)
  await go(l, '20T07:46:30')
  expect(notes(s)).toEqual([])
  await go(l, '20T07:47:00')
  expect(notes(s)).toMatchObject([{ 标题: '金价碰到 3,620，还跌满了 2%', 正文: '它在查原因，说完会写在对话里。', 静音: false }])
  market(s, [...DROP, ['20T07:50:00', 3530]])
  await go(l, '20T08:01:00')
  expect(notes(s).map(n => n.标题)).toEqual(['金价碰到 3,620，还跌满了 2%', '金价今天跌了 4.2%'])
  fs.rmSync(hold)
  await expect.poll(() => said(s), { timeout: 15000 }).toBe(2)
  await go(l, '20T08:03:00')
  await expect.poll(() => wakes(s).length, { timeout: 15000 }).toBe(2)
  await expect.poll(() => said(s), { timeout: 15000 }).toBe(3)
  await go(l, '20T08:05:00')
  expect([wakes(s).length, notes(s).length]).toEqual([2, 2])
})

for (const [name, how, away, body] of [
  ['查到一半断网、很快连上', '掉线', '07:46:20', '金价跌到 3,594。 接着查完了。'],
  ['查到一半断网、过了 45 秒才连上', '掉线', '07:47:00', '它在查原因，说完会写在对话里。'],
  ['只写了一行进度就收尾', '进度', '07:46:20', '它这次没说成原因，点开看对话。']
] as const) {
  test(`只收重要通知的人也不漏：${name}，这件事一共弹一次`, async () => {
    const s = seed()
    const hold = path.join(tmp('hold'), '怎么演')
    fs.writeFileSync(hold, how)
    fs.writeFileSync(path.join(s.state, '设置.json'), JSON.stringify({ 通知: { 问了你: true, 做完了: false, 程序坞: true } }))
    market(s, CALM)
    const l = await open(s, '20T07:31:00', { FAKE_WATCH_HOLD: hold })
    await pick(l, '乙')
    await go(l, '20T07:31:00')
    market(s, DROP)
    await go(l, '20T07:46:00')
    if (how === '掉线') {
      await expect.poll(() => wakes(s).length, { timeout: 15000 }).toBe(1)
      await net(l, false)
      fs.writeFileSync(hold, '断了')
      await expect.poll(() => entries(s.dirs['黄金']!).some(e => e.内容 === '网络断了，联网后接着做'), { timeout: 15000 }).toBe(true)
      await go(l, `20T${away}`)
      await net(l, true)
      await expect.poll(() => said(s), { timeout: 20000 }).toBe(2)
    } else await expect.poll(() => entries(s.dirs['黄金']!).filter(e => e.内容 === '结束').length, { timeout: 15000 }).toBe(1)
    await go(l, '20T07:48:00')
    await go(l, '20T07:50:00')
    expect(notes(s)).toMatchObject([{ 种类: '盯到了', 标题: '金价碰到 3,620，还跌满了 2%', 正文: body }])
    expect(wakes(s)).toHaveLength(1)
  })
}

test('页面一直开着：断网满 30 分钟变橙，连上后说断网时到的；单子读不出、移走、员工删了都跟着变', async () => {
  const s = seed()
  const file = path.join(s.dirs['黄金']!, '在盯.md')
  market(s, CALM)
  const l = await open(s, '20T07:31:00', { CREWDECK_TRASH_DIR: tmp('trash') })
  const line = l.page.locator('.watchline')
  const block = l.page.getByRole('region', { name: '在盯' })
  await pick(l, '黄金')
  await go(l, '20T07:31:00')
  await line.click()
  await expect(block).toBeVisible()
  await net(l, false)
  for (const m of ['07:32', '07:45', '08:03']) await go(l, `20T${m}:00`)
  await expect(line).toHaveText('看不到行情，从 07:32 起')
  await expect(line).toHaveClass(/warn/)
  market(s, DROP)
  await net(l, true)
  await expect(async () => {
    await net(l, true)
    await go(l, '20T08:04:00')
    expect(wakes(s)).toHaveLength(1)
  }).toPass({ timeout: 20000 })
  expect(wakes(s)[0]!.例行任务!.盯).toBe('07:35 断网时，金价跌满 2%，还碰到了 3,620')
  await expect(line).toHaveText('金价 3,594 · 刚看过')
  await expect.poll(() => said(s), { timeout: 15000 }).toBe(1)
  fs.chmodSync(file, 0)
  await go(l, '20T08:06:00')
  await expect(block).toContainText('这会儿读不出')
  await expect(line).toHaveClass(/warn/)
  fs.chmodSync(file, 0o600)
  await go(l, '20T08:07:00')
  await expect(line).toHaveText('金价 3,594 · 刚看过')
  fs.renameSync(file, file + '.移走')
  await go(l, '20T08:08:00')
  await go(l, '20T08:09:30')
  await expect(line).toHaveCount(0)
  await expect(block).toHaveCount(0)
  fs.renameSync(file + '.移走', file)
  await go(l, '20T08:11:00')
  await expect(line).toHaveCount(1)
  await l.page.evaluate(() => window.crewdeck.removeEmployee('黄金'))
  expect(fs.readFileSync(path.join(s.state, '在盯状态.json'), 'utf8')).not.toContain('黄金')
  await go(l, '20T08:13:00')
  expect(fs.readFileSync(path.join(s.state, '在盯状态.json'), 'utf8')).not.toContain('黄金')
})

test('点小字看在盯什么：开关、删一条、加一条、到过的线；重开还在；读不懂的标红', async () => {
  const s = seed(TEXT + '- 金价差不多了叫我\n')
  market(s, CALM)
  let l = await open(s, '20T07:31:00')
  await pick(l, '黄金')
  await go(l, '20T07:31:00')
  await l.page.locator('.watchline').click()
  const block = () => l.page.getByRole('complementary', { name: '员工资料' }).getByRole('region', { name: '在盯' })
  const row = (name: string) => block().locator('[data-watch]', { has: l.page.getByText(name, { exact: true }) })
  await expect(block()).toBeVisible()
  await expect(row('涨跌满 2%')).toContainText('跟上一个收盘比，满 4% 再叫一次')
  await expect(row('涨跌满 2%').getByRole('button', { name: /删除/ })).toHaveCount(0)
  await expect(row('碰到 3,620')).toContainText('到了，提醒我再看一眼行情')
  await expect(row('金价差不多了叫我').locator('.bad-text')).toContainText('只认')
  await row('涨跌满 2%').getByRole('switch').click()
  await expect(row('涨跌满 2%').getByRole('switch')).toHaveAttribute('aria-checked', 'false')
  await expect(row('涨跌满 2%')).toContainText('先不盯')
  await row('收盘跌破 3,750').getByRole('button', { name: /删除/ }).click()
  const dialog = l.page.getByRole('dialog', { name: '不再盯「收盘跌破 3,750」？' })
  await expect(dialog.getByRole('button', { name: '留着' })).toBeFocused()
  await l.page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await row('收盘跌破 3,750').getByRole('button', { name: /删除/ }).click()
  await dialog.getByRole('button', { name: '删掉这条' }).click()
  await expect(row('收盘跌破 3,750')).toHaveCount(0)
  expect(fs.readFileSync(path.join(s.dirs['黄金']!, '在盯.md'), 'utf8')).toBe(TEXT.split('\n').slice(0, 3).join('\n') + '\n- 金价差不多了叫我\n')
  market(s, DROP)
  await go(l, '20T07:46:00')
  await expect(row('碰到 3,620')).toContainText('今天 07:35 到了，先歇着')
  await expect.poll(() => said(s), { timeout: 15000 }).toBe(1)
  expect(String(wakes(s)[0]!.内容)).not.toContain('跌满了') // 关掉的那条不叫
  await l.app.close()
  l = await open(s, '20T07:50:00')
  await pick(l, '黄金')
  await l.page.locator('.pill').click()
  await profileTab(l.page, '资料库')
  await expect(row('涨跌满 2%').getByRole('switch')).toHaveAttribute('aria-checked', 'false')
  await expect(row('碰到 3,620')).toContainText('到了，先歇着')
  await block().getByRole('button', { name: '＋ 加一条' }).click()
  await expect(l.page.getByLabel('输入框')).toHaveValue('帮我盯一条线：')
})

test('看不到行情满 30 分钟变橙字并写明；好了就恢复；周末写几点开', async () => {
  const s = seed()
  market(s, CALM)
  const l = await open(s, '20T07:31:00')
  const line = l.page.locator('.watchline')
  await pick(l, '黄金')
  await go(l, '20T07:31:00')
  fs.rmSync(s.quote)
  await go(l, '20T07:34:00')
  await expect(line).not.toHaveClass(/warn/)
  await go(l, '20T08:05:00')
  await expect(line).toHaveText('看不到行情，从 07:34 起')
  await expect(line).toHaveCSS('color', 'rgb(163, 74, 8)')
  await l.page.emulateMedia({ colorScheme: 'dark' })
  await expect(line).toHaveCSS('color', 'rgb(255, 180, 109)')
  await line.click()
  await expect(l.page.getByRole('region', { name: '在盯' })).toContainText('从 07:34 起取不到金价，每 5 分钟再试')
  market(s, [...CALM, ['20T07:55:00', 3684]])
  await go(l, '20T08:11:00')
  await expect(line).toHaveText('金价 3,684 · 刚看过')
  await go(l, '21T12:00:00')
  await expect(line).toHaveText('休市，周一早上开')
})
