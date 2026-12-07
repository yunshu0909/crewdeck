/// <reference types="vite/client" />
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { AgyBrain } from '../../src/main/brains/agy'
import type { BrainEvent } from '../../src/main/brains/types'
import { acceptGuard } from '../../src/main/employees/guard'
import { Relay } from '../../src/main/relay'
import type { TaskRunner as Runner } from '../../src/main/tasks/runner'
import { fakeEnv, until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// cd-antigravity 首审（审核-1.md）意见 1、2、3、4、6 的复现：照检查员给的步骤各跑一遍。

const FAKE_AGY = fileURLToPath(new URL('../fakes/fake-agy.mjs', import.meta.url))
const modules = import.meta.glob<typeof import('../../src/main/tasks/runner')>('../../src/main/tasks/*.ts')
const brains: AgyBrain[] = []
const lanes: Runner[] = []
afterEach(async () => {
  for (const b of brains.splice(0)) b.close()
  await Promise.all(lanes.splice(0).map((lane) => lane.shutdown()))
  vi.unstubAllEnvs()
})

function make(f: ReturnType<typeof fakeEnv>, extra: Partial<ConstructorParameters<typeof AgyBrain>[2]> = {}) {
  const base = path.dirname(f.log)
  const brain = new AgyBrain(FAKE_AGY, f.env, { usage: path.join(base, '用量'), defaultsFile: path.join(base, '默认设置.json'), ...extra })
  brains.push(brain)
  const events: BrainEvent[] = []
  brain.onEvent((e) => events.push(e))
  return { brain, events }
}
const ended = (ev: BrainEvent[]) => ev.filter((e) => e.t === 'turn-end').length

it('意见 1：重开后只接上旧会话，面板选了等级再清空，下一句回到 agy 自己的默认', async () => {
  const f = fakeEnv()
  const first = make(f)
  await first.brain.open()
  const s = await first.brain.start({ cwd: f.mark, instructions: 'x' })
  first.brain.close()
  const again = make(f)
  await again.brain.open()
  await again.brain.probe!(f.mark, s.sessionId)
  await again.brain.start({ cwd: f.mark, instructions: 'x', resume: s.sessionId })
  await again.brain.setTurnSettings!({ 思考: 'low' }, () => false)
  await again.brain.send('一')
  await until(() => ended(again.events) === 1)
  await again.brain.setTurnSettings!({}, () => false)
  await again.brain.send('二')
  await until(() => ended(again.events) === 2)
  const turns = f.read().filter((l) => l.类 === '一轮')
  expect(turns.map((t) => t.思考)).toEqual(['low', 'high'])
})

it('意见 2：开会话一直不回，探的那一下按时报错，不一直挂着', async () => {
  const f = fakeEnv({ FAKE_AGY_NEW_HANG: '1' })
  const { brain } = make(f, { sessionWaitMs: 300 })
  await brain.open()
  await expect(brain.probe!(f.mark)).rejects.toThrow('Antigravity 开会话一直没回话，请稍后再试')
})

it('意见 6：重开时旧会话暂时接不上，探的那一下不新开空会话', async () => {
  const f = fakeEnv()
  const { brain } = make(f)
  await brain.open()
  await expect(brain.probe!(f.mark, 'agy-断线')).rejects.toThrow(/connection reset/)
  expect(f.read().filter((l) => l.类 === '新会话')).toHaveLength(0)
})

it('意见 4：员工在用 Antigravity、电脑上没装 agy：选中时记下怎么装，面板拿得到', async () => {
  const place = tempPlace()
  writeEmployee(place.root, '甲', goodConfig({ 主脑: 'agy', 工作目录: '{根}/项目' }))
  fs.mkdirSync(path.join(place.root, '项目'))
  acceptGuard(place, '甲')
  const missing = '找不到 Antigravity（agy）：在终端里运行 curl -fsSL https://antigravity.google/cli/install.sh | bash 装好，再运行一次 agy 用 Google 账号登录'
  const relay = new Relay(place, (() => { throw new Error(missing) }) as never, () => undefined)
  try {
    expect(await relay.prepare('甲')).toBeUndefined()
    expect(relay.startError('甲')).toBe(missing)
  } finally {
    relay.shutdown()
  }
})

it('意见 3：后台派给 Antigravity 的活额度用完，结案按 agy usage 说几号几点刷新', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const place = tempPlace()
  const dir = writeEmployee(place.root, '甲', goodConfig({ 主脑: 'agy', 工作目录: '{根}/项目' }))
  fs.mkdirSync(path.join(place.root, '项目'))
  acceptGuard(place, '甲')
  const f = fakeEnv()
  const { TaskRunner } = (await modules['../../src/main/tasks/runner.ts']!())
  const lane = new TaskRunner(place, (_employee, _brain, watch) => {
    const b = new AgyBrain(FAKE_AGY, f.env, { usage: path.join(place.state, 'agy', '用量') }, watch)
    return b
  }, { enabled: () => true })
  lanes.push(lane)
  const got = await lane.run({ employee: '甲', uuid: crypto.randomUUID(), instructions: '只做这一件', prompt: '额度' })
  expect(got?.normal).toBe(false)
  expect(got?.outcome.一句).toBe('额度用完了，2026-12-13 16:29 刷新（Antigravity 报的）')
  await got?.released
  expect(fs.existsSync(dir)).toBe(true)
}, 30_000)

it('复查意见 7：记下的默认模型 agy 后来下架了，重开接旧会话、选回「照它自己的设置」照常能发', async () => {
  const f = fakeEnv({ FAKE_AGY_MODELS: 'retired-model:Old' })
  const first = make(f)
  await first.brain.open()
  const s = await first.brain.start({ cwd: f.mark, instructions: 'x' })
  first.brain.close()
  f.env.FAKE_AGY_MODELS = 'new-model:New'
  const again = make(f)
  await again.brain.open()
  await again.brain.probe!(f.mark, s.sessionId)
  await again.brain.start({ cwd: f.mark, instructions: 'x', resume: s.sessionId })
  await again.brain.setTurnSettings!({ 模型: 'new-model' }, () => false)
  await again.brain.send('一')
  await until(() => ended(again.events) === 1)
  await again.brain.setTurnSettings!({}, () => false)
  await again.brain.send('二')
  await until(() => ended(again.events) === 2)
  expect(again.events.filter((e) => e.t === 'turn-end').map((e) => (e as { 状态: string }).状态)).toEqual(['完成', '完成'])
  expect(f.read().filter((l) => l.类 === '设置' && l.值 === 'retired-model')).toHaveLength(0)
  // 体检意见 8：记下的默认已经下架，面板不再把它当默认；
  // cd-model-lists 新规矩：没选模型时问 Antigravity 它现在的默认，面板标出问到的那个（new-model），不再留空
  const info = [...again.events].reverse().find((e) => e.t === 'info') as { info: { 默认模型?: string; 可选模型?: Array<{ id: string; 默认?: boolean }> } }
  expect(info.info.默认模型).toBe('new-model')
  expect(info.info.可选模型!.filter((m) => m.默认).map((m) => m.id)).toEqual(['new-model'])
})
