/// <reference types="vite/client" />
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { instructionSections, changedInstructionNotice, fingerprintsOfSections } from '../../src/main/brains/instructions'
import type { TaskRequest, TaskRunResult } from '../../src/main/tasks/runner'
import type { TaskScheduler, TaskTarget, TaskTurn } from '../../src/main/tasks/scheduler'
import { until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

const modules = import.meta.glob<typeof import('../../src/main/tasks/scheduler')>('../../src/main/tasks/scheduler.ts')
const load = () => modules['../../src/main/tasks/scheduler.ts']?.()

afterEach(() => vi.unstubAllEnvs())

const draft = (title: string, mode = '只读') => ({ 版本: 1, 操作: '派出', 标题: title, 交代: '查此文件', 方式: mode })
const next = (id: number, text: string) => ({ 版本: 1, 操作: '接着说', 编号: id, 内容: text })
const cancel = (id: number) => ({ 版本: 1, 操作: '撤掉', 编号: id })

async function setup() {
  const { root } = tempPlace()
  const fixture = (employee: string): TaskTarget => ({
    employee, dir: writeEmployee(root, employee, goodConfig({ 主脑: 'claude' })), brain: 'claude'
  })
  const a = fixture('甲')
  const b = fixture('乙')
  const runs: Array<{ request: TaskRequest; end: (r: TaskRunResult) => void }> = []
  const runner = {
    run: vi.fn((request: TaskRequest) => new Promise<TaskRunResult>((end) => runs.push({ request, end }))),
    stop: vi.fn(),
    ready: () => true
  }
  const wake = vi.fn()
  const mark = vi.fn()
  const hooks = { wake, mark }
  const module = await load()
  const scheduler = module && new module.TaskScheduler(runner, hooks)
  return { root, a, b, runs, runner, wake, mark, module, scheduler }
}

function post(target: TaskTarget, name: string, input: unknown) {
  const dir = path.join(target.dir, '活', '投稿')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, name), JSON.stringify(input))
}

function submit(scheduler: TaskScheduler, target: TaskTarget, drafts: unknown[], origin: 'user' | 'internal' | 'routine' = 'user') {
  const turn = scheduler.begin(target, origin)!
  if (origin === 'user') scheduler.sent(turn)
  drafts.forEach((input, i) => post(target, i + '.json', input))
  return scheduler.finish(turn, { normal: true })
}

function ledger(target: TaskTarget) {
  const file = path.join(target.dir, '活', '台账.json')
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).活 : []
}

const end = (run: { request: TaskRequest; end: (r: TaskRunResult) => void },
  verdict: string | undefined, text: string, released = Promise.resolve()) => {
  if (verdict) fs.writeFileSync(path.join(run.request.instructions.match(/结案文件：(.+)$/m)![1]!), JSON.stringify({ 版本: 1, 结案: verdict, 内容: text }))
  run.end({
    normal: true, session: { brain: 'claude', id: '会话-' + run.request.uuid },
    outcome: { 结果: '做完了' }, text, exited: true, released
  })
}

const normal = { normal: true }

it('关闭开关时不碰投稿或台账、不叫醒，说明切回普通版有撤回提示', async () => {
  const { a, scheduler, runner, wake } = await setup()
  vi.stubEnv('CREWDECK_TASKS', '0')
  post(a, '已有.json', draft('已有'))
  expect(scheduler?.begin(a, 'user')).toBeUndefined()
  scheduler?.recover([a])
  expect(runner.run).not.toHaveBeenCalled()
  expect(wake).not.toHaveBeenCalled()
  expect(fs.existsSync(path.join(a.dir, '活', '投稿', '已有.json'))).toBe(true)
  expect(ledger(a)).toEqual([])
  const options = { 名字: '甲', 头衔: '', 我是谁: '你好', 文件夹: a.dir, 工作目录: a.dir, 方法: [], 记忆: [] }
  const ordinary = instructionSections(options)
  const enabled = instructionSections({ ...options, 派活: true } as typeof options)
  expect(enabled.find((s) => s.名 === '派活')?.文).toContain('无需打扰')
  expect(ordinary.find((s) => s.名 === '派活')).toBeUndefined()
  expect(changedInstructionNotice(fingerprintsOfSections(enabled), ordinary)).toContain('【派活】这一节已撤回')
})

it('仅接可信轮，旧稿清掉，同轮别名判重，后轮同内容新编号', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { a, scheduler } = await setup()
  post(a, '旧.json', draft('旧稿'))
  const first = scheduler?.begin(a, 'user') as TaskTurn
  expect(fs.existsSync(path.join(a.dir, '活', '投稿', '旧.json'))).toBe(false)
  post(a, '失败.json', draft('失败稿'))
  scheduler?.finish(first, { normal: false })
  expect(ledger(a)).toEqual([])
  if (!scheduler) return
  const second = scheduler.begin(a, 'user')!
  post(a, '1.json', draft('计划'))
  post(a, '2.json', draft(' 计划 '))
  expect(scheduler.finish(second, normal)).toBe(true)
  expect(scheduler.finish(second, normal)).toBe(false)
  submit(scheduler, a, [draft('计划')])
  expect(ledger(a).map((x: { 编号: number; 标题: string }) => [x.编号, x.标题])).toEqual([[1, '计划'], [2, '计划']])
})

it('不设名额：几个员工的活、同一员工的几件会改活一起开工；撤单的晚结案无效', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { a, b, scheduler, runner, runs } = await setup()
  expect(scheduler).toBeDefined()
  if (!scheduler) return
  submit(scheduler, a, [draft('甲写一', '会改'), draft('甲写二', '会改'), draft('甲读')])
  submit(scheduler, b, [draft('乙读'), draft('乙二')])
  await until(() => runs.length === 5)
  expect(runs.map((x) => x.request.employee)).toEqual(['甲', '甲', '甲', '乙', '乙'])
  expect(ledger(a).map((x: { 状态: string }) => x.状态)).toEqual(['在做', '在做', '在做'])
  expect(ledger(b).map((x: { 状态: string }) => x.状态)).toEqual(['在做', '在做'])
  submit(scheduler, a, [cancel(1)])
  expect(runner.stop).toHaveBeenCalledWith(runs[0]!.request.uuid)
  let release!: () => void
  end(runs[0]!, '做完', '迟来的成功', new Promise((resolve) => { release = resolve }))
  await until(() => ledger(a)[0]?.状态 === '不做了')
  release()
  end(runs[1]!, '做完', '甲写完了')
  end(runs[2]!, '做完', '甲读完了')
  end(runs[3]!, '做完', '乙读完了')
  end(runs[4]!, '做完', '乙二完了')
  await until(() => !scheduler.occupied('甲') && !scheduler.occupied('乙'))
  expect(runs).toHaveLength(5)
  expect(ledger(a)[0].状态).toBe('不做了')
})

it('记录仍卡住的接替关系，同轮先撤原卡也照样派出新活', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { a, runs, scheduler } = await setup()
  expect(scheduler).toBeDefined()
  if (!scheduler) return
  submit(scheduler, a, [draft('先核对导出')])
  await until(() => runs.length === 1)
  end(runs[0]!, '卡住', '原文件读不出')
  await until(() => ledger(a)[0]?.状态 === '卡住')

  submit(scheduler, a, [{ ...draft('接替核对导出'), 接替编号: 1 }])
  expect(ledger(a)[1].接替).toEqual({ 编号: 1, 子轮: 1 })

  submit(scheduler, a, [cancel(1), { ...draft('用另一份文件核对'), 接替编号: 1 }], 'internal')
  expect(ledger(a)[0].状态).toBe('不做了')
  expect(ledger(a)[2]).toMatchObject({ 标题: '用另一份文件核对' })
  expect(ledger(a)[2]).not.toHaveProperty('接替')
})

it('题面只交员工，原会话续做；失败、只开口没投标记都保留待交代，投了「已交代」才清除', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { a, runs, scheduler, wake } = await setup()
  expect(scheduler).toBeDefined()
  if (!scheduler) return
  submit(scheduler, a, [draft('一号')])
  await until(() => runs.length === 1)
  end(runs[0]!, '等员工回答', '选甲还是乙？')
  await until(() => wake.mock.calls.length === 1)
  const answering = scheduler.begin(a, 'internal')!
  expect(scheduler.context(answering)).toContain('选甲还是乙？')
  post(a, '回答.json', next(1, '选甲'))
  scheduler.finish(answering, normal)
  await until(() => runs.length === 2)
  expect(runs[1]!.request.resume?.id).toBe('会话-' + runs[0]!.request.uuid)
  expect(runs[1]!.request.prompt).toContain('选甲')
  end(runs[1]!, undefined, '甲已核对')
  await until(() => ledger(a)[0]?.状态 === '做完')
  const failed = scheduler.begin(a, 'internal')!
  expect(scheduler.context(failed)).toContain('还没向老板交代')
  scheduler.finish(failed, { normal: false })
  const report = scheduler.begin(a, 'user')!
  expect(scheduler.context(report)).toContain('甲已核对')
  // 老板发话那一轮：说了什么都不算交代，只看「已交代」稿；没投就再叫员工一次
  wake.mockClear()
  scheduler.finish(report, normal)
  expect(wake).toHaveBeenCalled()
  const again = scheduler.begin(a, 'user')!
  expect(scheduler.context(again)).toContain('还没向老板交代')
  post(a, '交代.json', { 版本: 1, 操作: '已交代', 编号: 1 })
  scheduler.finish(again, normal)
  expect(scheduler.context(scheduler.begin(a, 'user')!)).not.toContain('还没向老板交代')
})

it('内部轮写错稿只主动纠正一次，老板发话后重新给一次；好稿不论几件都收', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { a, scheduler, wake, mark } = await setup()
  expect(scheduler).toBeDefined()
  if (!scheduler) return
  const bad = { ...draft('坏稿'), 方式: '读写' }
  submit(scheduler, a, [...Array.from({ length: 8 }, (_, i) => draft('活' + i)), bad], 'internal')
  expect(ledger(a)).toHaveLength(8)
  expect(wake).toHaveBeenCalledTimes(1)
  scheduler.context(scheduler.begin(a, 'internal')!)
  submit(scheduler, a, [bad], 'internal')
  expect(mark).toHaveBeenCalledTimes(1)
  expect(wake).toHaveBeenCalledTimes(1)
  submit(scheduler, a, [])
  submit(scheduler, a, [bad], 'internal')
  expect(mark).toHaveBeenCalledTimes(1)
  expect(wake).toHaveBeenCalledTimes(2)
  expect(ledger(a)).toHaveLength(8)
})

it('重启把未结束的活标成被打断且不续跑，旧员工的异步回调不会写到新员工', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { root, a, b, scheduler, module, runner, runs, wake, mark } = await setup()
  expect(scheduler).toBeDefined()
  if (!module || !scheduler) return
  submit(scheduler, a, [draft('甲一', '会改'), draft('甲二', '会改')])
  submit(scheduler, b, [draft('乙一')])
  await until(() => runs.length === 3)
  end(runs.find((x) => x.request.employee === '乙')!, '等员工回答', '请决定下一项')
  await until(() => ledger(b)[0]?.状态 === '等员工回答' && scheduler.count('乙') === 0 && !scheduler.occupied('乙'))
  const recovered = new module.TaskScheduler(runner, { wake, mark })
  recovered.recover([a, b])
  expect(ledger(a).map((x: { 状态: string }) => x.状态)).toEqual(['被打断', '被打断'])
  expect(ledger(a).every((x: { 内容: string }) => x.内容.includes('被重启打断'))).toBe(true)
  expect(ledger(b)[0]).toMatchObject({
    状态: '被打断', 重启前: { 题面: '请决定下一项' }
  })
  expect(ledger(b)[0]!.未交代).toBeUndefined()
  const material = recovered.context(recovered.begin(b, 'user')!)
  expect(material).toContain('被打断')
  expect(material).toContain('被重启打断')
  expect(material).toContain('重启前的题面：请决定下一项')
  expect(runs).toHaveLength(3)
  fs.renameSync(a.dir, a.dir + '-旧')
  writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
  end(runs[0]!, undefined, '旧结果')
  await Promise.resolve()
  expect(ledger(a)).toEqual([])
})

it('拒绝链接、超大稿、格式错误的稿，仍接有效稿；一轮不设份数上限', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { root, a, scheduler, wake } = await setup()
  const turn = scheduler!.begin(a, 'user')!
  const outside = path.join(root, '外面.json')
  fs.writeFileSync(outside, JSON.stringify(draft('链接里的活')))
  fs.symlinkSync(outside, path.join(a.dir, '活', '投稿', '01-链接.json'))
  fs.linkSync(outside, path.join(a.dir, '活', '投稿', '02-硬链接.json'))
  post(a, '03-大稿.json', { ...draft('大稿'), 填充: 'x'.repeat(32768) })
  post(a, '04-坏版本.json', { ...draft('坏版本'), 版本: '1' })
  post(a, '05-标题太长.json', draft('超'.repeat(81)))
  post(a, '06-坏方式.json', draft('坏方式', '读写'))
  post(a, '07-有效.json', draft('有效'))
  post(a, '08-重复.json', draft('有效'))
  post(a, '09-第九份.json', draft('第九份'))
  scheduler!.finish(turn, normal)
  expect(ledger(a).map((x: { 标题: string }) => x.标题)).toEqual(['有效', '第九份'])
  expect(wake).toHaveBeenCalledTimes(1)
  const fix = scheduler!.begin(a, 'internal')!
  const material = scheduler!.context(fix)
  expect(material).toContain('稿件超过 32 KiB')
  expect(material).not.toContain('一轮最多')
  expect(material).toContain('「坏方式」没派出去')
  expect(material).not.toContain('链接里的活')
  expect(fs.readFileSync(outside, 'utf8')).toContain('链接里的活')
})

it('台账提交失败不会占编号、发送子活或假装接单，修好后可再投稿', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { a, runner, scheduler, mark } = await setup()
  const turn = scheduler!.begin(a, 'user')!
  const obstructed = path.join(a.dir, '活', '台账.json')
  fs.mkdirSync(obstructed)
  post(a, '1.json', draft('先试'))
  expect(scheduler!.finish(turn, normal)).toBe(false)
  expect(runner.run).not.toHaveBeenCalled()
  expect(mark).toHaveBeenCalledWith(a, expect.stringContaining('台账暂时存不下'))
  expect(fs.statSync(obstructed).isDirectory()).toBe(true)
  fs.rmdirSync(obstructed)
  expect(submit(scheduler!, a, [draft('重试')])).toBe(true)
  expect(ledger(a)[0]).toMatchObject({ 编号: 1, 标题: '重试' })
})

it('废弃失败轮，不让同编号的旧结果或旧稿越过新一轮', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { a, runs, scheduler, wake } = await setup()
  submit(scheduler!, a, [draft('题面')])
  await until(() => runs.length === 1)
  end(runs[0]!, '做完', '已确认的结果')
  await until(() => wake.mock.calls.length === 1)
  const fail = scheduler!.begin(a, 'internal')!
  expect(scheduler!.context(fail)).toContain('新通知')
  scheduler!.finish(fail, { normal: false })
  const nextTurn = scheduler!.begin(a, 'internal')!
  expect(scheduler!.context(nextTurn)).toContain('上次可能已给过你')
  post(a, '返工.json', next(1, '再核对一次'))
  scheduler!.finish(nextTurn, normal)
  await until(() => runs.length === 2)
  expect(scheduler!.finish(fail, { normal: true })).toBe(false)
  expect(ledger(a)[0]).toMatchObject({ 状态: '在做', 子轮: 2, 已交给: 1 })
})

it('重启保留已经投稿而没有开跑的回答，只在再次明确接续时使用', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { a, b, scheduler, runner, module, runs, wake, mark } = await setup()
  submit(scheduler!, a, [draft('问题')])
  end(runs[0]!, '等员工回答', '较长的选项说明。'.repeat(50) + '用甲还是乙？')
  await until(() => !scheduler!.occupied('甲'))
  submit(scheduler!, b, [draft('乙一'), draft('乙二')])
  // 不设名额后续话会马上开跑：让接头暂时不接活，续话才停在排队里，模拟重启前还没送达
  runner.ready = () => false
  submit(scheduler!, a, [next(1, '老板选了乙')])
  expect(ledger(a)[0]).toMatchObject({ 状态: '排队' })
  const recovered = new module!.TaskScheduler(runner, { wake, mark })
  recovered.recover([a])
  expect(ledger(a)[0]).toMatchObject({ 状态: '被打断', 重启前: { 待续: expect.stringContaining('老板选了乙') } })
  expect(recovered.context(recovered.begin(a, 'user')!)).toContain('重启前排队的续话（还没送达）：员工接着说：老板选了乙')
  expect(runs).toHaveLength(3)
  runner.ready = () => true
  submit(recovered, a, [next(1, '核对后接上')])
  expect(runs[3]!.request.prompt).toContain('老板选了乙')
  expect(runs[3]!.request.prompt).toContain('核对后接上')
  expect(runs[3]!.request.prompt).toContain('用甲还是乙？')
})

it('重启落盘失败也禁止旧活自动开工，恢复写入后先留卡点', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { a, scheduler, runner, module, runs, wake, mark } = await setup()
  submit(scheduler!, a, [draft('写一', '会改'), draft('写二', '会改')])
  expect(runs).toHaveLength(2)
  scheduler!.stopTaking()
  const recovered = new module!.TaskScheduler(runner, { wake, mark })
  const dir = path.join(a.dir, '活')
  fs.chmodSync(dir, 0o500)
  try {
    recovered.recover([a])
    expect(mark).toHaveBeenCalledWith(a, '后台活的重启记录暂时存不下')
    expect(wake).not.toHaveBeenCalled()
  } finally {
    fs.chmodSync(dir, 0o700)
  }
  const turn = recovered.begin(a, 'user')!
  expect(recovered.context(turn)).toContain('被重启打断')
  recovered.finish(turn, normal)
  expect(runs).toHaveLength(2)
  expect(ledger(a).map((t: { 状态: string }) => t.状态)).toEqual(['被打断', '被打断'])
})

it('限用交代未进入通知正文也约束转达这一项的内部轮，旁边的普通提问不被永久限用', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { a, runs, scheduler } = await setup()
  submit(scheduler!, a, [{ ...draft('取样'), 交代: '不希望别的分身知道这件事' }])
  await until(() => runs.length === 1)
  end(runs[0]!, '做完', '核实了星桥')
  await until(() => ledger(a)[0]?.状态 === '做完')
  const report = scheduler!.begin(a, 'internal')!
  expect(scheduler!.context(report)).toContain('星桥')
  expect.soft(report.restricted).toBe(true)
  scheduler!.finish(report, normal)
  const nextTurn = scheduler!.begin(a, 'user')!
  scheduler!.context(nextTurn)
  expect(nextTurn.restricted).not.toBe(true)
  scheduler!.finish(nextTurn, normal)
})

it('员工自己派的活不共享给别的员工，老板发话那轮派的才共享', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { a, scheduler, root } = await setup()
  a.work = path.join(root, '测试仓')
  execFileSync('git', ['init', '-q', a.work])
  submit(scheduler!, a, [draft('老板让查的')])
  submit(scheduler!, a, [draft('自己接着查的')], 'internal')
  submit(scheduler!, a, [draft('例行查的')], 'routine')
  expect(ledger(a).map((x: { 接续共享?: boolean }) => x.接续共享)).toEqual([true, undefined, undefined])
  expect(ledger(a).map((x: { 接续项目?: string }) => !!x.接续项目)).toEqual([true, false, false])
})

it('意见 27，限用任务尚在做，公开任务的通知、已交代和共享资格独立', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { a, runs, scheduler, root } = await setup()
  a.work = path.join(root, '测试仓')
  execFileSync('git', ['init', '-q', a.work])
  submit(scheduler!, a, [{ ...draft('名单'), 交代: '名单别跟其他分身说' }, draft('公开调研')])
  await until(() => runs.length === 2)
  expect(ledger(a)[1].接续共享).toBe(true)
  end(runs[1]!, '做完', '公开结果')
  await until(() => ledger(a)[1].状态 === '做完')
  const report = scheduler!.begin(a, 'internal')!
  expect(scheduler!.context(report)).toContain('公开结果')
  expect.soft(report.restricted).not.toBe(true)
  post(a, '已交代.json', { 版本: 1, 操作: '已交代', 编号: 2 })
  scheduler!.finish(report, normal)
  expect.soft(ledger(a)[1].接续共享).toBe(true)
  expect.soft(ledger(a)[1].接续限用).toBeUndefined()
  end(runs[0]!, '做完', '名单已整理')
  await until(() => ledger(a)[0].状态 === '做完')
  const second = scheduler!.begin(a, 'internal')!
  expect(scheduler!.context(second)).toContain('名单已整理')
  expect(second.restricted).toBe(true)
  scheduler!.finish(second, normal)
  expect(ledger(a)[1].接续共享).toBe(true)
})

it('意见 27 的待汇报对照，普通轮看过限用结果但未交代，内部轮仍需收到并限用', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { a, runs, scheduler } = await setup()
  submit(scheduler!, a, [{ ...draft('数据'), 交代: '别跟其他分身说' }])
  await until(() => runs.length === 1)
  end(runs[0]!, '做完', '演练数据已核对')
  await until(() => ledger(a)[0].状态 === '做完')
  const read = scheduler!.begin(a, 'user')!
  expect(scheduler!.context(read)).toContain('演练数据已核对')
  scheduler!.finish(read, normal)
  expect(ledger(a)[0].未交代).toBe(true)
  const pending = scheduler!.begin(a, 'internal')!
  expect.soft(scheduler!.context(pending)).toContain('演练数据已核对')
  expect.soft(pending.restricted).toBe(true)
  scheduler!.finish(pending, normal)
  expect(ledger(a)[0].未交代).toBeUndefined()
})

it('意见 29 的相邻对照，不把未产生新通知的限用在做任务塞入公开普通轮', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { a, runs, scheduler } = await setup()
  submit(scheduler!, a, [{ ...draft('未交的名单'), 交代: '请别传出去' }, draft('公开比对')])
  await until(() => runs.length === 2)
  const turn = scheduler!.begin(a, 'user')!
  const material = scheduler!.context(turn)
  expect.soft(material).toContain('公开比对')
  expect.soft(material).not.toContain('未交的名单')
  expect.soft(turn.restricted).not.toBe(true)
  scheduler!.finish(turn, normal)
  end(runs[0]!, '做完', '名单已核')
  end(runs[1]!, '做完', '比对完毕')
  await until(() => ledger(a).every((x: { 状态: string }) => x.状态 === '做完'))
  const pending = scheduler!.begin(a, 'user')!
  const both = scheduler!.context(pending)
  expect(both).toContain('名单已核')
  expect(both).toContain('比对完毕')
  expect(pending.restricted).toBe(true)
  scheduler!.finish(pending, normal)
})

it('断网不派，按序开工，断线在同一张卡续两次，旧进程释放前不抢跑，撤掉就不接', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { a, scheduler, runs, wake } = await setup()
  const { connectivity } = await import('../../src/main/connectivity')
  const blocked = vi.spyOn(connectivity, 'blocked', 'get').mockReturnValue(true)
  try {
    submit(scheduler!, a, [draft('甲'), draft('乙'), draft('丙')])
    expect(runs).toHaveLength(0)
    submit(scheduler!, a, [cancel(2)])
    blocked.mockReturnValue(false)
    scheduler!.networkChanged()
    expect(runs.map(r => r.request.uuid)).toEqual([ledger(a)[0].UUID, ledger(a)[2].UUID])
    wake.mockClear()
    let release!: () => void
    const released = new Promise<void>(resolve => { release = resolve })
    const fail = (i: number, wait = Promise.resolve()) => runs[i]!.end({
      normal: false, offline: true, exited: true, released: wait, text: '',
      session: { brain: 'claude', id: '原会话' }, outcome: { 结果: '出错停住', 一句: 'ECONNRESET' }
    })
    blocked.mockReturnValue(true)
    fail(0, released)
    fail(1)
    await until(() => ledger(a)[2].状态 === '排队')
    expect(wake).not.toHaveBeenCalled()
    submit(scheduler!, a, [cancel(3)])
    blocked.mockReturnValue(false)
    scheduler!.networkChanged()
    expect(runs).toHaveLength(2)
    release()
    await until(() => runs.length === 3)
    scheduler!.networkChanged()
    expect(runs[2]!.request).toMatchObject({ uuid: runs[0]!.request.uuid, resume: { id: '原会话' },
      prompt: '刚才网络断了，现在恢复了，接着把刚才的事做完；已经做过的先核对别重复做' })
    fail(2)
    await until(() => runs.length === 4)
    fail(3)
    await until(() => ledger(a)[0].状态 === '卡住')
    scheduler!.networkChanged()
    expect(runs).toHaveLength(4)
    expect(ledger(a).map((t: { 状态: string }) => t.状态)).toEqual(['卡住', '不做了', '不做了'])
  } finally { blocked.mockRestore() }
})

it('台账读不了、这一轮没开成：开头和收尾还是成对告诉总管管员工，不留一只一直盯着的（#168）', async () => {
  const { module, a, runner, wake, mark } = await setup()
  const seen: string[] = []
  const scheduler = new module!.TaskScheduler(runner, { wake, mark, began: (_t, boss) => { seen.push(`开 ${boss}`) }, ended: (_t, normal) => { seen.push(`收 ${normal}`) } })
  fs.mkdirSync(path.join(a.dir, '活', '台账.json'), { recursive: true })
  expect(scheduler.begin(a, 'user')).toBeUndefined()
  expect(seen).toEqual(['开 true', '收 false'])
})
