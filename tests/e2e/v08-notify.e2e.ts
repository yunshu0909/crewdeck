import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { BEFORE_FALLBACK, answerAsk, askCard, config, launch, openSettings, seedEmployee, tmp, type Launched } from './helpers'

// 0.8 第 4 件：通知、没看的点、程序坞（计划 v08-notify 的 N1～N6）
// 测试模式不弹真的系统通知：主进程把要弹的、程序坞数字、退出前问的那一句写进 CREWDECK_NOTIFY_LOG

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

async function setup(opts: { root?: string; state?: string; env?: Record<string, string> } = {}) {
  const root = opts.root ?? tmp('root')
  const state = opts.state ?? tmp('state')
  const log = path.join(tmp('notify'), 'log.jsonl')
  if (!opts.root) {
    for (const n of ['甲', '乙']) {
      seedEmployee(root, n, config({ 名字: `${n}员工`, 工作目录: '{根}/项目' }), `我是${n}员工。`)
      acceptGuard({ root, state }, n)
    }
    fs.mkdirSync(path.join(root, '项目'), { recursive: true })
  }
  L = await launch({ root, state, env: { CREWDECK_NOTIFY_LOG: log, ...(opts.env ?? {}) } })
  const read = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : [])
  return { ...L, root, state, read }
}

/** 你在看乙，甲那边收到一句话（像你刚跟甲说完就切走了）。 */
async function sayThenLeave(page: Launched['page'], text: string) {
  await page.locator('.row[data-emp="乙"]').click()
  await expect(page.locator('.pill')).toContainText('乙员工')
  await page.evaluate((t) => window.crewdeck.send('甲', t), text)
}

test('N1 没在看它时它做完了：弹「做完了」（标题员工名、正文它的话），侧栏出点、程序坞 1；点开它点没了、数字 0', async () => {
  const s = await setup()
  await s.page.evaluate(() => window.focus())
  await sayThenLeave(s.page, '慢慢说')
  await expect.poll(() => s.read().filter((x) => x.通知), { timeout: 30000 }).toHaveLength(1)
  expect(s.read().find((x) => x.通知)).toMatchObject({ 通知: { 种类: '做完了', 标题: '甲员工 · 做完了', 静音: true, 正文: '慢慢说完了' } })
  await expect(s.page.locator('.wait-row[data-wait="甲"] .dot')).toHaveCount(1)
  // #104：未读是名字后面的红色数字（新来几轮）；#114 起挂在「等你的」的没看行里，名单不挂
  await expect(s.page.locator('.wait-row[data-wait="甲"] .dot')).toHaveText('1')
  await expect(s.page.locator('.wait-row[data-wait="甲"] .dot')).toHaveCSS('background-color', 'rgb(229, 72, 77)')
  if (process.env.SIDEBAR_EVIDENCE) await s.page.screenshot({ path: path.join(process.env.SIDEBAR_EVIDENCE, '未读红色数字.png'), animations: 'disabled' })
  expect(s.read().filter((x) => x.程序坞 !== undefined).at(-1)).toMatchObject({ 程序坞: 1 })
  await s.page.locator('.row[data-emp="甲"]').click()
  await expect(s.page.locator('.wait-row[data-wait="甲"] .dot')).toHaveCount(0)
  await expect.poll(() => s.read().filter((x) => x.程序坞 !== undefined).at(-1)?.程序坞).toBe(0)
})

test('N2 正看着它时做完：不弹、不出点', async () => {
  const s = await setup()
  await s.page.locator('.row[data-emp="甲"]').click()
  await s.page.getByLabel('输入框').fill('你好')
  await s.page.getByLabel('输入框').press('Enter')
  await expect(s.page.locator('.say').last()).toHaveText('收到：你好')
  await s.page.waitForTimeout(500)
  expect(s.read().filter((x) => x.通知)).toHaveLength(0)
  await expect(s.page.locator('.wait-row[data-wait="甲"] .dot')).toHaveCount(0)
})

test('N3 问了你、出错停住各弹对应的；你停下的不弹；挂出确认卡弹「问了你」', async () => {
  const s = await setup()
  await sayThenLeave(s.page, '要什么颜色？')
  await expect.poll(() => s.read().filter((x) => x.通知).length).toBe(1)
  await sayThenLeave(s.page, '这次出错')
  await expect.poll(() => s.read().filter((x) => x.通知).length).toBe(2)
  await sayThenLeave(s.page, '越界')
  await expect.poll(() => s.read().filter((x) => x.通知).length).toBe(3)
  const kinds = s.read().filter((x) => x.通知).map((x) => (x.通知 as { 种类: string; 正文: string }))
  expect(kinds.map((k) => k.种类)).toEqual(['等你定', '等你定', '等你定'])
  expect(kinds[1]!.正文).toContain('找不到「笔记」文件夹')
  // 新一句已送达，旧停住清掉。拒绝确认卡后再扣这一件。
  await s.page.locator('.row[data-emp="甲"]').click()
  await expect.poll(() => badge(s)).toBe(1)
  await s.page.locator('.card-ask').getByRole('button', { name: '拒绝', exact: true }).click()
  await expect.poll(() => badge(s)).toBe(0)
  await expect(s.page.getByRole('button', { name: '发送' })).toBeVisible()
  await s.page.getByLabel('输入框').fill('慢慢说')
  await s.page.getByLabel('输入框').press('Enter')
  await s.page.getByRole('button', { name: '停下' }).click()
  await s.page.locator('.row[data-emp="乙"]').click()
  await s.page.waitForTimeout(800)
  expect(s.read().filter((x) => x.通知).length).toBe(3)
})

test('N7 它边干边问再补一句：通知正文是题面，不是补的那句', async () => {
  const s = await setup()
  await sayThenLeave(s.page, '异步问再补')
  await expect.poll(() => s.read().filter((x) => x.通知).length, { timeout: 30000 }).toBe(1)
  expect(s.read().find((x) => x.通知)).toMatchObject({ 通知: { 种类: '等你定', 标题: '甲员工 · 等你定', 静音: false, 正文: '船帆选猫还是狗？' } })
})

test('N4 设置窗口里关掉「员工做完了」：做完了不弹，问了你照弹；关掉程序坞：数字是 0', async () => {
  const s = await setup()
  const settings = await openSettings(s)
  await settings.getByRole('button', { name: '通知', exact: true }).click()
  await settings.getByRole('switch', { name: '做完与例行汇报' }).click()
  await settings.getByRole('switch', { name: '程序坞数字' }).click()
  await settings.close()
  await sayThenLeave(s.page, '你好')
  await s.page.waitForTimeout(800)
  expect(s.read().filter((x) => x.通知)).toHaveLength(0)
  await expect(s.page.locator('.wait-row[data-wait="甲"] .dot')).toHaveCount(1)
  expect(s.read().filter((x) => x.程序坞 !== undefined).at(-1)).toMatchObject({ 程序坞: 0 })
  await sayThenLeave(s.page, '要什么颜色？')
  await expect.poll(() => s.read().filter((x) => x.通知).length).toBe(1)
})

test('N5 点通知：跳到那位员工', async () => {
  const s = await setup()
  await sayThenLeave(s.page, '你好')
  await expect.poll(() => s.read().filter((x) => x.通知).length).toBe(1)
  await s.app.evaluate(() => (globalThis as unknown as { __crewdeckClickNotice: () => void }).__crewdeckClickNotice())
  await expect(s.page.locator('.pill')).toContainText('甲员工')
  await expect(s.page.locator('[data-seq].notice-target')).toContainText('收到：你好')
})

test('N6 关窗口：窗口藏起来、程序没退，员工接着干完；有人在干活时退出先问一句', async () => {
  // 测试里「退出前问一句」记进记录，并当作你选了「先不退」
  const s = await setup({ env: { CREWDECK_QUIT_ANSWER: '先不退' } })
  await s.page.locator('.row[data-emp="甲"]').click()
  await s.page.getByLabel('输入框').fill('慢慢说')
  await s.page.getByLabel('输入框').press('Enter')
  await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close())
  await s.page.waitForTimeout(300)
  expect(await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
  await s.app.evaluate(({ app }) => app.quit())
  await expect.poll(() => s.read().filter((x) => x.退出前问).length).toBe(1)
  expect(s.read().find((x) => x.退出前问)).toMatchObject({ 退出前问: expect.stringContaining('1 个员工在干活') })
  await expect(s.page.locator('.say').last()).toHaveText('慢慢说完了', { timeout: 30000 })
  // 窗口藏着时干完：照样弹、照样出点
  await expect.poll(() => s.read().filter((x) => x.通知).length).toBe(1)
  expect(s.read().filter((x) => x.程序坞 !== undefined).at(-1)).toMatchObject({ 程序坞: 1 })
})

test('N7 选中的就是它、但窗口不在前面（你在别的应用里）：照样弹、出点；窗口回到前面点就没了', async () => {
  const s = await setup()
  await s.page.locator('.row[data-emp="甲"]').click()
  await s.app.evaluate(() => (globalThis as unknown as { __crewdeckSetFront: (v: boolean) => void }).__crewdeckSetFront(false))
  await s.page.evaluate(() => window.crewdeck.send('甲', '你好'))
  await expect.poll(() => s.read().filter((x) => x.通知).length).toBe(1)
  await expect(s.page.locator('.wait-row[data-wait="甲"] .dot')).toHaveCount(1)
  await s.app.evaluate(() => (globalThis as unknown as { __crewdeckSetFront: (v: boolean) => void }).__crewdeckSetFront(true))
  await expect(s.page.locator('.wait-row[data-wait="甲"] .dot')).toHaveCount(0)
})

test('N8 问了你：正文给问的那句（前面一大段背景不挤掉它）', async () => {
  const s = await setup()
  await sayThenLeave(s.page, `${'背景交代。'.repeat(40)}\n要什么颜色？`)
  await expect.poll(() => s.read().filter((x) => x.通知).length).toBe(1)
  expect((s.read().find((x) => x.通知)!.通知 as { 正文: string }).正文).toBe('要什么颜色？')
})

const badge = (s: Awaited<ReturnType<typeof setup>>) => s.read().findLast((entry) => entry.程序坞 !== undefined)?.程序坞

test('N9 异步两件待答：打字回一句只扣最新的一件，点另一题再扣一件', async () => {
  const s = await setup()
  await sayThenLeave(s.page, '异步两问')
  await expect.poll(() => badge(s)).toBe(2)
  await s.page.locator('.row[data-emp="甲"]').click()
  await expect(askCard(s.page)).toContainText('第一题：猫还是狗？')
  await s.page.getByLabel('输入框').press('Escape') // 收起卡，这句就是平常发话
  await s.page.getByLabel('输入框').fill('颜色都不要，选绿色')
  await s.page.getByLabel('输入框').press('Enter')
  await expect(s.page.locator('.say').last()).toHaveText('收到：颜色都不要，选绿色')
  await expect.poll(() => badge(s)).toBe(1)
  await s.page.getByRole('button', { name: /展开/ }).click()
  await expect(askCard(s.page)).toContainText('第一题：猫还是狗？')
  await answerAsk(s.page, '猫')
  await expect.poll(() => badge(s)).toBe(0)
})

test('N9b 卡开着直接打字：答的是眼前这一题，带上题面，另一题还留着', async () => {
  const s = await setup()
  await sayThenLeave(s.page, '异步两问')
  await expect.poll(() => badge(s)).toBe(2)
  await s.page.locator('.row[data-emp="甲"]').click()
  await expect(askCard(s.page)).toContainText('第一题：猫还是狗？')
  await s.page.getByLabel('输入框').fill('都不要，养鱼')
  await s.page.getByLabel('输入框').press('Enter')
  await expect(s.page.locator('.say').last()).toHaveText('收到：第一题：猫还是狗？：都不要，养鱼')
  await expect.poll(() => badge(s)).toBe(1)
  await expect(askCard(s.page)).toContainText('第二题：红色还是蓝色？')
})

test('N10 同一次停住反复重试不叠加，真正发出去才清掉', async () => {
  const s = await setup()
  await s.page.locator('.row[data-emp="甲"]').click()
  const failed = () => s.page.evaluate(() => window.crewdeck.send('甲', '通知接不上').then(() => false, () => true))
  expect(await failed()).toBe(true)
  await expect.poll(() => badge(s)).toBe(1)
  expect(await failed()).toBe(true)
  await expect.poll(() => badge(s)).toBe(1)
  await s.page.evaluate(() => window.crewdeck.send('甲', '慢慢说'))
  await expect(s.page.getByRole('button', { name: '停下', exact: true })).toBeVisible()
  await expect.poll(() => badge(s)).toBe(0)
  await s.page.getByRole('button', { name: '停下', exact: true }).click()
  await expect(s.page.getByRole('button', { name: '发送', exact: true })).toBeVisible(BEFORE_FALLBACK)
  expect(badge(s)).toBe(0)
})

test('N11 先出选择题再停住，答案带着员工继续做完后两件都清掉', async () => {
  const s = await setup()
  await sayThenLeave(s.page, '异步问后停住')
  await expect.poll(() => badge(s)).toBe(2)
  await s.page.locator('.row[data-emp="甲"]').click()
  await answerAsk(s.page, '狗')
  await expect(s.page.locator('.say').last()).toContainText('收到：狗')
  await expect.poll(() => badge(s)).toBe(0)
})

test('N12 普通问题的回复首次没接上，重发成功同时解决原问题和发送停顿', async () => {
  const s = await setup()
  await sayThenLeave(s.page, '要什么颜色？')
  await expect.poll(() => badge(s)).toBe(1)
  await s.page.locator('.row[data-emp="甲"]').click()
  const failed = await s.page.evaluate(() => window.crewdeck.send('甲', '通知接不上').then(() => false, () => true))
  expect(failed).toBe(true)
  await expect.poll(() => badge(s)).toBe(2)
  await s.page.evaluate(() => window.crewdeck.send('甲', '请用绿色'))
  await expect(s.page.locator('.say').last()).toHaveText('收到：请用绿色')
  await expect.poll(() => badge(s)).toBe(0)
})

test('N13 通知允许但系统「标记应用图标」关着：程序坞卡显示提示，点按钮走系统设置跳转', async () => {
  const s = await setup({ env: { CREWDECK_TEST_BADGE_SETTING: 'off' } })
  const settings = await openSettings(s)
  await settings.getByRole('button', { name: '通知', exact: true }).click()
  const card = settings.locator('.notify-card').filter({ hasText: '程序坞数字' })
  await expect(card).toContainText('系统设置里 Crewdeck 的『标记应用图标』关着，打开后才会显示数字')
  await card.getByRole('button', { name: '去系统设置打开' }).click()
  await expect.poll(() => s.read().filter((x) => x.打开通知设置)).toHaveLength(1)
})
