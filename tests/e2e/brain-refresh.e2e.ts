import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { BRAIN_UP, confirmBrainSwitch, FAKE_CLAUDE, FAKE_CODEX, FAKE_DSH, launch, tmp, type Launched } from './helpers'

const brains = {
  codex: { name: 'Codex', fake: FAKE_CODEX },
  claude: { name: 'Claude Code', fake: FAKE_CLAUDE },
  dsh: { name: 'DeepSeek Harness', fake: FAKE_DSH }
}

type Kind = keyof typeof brains
let app: Launched | undefined
test.afterEach(async () => { await app?.app.close(); app = undefined })

async function setup(kind: Kind, env: Record<string, string> = {}) {
  const dir = tmp('refresh-bin')
  const program = path.join(dir, kind + '.mjs')
  const source = fs.readFileSync(brains[kind].fake, 'utf8')
  let revision = 0
  const install = (version: string, change = (code: string) => code, inPlace = false) => {
    const target = path.join(dir, `cli-${++revision}.mjs`)
    const code = change(source).replace(/^(#!.*)\n/, `$1
if (process.argv[2] === '--version') {
  fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ 类: '查版本', 内容: ${JSON.stringify(version)} }) + '\\n')
  if (!${JSON.stringify(version)}) process.exit(1)
  console.log(${JSON.stringify(version)})
  process.exit(0)
}
`).replace("JSON.stringify(o) + '\\n')", "JSON.stringify({ ...o, pid: process.pid }) + '\\n')")
    if (inPlace) {
      fs.writeFileSync(program, code)
      fs.utimesSync(program, new Date(), new Date(Date.now() + 1000))
    } else {
      fs.writeFileSync(target, code, { mode: 0o755 })
      fs.symlinkSync(target, target + '.link')
      fs.renameSync(target + '.link', program)
    }
  }
  install('9.0.0')
  const fakeDir = tmp('refresh-data')
  app = await launch({ fakeDir, env: { [`CREWDECK_BRAIN_${kind.toUpperCase()}`]: program, ...env } })
  const { page, fake } = app
  await page.getByRole('button', { name: '建演练员工' }).click()
  if (kind !== 'codex') {
    const menu = page.getByRole('button', { name: '大脑', exact: true })
    await menu.click()
    await page.getByRole('button', { name: '换成 ' + brains[kind].name }).click()
    await confirmBrainSwitch(page)
    await expect(menu).toContainText(brains[kind].name)
    if (await page.getByRole('dialog', { name: '大脑详情' }).isVisible()) await menu.click()
  }
  const setup = {
    page, fakeDir, install,
    turns: () => fake.read().filter((row) => row.类 === '一轮'),
    versions: () => fake.read().filter((row) => row.类 === '查版本').map((row) => row.内容),
    focus: () => app!.app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!
      window.emit('focus')
      window.emit('focus')
    })
  }
  return setup
}

async function send(page: Page, text: string) {
  const box = page.getByLabel('输入框')
  await box.fill(text)
  await box.press('Enter')
}

async function say(page: Page, text: string) {
  await send(page, text)
  await expect(page.locator('.say').last()).toHaveText('收到：' + text, BRAIN_UP)
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
}

for (const kind of ['codex', 'claude', 'dsh'] as const) {
  test(`后-01/03 ${brains[kind].name} 聚焦只检测，下一句换进程并接回同一段`, async () => {
    const { page, install, turns, versions, focus } = await setup(kind)
    await say(page, '第一句')
    const previous = turns().at(-1)!
    const pid = previous.pid as number
    expect(pid).toBeGreaterThan(1)
    await page.getByLabel('输入框').fill('草稿')
    install('9.0.1')
    await focus()
    await expect.poll(() => versions().filter((v) => v === '9.0.1')).toEqual(['9.0.1'])
    expect(() => process.kill(pid, 0)).not.toThrow()
    await expect(page.getByLabel('输入框')).toHaveValue('草稿')
    await expect(page.getByText(/已换上新版/)).toHaveCount(0)
    await say(page, '第二句')
    expect(() => process.kill(pid, 0)).toThrow(/ESRCH/)
    const next = turns().at(-1)!
    expect(next.pid).not.toBe(pid)
    const session = kind === 'codex' ? '线程' : '会话'
    expect(next[session]).toBeDefined()
    expect(next[session]).toBe(previous[session])
    await say(page, '第三句')
    expect(turns().at(-1)?.pid).toBe(next.pid)
    expect(turns()).toHaveLength(3)
    await expect(page.getByText(`${brains[kind].name} 升级到 9.0.1，已换上新版，接着原来的对话`)).toHaveCount(1)
  })
}

test('后-01/02 同版和失败不换，等确认时升级也等到下一轮', async () => {
  const { page, install, focus, turns, versions } = await setup('codex')
  await say(page, '第一句')
  const pid = turns().at(-1)?.pid
  install('9.0.0', undefined, true)
  await focus()
  await expect.poll(versions).toEqual(['9.0.0', '9.0.0'])
  await focus()
  await say(page, '第二句')
  expect(turns().at(-1)?.pid).toBe(pid)
  expect(versions()).toEqual(['9.0.0', '9.0.0'])
  install('')
  await focus()
  await expect.poll(versions).toContain('')
  await send(page, '越界')
  const card = page.locator('.card-ask')
  await expect(card).toBeVisible()
  expect(turns().at(-1)?.pid).toBe(pid)
  install('9.0.1')
  await focus()
  await expect.poll(versions).toContain('9.0.1')
  await card.getByRole('button', { name: '拒绝' }).click()
  await expect(page.locator('.say').last()).toHaveText('你拒绝了，没建。')
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
  expect(() => process.kill(pid as number, 0)).not.toThrow()
  await say(page, '下一轮')
  expect(turns().at(-1)?.pid).not.toBe(pid)
})

test('后-04 Claude 到第一句才确认会话已丢失，交接后自动把这句送到新会话', async () => {
  const { page, install, turns, focus, versions, fakeDir } = await setup('claude', { FAKE_CLAUDE_SLOW_MISSING: '1' })
  await say(page, '交接前的原话')
  const original = String(turns().at(-1)?.会话)
  fs.unlinkSync(path.join(fakeDir, 'claude-sessions', original))
  install('9.0.1')
  await focus()
  await expect.poll(versions).toContain('9.0.1')
  await say(page, '接着发这一句')
  const next = turns().at(-1)!
  expect(next.会话).not.toBe(original)
  expect(next.说明).toContain('交接前的原话')
  expect(turns().filter((row) => row.会话 === next.会话).map((row) => row.内容)).toEqual(['接着发这一句'])
  await expect(page.getByText(/已换上新版.*接不上上次的会话/)).toHaveCount(1)
})

test('后-04 DeepSeek 恢复临时失败时保留原会话，重试仍接得回来', async () => {
  const { page, install, turns, focus, versions, fakeDir } = await setup('dsh')
  await say(page, '交接前的原话')
  const original = turns().at(-1)?.会话
  const outage = path.join(fakeDir, 'outage')
  fs.writeFileSync(outage, '')
  install('9.0.1', (code) => code.replace("case 'session/resume': {", `case 'session/resume': {
    if (fs.existsSync(${JSON.stringify(outage)})) return out({ id: m.id, error: { code: -32000, message: 'temporary storage error' } })
  `))
  await focus()
  await expect.poll(versions).toContain('9.0.1')
  await send(page, '恢复原会话')
  await expect(page.getByText(/已记下，没发出去：.*temporary storage error/)).toBeVisible()
  await expect(page.getByLabel('输入框')).toHaveValue('')
  await expect(page.locator('.me').filter({ hasText: '恢复原会话' })).toHaveCount(1)
  await expect(page.getByText(/已换上新版/)).toHaveCount(0)
  expect(turns()).toHaveLength(1)
  fs.unlinkSync(outage)
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await expect(page.locator('.say').last()).toHaveText('收到：恢复原会话')
  await expect(page.locator('.me').filter({ hasText: '恢复原会话' })).toHaveCount(1)
  expect(turns().at(-1)?.会话).toBe(original)
})

test('后-04 DeepSeek 明确找不到原会话时用交接接着发', async () => {
  const { page, install, turns, focus, versions } = await setup('dsh')
  await say(page, '交接前的原话')
  const original = turns().at(-1)?.会话
  expect(original).toBeDefined()
  install('9.0.1', (code) => code.replace("case 'session/resume': {", `case 'session/resume': {
    if (m.params.sessionId === ${JSON.stringify(original)}) {
      return out({ id: m.id, error: { code: -32602, message: 'Invalid params: session is not resumable: ' + m.params.sessionId } })
    }
  `))
  await focus()
  await expect.poll(versions).toContain('9.0.1')
  await say(page, '换了之后接着说')
  const next = turns().at(-1)!
  expect(next.会话).not.toBe(original)
  expect(next.内容).toContain('交接前的原话')
  await say(page, '第三句')
  expect(turns().at(-1)?.会话).toBe(next.会话)
  expect(turns()).toHaveLength(3)
  await expect(page.getByText(/已换上新版.*接不上上次的会话/)).toHaveCount(1)
})
