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

// #52：收尾时按记号扫全机要零点几秒，扫到之后、杀掉之前，帮手又起了下一步，这一遍看不见。
// 机器一忙，这种「刚扫完又冒一个」会接连发生好几次（整套里五步脚本偶发挂就是它）。只扫固定两遍会漏，要扫到一个不剩为止。
// 这里把「刚杀掉、又冒出一个」做成必然：每收掉一个带记号的进程，就有一个新的带记号进程冒出来，一共冒 3 次。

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

class StragglerBrain implements Brain {
  readonly id = 'claude' as const
  callback?: (e: BrainEvent) => void
  sent = false
  constructor(private watch: WatchProcess, private spawnTagged: () => void) {}
  async open(): Promise<BrainInfo> { return { 脑: 'claude', 程序: 'fake', 版本: 'fake', 登录: '订阅', 计费: '订阅' } }
  async start(_o: StartOptions) { return { sessionId: 's', resumed: false } }
  async send(_p: string) { this.sent = true; return { turnId: 't' } }
  async interrupt() {}
  answer(_k: string, _a: AskAnswer) {}
  onEvent(cb: (e: BrainEvent) => void) { this.callback = cb }
  close() {
    // 登记过的帮手自己 100 毫秒后退出；它临走前起的那一步（带记号、另开进程组、没登记）只能靠按记号收
    const helper = spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 100)'], { detached: true, stdio: 'ignore' })
    if (helper.pid) pids.push(helper.pid)
    this.watch(helper.pid, true)
    this.spawnTagged()
  }
}

it('收尾按记号收的时候又接连冒出新的一步：接着扫，扫到一个不剩才算收完', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const place = tempPlace()
  writeEmployee(place.root, '甲', goodConfig({ 工作目录: '{根}/项目', 主脑: 'claude' }))
  fs.mkdirSync(path.join(place.root, '项目'))
  acceptGuard(place, '甲')
  let token = ''
  const tagged = new Set<number>()
  const spawnTagged = () => {
    const p = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      detached: true, stdio: 'ignore', env: { ...process.env, CREWDECK_TASK_TOKEN: token }
    })
    if (p.pid) {
      pids.push(p.pid)
      tagged.add(p.pid)
    }
  }
  let more = 3
  // 收掉一个带记号的进程之后，正好又冒出一个新的（扫完、杀完之间帮手起的下一步）
  const wait = async (pid: number, stillOwned: () => boolean) => {
    const gone = await waitGone(pid, stillOwned)
    if (tagged.has(pid) && more > 0) {
      more--
      spawnTagged()
    }
    return gone
  }
  let watch!: WatchProcess
  const brain = new StragglerBrain((pid, owns) => watch(pid, owns), spawnTagged)
  const lane = new TaskRunner(place, (_id, _kind, w, t) => { watch = w; token = t ?? ''; return brain }, { wait })
  const run = lane.run({ employee: '甲', uuid: crypto.randomUUID(), instructions: '只做这一件', prompt: '收尾又冒新的' })
  await until(() => brain.sent)
  await lane.shutdown()
  const result = await run
  expect(token).not.toBe('')
  // 第一次收尾就要收干净：冒出来的每一个都不许活过收尾
  expect(more).toBe(0)
  expect([...tagged].filter(alive)).toEqual([])
  expect(result?.exited).toBe(true)
}, 30000)
