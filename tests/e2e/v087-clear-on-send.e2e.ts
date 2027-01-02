import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { BEFORE_FALLBACK, config, confirmBrainSwitch, FAKE_CLAUDE, launch, seedEmployee, tmp, type Launched } from './helpers'

// 点发送就清空输入框和等着发的附件；未保存或主动停下才放回，已记录的失败从对话重试

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})
const brain = (page: Page) => page.getByRole('button', { name: '大脑', exact: true })
const panel = (page: Page) => page.getByRole('dialog', { name: '大脑详情' })
const box = (page: Page) => page.getByLabel('输入框')
const chips = (page: Page) => page.getByLabel('要发的附件')

async function setup(env: Record<string, string> = {}) {
  L = await launch({ env })
  const { page } = L
  await page.getByRole('button', { name: '建演练员工' }).click()
  await brain(page).click()
  await page.getByRole('button', { name: '换成 Claude Code' }).click()
  await confirmBrainSwitch(page)
  await expect(brain(page)).toContainText('Claude Code')
  return L
}

async function pick(page: Page, field: string, value: string) {
  if (!(await panel(page).isVisible())) await brain(page).click()
  await panel(page).getByLabel(field, { exact: true }).selectOption(value)
  await expect(panel(page).getByLabel(field, { exact: true })).toHaveValue(value)
  await brain(page).click() // 收起面板，露出输入框
}

function file(name = '稿子.txt', body = '附件的正文') {
  const f = path.join(tmp('files'), name)
  fs.writeFileSync(f, body)
  return f
}

async function attach(page: Page, f: string) {
  await page.getByLabel('选择文件').setInputFiles(f)
  await expect(chips(page).getByText(path.basename(f))).toBeVisible()
}

test('P1 点发送就清空输入框和附件，不等它接上', async () => {
  const { page, fake } = await setup({ FAKE_CLAUDE_SETTING_DELAY: '1200' })
  await pick(page, '模型', 'fable')
  await attach(page, file())
  const text = '第一行\n第二行，带时间戳 2026-11-30 01:00'
  await box(page).fill(text)
  await box(page).press('Enter')
  await expect(box(page)).toHaveValue('', { timeout: 400 })
  await expect(chips(page).locator('.att-chip')).toHaveCount(0, { timeout: 400 })
  expect(fake.read().filter((row) => row.类 === '一轮')).toHaveLength(0)
  await expect(page.locator('.say').last()).toContainText('收到：')
  await expect(page.locator('.say').last()).toContainText('第二行')
  await expect(page.locator('.me').last()).toContainText('稿子.txt')
  await expect(page.locator('.me').last()).toContainText('第二行')
  await expect(chips(page).locator('.att-chip')).toHaveCount(0)
})

test('P2 设置被拒：原话和附件只留在对话，改掉设置后点重试', async () => {
  const { page, fake } = await setup({ FAKE_CLAUDE_SETTING_DELAY: '1200', FAKE_CLAUDE_REJECT_EFFORT: 'max' })
  await pick(page, '模型', 'opus')
  await pick(page, '思考等级', 'max')
  await attach(page, file('带附件的稿子.txt'))
  const text = '这句已记下\n第二行'
  await box(page).fill(text)
  await box(page).press('Enter')
  await expect(box(page)).toHaveValue('', { timeout: 400 })
  await expect(chips(page).locator('.att-chip')).toHaveCount(0, { timeout: 400 })
  await expect(page.locator('.input-note.bad')).toContainText('已记下，没发出去：')
  await expect(page.locator('.input-note.bad')).toContainText('effort rejected')
  await expect(page.locator('.me')).toHaveCount(1)
  await expect(page.getByLabel('出错停住了')).toContainText('effort rejected')
  await expect(box(page)).toHaveValue('')
  await expect(chips(page).locator('.att-chip')).toHaveCount(0)
  await expect(page.locator('.me')).toContainText('带附件的稿子.txt')
  expect(fake.read().filter((row) => row.类 === '一轮')).toHaveLength(0)
  await pick(page, '思考等级', 'low')
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await expect(page.locator('.say').last()).toContainText('收到：这句已记下')
  await expect(page.locator('.me')).toHaveCount(1)
  await expect(page.locator('.input-note.bad')).toHaveCount(0)
  await expect(chips(page).locator('.att-chip')).toHaveCount(0)
})

test('P3 还没接上就停下：字和附件回到框里', async () => {
  const { page, fake } = await setup({ FAKE_CLAUDE_SETTING_DELAY: '1200' })
  await pick(page, '模型', 'sonnet')
  await attach(page, file('停下的稿子.txt'))
  const text = '还没接上就停'
  await box(page).fill(text)
  await box(page).press('Enter')
  await expect(box(page)).toHaveValue('', { timeout: 400 })
  await expect.poll(() => fake.read().filter((row) => row.类 === '选项控制').length).toBeGreaterThan(0)
  await page.getByRole('button', { name: '停下' }).click()
  await expect(page.locator('.input-note.bad')).toContainText('字和附件还在框里', BEFORE_FALLBACK)
  await expect(box(page)).toHaveValue(text)
  await expect(chips(page).locator('.att-chip')).toHaveCount(1)
})

test('P4 发送途中写的新草稿：成功不清、也不被旧句盖掉', async () => {
  const { page } = await setup({ FAKE_CLAUDE_SETTING_DELAY: '1200' })
  await pick(page, '模型', 'fable')
  await box(page).fill('旧的一句')
  await box(page).press('Enter')
  await box(page).fill('新写的一句')
  await expect(page.locator('.say').last()).toContainText('收到：旧的一句')
  await expect(box(page)).toHaveValue('新写的一句')
})

// 从回车事件计时，抓住第一帧状态，不能只在等到气泡之后再看「在想」。
async function firstStatus(page: Page, text: string) {
  await box(page).fill(text)
  const probe = await page.evaluateHandle((text) => {
    const first = new Promise<{ ms: number; status: string; above: boolean }>(resolve => {
      document.addEventListener('keydown', () => {
        const start = performance.now()
        const observer = new MutationObserver(() => {
          const line = document.querySelector<HTMLElement>('.typing')
          if (!line?.innerText) return
          const mine = [...document.querySelectorAll<HTMLElement>('.me')].find(e => e.innerText.includes(text))
          observer.disconnect()
          resolve({ ms: performance.now() - start, status: line.innerText.trim(),
            above: !!mine && mine.getBoundingClientRect().bottom <= line.getBoundingClientRect().top })
        })
        observer.observe(document.body, { subtree: true, childList: true, characterData: true })
      }, { once: true, capture: true })
    })
    return { first }
  }, text)
  await box(page).press('Enter')
  const frame = await probe.evaluate(p => p.first)
  await probe.dispose()
  console.log(text, frame)
  expect(frame.ms).toBeLessThanOrEqual(200)
  expect(frame.above).toBe(true)
  return frame.status
}

test('首句和叫醒提示一起出现，接通后回到在想，第二句不再叫醒', async () => {
  const gate = file('延迟读设置')
  L = await launch({ env: { FAKE_CODEX_START_DELAY: '1100', FAKE_CODEX_CONFIG_DELAY_FILE: gate, FAKE_CODEX_CONFIG_DELAY: '1200' } })
  const { page, fake } = L
  await page.getByRole('button', { name: '建演练员工' }).click()
  // 预热已完成，回执前两处都是单行「正在干活」。thread/start 回来后，读默认设置期间一起进入「在想」。
  await page.evaluate(() => window.crewdeck.runtime('演练员工'))
  const side = page.locator('.row[data-emp="演练员工"] .doing-what')
  expect(await firstStatus(page, '第一句慢慢说')).toBe('正在干活')
  await expect(side).toHaveText('正在干活')
  await expect(page.locator('.typing .wait-steps')).toHaveCount(0)
  expect(fake.read().some(row => row.类 === '开会话')).toBe(false)
  if (process.env.BW_EVIDENCE) await page.screenshot({ path: path.join(process.env.BW_EVIDENCE, 'codex-warm-opening.png') })
  await expect.poll(() => fake.read().some(row => row.类 === '读配置延迟')).toBe(true)
  await expect(side).toHaveText('在想')
  await expect(page.locator('.typing')).toHaveText('在想')
  if (process.env.BW_EVIDENCE) await page.screenshot({ path: path.join(process.env.BW_EVIDENCE, 'codex-warm-thinking.png') })
  expect(fake.read().some(row => row.类 === '一轮')).toBe(false)
  await expect(page.locator('.me')).toHaveCount(1)
  await expect.poll(() => fake.read().some(row => row.类 === '一轮')).toBe(true) // 真接上了再停；没接上就停的，下一句要重新接，由下面「没起好时点停下」那条守
  await page.getByRole('button', { name: '停下' }).click()
  await expect(page.locator('.typing')).toHaveCount(0, BEFORE_FALLBACK)
  fs.unlinkSync(gate)
  expect(await firstStatus(page, '第二句慢慢说')).toBe('在想')
  await expect(page.locator('.me')).toHaveCount(2)
  await page.getByRole('button', { name: '停下' }).click()
})

test('Claude 一直没起好时点停下：1 秒内停住，字回到输入框，起好后再发只送一次', async () => {
  const root = tmp('root'), state = tmp('state'), dir = tmp('claude-stuck')
  const gate = path.join(dir, '卡住'), launcher = path.join(dir, 'claude')
  fs.writeFileSync(gate, '')
  fs.writeFileSync(launcher, `#!/bin/sh\ncase "$1" in --version|auth) while [ -e '${gate}' ]; do sleep 0.05; done;; esac\nexec '${FAKE_CLAUDE}' "$@"\n`, { mode: 0o755 })
  seedEmployee(root, '巡查员', config({ 名字: '巡查员', 头衔: '看流量', 主脑: 'claude' }), '我是巡查员。')
  acceptGuard({ root, state }, '巡查员')
  L = await launch({ root, state, env: { CREWDECK_BRAIN_CLAUDE: launcher } })
  const { page, fake } = L
  await page.locator('.row[data-emp="巡查员"]').click()
  const stop = page.getByRole('button', { name: '停下' })
  const shoot = async (name: string) => { if (process.env.STOP_SHOTS) await page.screenshot({ path: path.join(process.env.STOP_SHOTS, `${name}.png`) }) }
  for (const round of [1, 2]) { // 停下以后再发，还能再停
    await box(page).fill('我电脑流量最近消耗这么多')
    await box(page).press('Enter')
    await expect(stop).toBeVisible()
    await page.waitForTimeout(600)
    await shoot(`${round}-还在接`)
    const t = Date.now()
    await stop.click()
    await expect(stop).toHaveCount(0, { timeout: 1000 })
    await expect(box(page)).toHaveValue('我电脑流量最近消耗这么多', { timeout: 1000 })
    await expect(page.locator('.typing')).toHaveCount(0, { timeout: 1000 }) // 「在想」也得一起收掉
    await expect(page.locator('.input-note.bad')).toHaveText('你停下了，这句没发出去；字和附件还在框里')
    console.log(`第 ${round} 次停下用了 ${Date.now() - t} 毫秒`)
    await shoot(`${round}-停住了`)
  }
  fs.rmSync(gate)
  await box(page).press('Enter')
  await expect(page.locator('.say').last()).toContainText('收到：')
  await expect(stop).toHaveCount(0)
  await shoot('3-再发接上了')
  expect(fake.read().filter(row => row.类 === '一轮')).toHaveLength(1)
})

test('还没接上时已经在写下一句，按快捷键停下：上一句连附件留在对话里能重试，框里只有新写的', async () => {
  const root = tmp('root'), state = tmp('state'), dir = tmp('claude-stuck')
  const gate = path.join(dir, '卡住'), launcher = path.join(dir, 'claude')
  fs.writeFileSync(gate, '')
  fs.writeFileSync(launcher, `#!/bin/sh\ncase "$1" in --version|auth) while [ -e '${gate}' ]; do sleep 0.05; done;; esac\nexec '${FAKE_CLAUDE}' "$@"\n`, { mode: 0o755 })
  seedEmployee(root, '巡查员', config({ 名字: '巡查员', 头衔: '看流量', 主脑: 'claude' }), '我是巡查员。')
  acceptGuard({ root, state }, '巡查员')
  L = await launch({ root, state, env: { CREWDECK_BRAIN_CLAUDE: launcher } })
  const { page, fake } = L
  await page.locator('.row[data-emp="巡查员"]').click()
  await attach(page, file('流量.txt'))
  await box(page).fill('慢慢说第一句')
  await box(page).press('Enter')
  await expect(page.getByRole('button', { name: '停下' })).toBeVisible()
  await box(page).fill('第二句')
  await page.keyboard.press('Meta+.')
  await expect(page.locator('.typing')).toHaveCount(0, { timeout: 1000 })
  await expect(box(page)).toHaveValue('第二句')
  await expect(chips(page).locator('.att-chip')).toHaveCount(0) // 上一句的附件不混进新稿
  await expect(page.locator('.me').last()).toContainText('第一句')
  await expect(page.locator('.me').last()).toContainText('流量.txt')
  await expect(page.locator('.input-note.bad')).toHaveText('你停下了，上一句没发出去，留在对话里，点「重试」再发；框里是你新写的')
  if (process.env.STOP_SHOTS) await page.screenshot({ path: path.join(process.env.STOP_SHOTS, '4-写下一句时停下.png') })
  fs.rmSync(gate)
  await page.getByRole('button', { name: '重试' }).click()
  await expect(page.locator('.say').last()).toContainText('第1句')
  // 重试已经送到、说到一半再停：那句发过了，不能再给「重试」
  await page.keyboard.press('Meta+.')
  await expect(page.locator('.typing')).toHaveCount(0, BEFORE_FALLBACK)
  await expect(page.locator('.marker').last()).toContainText('你让它停下了')
  await expect(page.getByRole('button', { name: '重试' })).toHaveCount(0)
  await expect(box(page)).toHaveValue('第二句')
  await box(page).press('Enter')
  await expect(page.locator('.say').last()).toContainText('第二句')
  const sent = fake.read().filter((row) => row.类 === '一轮').map((row) => String(row.内容))
  expect(sent).toHaveLength(2)
  expect(sent[0]).toContain('流量.txt')
  expect(sent[1]).not.toContain('流量.txt')
  expect(sent[1]).not.toContain('慢慢说第一句')
})

test('Claude 默认模型只写入原话还没回应时，停在「准备对话」这一步', async () => {
  const dir = tmp('claude-start')
  const launcher = path.join(dir, 'claude.mjs')
  const gate = path.join(dir, '等首答')
  fs.writeFileSync(launcher, `#!/usr/bin/env node
import fs from 'node:fs'
if (process.argv.includes('--session-id')) {
  const gate = ${JSON.stringify(gate)}
  fs.writeFileSync(gate, '')
  for (let i = 0; i < 500 && fs.existsSync(gate); i++) await new Promise(resolve => setTimeout(resolve, 20))
}
await import(${JSON.stringify(FAKE_CLAUDE)})
`, { mode: 0o755 })
  const { page } = await setup({ CREWDECK_BRAIN_CLAUDE: launcher })
  await box(page).fill('请慢慢说')
  await box(page).press('Enter')
  try {
    await expect.poll(() => fs.existsSync(gate)).toBe(true)
    await expect(page.locator('.me')).toHaveText('请慢慢说')
    // #118：换大脑时已经叫醒、查过登录，只剩起会话进程（等 system/init）这一步
    await expect(page.locator('.typing .wait-steps .s')).toHaveText(['准备对话', '在想'])
    await expect(page.locator('.typing .s.now')).toHaveText('准备对话')
  } finally {
    fs.rmSync(gate, { force: true })
  }
  await expect(page.locator('.typing')).toHaveText('在想')
  await page.getByRole('button', { name: '停下' }).click()
})

test('启动未登录保留一条原话和错误，登录后点重试只送一次、不重复记原话', async () => {
  const flag = path.join(tmp('login'), '未登录')
  L = await launch({ env: { FAKE_CODEX_LOGGED_OUT_FILE: flag } })
  const { page, fake, root } = L
  await page.getByRole('button', { name: '建演练员工' }).click()
  await expect(brain(page)).toHaveAttribute('data-bill', '订阅')
  // 预热时已登录，设置变更触发重开时才发现掉了登录。
  fs.writeFileSync(flag, '')
  // #118 R6：查到已登录会记 10 分钟；在「大脑接入」点重测才清掉，重开时重新查
  await page.evaluate(() => window.crewdeck.brainAccess('check', 'codex'))
  fs.mkdirSync(path.join(root, '.codex'))
  fs.writeFileSync(path.join(root, '.codex', 'config.toml'), '')
  const text = '请确认这一句'
  await box(page).fill(text)
  await box(page).press('Enter')
  await expect(page.locator('.input-note.bad')).toHaveText(/^已记下，没发出去：.*没登录/)
  await expect(page.locator('.me')).toHaveText(text)
  await expect(page.getByLabel('出错停住了')).toContainText('没登录')
  await expect(box(page)).toHaveValue('')
  expect(fake.read().filter(row => row.类 === '一轮')).toHaveLength(0)
  fs.unlinkSync(flag)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(box(page)).toBeEnabled()
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await expect(page.locator('.say').last()).toContainText('收到：' + text)
  await expect(page.locator('.me')).toHaveText(text)
  await expect(box(page)).toHaveValue('')
  await expect(page.locator('.input-note.bad')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '重试', exact: true })).toHaveCount(0)
  expect(fake.read().filter(row => row.类 === '一轮')).toHaveLength(1)
})

test('重试发出就清除程序坞停住红点，中途停下也不残留', async () => {
  const flag = path.join(tmp('login'), '未登录')
  const log = path.join(tmp('notify'), '通知.jsonl')
  const badge = () => fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    .findLast(row => row.程序坞 !== undefined)?.程序坞
  L = await launch({ env: { FAKE_CODEX_LOGGED_OUT_FILE: flag, CREWDECK_NOTIFY_LOG: log } })
  const { app, page, root, fake } = L
  await page.getByRole('button', { name: '建演练员工' }).click()
  await expect(brain(page)).toHaveAttribute('data-bill', '订阅')
  await app.evaluate(() => (globalThis as unknown as { __crewdeckSetFront(v: boolean): void }).__crewdeckSetFront(false))
  fs.mkdirSync(path.join(root, '.codex'))
  for (const round of [1, 2]) {
    fs.writeFileSync(flag, '')
    await page.evaluate(() => window.crewdeck.brainAccess('check', 'codex')) // #118 R6：重测清掉记着的登录
    fs.writeFileSync(path.join(root, '.codex', 'config.toml'), '# ' + round)
    await box(page).fill('进度慢' + round)
    await box(page).press('Enter')
    await expect(page.locator('.input-note.bad')).toContainText('没登录')
    await expect.poll(badge).toBe(1)
    fs.unlinkSync(flag)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(box(page)).toBeEnabled()
    await page.getByRole('button', { name: '重试', exact: true }).click()
    await expect.poll(() => fake.read().filter(row => row.类 === '一轮').length).toBe(round)
    await expect.poll(badge).toBe(0)
    await page.getByRole('button', { name: '停下' }).click()
    await expect(page.locator('.typing')).toHaveCount(0, BEFORE_FALLBACK)
    expect(badge()).toBe(0)
  }
})
