import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { BEFORE_FALLBACK, BRAIN_UP, confirmBrainSwitch, REPO, launch, tmp } from './helpers'

// P3：同一次运行里连发两条，必须复用同一段第三方会话；不能每条消息都新起一个进程。
const FAKE_PROVIDER = path.join(REPO, 'tests', 'fakes', 'fake-claude-provider.mjs')

test('P3 从 Codex 一步切到第三方 Claude 模型，带原话，连发、派活和汇报沿用一段会话', async () => {
  const oldText = '演练对话中的第一份核对清单'
  const envLog = path.join(tmp('provider-ctx'), 'env.jsonl')
  const root = tmp('provider-root')
  const dir = path.join(root, '员工', '演练员工')
  const L = await launch({ root, env: { FAKE_PROVIDER_TASK_DIR: dir, CREWDECK_BRAIN_CLAUDE: FAKE_PROVIDER, FAKE_PROVIDER_ENV_LOG: envLog, FAKE_CLAUDE_LOGIN: 'none' } })
  try {
    const { page } = L
    page.on('dialog', (d) => void d.accept())
    await page.evaluate(() => window.crewdeck.providerSetKey('deepseek', 'sk-demo-12345678'))
    await expect.poll(async () => (await page.evaluate(() => window.crewdeck.providerList())).retesting.length, { timeout: 20000 }).toBe(0)
    await page.getByRole('button', { name: '建演练员工' }).click()
    const id = (await page.evaluate(() => window.crewdeck.list())).find((x) => x.名字.includes('演练'))!.id
    const say = async (t: string) => {
      await page.getByLabel('输入框').fill(t)
      await page.getByLabel('输入框').press('Enter')
      await expect(page.getByText(t, { exact: true }).first()).toBeVisible()
      await expect.poll(() => page.evaluate(async id => (await window.crewdeck.runtime(id)).状态, id)).toBe('空闲')
      await expect(page.locator('.say').last()).toContainText('收到')
    }
    await say(oldText)
    await page.getByRole('button', { name: '大脑', exact: true }).click()
    await page.getByRole('button', { name: '换成 Claude Code' }).click()
    await page.getByLabel('切换模型').selectOption('deepseek/deepseek-flash')
    await expect(page.locator('.brain-pop')).toContainText(/单独计费.*会收到记忆、共享进展和交接原话.*交接压缩也由这家做/)
    await confirmBrainSwitch(page, 'deepseek/deepseek-flash')
    await expect(page.locator('.brain-provider')).toHaveText('DeepSeek')
    await expect(page.getByRole('button', { name: '大脑', exact: true })).toContainText('Claude Code')
    await expect(page.locator('.handoff-card')).toHaveAttribute('title', /DeepSeek · deepseek-flash/)
    await expect(page.getByRole('dialog', { name: '大脑详情' })).toHaveCount(0)
    await say('第一句')
    // 模拟「每轮回到空闲、界面刷新运行状态」：这一下不能把第三方会话关掉
    await expect.poll(async () => (await page.evaluate((x) => window.crewdeck.runtime(x), id)).状态, { timeout: 10000 }).toBe('空闲')
    const before = await page.evaluate((x) => window.crewdeck.runtime(x), id)
    console.log('状态查询时的大脑登录：', before.大脑?.登录)
    await page.evaluate((x) => window.crewdeck.runtime(x), id)
    await page.waitForTimeout(300)
    await say('第二句')
    const envs = fs.readFileSync(envLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
    const third = envs.filter((e) => !(e.args as string[]).includes('--print') && e.baseUrl === 'https://api.deepseek.com/anthropic')
    console.log('第三方交互启动次数', third.length)
    expect(third.length).toBe(1)
    const args = third[0]!.args as string[]
    const instructions = args[args.indexOf('--append-system-prompt') + 1]
    expect(instructions).toContain('## 最近几轮原话')
    expect(instructions).toContain('"操作":"跑命令"')
    expect(instructions).toContain(oldText)
    expect(instructions).not.toContain('{员工文件夹}')
    const wait = path.join(dir, '等待核对')
    fs.writeFileSync(wait, '')
    await say('派出核对清单')
    const book = () => JSON.parse(fs.readFileSync(path.join(dir, '活', '台账.json'), 'utf8')).活
    await expect.poll(() => book()[0]?.实际模型).toBe('deepseek/deepseek-flash')
    // 主会话已空闲，正在工作的帮手也受换 Key 保护。
    const changeKey = () => page.evaluate(() => window.crewdeck.providerSetKey('deepseek', 'sk-' + crypto.randomUUID())
      .then(() => '', (err: Error) => err.message))
    expect(await changeKey()).toContain('正在用这家')
    fs.unlinkSync(wait)
    await expect(page.locator('.say').last()).toContainText('帮手已核实七项', { timeout: 20000 })
    expect(book()).toMatchObject([{ 状态: '做完', 实际模型: 'deepseek/deepseek-flash' }])
    expect(fs.readFileSync(path.join(dir, '活', '内部轮.jsonl'), 'utf8')).toContain('清单中有七项')
    await expect.poll(() => page.evaluate(async id => (await window.crewdeck.runtime(id)).状态, id)).toBe('空闲')
    expect(await changeKey()).toBe('')
    await expect.poll(() => page.evaluate(async () => (await window.crewdeck.providerList()).retesting.length)).toBe(0)
  } finally {
    await L.app.close().catch(() => undefined)
  }
})

test('第三方首句复用未开会话的检查结果，必须重连时也能看见这句，停下能重发', async () => {
  const gate = path.join(tmp('provider-open'), 'wait')
  const L = await launch({ env: { CREWDECK_BRAIN_CLAUDE: FAKE_PROVIDER, FAKE_PROVIDER_AUTH_GATE: gate } })
  try {
    const { page } = L
    page.on('dialog', d => void d.accept())
    await page.evaluate(() => window.crewdeck.providerSetKey('deepseek', 'sk-' + crypto.randomUUID()))
    await expect.poll(async () => (await page.evaluate(() => window.crewdeck.providerList())).retesting.length).toBe(0)
    await page.getByRole('button', { name: '建演练员工' }).click()
    const brain = page.getByRole('button', { name: '大脑', exact: true })
    await brain.click()
    await page.getByRole('button', { name: '换成 Claude Code' }).click()
    await confirmBrainSwitch(page)
    const choose = async (model: string) => {
      await brain.click()
      await page.getByLabel('模型', { exact: true }).selectOption(model)
      if (model.includes('/')) await page.getByLabel('思考等级', { exact: true }).selectOption({ label: '最高' })
      await brain.click()
    }
    const input = page.getByLabel('输入框')
    const send = async (text: string) => {
      await input.fill(text)
      await input.press('Enter')
    }
    const idle = () => expect.poll(async () => (await page.evaluate(() => window.crewdeck.runtime('演练员工'))).状态).toBe('空闲')
    const flash = 'deepseek/deepseek-flash'
    await choose(flash)
    fs.writeFileSync(gate, '')
    await send('开场')
    await expect(page.locator('.me')).toHaveText('开场')
    await expect(page.locator('.say').last()).toContainText('收到')
    expect(fs.existsSync(gate + '.waiting')).toBe(false)
    fs.unlinkSync(gate)
    await idle()

    // 已有官方会话再换供应商，必须重开。让登录检查等到测试放行。
    await choose('')
    await send('官方对话')
    await expect(page.locator('.say')).toHaveCount(2)
    await idle()
    await choose(flash)
    // #118 R6：查到已登录会记 10 分钟，重开时不再查登录；在「大脑接入」点重测清掉，好演慢的登录检查
    await page.evaluate(() => window.crewdeck.brainAccess('check', 'claude'))
    const text = '换模型的第一句'
    const draft = text + ' password=演练临时内容'
    fs.writeFileSync(gate, '')
    await send(draft)
    await expect.poll(() => fs.existsSync(gate + '.waiting')).toBe(true)
    const bubble = page.locator('.me').filter({ hasText: text })
    await expect(bubble).toBeVisible()
    await expect(bubble).not.toContainText('演练临时内容')
    await expect(page.locator('.log')).toContainText('正在连接')
    await expect(input).toHaveValue('')
    await expect(page.getByLabel('待发消息')).toHaveCount(0)
    await page.getByRole('button', { name: '停下' }).click()
    fs.unlinkSync(gate)
    await expect(input).toHaveValue(draft, BEFORE_FALLBACK)
    await expect(bubble).toHaveCount(0)
    await idle()
    await input.press('Enter')
    await expect(page.locator('.say')).toHaveCount(3)
    await idle()
    await expect(bubble).toHaveCount(1)
    await expect(bubble).not.toContainText('演练临时内容')

    // 再次遇到慢连接，放行后临时气泡替换成一条正式记录，排队的下一句独立显示。
    await choose('')
    await send('再回官方')
    await expect(page.locator('.say')).toHaveCount(4)
    await idle()
    await choose(flash)
    fs.unlinkSync(gate + '.waiting')
    await page.evaluate(() => window.crewdeck.brainAccess('check', 'claude')) // #118 R6：重测清掉记着的登录
    fs.writeFileSync(gate, '')
    await send('再次切换')
    await expect.poll(() => fs.existsSync(gate + '.waiting')).toBe(true)
    await expect(page.locator('.me').last()).toHaveText('再次切换')
    await send('等会再发')
    const queue = page.getByLabel('待发消息')
    await expect(queue).toContainText('等会再发')
    await expect(page.locator('.log')).not.toContainText('等会再发')
    await queue.getByRole('button', { name: '撤回' }).click()
    fs.unlinkSync(gate)
    await expect(page.locator('.say')).toHaveCount(5)
    await idle()
    await expect(page.locator('.me').filter({ hasText: '再次切换' })).toHaveCount(1)
    await expect(page.getByLabel('正在发送')).toHaveCount(0)
  } finally {
    fs.rmSync(gate, { force: true })
    await L.app.close().catch(() => undefined)
  }
})

async function verifying(scenario: { delay?: number; silent?: boolean; model?: string; wait?: string }, env: Record<string, string> = {}) {
  const file = path.join(tmp('provider-settings'), 'reply.json')
  const configure = (next: typeof scenario) => fs.writeFileSync(file, JSON.stringify(next))
  configure(scenario)
  const L = await launch({ env: { ...env, CREWDECK_BRAIN_CLAUDE: FAKE_PROVIDER, FAKE_PROVIDER_SETTINGS_FILE: file } })
  const { page } = L
  const events = () => fs.existsSync(file + '.events')
    ? fs.readFileSync(file + '.events', 'utf8').trim().split('\n').map(row => row.split(' ')[1])
    : []
  const input = page.getByLabel('输入框')
  const send = async (text: string) => {
    await input.fill(text)
    await input.press('Enter')
  }
  const brain = page.getByRole('button', { name: '大脑', exact: true })
  const changeEffort = async (effort: string) => {
    await brain.click()
    await page.getByLabel('思考等级', { exact: true }).selectOption(effort)
    await brain.click()
  }
  try {
    page.on('dialog', d => void d.accept())
    await page.evaluate(() => window.crewdeck.providerSetKey('deepseek', 'sk-' + crypto.randomUUID()))
    await expect.poll(async () => (await page.evaluate(() => window.crewdeck.providerList())).retesting.length, { timeout: 20000 }).toBe(0)
    await page.getByRole('button', { name: '建演练员工' }).click()
    await brain.click()
    await page.getByRole('button', { name: '换成 Claude Code' }).click()
    await page.getByLabel('切换模型').selectOption('deepseek/deepseek-flash')
    await page.getByLabel('切换思考等级').selectOption({ label: '最高' })
    await page.locator('.brain-pop').getByRole('button', { name: /^切换到 / }).click()
    await page.locator('.brain-pop').waitFor({ state: 'hidden' })
    await expect(brain).not.toContainText('正在切到', BRAIN_UP)
    return { ...L, input, events, send, configure, changeEffort }
  } catch (err) {
    await L.app.close()
    throw err
  }
}

test('第三方长对话换模型，代写和启动核对期间都看得到首句和供应商，核对通过才发一次', async () => {
  const dir = tmp('provider-draft')
  const wait = path.join(dir, '等待交接')
  const settings = path.join(dir, '等待模型核对')
  const log = path.join(dir, '代写记录')
  const { page, app, send, events, configure } = await verifying({}, {
    FAKE_PROVIDER_DRAFT_LOG: log, FAKE_PROVIDER_DRAFT_WAIT: wait
  })
  try {
    await send('核对演练报价。'.repeat(320))
    await expect(page.locator('.say').last()).toContainText('收到')
    await expect.poll(() => page.evaluate(async () => (await window.crewdeck.runtime('演练员工')).状态)).toBe('空闲')
    await page.evaluate(async () => {
      await window.crewdeck.providerAddModel('deepseek', 'deepseek-v4-pro')
      await window.crewdeck.providerTest('deepseek', 'deepseek-v4-pro')
      await window.crewdeck.setBrainSetting('演练员工', 'claude', { 模型: 'deepseek/deepseek-v4-pro' })
    })
    configure({ wait: settings })
    fs.writeFileSync(settings, '')
    fs.writeFileSync(wait, '')
    const first = '换模型后接着核对'
    const bubble = page.locator('.me').filter({ hasText: first })
    const connecting = page.locator('.typing')
    await send(first)
    await expect.poll(() => fs.existsSync(log)).toBe(true)
    await expect(bubble).toBeVisible()
    await expect(connecting).toContainText('正在连接 DeepSeek…')
    expect(events()).toEqual(['get_settings', 'reply', 'user'])
    const draft = fs.readFileSync(log, 'utf8')
    expect(draft).toContain('核对演练报价')
    expect(draft).not.toContain(first)
    fs.unlinkSync(wait)
    await expect.poll(events).toEqual(['get_settings', 'reply', 'user', 'get_settings'])
    await expect(bubble).toBeVisible()
    await expect(connecting).toContainText('正在连接 DeepSeek…')
    fs.unlinkSync(settings)
    await expect(page.locator('.say')).toHaveCount(2, { timeout: 15000 })
    await expect(bubble).toHaveCount(1)
    await expect(connecting).toHaveCount(0)
    expect(events()).toEqual(['get_settings', 'reply', 'user', 'get_settings', 'reply', 'user'])
  } finally {
    fs.rmSync(wait, { force: true })
    fs.rmSync(settings, { force: true })
    await app.close()
  }
})

test('第三方模型核对慢于六秒，核对后才发首句，后续沿用会话', async () => {
  const { page, app, send, events } = await verifying({ delay: 8500 })
  try {
    await send('首句慢启动')
    await expect.poll(events).toEqual(['get_settings'])
    await expect(page.locator('.me')).toHaveText('首句慢启动')
    await expect(page.locator('.typing')).toContainText('正在连接 DeepSeek…')
    await expect(page.locator('.say').last()).toContainText('收到', { timeout: 18000 })
    await expect(page.locator('.typing')).toHaveCount(0)
    await send('同一会话')
    await expect(page.locator('.say')).toHaveCount(2)
    expect(events()).toEqual(['get_settings', 'reply', 'user', 'user'])
  } finally {
    await app.close()
  }
})

test('第三方模型核对无回应，提示供应商与改档，重试不反复等待，改档可恢复', async () => {
  const { page, app, send, events, input, configure, changeEffort } = await verifying({ silent: true })
  try {
    await send('核对超时')
    const error = page.getByLabel('出错停住了')
    await expect(error).toContainText(/DeepSeek.*超时.*思考.*稍后/, { timeout: 35000 })
    await expect(error).not.toContainText(/Key|登录失效/)
    await page.getByRole('button', { name: '重试', exact: true }).click()
    await expect(page.locator('.opts .bad-text')).toContainText(/DeepSeek.*秒后/)
    expect(events()).toEqual(['get_settings'])
    await expect(page.locator('.me')).toHaveCount(1)
    await expect(input).toHaveValue('')
    configure({ delay: 0 })
    await changeEffort('high')
    await page.getByRole('button', { name: '重试', exact: true }).click()
    await expect(page.locator('.say').last()).toContainText('收到', { timeout: 15000 })
    await expect(page.locator('.me')).toHaveText('核对超时')
    expect(events()).toEqual(['get_settings', 'get_settings', 'reply', 'user'])
  } finally {
    await app.close()
  }
})

test('第三方模型核对中可停，重试时回报别的模型仍不发话', async () => {
  const { page, app, send, events, input, configure } = await verifying({ silent: true })
  try {
    await send('等核对再发送')
    await expect.poll(events).toEqual(['get_settings'])
    await page.getByRole('button', { name: '停下' }).click()
    await expect(input).toHaveValue('等核对再发送', BEFORE_FALLBACK)
    await expect(page.getByRole('button', { name: '重试', exact: true })).toHaveCount(0)
    await expect(page.locator('.input-note.bad')).toContainText('字和附件还在框里')
    await expect(page.locator('.typing')).toHaveCount(0)
    configure({ model: 'another-model' })
    await input.press('Enter')
    await expect(page.getByLabel('出错停住了').last()).toContainText(/DeepSeek.*不一致/, { timeout: 15000 })
    await send('不要重复连接')
    await expect(page.locator('.input-note.bad')).toContainText(/DeepSeek.*秒后/)
    expect(events()).toEqual(['get_settings', 'get_settings', 'reply'])
  } finally {
    await app.close()
  }
})

test('从 Codex 切到第三方 Claude，压缩交接时不能换 Key，交接结束后可以换', async () => {
  const dir = tmp('provider-switch')
  const wait = path.join(dir, '等待交接')
  const log = path.join(dir, '代写记录')
  const L = await launch({ env: {
    CREWDECK_BRAIN_CLAUDE: FAKE_PROVIDER, FAKE_CLAUDE_LOGIN: 'none',
    FAKE_PROVIDER_DRAFT_LOG: log, FAKE_PROVIDER_DRAFT_WAIT: wait
  } })
  try {
    const { page } = L
    const changeKey = () => page.evaluate(() => window.crewdeck.providerSetKey('deepseek', 'sk-' + crypto.randomUUID())
      .then(() => '', (err: Error) => err.message))
    const ready = () => expect.poll(() => page.evaluate(async () => (await window.crewdeck.providerList()).retesting.length)).toBe(0)
    expect(await changeKey()).toBe('')
    await ready()
    await page.getByRole('button', { name: '建演练员工' }).click()
    await page.getByLabel('输入框').fill('核对演练报价。'.repeat(320))
    await page.getByLabel('输入框').press('Enter')
    await expect(page.locator('.say').last()).toContainText('收到')
    await page.getByRole('button', { name: '大脑', exact: true }).click()
    await page.getByRole('button', { name: '换成 Claude Code' }).click()
    await page.getByLabel('切换模型').selectOption('deepseek/deepseek-flash')
    fs.writeFileSync(wait, '')
    await page.getByRole('button', { name: '切换到 Claude Code' }).click()
    await expect.poll(() => fs.existsSync(log)).toBe(true)
    expect(await changeKey()).toContain('正在用这家')
    fs.unlinkSync(wait)
    await expect(page.locator('.handoff-card')).toContainText('这次用的是简版交接')
    expect(await changeKey()).toBe('')
    await ready()
  } finally {
    fs.rmSync(wait, { force: true })
    await L.app.close().catch(() => undefined)
  }
})

test('#156 动-01.4 切到单独收费的模型时发的话，换好自动发给它；换回官方也一样', async () => {
  const L = await launch({ env: { CREWDECK_BRAIN_CLAUDE: FAKE_PROVIDER, FAKE_CLAUDE_LOGIN: 'none', FAKE_CODEX_ACCOUNT_DELAY: '1500' } })
  const { page } = L
  const brain = page.locator('.comp .brain'), pop = page.locator('.brain-pop'), input = page.getByLabel('输入框')
  try {
    await page.evaluate(() => window.crewdeck.providerSetKey('deepseek', 'sk-' + crypto.randomUUID()))
    await expect.poll(async () => (await page.evaluate(() => window.crewdeck.providerList())).retesting.length, { timeout: 20000 }).toBe(0)
    await page.getByRole('button', { name: '建演练员工' }).click()
    const change = async (name: string, model: string, text: string) => {
      await brain.click()
      await pop.getByRole('button', { name: '换成 ' + name }).click()
      await page.getByLabel('切换模型').selectOption(model)
      await pop.getByRole('button', { name: /^切换到 / }).click()
      await expect(pop).toHaveCount(0)
      // 不等画面，跟按切换同一刻发出去：换得再快也算「换的时候发的」
      await input.fill(text)
      await input.press('Enter')
    }
    await change('Claude Code', 'deepseek/deepseek-flash', '发给收费的那家')
    await expect(page.locator('.say').last()).toContainText('收到', BRAIN_UP)
    await expect(page.locator('.me').last()).toHaveText('发给收费的那家')
    await expect(page.getByLabel('待发消息')).toHaveCount(0)
    await expect.poll(() => page.evaluate(async () => (await window.crewdeck.runtime('演练员工')).状态)).toBe('空闲')
    await change('Codex', '$default', '换回来再说一句')
    await expect(page.locator('.say').last()).toContainText('换回来再说一句', BRAIN_UP)
  } finally {
    await L.app.close()
  }
})
