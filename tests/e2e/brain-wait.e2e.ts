import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { appendEntry } from '../../src/main/conversation/log'
import { BEFORE_FALLBACK, BRAIN_UP, config, FAKE_CLAUDE, launch, seedEmployee, tmp, type Launched } from './helpers'

// #118 等大脑：新建会话的等待行（S1～S3）、换大脑的路线和状态字（S5～S10），逐态截图并量核心尺寸。
// 设 BW_EVIDENCE=<目录> 时截图和尺寸写到那里（定稿对照用），不设就写进这次测试自己的输出目录。

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

const PROTO = path.join(os.homedir(), 'Documents/projects/crewdeck/specs/大脑等待体验/定稿/大脑等待交互稿.html')
const VALID = '## 手上的活\n交接事名\n\n## 最近委托和没定的事\n等确定\n\n## 最近几轮原话\n原话\n\n## 更多去哪看\n记录'
const brain = (page: Page) => page.getByRole('button', { name: '大脑', exact: true })
const panel = (page: Page) => page.locator('.brain-pop')
const box = (page: Page) => page.getByLabel('输入框')

function evidence(name: string): string {
  const dir = process.env.BW_EVIDENCE ?? test.info().outputPath()
  fs.mkdirSync(dir, { recursive: true })
  return path.join(dir, name)
}

/** 包一层假 Claude：查版本和登录、起会话进程可以放慢；独立写交接（-p --output-format json）等闸门放开才交稿。 */
function claudeLauncher(): string {
  const dir = tmp('claude-wrap')
  const file = path.join(dir, 'claude.mjs')
  fs.writeFileSync(file, `#!/usr/bin/env node
import fs from 'node:fs'
const a = process.argv.slice(2)
const env = process.env
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
if (a[0] === '--version' || a[0] === 'auth') await sleep(Number(env.SLOW_CHECK_MS) || 0)
if (a.includes('--session-id') && env.SLOW_SESSION_MS) await sleep(Number(env.SLOW_SESSION_MS))
const at = a.indexOf('--output-format')
if (at >= 0 && a[at + 1] === 'json') {
  for await (const c of process.stdin) void c
  while (env.DRAFT_GATE && fs.existsSync(env.DRAFT_GATE)) await sleep(50)
  console.log(JSON.stringify({ result: env.DRAFT_BODY ?? '' }))
  process.exit(0)
}
await import(${JSON.stringify(FAKE_CLAUDE)})
`, { mode: 0o755 })
  return file
}

/** 研发员工 + 一位旁边的员工；history：先放进对话的老板原话条数（换大脑时算「N 轮对话」）。 */
function office(main: 'claude' | 'codex' | 'dsh', history = 0) {
  const root = tmp('root')
  const state = tmp('state')
  fs.mkdirSync(path.join(root, '项目'), { recursive: true })
  const dir = seedEmployee(root, '研发员工', config({ 名字: '研发员工', 头衔: '用 Shipwright 帮你开发', 主脑: main, 能换成: ['claude', 'codex', 'dsh', 'agy'], 工作目录: '{根}/项目' }), '我是研发员工。')
  seedEmployee(root, 'GitHub 自动贡献员', config({ 名字: 'GitHub 自动贡献员', 头衔: '盯着 PR #6281', 主脑: 'codex', 能换成: [], 工作目录: '{根}/项目' }), '我盯 PR。')
  for (const id of ['研发员工', 'GitHub 自动贡献员']) acceptGuard({ root, state }, id)
  for (let i = 0; i < history; i++) {
    appendEntry(dir, '你', `第 ${i + 1} 件事：把发版清单里的这一项再核对一遍，顺便看看测试。`)
    appendEntry(dir, '员工', `好的，第 ${i + 1} 件看过了。`)
  }
  return { root, state, dir }
}

async function size(app: ElectronApplication, kind: 'std' | 'min') {
  await app.evaluate(({ BrowserWindow }, k) => BrowserWindow.getAllWindows()[0]?.setSize(k === 'min' ? 904 : 1100, k === 'min' ? 560 : 720), kind)
  await new Promise((r) => setTimeout(r, 300))
}

async function select(page: Page) {
  await page.locator('.row[data-emp="研发员工"]').click()
  await expect(brain(page)).toBeVisible()
}

/** 读等待行的核心尺寸（定稿第四节）。 */
const WAIT_METRICS = () => {
  const steps = [...document.querySelectorAll<HTMLElement>('.wait-steps .s')]
  const what = document.querySelector<HTMLElement>('.typing .what')
  const row = document.querySelector<HTMLElement>('.wait-steps')
  if (!steps.length || !what || !row) return undefined
  const before = getComputedStyle(steps[0]!, '::before')
  const ok = document.querySelector<HTMLElement>('.wait-steps .s.ok')
  const rows = getComputedStyle(row)
  return {
    圈宽: parseFloat(before.width), 圈高: parseFloat(before.height),
    圈字间距: parseFloat(getComputedStyle(steps[0]!).columnGap),
    步骤横距: parseFloat(rows.columnGap), 换行上下: parseFloat(rows.rowGap),
    字号: parseFloat(getComputedStyle(what).fontSize), 行高: parseFloat(getComputedStyle(what).lineHeight),
    步一左到步二左: Math.round((steps[1]!.getBoundingClientRect().left - steps[0]!.getBoundingClientRect().left) * 10) / 10,
    截断: getComputedStyle(what).webkitLineClamp,
    勾色: ok ? getComputedStyle(ok, '::after').backgroundColor : undefined
  }
}

/** 读换大脑面板的核心尺寸（R11）。 */
const PANEL_METRICS = () => {
  const pop = document.querySelector<HTMLElement>('.brain-pop')
  const slot = document.querySelector<HTMLElement>('.brain-slot')
  const comp = document.querySelector<HTMLElement>('.comp')
  if (!pop || !slot || !comp) return undefined
  const lines = [...document.querySelectorAll<HTMLElement>('.brain-progress .ln')].map((l) => Math.round(l.getBoundingClientRect().width * 10) / 10)
  const status = pop.querySelector<HTMLElement>('.pop-head [role=status]')
  const step = pop.querySelector<HTMLElement>('.brain-progress span')
  const hint = pop.querySelector<HTMLElement>('.brain-actions span')
  return {
    面板宽: pop.getBoundingClientRect().width, 面板高: pop.getBoundingClientRect().height,
    进度格宽: slot.getBoundingClientRect().width, 进度格高: slot.getBoundingClientRect().height,
    离输入框: Math.round((comp.getBoundingClientRect().top - pop.getBoundingClientRect().bottom) * 10) / 10,
    连线: lines, 状态字号: status ? parseFloat(getComputedStyle(status).fontSize) : undefined,
    进度字号: step ? parseFloat(getComputedStyle(step).fontSize) : undefined,
    提示字号: hint ? parseFloat(getComputedStyle(hint).fontSize) : undefined
  }
}

function record(name: string, value: unknown) {
  const file = evidence('尺寸.json')
  const all = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown> : {}
  all[name] = value
  fs.writeFileSync(file, JSON.stringify(all, null, 2))
}

async function stop(page: Page) {
  await page.getByRole('button', { name: '停下' }).click().catch(() => undefined)
}

for (const look of [
  { theme: 'light' as const, win: 'std' as const },
  { theme: 'dark' as const, win: 'std' as const },
  { theme: 'light' as const, win: 'min' as const }
]) {
  test(`S1 Claude 冷启动：叫醒 → 准备对话 → 在想，满 5 秒补秒数，走到在想时侧栏同步（${look.theme}/${look.win}）`, async () => {
    const o = office('claude')
    L = await launch({ ...o, theme: look.theme, env: { CREWDECK_BRAIN_CLAUDE: claudeLauncher(), SLOW_CHECK_MS: '1500', SLOW_SESSION_MS: '6500', FAKE_BRAIN_HOLD: '1' } })
    const { page } = L
    await page.emulateMedia({ colorScheme: look.theme })
    await size(L.app, look.win)
    await select(page)
    await box(page).fill('帮我看下 0.9.31 还差什么')
    await box(page).press('Enter')
    const line = page.locator('.typing .wait-steps')
    await expect(line).toBeVisible()
    await expect(line.locator('.s')).toHaveText(['叫醒 Claude Code', '准备对话', '在想'])
    await expect(line.locator('.t')).toHaveCount(0) // 前 5 秒不报秒数
    await expect(line.locator('.s.ok')).toHaveText(['叫醒 Claude Code'], { timeout: 8000 })
    await expect(line.locator('.s.now')).toHaveText('准备对话')
    await expect(line.locator('.t')).toHaveText(/^已 7 秒 · 平时约 12 秒$/, { timeout: 8000 })
    await expect(page.locator('.row[data-emp="研发员工"] .doing-what')).toHaveText('正在干活')
    await page.screenshot({ path: evidence(`new-cold-after-${look.theme}-${look.win}.png`), animations: 'disabled' })
    if (look.theme === 'light' && look.win === 'std') record('S1 等待行', await page.evaluate(WAIT_METRICS))
    // 收到 system/init：准备对话打勾，走到「在想」，侧栏副标题同步
    await expect(line.locator('.s.now')).toHaveText('在想', { timeout: 8000 })
    await expect(line.locator('.s.ok')).toHaveCount(2)
    await expect(page.locator('.row[data-emp="研发员工"] .doing-what')).toHaveText('在想')
    await expect(page.locator('.row[data-emp="研发员工"] .doing b')).toHaveCount(0)
    await stop(page)
    await expect(page.locator('.typing')).toHaveCount(0, BEFORE_FALLBACK)
  })
}

test('S2 Claude 点开员工时已预热：第一句只剩「在想」，聚焦和再点员工后侧栏仍同步', async () => {
  const o = office('claude')
  L = await launch({ ...o, env: { FAKE_CLAUDE_EARLY_INIT: '1', FAKE_BRAIN_HOLD: '1' } })
  const { page, fake } = L
  await select(page)
  await expect.poll(() => fake.read().some((l) => l.类 === '预热读设置')).toBe(true)
  await new Promise((r) => setTimeout(r, 300))
  await box(page).fill('帮我看下 0.9.31 还差什么')
  await box(page).press('Enter')
  await expect(page.locator('.typing')).toHaveText('在想')
  await expect(page.locator('.wait-steps')).toHaveCount(0)
  await expect(page.locator('.row[data-emp="研发员工"] .doing-what')).toHaveText('在想')
  expect(fake.read().filter((l) => l.类 === '起')).toHaveLength(1)
  await page.screenshot({ path: evidence('new-warm-after-light-std.png'), animations: 'disabled' })
  const sidebar = page.locator('.row[data-emp="研发员工"] .doing-what')
  for (const action of ['聚焦', '再点员工']) {
    if (action === '再点员工') {
      await box(page).fill('再看一遍')
      await box(page).press('Enter')
      await expect(sidebar).toHaveText('在想')
    }
    // 等新员工出现在侧栏，确认这次名册已经替换完，避免在刷新前误通过。
    const id = action + '时入职'
    seedEmployee(o.root, id, config({ 名字: id, 工作目录: '{根}/项目' }), '新同事')
    acceptGuard(o, id)
    if (action === '聚焦') await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    else await select(page)
    await expect(page.locator(`.row[data-emp="${id}"]`)).toBeVisible()
    await expect(page.locator('.typing')).toHaveText('在想')
    expect.soft(await sidebar.textContent(), action).toBe('在想')
    await stop(page)
    await expect(page.locator('.typing')).toHaveCount(0, BEFORE_FALLBACK)
    await expect(sidebar).toHaveCount(0)
  }
})

test('S3 Codex 冷启动：叫醒 Codex → 检查登录 → 在想', async () => {
  const o = office('codex')
  // 选中时已经开始预热。让握手等到发出第一句，确保测到完整的冷启动。
  const gate = path.join(tmp('gate'), '等叫醒')
  fs.writeFileSync(gate, '')
  L = await launch({ ...o, env: { FAKE_CODEX_INIT_GATE: gate, FAKE_CODEX_ACCOUNT_DELAY: '2500', FAKE_BRAIN_HOLD: '1' } })
  const { page } = L
  await select(page)
  await box(page).fill('帮我看下 0.9.31 还差什么')
  await box(page).press('Enter')
  const line = page.locator('.typing .wait-steps')
  await expect(line.locator('.s')).toHaveText(['叫醒 Codex', '检查登录', '在想'])
  await expect(line.locator('.s.now')).toHaveText('叫醒 Codex')
  fs.rmSync(gate)
  await expect(line.locator('.s.now')).toHaveText('检查登录')
  await expect(line.locator('.s.now')).toHaveText('在想', { timeout: 8000 })
  await expect(page.locator('.row[data-emp="研发员工"] .doing-what')).toHaveText('在想')
  await page.screenshot({ path: evidence('new-codex-after-light-std.png'), animations: 'disabled' })
  await stop(page)
})

test('S4 同一家换模型：打开当前大脑时右上角不显示字（R7 不改）', async () => {
  const o = office('claude')
  L = await launch({ ...o })
  const { page } = L
  await select(page)
  await brain(page).click()
  await expect(panel(page)).toBeVisible()
  await expect(panel(page).locator('.pop-head [role=status]')).toHaveText('')
  await page.screenshot({ path: evidence('model-after-light-std.png'), animations: 'disabled' })
})

/** 先真说一句（有了原会话），再打开面板选好目标大脑、点切换。 */
async function startSwitch(page: Page, to: string, short: string) {
  await box(page).fill('0.9.31 的定版测试在跑，大概 25 分钟。')
  await box(page).press('Enter')
  await expect(page.locator('.say').last()).toContainText('收到', BRAIN_UP)
  await expect(page.locator('.typing')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => window.crewdeck.runtime('研发员工').then((r: { 状态?: string }) => r.状态))).toBe('空闲')
  await brain(page).click()
  await panel(page).getByRole('button', { name: `换成 ${to}` }).click()
  await page.getByLabel('切换模型', { exact: true }).selectOption('$default')
  await panel(page).getByRole('button', { name: `切换到 ${short}` }).click()
  // 按下就收起（#156）；点开看进度
  await expect(panel(page)).toHaveCount(0)
  await brain(page).click()
}

for (const look of [
  { theme: 'light' as const, win: 'std' as const },
  { theme: 'dark' as const, win: 'std' as const },
  { theme: 'light' as const, win: 'min' as const }
]) {
  test(`S5 长对话、旧 Claude 写交接：中间写「Claude Code 写交接」，右上角「30 轮对话 · 已 N 秒 / 约 15 秒」，收起不影响交接（${look.theme}/${look.win}）`, async () => {
    const o = office('claude', 29)
    const gate = path.join(tmp('gate'), '等写完')
    fs.writeFileSync(gate, '')
    L = await launch({ ...o, theme: look.theme, env: { CREWDECK_BRAIN_CLAUDE: claudeLauncher(), DRAFT_GATE: gate, DRAFT_BODY: VALID } })
    const { page } = L
    await page.emulateMedia({ colorScheme: look.theme })
    await size(L.app, look.win)
    await select(page)
    await startSwitch(page, 'Codex', 'Codex')
    const progress = panel(page).locator('.brain-progress span')
    await expect(progress).toHaveText(['连接 Codex', 'Claude Code 写交接', '继续写'])
    await expect(panel(page).locator('.brain-progress')).toHaveAttribute('data-phase', 'handover')
    await expect(panel(page).locator('.pop-head [role=status]')).toHaveText('30 轮对话 · 约 15 秒')
    await expect(panel(page).locator('.brain-actions span')).toHaveText('收起不影响交接')
    await expect(panel(page).locator('.pop-head [role=status]')).toHaveText('30 轮对话 · 已 6 秒 / 约 15 秒', { timeout: 9000 })
    await page.screenshot({ path: evidence(`sw-long-after-${look.theme}-${look.win}.png`), animations: 'disabled' })
    if (look.theme === 'light' && look.win === 'std') {
      record('S5 面板', await page.evaluate(PANEL_METRICS))
      // 收起：切换照常进行，胶囊写「正在切到 Codex…」
      await panel(page).getByRole('button', { name: '收起' }).click()
      await expect(panel(page)).toHaveCount(0)
      await expect(brain(page)).toContainText('正在切到 Codex…')
      await page.screenshot({ path: evidence('sw-long-fold-after-light-std.png'), animations: 'disabled' })
    }
    // 三种窗口都等切换提交，避免 afterEach 在交接刚放行时打断它。
    fs.rmSync(gate)
    await expect(brain(page)).not.toContainText('正在切到', { timeout: 15000 })
    await expect(brain(page)).toHaveAttribute('title', 'Codex')
  })
}

test('S6 短对话：连接时中间那步就写「直接带入对话」，右上角「检查登录 · 约 2～6 秒」', async () => {
  const o = office('claude')
  L = await launch({ ...o, env: { FAKE_CODEX_ACCOUNT_DELAY: '3000' } })
  const { page } = L
  await select(page)
  await startSwitch(page, 'Codex', 'Codex')
  await expect(panel(page).locator('.brain-progress')).toHaveAttribute('data-phase', 'connecting')
  await expect(panel(page).locator('.brain-progress span')).toHaveText(['连接 Codex', '直接带入对话', '继续写'])
  await expect(panel(page).locator('.pop-head [role=status]')).toHaveText('检查登录 · 约 2～6 秒')
  await expect(panel(page).locator('.brain-actions span')).toHaveCount(0)
  await page.screenshot({ path: evidence('sw-short-after-light-std.png'), animations: 'disabled' })
  await expect(brain(page)).toContainText('Codex', { timeout: 15000 })
})

for (const theme of ['light', 'dark'] as const) {
  test(`S7 旧 Codex 写不了：中间那步改名「Claude Code 补写交接」，右上角「改由 Claude Code 整理」（${theme}）`, async () => {
    const o = office('codex', 29)
    const gate = path.join(tmp('gate'), '等写完')
    fs.writeFileSync(gate, '')
    L = await launch({ ...o, theme, env: { CREWDECK_BRAIN_CLAUDE: claudeLauncher(), DRAFT_GATE: gate, DRAFT_BODY: VALID } })
    const { page } = L
    await page.emulateMedia({ colorScheme: theme })
    await select(page)
    await startSwitch(page, 'Claude Code', 'Claude Code')
    await expect(panel(page).locator('.brain-progress span')).toHaveText(['连接 Claude Code', 'Claude Code 补写交接', '继续写'])
    await expect(panel(page).locator('.pop-head [role=status]')).toHaveText(/^改由 Claude Code 整理 · 约 15 秒$/)
    await expect(panel(page).locator('.pop-head [role=status]')).toHaveText('改由 Claude Code 整理 · 已 6 秒 / 约 15 秒', { timeout: 9000 })
    await page.screenshot({ path: evidence(`sw-fallback-after-${theme}-std.png`), animations: 'disabled' })
    if (theme === 'light') {
      const m = await page.evaluate(PANEL_METRICS)
      record('S7 面板（最长组合）', m)
      expect(m!.连线.every((w) => w >= 8)).toBe(true)
    }
    fs.rmSync(gate)
    await expect(brain(page)).toContainText('Claude', { timeout: 15000 })
  })
}

test('S9 DeepSeek 换 Codex：新大脑写交接，中间写「Codex 写交接」，右上角「30 轮对话 · 约 18 秒」', async () => {
  const o = office('dsh', 29)
  const gate = path.join(tmp('gate'), '等写完')
  fs.writeFileSync(gate, '')
  L = await launch({ ...o, env: { FAKE_HANDOFF_BODY: VALID, FAKE_HANDOFF_WAIT: gate } })
  const { page } = L
  await select(page)
  await startSwitch(page, 'Codex', 'Codex')
  await expect(panel(page).locator('.brain-progress span')).toHaveText(['连接 Codex', 'Codex 写交接', '继续写'])
  await expect(panel(page).locator('.pop-head [role=status]')).toHaveText('30 轮对话 · 约 18 秒')
  await page.screenshot({ path: evidence('sw-newwrite-after-light-std.png'), animations: 'disabled' })
  fs.rmSync(gate)
  await expect(brain(page)).toContainText('Codex', { timeout: 15000 })
})

test('S10 DeepSeek 换 Antigravity：两边都不写，中间写「整理交接摘要」，右上角「马上好」', async () => {
  const o = office('dsh', 29)
  L = await launch({ ...o, env: { FAKE_AGY_NEW_DELAY: '2500' } })
  const { page } = L
  await select(page)
  await startSwitch(page, 'Antigravity', 'Antigravity')
  await expect(panel(page).locator('.brain-progress span')).toHaveText(['连接 Antigravity', '整理交接摘要', '继续写'])
  await expect(panel(page).locator('.pop-head [role=status]')).toHaveText('检查登录 · 约 2～6 秒')
  await page.screenshot({ path: evidence('sw-local-after-light-std.png'), animations: 'disabled' })
  await expect(brain(page)).toContainText('Antigravity', { timeout: 15000 })
})

// 定稿值：同一套量法在交互稿上量一遍（交互稿在本机定稿目录里才量；没有就跳过）
test('定稿值：在交互稿上量同一批节点', async () => {
  test.skip(!process.env.BW_EVIDENCE || !fs.existsSync(PROTO), '只在出定稿对照时跑')
  L = await launch({})
  const proto = async (hash: string, wait: number) => {
    const win = await L!.app.evaluate(async ({ BrowserWindow }, url) => {
      const w = new BrowserWindow({ width: 1400, height: 900, show: false })
      await w.loadURL(url)
      return w.id
    }, `file://${PROTO}#${hash}`)
    const page = L!.app.windows().find((p) => p.url().startsWith('file://') && p.url().includes('scene='))!
    await new Promise((r) => setTimeout(r, wait))
    return { page, win }
  }
  const cold = await proto('scene=new-cold&state=after&theme=light&size=std', 7500)
  record('定稿 S1 等待行', await cold.page.evaluate(WAIT_METRICS))
  await cold.page.close()
  const long = await proto('scene=sw-long&state=after&theme=light&size=std', 4000)
  record('定稿 S5 面板', await long.page.evaluate(PANEL_METRICS))
  await long.page.close()
  const fallback = await proto('scene=sw-fallback&state=after&theme=light&size=std', 9500)
  record('定稿 S7 面板（最长组合）', await fallback.page.evaluate(PANEL_METRICS))
})
