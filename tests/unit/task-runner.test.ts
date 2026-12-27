/// <reference types="vite/client" />
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { ClaudeBrain } from '../../src/main/brains/claude'
import { CodexBrain } from '../../src/main/brains/codex'
import type { AskAnswer, Brain, BrainEvent, BrainInfo, StartOptions } from '../../src/main/brains/types'
import { MASK } from '../../src/main/conversation/redact'
import { readLog } from '../../src/main/conversation/log'
import { acceptGuard } from '../../src/main/employees/guard'
import type { BrainId } from '../../src/shared/types'
import type { TaskRunner as Runner } from '../../src/main/tasks/runner'
import type { ProcessInfo } from '../../src/main/tasks/processes'
import { FAKE_CODEX, fakeEnv, until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'
import { faultAt } from './new-chat-helpers'

const FAKE_CLAUDE = fileURLToPath(new URL('../fakes/fake-claude.mjs', import.meta.url))
const modules = import.meta.glob<typeof import('../../src/main/tasks/runner')>('../../src/main/tasks/*.ts')
const getRunner = () => modules['../../src/main/tasks/runner.ts']?.()
const lanes: Runner[] = []

afterEach(async () => {
  await Promise.all(lanes.splice(0).map((lane) => lane.shutdown()))
  vi.unstubAllEnvs()
})

function setup(kind: BrainId) {
  const place = tempPlace()
  const dir = writeEmployee(place.root, '甲', goodConfig({ 工作目录: '{根}/项目', 主脑: kind }))
  fs.mkdirSync(path.join(place.root, '项目'))
  acceptGuard(place, '甲')
  const request = (prompt = '查一行') => ({
    employee: '甲',
    uuid: crypto.randomUUID(),
    instructions: '我是只负责这一件的测试员工。',
    prompt
  })
  return { place, dir, request }
}

it.each(['claude', 'codex'] as const)('%s 两条并行只留自己的记录；严格续接原会话，原会话丢失就卡住', async (kind) => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { place, dir, request } = setup(kind)
  const f = fakeEnv({ FAKE_CLAUDE_SESSIONS: path.join(place.state, '假会话') })
  const { TaskRunner } = await getRunner() ?? {}
  if (!TaskRunner) {
    expect(fs.existsSync(path.join(dir, '活'))).toBe(true)
    return
  }
  const lane = new TaskRunner(place, (_employee, brain, watch) => brain === 'claude'
    ? new ClaudeBrain(FAKE_CLAUDE, f.env, watch)
    : new CodexBrain(FAKE_CODEX, f.env, watch), { enabled: () => true })
  lanes.push(lane)
  const a = request('查甲的颜色')
  const b = request('查乙的数字')
  const [x, y] = await Promise.all([lane.run(a), lane.run(b)])
  expect(x?.normal).toBe(true)
  expect(y?.normal).toBe(true)
  expect(x?.session).toBeTruthy()
  expect(y?.session).toBeTruthy()
  expect(x?.session).not.toEqual(y?.session)
  const transcript = (uuid: string) => readLog(path.join(dir, '活', uuid)).entries.map((e) => e.内容)
  expect(transcript(a.uuid)).toContain('查甲的颜色')
  expect(transcript(a.uuid)).not.toContain('查乙的数字')
  expect(transcript(b.uuid)).toContain('查乙的数字')
  await Promise.all([x?.released, y?.released])
  const next = await lane.run({ ...a, prompt: '再读甲', resume: x!.session })
  expect(next?.session).toEqual(x?.session)
  await next?.released
  if (kind === 'codex') f.env.FAKE_CODEX_LOSE_THREAD = '1'
  const lost = await lane.run({ ...a, prompt: '找不到旧会话', resume: { brain: kind, id: crypto.randomUUID() } })
  expect(lost?.normal).toBe(false)
  expect(lost?.outcome.结果).toBe('出错停住')
  expect(readLog(dir).entries).toEqual([])
  // 一条测试里先后起 4 次真的假大脑进程，还要等两次各 2 秒的退出宽限：三套整套同时跑、负载上百时单跑这一条就要约 15 秒，原来 18 秒的上限三套全挂（#52）。
  // 这里没有「等某件事发生」的短等待可放宽，整条的上限按顺序走完的实际用时给足
}, 40000)

class FakeBrain implements Brain {
  readonly id = 'claude'
  callback?: (e: BrainEvent) => void
  answers: AskAnswer[] = []
  opened?: () => void
  closed = false
  sent = false
  async open(): Promise<BrainInfo> {
    if (this.opened) await new Promise<void>((resolve) => { this.opened = resolve })
    return { 脑: this.id, 程序: 'fake', 版本: 'fake', 登录: '订阅', 计费: '订阅' }
  }
  async start(_options: StartOptions) { return { sessionId: '只属于这个子活', resumed: false } }
  async send(_prompt: string) { this.sent = true; return { turnId: '同号' } }
  async interrupt() {}
  answer(_key: string, answer: AskAnswer) { this.answers.push(answer) }
  close() { this.closed = true }
  onEvent(cb: (e: BrainEvent) => void) { this.callback = cb }
  emit(e: BrainEvent) { this.callback?.(e) }
  finish() { this.emit({ t: 'turn-end', turnId: '同号', 状态: '完成' }) }
}

it('发给子活接头的说明和题面都先打码', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { place, request } = setup('claude')
  const { TaskRunner } = await getRunner() ?? {}
  const brain = new FakeBrain()
  const start = vi.spyOn(brain, 'start')
  const send = vi.spyOn(brain, 'send')
  const lane = new TaskRunner!(place, () => brain, { snapshot: () => [] })
  lanes.push(lane)
  const run = lane.run({ ...request('题面 password=FakeTestOnly'), instructions: '说明 password=AnotherFakeValue' })
  await until(() => brain.sent)
  brain.finish()
  expect(await run).toMatchObject({ normal: true })
  expect(start).toHaveBeenCalledWith(expect.objectContaining({ instructions: `说明 password=${MASK}` }))
  expect(send).toHaveBeenCalledWith(`题面 password=${MASK}`)
})

it('子活题面只留在自己的档案，原生请求拒绝，缺结案时用这一轮推断', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { place, dir, request } = setup('claude')
  const { TaskRunner } = await getRunner() ?? {}
  const brain = new FakeBrain()
  const lane = TaskRunner && new TaskRunner(place, () => brain)
  if (lane) lanes.push(lane)
  const input = request()
  const result = lane?.run(input)
  if (lane) await until(() => brain.sent)
  brain.emit({ t: 'ask', key: '同号', ask: { 种类: '选择题' } })
  brain.emit({ t: 'say', itemId: '同号', text: '缺哪份清单？' })
  brain.finish()
  expect(brain.answers).toEqual([{ 允许: false }])
  expect(await result).toMatchObject({ normal: true, outcome: { 结果: '问了你' }, text: '缺哪份清单？' })
  expect(readLog(dir).entries).toEqual([])
  expect(fs.existsSync(path.join(dir, '活', input.uuid, '对话'))).toBe(true)
})

it('交卷时读对话记录失败一次：照样算正常做完，最后回话在', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { TaskRunner } = await getRunner() ?? {}
  let n = 1
  for (; ; n++) {
    const { place, dir, request } = setup('claude')
    const brain = new FakeBrain()
    const lane = new TaskRunner!(place, () => brain, { snapshot: () => [] })
    lanes.push(lane)
    const input = request()
    const run = lane.run(input)
    await until(() => brain.sent)
    const f = faultAt('读', n)
    brain.emit({ t: 'say', itemId: '末', text: '这是最后回话' })
    brain.finish()
    const result = await run.catch((e: Error) => e)
    const where = f.off()
    expect(result, where).toMatchObject({ normal: true, text: '这是最后回话' })
    expect(readLog(path.join(dir, '活', input.uuid)).entries.map((e) => e.内容).slice(-2), where).toEqual(['这是最后回话', '结束'])
    if (!where) break
  }
  expect(n).toBeGreaterThan(3)
}, 40_000)

it('合规未事件的窗口只提醒一次，恢复事件后再计时，提醒不释放进程', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { place, request } = setup('claude')
  const { TaskRunner } = await getRunner() ?? {}
  let now = 0
  const remind = vi.fn()
  const brain = new FakeBrain()
  const lane = TaskRunner && new TaskRunner(place, () => brain, { now: () => now })
  if (lane) lanes.push(lane)
  const result = lane?.run({ ...request(), remind })
  if (lane) await until(() => brain.sent)
  const gap = 15 * 60 * 1000
  now = gap - 1
  lane?.pulse()
  expect(remind).not.toHaveBeenCalled()
  now++
  lane?.pulse()
  lane?.pulse()
  expect(remind).toHaveBeenCalledTimes(1)
  expect(lane?.busy('甲')).toBe(true)
  brain.emit({ t: 'delta', itemId: '同号', text: '恢复了' })
  now += gap
  lane?.pulse()
  expect(remind).toHaveBeenCalledTimes(2)
  brain.finish()
  await result
})

it('主动关闭没收到退出事件，已重挂的后代在退出前继续占位，复用的 PID 不会被清', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { place, request } = setup('claude')
  const { TaskRunner } = await getRunner() ?? {}
  const brain = new FakeBrain()
  let rows: ProcessInfo[] = [
    { pid: 9001, ppid: 9000, group: 9001, started: '旧接头', command: 'claude' },
    { pid: 9002, ppid: 9001, group: 9001, started: '旧工具', command: 'worker' }
  ]
  const wait = vi.fn(async (_pid: number) => false)
  let now = 0
  const lane = TaskRunner && new TaskRunner(place, (_id, _kind, watch) => {
    watch(9001, true)
    return brain
  }, { snapshot: () => rows, wait, now: () => now })
  if (lane) lanes.push(lane)
  const result = lane?.run(request())
  if (lane) await until(() => brain.sent)
  lane?.pulse()
  rows = [
    { pid: 9001, ppid: 9000, group: 9009, started: '别的程序', command: 'other' },
    { ...rows[1]!, ppid: 1 }
  ]
  brain.finish()
  const done = await result
  expect(brain.closed).toBe(true)
  expect(wait.mock.calls.map(([pid]) => pid)).toEqual([9002])
  expect(lane?.busy('甲')).toBe(true)
  expect(done?.exited).toBe(false)
  now = 4000
  lane?.pulse()
  expect(lane?.busy('甲')).toBe(true)
  rows = [rows[0]!]
  lane?.pulse()
  now = 5999
  lane?.pulse()
  expect(lane?.busy('甲')).toBe(true)
  now = 6000
  lane?.pulse()
  await done?.released
  expect(lane?.busy('甲')).toBe(false)
})

it('CREWDECK_TASKS=0 关掉时不启动接头，也不创建子活档案', async () => {
  vi.stubEnv('CREWDECK_TASKS', '0')
  const { place, dir, request } = setup('claude')
  const { TaskRunner } = await getRunner() ?? {}
  const factory = vi.fn(() => new FakeBrain())
  const lane = TaskRunner && new TaskRunner(place, factory)
  if (lane) lanes.push(lane)
  expect(await lane?.run(request())).toBeUndefined()
  expect(factory).not.toHaveBeenCalled()
  expect(fs.existsSync(path.join(dir, '活'))).toBe(false)
})

it('撤掉还没握手的子活，不发送内容，迟到事件不写进同名新员工', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { place, dir, request } = setup('claude')
  const { TaskRunner } = await getRunner() ?? {}
  const brain = new FakeBrain()
  brain.opened = () => {}
  const lane = new TaskRunner!(place, () => brain)
  lanes.push(lane)
  const input = request()
  const result = lane.run(input)
  lane.stop(input.uuid)
  await until(() => brain.closed)
  fs.renameSync(dir, path.join(place.root, '旧员工'))
  const next = writeEmployee(place.root, '甲', goodConfig({ 主脑: 'claude' }))
  brain.opened()
  brain.emit({ t: 'say', itemId: '同号', text: '旧员工的迟到回复' })
  expect(await result).toMatchObject({ normal: false, exited: true })
  expect(brain.sent).toBe(false)
  expect(fs.existsSync(path.join(next, '活'))).toBe(false)
})

it('实际重挂的临时进程回收后才释放', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { place, request } = setup('claude')
  const { TaskRunner } = await getRunner() ?? {}
  const brain = new FakeBrain()
  const proc = spawn(process.execPath, ['-e', [
    "const { spawn } = require('node:child_process')",
    "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })",
    "child.unref()",
    "console.log(child.pid)",
    "setInterval(() => {}, 1000)"
  ].join('\n')], { cwd: path.join(place.root, '项目'), detached: true })
  const [out] = await once(proc.stdout, 'data')
  const child = Number(String(out).trim())
  try {
    const lane = new TaskRunner!(place, (_id, _kind, watch) => {
      watch(proc.pid, true)
      brain.close = () => { proc.kill(); brain.closed = true }
      return brain
    })
    lanes.push(lane)
    const run = lane.run(request())
    await until(() => brain.sent)
    lane.pulse()
    brain.finish()
    const result = await run
    await result?.released
    expect(lane.busy('甲')).toBe(false)
    expect(() => process.kill(child, 0)).toThrow()
  } finally {
    for (const pid of [proc.pid, child]) {
      if (!pid) continue
      try { process.kill(pid, 'SIGKILL') } catch { /* 已退出 */ }
    }
  }
})

it('重启尽力清理登记的进程，同名复用不清，等退出期间可领取新活', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { place, request } = setup('claude')
  const { TaskRunner } = await getRunner() ?? {}
  const root = { pid: 9001, ppid: 1, group: 9001, started: '上一次', command: 'claude' }
  const rows = [root, { ...root, pid: 9002, command: '别的程序', group: 9002 }]
  fs.writeFileSync(path.join(place.state, '子活进程.json'), JSON.stringify([
    { run: '上次', brain: 'claude', groups: [9001], processes: [root, { ...root, pid: 9002 }] }
  ]))
  let finishCleanup!: (exited: boolean) => void
  const wait = vi.fn((_pid: number) => new Promise<boolean>((resolve) => { finishCleanup = resolve }))
  const brain = new FakeBrain()
  const factory = vi.fn(() => brain)
  const lane = new TaskRunner!(place, factory, { snapshot: () => rows, wait })
  lanes.push(lane)
  const cleanup = lane.recover()
  expect(wait.mock.calls.map(([pid]) => pid)).toEqual([9001])
  expect(lane.ready()).toBe(true)
  const result = lane.run(request())
  await until(() => brain.sent)
  brain.finish()
  expect(await result).toMatchObject({ normal: true, exited: true })
  finishCleanup(false)
  await cleanup
})

it('已确认退出的子活也必须等满 2 秒才释放', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { place, request } = setup('claude')
  const { TaskRunner } = await getRunner() ?? {}
  const brain = new FakeBrain()
  let now = 0
  const lane = new TaskRunner!(place, () => brain, { now: () => now, snapshot: () => [] })
  lanes.push(lane)
  const input = request()
  const result = lane.run(input)
  await until(() => brain.sent)
  brain.finish()
  const done = await result
  expect(done?.exited).toBe(true)
  now = 1999
  lane.pulse()
  expect(lane.busy('甲')).toBe(true)
  await expect(lane.run(input)).rejects.toThrow('接头还没退出')
  now = 2000
  lane.pulse()
  await done?.released
  expect(lane.busy('甲')).toBe(false)
})

it('后台帮手发话前用员工自己在大脑面板选的模型和思考等级；设不上就不发话', async () => {
  const { writeBrainSetting } = await import('../../src/main/employees/brain-settings')
  const { place, dir, request } = setup('claude')
  writeBrainSetting(dir, 'claude', { 模型: 'opus', 思考: 'high' })
  const { TaskRunner } = await getRunner() ?? {}
  const brain = new FakeBrain() as FakeBrain & { setTurnSettings?: (pick: unknown, stopped: () => boolean) => Promise<void> }
  const picks: unknown[] = []
  brain.setTurnSettings = async (pick) => { picks.push(pick) }
  const lane = new TaskRunner!(place, () => brain, { snapshot: () => [] })
  lanes.push(lane)
  const run = lane.run(request('查一行'))
  await until(() => brain.sent)
  brain.finish()
  expect(await run).toMatchObject({ normal: true })
  expect(picks).toEqual([{ 模型: 'opus', 思考: 'high' }])

  const failing = new FakeBrain() as FakeBrain & { setTurnSettings?: () => Promise<void> }
  failing.setTurnSettings = async () => { throw new Error('这个模型用不了') }
  const lane2 = new TaskRunner!(place, () => failing, { snapshot: () => [] })
  lanes.push(lane2)
  const result = await lane2.run(request('再查一行'))
  expect(failing.sent).toBe(false)
  expect(result?.normal).toBe(false)
})

it('员工换了大脑后，续话不再发给旧大脑：当成原会话接不上，交给调度新开', async () => {
  const { place, request } = setup('claude')
  const { TaskRunner } = await getRunner() ?? {}
  const made: string[] = []
  const lane = new TaskRunner!(place, (_e, kind) => { made.push(kind); return new FakeBrain() }, { snapshot: () => [] })
  lanes.push(lane)
  const result = await lane.run({ ...request('接着查'), resume: { brain: 'dsh', id: '旧的DSH会话' } })
  expect(made).toEqual([])
  expect(result?.normal).toBe(false)
  expect(result?.outcome.一句).toMatch(/会话接不上/)
})

it('这件活指定了别的大脑：按它开接头；续做留在这件活的大脑上', async () => {
  const { place, dir, request } = setup('claude')
  const { writeBrainSetting } = await import('../../src/main/employees/brain-settings')
  writeBrainSetting(dir, 'codex', { 模型: 'gpt-fake-big' })
  const { TaskRunner } = await getRunner() ?? {}
  const made: string[] = []
  const brain = new FakeBrain()
  const lane = new TaskRunner!(place, (_e, kind) => { made.push(kind); return brain }, { snapshot: () => [] })
  lanes.push(lane)
  const run = lane.run({ ...request('交给 Codex 查'), brain: 'codex' } as never)
  await until(() => brain.sent)
  brain.finish()
  const first = await run
  expect(made).toEqual(['codex'])
  expect(first?.session?.brain).toBe('codex')
  await first?.released
  // 续做仍按这件活的大脑开接头（假大脑接不回旧会话，这里只看开的是哪个大脑）
  await lane.run({ ...request('接着查'), brain: 'codex', resume: first!.session } as never)
  expect(made).toEqual(['codex', 'codex'])
})

it('交给别的大脑的活：面板里没给它选模型就不开接头，说清原因', async () => {
  const { place, request } = setup('claude')
  const { TaskRunner } = await getRunner() ?? {}
  const made: string[] = []
  const lane = new TaskRunner!(place, (_e, kind) => { made.push(kind); return new FakeBrain() }, { snapshot: () => [] })
  lanes.push(lane)
  const result = await lane.run({ ...request('交给 Codex'), brain: 'codex' } as never)
  expect(made).toEqual([])
  expect(result?.normal).toBe(false)
  expect(result?.outcome.一句).toMatch(/大脑面板/)
})

it('睡眠和断网都不报静默，进程自己完成后也不自动重发', async () => {
  const { connectivity } = await import('../../src/main/connectivity')
  const { place, request } = setup('claude')
  const { TaskRunner } = (await getRunner())!
  const brain = new FakeBrain()
  let now = 0
  const gap = 15 * 60_000
  const remind = vi.fn()
  const lane = new TaskRunner(place, () => brain, { now: () => now })
  lanes.push(lane)
  const blocked = vi.spyOn(connectivity, 'blocked', 'get').mockReturnValue(false)
  const time = vi.spyOn(connectivity, 'activeTime').mockImplementation(n => n)
  try {
    const result = lane.run({ ...request(), remind })
    await until(() => brain.sent)
    blocked.mockReturnValue(true)
    now = 5 * gap - 1
    lane.pulse()
    expect(remind).not.toHaveBeenCalled()
    expect(brain.closed).toBe(false)
    time.mockImplementation(n => n - 4 * gap)
    blocked.mockReturnValue(false)
    lane.pulse()
    expect(remind).not.toHaveBeenCalled()
    now++
    lane.pulse()
    expect(remind).toHaveBeenCalledTimes(1)
    blocked.mockReturnValue(true)
    brain.finish()
    expect(await result).toMatchObject({ normal: true, offline: false })
  } finally { blocked.mockRestore(); time.mockRestore() }
})

it('自动续接发现面板模型改变，不把原会话交给别的模型', async () => {
  const { place, request } = setup('claude')
  const { TaskRunner } = (await getRunner())!
  const make = vi.fn(() => new FakeBrain())
  const lane = new TaskRunner(place, make)
  lanes.push(lane)
  await expect(lane.run({ ...request(), expectedModel: '原模型', resume: { brain: 'claude', id: '原会话' } }))
    .rejects.toThrow('模型已经换了')
  expect(make).not.toHaveBeenCalled()
})

it('帮手把派活那位员工认得的口令说出来：对话、进度、交回的话都遮掉，存的是遮过的那份', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { place, dir, request } = setup('claude')
  const { TaskRunner } = await getRunner() ?? {}
  const brain = new FakeBrain()
  const lane = new TaskRunner!(place, () => brain, { snapshot: () => [] })
  lanes.push(lane)
  const input = { ...request(), scrub: (text: string) => text.replaceAll('蓝鲸', MASK) }
  const run = lane.run(input)
  await until(() => brain.sent)
  brain.emit({ t: 'step-start', itemId: '步', 种类: '命令', 标题: 'login 蓝鲸' })
  brain.emit({ t: 'step-end', itemId: '步', 种类: '命令', 标题: 'login 蓝鲸', 结果: '成功', 输出: '蓝鲸 登录成功' })
  brain.emit({ t: 'say', itemId: '话', text: '进度：用蓝鲸登上去了\n口令是蓝鲸' })
  brain.finish()
  expect((await run)?.text).toContain(`口令是${MASK}`)
  const saved = JSON.stringify(readLog(path.join(dir, '活', input.uuid)).entries)
  expect(saved).toContain(`login ${MASK}`)
  expect(saved).toContain(`用${MASK}登上去了`)
  expect(saved).not.toContain('蓝鲸')
})
