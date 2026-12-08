/// <reference types="vite/client" />
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import type { TaskRequest, TaskRunResult } from '../../src/main/tasks/runner'
import type { TaskTarget } from '../../src/main/tasks/scheduler'
import { dispatchInstructions } from '../../src/main/tasks/instructions'
import { until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// 老板 2026-12-07：后台活不设上限；同一目录会改的活能不能一起做归 Shipwright 管，Crewdeck 不排队

const schedulers = import.meta.glob<typeof import('../../src/main/tasks/scheduler')>('../../src/main/tasks/scheduler.ts')
const progressMods = import.meta.glob<typeof import('../../src/main/tasks/progress')>('../../src/main/tasks/progress.ts')

const dirOf = (name: string) => fs.mkdtempSync(path.join(os.tmpdir(), `crewdeck-nocap-${name}-`))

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
  return scheduler.finish(turn, { normal: true })
}

const states = (target: TaskTarget) =>
  JSON.parse(fs.readFileSync(path.join(target.dir, '活', '台账.json'), 'utf8')).活.map((t: { 状态: string }) => t.状态)

it('派几件就同时开工几件，不设两件的上限', async () => {
  const { target, runs, scheduler } = await setup()
  const read = (title: string) => ({ 版本: 1, 操作: '派出', 标题: title, 交代: '查', 方式: '只读' })
  submit(scheduler, target, ['一', '二', '三', '四', '五'].map((n) => read(`查${n}`)))
  await until(() => runs.length === 5)
  expect(states(target)).toEqual(['在做', '在做', '在做', '在做', '在做'])
})

it('同一目录、上下级目录里会改的活也不排队，一起开工', async () => {
  const { target, runs, scheduler } = await setup()
  const root = dirOf('同项目')
  fs.mkdirSync(path.join(root, 'src'))
  const change = (title: string, dir?: string) => ({ 版本: 1, 操作: '派出', 标题: title, 交代: '改', 方式: '会改', ...(dir ? { 目录: dir } : {}) })
  submit(scheduler, { ...target, work: root }, [change('改一', root), change('改二', root), change('改子目录', path.join(root, 'src')), change('没写目录')])
  await until(() => runs.length === 4)
  expect(states(target)).toEqual(['在做', '在做', '在做', '在做'])
})

it('派活说明不再叫员工把同一目录的活排成一次一件，分文件夹的建议照留', () => {
  const text = dispatchInstructions('/tmp/员工', 'claude')
  expect(text).not.toContain('一次做一件')
  expect(text).not.toContain('别的目录可以同时做')
  expect(text).toContain('每件给它自己的文件夹')
  expect(text).toContain('自己干活时别去改帮手正在改的文件夹')
})

it('排着的活不再说「等前一件做完」', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
  fs.mkdirSync(path.join(dir, '活'), { recursive: true })
  fs.writeFileSync(path.join(dir, '活', '台账.json'), JSON.stringify({
    版本: 1, 内部已接: 0, 已纠正: false,
    活: [{ 编号: 1, UUID: '00000000-0000-4000-8000-000000000001', 标题: '查一', 交代: '查', 方式: '只读', 状态: '排队', 子轮: 1, 已交给: 0, 顺序: 1 }]
  }))
  const module = await progressMods['../../src/main/tasks/progress.ts']!()
  const tray = module.readTray(dir, 'claude')
  expect(JSON.stringify(tray)).not.toContain('等前一件做完')
  expect(tray?.任务[0]).toMatchObject({ 状态: '排着' })
})
