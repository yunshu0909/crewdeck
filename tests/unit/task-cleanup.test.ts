import crypto from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { acceptGuard } from '../../src/main/employees/guard'
import type { AskAnswer, Brain, BrainEvent, BrainInfo, StartOptions } from '../../src/main/brains/types'
import type { BrainId } from '../../src/shared/types'
import { TaskRunner } from '../../src/main/tasks/runner'
import type { ProcessInfo, WatchProcess } from '../../src/main/tasks/processes'
import { until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// 后台帮手在收尾期又起的下一步，也要跟着退；崩溃重开时上一轮没登记的组员也要一起收。

const pids: number[] = []
afterEach(() => {
  for (const pid of pids.splice(0)) {
    try { process.kill(pid, 'SIGKILL') } catch { /* 已经没了 */ }
  }
  vi.unstubAllEnvs()
})

// 进程记号每次运行都要独有：清理器按记号扫全机，写死的记号在两套测试同时跑时会收掉另一套的进程（#52）
const tokenOf = (name: string) => `${name}-${crypto.randomUUID()}`

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

class HangingBrain implements Brain {
  readonly id = 'claude' as const
  callback?: (e: BrainEvent) => void
  closed = false
  sent = false
  token?: string
  constructor(private watch: WatchProcess, private stageFile: string) {}
  async open(): Promise<BrainInfo> { return { 脑: 'claude', 程序: 'fake', 版本: 'fake', 登录: '订阅', 计费: '订阅' } }
  async start(_o: StartOptions) { return { sessionId: 's', resumed: false } }
  async send(_p: string) { this.sent = true; return { turnId: 't' } }
  async interrupt() {}
  answer(_k: string, _a: AskAnswer) {}
  onEvent(cb: (e: BrainEvent) => void) { this.callback = cb }
  close() {
    this.closed = true
    // 第一阶段：等 100ms 再起第二阶段，自己 300ms 后正常退出；收尾的等待期正好跨过第二步
    const script = [
      "const { spawn } = require('node:child_process')",
      "const fs = require('node:fs')",
      "setTimeout(() => { const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' }); c.unref(); fs.writeFileSync(process.env.STAGE_FILE, String(c.pid)) }, 100)",
      "setTimeout(() => process.exit(0), 300)"
    ].join('\n')
    const p = spawn(process.execPath, ['-e', script], {
      detached: true,
      env: { ...process.env, STAGE_FILE: this.stageFile, ...(this.token ? { CREWDECK_TASK_TOKEN: this.token } : {}) },
      stdio: 'ignore'
    })
    if (p.pid) pids.push(p.pid)
    this.watch(p.pid, true)
  }
}

class MultiStageBrain implements Brain {
  readonly id = 'claude' as const
  callback?: (e: BrainEvent) => void
  sent = false
  token?: string
  constructor(private watch: WatchProcess, private stageFile: string) {}
  async open(): Promise<BrainInfo> { return { 脑: 'claude', 程序: 'fake', 版本: 'fake', 登录: '订阅', 计费: '订阅' } }
  async start(_o: StartOptions) { return { sessionId: 's', resumed: false } }
  async send(_p: string) { this.sent = true; return { turnId: 't' } }
  async interrupt() {}
  answer(_k: string, _a: AskAnswer) {}
  onEvent(cb: (e: BrainEvent) => void) { this.callback = cb }
  close() {
    // 五步：每一步都换新的独立进程组，跑 150ms 再起下一步；最后一步一直挂着
    const script = [
      "const { spawn } = require('node:child_process')",
      "const fs = require('node:fs')",
      "const step = Number(process.env.STAGE_STEP)",
      "const file = process.env.STAGE_FILE",
      "fs.appendFileSync(file, process.pid + '\\n')",
      "if (step < 5) { const c = spawn(process.execPath, ['-e', process.env.STAGE_SCRIPT], { detached: true, stdio: 'ignore', env: { ...process.env, STAGE_STEP: String(step + 1) } }); c.unref() }",
      "setTimeout(() => process.exit(0), step < 5 ? 150 : 60000)"
    ].join('\n')
    const p = spawn(process.execPath, ['-e', script], {
      detached: true,
      env: {
        ...process.env, STAGE_STEP: '1', STAGE_FILE: this.stageFile, STAGE_SCRIPT: script,
        ...(this.token ? { CREWDECK_TASK_TOKEN: this.token } : {})
      },
      stdio: 'ignore'
    })
    if (p.pid) pids.push(p.pid)
    this.watch(p.pid, true)
  }
}

class SpawnBrain implements Brain {
  readonly id = 'claude' as const
  callback?: (e: BrainEvent) => void
  sent = false
  token?: string
  watch?: WatchProcess
  child?: number
  async open(): Promise<BrainInfo> { return { 脑: 'claude', 程序: 'fake', 版本: 'fake', 登录: '订阅', 计费: '订阅' } }
  async start(_o: StartOptions) { return { sessionId: 's', resumed: false } }
  async send(_p: string) {
    const p = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      detached: true,
      env: { ...process.env, ...(this.token ? { CREWDECK_TASK_TOKEN: this.token } : {}) },
      stdio: 'ignore'
    })
    if (p.pid) {
      this.child = p.pid
      pids.push(p.pid)
      this.watch?.(p.pid, true)
    }
    this.sent = true
    return { turnId: 't' }
  }
  async interrupt() {}
  answer(_k: string, _a: AskAnswer) {}
  onEvent(cb: (e: BrainEvent) => void) { this.callback = cb }
  close() {
    if (this.child) {
      try { process.kill(this.child, 'SIGKILL') } catch { /* 已经没了 */ }
    }
  }
}

function setup(kind: BrainId = 'claude') {
  const place = tempPlace()
  const dir = writeEmployee(place.root, '甲', goodConfig({ 工作目录: '{根}/项目', 主脑: kind }))
  fs.mkdirSync(path.join(place.root, '项目'))
  acceptGuard(place, '甲')
  return { place, dir }
}

it('收尾等待期里起的下一步进程，退出前也一起收掉', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { place } = setup()
  const stageFile = path.join(place.root, '第二步.pid')
  let watch!: WatchProcess
  const brain = new HangingBrain((pid, owns) => watch(pid, owns), stageFile)
  const lane = new TaskRunner(place, (_id, _kind, w, token) => { watch = w; brain.token = token; return brain })
  const input = { employee: '甲', uuid: crypto.randomUUID(), instructions: '只做这一件', prompt: '跑两步' }
  const run = lane.run(input)
  await until(() => brain.sent)
  await lane.shutdown()
  const result = await run
  // 第一阶段已经自己退出、第二阶段是收尾期新起的：同一次退出里也要消失
  await until(() => fs.existsSync(stageFile), 3000)
  const stage2 = Number(fs.readFileSync(stageFile, 'utf8'))
  pids.push(stage2)
  await until(() => !alive(stage2), 8000)
  expect(result?.exited).toBe(true)
  expect(alive(stage2)).toBe(false)
}, 20000)

it('五步脚本在收尾期一步步起新进程组，退出前也全部收掉', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { place } = setup()
  const stageFile = path.join(place.root, '五步.pid')
  let watch!: WatchProcess
  const brain = new MultiStageBrain((pid, owns) => watch(pid, owns), stageFile)
  const lane = new TaskRunner(place, (_id, _kind, w, token) => { watch = w; brain.token = token; return brain })
  const run = lane.run({ employee: '甲', uuid: crypto.randomUUID(), instructions: '只做这一件', prompt: '跑五步' })
  await until(() => brain.sent)
  await lane.shutdown()
  const result = await run
  await until(() => fs.existsSync(stageFile), 3000)
  const stages = fs.readFileSync(stageFile, 'utf8').split('\n').filter(Boolean).map(Number)
  for (const pid of stages) pids.push(pid)
  await until(() => stages.every((pid) => !alive(pid)), 12000)
  // 收得早，后面的步骤可能还没起：已经起了的一个都不许活过退出
  expect(stages.length).toBeGreaterThan(0)
  expect(stages.every((pid) => !alive(pid))).toBe(true)
  expect(result?.exited).toBe(true)
}, 30000)

it('崩溃重开：清理期间新起的独立进程组后代也要收掉', async () => {
  const { place } = setup()
  const token = tokenOf('上一件')
  const childFile = path.join(place.root, '清理期后代.pid')
  const leader = spawn(process.execPath, ['-e', [
    "const { spawn } = require('node:child_process')",
    "const fs = require('node:fs')",
    "setTimeout(() => { const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' }); c.unref(); fs.writeFileSync(process.env.CHILD_FILE, String(c.pid)) }, 100)",
    "setInterval(() => {}, 1000)"
  ].join('\n')], { detached: true, env: { ...process.env, CHILD_FILE: childFile, CREWDECK_TASK_TOKEN: token }, stdio: 'ignore' })
  if (leader.pid) pids.push(leader.pid)
  const [started, command] = [execFileSync('ps', ['-o', 'lstart=', '-p', String(leader.pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }).trim(),
    execFileSync('ps', ['-o', 'comm=', '-p', String(leader.pid)], { encoding: 'utf8' }).trim()]
  const record: ProcessInfo = { pid: leader.pid!, ppid: 1, group: leader.pid!, started, command }
  fs.mkdirSync(place.state, { recursive: true })
  fs.writeFileSync(path.join(place.state, '子活进程.json'), JSON.stringify([
    { run: token, brain: 'claude', groups: [leader.pid], processes: [record] }
  ]))
  const lane = new TaskRunner(place, () => { throw new Error('只测清理') })
  try {
    await lane.recover()
    await until(() => fs.existsSync(childFile), 3000)
    const child = Number(fs.readFileSync(childFile, 'utf8'))
    pids.push(child)
    await until(() => !alive(child), 12000)
    expect(alive(child)).toBe(false)
    expect(alive(leader.pid!)).toBe(false)
  } finally {
    await lane.shutdown()
  }
}, 30000)

it('崩溃重开：旧记录里的组号被系统分给别的程序时，不按旧账杀它', async () => {
  const { place } = setup()
  const token = tokenOf('上一件')
  // 一个和旧记录无关的进程，自己占一个进程组；旧记录恰好吃同一个组号
  const stranger = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })
  if (stranger.pid) pids.push(stranger.pid)
  await until(() => alive(stranger.pid!), 3000)
  fs.mkdirSync(place.state, { recursive: true })
  fs.writeFileSync(path.join(place.state, '子活进程.json'), JSON.stringify([{
    run: token, brain: 'claude', groups: [stranger.pid],
    processes: [{ pid: stranger.pid, ppid: 1, group: stranger.pid, started: '上一次的启动时间', command: 'old-brain' }]
  }]))
  const lane = new TaskRunner(place, () => { throw new Error('只测清理') })
  try {
    await lane.recover()
    expect(alive(stranger.pid!)).toBe(true)
    const left = fs.readFileSync(path.join(place.state, '子活进程.json'), 'utf8')
    expect(left).not.toContain(token)
  } finally {
    await lane.shutdown()
  }
}, 20000)

it('崩溃重开：旧账只剩组号、带头进程已经没了，不按组号杀无关进程', async () => {
  const { place } = setup()
  const token = tokenOf('上一件')
  const childFile = path.join(place.root, '组员.pid')
  const leader = spawn(process.execPath, ['-e', [
    "const { spawn } = require('node:child_process')",
    "const fs = require('node:fs')",
    "const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })",
    "fs.writeFileSync(process.env.CHILD_FILE, String(c.pid))",
    "setInterval(() => {}, 1000)"
  ].join('\n')], { detached: true, env: { ...process.env, CHILD_FILE: childFile }, stdio: 'ignore' })
  if (leader.pid) pids.push(leader.pid)
  await until(() => fs.existsSync(childFile), 5000)
  const child = Number(fs.readFileSync(childFile, 'utf8'))
  pids.push(child)
  // 上一轮崩溃只把带头的进程写进了清单，组员（后来才起、另换进程组）没登记；组号还留在清单里
  const record: ProcessInfo = { pid: leader.pid!, ppid: 1, group: leader.pid!, started: '上一次', command: 'node' }
  fs.mkdirSync(place.state, { recursive: true })
  fs.writeFileSync(path.join(place.state, '子活进程.json'), JSON.stringify([
    { run: token, brain: 'claude', groups: [leader.pid], processes: [record] }
  ]))
  const lane = new TaskRunner(place, () => { throw new Error('只测清理') })
  try {
    process.kill(leader.pid!, 'SIGKILL')
    await until(() => !alive(leader.pid!), 5000)
    await lane.recover()
    // 没有记号、也证明不了这个组是我们的：宁可不杀，也不碰系统后来复用组号的无关进程
    expect(alive(child)).toBe(true)
  } finally {
    await lane.shutdown()
  }
}, 20000)

it('崩溃重开清理旧活时新派的活，登记不被清空', async () => {
  const { place } = setup()
  const token = tokenOf('旧活')
  const oldLeader = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    detached: true, env: { ...process.env, CREWDECK_TASK_TOKEN: token }, stdio: 'ignore'
  })
  if (oldLeader.pid) pids.push(oldLeader.pid)
  const [started, command] = [execFileSync('ps', ['-o', 'lstart=', '-p', String(oldLeader.pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }).trim(),
    execFileSync('ps', ['-o', 'comm=', '-p', String(oldLeader.pid)], { encoding: 'utf8' }).trim()]
  fs.mkdirSync(place.state, { recursive: true })
  fs.writeFileSync(path.join(place.state, '子活进程.json'), JSON.stringify([{
    run: token, brain: 'claude', groups: [oldLeader.pid],
    processes: [{ pid: oldLeader.pid, ppid: 1, group: oldLeader.pid, started, command }]
  }]))
  const fresh = new SpawnBrain()
  const lane = new TaskRunner(place, (_id, _kind, watch, token) => {
    fresh.watch = watch
    fresh.token = token
    return fresh
  })
  try {
    const recovery = lane.recover()
    const run = lane.run({ employee: '甲', uuid: crypto.randomUUID(), instructions: '只做这一件', prompt: '新活' })
    await until(() => fresh.sent)
    const file = path.join(place.state, '子活进程.json')
    await until(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes(String(fresh.child)))
    await recovery
    // 旧活收完，新活的登记还要在
    expect(fs.readFileSync(file, 'utf8')).toContain(String(fresh.child))
    fresh.callback?.({ t: 'turn-end', turnId: 't', 状态: '完成' } as BrainEvent)
    await run
  } finally {
    await lane.shutdown()
  }
}, 20000)
