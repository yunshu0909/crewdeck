import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { DshBrain, dshPatch } from '../../src/main/brains/dsh'
import type { BrainEvent } from '../../src/main/brains/types'
import { doingLine, doingParts, type LiveView } from '../../src/renderer/components/Timeline'
import { stepNote, stepNotes } from '../../src/renderer/components/Cards'
import { fakeEnv, until } from './brain-helpers'

// #40：DSH 的步骤按它报的工具种类分（kind 固定 other，工具名在 title），读文件不再显示成刚改完文件

const FAKE_DSH = fileURLToPath(new URL('../fakes/fake-dsh.mjs', import.meta.url))
const T = 1_700_000_000_000
let brain: DshBrain | undefined
afterEach(() => brain?.close())

async function boot() {
  const f = fakeEnv()
  const home = path.join(f.mark, '..', 'dsh-home')
  const creds = path.join(f.mark, '..', 'creds.yaml')
  fs.writeFileSync(creds, 'x') // 只为「有没有」；接头不读它
  const patch = path.join(f.mark, '..', 'patch.yml')
  fs.writeFileSync(patch, dshPatch(creds))
  brain = new DshBrain(FAKE_DSH, f.env, { home, patch, credentials: creds })
  const events: BrainEvent[] = []
  brain.onEvent((e) => events.push(e))
  await brain.open()
  await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
  return { f, events }
}

describe('#40 DSH 读文件的步骤显示成读', () => {
  it('R1 按工具种类分：read 是读文件，write/edit 还是改文件，bash 还是命令', async () => {
    const { events } = await boot()
    await brain!.send('步骤种类')
    await until(() => events.some((e) => e.t === 'turn-end'))
    const starts = events.filter((e): e is Extract<BrainEvent, { t: 'step-start' }> => e.t === 'step-start')
    expect(starts.map((e) => [e.种类, e.标题])).toEqual([
      ['读文件', '/演练项目/读.txt'],
      ['改文件', '/演练项目/写.txt'],
      ['改文件', '/演练项目/改.txt'],
      ['命令', 'ls']
    ])
    const ends = events.filter((e): e is Extract<BrainEvent, { t: 'step-end' }> => e.t === 'step-end')
    expect(ends.map((e) => e.种类)).toEqual(['读文件', '改文件', '改文件', '命令'])
  })

  it('R2 正在读、刚读完：那一行说读，不说改完', () => {
    const running: LiveView = { text: '', n: 2, steps: [{ itemId: 'a', 种类: '读文件', 标题: '1.txt', 最后一行: '', 第: 2 }] }
    expect(doingLine(running, T)).toBe('读文件 1.txt · 第 2 步')
    const done: LiveView = { text: '', steps: [], n: 2, last: { 种类: '读文件', 标题: '1.txt', 结束: T } }
    expect(doingLine(done, T + 500)).toBe('刚读完文件 1.txt · 第 2 步')
    expect(doingParts(done, T + 500, true)).toEqual({ st: '读完', what: '1.txt', tail: '第 2 步' })
    const bad: LiveView = { text: '', steps: [], n: 2, last: { 种类: '读文件', 标题: '1.txt', 结束: T, 结果: '没做成' } }
    expect(doingLine(bad, T + 500)).toBe('读文件没做成 1.txt · 第 2 步')
  })

  it('R3 编辑器工具按子命令分：view 是读，create/str_replace/insert 是改；标题都写目标文件', async () => {
    const { events } = await boot()
    await brain!.send('查看文件工具')
    await until(() => events.some((e) => e.t === 'turn-end'))
    const starts = events.filter((e): e is Extract<BrainEvent, { t: 'step-start' }> => e.t === 'step-start')
    expect(starts.map((e) => [e.种类, e.标题])).toEqual([
      ['读文件', '/演练项目/说明.txt'],
      ['改文件', '/演练项目/新建.txt'],
      ['改文件', '/演练项目/替换.txt'],
      ['改文件', '/演练项目/插入.txt']
    ])
    const ends = events.filter((e): e is Extract<BrainEvent, { t: 'step-end' }> => e.t === 'step-end')
    expect(ends.map((e) => [e.种类, e.标题])).toEqual(starts.map((e) => [e.种类, e.标题]))
  })

  it('R4 过程摘要：没读完的读文件也要写出来，不只剩「读文件 …」', () => {
    expect(stepNote({ 种类: '读文件', 标题: '1.txt', 结果: '没跑完' })).toBe('读文件 1.txt（没跑完）')
    expect(stepNote({ 种类: '读文件', 标题: '1.txt', 结果: '做完了' })).toBe('读文件 1.txt')
    expect(stepNote({ 种类: '命令', 标题: 'sleep 20', 结果: '失败' })).toBe('跑命令 sleep 20（没做成）')
  })

  it('R5 有进度行时，被打断的读文件步骤也要列出来', () => {
    const done = { 内容: { 种类: '读文件', 标题: '1.txt', 结果: '做完了' } }
    const cut = { 内容: { 种类: '读文件', 标题: '2.txt', 结果: '没跑完' } }
    expect(stepNotes([], [done, cut])).toEqual(['读文件 1.txt', '读文件 2.txt（没跑完）'])
    expect(stepNotes(['进度：先报一句'], [done, cut])).toEqual(['进度：先报一句', '读文件 2.txt（没跑完）'])
    expect(stepNotes(['进度：先报一句'], [done])).toEqual(['进度：先报一句'])
  })

  it('R6 停下时 DSH 先报工具失败：记成没跑完，不是没做成；这一轮按被打断收', async () => {
    const { events } = await boot()
    await brain!.send('中止读取')
    await until(() => events.some((e) => e.t === 'step-start'))
    await brain!.interrupt()
    await until(() => events.some((e) => e.t === 'turn-end'))
    const end = events.find((e): e is Extract<BrainEvent, { t: 'step-end' }> => e.t === 'step-end')
    expect(end?.结果).toBe('没跑完')
    expect(events.find((e): e is Extract<BrainEvent, { t: 'turn-end' }> => e.t === 'turn-end')?.状态).toBe('被打断')
  })
})
