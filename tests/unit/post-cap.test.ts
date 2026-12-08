/// <reference types="vite/client" />
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { TaskRequest, TaskRunResult } from '../../src/main/tasks/runner'
import type { TaskTarget } from '../../src/main/tasks/scheduler'
import { until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// 老板 2026-12-07（问题池 76，「76 都 A」）：一轮最多 8 份去掉，有效、不重复的派活稿全部进台账；
// 老板不在时员工最多自己派 6 次那道留着

const schedulers = import.meta.glob<typeof import('../../src/main/tasks/scheduler')>('../../src/main/tasks/scheduler.ts')

afterEach(() => vi.unstubAllEnvs())

async function setup() {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { root } = tempPlace()
  const target: TaskTarget = { employee: '甲', dir: writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' })), brain: 'claude' }
  const runs: Array<{ request: TaskRequest; end: (r: TaskRunResult) => void }> = []
  const runner = {
    run: vi.fn((request: TaskRequest) => new Promise<TaskRunResult>((end) => runs.push({ request, end }))),
    stop: vi.fn(),
    ready: () => true
  }
  const wake = vi.fn()
  const mark = vi.fn()
  const module = await schedulers['../../src/main/tasks/scheduler.ts']!()
  const scheduler = new module.TaskScheduler(runner, { wake, mark })
  return { target, runs, scheduler, wake, mark }
}

const read = (title: string) => ({ 版本: 1, 操作: '派出', 标题: title, 交代: '查', 方式: '只读' })

function post(target: TaskTarget, name: string, input: unknown) {
  const dir = path.join(target.dir, '活', '投稿')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, name), JSON.stringify(input))
}

const book = (target: TaskTarget) => JSON.parse(fs.readFileSync(path.join(target.dir, '活', '台账.json'), 'utf8'))

const titles = Array.from({ length: 9 }, (_, i) => `查第${i + 1}处`)

it('老板发话的一轮里派 9 件：9 件全部进台账、全部开工，不退回第 9 件', async () => {
  const { target, runs, scheduler, wake, mark } = await setup()
  const turn = scheduler.begin(target, 'user')!
  scheduler.sent(turn)
  titles.forEach((title, i) => post(target, `${String(i + 1).padStart(2, '0')}.json`, read(title)))
  expect(scheduler.finish(turn, { normal: true })).toBe(true)
  expect(book(target).活.map((t: { 标题: string }) => t.标题)).toEqual(titles)
  await until(() => runs.length === 9)
  expect(book(target).活.map((t: { 状态: string }) => t.状态)).toEqual(Array(9).fill('在做'))
  // 没有退回：不叫醒员工补救，也不在对话页记「没派出去」
  expect(wake).not.toHaveBeenCalled()
  expect(mark).not.toHaveBeenCalled()
})

it('多于 8 份时单份照旧校验、重复照旧只收一份：坏稿退回，其余有效的全收', async () => {
  const { target, runs, scheduler, wake } = await setup()
  const turn = scheduler.begin(target, 'user')!
  scheduler.sent(turn)
  titles.forEach((title, i) => post(target, `${String(i + 1).padStart(2, '0')}.json`, read(title)))
  post(target, '10-重复.json', read(titles[0]!))
  post(target, '11-坏方式.json', { ...read('坏方式'), 方式: '读写' })
  scheduler.finish(turn, { normal: true })
  expect(book(target).活.map((t: { 标题: string }) => t.标题)).toEqual(titles)
  await until(() => runs.length === 9)
  expect(wake).toHaveBeenCalledTimes(1)
  const fix = scheduler.begin(target, 'internal')!
  const material = scheduler.context(fix)
  expect(material).toContain('「坏方式」没派出去')
  expect(material).not.toContain('一轮最多')
})

it('老板不在时员工自己派的 6 次那道照旧：内部轮派 9 件只接 6 件', async () => {
  const { target, runs, scheduler } = await setup()
  const turn = scheduler.begin(target, 'internal')!
  titles.forEach((title, i) => post(target, `${String(i + 1).padStart(2, '0')}.json`, read(title)))
  scheduler.finish(turn, { normal: true })
  expect(book(target).活.map((t: { 标题: string }) => t.标题)).toEqual(titles.slice(0, 6))
  expect(book(target).内部已接).toBe(6)
  await until(() => runs.length === 6)
  const fix = scheduler.begin(target, 'internal')!
  expect(scheduler.context(fix)).toContain('先向老板汇报，等老板发话再接新活')
})
