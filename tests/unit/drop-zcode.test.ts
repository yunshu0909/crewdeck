import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { AskAnswer, Brain, BrainEvent, BrainInfo } from '../../src/main/brains/types'
import { allowedBrains, currentBrain, setCurrentBrain } from '../../src/main/brains/current'
import { clearSession, saveSession } from '../../src/main/brains/sessions'
import { appendEntry, readLog } from '../../src/main/conversation/log'
import { readBrainSettings, writeBrainSetting } from '../../src/main/employees/brain-settings'
import { parseBrainEnv } from '../../src/main/employees/extras'
import { parseConfig } from '../../src/main/employees/format'
import { acceptGuard } from '../../src/main/employees/guard'
import { Relay } from '../../src/main/relay'
import type { TaskRequest, TaskRunResult } from '../../src/main/tasks/runner'
import { TaskScheduler, type TaskTarget } from '../../src/main/tasks/scheduler'
import { tasksEnabled } from '../../src/main/tasks/enabled'
import { readPosts } from '../../src/main/tasks/protocol'
import { BRAIN_IDS, type BrainId, type EmployeeConfig } from '../../src/shared/types'
import { until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// 不再支持 ZCode：三家名单、老员工回落、旧台账收尾、旧会话交接。

afterEach(() => {
  vi.unstubAllEnvs()
})

const baseCfg: EmployeeConfig = { 格式: 1, 名字: '甲', 头衔: '', 主脑: 'claude', 能换成: [], 工作目录: '/' }

function stateFile(state: string): string {
  const dir = path.join(state, '当前大脑')
  const name = fs.readdirSync(dir)[0]!
  return path.join(dir, name)
}

function seedBook(dir: string, tasks: unknown[]): void {
  fs.mkdirSync(path.join(dir, '活'), { recursive: true })
  fs.writeFileSync(path.join(dir, '活', '台账.json'), JSON.stringify({ 版本: 1, 内部已接: 0, 已纠正: false, 活: tasks }))
}

const readBookFile = (dir: string): Array<Record<string, any>> => JSON.parse(fs.readFileSync(path.join(dir, '活', '台账.json'), 'utf8')).活

const oldTask = (编号: number, over: Record<string, unknown> = {}) => ({
  编号, UUID: crypto.randomUUID(), 标题: `旧活${编号}`, 交代: `第${编号}件的交代`, 方式: '只读',
  状态: '排队', 子轮: 1, 已交给: 0, 顺序: 编号, ...over
})

it('U1 四家名单：BRAIN_IDS 没有 zcode，面板只回 claude/codex/dsh/agy', () => {
  expect([...BRAIN_IDS]).not.toContain('zcode')
  expect(allowedBrains(baseCfg)).toEqual(['claude', 'codex', 'dsh', 'agy'])
})

it('U2 员工.json：主脑写 zcode 回落到能换成里第一个可用大脑，能换成里的 zcode 过滤掉，别的乱写照旧报错', () => {
  const raw = (over: Record<string, unknown>) => JSON.stringify({ 格式: 1, 名字: '甲', 头衔: '', 工作目录: '/', ...over })
  const first = parseConfig(raw({ 主脑: 'zcode', 能换成: ['dsh'] }))
  expect(first.problems).toEqual([])
  const cfg1 = first.config as (EmployeeConfig & { 旧ZCode?: string[] }) | undefined
  expect(cfg1?.主脑).toBe('dsh')
  expect(cfg1?.旧ZCode).toContain('主脑')

  const empty = parseConfig(raw({ 主脑: 'zcode', 能换成: ['zcode'] }))
  expect(empty.problems).toEqual([])
  expect(empty.config?.主脑).toBe('claude')
  expect((empty.config as EmployeeConfig & { 旧ZCode?: string[] }).旧ZCode).toContain('能换成')

  const mixed = parseConfig(raw({ 主脑: 'codex', 能换成: ['zcode', 'dsh'] }))
  expect(mixed.problems).toEqual([])
  expect(mixed.config?.能换成).toEqual(['dsh'])
  expect((mixed.config as EmployeeConfig & { 旧ZCode?: string[] }).旧ZCode).toContain('能换成')

  const bad = parseConfig(raw({ 主脑: 'gpt', 能换成: ['dsh'] }))
  expect(bad.problems.some((p) => p.includes('主脑'))).toBe(true)
})

it('U3 环境变量：zcode 那一项静默忽略，别的乱写照旧报错', () => {
  const okEnv = parseBrainEnv({ zcode: { SHIPWRIGHT_HOME: '/tmp/zcode-home' } })
  expect(okEnv.问题).toEqual([])
  expect((okEnv.值 as unknown as { zcode?: unknown } | undefined)?.zcode).toBeUndefined()
  const bad = parseBrainEnv({ gpt: { SHIPWRIGHT_HOME: '/tmp/gpt-home' } })
  expect(bad.问题).toHaveLength(1)
})

it('U4 大脑设置.json：读时忽略 zcode，写 zcode 被拒', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-bs-'))
  try {
    fs.writeFileSync(path.join(dir, '大脑设置.json'), JSON.stringify({ zcode: { 模型: 'deepseek-v4-pro' } }))
    expect(readBrainSettings(dir)).toEqual({})
    expect(() => writeBrainSetting(dir, 'zcode' as never, { 模型: 'deepseek/deepseek-v4-pro' })).toThrow()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

it('U5 当前大脑：状态里记 zcode 回落到员工.json 的主脑并留待说明记号；记着 claude 不被旧主脑盖掉', () => {
  const place = tempPlace()
  const dir = path.join(place.root, '员工', '甲')
  fs.mkdirSync(dir, { recursive: true })
  try {
    setCurrentBrain(place.state, dir, 'zcode' as never)
    expect(currentBrain(place.state, dir, baseCfg)).toBe('claude')
    const saved = JSON.parse(fs.readFileSync(stateFile(place.state), 'utf8'))
    expect(saved.脑).toBe('claude')
    expect(saved.待说明ZCode).toBe(true)

    // 自动回落写的状态不是老板点的：之后改员工.json 的「主脑」，默认大脑跟着改，不把默认钉死
    expect(currentBrain(place.state, dir, { ...baseCfg, 主脑: 'codex' })).toBe('codex')
    expect(JSON.parse(fs.readFileSync(stateFile(place.state), 'utf8')).脑).toBe('codex')

    setCurrentBrain(place.state, dir, 'claude')
    const cfg = { ...baseCfg, 主脑: 'codex' as BrainId }
    expect(currentBrain(place.state, dir, cfg)).toBe('claude')
  } finally {
    fs.rmSync(place.root, { recursive: true, force: true })
    fs.rmSync(place.state, { recursive: true, force: true })
  }
})

it('U6 后台稿件：派出稿写大脑 zcode 不接单，给出说清原因的错误', () => {
  const place = tempPlace()
  const dir = writeEmployee(place.root, '甲', goodConfig())
  try {
    const posts = path.join(dir, '活', '投稿')
    fs.mkdirSync(posts, { recursive: true })
    fs.writeFileSync(path.join(posts, '1.json'), JSON.stringify({ 版本: 1, 操作: '派出', 标题: '旧活', 交代: '做', 方式: '只读', 大脑: 'zcode' }))
    const got = readPosts(dir)
    expect(got).toHaveLength(1)
    expect(got[0]).toHaveProperty('error')
    expect((got[0] as { error: string }).error).toContain('大脑只认 claude、codex、dsh')
  } finally {
    fs.rmSync(place.root, { recursive: true, force: true })
    fs.rmSync(place.state, { recursive: true, force: true })
  }
})

it('U7 后台派活开关：三家为 true，zcode 为 false', () => {
  vi.stubEnv('CREWDECK_TASKS', undefined)
  for (const brain of BRAIN_IDS) expect(tasksEnabled(brain)).toBe(true)
  expect(tasksEnabled('zcode' as never)).toBe(false)
})

it('U8 旧台账：没结束的 zcode 活收尾成卡住并落盘，问题不丢；接着说改用员工自己的大脑', async () => {
  const place = tempPlace()
  const dir = writeEmployee(place.root, '甲', goodConfig({ 主脑: 'claude' }))
  seedBook(dir, [
    oldTask(1, { 大脑: 'zcode', 状态: '在做', 待续: '员工接着说：改成蓝色', 会话: { brain: 'zcode', id: '旧会话一' } }),
    oldTask(2, { 大脑: 'zcode', 状态: '卡住', 内容: '之前就卡住了' }),
    oldTask(3, { 大脑: 'zcode', 状态: '等员工回答', 内容: '到底要 A 还是 B？', 会话: { brain: 'zcode', id: '旧会话三' } }),
    oldTask(4, { 大脑: 'claude', 状态: '在做', 会话: { brain: 'claude', id: '别的会话' } })
  ])
  const runs: TaskRequest[] = []
  const runner = {
    run: vi.fn((request: TaskRequest) => new Promise<TaskRunResult>(() => { runs.push(request) })),
    stop: vi.fn(),
    ready: () => true
  }
  const { TaskScheduler: Scheduler } = await import('../../src/main/tasks/scheduler')
  const scheduler = new Scheduler(runner, { wake: vi.fn(), mark: vi.fn() })
  const target: TaskTarget = { employee: '甲', dir, brain: 'claude' }
  try {
    scheduler.recover([target])
    const book = readBookFile(dir)
    expect(book[0]).toMatchObject({ 状态: '卡住', 大脑: 'zcode' })
    expect(book[0]!.内容).toContain('ZCode 不再支持')
    expect(book[0]!.会话).toBeUndefined()
    // 老板补过的续话不能丢：收进「重启前」，接着说时带上「可能已经送达，先核对」
    expect(book[0]!.重启前?.待续).toBe('员工接着说：改成蓝色')
    expect(book[0]!.重启前?.可能已送达).toBe(true)
    expect(book[1]).toMatchObject({ 状态: '卡住', 内容: '之前就卡住了' })
    expect(book[2]!.内容).toContain('ZCode 不再支持')
    expect(book[2]!.重启前?.题面).toBe('到底要 A 还是 B？')
    expect(book[2]!.会话).toBeUndefined()
    // ZCode 收尾不能把同一本台账里别的没结束的活漏掉：照样按重启规则标成卡住
    expect(book[3]).toMatchObject({ 状态: '被打断' })
    expect(book[3]!.内容).toContain('被重启打断')
    expect(scheduler.summary('甲')).toEqual({ 件数: 0, 在做: [] })

    const turn = scheduler.begin(target, 'user')!
    expect(scheduler.context(turn)).toContain('ZCode')

    const posts = path.join(dir, '活', '投稿')
    fs.mkdirSync(posts, { recursive: true })
    fs.writeFileSync(path.join(posts, '1.json'), JSON.stringify({ 版本: 1, 操作: '接着说', 编号: 1, 内容: '接着做完' }))
    scheduler.finish(turn, { normal: true })
    await until(() => !!readBookFile(dir)[0]!.待续)
    const after = readBookFile(dir)[0]!
    expect(after.待续).toContain('原活是 ZCode 做的，这次改用员工自己的大脑')
    expect(after.待续).toContain('重启前的续话（可能已经送达，先核对）：员工接着说：改成蓝色')
    expect(after.大脑).toBeUndefined()
    expect(after.会话).toBeUndefined()
  } finally {
    fs.rmSync(place.root, { recursive: true, force: true })
    fs.rmSync(place.state, { recursive: true, force: true })
  }
})

it('U9 启动小字：状态里记 zcode 的员工在主对话里说明一次、记号清掉，第二次启动不重复', () => {
  const place = tempPlace()
  const dir = writeEmployee(place.root, '甲', goodConfig({ 主脑: 'codex' }), '我是甲。')
  acceptGuard(place, '甲')
  setCurrentBrain(place.state, dir, 'zcode' as never)
  const relay = new Relay(place, () => new FakeBrain('codex'), () => undefined)
  const marks = () =>
    readLog(dir).entries.filter((e) => e.类 === '标记' && typeof e.内容 === 'string' && e.内容.startsWith('ZCode 不再支持'))
  try {
    relay.startup()
    expect(marks()).toHaveLength(1)
    expect(marks()[0]!.内容).toContain('Codex')
    const saved = JSON.parse(fs.readFileSync(stateFile(place.state), 'utf8'))
    expect(saved.脑).toBe('codex')
    expect(saved.待说明ZCode).toBeUndefined()
    relay.startup()
    expect(marks()).toHaveLength(1)
  } finally {
    relay.shutdown()
    fs.rmSync(place.root, { recursive: true, force: true })
    fs.rmSync(place.state, { recursive: true, force: true })
  }
})

it('U10 交接从 ZCode 来：旧会话写着 zcode 时新开会话带「ZCode → Codex」，下一段不再重复', async () => {
  const place = tempPlace()
  fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
  const dir = writeEmployee(place.root, '甲', goodConfig({ 主脑: 'codex', 工作目录: '{根}/项目' }), '我是甲。')
  acceptGuard(place, '甲')
  appendEntry(dir, '你', '之前那句')
  appendEntry(dir, '员工', '之前回的那句')
  saveSession(place.state, dir, { 脑: 'zcode' as never, 会话: '旧ZCode会话' })
  const brain = new FakeBrain('codex')
  let relay = new Relay(place, () => brain, () => undefined)
  try {
    await relay.send('甲', '接着说')
    brain.finish()
    await until(() => relay.status('甲') === '空闲')
    const first = brain.starts.at(-1)!
    expect(String(first.handoffIfNew)).toContain('ZCode → Codex')
    expect(fs.readdirSync(path.join(dir, '交接')).some((f) => f.includes('从ZCode到Codex'))).toBe(true)

    // 重开一次（运行时里的会话号清空），旧会话文件也没了：下一段新开会话不该再提 ZCode
    relay.shutdown()
    clearSession(place.state, dir)
    relay = new Relay(place, () => brain, () => undefined)
    await relay.send('甲', '再开一段')
    brain.finish()
    await until(() => relay.status('甲') === '空闲')
    expect(String(brain.starts.at(-1)!.handoffIfNew)).not.toContain('ZCode')
  } finally {
    relay.shutdown()
    fs.rmSync(place.root, { recursive: true, force: true })
    fs.rmSync(place.state, { recursive: true, force: true })
  }
})

class FakeBrain implements Brain {
  readonly starts: Array<Parameters<Brain['start']>[0]> = []
  readonly sent: string[] = []
  private event: (e: BrainEvent) => void = () => {}
  private turns = 0
  constructor(readonly id: BrainId) {}
  async open(): Promise<BrainInfo> {
    return { 脑: this.id, 程序: 'fake', 版本: 'test', 登录: '已登录', 计费: '不知道' }
  }
  async start(opts: Parameters<Brain['start']>[0]) {
    this.starts.push(opts)
    return { sessionId: opts.resume ?? '新会话', resumed: !!opts.resume }
  }
  async send(text: string) {
    this.sent.push(text)
    return { turnId: String(++this.turns) }
  }
  async interrupt(): Promise<void> {}
  answer(_key: string, _a: AskAnswer): void {}
  close(): void {}
  onEvent(cb: (e: BrainEvent) => void): void { this.event = cb }
  finish(状态: '完成' | '被打断' | '失败' = '完成'): void {
    this.event({ t: 'turn-end', turnId: String(this.turns), 状态 })
  }
}