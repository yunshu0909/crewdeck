/// <reference types="vite/client" />
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { TaskRequest, TaskRunResult } from '../../src/main/tasks/runner'
import type { TaskTarget } from '../../src/main/tasks/scheduler'
import { until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// 老板 2026-12-07（问题池 76，「76 都 A」）：一轮最多 8 份去掉，有效、不重复的派活稿全部进台账；
// 老板 2026-12-28（问题池 144，「干掉 不要这个规范了」）：老板不在时员工最多自己派 6 件那道也去掉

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

it('老板不在时员工自己派也不设件数：连着几轮派 9 件又 9 件全收，不叫老板发话', async () => {
  const { target, runs, scheduler, wake, mark } = await setup()
  for (const round of ['一', '二']) {
    const turn = scheduler.begin(target, 'internal')!
    titles.forEach((title, i) => post(target, `${round}${String(i + 1).padStart(2, '0')}.json`, read(round + title)))
    scheduler.finish(turn, { normal: true })
  }
  expect(book(target).活.map((t: { 标题: string }) => t.标题)).toEqual([...titles.map((t) => '一' + t), ...titles.map((t) => '二' + t)])
  await until(() => runs.length === 18)
  expect(wake).not.toHaveBeenCalled()
  expect(mark).not.toHaveBeenCalled()
})

it('升级时老台账正停在 6 件上：不用老板再说一次，直接能接着派；那一栏原样留着给旧版读', async () => {
  const { target, runs, scheduler } = await setup()
  fs.mkdirSync(path.join(target.dir, '活'), { recursive: true })
  fs.writeFileSync(path.join(target.dir, '活', '台账.json'), JSON.stringify({ 版本: 1, 内部已接: 6, 已纠正: true, 活: [] }))
  const turn = scheduler.begin(target, 'internal')!
  post(target, '01.json', read('第七件'))
  scheduler.finish(turn, { normal: true })
  await until(() => runs.length === 1)
  expect(book(target).活.map((t: { 标题: string }) => t.标题)).toEqual(['第七件'])
  expect(Number.isSafeInteger(book(target).内部已接)).toBe(true)
})
