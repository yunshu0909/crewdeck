import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TaskScheduler, TaskTarget } from '../../src/main/tasks/scheduler'
import { dispatchInstructions } from '../../src/main/tasks/instructions'
import { readTray } from '../../src/main/tasks/progress'
import { until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// #70：员工能给某件活投一句进度；做完的活靠员工投「已交代」稿收起，不再从话里猜事名

type Run = { request: { uuid: string; instructions: string }; end: (r: unknown) => void }

async function setup() {
  const { root } = tempPlace()
  const target: TaskTarget = { employee: '甲', dir: writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' })), brain: 'claude' }
  const runs: Run[] = []
  const runner = {
    run: vi.fn((request: Run['request']) => new Promise((end) => runs.push({ request, end }))),
    stop: vi.fn(),
    ready: () => true
  }
  const wake = vi.fn()
  const mark = vi.fn()
  const module = await import('../../src/main/tasks/scheduler')
  const scheduler = new module.TaskScheduler(runner as never, { wake, mark })
  return { target, scheduler, runs, wake, mark, runner }
}

/** 不设名额后派出就开跑：要一件留在排队里，先让接头暂时不接活（模拟还没开工）。 */
function hold(runner: { ready: () => boolean }) {
  runner.ready = () => false
}

function post(target: TaskTarget, name: string, input: unknown) {
  const dir = path.join(target.dir, '活', '投稿')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, name), JSON.stringify(input))
}

/** 一轮：开轮、看台账、投稿、正常收轮。员工这一轮说了什么不再影响判交代。 */
function turn(scheduler: TaskScheduler, target: TaskTarget, drafts: unknown[], origin: 'user' | 'internal' = 'user') {
  const t = scheduler.begin(target, origin)!
  if (origin === 'user') scheduler.sent(t)
  const context = scheduler.context(t)
  drafts.forEach((input, i) => post(target, `${i}.json`, input))
  scheduler.finish(t, { normal: true, spoken: true } as never)
  return context
}

const ledger = (target: TaskTarget) => JSON.parse(fs.readFileSync(path.join(target.dir, '活', '台账.json'), 'utf8'))
const tray = (target: TaskTarget) => readTray(target.dir, 'claude')
const one = (target: TaskTarget, n = 1) => tray(target).任务.find((t) => t.编号 === n)

function endRun(run: Run, verdict: string, text: string) {
  const file = run.request.instructions.match(/结案文件：(.+)$/m)![1]!
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ 版本: 1, 结案: verdict, 内容: text }))
  run.end({ normal: true, session: { brain: 'claude', id: '会话-' + run.request.uuid }, outcome: { 结果: '做完了' }, text, exited: true, released: Promise.resolve() })
}

function helperLog(target: TaskTarget, uuid: string, entries: Array<Record<string, unknown>>) {
  const d = path.join(target.dir, '活', uuid, '对话')
  fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(d, '0001.jsonl'), entries.map((e, i) => JSON.stringify({ 序号: i + 1, 类: '员工', 内容: '', ...e })).join('\n') + '\n')
}

async function doneTask(target: TaskTarget, scheduler: TaskScheduler, runs: Run[], 标题 = '修导出') {
  turn(scheduler, target, [{ 版本: 1, 操作: '派出', 标题, 交代: '做', 方式: '只读' }])
  await until(() => runs.length === 1)
  endRun(runs[0]!, '做完', '导出修好了')
  await until(() => ledger(target).活[0].状态 === '做完')
}

describe('#70 员工投进度、明确标已交代', () => {
  beforeEach(() => vi.stubEnv('CREWDECK_TASKS', '1'))
  afterEach(() => vi.unstubAllEnvs())

  it('T1 员工投「进度」稿：记进台账、托盘显示；帮手之后再报，按时间取最新', async () => {
    const { target, scheduler, runs } = await setup()
    turn(scheduler, target, [{ 版本: 1, 操作: '派出', 标题: '修导出', 交代: '做', 方式: '会改' }])
    await until(() => runs.length === 1)
    turn(scheduler, target, [{ 版本: 1, 操作: '进度', 编号: 1, 内容: '在跑全套测试' }], 'internal')
    expect(ledger(target).活[0].进度记录.map((r: { 一句: string }) => r.一句)).toEqual(['在跑全套测试'])
    expect(ledger(target).内部已接).toBe(0)
    expect(one(target)!.进度).toBe('在跑全套测试')
    const later = new Date(Date.now() + 60_000).toISOString()
    helperLog(target, runs[0]!.request.uuid, [{ 时间: later, 内容: '进度：等审代码' }])
    expect(one(target)!.进度).toBe('等审代码')
  })

  it('T2 帮手、员工都没报进度，只跑过命令：写大白话，不露命令', async () => {
    const { target, scheduler, runs } = await setup()
    turn(scheduler, target, [{ 版本: 1, 操作: '派出', 标题: '修导出', 交代: '做', 方式: '会改' }])
    await until(() => runs.length === 1)
    helperLog(target, runs[0]!.request.uuid, [
      { 时间: new Date().toISOString(), 类: '过程', 内容: { 种类: '命令', 标题: 'npx vitest run tests/unit/some-very-long-name.test.ts --reporter=verbose' } }
    ])
    const row = one(target)!
    expect(row.进度).toBe('在干活（没报进度）')
    expect(row.进度).not.toContain('vitest')
  })

  it('T3 「进度」稿投给撤掉的活被退回', async () => {
    const { target, scheduler, runs, wake, runner } = await setup()
    turn(scheduler, target, [{ 版本: 1, 操作: '派出', 标题: '一号', 交代: '做', 方式: '会改', 目录: '/tmp/甲一号' }])
    await until(() => runs.length === 1)
    hold(runner)
    turn(scheduler, target, [{ 版本: 1, 操作: '派出', 标题: '二号', 交代: '做', 方式: '会改', 目录: '/tmp/甲一号' }])
    turn(scheduler, target, [{ 版本: 1, 操作: '撤掉', 编号: 2 }])
    expect(ledger(target).活[1].状态).toBe('不做了')
    wake.mockClear()
    const context = turn(scheduler, target, [{ 版本: 1, 操作: '进度', 编号: 2, 内容: '在看' }], 'internal')
    expect(context).toBeDefined()
    expect(ledger(target).活[1].进度记录).toBeUndefined()
    const next = scheduler.begin(target, 'internal')!
    expect(scheduler.context(next)).toContain('二号')
  })

  it('T4 内部轮汇报并投「已交代」：老板下一次发话前还在托盘，发话后收起', async () => {
    const { target, scheduler, runs } = await setup()
    await doneTask(target, scheduler, runs)
    expect(turn(scheduler, target, [{ 版本: 1, 操作: '已交代', 编号: 1 }], 'internal')).toContain('还没向老板交代')
    expect(ledger(target).活[0].未交代).toBeUndefined()
    expect(ledger(target).活[0].交代于).toBeTruthy()
    expect(one(target)?.状态).toBe('做完')
    await new Promise((r) => setTimeout(r, 5))
    scheduler.sent(scheduler.begin(target, 'user')!)
    expect(one(target)).toBeUndefined()
  })

  it('T5 老板发话那一轮没投标记：不算交代、再叫员工一次（不看话里提没提事名）', async () => {
    const { target, scheduler, runs, wake } = await setup()
    await doneTask(target, scheduler, runs)
    wake.mockClear()
    const t = scheduler.begin(target, 'user')!
    scheduler.sent(t)
    scheduler.context(t)
    scheduler.finish(t, { normal: true, spoken: true, said: '修导出做完了，验收页给你了', saidAt: new Date().toISOString() } as never)
    expect(ledger(target).活[0].未交代).toBe(true)
    expect(ledger(target).活[0].交代于).toBeUndefined()
    expect(wake).toHaveBeenCalled()
  })

  it('T6 老板发话那一轮投了标记、话里没提事名：算交代，不再叫员工', async () => {
    const { target, scheduler, runs, wake } = await setup()
    await doneTask(target, scheduler, runs)
    wake.mockClear()
    turn(scheduler, target, [{ 版本: 1, 操作: '已交代', 编号: 1 }])
    expect(ledger(target).活[0].未交代).toBeUndefined()
    expect(ledger(target).活[0].交代于).toBeTruthy()
    expect(wake).not.toHaveBeenCalled()
  })

  it('T7 内部轮没投标记：兜底算交代，老板下一次发话收起，不永远挂着', async () => {
    const { target, scheduler, runs } = await setup()
    await doneTask(target, scheduler, runs)
    const t = scheduler.begin(target, 'internal')!
    scheduler.context(t)
    scheduler.finish(t, { normal: true, spoken: false } as never)
    expect(ledger(target).活[0].未交代).toBeUndefined()
    expect(ledger(target).活[0].交代于).toBeTruthy()
    expect(one(target)?.状态).toBe('做完')
    await new Promise((r) => setTimeout(r, 5))
    scheduler.sent(scheduler.begin(target, 'user')!)
    expect(one(target)).toBeUndefined()
  })

  it('T8 「已交代」投给还在做的活退回；同一轮先撤掉再标已交代不报错', async () => {
    const { target, scheduler, runs, wake, mark, runner } = await setup()
    turn(scheduler, target, [{ 版本: 1, 操作: '派出', 标题: '一号', 交代: '做', 方式: '会改', 目录: '/tmp/乙一号' }])
    await until(() => runs.length === 1)
    hold(runner)
    turn(scheduler, target, [{ 版本: 1, 操作: '派出', 标题: '二号', 交代: '做', 方式: '会改', 目录: '/tmp/乙一号' }])
    wake.mockClear()
    turn(scheduler, target, [{ 版本: 1, 操作: '已交代', 编号: 1 }], 'internal')
    const next = scheduler.begin(target, 'internal')!
    expect(scheduler.context(next)).toContain('还没结束')
    scheduler.finish(next, { normal: true, spoken: true } as never)
    // 文件名「0」是已交代、「1」是撤掉：照样先撤后标
    wake.mockClear()
    mark.mockClear()
    turn(scheduler, target, [{ 版本: 1, 操作: '已交代', 编号: 2 }, { 版本: 1, 操作: '撤掉', 编号: 2 }])
    expect(ledger(target).活[1].状态).toBe('不做了')
    expect(ledger(target).活[1].未交代).toBeUndefined()
    expect(mark).not.toHaveBeenCalled()
  })

  it('T9 给员工的说明写了「进度」「已交代」两种稿和什么时候投', () => {
    const text = dispatchInstructions(tempPlace().root, 'claude')
    expect(text).toContain('"操作":"进度"')
    expect(text).toContain('"操作":"已交代"')
    expect(text).toMatch(/汇报.*同一轮.*已交代/)
  })
})

describe('#70 计划审核补的几种情况', () => {
  beforeEach(() => vi.stubEnv('CREWDECK_TASKS', '1'))
  afterEach(() => vi.unstubAllEnvs())

  it('进度稿里的钥匙和员工的保密值都打码后才进台账', async () => {
    const { root } = tempPlace()
    const target: TaskTarget = { employee: '甲', dir: writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' })), brain: 'claude' }
    const runs: Run[] = []
    const runner = { run: vi.fn((request: Run['request']) => new Promise((end) => runs.push({ request, end }))), stop: vi.fn(), ready: () => true }
    const module = await import('../../src/main/tasks/scheduler')
    const scheduler = new module.TaskScheduler(runner as never, { wake: vi.fn(), mark: vi.fn(), scrub: (_e, text) => text.replaceAll('甲的暗号', '〔已打码〕') })
    turn(scheduler, target, [{ 版本: 1, 操作: '派出', 标题: '修导出', 交代: '做', 方式: '会改' }])
    await until(() => runs.length === 1)
    turn(scheduler, target, [{ 版本: 1, 操作: '进度', 编号: 1, 内容: '核对 sk-ant-abcdefghijklmnop 和甲的暗号' }], 'internal')
    const raw = fs.readFileSync(path.join(target.dir, '活', '台账.json'), 'utf8')
    expect(raw).not.toContain('sk-ant-abcdefghijklmnop')
    expect(raw).not.toContain('甲的暗号')
    expect(one(target)!.进度).toContain('已打码')
  })

  it('收起后再投一次「已交代」：保留原时间，不冒回托盘', async () => {
    const { target, scheduler, runs } = await setup()
    await doneTask(target, scheduler, runs)
    turn(scheduler, target, [{ 版本: 1, 操作: '已交代', 编号: 1 }], 'internal')
    const first = ledger(target).活[0].交代于
    await new Promise((r) => setTimeout(r, 5))
    scheduler.sent(scheduler.begin(target, 'user')!)
    expect(one(target)).toBeUndefined()
    await new Promise((r) => setTimeout(r, 5))
    turn(scheduler, target, [{ 版本: 1, 操作: '已交代', 编号: 1 }], 'internal')
    expect(ledger(target).活[0].交代于).toBe(first)
    expect(one(target)).toBeUndefined()
  })

  it('在做的活同一轮撤掉并标已交代：帮手停下后不再叫员工汇报一遍', async () => {
    const { target, scheduler, runs, wake } = await setup()
    turn(scheduler, target, [{ 版本: 1, 操作: '派出', 标题: '修导出', 交代: '做', 方式: '会改' }])
    await until(() => runs.length === 1)
    wake.mockClear()
    turn(scheduler, target, [{ 版本: 1, 操作: '已交代', 编号: 1 }, { 版本: 1, 操作: '撤掉', 编号: 1 }])
    expect(ledger(target).活[0].停止).toBe(true)
    runs[0]!.end({ normal: false, outcome: { 结果: '出错停住', 一句: '停了' }, text: '', exited: true, released: Promise.resolve() })
    await until(() => ledger(target).活[0].状态 === '不做了')
    expect(ledger(target).活[0].未交代).toBeUndefined()
    expect(wake).not.toHaveBeenCalled()
  })

  it('卡住的活同一轮先「接着说」再标已交代（文件名顺序）：都收下，新一轮不带旧标记', async () => {
    const { target, scheduler, runs, mark } = await setup()
    turn(scheduler, target, [{ 版本: 1, 操作: '派出', 标题: '修导出', 交代: '做', 方式: '会改' }])
    await until(() => runs.length === 1)
    endRun(runs[0]!, '卡住', '缺口令')
    await until(() => ledger(target).活[0].状态 === '卡住')
    turn(scheduler, target, [{ 版本: 1, 操作: '接着说', 编号: 1, 内容: '口令在设置里' }, { 版本: 1, 操作: '已交代', 编号: 1 }], 'internal')
    await until(() => runs.length === 2)
    const row = ledger(target).活[0]
    expect(row.状态).toBe('在做')
    expect(row.未交代).toBeUndefined()
    expect(row.交代于).toBeUndefined()
    const next = scheduler.begin(target, 'internal')!
    expect(scheduler.context(next)).not.toContain('没标成已交代')
    expect(mark).not.toHaveBeenCalled()
  })

  it('老板连发两句、员工都没投标记：每次都再叫员工，不会因为看过一次就不叫了', async () => {
    const { target, scheduler, runs, wake } = await setup()
    await doneTask(target, scheduler, runs)
    for (let i = 0; i < 2; i++) {
      wake.mockClear()
      turn(scheduler, target, [])
      expect(wake).toHaveBeenCalled()
      expect(ledger(target).活[0].未交代).toBe(true)
    }
  })
})

describe('#70 代码审核补的几种情况', () => {
  beforeEach(() => vi.stubEnv('CREWDECK_TASKS', '1'))
  afterEach(() => vi.unstubAllEnvs())

  it('一轮撤五件、每件都标已交代：五件都撤掉', async () => {
    const { target, scheduler, runs, runner } = await setup()
    const job = (i: number) => ({ 版本: 1, 操作: '派出', 标题: `活${i + 1}`, 交代: '做', 方式: '会改', 目录: '/tmp/丙同一处' })
    turn(scheduler, target, [job(0)])
    await until(() => runs.length === 1)
    hold(runner)
    turn(scheduler, target, [1, 2, 3, 4].map(job))
    const t = scheduler.begin(target, 'user')!
    scheduler.sent(t)
    scheduler.context(t)
    for (let n = 1; n <= 5; n++) {
      post(target, `交代-${n}.json`, { 版本: 1, 操作: '已交代', 编号: n })
      post(target, `撤掉-${n}.json`, { 版本: 1, 操作: '撤掉', 编号: n })
    }
    scheduler.finish(t, { normal: true })
    const rows = ledger(target).活 as Array<{ 状态: string; 停止?: boolean }>
    expect(rows[0]!.停止).toBe(true)
    expect(rows.slice(1).map((r) => r.状态)).toEqual(['不做了', '不做了', '不做了', '不做了'])
  })

  it('撤掉并标已交代、但接头没确认退出：照样叫员工去说', async () => {
    const { target, scheduler, runs, wake } = await setup()
    turn(scheduler, target, [{ 版本: 1, 操作: '派出', 标题: '修导出', 交代: '做', 方式: '会改' }])
    await until(() => runs.length === 1)
    turn(scheduler, target, [{ 版本: 1, 操作: '已交代', 编号: 1 }, { 版本: 1, 操作: '撤掉', 编号: 1 }])
    wake.mockClear()
    runs[0]!.end({ normal: false, outcome: { 结果: '出错停住', 一句: '停了' }, text: '', exited: false, released: Promise.resolve() })
    await until(() => ledger(target).活[0].状态 === '不做了')
    expect(ledger(target).活[0].未交代).toBe(true)
    expect(wake).toHaveBeenCalled()
  })

  it('升级前已经收起的旧活补投「已交代」：不冒回托盘', async () => {
    const { target, scheduler, runs } = await setup()
    await doneTask(target, scheduler, runs)
    // 旧账样子：没有交代于，也不挂还没交代
    const file = path.join(target.dir, '活', '台账.json')
    const book = ledger(target)
    delete book.活[0].未交代
    delete book.活[0].交代于
    book.活[0].已交给 = book.活[0].子轮
    fs.writeFileSync(file, JSON.stringify(book))
    const fresh = await setup()
    const again = { ...target }
    await new Promise((r) => setTimeout(r, 5))
    fresh.scheduler.sent(fresh.scheduler.begin(again, 'user')!)
    expect(one(target)).toBeUndefined()
    turn(fresh.scheduler, again, [{ 版本: 1, 操作: '已交代', 编号: 1 }], 'internal')
    expect(ledger(target).活[0].交代于).toBeUndefined()
    expect(one(target)).toBeUndefined()
  })

  it('撤单已受理、帮手还没停下：不再记新进度', async () => {
    const { target, scheduler, runs } = await setup()
    turn(scheduler, target, [{ 版本: 1, 操作: '派出', 标题: '修导出', 交代: '做', 方式: '会改' }])
    await until(() => runs.length === 1)
    turn(scheduler, target, [{ 版本: 1, 操作: '撤掉', 编号: 1 }, { 版本: 1, 操作: '进度', 编号: 1, 内容: '在跑全套测试' }])
    expect(ledger(target).活[0].停止).toBe(true)
    expect(ledger(target).活[0].进度记录).toBeUndefined()
  })
})

it('一轮撤八件、再给十七件报进度：记号再多也不挤掉撤单', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { target, scheduler, runs, runner } = await setup()
  const job = (n: number) => ({ 版本: 1, 操作: '派出', 标题: `活${n}`, 交代: '做', 方式: '会改', 目录: '/tmp/丁同一处' })
  turn(scheduler, target, [job(1)])
  await until(() => runs.length === 1)
  hold(runner)
  for (let from = 2; from <= 25; from += 5) {
    turn(scheduler, target, Array.from({ length: Math.min(5, 26 - from) }, (_, i) => job(from + i)))
  }
  expect(ledger(target).活).toHaveLength(25)
  const t = scheduler.begin(target, 'user')!
  scheduler.sent(t)
  scheduler.context(t)
  for (let n = 1; n <= 25; n++) {
    const tag = String(n).padStart(2, '0')
    if (n <= 8) post(target, `a-交代-${tag}.json`, { 版本: 1, 操作: '已交代', 编号: n })
    else post(target, `a-进度-${tag}.json`, { 版本: 1, 操作: '进度', 编号: n, 内容: `第${n}件在排队` })
  }
  for (let n = 1; n <= 8; n++) post(target, `z-撤掉-${n}.json`, { 版本: 1, 操作: '撤掉', 编号: n })
  scheduler.finish(t, { normal: true })
  const rows = ledger(target).活 as Array<{ 状态: string; 停止?: boolean }>
  expect(rows[0]!.停止).toBe(true)
  expect(rows.slice(1, 8).map((r) => r.状态)).toEqual(Array(7).fill('不做了'))
  expect(rows[8]!.状态).toBe('排队')
  vi.unstubAllEnvs()
})

describe('#70 体检补的几种情况', () => {
  beforeEach(() => vi.stubEnv('CREWDECK_TASKS', '1'))
  afterEach(() => vi.unstubAllEnvs())

  it('补报轮还没跑成就重开：启动时照样叫员工补报', async () => {
    const { target, scheduler, runs } = await setup()
    await doneTask(target, scheduler, runs)
    turn(scheduler, target, [])
    expect(ledger(target).活[0].未交代).toBe(true)
    const fresh = await setup()
    fresh.scheduler.recover([target])
    expect(fresh.wake).toHaveBeenCalled()
  })

  it('同轮撤掉和进度、进度的文件名排在前面：也不记进度', async () => {
    const { target, scheduler, runs } = await setup()
    turn(scheduler, target, [{ 版本: 1, 操作: '派出', 标题: '修导出', 交代: '做', 方式: '会改' }])
    await until(() => runs.length === 1)
    turn(scheduler, target, [{ 版本: 1, 操作: '进度', 编号: 1, 内容: '在跑全套测试' }, { 版本: 1, 操作: '撤掉', 编号: 1 }])
    expect(ledger(target).活[0].停止).toBe(true)
    expect(ledger(target).活[0].进度记录).toBeUndefined()
  })
})
