/// <reference types="vite/client" />
import fs from 'node:fs'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import type { TaskRequest, TaskRunResult } from '../../src/main/tasks/runner'
import type { TaskTarget } from '../../src/main/tasks/scheduler'
import { writeBrainSetting } from '../../src/main/employees/brain-settings'
import { until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

async function setup() {
  const { root } = tempPlace()
  const target: TaskTarget = { employee: '甲', dir: writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' })), brain: 'claude' }
  const runs: Array<{ request: TaskRequest & { brain?: string }; end: (r: TaskRunResult) => void }> = []
  const runner = {
    run: vi.fn((request: TaskRequest) => new Promise<TaskRunResult>((end) => runs.push({ request, end }))),
    stop: vi.fn(), ready: () => true
  }
  const wake = vi.fn()
  const { TaskScheduler } = await import('../../src/main/tasks/scheduler')
  return { target, runs, wake, scheduler: new TaskScheduler(runner, { wake, mark: vi.fn() }) }
}

function submit(s: Awaited<ReturnType<typeof setup>>, drafts: unknown[]) {
  const turn = s.scheduler.begin(s.target, 'user')!
  s.scheduler.sent(turn)
  const dir = path.join(s.target.dir, '活', '投稿')
  fs.mkdirSync(dir, { recursive: true })
  drafts.forEach((d, i) => fs.writeFileSync(path.join(dir, `${i}.json`), JSON.stringify(d)))
  s.scheduler.finish(turn, { normal: true, spoken: false })
  const f = path.join(s.target.dir, '活', '台账.json')
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')).活 : []
}

const draft = (title: string, brain?: string) => ({ 版本: 1, 操作: '派出', 标题: title, 交代: '查', 方式: '只读', ...(brain ? { 大脑: brain } : {}) })

it('派给别的大脑：面板没给它选过模型就不接，告诉员工先去面板选', async () => {
  const s = await setup()
  const book = submit(s, [draft('交给 DeepSeek', 'dsh')])
  expect(book).toEqual([])
  expect(s.runs).toHaveLength(0)
  const ctx = s.scheduler.context(s.scheduler.begin(s.target, 'internal')!)
  expect(ctx).toMatch(/大脑面板/)
})

it('面板给它选过模型就派过去，接头按这件活的大脑开', async () => {
  const s = await setup()
  writeBrainSetting(s.target.dir, 'dsh', { 模型: 'deepseek-flash' })
  const book = submit(s, [draft('交给 DeepSeek', 'dsh'), draft('自己的大脑')])
  expect(book.map((t: { 大脑?: string }) => t.大脑)).toEqual(['dsh', undefined])
  await until(() => s.runs.length === 2)
  expect(s.runs.map((r) => r.request.brain)).toEqual(['dsh', undefined])
})

it('认不得的大脑名不接', async () => {
  const s = await setup()
  expect(submit(s, [draft('乱写', 'gpt')])).toEqual([])
})

it('说明书写清能派给哪些大脑', async () => {
  const s = await setup()
  writeBrainSetting(s.target.dir, 'zcode', { 模型: 'baiduqianfan/glm-5.3' })
  const { dispatchInstructions } = await import('../../src/main/tasks/instructions')
  const text = (dispatchInstructions as (dir: string, own?: string) => string)(s.target.dir, 'claude')
  expect(text).toMatch(/「大脑」/)
  expect(text).toContain('zcode')
  expect(text).not.toMatch(/可派[^\n]*dsh/)
})
