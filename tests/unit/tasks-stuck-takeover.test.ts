import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { TaskRequest, TaskRunResult } from '../../src/main/tasks/runner'
import type { TaskTarget } from '../../src/main/tasks/scheduler'
import { readBook } from '../../src/main/tasks/ledger'
import { TaskScheduler, holdsWork } from '../../src/main/tasks/scheduler'
import { readTray } from '../../src/main/tasks/progress'
import { dispatchInstructions } from '../../src/main/tasks/instructions'
import { closeQuestionChanged } from '../../src/renderer/components/Overlays'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

afterEach(() => vi.unstubAllEnvs())

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 7, 10, minutes, 0)).toISOString()

function task(n: number, over: Record<string, unknown> = {}) {
  return {
    编号: n, UUID: uuid(n), 标题: `第 ${n} 件`, 交代: '做这件事', 方式: '会改',
    状态: '在做', 子轮: 1, 已交给: 1, 顺序: n, ...over
  }
}

function seed(dir: string, tasks: unknown[], extra: Record<string, unknown> = {}) {
  fs.mkdirSync(path.join(dir, '活'), { recursive: true })
  fs.writeFileSync(path.join(dir, '活', '台账.json'), JSON.stringify({
    版本: 1, 内部已接: 0, 已纠正: false, ...extra, 活: tasks
  }, null, 2) + '\n')
}

const ledger = (dir: string) => readBook(dir).活

function post(target: TaskTarget, name: string, input: unknown) {
  const dir = path.join(target.dir, '活', '投稿')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, name), JSON.stringify(input))
}

function setup() {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
  const target: TaskTarget = { employee: '甲', dir, brain: 'claude' }
  const runs: Array<{ request: TaskRequest; end: (r: TaskRunResult) => void }> = []
  const runner = {
    run: vi.fn((request: TaskRequest) => new Promise<TaskRunResult>((end) => runs.push({ request, end }))),
    stop: vi.fn(),
    ready: () => true,
    cleaning: () => false,
    recover: vi.fn(() => Promise.resolve())
  }
  const scheduler = new TaskScheduler(runner, { wake: vi.fn(), mark: vi.fn() })
  return { root, dir, target, scheduler, runs }
}

function turn(scheduler: TaskScheduler, target: TaskTarget, origin: 'user' | 'internal' = 'internal') {
  const t = scheduler.begin(target, origin)!
  if (origin === 'user') scheduler.sent(t)
  return t
}

function submit(scheduler: TaskScheduler, target: TaskTarget, posts: Array<[string, unknown]>, origin: 'user' | 'internal' = 'internal') {
  const t = turn(scheduler, target, origin)
  const material = scheduler.context(t)
  for (const [name, input] of posts) post(target, name, input)
  const accepted = scheduler.finish(t, { normal: true })
  return { t, material, accepted }
}

const done = (n: number, result: string, page?: string) => ({
  版本: 1, 操作: '做完', 编号: n, 结果: result, ...(page ? { 验收页: page } : {})
})

const trayOf = (dir: string) => readTray(dir, 'claude')

it('卡住的活能投「做完」收尾：托盘显示接手结果，标已交代后老板发话收起', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { dir, target, scheduler } = setup()
  seed(dir, [task(1, {
    标题: '审 vinext 操作响应部署标识代码', 状态: '卡住', 内容: '额度用完了，约 13:20 恢复', 未交代: true
  })])
  const page = path.join(dir, '验收页.html')
  fs.writeFileSync(page, '<html><body>接手结果</body></html>')

  const { material } = submit(scheduler, target, [['做完.json', done(1, '已由研发员工接手完成，结果见 vinext PR #5157', page)]])
  expect(material).toContain('额度用完了')
  expect(ledger(dir)[0]).toMatchObject({
    状态: '做完', 结果: '已由研发员工接手完成，结果见 vinext PR #5157', 验收页: page, 未交代: true
  })
  const after = await trayOf(dir)
  expect(after.任务[0]).toMatchObject({
    状态: '做完', 进度: '已由研发员工接手完成，结果见 vinext PR #5157', 验收页: page
  })

  const report = turn(scheduler, target)
  expect(scheduler.context(report)).toContain('还没向老板交代')
  post(target, '已交代.json', { 版本: 1, 操作: '已交代', 编号: 1 })
  scheduler.finish(report, { normal: true })
  expect(ledger(dir)[0]).toMatchObject({ 状态: '做完', 交代于: expect.any(String) })
  expect((await trayOf(dir)).任务).toHaveLength(1)

  const boss = turn(scheduler, target, 'user')
  scheduler.finish(boss, { normal: true })
  expect((await trayOf(dir)).任务).toEqual([])
})

it('卡住的活能投「撤掉」；撤掉的活不再出现在托盘', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { dir, target, scheduler } = setup()
  seed(dir, [task(1, { 标题: '审 vinext 图片路由修复代码', 状态: '卡住', 内容: '额度用完了', 未交代: true })])
  submit(scheduler, target, [['撤.json', { 版本: 1, 操作: '撤掉', 编号: 1 }]])
  expect(ledger(dir)[0]).toMatchObject({ 状态: '不做了', 未交代: true })
  expect((await trayOf(dir)).任务).toEqual([])
})

it('员工说明写明卡住的活也能投「做完」收尾、不做就投「撤掉」', () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
  const text = dispatchInstructions(dir)
  expect(text).toContain('卡住的活要是已经有人接手做完')
  expect(text).toContain('投「撤掉」')
})

it('关分身只把排队、在做、等员工回答、等老板定算手上还有活，卡住不算', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  expect(holdsWork({ 状态: '排队' })).toBe(true)
  expect(holdsWork({ 状态: '在做' })).toBe(true)
  expect(holdsWork({ 状态: '等员工回答' })).toBe(true)
  expect(holdsWork({ 状态: '卡住' })).toBe(false)
  expect(holdsWork({ 状态: '卡住', 等老板定: '要接着做吗？' })).toBe(true)
  expect(holdsWork({ 状态: '做完' })).toBe(false)

  const onlyStuck = setup()
  seed(onlyStuck.dir, [task(1, { 状态: '卡住' }), task(2, { 状态: '卡住' })])
  const t = turn(onlyStuck.scheduler, onlyStuck.target)
  onlyStuck.scheduler.finish(t, { normal: true })
  expect(onlyStuck.scheduler.stuck('甲')).toBe(2)
  expect(onlyStuck.scheduler.closeBlocked('甲')).toBe(false)

  const asksBoss = setup()
  seed(asksBoss.dir, [task(1, { 状态: '卡住' }), task(2, { 状态: '卡住', 等老板定: '要接着做吗？' })])
  const ask = turn(asksBoss.scheduler, asksBoss.target)
  asksBoss.scheduler.finish(ask, { normal: true })
  expect(asksBoss.scheduler.stuck('甲')).toBe(2)
  expect(asksBoss.scheduler.closeBlocked('甲')).toBe(true)
  expect(asksBoss.scheduler.unfinished('甲')).toBe(true)
})

it('点关闭时重新问过：忙闲变了或卡住件数变了，就换成最新的确认框', () => {
  const idle = { 状态: '空闲' as const, 名字: '甲 · 2', 本人: '甲' }
  const busy = { 状态: '在干活' as const, 名字: '甲 · 2', 本人: '甲' }
  const waiting = { 状态: '等你回答' as const, 名字: '甲 · 2', 本人: '甲' }
  expect(closeQuestionChanged(idle, idle)).toBe(false)
  expect(closeQuestionChanged({ ...idle, 卡住: 1 }, idle)).toBe(true)
  expect(closeQuestionChanged(busy, idle)).toBe(true)
  expect(closeQuestionChanged(busy, busy)).toBe(false)
  expect(closeQuestionChanged({ ...busy, 卡住: 1 }, busy)).toBe(true)
  expect(closeQuestionChanged(waiting, busy)).toBe(true)
})