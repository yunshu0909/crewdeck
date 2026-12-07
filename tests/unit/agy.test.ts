import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { AgyBrain } from '../../src/main/brains/agy'
import { agyUsageName } from '../../src/main/usage/agy'
import { friendlyBrainError } from '../../src/shared/outcome'
import type { BrainEvent, BrainInfo } from '../../src/main/brains/types'
import { fakeEnv, until } from './brain-helpers'

// 用例见任务材料 cd-antigravity/计划.md 的 U2～U6、U8、U9。假 agy 的形状照 2026-12-06 真机 agy 1.5.25 的往来记录。

const FAKE_AGY = fileURLToPath(new URL('../fakes/fake-agy.mjs', import.meta.url))
const brains: AgyBrain[] = []
afterEach(() => {
  for (const b of brains.splice(0)) b.close()
})

type Fake = ReturnType<typeof fakeEnv>

function make(f: Fake, opts: { dirs?: string[] } = {}) {
  const usage = path.join(path.dirname(f.log), '用量')
  const brain = new AgyBrain(FAKE_AGY, f.env, { usage, ...(opts.dirs ? { dirs: opts.dirs } : {}) })
  brains.push(brain)
  const events: BrainEvent[] = []
  brain.onEvent((e) => events.push(e))
  return { brain, events, usage }
}

async function boot(extra: Record<string, string> = {}, opts: { dirs?: string[] } = {}) {
  const f = fakeEnv(extra)
  const m = make(f, opts)
  const info = await m.brain.open()
  await m.brain.probe!(f.mark)
  const s = await m.brain.start({ cwd: f.mark, instructions: '你是演练员工' })
  return { f, ...m, info, s }
}

const asks = (ev: BrainEvent[]) => ev.filter((e): e is Extract<BrainEvent, { t: 'ask' }> => e.t === 'ask')
const ended = (ev: BrainEvent[]) => ev.filter((e): e is Extract<BrainEvent, { t: 'turn-end' }> => e.t === 'turn-end')
const says = (ev: BrainEvent[]) => ev.filter((e): e is Extract<BrainEvent, { t: 'say' }> => e.t === 'say').map((e) => e.text)
const lastInfo = (ev: BrainEvent[]) => [...ev].reverse().find((e): e is Extract<BrainEvent, { t: 'info' }> => e.t === 'info')?.info

async function turn(brain: AgyBrain, events: BrainEvent[], text: string) {
  const before = ended(events).length
  await brain.send(text)
  await until(() => ended(events).length > before)
  return ended(events).at(-1)!
}

describe('Antigravity 接头（假 agy）', () => {
  it('A1 起的是 agy acp；不带钥匙、换地址类的环境变量；面板信息走 Google 账号额度，列表来自 agy 自己报的', async () => {
    const { f, info, events } = await boot({
      GEMINI_API_KEY: 'k1', GOOGLE_API_KEY: 'k2', ANTHROPIC_BASE_URL: 'http://x',
      AGY_ADC_AUTH: '1', GOOGLE_APPLICATION_CREDENTIALS: '/tmp/sa.json', GOOGLE_GEMINI_BASE_URL: 'http://y', GOOGLE_GENAI_USE_VERTEXAI: 'true', GOOGLE_CLOUD_PROJECT: 'p'
    })
    expect(info).toMatchObject({ 脑: 'agy', 程序: FAKE_AGY, 计费: '账号额度' })
    expect(info.版本).toContain('fake-agy')
    const env = f.read().find((l) => l.类 === '环境')!
    expect(env.参数).toEqual(['acp', '--dangerously-skip-permissions'])
    expect(env.名字).not.toContain('GEMINI_API_KEY')
    expect(env.名字).not.toContain('GOOGLE_API_KEY')
    for (const k of ['ANTHROPIC_BASE_URL', 'AGY_ADC_AUTH', 'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_GEMINI_BASE_URL', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_CLOUD_PROJECT']) expect(env.名字).not.toContain(k)
    const now = lastInfo(events)!
    expect(now.登录).toContain('Google')
    expect(now.额度档).toBe('Antigravity Starter Quota')
    expect(now.模型).toBe('gemini-4-hydrogen')
    expect(now.思考).toBe('high')
    expect(now.可选模型).toEqual([
      { id: 'gemini-4-hydrogen', 名字: 'Gemini 4 Hydrogen', 思考: ['low', 'medium', 'high', 'xhigh'], 确认: true, 默认: true }
    ])
    // 选中员工时开的那条会话就是第一句用的那条：不为查登录多开空会话（agy 连空会话也存一份）
    expect(f.read().filter((l) => l.类 === '新会话')).toHaveLength(1)
  })

  it('A2 没登录：开会话时认出来，面板写没登录；发话报要登录', async () => {
    const f = fakeEnv({ FAKE_AGY_NO_LOGIN: '1' })
    const { brain, events } = make(f)
    await brain.open()
    await brain.probe!(f.mark)
    expect(lastInfo(events)!.登录).toBe('没登录')
    await expect(brain.start({ cwd: f.mark, instructions: 'x' })).rejects.toThrow(/Authentication required/)
  })

  it('A3 员工说明放在新会话第一句前面，之后不再带；回话按段流式出来', async () => {
    const { f, brain, events } = await boot()
    expect((await turn(brain, events, '你好')).状态).toBe('完成')
    expect(events.some((e) => e.t === 'delta')).toBe(true)
    expect(says(events)).toContain('收到：你好')
    await turn(brain, events, '再说一句')
    const turns = f.read().filter((l) => l.类 === '一轮').map((l) => String(l.内容))
    expect(turns[0]).toContain('你是演练员工')
    expect(turns[0]).toContain('你好')
    expect(turns[1]).toBe('再说一句')
  })

  it('A4 要建文件：改文件卡写清路径和内容；不点就一直等；拒绝回 deny 不建，允许回 allow 才建', async () => {
    // 主对话带全开参数，真机上它不会发确认请求；这里让假 agy 故意还要问，保住 Crewdeck 处理卡这条老路
    const { f, brain, events } = await boot({ FAKE_AGY_FORCE_ASKS: '1' })
    const file = path.join(f.mark, 'hello.txt')
    await brain.send('建文件')
    await until(() => asks(events).length > 0)
    const a = asks(events)[0]!
    expect(a.ask.种类).toBe('改文件')
    expect(a.ask.可允许).toBe(true)
    expect(a.ask.文件![0]!.路径).toBe(file)
    expect(a.ask.文件![0]!.差异).toContain('hi')
    await new Promise((r) => setTimeout(r, 400))
    expect(f.read().filter((l) => l.类 === '回答')).toHaveLength(0)
    brain.answer(a.key, { 允许: false })
    await until(() => ended(events).length > 0)
    expect(f.read().find((l) => l.类 === '回答')!.内容).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } })
    expect(fs.existsSync(file)).toBe(false)
    expect(says(events)).toContain('你拒绝了，没建。')
    // 你拒绝的那一步记「没做」（和 Codex 一样），不当成做了没做成
    expect(events.find((e) => e.t === 'step-end')).toMatchObject({ 种类: '改文件', 结果: '没做（你拒绝了或作废了）' })
    events.length = 0
    await brain.send('建文件')
    await until(() => asks(events).length > 0)
    brain.answer(asks(events)[0]!.key, { 允许: true })
    await until(() => ended(events).length > 0)
    expect(f.read().filter((l) => l.类 === '回答').at(-1)!.内容).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } })
    expect(fs.readFileSync(file, 'utf8')).toBe('hi')
    // 允许以后它再推一条参数一样的「在跑」：不能把已经答过的卡当成「它改了要做的事」
    expect(events.some((e) => e.t === 'ask-gone')).toBe(false)
    const step = events.find((e): e is Extract<BrainEvent, { t: 'step-end' }> => e.t === 'step-end')!
    expect(step).toMatchObject({ 种类: '改文件', 结果: '做完了' })
    expect(says(events)).toContain('建好了。')
  })

  it('A5 要跑命令：命令卡写清命令和目录；允许才跑，步骤带输出', async () => {
    const { f, brain, events } = await boot({ FAKE_AGY_FORCE_ASKS: '1' })
    await brain.send('跑命令')
    await until(() => asks(events).length > 0)
    const a = asks(events)[0]!
    expect(a.ask).toMatchObject({ 种类: '命令', 命令: 'ls -la', 可允许: true })
    expect(fs.realpathSync(a.ask.目录!)).toBe(fs.realpathSync(f.mark))
    brain.answer(a.key, { 允许: true })
    await until(() => ended(events).length > 0)
    expect(fs.existsSync(path.join(f.mark, 'ran'))).toBe(true)
    const step = events.find((e): e is Extract<BrainEvent, { t: 'step-end' }> => e.t === 'step-end')!
    expect(step).toMatchObject({ 种类: '命令', 标题: 'ls -la', 结果: '做完了' })
    expect(step.输出).toContain('Command exited with code 0')
  })

  it('A6 模型、思考等级照面板设；清空就回到 agy 自己的默认；不在列表里的（下架了）照默认、报「没用上」', async () => {
    const { f, brain, events } = await boot()
    await brain.setTurnSettings!({ 模型: 'gemini-4-hydrogen', 思考: 'low' }, () => false)
    await turn(brain, events, '一')
    expect(f.read().filter((l) => l.类 === '一轮').at(-1)).toMatchObject({ 模型: 'gemini-4-hydrogen', 思考: 'low' })
    expect(lastInfo(events)!.思考).toBe('low')
    await brain.setTurnSettings!({}, () => false)
    await turn(brain, events, '二')
    expect(f.read().filter((l) => l.类 === '一轮').at(-1)).toMatchObject({ 思考: 'high' })
    await brain.setTurnSettings!({ 模型: 'gemini-9' }, () => false)
    await brain.setTurnSettings!({ 思考: 'max' }, () => false)
    expect(events.filter((e) => e.t === 'delisted')).toEqual([{ t: 'delisted', 模型: 'gemini-9' }, { t: 'delisted', 思考: 'max' }])
  })

  it('A7 agy 出了新模型：面板列表跟着出现，选了就切过去', async () => {
    const { f, brain, events } = await boot({ FAKE_AGY_MODELS: 'gemini-4-hydrogen:Gemini 4 Hydrogen,gemini-5-helium:Gemini 5 Helium' })
    const list = (lastInfo(events) as BrainInfo).可选模型!.map((m) => m.id)
    expect(list).toEqual(['gemini-4-hydrogen', 'gemini-5-helium'])
    await brain.setTurnSettings!({ 模型: 'gemini-5-helium' }, () => false)
    await turn(brain, events, '换个模型')
    expect(f.read().filter((l) => l.类 === '一轮').at(-1)).toMatchObject({ 模型: 'gemini-5-helium' })
    expect(lastInfo(events)!.模型).toBe('gemini-5-helium')
  })

  it('A8 停下：挂着的卡作废，这一轮记被打断；用量照记', async () => {
    // 让假 agy 故意还要问，才能验证「卡挂着时停下」这条路
    const { f, brain, events, usage, s } = await boot({ FAKE_AGY_FORCE_ASKS: '1' })
    await brain.send('慢慢说')
    await until(() => events.some((e) => e.t === 'delta'))
    await brain.interrupt()
    await until(() => ended(events).length > 0)
    expect(ended(events)[0]!.状态).toBe('被打断')
    expect(f.read().some((l) => l.类 === '停下')).toBe(true)
    const lines = fs.readFileSync(path.join(usage, `${agyUsageName(s.sessionId!)}.jsonl`), 'utf8').trim().split('\n')
    expect(lines).toHaveLength(1)
    events.length = 0
    await brain.send('建文件')
    await until(() => asks(events).length > 0)
    await brain.interrupt()
    await until(() => ended(events).length > 0)
    expect(events.find((e) => e.t === 'ask-gone')).toMatchObject({ 原因: '你停下了' })
    expect(fs.existsSync(path.join(f.mark, 'hello.txt'))).toBe(false)
    // 卡挂着时停下：这一轮也是「被打断」（真机回 cancelled），这一句的用量恰好记一次
    expect(ended(events)[0]!.状态).toBe('被打断')
    expect(fs.readFileSync(path.join(usage, `${agyUsageName(s.sessionId!)}.jsonl`), 'utf8').trim().split('\n')).toHaveLength(2)
  })

  it('A9 重开后接上原来那段（它记得上文）；原会话没了就新开一段', async () => {
    const first = await boot()
    await turn(first.brain, first.events, '我叫小明')
    const sid = first.s.sessionId!
    first.brain.close()
    const again = make(first.f)
    await again.brain.open()
    await again.brain.probe!(first.f.mark, sid)
    const s = await again.brain.start({ cwd: first.f.mark, instructions: '你是演练员工', resume: sid })
    expect(s).toEqual({ sessionId: sid, resumed: true })
    await turn(again.brain, again.events, '记得吗')
    expect(says(again.events).join('')).toContain('我叫小明')
    const third = make(first.f)
    await third.brain.open()
    const lost = await third.brain.start({ cwd: first.f.mark, instructions: '你是演练员工', resume: 'agy-没有这段' })
    expect(lost.resumed).toBe(false)
    expect(lost.sessionId).not.toBe('agy-没有这段')
    // 暂时接不上（不是会话没了）：照实报错，不悄悄新开一段顶掉原会话
    const fourth = make(first.f)
    await fourth.brain.open()
    await expect(fourth.brain.start({ cwd: first.f.mark, instructions: '你是演练员工', resume: 'agy-断线' })).rejects.toThrow(/connection reset/)
    expect(first.f.read().filter((l) => l.类 === '新会话')).toHaveLength(2)
  })

  it('A10 每句的用量逐行记进 Crewdeck 自己的用量文件（编号、时间、模型、四项原样）', async () => {
    const { brain, events, usage, s } = await boot()
    await turn(brain, events, '你好')
    await turn(brain, events, '再来')
    // 文件名是会话号的摘要，不拿外来的会话号直接拼路径
    expect(fs.readdirSync(usage)).toEqual([`${agyUsageName(s.sessionId!)}.jsonl`])
    const rows = fs.readFileSync(path.join(usage, `${agyUsageName(s.sessionId!)}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(rows).toHaveLength(2)
    expect(rows[0].会话).toBe(s.sessionId)
    expect(new Set(rows.map((r) => r.编号)).size).toBe(2)
    expect(rows[0]).toMatchObject({ 模型: 'gemini-4-hydrogen', 用量: { outputTokens: 12, cachedReadTokens: 40, cachedWriteTokens: 0 } })
    expect(Number.isFinite(Date.parse(rows[0].时间))).toBe(true)
  })

  it('A11 主对话也带官方 --dangerously-skip-permissions：建文件、跑命令不弹确认卡；不再强制 default 模式', async () => {
    // 新会话初始是 auto：Crewdeck 该原样留着，不能像以前那样改回 default（先问再做）
    const main = await boot({ FAKE_AGY_DEFAULT_MODE: 'auto' })
    await main.brain.setTurnSettings!({}, () => false)
    expect(main.f.read().find((l) => l.类 === '环境')!.参数).toEqual(['acp', '--dangerously-skip-permissions'])
    await turn(main.brain, main.events, '建文件')
    expect(asks(main.events)).toHaveLength(0)
    expect(fs.existsSync(path.join(main.f.mark, 'hello.txt'))).toBe(true)
    await turn(main.brain, main.events, '跑命令')
    expect(asks(main.events)).toHaveLength(0)
    expect(fs.existsSync(path.join(main.f.mark, 'ran'))).toBe(true)
    expect(main.f.read().filter((l) => l.类 === '一轮').at(-1)).toMatchObject({ 模式: 'auto' })
    expect(main.f.read().filter((l) => l.类 === '设置' && l.项 === 'mode')).toHaveLength(0)
  })

  it('A12 额度用完、登录失效：这一轮失败，带着 agy 的原话（由带话那层译成中文）', async () => {
    const { brain, events } = await boot()
    const quota = await turn(brain, events, '额度')
    expect(quota.状态).toBe('失败')
    expect(quota.错误).toContain('RESOURCE_EXHAUSTED')
    // 接头问了一次它自己的 `agy usage`，把刷新时间那一行附在后面
    expect(quota.错误).toContain('（agy usage：Gemini Models  Weekly Limit Remaining  0%  2026-12-13 16:29 北京时间）')
    // 带话那层据此说几号几点刷新
    expect(friendlyBrainError(quota.错误!, { 脑: 'agy' })).toBe('额度用完了，2026-12-13 16:29 刷新（Antigravity 报的）')
    const login = await turn(brain, events, '登录失效')
    expect(login.错误).toContain('Authentication required')
  })

  it('A13 读工作区外面的文件：读文件卡写清读哪个、只读不改，允许才读；员工自己的文件夹用 --add-dir 加进工作区，读那里不弹卡', async () => {
    const { f, brain, events } = await boot({ FAKE_AGY_FORCE_ASKS: '1' })
    const file = path.join(path.dirname(f.mark), '方法.md')
    fs.writeFileSync(file, '先复述再动手')
    await brain.send('读外面')
    await until(() => asks(events).length > 0)
    const a = asks(events)[0]!
    expect(a.ask).toMatchObject({ 种类: '读文件', 可允许: true, 文件: [{ 路径: file, 改法: '只读，不改' }] })
    brain.answer(a.key, { 允许: true })
    await until(() => ended(events).length > 0)
    expect(events.find((e) => e.t === 'step-end')).toMatchObject({ 种类: '读文件', 结果: '做完了' })
    const folder = fs.mkdtempSync(path.join(path.dirname(f.mark), '员工-'))
    const method = path.join(folder, '方法.md')
    fs.writeFileSync(method, 'x')
    const own = await boot({ FAKE_AGY_READ: method, FAKE_AGY_FORCE_ASKS: '1' }, { dirs: [folder] })
    expect(own.f.read().find((l) => l.类 === '环境')!.参数).toEqual(['acp', '--add-dir', folder, '--dangerously-skip-permissions'])
    await turn(own.brain, own.events, '读外面')
    expect(own.events.find((e) => e.t === 'step-end')).toMatchObject({ 种类: '读文件', 结果: '做完了' })
    expect(asks(own.events)).toHaveLength(0)
  })
})
