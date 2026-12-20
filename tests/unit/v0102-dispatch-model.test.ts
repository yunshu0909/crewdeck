/// <reference types="vite/client" />
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AskAnswer, Brain, BrainEvent, BrainInfo, StartOptions } from '../../src/main/brains/types'
import { acceptGuard } from '../../src/main/employees/guard'
import { readBrainSettings, writeBrainSetting } from '../../src/main/employees/brain-settings'
import { readBook } from '../../src/main/tasks/ledger'
import { readTray } from '../../src/main/tasks/progress'
import { POSTS, readPosts } from '../../src/main/tasks/protocol'
import { dispatchInstructions } from '../../src/main/tasks/instructions'
import type { TaskRequest, TaskRunResult, TaskRunner as Runner } from '../../src/main/tasks/runner'
import type { TaskTarget } from '../../src/main/tasks/scheduler'
import type { BrainId } from '../../src/shared/types'
import { ClaudeBrain } from '../../src/main/brains/claude'
import { ProviderStore } from '../../src/main/provider/store'
import { AgyBrain } from '../../src/main/brains/agy'
import { fakeEnv, until } from './brain-helpers'
import { goodConfig, tempPlace, tempRoot, writeEmployee, REPO } from './helpers'

// #65（并入 #58）：派活稿能点名用哪个模型（可带思考等级）。不写照旧跟面板；点名的那家没有就不开工、照实说；
// 点名了模型，面板没给那家大脑选过也照派（老板 1A）。员工本人的模型不动。

const modelModules = import.meta.glob<Record<string, unknown>>('../../src/main/tasks/models.ts')
const lanes: Runner[] = []

afterEach(async () => {
  await Promise.all(lanes.splice(0).map((lane) => lane.shutdown()))
  vi.unstubAllEnvs()
})

const post = (extra: Record<string, unknown>) => ({ 版本: 1, 操作: '派出', 标题: '查一下', 交代: '看看', 方式: '只读', ...extra })

function readOne(extra: Record<string, unknown>) {
  const dir = tempRoot()
  fs.mkdirSync(path.join(dir, POSTS), { recursive: true })
  fs.writeFileSync(path.join(dir, POSTS, 'a.json'), JSON.stringify(post(extra)))
  return readPosts(dir)[0]
}

describe('稿件', () => {
  it('D1 派出写「模型」「思考」照收；只写思考、模型不是字符串的不收', () => {
    expect(readOne({ 大脑: 'claude', 模型: 'fable', 思考: 'high' })).toMatchObject({ draft: { 模型: 'fable', 思考: 'high' } })
    expect(readOne({ 模型: 'fable' })).toMatchObject({ draft: { 模型: 'fable' } })
    expect(readOne({ 思考: 'high' })).toMatchObject({ error: expect.stringMatching(/思考.*模型/) })
    expect(readOne({ 模型: 42 })).toMatchObject({ error: expect.stringMatching(/模型/) })
  })
})

async function schedulerSetup() {
  const { root } = tempPlace()
  const target: TaskTarget = { employee: '甲', dir: writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' })), brain: 'claude' }
  const runs: Array<{ request: TaskRequest; end: (r: TaskRunResult) => void }> = []
  const runner = {
    run: vi.fn((request: TaskRequest) => new Promise<TaskRunResult>((end) => runs.push({ request, end }))),
    stop: vi.fn(), ready: () => true
  }
  const { TaskScheduler } = await import('../../src/main/tasks/scheduler')
  return { target, runs, scheduler: new TaskScheduler(runner, { wake: vi.fn(), mark: vi.fn() }) }
}

function submit(s: Pick<Awaited<ReturnType<typeof schedulerSetup>>, 'scheduler' | 'target'>, drafts: unknown[]) {
  const turn = s.scheduler.begin(s.target, 'user')!
  s.scheduler.sent(turn)
  const dir = path.join(s.target.dir, '活', '投稿')
  fs.mkdirSync(dir, { recursive: true })
  drafts.forEach((d, i) => fs.writeFileSync(path.join(dir, `${i}.json`), JSON.stringify(d)))
  s.scheduler.finish(turn, { normal: true })
  const f = path.join(s.target.dir, '活', '台账.json')
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')).活 : []
}

describe('调度', () => {
  it('D2 派给 DeepSeek 点名了模型、面板从没选过：照派，台账记着，接头请求带着；员工的大脑设置不动', async () => {
    const s = await schedulerSetup()
    const book = submit(s, [post({ 标题: '交给 DeepSeek', 大脑: 'dsh', 模型: 'deepseek-pro', 思考: 'max' })])
    expect(book).toHaveLength(1)
    expect(book[0]).toMatchObject({ 大脑: 'dsh', 模型: 'deepseek-pro', 思考: 'max' })
    await until(() => s.runs.length === 1)
    expect(s.runs[0]!.request).toMatchObject({ brain: 'dsh', 模型: 'deepseek-pro', 思考: 'max' })
    expect(readBrainSettings(s.target.dir)).toEqual({})
    expect(fs.existsSync(path.join(s.target.dir, '大脑设置.json'))).toBe(false)
  })

  it('D3 派给别的大脑不写模型、面板没选：照旧退回', async () => {
    const s = await schedulerSetup()
    expect(submit(s, [post({ 大脑: 'codex' })])).toEqual([])
    expect(s.scheduler.context(s.scheduler.begin(s.target, 'internal')!)).toMatch(/大脑面板/)
  })

  it('D4 模型名字夹空格、以 - 开头、像钥匙：不收，退回话里不带原值；DeepSeek 编码过的 id 原样收', async () => {
    const s = await schedulerSetup()
    const key = 'sk-' + 'FakeTestOnly1234567890abcd'
    expect(submit(s, [post({ 模型: 'fable 5.2' }), post({ 标题: '横杠', 模型: '-x' }), post({ 标题: '钥匙', 模型: key })])).toEqual([])
    const ctx = s.scheduler.context(s.scheduler.begin(s.target, 'internal')!)
    expect(ctx).toMatch(/模型/)
    expect(ctx).not.toContain(key)
    expect(s.runs).toHaveLength(0)
    const book = submit(s, [post({ 标题: '别家供应商', 大脑: 'dsh', 模型: 'my%20provider/some-model' })])
    expect(book.map((t: { 模型?: string }) => t.模型)).toEqual(['my%20provider/some-model'])
    expect(JSON.stringify(book)).not.toContain(key)
  })

  it('D6 只写模型没写大脑：记下员工当时的大脑，员工换了大脑后续做也还交给原来那家', async () => {
    const s = await schedulerSetup()
    const book = submit(s, [post({ 标题: '用 fable 想', 模型: 'fable' })])
    expect(book[0]).toMatchObject({ 大脑: 'claude', 模型: 'fable' })
    await until(() => s.runs.length === 1)
    expect(s.runs[0]!.request).toMatchObject({ brain: 'claude', 模型: 'fable' })
    s.runs[0]!.end({ normal: true, outcome: { 结果: '问了你', 一句: '问一下' }, text: '要哪个？', exited: true, released: Promise.resolve() } as never)
    await until(() => JSON.parse(fs.readFileSync(path.join(s.target.dir, '活', '台账.json'), 'utf8')).活[0].状态 === '等员工回答')
    s.target = { ...s.target, brain: 'codex' }
    submit(s, [{ 版本: 1, 操作: '接着说', 编号: 1, 内容: '要第一个' }])
    await until(() => s.runs.length === 2)
    expect(s.runs[1]!.request).toMatchObject({ brain: 'claude', 模型: 'fable' })
  })

  it('旧台账续做换到不留会话的帮手，下次带原交代且不再接旧号', async () => {
    const s = await schedulerSetup()
    const answer = { normal: true, outcome: { 结果: '问了你' as const }, text: '要哪个？', exited: true, released: Promise.resolve() }
    submit(s, [post({ 交代: '核对清单' })])
    await until(() => s.runs.length === 1)
    s.runs[0]!.end({ ...answer, session: { brain: 'claude', id: '旧官方会话' } })
    const reply = async () => {
      await until(() => readBook(s.target.dir).活[0]?.状态 === '等员工回答')
      submit(s, [{ 版本: 1, 操作: '接着说', 编号: 1, 内容: '第一份' }])
    }
    await reply()
    await until(() => s.runs.length === 2)
    s.runs[1]!.end({ ...answer, normal: false, outcome: { 结果: '出错停住', 一句: '原来的会话接不上了' } })
    await until(() => s.runs.length === 3)
    expect(s.runs[2]!.request.prompt).toContain('原交代：核对清单')
    s.runs[2]!.end(answer)
    await reply()
    await until(() => s.runs.length === 4)
    expect(s.runs[3]!.request.resume).toBeUndefined()
    expect(s.runs[3]!.request.prompt).toContain('原交代：核对清单')
    s.runs[3]!.end(answer)
  })

  it('D5 接着说：续做那次接头请求还带着原来点名的模型', async () => {
    const s = await schedulerSetup()
    submit(s, [post({ 标题: '交给 Codex', 大脑: 'codex', 模型: 'gpt-fake-big', 思考: 'low' })])
    await until(() => s.runs.length === 1)
    s.runs[0]!.end({ normal: true, outcome: { 结果: '问了你', 一句: '问一下' }, text: '要哪个？', exited: true, released: Promise.resolve() } as never)
    await until(() => JSON.parse(fs.readFileSync(path.join(s.target.dir, '活', '台账.json'), 'utf8')).活[0].状态 === '等员工回答')
    submit(s, [{ 版本: 1, 操作: '接着说', 编号: 1, 内容: '要第一个' }])
    await until(() => s.runs.length === 2)
    expect(s.runs[1]!.request).toMatchObject({ brain: 'codex', 模型: 'gpt-fake-big', 思考: 'low' })
  })
})

class FakeBrain implements Brain {
  id: BrainId = 'claude'
  callback?: (e: BrainEvent) => void
  sent = false
  picks: unknown[] = []
  list?: BrainInfo['可选模型']
  /** setTurnSettings 时这家说「没有」的模型 */
  missing?: string
  /** 发话后马上收尾（只看发没发的用例不用手动收） */
  autoFinish = false
  async open(): Promise<BrainInfo> {
    return { 脑: this.id, 程序: 'fake', 版本: 'fake', 登录: '订阅', 计费: '订阅', ...(this.list ? { 可选模型: this.list } : {}) }
  }
  async start(_options: StartOptions) { return { sessionId: crypto.randomUUID(), resumed: false } }
  async setTurnSettings(pick: { 模型?: string; 思考?: string }) {
    this.picks.push(pick)
    if (this.missing && pick.模型 === this.missing) this.emit({ t: 'delisted', 模型: pick.模型 })
  }
  async send(_prompt: string) {
    this.sent = true
    if (this.autoFinish) setTimeout(() => this.finish(), 0)
    return { turnId: '同号' }
  }
  async interrupt() {}
  answer(_key: string, _answer: AskAnswer) {}
  close() {}
  onEvent(cb: (e: BrainEvent) => void) { this.callback = cb }
  emit(e: BrainEvent) { this.callback?.(e) }
  finish() { this.emit({ t: 'turn-end', turnId: '同号', 状态: '完成' }) }
}

function runnerSetup() {
  const place = tempPlace()
  const dir = writeEmployee(place.root, '甲', goodConfig({ 工作目录: '{根}/项目', 主脑: 'claude' }))
  fs.mkdirSync(path.join(place.root, '项目'))
  acceptGuard(place, '甲')
  const request = (prompt: string, extra: Partial<TaskRequest> = {}): TaskRequest => ({
    employee: '甲', uuid: crypto.randomUUID(), instructions: '测试', prompt, ...extra
  })
  return { place, dir, request }
}

describe('帮手接头', () => {
  it('官方 Claude 首次读设置超过 6 秒，仍按点名的模型和档位开工一次', async () => {
    const { place, request } = runnerSetup()
    const { TaskRunner } = await import('../../src/main/tasks/runner')
    const f = fakeEnv({ FAKE_CLAUDE_EARLY_INIT: '1', FAKE_CLAUDE_FIRST_SETTINGS_MS: '7500' })
    const lane = new TaskRunner(place, (_id, _kind, watch) =>
      new ClaudeBrain(path.join(REPO, 'tests/fakes/fake-claude.mjs'), f.env, watch))
    lanes.push(lane)
    const pick = { 模型: 'opus', 思考: 'high' }
    const result = await lane.run(request('核对材料', pick))
    expect(result, result?.outcome.一句).toMatchObject({ normal: true })
    expect(f.read().filter(l => l.类 === '预热读设置')).toHaveLength(2) // 首次读取和切换后核对
    expect(f.read().filter(l => l.类 === '一轮')).toEqual([expect.objectContaining(pick)])
  })

  it.each(['面板', '点名'] as const)('第三方按%s开工，不要求官方登录，出错能收尾再开工', async source => {
    const { place, dir, request } = runnerSetup()
    const { TaskRunner } = await import('../../src/main/tasks/runner')
    const provider = new ProviderStore(place.state)
    provider.setKey('deepseek', 'sk-' + crypto.randomUUID())
    const model = provider.modelOf('deepseek', 'deepseek-flash')
    provider.writeStatus('deepseek', model, { ok: true, reason: null, message: null }, '2.1.999')
    const pick = { 模型: 'deepseek/deepseek-flash' }
    writeBrainSetting(dir, 'claude', source === '点名' ? { 模型: 'sonnet' } : pick)
    const fault = path.join(place.state, '模拟报错')
    const launches = path.join(place.state, '启动记录')
    const env = { PATH: process.env.PATH, HOME: place.root, FAKE_CLAUDE_LOGIN: 'none',
      FAKE_PROVIDER_TURN_ERROR_FILE: fault, FAKE_PROVIDER_ENV_LOG: launches, CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '0' }
    const lane = new TaskRunner(place, (_id, _kind, watch) =>
      new ClaudeBrain(path.join(REPO, 'tests/fakes/fake-claude-provider.mjs'), env, watch, provider))
    lanes.push(lane)
    const onModel = vi.fn()
    expect((await lane.run(request('不应开工', { ...pick, 思考: 'xhigh' })))?.outcome.一句).toContain('不支持思考等级')
    expect((await lane.run(request('不应续接', { ...pick, resume: { brain: 'claude', id: '旧官方会话' } })))?.outcome.一句)
      .toContain('原来的会话接不上了')
    const run = () => lane.run(request('核对材料', { ...(source === '点名' ? pick : {}), onModel }))
    for (const [raw, why] of [['API Error: 401 invalid x-api-key', 'DeepSeek 的 Key'], ['429 rate limit exceeded', '请求太频繁'], ['余额不足', '额度用完了']] as const) {
      fs.writeFileSync(fault, raw)
      const failed = await run()
      expect(failed?.outcome.一句).toContain(why)
      expect(failed?.normal).toBe(false)
    }
    fs.unlinkSync(fault)
    expect(await run()).toMatchObject({ normal: true, text: '收到', session: undefined })
    expect(onModel.mock.calls.map(([model]) => model)).toEqual(Array(4).fill(pick.模型))
    const starts = fs.readFileSync(launches, 'utf8').trim().split('\n').map(row => JSON.parse(row))
    for (const start of starts) expect(start.disableBackground).toBe('1')
  })

  it.each(['面板', '默认', '点名'] as const)('托盘记录发话时的%s模型，之后改设置不变，也不把面板选择变成点名', async (source) => {
    const { place, dir } = runnerSetup()
    const { TaskRunner } = await import('../../src/main/tasks/runner')
    const { TaskScheduler } = await import('../../src/main/tasks/scheduler')
    const brain = new FakeBrain()
    const chosen = { 模型: 'opus', 思考: 'high' }
    const other = { 模型: 'sonnet', 思考: 'low' }
    if (source !== '默认') writeBrainSetting(dir, 'claude', other)
    const start = brain.start.bind(brain)
    brain.start = async options => {
      if (source === '面板') writeBrainSetting(dir, 'claude', chosen)
      if (source === '默认') brain.emit({ t: 'info', info: { ...await brain.open(), ...chosen } })
      return start(options)
    }
    const lane = new TaskRunner(place, () => brain, { snapshot: () => [] })
    lanes.push(lane)
    const scheduler = new TaskScheduler(lane, { wake: vi.fn(), mark: vi.fn() })
    submit({ scheduler, target: { employee: '甲', dir, brain: 'claude' } }, [post(source === '点名' ? chosen : {})])
    await until(() => brain.sent)
    writeBrainSetting(dir, 'claude', other)
    const task = readBook(dir).活[0]!
    expect(task.模型).toBe(source === '点名' ? 'opus' : undefined)
    if (source !== '点名') expect(task).toMatchObject({ 实际模型: 'opus', 实际思考: 'high' })
    expect(readTray(dir, 'claude').任务[0]).toMatchObject(chosen)
    brain.finish()
    await until(() => readBook(dir).活[0]?.状态 !== '在做')
    expect(readTray(dir, 'claude').任务[0]).toMatchObject(chosen)
  })

  it('默认型号晚到时补记在这件活上，没问到档位不猜', async () => {
    const { place, request } = runnerSetup()
    const { TaskRunner } = await import('../../src/main/tasks/runner')
    const brain = new FakeBrain()
    const lane = new TaskRunner(place, () => brain, { snapshot: () => [] })
    lanes.push(lane)
    const onModel = vi.fn()
    const run = lane.run(request('查', { onModel }))
    await until(() => brain.sent)
    expect(onModel).not.toHaveBeenCalled()
    brain.emit({ t: 'info', info: { ...await brain.open(), 模型: 'claude-opus-5-5' } })
    expect(onModel).toHaveBeenCalledWith('claude-opus-5-5', undefined)
    brain.finish()
    await run
  })

  it('R1 面板给 Claude 选了 opus/high，派活点名 fable：设给大脑的是 fable，不带面板的等级', async () => {
    const { place, dir, request } = runnerSetup()
    writeBrainSetting(dir, 'claude', { 模型: 'opus', 思考: 'high' })
    const { TaskRunner } = await import('../../src/main/tasks/runner')
    const brain = new FakeBrain()
    const lane = new TaskRunner(place, () => brain, { snapshot: () => [] })
    lanes.push(lane)
    const run = lane.run(request('查', { 模型: 'fable' } as Partial<TaskRequest>))
    await until(() => brain.sent)
    brain.finish()
    expect(await run).toMatchObject({ normal: true })
    expect(brain.picks).toEqual([{ 模型: 'fable' }])
    // 员工本人的选择不动
    expect(readBrainSettings(dir).claude).toEqual({ 模型: 'opus', 思考: 'high' })
  })

  it('R2 交给 Codex、面板没选过、点名了模型：照开接头、发话', async () => {
    const { place, request } = runnerSetup()
    const { TaskRunner } = await import('../../src/main/tasks/runner')
    const made: string[] = []
    const brain = new FakeBrain()
    brain.id = 'codex'
    brain.list = [{ id: 'gpt-fake-big', 名字: 'Big', 思考: ['low', 'high'] }]
    const lane = new TaskRunner(place, (_e, kind) => { made.push(kind); return brain }, { snapshot: () => [] })
    lanes.push(lane)
    const run = lane.run(request('交给 Codex', { brain: 'codex', 模型: 'gpt-fake-big', 思考: 'low' } as Partial<TaskRequest>))
    await until(() => brain.sent)
    brain.finish()
    expect(await run).toMatchObject({ normal: true })
    expect(made).toEqual(['codex'])
    expect(brain.picks).toEqual([{ 模型: 'gpt-fake-big', 思考: 'low' }])
  })

  it('R3 点名的模型那家说没有：不发话，说清是派活点名的、列出它报的可选，不提大脑面板', async () => {
    const { place, request } = runnerSetup()
    const { TaskRunner } = await import('../../src/main/tasks/runner')
    const brain = new FakeBrain()
    brain.id = 'codex'
    brain.missing = 'gpt-old'
    brain.list = [{ id: 'gpt-a', 名字: 'A', 思考: ['low'] }, { id: 'gpt-b', 名字: 'B', 思考: [] }]
    const lane = new TaskRunner(place, () => brain, { snapshot: () => [] })
    lanes.push(lane)
    const result = await lane.run(request('交给 Codex', { brain: 'codex', 模型: 'gpt-old' } as Partial<TaskRequest>))
    expect(brain.sent).toBe(false)
    expect(result?.normal).toBe(false)
    expect(result?.outcome.一句).toMatch(/派活点名/)
    expect(result?.outcome.一句).toMatch(/gpt-old/)
    expect(result?.outcome.一句).toMatch(/gpt-a/)
    expect(result?.outcome.一句).not.toMatch(/大脑面板/)
  })

  it('R6 交给 Codex 点名了模型、这次没列出可选模型：不发话，说没拿到列表', async () => {
    const { place, request } = runnerSetup()
    const { TaskRunner } = await import('../../src/main/tasks/runner')
    const brain = new FakeBrain()
    brain.id = 'codex'
    brain.autoFinish = true
    const lane = new TaskRunner(place, () => brain, { snapshot: () => [] })
    lanes.push(lane)
    const result = await lane.run(request('交给 Codex', { brain: 'codex', 模型: 'gpt-a' } as Partial<TaskRequest>))
    expect(brain.sent).toBe(false)
    expect(result?.outcome.一句).toMatch(/没拿到 Codex 的可选模型/)
  })

  it('R7 点名的思考等级那个模型没有：不发话，说清模型、等级和它可选的等级', async () => {
    const { place, request } = runnerSetup()
    const { TaskRunner } = await import('../../src/main/tasks/runner')
    const brain = new FakeBrain()
    brain.autoFinish = true
    const lane = new TaskRunner(place, () => brain, {
      snapshot: () => [],
      claudeModels: () => ({ 问到: true, 版本: {}, 列表: [{ id: 'fable', 名字: 'Fable 5.2', 思考: ['low', 'high'] }] })
    })
    lanes.push(lane)
    const result = await lane.run(request('查', { 模型: 'fable', 思考: 'max' } as Partial<TaskRequest>))
    expect(brain.sent).toBe(false)
    expect(result?.outcome.一句).toMatch(/fable 没有思考等级 max/)
    expect(result?.outcome.一句).toMatch(/low、high/)
  })

  it('R8 可选模型很多时：员工收到的那 360 字里有模型表位置和「撤掉另派」，候选不留半截', async () => {
    const { place, request } = runnerSetup()
    const { TaskRunner } = await import('../../src/main/tasks/runner')
    const brain = new FakeBrain()
    brain.id = 'codex'
    brain.missing = 'gpt-typo'
    brain.list = Array.from({ length: 30 }, (_, i) => ({ id: `provider-${i}/some-very-long-model-name-v${i}-2026-12`, 名字: `M${i}`, 思考: [] }))
    const file = path.join(place.state, '大脑可选模型.json')
    const lane = new TaskRunner(place, () => brain, { snapshot: () => [], catalog: { noteInfo: () => undefined, file } } as never)
    lanes.push(lane)
    const result = await lane.run(request('交给 Codex', { brain: 'codex', 模型: 'gpt-typo' } as Partial<TaskRequest>))
    const head = (result?.outcome.一句 ?? '').slice(0, 360)
    expect(head).toContain(file)
    expect(head).toContain('撤掉')
    expect(head).toMatch(/等 30 个$/)
    const shown = head.split('可选：')[1]!.replace(/ ?等 30 个$/, '').split('、')
    for (const id of shown) expect(brain.list.map((m) => m.id)).toContain(id)
  })

  it('R9 点名 Claude 的模型、从没问到过它的列表：先问一次，问到的新模型照派', async () => {
    const { place, request } = runnerSetup()
    const { TaskRunner } = await import('../../src/main/tasks/runner')
    const brain = new FakeBrain()
    brain.autoFinish = true
    let asked = false
    const fallback = ['fable', 'opus', 'sonnet', 'haiku'].map((id) => ({ id, 名字: id, 思考: [] as string[] }))
    const lane = new TaskRunner(place, () => brain, {
      snapshot: () => [],
      claudeModels: () => asked
        ? { 问到: true, 版本: {}, 列表: [...fallback, { id: 'nova', 名字: 'Nova', 思考: [] }] }
        : { 问到: false, 版本: {}, 列表: fallback },
      askClaude: async () => { asked = true }
    } as never)
    lanes.push(lane)
    const result = await lane.run(request('查', { 模型: 'nova' } as Partial<TaskRequest>))
    expect(asked).toBe(true)
    expect(brain.sent).toBe(true)
    expect(result?.normal).toBe(true)
    expect(brain.picks).toEqual([{ 模型: 'nova' }])
  })

  it('R4 Claude 问到的列表里没有点名的：同样不发话、列出可选', async () => {
    const { place, request } = runnerSetup()
    const { TaskRunner } = await import('../../src/main/tasks/runner')
    const brain = new FakeBrain()
    brain.autoFinish = true
    const lane = new TaskRunner(place, () => brain, {
      snapshot: () => [],
      claudeModels: () => ({ 问到: true, 版本: {}, 列表: [{ id: 'fable', 名字: 'Fable 5.2', 思考: ['high'] }, { id: 'opus', 名字: 'Opus', 思考: [] }] })
    })
    lanes.push(lane)
    const result = await lane.run(request('查', { 模型: 'claude-fable-9' } as Partial<TaskRequest>))
    expect(brain.sent).toBe(false)
    expect(result?.outcome.一句).toMatch(/派活点名/)
    expect(result?.outcome.一句).toMatch(/fable/)
  })

  it('R5 帮手接头报的可选模型记进模型表', async () => {
    const mod = await modelModules['../../src/main/tasks/models.ts']?.()
    expect(mod, '模型表模块').toBeTruthy()
    const { ModelCatalog } = mod as { ModelCatalog: new (state: string) => { note: (b: BrainId, l: unknown) => void; get: (b: BrainId) => unknown } }
    const { place, request } = runnerSetup()
    const catalog = new ModelCatalog(place.state)
    const { TaskRunner } = await import('../../src/main/tasks/runner')
    const brain = new FakeBrain()
    brain.id = 'codex'
    brain.list = [{ id: 'gpt-a', 名字: 'A', 思考: ['low'], 默认: true }]
    const lane = new TaskRunner(place, () => brain, { snapshot: () => [], catalog } as never)
    lanes.push(lane)
    const run = lane.run(request('交给 Codex', { brain: 'codex', 模型: 'gpt-a' } as Partial<TaskRequest>))
    await until(() => brain.sent)
    brain.finish()
    await run
    expect(catalog.get('codex')).toEqual([{ id: 'gpt-a', 名字: 'A', 思考: ['low'], 默认: true }])
  })
})

describe('模型表', () => {
  it('M1 记了能读回；文件在状态目录；列表没变不重写；坏文件当空', async () => {
    const mod = await modelModules['../../src/main/tasks/models.ts']?.()
    expect(mod, '模型表模块').toBeTruthy()
    const { ModelCatalog, MODELS_FILE } = mod as {
      MODELS_FILE: string
      ModelCatalog: new (state: string) => { note: (b: BrainId, l: unknown) => void; get: (b: BrainId) => unknown; file: string }
    }
    const state = tempRoot()
    const a = new ModelCatalog(state)
    expect(a.file).toBe(path.join(state, MODELS_FILE))
    a.note('claude', [{ id: 'fable', 名字: 'Fable 5.2', 思考: ['low', 'high'], 默认: true }])
    a.note('codex', undefined)
    a.note('agy', [])
    // DeepSeek 没问过档位的、Antigravity 不是当前那个模型的：标「思考没问到」，不拿别的模型的等级充数
    // DeepSeek 照实际接头的字段：不是当前模型的「确认: false」，问到了就有「档位」
    a.note('dsh', [
      { id: 'x', 名字: 'X', 思考: [], 档位: '没问到', 确认: false },
      { id: 'y', 名字: 'Y', 思考: ['high'], 档位: '有', 确认: false },
      { id: 'z', 名字: 'Z', 思考: [], 档位: '无', 确认: false },
      { id: 'w', 名字: 'W', 思考: [], 确认: false }
    ])
    a.note('agy', [{ id: 'g1', 名字: 'G1', 思考: ['low'], 确认: true }, { id: 'g2', 名字: 'G2', 思考: ['low'], 确认: false }])
    const saved = JSON.parse(fs.readFileSync(a.file, 'utf8'))
    expect(saved.claude.模型).toEqual([{ id: 'fable', 名字: 'Fable 5.2', 思考: ['low', 'high'], 默认: true }])
    expect(saved.codex).toBeUndefined()
    expect(saved.dsh.模型).toEqual([
      { id: 'x', 名字: 'X', 思考: [], 思考没问到: true },
      { id: 'y', 名字: 'Y', 思考: ['high'] },
      { id: 'z', 名字: 'Z', 思考: [] },
      { id: 'w', 名字: 'W', 思考: [], 思考没问到: true }
    ])
    expect(saved.agy.模型).toEqual([{ id: 'g1', 名字: 'G1', 思考: ['low'] }, { id: 'g2', 名字: 'G2', 思考: [], 思考没问到: true }])
    expect(new ModelCatalog(state).get('dsh')).toEqual(saved.dsh.模型)
    // 之后后台新会话报的目录还没问过 y：留着上次问到的等级，不改回「思考没问到」
    a.note('dsh', [{ id: 'y', 名字: 'Y', 思考: [], 确认: false }, { id: 'x', 名字: 'X', 思考: ['low'], 档位: '有', 确认: true }])
    expect(new ModelCatalog(state).get('dsh')).toEqual([{ id: 'y', 名字: 'Y', 思考: ['high'] }, { id: 'x', 名字: 'X', 思考: ['low'] }])
    fs.utimesSync(a.file, new Date(0), new Date(0))
    a.note('claude', [{ id: 'fable', 名字: 'Fable 5.2', 思考: ['low', 'high'], 默认: true }])
    expect(fs.statSync(a.file).mtimeMs).toBe(0)
    // 重开读得回
    expect(new ModelCatalog(state).get('claude')).toEqual([{ id: 'fable', 名字: 'Fable 5.2', 思考: ['low', 'high'], 默认: true }])
    fs.writeFileSync(a.file, '坏的')
    expect(new ModelCatalog(state).get('claude')).toBeUndefined()
  })
})

describe('派活说明', () => {
  it('I1 讲「模型」「思考」怎么写、去哪查可选模型；写了模型的别的大脑也能派', () => {
    const text = (dispatchInstructions as (dir: string, own?: BrainId, models?: string) => string)('/tmp/员工', 'claude', '/tmp/状态/大脑可选模型.json')
    expect(text).toContain('「模型」')
    expect(text).toContain('「思考」')
    expect(text).toContain('/tmp/状态/大脑可选模型.json')
    expect(text).toMatch(/写了「模型」.*claude、codex、dsh、agy/)
    expect(text).not.toContain('派了会被退回')
  })
})

describe('帮手名单', () => {
  const carbon = '- Carbon · agy · gemini-4-carbon · high · 审核'
  const astra = '- Astra · codex · gpt-6.3-astra · 写代码 · 默认'
  const write = (dir: string, ...lines: string[]) => fs.writeFileSync(path.join(dir, '帮手名单.md'), lines.join('\n'))

  it('H3 只写模型仍派给自己的大脑，不继承默认帮手的大脑和思考', async () => {
    const s = await schedulerSetup()
    write(s.target.dir, '- Astra · codex · gpt-6.3-astra · high · 写代码 · 默认', carbon, '- 自己 · 沟通')
    const book = submit(s, [post({ 模型: 'fable' })])
    expect(book[0]).toMatchObject({ 大脑: 'claude', 模型: 'fable' })
    expect(book[0].思考).toBeUndefined()
    await until(() => s.runs.length === 1)
    expect(s.runs[0]!.request).toMatchObject({ brain: 'claude', 模型: 'fable' })
    expect(s.runs[0]!.request.思考).toBeUndefined()
  })

  it.each([
    ['两个默认', astra, carbon + ' · 默认'],
    ['默认模型带空格', astra.replace('gpt-6.3-astra', 'm 1'), carbon]
  ])('H3 %s，三项都没写时仍用自己的大脑', async (_, ...lines) => {
    const s = await schedulerSetup()
    write(s.target.dir, ...lines)
    const book = submit(s, [post({})])
    expect(book[0].大脑).toBeUndefined()
    expect(book[0].模型).toBeUndefined()
    expect(book[0].思考).toBeUndefined()
    await until(() => s.runs.length === 1)
    expect(readBook(s.target.dir).活[0]!.实际大脑).toBe('claude')
  })

  it('H2 H3 H5 点名、逐字段覆盖、默认和明确大脑，改文件只影响下一件', async () => {
    const s = await schedulerSetup()
    write(s.target.dir, carbon, astra)
    const first = { 大脑: 'agy', 模型: 'gemini-4-carbon', 思考: 'high' }
    expect(submit(s, [post({ 帮手: 'Carbon' })])[0]).toMatchObject(first)
    await until(() => s.runs.length === 1)
    expect(s.runs[0]!.request).toMatchObject({ brain: 'agy', 模型: first.模型, 思考: 'high' })
    write(s.target.dir, carbon.replace('high', 'medium'), astra)
    const book = submit(s, [
      post({ 标题: '复核', 帮手: 'Carbon' }),
      post({ 标题: '覆盖', 帮手: 'Carbon', 大脑: 'claude', 模型: 'opus', 思考: 'low' }),
      post({ 标题: '只盖模型', 帮手: 'Carbon', 模型: 'other' }),
      post({ 标题: '默认' }), post({ 标题: '指定', 大脑: 'claude' })
    ])
    expect(book[0]).toMatchObject(first)
    expect(book[1]).toMatchObject({ ...first, 思考: 'medium' })
    expect(book[2]).toMatchObject({ 大脑: 'claude', 模型: 'opus', 思考: 'low' })
    expect(book[3]).toMatchObject({ 大脑: 'agy', 模型: 'other', 思考: 'medium' })
    expect(book[4]).toMatchObject({ 大脑: 'codex', 模型: 'gpt-6.3-astra' })
    expect(book[4].思考).toBeUndefined()
    expect(book[5].模型).toBeUndefined()
    expect(s.runs[0]!.request).toMatchObject({ brain: 'agy', 模型: first.模型, 思考: 'high' })
  })

  it('H2 帮手点名穿过调度和实际接头，假 agy 收到指定模型与思考', async () => {
    const { place, dir } = runnerSetup()
    write(dir, carbon)
    const f = fakeEnv({ FAKE_AGY_MODELS: 'gemini-4-hydrogen:Gemini 4 Hydrogen,gemini-4-carbon:Gemini 4 Carbon' })
    const { TaskRunner } = await import('../../src/main/tasks/runner')
    const { TaskScheduler } = await import('../../src/main/tasks/scheduler')
    const lane = new TaskRunner(place, (_, kind, watch) => {
      expect(kind).toBe('agy')
      return new AgyBrain(path.join(REPO, 'tests/fakes/fake-agy.mjs'), f.env, { usage: path.join(place.state, '用量') }, watch)
    })
    lanes.push(lane)
    const scheduler = new TaskScheduler(lane, { wake: vi.fn(), mark: vi.fn() })
    submit({ scheduler, target: { employee: '甲', dir, brain: 'claude' } }, [post({ 帮手: 'Carbon' })])
    await until(() => f.read().some(r => r.类 === '一轮'))
    expect(f.read().find(r => r.类 === '一轮')).toMatchObject({ 脑: 'agy', 模型: 'gemini-4-carbon', 思考: 'high' })
    await until(() => readBook(dir).活[0]?.状态 !== '在做')
  })

  it('H4 坏行、名字冲突、两个默认、自己和未知名字都不派，只列能用的名字', async () => {
    const s = await schedulerSetup()
    write(s.target.dir, carbon, '- 自己 · 沟通', '- 错 · other · a · 工作', '- 少 · codex',
      astra, astra.replace('Astra', '另一个'), '- 重 · agy · a · 工作', '- 重 · agy · b · 工作',
      '- 坏 · codex · -bad · 工作', '- 档 · agy · a · a b · 工作', '<!--', '- 隐藏 · agy · ok · 工作', '-->')
    const names = ['未知', '自己', '错', '少', '重', 'Astra', '另一个', '坏', '档', '隐藏']
    expect(submit(s, names.map(帮手 => post({ 标题: 帮手, 帮手 })))).toEqual([])
    const note = s.scheduler.context(s.scheduler.begin(s.target, 'internal')!)
    expect(note).toContain('自己干')
    expect(note).toContain('名字重复')
    expect(note).toContain('默认')
    expect(note.match(/能用的帮手：Carbon/g)).toHaveLength(names.length)
    expect(note).not.toContain('Carbon、')
    expect(s.runs).toHaveLength(0)
  })

  it('H3 H4 H8 分身按本人名单取值，名单删除后恢复原选择，不跟随链接', async () => {
    const s = await schedulerSetup()
    const owner = tempRoot()
    s.target.methodDir = owner
    write(owner, carbon)
    write(s.target.dir, astra)
    const book = submit(s, [post({ 帮手: 'Carbon' }), post({ 标题: '无默认' })])
    expect(book[0]).toMatchObject({ 大脑: 'agy', 模型: 'gemini-4-carbon' })
    expect(book[1].模型).toBeUndefined()
    const file = path.join(owner, '帮手名单.md')
    fs.unlinkSync(file)
    const afterDelete = submit(s, [post({ 标题: '删除', 帮手: 'Carbon' }), post({ 标题: '恢复' })])
    expect(afterDelete).toHaveLength(3)
    expect(afterDelete[2].标题).toBe('恢复')
    expect(afterDelete[2].大脑).toBeUndefined()
    fs.symlinkSync(path.join(s.target.dir, '帮手名单.md'), file)
    expect(submit(s, [post({ 标题: '链接', 帮手: 'Astra' })])).toHaveLength(3)
  })
})
