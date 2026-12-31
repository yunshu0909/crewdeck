import fs from 'node:fs'
import { once } from 'node:events'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { BRAIN_UP, config, launch, logLines, seedEmployee, tmp, type Launched } from './helpers'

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

async function start(f = fixture(), enabled = true, holdQuit = false, extra: Record<string, string> = {}) {
  const notices = path.join(f.state, '通知.jsonl')
  opened = await launch({
    root: f.root, state: f.state, fakeDir: path.join(f.state, '假CLI'), env: {
      CREWDECK_TASKS: enabled ? '1' : '0',
      CREWDECK_NOTIFY_LOG: notices, FAKE_TASK_PILOT: '1',
      CREWDECK_QUIT_ANSWER: holdQuit ? '先不退' : '退出', CREWDECK_TRASH_DIR: path.join(f.state, '废纸篓'), ...extra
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

/** 记下侧栏某位员工那一行和对话底部「正在干」那句出现过的每一句。后台活交回后那一轮只亮几百毫秒，隔一秒看一眼会漏掉，所以盯着页面变化记。 */
async function watchRow(page: Page, employee: string): Promise<() => Promise<string>> {
  await page.evaluate((employee) => {
    const seen: string[] = []
    ;(window as unknown as { __rowSeen: string[] }).__rowSeen = seen
    const look = () => {
      const text = (document.querySelector(`.row[data-emp="${employee}"]`)?.getAttribute('title') ?? '') + ' | ' + (document.querySelector('.typing .what')?.textContent ?? '')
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

test('红数字等人干完再亮：派完活、先说一句接着干都不亮；答了你的话、后台做完来汇报、给了结果才亮', async () => {
  const { page, a, fake } = await start()
  const side = page.getByRole('navigation', { name: '员工' })
  const red = side.locator('.wait-row[data-wait="甲"]')
  const tell = (text: string) => page.evaluate((t) => window.crewdeck.send('甲', t), text)
  const said = () => JSON.stringify(logLines(a))
  const shot = async (name: string) => {
    if (process.env.RED_EVIDENCE) await page.screenshot({ path: path.join(process.env.RED_EVIDENCE, name), animations: 'disabled' })
  }
  await page.locator('.row[data-emp="乙"]').click()
  await expect(page.locator('.pill-name')).toHaveText('临时乙')
  // 改-03：派出去了、后台在做：不亮
  await tell('试派 甲写一')
  await expect.poll(said).toContain('开始做了')
  await expect.poll(() => states(a)).toEqual(['在做'])
  await expect(side.getByRole('region', { name: '在忙' }).locator('.row[data-emp="甲"]')).toBeVisible()
  await expect(side.locator('.todo-empty')).toBeVisible()
  await shot('1-派完活还在干-不亮.png')
  // 改-05：后台还在跑，你问一句、它答完了：亮；点开看过就清
  await tell('进度怎么样')
  await expect.poll(said).toContain('收到：进度怎么样')
  await expect(red.locator('.dot')).toHaveText('1')
  await shot('2-答了你的话-亮.png')
  await red.click()
  await expect(red).toHaveCount(0)
  await page.locator('.row[data-emp="乙"]').click()
  await expect(page.locator('.pill-name')).toHaveText('临时乙')
  // 改-02：后台做完、它来汇报：亮
  fs.writeFileSync(path.join(fake.mark, '放行-甲写一'), '')
  await expect(red.locator('.dot')).toHaveText('1', BACKGROUND_DONE)
  await expect(side.getByRole('region', { name: '在忙' })).toHaveCount(0)
  await red.click()
  await page.locator('.row[data-emp="乙"]').click()
  await expect(page.locator('.pill-name')).toHaveText('临时乙')
  // 改-01：它先说一句「收到」接着干：不亮；干完给了结果才亮，两句只算 1
  await tell('先说再干')
  await expect.poll(said).toContain('收到，我先查资料。')
  await page.waitForTimeout(300)
  await expect(side.locator('.todo-empty')).toBeVisible()
  await expect(side.getByRole('region', { name: '在忙' }).locator('.row[data-emp="甲"]')).toBeVisible()
  await shot('3-先说一句接着干-不亮.png')
  fs.writeFileSync(path.join(fake.mark, '说完-放行'), '')
  await expect(red.locator('.dot')).toHaveText('1')
  await shot('4-干完给结果-亮.png')
})

test('员工自行接题和静默，换大脑时后台照做，拦删除和退出，重开停住', async () => {
  const f = fixture()
  let live = await start(f, true, true)
  const { page, a } = live
  const rowSeen = await watchRow(page, '甲')
  await say(page, '试派 核对题面')
  // #139：后台活交回后那一轮，对话底部写「在核对交回的 N 件」，侧栏和普通一轮一样写「正在干活」
  await expect.poll(rowSeen, BACKGROUND_DONE).toMatch(/\| (在看后台的活|在核对交回的 1 件)/)
  expect((await rowSeen()).split('\n').filter(line => line.split(' | ')[0]!.includes('在看后台的活'))).toEqual([])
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
    await expect(page.locator('.say').last()).toContainText('关态对照确认', BRAIN_UP)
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

test('断网派活和发话先排队，半途掉线只接原会话，同一件只汇报一次', async () => {
  const { app, page, a, fake } = await start()
  const change = (online: boolean) => app.evaluate((_, value) => {
    process.env.CREWDECK_TEST_OFFLINE = value ? '0' : '1'
    ;(globalThis as { __crewdeckCheckNetwork?: () => void }).__crewdeckCheckNetwork?.()
  }, online)
  const evidence = process.env.CREWDECK_OFFLINE_EVIDENCE
  const snap = async (name: string) => {
    if (!evidence) return
    await page.screenshot({ animations: 'disabled', path: path.join(evidence, name + '.png') })
    const sizes = await page.evaluate(() => {
      const head = document.querySelector('.t-head')
      const tag = head?.querySelector('.st-tag')
      if (!head || !tag) return
      return { padding: getComputedStyle(head).padding, gap: getComputedStyle(head).gap, font: getComputedStyle(tag).fontSize }
    })
    if (sizes) fs.writeFileSync(path.join(evidence, name + '.json'), JSON.stringify(sizes))
  }
  const tray = page.getByLabel('手上的活')
  const turns = () => fake.read().filter(x => x.类 === '一轮')
  const resume = '刚才网络断了，现在恢复了，接着把刚才的事做完；已经做过的先核对别重复做'
  const flag = (name: string) => fs.writeFileSync(path.join(fake.mark, name), '')
  await say(page, '先等我收轮')
  await expect.poll(() => turns().length).toBe(1)
  await change(false)
  fs.writeFileSync(path.join(a, '活', '投稿', '派活.json'), JSON.stringify({
    版本: 1, 操作: '派出', 标题: '核对导出页', 交代: '核对导出页', 方式: '只读'
  }))
  flag('收轮')
  await expect(tray).toContainText('断网了，联网后开工')
  await say(page, '给我列个清单')
  await say(page, '再按日期排好')
  await expect(page.getByLabel('待发消息')).toContainText('断网了，联网后自动发')
  expect(turns()).toHaveLength(1)
  await snap('01-断网排队')
  await change(true)
  await expect(page.locator('.say').last()).toContainText('收到：再按日期排好', BACKGROUND_DONE)
  expect(turns().filter(t => String(t.内容).startsWith('给我') || String(t.内容).startsWith('再按'))
    .map(t => String(t.内容).split('\n')[0])).toEqual(['给我列个清单', '再按日期排好'])
  await expect.poll(() => turns().some(t => t.内容 === '核对导出页')).toBe(true)
  const session = turns().find(t => t.内容 === '核对导出页')!.会话
  const first = rows(a)[0]!
  await change(false)
  await expect(tray).toContainText('网络断了，等网络恢复')
  flag('断线-核对导出页')
  await expect.poll(() => states(a)).toEqual(['排队'])
  await snap('02-原卡等网')
  await change(true)
  await expect(tray).toContainText('网络恢复了，接着做', BACKGROUND_DONE)
  await expect.poll(() => turns().filter(t => t.内容 === resume).map(t => t.会话), BACKGROUND_DONE).toEqual([session])
  await snap('03-联网接着做')
  flag('放行-核对导出页')
  await expect(page.getByText('员工汇报：结果-核对导出页')).toBeVisible(BACKGROUND_DONE)
  expect(rows(a)).toMatchObject([{ 编号: first.编号, 标题: first.标题, 状态: '做完' }])
  expect(turns().filter(t => String(t.内容).includes('新通知') && String(t.内容).includes('结果-核对导出页'))).toHaveLength(1)
  await snap('04-同卡做完')
  await say(page, '检查网络中断')
  await expect.poll(() => turns().some(t => String(t.内容).startsWith('检查网络中断'))).toBe(true)
  await change(false)
  flag('断线-对话')
  await expect(page.getByText('网络断了，联网后接着做', { exact: true })).toBeVisible()
  await change(true)
  await expect(page.getByText(/系统代发/).first()).toBeVisible(BACKGROUND_DONE)
  await expect.poll(() => turns().filter(t => String(t.内容).startsWith(resume)).map(t => t.会话), BACKGROUND_DONE)
    .toEqual([session, turns()[0]!.会话])
  await snap('05-对话接续')
})

test('#139 后台活交回后员工接着干：不满门槛写核对，满了托盘最上面出员工自己一行、底部写在干什么，点开看进度，汇报后消失', async () => {
  const f = fixture()
  fs.mkdirSync(path.join(f.state, '假CLI', '标记'), { recursive: true })
  const { page, fake, a } = await start(f, true, false, { CREWDECK_SELF_WORK_MS: '4000' })
  await say(page, '试派 甲读')
  await expect.poll(() => states(a)).toEqual(['在做'])
  fs.writeFileSync(path.join(fake.mark, '接着干'), '')
  fs.writeFileSync(path.join(fake.mark, '放行-甲读'), '')
  const typing = page.locator('.typing .what')
  const tray = page.getByLabel('手上的活')
  const self = tray.locator('.t-row.self-row')
  // S1：开始不满门槛，底部写核对那句，托盘不加行
  await expect(typing).toHaveText('在核对交回的 1 件', BACKGROUND_DONE)
  await expect(self).toHaveCount(0)
  // S2：满了，托盘最上面出员工自己一行，底部照普通一轮写法写在干什么
  await expect(self).toBeVisible({ timeout: 15_000 })
  await expect(tray.locator('.t-row').first()).toHaveClass(/self-row/)
  await expect(self.locator('.st-tag')).toHaveText('在做')
  await expect(self.locator('.t-name')).toHaveText('临时甲 · 在跑窗口测试')
  await expect(tray.locator('.tray-stat')).toContainText('在做 1')
  await expect(typing).toHaveText(/^在跑窗口测试 · 第 1 步/)
  await expect(page.locator('.row[data-emp="甲"]')).toHaveAttribute('title', /正在干活/)
  // 对话里不多出员工这一轮的话
  await expect(page.locator('.log')).not.toContainText('两件都核过了')
  // R4：点开看这一轮的进度
  await self.locator('.t-head').click()
  const panel = page.getByLabel('进度记录', { exact: true })
  await expect(panel.locator('h2')).toHaveText('临时甲 · 帮手交回后接着干的活')
  await expect(panel.locator('.tl-item')).toHaveText([/在跑窗口测试/, /在核对交回的 1 件/])
  await page.screenshot({ path: path.join(f.state, '139-托盘员工自己.png') })
  // S4：汇报后那一行和面板都去掉
  fs.writeFileSync(path.join(fake.mark, '接着干-放行'), '')
  await expect(page.getByText('员工汇报：面板写完了').first()).toBeVisible(BACKGROUND_DONE)
  await expect(self).toHaveCount(0)
  await expect(panel).toHaveCount(0)
  await expect(typing).toHaveCount(0)
})

test('保密题填的口令，员工接着写进派活稿：不收，手上的活、台账、发给大脑的退回话里都没有；同一轮的好稿照派', async () => {
  const f = fixture('codex')
  const { page, a, fake } = await start(f, true, false, { FAKE_CODEX_ECHO: '1' })
  const shot = async (name: string) => { if (process.env.SECRET_SHOTS) { await page.waitForTimeout(300); await page.screenshot({ path: path.join(process.env.SECRET_SHOTS, `${name}.png`) }) } }
  for (const [i, pin] of ['蓝鲸', 'Kx82pin'].entries()) {
    await say(page, '保密')
    await expect(page.getByLabel('输入框')).toHaveAttribute('type', 'password')
    const post = (name: string, body: Record<string, unknown>) => fs.writeFileSync(path.join(a, '活', '投稿', name), JSON.stringify({ 版本: 1, 操作: '派出', 方式: '只读', ...body }))
    post('坏.json', { 标题: `用 ${pin} 登录`, 交代: `口令是 ${pin} ，登上去看看` })
    post('好.json', { 标题: `看看更新日志${i}`, 交代: '读一遍' })
    await page.getByLabel('输入框').pressSequentially(pin)
    await page.getByLabel('输入框').press('Enter')
    await expect.poll(() => rows(a).map(r => r.标题).at(-1)).toBe(`看看更新日志${i}`)
    await expect.poll(() => fake.read().filter(r => r.类 === '一轮').map(r => String(r.内容)).filter(t => t.includes('里有老板在保密题里填过的字')).length, BACKGROUND_DONE).toBe(i + 1)
    await shot(`${i + 1}-派活后`)
  }
  expect(rows(a)).toHaveLength(2)
  await expect(page.locator('.app')).not.toContainText(/蓝鲸|Kx82pin/)
  expect(JSON.stringify(fake.read().filter(r => r.类 === '一轮'))).not.toMatch(/蓝鲸|Kx82pin/)
  const files = fs.readdirSync(a, { recursive: true }).map(x => path.join(a, String(x))).filter(x => fs.statSync(x).isFile())
  expect(files.filter(x => /蓝鲸|Kx82pin/.test(fs.readFileSync(x, 'utf8')))).toEqual([])
})
