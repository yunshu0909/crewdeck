/// <reference types="vite/client" />
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { TaskRequest, TaskRunResult } from '../../src/main/tasks/runner'
import type { TaskTarget } from '../../src/main/tasks/scheduler'
import { until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

const schedulers = import.meta.glob<typeof import('../../src/main/tasks/scheduler')>('../../src/main/tasks/scheduler.ts')
const enabledMods = import.meta.glob<typeof import('../../src/main/tasks/enabled')>('../../src/main/tasks/enabled.ts')
const silenceMods = import.meta.glob<Record<string, unknown>>('../../src/main/tasks/silence.ts')

afterEach(() => vi.unstubAllEnvs())

const dirOf = (name: string) => fs.mkdtempSync(path.join(os.tmpdir(), `crewdeck-beta-${name}-`))

async function setup() {
  const { root } = tempPlace()
  const target: TaskTarget = { employee: '甲', dir: writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' })), brain: 'claude' }
  const runs: Array<{ request: TaskRequest; end: (r: TaskRunResult) => void }> = []
  const runner = {
    run: vi.fn((request: TaskRequest) => new Promise<TaskRunResult>((end) => runs.push({ request, end }))),
    stop: vi.fn(),
    ready: () => true
  }
  const module = await schedulers['../../src/main/tasks/scheduler.ts']!()
  const scheduler = new module.TaskScheduler(runner, { wake: vi.fn(), mark: vi.fn() })
  return { target, runs, scheduler }
}

function submit(scheduler: Awaited<ReturnType<typeof setup>>['scheduler'], target: TaskTarget, drafts: unknown[]) {
  const turn = scheduler.begin(target, 'user')!
  scheduler.sent(turn)
  const dir = path.join(target.dir, '活', '投稿')
  fs.mkdirSync(dir, { recursive: true })
  drafts.forEach((d, i) => fs.writeFileSync(path.join(dir, `${i}.json`), JSON.stringify(d)))
  return scheduler.finish(turn, { normal: true, spoken: false })
}

const book = (target: TaskTarget) => JSON.parse(fs.readFileSync(path.join(target.dir, '活', '台账.json'), 'utf8')).活

it('beta 默认打开，三家大脑都支持；CREWDECK_TASKS=0 才关', async () => {
  const { tasksEnabled } = await enabledMods['../../src/main/tasks/enabled.ts']!()
  vi.stubEnv('CREWDECK_TASKS', undefined)
  for (const brain of ['claude', 'codex', 'dsh'] as const) expect(tasksEnabled(brain)).toBe(true)
  expect(tasksEnabled('zcode' as never)).toBe(false)
  vi.stubEnv('CREWDECK_TASKS', '0')
  expect(tasksEnabled('claude')).toBe(false)
})

it('静默词带标点、空白也认得，进度行不进主对话', async () => {
  const mod = await silenceMods['../../src/main/tasks/silence.ts']?.()
  const isSilence = mod?.isSilence as ((line: string) => boolean) | undefined
  const publicText = mod?.publicText as ((text: string) => string) | undefined
  expect(isSilence?.('无需打扰。')).toBe(true)
  expect(isSilence?.('  无需打扰！ ')).toBe(true)
  expect(isSilence?.('「无需打扰」')).toBe(true)
  expect(isSilence?.('无需打扰，导出还在改')).toBe(false)
  const silentText = (t: string) => (publicText as unknown as (t: string, s: boolean) => string)?.(t, true)
  expect(silentText('无需打扰。\n进度：读完了\n导出修好了')).toBe('导出修好了')
  expect(silentText('无需打扰。\n\n进度：读完了')).toBe('')
  // 没说静默词时，整段写成「进度：」的就是汇报，前缀拿掉照样给老板看
  expect(publicText?.('进度：查颜色做完了，是海蓝。')).toBe('查颜色做完了，是海蓝。')
})

it('会改的活按目录排队：不同项目同时做，同一项目一次一件，子活在那个目录里做', async () => {
  const { target, runs, scheduler } = await setup()
  const a = dirOf('甲项目')
  const b = dirOf('乙项目')
  const change = (title: string, dir: string) => ({ 版本: 1, 操作: '派出', 标题: title, 交代: '改', 方式: '会改', 目录: dir })
  submit(scheduler, target, [change('改甲一', a), change('改甲二', a), change('改乙', b)])
  await until(() => runs.length === 2)
  expect(runs.map((r) => r.request.prompt.length > 0)).toEqual([true, true])
  expect(runs.map((r) => r.request.cwd)).toEqual([a, b])
  expect(book(target).map((t: { 标题: string; 状态: string }) => `${t.标题}:${t.状态}`))
    .toEqual(['改甲一:在做', '改甲二:排队', '改乙:在做'])
})

it('侧栏计数只算排队和在做，并给出在做的事名', async () => {
  const { target, runs, scheduler } = await setup()
  const read = (title: string) => ({ 版本: 1, 操作: '派出', 标题: title, 交代: '查', 方式: '只读' })
  submit(scheduler, target, [read('查导出'), read('查搜索'), read('查退款')])
  await until(() => runs.length === 2)
  const summary = (scheduler as unknown as { summary?: (id: string) => { 件数: number; 在做: string[] } }).summary
  expect(summary?.call(scheduler, '甲')).toEqual({ 件数: 3, 在做: ['查导出', '查搜索'] })
})

it('原会话接不上时自动新开一次，还算同一件事；没有会话也能接着说', async () => {
  const { target, runs, scheduler } = await setup()
  submit(scheduler, target, [{ 版本: 1, 操作: '派出', 标题: '查导出', 交代: '查导出少一页', 方式: '只读' }])
  await until(() => runs.length === 1)
  runs[0]!.end({ normal: true, outcome: { 结果: '做完了' }, text: '还在等', exited: true, released: Promise.resolve() })
  await until(() => book(target)[0].状态 === '做完')
  submit(scheduler, target, [{ 版本: 1, 操作: '接着说', 编号: 1, 内容: '没给结果，接着做完' }])
  await until(() => runs.length === 2)
  expect(runs[1]!.request.resume).toBeUndefined()
  expect(runs[1]!.request.prompt).toContain('查导出少一页')
  runs[1]!.end({ normal: true, session: { brain: 'claude', id: '新会话' }, outcome: { 结果: '做完了' }, text: '少一页是分页边界', exited: true, released: Promise.resolve() })
  await until(() => book(target)[0].状态 === '做完' && book(target)[0].会话?.id === '新会话')
  submit(scheduler, target, [{ 版本: 1, 操作: '接着说', 编号: 1, 内容: '再看看第二页' }])
  await until(() => runs.length === 3)
  expect(runs[2]!.request.resume?.id).toBe('新会话')
  runs[2]!.end({
    normal: false, outcome: { 结果: '出错停住', 一句: '原来的会话接不上了' }, text: '', exited: true, released: Promise.resolve()
  })
  await until(() => runs.length === 4)
  expect(runs[3]!.request.resume).toBeUndefined()
  expect(runs[3]!.request.prompt).toContain('查导出少一页')
  expect(runs[3]!.request.prompt).toContain('再看看第二页')
  expect(book(target)).toHaveLength(1)
})

it('员工按事名交代过就不再催', async () => {
  const { target, runs, scheduler } = await setup()
  submit(scheduler, target, [{ 版本: 1, 操作: '派出', 标题: '查导出', 交代: '查', 方式: '只读' }])
  await until(() => runs.length === 1)
  runs[0]!.end({ normal: true, session: { brain: 'claude', id: 's' }, outcome: { 结果: '做完了' }, text: '找到了', exited: true, released: Promise.resolve() })
  await until(() => book(target)[0].状态 === '做完')
  const turn = scheduler.begin(target, 'user')!
  scheduler.sent(turn)
  scheduler.context(turn)
  scheduler.finish(turn, { normal: true, spoken: true, reported: new Set(), said: '查导出做完了：少一页是分页边界' } as never)
  expect(book(target)[0].未交代).toBeUndefined()
})

it('同一个项目写没写目录、带不带尾斜杠、走不走链接，都算同一处，会改的活一次一件', async () => {
  const { target, runs, scheduler } = await setup()
  const real = dirOf('同一项目')
  const link = real + '-链接'
  fs.symlinkSync(real, link)
  const withWork = { ...target, work: real }
  const change = (title: string, dir?: string) => ({ 版本: 1, 操作: '派出', 标题: title, 交代: '改', 方式: '会改', ...(dir ? { 目录: dir } : {}) })
  submit(scheduler, withWork, [change('写了目录', real), change('没写目录'), change('尾斜杠', real + '/'), change('走链接', link)])
  await until(() => runs.length === 1)
  await new Promise((r) => setTimeout(r, 100))
  expect(runs).toHaveLength(1)
})

it('提到事名就算交代（结案已写做完没，不再猜正文）；简称也认，别的事名里也有的字不算', async () => {
  const mod = await schedulers['../../src/main/tasks/scheduler.ts']!()
  const reportedIn = (mod as unknown as { reportedIn: (said: string, title: string, others: string[]) => boolean }).reportedIn
  expect(reportedIn('查导出这件我回头看。查搜索还没空汇报', '查导出', ['查搜索'])).toBe(true)
  expect(reportedIn('查颜色那件看完了：是海蓝', '查颜色.txt写的是什么颜色', ['查数字.txt写的是几'])).toBe(true)
  expect(reportedIn('查颜色那件看完了：是海蓝', '查数字.txt写的是几', ['查颜色.txt写的是什么颜色'])).toBe(false)
})

it('路径大小写不同但是同一个目录，也算同一处', async () => {
  const { target, runs, scheduler } = await setup()
  const real = path.join(dirOf('大小写'), 'Project')
  fs.mkdirSync(real)
  const lower = path.join(path.dirname(real), 'project')
  if (!fs.existsSync(lower)) return // 区分大小写的磁盘上没有这个问题
  const change = (title: string, dir?: string) => ({ 版本: 1, 操作: '派出', 标题: title, 交代: '改', 方式: '会改', ...(dir ? { 目录: dir } : {}) })
  submit(scheduler, { ...target, work: real }, [change('默认目录'), change('小写路径', lower)])
  await until(() => runs.length === 1)
  await new Promise((r) => setTimeout(r, 100))
  expect(runs).toHaveLength(1)
})

it('项目根目录和它的子目录也算同一处', async () => {
  const { target, runs, scheduler } = await setup()
  const root = dirOf('根和子')
  fs.mkdirSync(path.join(root, 'src', 'ui'), { recursive: true })
  const change = (title: string, dir: string) => ({ 版本: 1, 操作: '派出', 标题: title, 交代: '改', 方式: '会改', 目录: dir })
  submit(scheduler, target, [change('改根目录', root), change('改子目录', path.join(root, 'src', 'ui'))])
  await until(() => runs.length === 1)
  await new Promise((r) => setTimeout(r, 100))
  expect(runs).toHaveLength(1)
})
