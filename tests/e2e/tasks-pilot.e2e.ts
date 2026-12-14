import fs from 'node:fs'
import { once } from 'node:events'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, launch, logLines, seedEmployee, tmp, type Launched } from './helpers'

let opened: Launched | undefined

test.afterEach(async () => {
  if (opened) {
    if (!opened.app.process().killed) {
      await opened.app.evaluate(() => { process.env.CREWDECK_QUIT_ANSWER = '退出' }).catch(() => undefined)
      await opened.app.close().catch(() => undefined)
    }
    opened = undefined
  }
})

function fixture(brain = 'claude') {
  const root = tmp('tasks-root')
  const state = tmp('tasks-state')
  for (const employee of ['甲', '乙']) {
    seedEmployee(root, employee, config({ 主脑: brain, 名字: '临时' + employee }), '这是临时测试员工。')
    acceptGuard({ root, state }, employee)
  }
  return { root, state, a: path.join(root, '员工', '甲'), b: path.join(root, '员工', '乙') }
}

async function start(f = fixture(), enabled = true, holdQuit = false) {
  const notices = path.join(f.state, '通知.jsonl')
  opened = await launch({
    root: f.root, state: f.state, fakeDir: path.join(f.state, '假CLI'), env: {
      CREWDECK_TASKS: enabled ? '1' : '0',
      CREWDECK_NOTIFY_LOG: notices, FAKE_TASK_PILOT: '1',
      CREWDECK_QUIT_ANSWER: holdQuit ? '先不退' : '退出', CREWDECK_TRASH_DIR: path.join(f.state, '废纸篓')
    }
  })
  await opened.page.locator('.row[data-emp="甲"]').click()
  return { ...opened, ...f, notices }
}

async function say(page: Page, text: string) {
  const box = page.getByLabel('输入框')
  await box.fill(text)
  await box.press('Enter')
}

function rows(dir: string): Array<{ 编号: number; 标题: string; 状态: string; 内容?: string; 未交代?: boolean }> {
  const file = path.join(dir, '活', '台账.json')
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).活 : []
}

const states = (dir: string) => rows(dir).map(({ 状态 }) => 状态)
const readNotices = (file: string) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
// 等后台活做完：几件一起起假大脑进程做完，主员工还要跑一轮汇报。
// 一串进程，电脑忙时默认 5 秒不够；只给这几处加长，断言不变。
const BACKGROUND_DONE = { timeout: 30_000 }

/** 记下侧栏某位员工那一行出现过的每一句。「在看后台的活」只亮几百毫秒，隔一秒看一眼会漏掉，所以盯着页面变化记。 */
async function watchRow(page: Page, employee: string): Promise<() => Promise<string>> {
  await page.evaluate((employee) => {
    const seen: string[] = []
    ;(window as unknown as { __rowSeen: string[] }).__rowSeen = seen
    const look = () => {
      const text = document.querySelector(`.row[data-emp="${employee}"]`)?.getAttribute('title') ?? ''
      if (seen.at(-1) !== text) seen.push(text)
    }
    look()
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true })
  }, employee)
  return () => page.evaluate(() => (window as unknown as { __rowSeen: string[] }).__rowSeen.join('\n'))
}

test('边聊边派：派几件就同时做几件（不设上限），侧栏写件数和时长，主聊天继续，结果由员工汇报', async () => {
  const { page, app, a, b, fake, notices } = await start()
  await app.evaluate(() => {
    const testApi = globalThis as unknown as { __crewdeckSetFront: (value: boolean) => void }
    testApi.__crewdeckSetFront(false)
  })
  await say(page, '试派 甲写一、甲写二')
  await expect(page.getByRole('button', { name: '停下', exact: true })).toBeVisible()
  await say(page, '试派 甲读')
  await expect(page.getByLabel('待发消息')).toContainText('排队中')
  await expect(page.locator('.row[data-emp="甲"] .doing')).toContainText('等 3 件')
  await expect.poll(() => states(a)).toEqual(['在做', '在做', '在做'])
  await page.locator('.row[data-emp="乙"]').click()
  await expect(page.locator('.pill-name')).toHaveText('临时乙')
  await say(page, '试派 乙读')
  await expect.poll(() => states(b)).toEqual(['在做'])
  const summaries = await page.evaluate(() => window.crewdeck.rename('乙', '另一个临时员工'))
  expect(summaries.find((item) => item.id === '甲')?.后台活).toBe(3)
  expect(readNotices(notices)).not.toContain('已投稿')
  await page.locator('.row[data-emp="甲"]').click()
  await expect(page.locator('.pill-name')).toHaveText('临时甲')
  await say(page, '主聊天仍然可用')
  await expect(page.locator('.say').last()).toContainText('收到：主聊天仍然可用')
  expect(JSON.stringify(logLines(a))).not.toContain('【Crewdeck 后台资料】')
  for (const title of ['甲写一', '甲写二', '甲读', '乙读']) fs.writeFileSync(path.join(fake.mark, '放行-' + title), '')
  await expect.poll(() => states(a), BACKGROUND_DONE).toEqual(['做完', '做完', '做完'])
  await expect.poll(() => states(b), BACKGROUND_DONE).toEqual(['做完'])
  await expect(page.getByText(/员工汇报：.*结果-甲/).first()).toBeVisible(BACKGROUND_DONE)
  await expect(page.locator('.row[data-emp="甲"] .doing')).toHaveCount(0)
  expect(JSON.stringify(logLines(a))).not.toContain('这是内部子活文字')
  expect(readNotices(notices)).not.toContain('这是内部子活文字')
})

test('员工自行接题和静默，换大脑时后台照做，拦删除和退出，重开停住', async () => {
  const f = fixture()
  let live = await start(f, true, true)
  const { page, a } = live
  const rowSeen = await watchRow(page, '甲')
  await say(page, '试派 核对题面')
  await expect.poll(rowSeen, BACKGROUND_DONE).toContain('在看后台的活')
  await expect.poll(() => states(a), BACKGROUND_DONE).toEqual(['做完'])
  await expect(page.getByText(/员工汇报：.*结果-题面续答/).first()).toBeVisible(BACKGROUND_DONE)
  expect(JSON.stringify(logLines(a))).not.toMatch(/这个题面只给员工|无需打扰/)
  await say(page, '试派 别自动重开')
  await expect.poll(() => states(a)).toEqual(['做完', '在做'])
  await expect(page.locator('.row[data-emp="甲"] .busy-meta')).toBeVisible()
  await page.evaluate(() => window.crewdeck.switchBrain('甲', 'codex', {}))
  await expect(page.locator('.handoff-card')).toHaveAttribute('title', /交接 1 件活/)
  expect(states(a)).toEqual(['做完', '在做'])
  const refusal = await page.evaluate(() => window.crewdeck.removeEmployee('甲').catch(String))
  expect(refusal).toContain('后台')
  await live.app.evaluate(({ app }) => { app.quit() })
  await expect.poll(() => readNotices(live.notices)).toContain('还有 1 个员工在干活')
  await expect(page.getByLabel('输入框')).toBeVisible()
  // 先等这件的假进程真的记下这一轮再数：电脑忙时它晚记一笔，会被数成重开后又起了一次
  await expect.poll(() => live.fake.read().filter((event) => event.内容 === '别自动重开').length, BACKGROUND_DONE).toBeGreaterThan(0)
  const priorLaunches = live.fake.read().filter((event) => event.内容 === '别自动重开').length
  const stopped = once(live.app.process(), 'exit')
  live.app.process().kill('SIGKILL')
  await stopped
  opened = undefined
  live = await start(f)
  await expect.poll(() => rows(a)[1]).toMatchObject({ 状态: '被打断' })
  expect(live.fake.read().filter((event) => event.内容 === '别自动重开')).toHaveLength(priorLaunches)
})

for (const [brain, enabled] of [['claude', false], ['codex', false], ['dsh', false]] as const) {
  test(`${brain} 的关态不接旧稿、保留忙时排队`, async () => {
    const f = fixture(brain)
    const posts = path.join(f.a, '活', '投稿')
    fs.mkdirSync(posts, { recursive: true })
    const pending = path.join(posts, '旧.json')
    fs.writeFileSync(pending, JSON.stringify({ 版本: 1, 操作: '派出', 标题: '旧', 交代: '旧事', 方式: '只读' }))
    const { page, fake } = await start(f, enabled)
    await say(page, '关态对照确认')
    await expect(page.locator('.say').last()).toContainText('关态对照确认')
    await say(page, '慢')
    await expect(page.getByRole('button', { name: '停下', exact: true })).toBeVisible()
    await say(page, '忙时照样排队')
    await expect(page.getByLabel('待发消息')).toContainText('忙时照样排队')
    await expect(page.locator('.row[data-emp="甲"] .busy-meta')).toBeVisible()
    expect(fs.existsSync(pending)).toBe(true)
    expect(rows(f.a)).toEqual([])
    expect(JSON.stringify(fake.read())).not.toContain('## 派活')
  })
}

test('普通聊天只回答当前问题时，刚完成的子活仍会补报', async () => {
  const { page, a, fake } = await start()
  await say(page, '试派 保留汇报')
  await expect(page.locator('.row[data-emp="甲"] .busy-meta')).toBeVisible()
  fs.writeFileSync(path.join(fake.mark, '放行-保留汇报'), '')
  await expect.poll(() => states(a), { intervals: [30, 60] }).toEqual(['做完'])
  await say(page, '单问一句前台问题')
  await expect(page.locator('.say').filter({ hasText: '收到：单问一句前台问题' })).toBeVisible()
  await expect(page.locator('.say').filter({ hasText: '员工汇报：结果-保留汇报' })).toBeVisible()
})

test('普通聊天合报两件的结果并标已交代，两件都记为已交代', async () => {
  const { page, app, a, fake, notices } = await start()
  await say(page, '试派 甲对照、乙对照')
  await expect(page.locator('.row[data-emp="甲"] .doing')).toContainText('等 2 件')
  for (const title of ['甲对照', '乙对照']) fs.writeFileSync(path.join(fake.mark, '放行-' + title), '')
  await expect.poll(() => states(a), { intervals: [30, 60] }).toEqual(['做完', '做完'])
  await app.evaluate(() => (globalThis as unknown as { __crewdeckSetFront(value: boolean): void }).__crewdeckSetFront(false))
  await say(page, '顺带说说两件结果')
  await expect(page.locator('.say').filter({ hasText: '两件都做完了' })).toBeVisible()
  await expect.poll(() => rows(a).every((task) => !task.未交代), { timeout: 1200 }).toBe(true)
  const entries = () => readNotices(notices).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
  await expect.poll(() => entries().filter((event) => event.程序坞 !== undefined).at(-1)?.程序坞).toBe(2)
  expect(entries().filter((event) => event.通知?.种类 === '做完了')).toHaveLength(1)
})

test('确认退出先禁止新发话、收子接头，再退出并保留重启卡点', async () => {
  const f = fixture()
  const live = await start(f)
  await say(live.page, '试派 退出校验')
  await expect.poll(() => live.fake.read().some((e) => e.类 === '试用子活进程' && e.标题 === '退出校验')).toBe(true)
  const pid = live.fake.read().find((e) => e.类 === '试用子活进程' && e.标题 === '退出校验')!.pid as number
  const exited = once(live.app.process(), 'exit')
  await live.app.evaluate(({ app }) => { app.quit() })
  const refused = await live.page.evaluate(() => window.crewdeck.send('甲', '退出期间的新消息')
    .then(() => '已发', (error: Error) => error.message))
  expect(refused).toContain('正在退出')
  await exited
  opened = undefined
  expect(() => process.kill(pid, 0)).toThrow()
  expect(states(f.a)).toEqual(['在做'])
  await start(f)
  await expect.poll(() => rows(f.a)[0]).toMatchObject({ 状态: '被打断' })
  expect(readNotices(live.notices).match(/退出前问/g)).toHaveLength(1)
})

test('关掉试用重开，原会话收到派活说明撤回，旧投稿留着', async () => {
  const f = fixture()
  const live = await start(f)
  await say(live.page, '开启时先聊一句')
  await expect(live.page.locator('.say').last()).toContainText('开启时先聊一句')
  await live.app.close()
  opened = undefined
  const post = path.join(f.a, '活', '投稿', '旧稿.json')
  fs.writeFileSync(post, JSON.stringify({ 版本: 1, 操作: '派出', 标题: '旧稿', 交代: '旧的', 方式: '只读' }))
  const off = await start(f, false)
  await say(off.page, '关态续上原会话')
  await expect(off.page.locator('.say').last()).toContainText('关态续上原会话')
  const turn = off.fake.read().findLast((x) => x.类 === '一轮')
  expect(turn?.内容).toContain('【派活】这一节已撤回')
  expect(fs.existsSync(post)).toBe(true)
  expect(rows(f.a)).toEqual([])
})
