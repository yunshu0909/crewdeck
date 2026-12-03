import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { acceptGuard } from '../../src/main/employees/guard'
import type { AskAnswer, Brain, BrainEvent, BrainInfo, StartOptions } from '../../src/main/brains/types'
import { waitGone } from '../../src/main/relay'
import { TaskRunner } from '../../src/main/tasks/runner'
import type { WatchProcess } from '../../src/main/tasks/processes'
import { until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// #52 首审意见 2：第一次收尾没收干净，心跳正在后台补收；这时退出，要等补收做完再走，不能扔下它。

const pids: number[] = []
afterEach(() => {
  for (const pid of pids.splice(0)) {
    try { process.kill(pid, 'SIGKILL') } catch { /* 已经没了 */ }
  }
  vi.unstubAllEnvs()
})

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

class StubbornBrain implements Brain {
  readonly id = 'claude' as const
  callback?: (e: BrainEvent) => void
  sent = false
  helper?: number
  constructor(private watch: WatchProcess) {}
  async open(): Promise<BrainInfo> { return { 脑: 'claude', 程序: 'fake', 版本: 'fake', 登录: '订阅', 计费: '订阅' } }
  async start(_o: StartOptions) { return { sessionId: 's', resumed: false } }
  async send(_p: string) { this.sent = true; return { turnId: 't' } }
  async interrupt() {}
  answer(_k: string, _a: AskAnswer) {}
  onEvent(cb: (e: BrainEvent) => void) { this.callback = cb }
  close() {
    // 关不掉的帮手：一直挂着，登记在这一件名下
    const p = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })
    if (p.pid) {
      pids.push(p.pid)
      this.helper = p.pid
    }
    this.watch(p.pid, true)
  }
}

it('心跳补收还没做完时退出：等补收收完再走，帮手不留在后台', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const place = tempPlace()
  writeEmployee(place.root, '甲', goodConfig({ 工作目录: '{根}/项目', 主脑: 'claude' }))
  fs.mkdirSync(path.join(place.root, '项目'))
  acceptGuard(place, '甲')
  let calls = 0
  let reclaimStarted = false
  // 第一次收尾：等它退的那一下直接说「没等到」（帮手还活着，这一次报没收干净）；
  // 心跳补收那一次：慢慢等 1.5 秒才把它收掉
  const wait = async (pid: number, stillOwned: () => boolean) => {
    calls++
    if (calls === 1) return false
    reclaimStarted = true
    await new Promise((r) => setTimeout(r, 1500))
    try { process.kill(pid, 'SIGKILL') } catch { /* 已经没了 */ }
    return waitGone(pid, stillOwned)
  }
  let watch!: WatchProcess
  const brain = new StubbornBrain((pid, owns) => watch(pid, owns))
  const lane = new TaskRunner(place, (_id, _kind, w) => { watch = w; return brain }, { wait })
  const run = lane.run({ employee: '甲', uuid: crypto.randomUUID(), instructions: '只做这一件', prompt: '收不掉' })
  await until(() => brain.sent)
  brain.callback?.({ t: 'turn-end', turnId: 't', 状态: '完成' } as BrainEvent)
  const result = await run
  expect(result?.exited).toBe(false)
  await until(() => reclaimStarted, 5000)
  await lane.shutdown()
  // 退出走完时补收也做完了：帮手已经收掉，这件活也放了
  expect(alive(brain.helper!)).toBe(false)
  expect(lane.busy('甲')).toBe(false)
}, 20000)
