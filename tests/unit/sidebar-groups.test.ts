import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { appendEntry } from '../../src/main/conversation/log'
import { SidebarState } from '../../src/main/sidebar'
import { writeBook, type TaskRecord } from '../../src/main/tasks/ledger'
import { actionsFor, workload } from '../../src/renderer/components/sidebarModel'
import type { EmployeeSummary } from '../../src/shared/types'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

const relay = {
  keyCard: () => undefined,
  pendingCards: () => [] as string[],
  status: () => '在干活' as const,
  questionSeq: (): number | undefined => undefined
}
const person: EmployeeSummary = {
  id: '甲', 名字: '甲', 头衔: '', 颜色: '', 问题: [], 核对: { 状态: '一致' }, 状态: '在干活'
}
const task = (n: number, changes: Partial<TaskRecord>): TaskRecord => ({
  编号: n, UUID: '00000000-0000-4000-8000-' + String(n).padStart(12, '0'),
  标题: '第' + n + '件', 方式: '只读', 交代: '', 子轮: 1, 已交给: 1, 顺序: n, 状态: '在做', ...changes
})
function fixture() {
  const place = tempPlace()
  const dir = writeEmployee(place.root, '甲', goodConfig())
  const file = path.join(place.root, '验收.html')
  fs.writeFileSync(file, '验收')
  const save = (活: TaskRecord[], 老板上次发话?: string) =>
    writeBook(dir, { 版本: 1, 内部已接: 0, 已纠正: false, 活, 老板上次发话 })
  return { place, dir, file, save }
}

it('同时等验收和在忙，合计本人、后台，不算排队，重新读取仍用最早开工时间', () => {
  const { place, dir, file, save } = fixture()
  const oldest = new Date(Date.now() - 3 * 3600000)
  const start = new Date(Date.now() - 60000)
  appendEntry(dir, '标记', '开始', start)
  save([
    task(1, { 经过: [{ 时间: oldest.toISOString(), 状态: '在做' }] }),
    task(2, { 状态: '排队' }),
    task(3, { 状态: '做完', 验收页: file, 结束: new Date().toISOString() })
  ])
  const employee = { ...person, 后台活: 2, 后台在做: ['第一件'] }
  for (const state of [new SidebarState(place, () => false), new SidebarState(place, () => false)]) {
    const info = state.read('甲', relay)
    expect(workload(employee, info)).toEqual({ count: 2, start: oldest.getTime() })
    expect(workload(person, info)).toEqual({ count: 1, start: start.getTime() })
    expect(actionsFor([employee], { 甲: info }, [])).toMatchObject([{ label: '验收', page: file }])
  }
})

it('按做完时间收起，即使还没汇报。分身发话不影响其他员工，例行任务不是老板发话', () => {
  const { place, dir, file, save } = fixture()
  const end = new Date(Date.now() - 5000)
  const done = task(1, { 状态: '做完', 验收页: file, 结束: end.toISOString(), 未交代: true })
  save([done])
  appendEntry(dir, '你', '自动检查', new Date(), { 例行任务: { 事: '检查' } })
  const state = new SidebarState(place, () => false)
  const info = state.read('甲', relay)
  const clone = { ...person, id: '分身', 分身: { 本人: '甲', 编号: 2 } }
  const other = { ...person, id: '乙' }
  expect(actionsFor([person, other, clone], {
    甲: info, 乙: info, 分身: { actions: [], spoke: Date.now() }
  }, []).map(a => a.employee.id)).toEqual(['乙'])
  save([done], new Date().toISOString())
  expect(state.read('甲', relay).actions).toEqual([])
})

it('多张确认卡、回问和后台问句分别定位，答过的卡消失，同一条问题不重复', () => {
  const { place, dir, save } = fixture()
  const q = appendEntry(dir, '员工', '选哪一个？')
  appendEntry(dir, '确认', { 卡: 'a', 状态: '等你', 理由: '创建目录' })
  appendEntry(dir, '确认', { 卡: 'b', 状态: '等你', 问题: [{ 问题: '用哪种颜色？' }] })
  const taskQuestion = appendEntry(dir, '员工', '要加封面吗？')
  save([task(1, { 状态: '卡住', 等老板定: '要加封面吗？' })])
  const state = new SidebarState(place, () => false)
  const pending = ['a', 'b']
  const read = () => state.read('甲', { ...relay, pendingCards: () => pending, questionSeq: () => q.序号 }).actions
  expect(read().map(a => a.text)).toEqual(['选哪一个？', '创建目录', '用哪种颜色？', '要加封面吗？'])
  pending.shift()
  expect(read().map(a => a.seq)).toEqual([q.序号, 3, taskQuestion.序号])
})

it('缺页、坏账不挡对话，是否看过验收页只认共享记录，不受旧标记和交付时间影响', () => {
  const { place, file, dir, save } = fixture()
  const done = task(1, { 状态: '做完', 验收页: file, 结束: new Date().toISOString() })
  save([done, task(2, { 状态: '做完', 验收页: file + '.missing' })])
  let seen = false
  const state = new SidebarState(place, page => page === file && seen)
  expect(state.read('甲', relay).actions).toHaveLength(1)
  seen = true
  expect(state.read('甲', relay).actions).toEqual([])
  save([{ ...done, 结束: new Date(Date.now() + 1000).toISOString() }])
  expect(state.read('甲', relay).actions).toEqual([])
  seen = false
  appendEntry(dir, '标记', '你打开了 ' + file + '（这一版指纹 12345678）', new Date(Date.now() + 2000))
  expect(state.read('甲', relay).actions).toHaveLength(1)
  fs.writeFileSync(path.join(dir, '活', '台账.json'), '{')
  expect(state.read('甲', relay).actions).toEqual([])
})

it('选择题只显示待答队列指向的那道，打字回答后员工回话，旧选项不再挂在侧栏', () => {
  const { place, dir } = fixture()
  const ask = (标题: string) => appendEntry(dir, '员工', 标题, new Date(), {
    选择: [{ 标题, 选项: ['白色', '红色'] }]
  })
  const first = ask('船帆用哪种颜色？')
  const state = new SidebarState(place, () => false)
  const read = (seq?: number) => state.read('甲', { ...relay, questionSeq: () => seq }).actions
  expect(read(first.序号)).toMatchObject([{ seq: first.序号 }])
  appendEntry(dir, '你', '都不要，用绿色')
  appendEntry(dir, '员工', '好的，船帆改用绿色。')
  expect(read()).toEqual([])
  const next = ask('船身用哪种颜色？')
  expect(read(next.序号)).toMatchObject([{ seq: next.序号, text: '船身用哪种颜色？' }])
})

it('请存只显示当前卡的名称和变量名，替换不叠加，关掉后从摘要消失', () => {
  const { place } = fixture()
  const state = new SidebarState(place, () => false)
  const card = { id: 'a', name: '语音', variable: 'VOICE_API_KEY', previous: '旧名称', expected: 123 }
  const read = () => state.read('甲', { ...relay, status: () => '等你确认', keyCard: () => card }).actions
  expect(read()).toEqual([{ label: '存密钥', text: '语音 · VOICE_API_KEY', at: expect.any(Number) }])
  card.name = '新语音服务'
  expect(read().map(a => a.text)).toEqual(['新语音服务 · VOICE_API_KEY'])
  card.id = 'b'
  card.variable = 'SPEECH_KEY'
  expect(read().map(a => a.text)).toEqual(['新语音服务 · SPEECH_KEY'])
  expect(state.read('甲', relay).actions).toEqual([])
})
