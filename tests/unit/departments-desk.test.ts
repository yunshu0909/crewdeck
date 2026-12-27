import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Departments } from '../../src/main/employees/departments'
import { DeptDesk, NEW, PLAN } from '../../src/renderer/components/departments/desk'
import { deptOf, dropAt, doingShown, findDepts, findPeople, likeDept, marks, NONE, reordered, searchOrder, twoLines } from '../../src/renderer/components/departments/model'
import type { DeptAsk, DeptDraft } from '../../src/shared/departments'
import type { EmployeeSummary } from '../../src/shared/types'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// #147 窗口端：接真的存储，只替掉「让总管分」。规-/动-/留- 是小需求里的行号。

const emp = (id: string, more: Partial<EmployeeSummary> = {}): EmployeeSummary => ({ id, 名字: id, 头衔: '', 颜色: '', 问题: [], 核对: { 状态: '一致' }, ...more })
const chief = emp('总管', { 总管: true, 头衔: '管人' })
let place: ReturnType<typeof tempPlace>
let D: Departments
let desk: DeptDesk
let ask: DeptAsk
let finish: (d: DeptDraft) => void
let stop: () => Promise<void>
const person = (id: string) => D.people().find(p => p.员工 === id)!
const home = (id: string) => { const d = deptOf(desk.view.state, id); return d === NONE ? NONE : desk.nameOf(d) }
const build = async (name: string, ...ids: string[]) => {
  desk.openNew()
  desk.editPage({ 名字: name })
  for (const id of ids) desk.toggle(person(id))
  await desk.save()
  return desk.view.state.部门.find(d => d.名字 === name)!.id
}
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  place = tempPlace()
  for (const id of ['总管', '甲', '乙', '丙', '丁']) writeEmployee(place.root, id, goodConfig({ 名字: id }))
  D = new Departments(place, () => '总管')
  ask = { 能: true, 发给: 'Claude', 直接: true, 凭据: 'k', 人数: 4, 读不出: 0 }
  stop = vi.fn(async () => finish?.({ 成: false, 原因: '停下了', 停了: true }))
  desk = new DeptDesk({
    departments: async () => D.read(), departmentsAct: async a => D.act(a), departmentsAsk: async () => ask,
    departmentsDraft: () => new Promise(r => { finish = r }), departmentsStop: stop
  }, () => undefined)
  desk.emps = [chief, ...['甲', '乙', '丙', '丁'].map(id => emp(id)), emp('甲-2', { 名字: '甲 · 2', 分身: { 本人: '甲', 编号: 2 } })]
  await desk.load()
})
afterEach(() => { vi.useRealTimers() })

test('规-03 没分过就没有那条；建好才出现，选中新的；撤销又变回去', async () => {
  expect(desk.rail).toBe(false)
  const id = await build('写作', '甲', '乙')
  expect(desk.rail).toBe(true)
  expect(desk.view.tab).toBe(id)
  expect(desk.page).toBeUndefined()
  expect(desk.view.tips.撤销).toMatchObject({ 话: '建好「写作」，放进 2 人', 撤销: 1 })
  await desk.undo()
  expect(desk.rail).toBe(false)
  expect(desk.view.tab).toBe('')
})

test('规-01 规-04 分身跟本人；都归好了「没分部门」消失，正看着它就回全部', async () => {
  await build('写作', '甲', '乙', '丙')
  expect(desk.tabs.at(-1)).toMatchObject({ id: NONE })
  desk.pick(NONE)
  expect(['甲', '丁'].map(id => desk.shows(id))).toEqual([false, true])
  await desk.move(desk.who('丁'), desk.view.state.部门[0]!.id)
  expect(desk.tabs).toHaveLength(1)
  expect(desk.view.tab).toBe('')
})

test('去看谁都不换部门：别的部门的人、分身、总管、刚开的分身；自己点左边才换', async () => {
  const id = await build('写作', '甲')
  for (const who of ['甲', '甲-2', '总管', '乙', '乙-2']) {
    desk.reveal(who)
    expect(desk.view.tab, who).toBe(id)
  }
  expect(desk.shows('乙')).toBe(false)
  desk.pick('')
  desk.reveal('甲')
  expect(desk.view.tab).toBe('')
  desk.pick(NONE)
  desk.reveal('甲')
  expect(desk.view.tab).toBe(NONE)
})

test('动-04 没弄完走开：填的都在，提示和小点都能找回；没填东西的不留', async () => {
  desk.openNew()
  desk.reveal('甲')
  expect(desk.view.pages).toEqual({})
  expect(desk.view.tips).toEqual({})
  desk.openNew()
  desk.editPage({ 名字: '写' })
  desk.toggle(person('乙'))
  desk.reveal('甲')
  expect(desk.page).toBeUndefined()
  expect(desk.kept(NEW)).toBe(true)
  expect(desk.view.tips.接着).toMatchObject({ 话: '新部门还没建完', 接着: NEW })
  vi.advanceTimersByTime(9000)
  expect(desk.view.tips).toEqual({})
  desk.openNew()
  expect(desk.page).toMatchObject({ 名字: '写', 加: [{ 员工: '乙' }] })
  desk.cancel()
  expect(desk.view.pages).toEqual({})
})

test('规-02 名字不行停在这页，选好的还在', async () => {
  await build('写作')
  desk.openNew()
  desk.editPage({ 名字: ' 写作 ' })
  desk.toggle(person('甲'))
  await desk.save()
  expect(desk.page).toMatchObject({ 错: '已经有「写作」了，换一个名字', 加: [{ 员工: '甲' }] })
  desk.editPage({ 名字: '设计' })
  expect(desk.page).toMatchObject({ 错: undefined })
  await desk.save()
  expect(home('甲')).toBe('设计')
})

test('动-05 改名加人减人一次存；没改什么就不说能撤销；删掉的人进没分部门', async () => {
  const id = await build('写作', '甲', '乙')
  await build('设计', '丙')
  desk.hush('撤销')
  desk.openEdit(id)
  await desk.save()
  expect(desk.view.tips).toEqual({})
  desk.openEdit(id)
  desk.editPage({ 名字: '文案' })
  desk.toggle(person('甲'))
  desk.toggle(person('丙'))
  await desk.save()
  expect([home('甲'), home('乙'), home('丙')]).toEqual([NONE, '文案', '文案'])
  desk.openEdit(id)
  await desk.remove()
  expect(desk.view.tips.撤销).toMatchObject({ 话: '删掉了「文案」，2 个人在「没分部门」' })
  expect(home('乙')).toBe(NONE)
  await desk.undo()
  expect(home('乙')).toBe('文案')
})

test('右键直接删：不用打开那一页；删的是别的部门，左边和正填着的页都不动；撤销连位置和人都回来', async () => {
  const a = await build('写作', '甲', '乙')
  const b = await build('设计', '丙')
  const dept = (id: string) => desk.view.state.部门.find(d => d.id === id)!
  desk.openNew()
  desk.editPage({ 名字: '新的' })
  desk.toggle(person('丁'))
  await desk.remove(dept(a))
  expect(desk.view.tips.撤销).toMatchObject({ 话: '删掉了「写作」，2 个人在「没分部门」' })
  expect([home('甲'), home('丙')]).toEqual([NONE, '设计'])
  expect(desk.view.tab).toBe(b)
  expect(desk.view.open).toBe(NEW)
  expect(desk.page).toMatchObject({ 名字: '新的', 加: [{ 员工: '丁' }] })
  await desk.undo()
  expect(desk.view.state.部门.map(d => d.名字)).toEqual(['写作', '设计'])
  expect([home('甲'), home('乙')]).toEqual(['写作', '写作'])
  // 正看着的、正开着的就是它：回全部，那页关掉
  desk.cancel()
  desk.openEdit(b)
  await desk.remove(dept(b))
  expect([desk.view.tab, desk.view.open]).toEqual(['', undefined])
  // 删光了变回一列，最后这次也能撤
  await desk.remove(dept(a))
  expect(desk.rail).toBe(false)
  expect(desk.view.tips.撤销).toMatchObject({ 话: '删掉了「写作」' })
  await desk.undo()
  expect(home('甲')).toBe('写作')
})

test('右键菜单开着时那个部门变过，或没存上：不删，底下说原因', async () => {
  const a = await build('写作', '甲')
  const seen = desk.view.state.部门[0]!
  await desk.move(desk.who('乙'), a)
  await desk.remove(seen)
  expect(home('甲')).toBe('写作')
  expect(desk.view.tips.话).toMatchObject({ 话: '这个部门刚才变过，没删。看一下现在的，要删就再点一次' })
  const act = vi.spyOn(D, 'act').mockImplementation(() => { throw new Error('盘满了') })
  await desk.remove(desk.view.state.部门[0]!)
  act.mockRestore()
  expect(desk.view.tips.话).toMatchObject({ 话: '没存上，部门还是原来的样子，再试一次' })
  expect([home('甲'), home('乙')]).toEqual(['写作', '写作'])
})

test('右键删别的部门时记录刚好读不出：没删，正在改的那页和收起来的草稿都还在，恢复后接着用', async () => {
  const a = await build('写作', '甲')
  const b = await build('设计', '乙')
  desk.openNew()
  desk.editPage({ 名字: '新的' })
  desk.openEdit(a) // 「新部门」收起来
  desk.editPage({ 名字: '文案', 找: '丁' })
  desk.toggle(person('丁'))
  const mine = desk.page
  const seen = desk.view.state.部门.find(d => d.id === b)!
  const dir = path.join(place.state, '部门')
  const file = path.join(dir, fs.readdirSync(dir).find(f => f.endsWith('.json'))!)
  fs.chmodSync(file, 0)
  await desk.remove(seen)
  fs.chmodSync(file, 0o600)
  expect(desk.view.tips.话).toMatchObject({ 话: '部门的记录这会儿读不出来，没改成' })
  expect(desk.page).toEqual(mine)
  await desk.load()
  expect(desk.view.state.部门.map(d => d.名字)).toEqual(['写作', '设计'])
  expect(desk.page).toEqual(mine)
  expect(desk.kept(NEW)).toBe(true)
  await desk.remove(seen)
  expect(home('乙')).toBe(NONE)
  expect(desk.page).toEqual(mine)
  await desk.undo()
  expect(desk.page).toEqual(mine)
  await desk.save()
  expect([home('甲'), home('丁'), home('乙')]).toEqual(['文案', '文案', '设计'])
})

test('读不出刚恢复、还没重读就存：没改东西不给「撤销」，不会撤掉前一笔；真改了只撤这一次', async () => {
  const a = await build('写作', '甲')
  await build('设计', '乙')
  await build('运营', '丙')
  const names = () => D.read().部门.map(d => d.名字)
  const dir = path.join(place.state, '部门')
  const file = path.join(dir, fs.readdirSync(dir).find(f => f.endsWith('.json'))!)
  const miss = async () => {
    desk.hush('撤销')
    const seen = desk.view.state.部门.find(d => d.名字 === '设计')!
    fs.chmodSync(file, 0)
    await desk.remove(seen)
    fs.chmodSync(file, 0o600)
  }
  desk.openEdit(a)
  await miss()
  await desk.save()
  expect(desk.view.tips.撤销).toBeUndefined()
  await desk.undo()
  expect(names()).toEqual(['写作', '设计', '运营'])
  desk.openEdit(a)
  await miss()
  desk.editPage({ 名字: '文案' })
  await desk.save()
  expect(names()).toEqual(['文案', '设计', '运营'])
  await desk.undo()
  expect(names()).toEqual(['写作', '设计', '运营'])
})

test('填的时候人被挪走：第一次不照旧的来、说清楚，再点一次按最新的；换过人的要重选', async () => {
  const a = await build('写作', '甲')
  const b = await build('设计', '乙')
  desk.openNew()
  desk.editPage({ 名字: '新的' })
  desk.toggle(person('甲'))
  desk.toggle(person('丙'))
  D.act({ 做: '挪', 人: { ...person('甲'), 从: a }, 到: b })
  await desk.save()
  expect(desk.page).toMatchObject({ 错: expect.stringContaining('甲') })
  await desk.save()
  expect(home('甲')).toBe('新的')
  desk.openNew()
  desk.editPage({ 名字: '再来' })
  desk.toggle(person('丁'))
  fs.renameSync(path.join(place.root, '员工', '丁'), path.join(place.root, '旧丁'))
  writeEmployee(place.root, '丁', goodConfig({ 名字: '丁' }))
  await desk.save()
  expect(desk.page).toMatchObject({ 错: expect.stringContaining('丁'), 加: [] })
})

test('规-11 各说各的：能撤销、能接着弄的都留着；又变过就收掉撤不了的那句', async () => {
  const a = await build('写作', '甲')
  await build('设计', '乙')
  desk.openEdit(a)
  await desk.remove()
  desk.openNew()
  desk.editPage({ 名字: '新的' })
  desk.reveal('乙')
  desk.tip({ 话: '没换成' })
  expect(Object.values(desk.view.tips).map(t => t.话)).toEqual(['删掉了「写作」，1 个人在「没分部门」', '新部门还没建完', '没换成'])
  await desk.undo()
  expect(home('甲')).toBe('写作')
  expect(desk.view.tips.接着).toBeTruthy()
  desk.resume(NEW)
  desk.cancel()
  await desk.move(desk.who('丙'), a)
  expect(desk.view.tips.撤销).toBeTruthy()
  await desk.sort(a, null)
  expect(desk.view.tips.撤销).toBeUndefined()
})

test('改到一半他被挪走，回来又勾上：照看见的存，不会两头都没有', async () => {
  const a = await build('写作', '甲')
  const b = await build('设计', '乙')
  desk.openEdit(a)
  desk.toggle(person('甲'))
  desk.reveal('乙')
  await desk.move(desk.who('甲'), b)
  desk.resume(a)
  desk.toggle(person('甲'))
  const page = desk.page as Extract<NonNullable<typeof desk.page>, { 类: '部门' }>
  expect([page.加.length, page.减.length, desk.chosen(page).length]).toEqual([1, 0, 1])
  await desk.save()
  expect(home('甲')).toBe('写作')
})

test('新部门选了他，他又被移出原来的部门：第一次先说清楚，不直接带走', async () => {
  const a = await build('写作', '甲')
  desk.openNew()
  desk.editPage({ 名字: '新的' })
  desk.toggle(person('甲'))
  desk.openEdit(a)
  desk.toggle(person('甲'))
  await desk.save()
  desk.openNew()
  await desk.save()
  expect(desk.page).toMatchObject({ 错: expect.stringContaining('甲') })
  expect(home('甲')).toBe(NONE)
  await desk.save()
  expect(home('甲')).toBe('新的')
})

test('改名撤销了，开着的那页跟着变回去；自己正改着名的不动，删的时候先说清楚', async () => {
  const a = await build('写作', '甲')
  desk.openEdit(a)
  desk.editPage({ 名字: '文案' })
  await desk.save()
  desk.openEdit(a)
  await desk.undo()
  expect(desk.page).toMatchObject({ 名字: '写作', 原名: '写作' })
  desk.editPage({ 名字: '正改着' })
  D.act({ 做: '改', id: a, 名字: '别处改的', 原名: '写作', 加: [], 减: [] })
  await desk.load()
  await desk.remove()
  expect(desk.page).toMatchObject({ 名字: '正改着', 错: expect.stringContaining('刚才变过') })
  expect(desk.rail).toBe(true)
  await desk.remove()
  expect(desk.rail).toBe(false)
})

test('按下以后这个文件夹换了人：松手不落到新人身上', async () => {
  const a = await build('写作', '甲')
  const held = desk.who('丁')
  fs.renameSync(path.join(place.root, '员工', '丁'), path.join(place.root, '旧丁'))
  writeEmployee(place.root, '丁', goodConfig({ 名字: '丁' }))
  await desk.load()
  await desk.move(held, a)
  expect(home('丁')).toBe(NONE)
  expect(desk.view.tips.话).toMatchObject({ 话: expect.stringContaining('丁') })
})

test('动-01 总管先分：改名、挪人、漏的单列；没放人的那行不建；能撤销', async () => {
  void desk.first()
  await vi.waitFor(() => expect(desk.page).toMatchObject({ 步: '等' }))
  finish({ 成: true, 部门: [{ 名字: '写作', 名单: [person('甲')] }, { 名字: '写作', 名单: [person('乙')] }, { 名字: '', 名单: [person('丙')] }], 漏: [person('丁')] })
  await vi.waitFor(() => expect(desk.page).toMatchObject({ 步: '看' }))
  const page = () => desk.page as Extract<NonNullable<typeof desk.page>, { 类: '分' }>
  expect(desk.planLeft(page()).map(p => p.员工)).toEqual(['丁'])
  await desk.usePlan()
  expect(page().坏).toMatchObject({ key: page().行[1]!.key, 话: '已经有「写作」了，换一个名字' })
  desk.planName(page().行[1]!.key, '设计')
  desk.planMove(person('丙'), page().行[1]!.key)
  await desk.usePlan()
  expect(desk.view.state.部门.map(d => [d.名字, d.名单.map(p => p.员工)])).toEqual([['写作', ['甲']], ['设计', ['乙', '丙']]])
  expect(desk.view.tips.撤销).toMatchObject({ 话: '分成了 2 个部门' })
  await desk.undo()
  expect(desk.rail).toBe(false)
})

test('动-01 等的时候走开：分好了弹一句；没分成也说；停下、自己建以后晚到的不算', async () => {
  void desk.first()
  await vi.waitFor(() => expect(desk.page).toMatchObject({ 步: '等' }))
  desk.reveal('甲')
  expect(desk.view.tips.接着).toMatchObject({ 话: '总管还在分' })
  finish({ 成: true, 部门: [{ 名字: '写作', 名单: [person('甲')] }], 漏: [] })
  await vi.waitFor(() => expect(desk.view.tips.接着).toMatchObject({ 话: '总管分好部门了', 接着: PLAN }))
  desk.resume(PLAN)
  expect(desk.page).toMatchObject({ 步: '看' })
  void desk.again()
  await vi.waitFor(() => expect(desk.page).toMatchObject({ 步: '等' }))
  const late = finish
  desk.self()
  expect(stop).toHaveBeenCalled()
  expect(desk.view.open).toBe(NEW)
  late({ 成: true, 部门: [{ 名字: '写作', 名单: [person('甲')] }], 漏: [] })
  await Promise.resolve()
  expect(desk.view.pages[PLAN]).toBeUndefined()
})

test('动-01 1b 1d 1e 没分成能再试；总管不在直接自己建；换成 Codex 先问', async () => {
  void desk.first()
  await vi.waitFor(() => expect(desk.page).toMatchObject({ 步: '等' }))
  finish({ 成: false, 原因: '总管这次没回话' })
  await vi.waitFor(() => expect(desk.page).toMatchObject({ 步: '没成', 原因: '总管这次没回话' }))
  ask = { 能: true, 发给: 'Codex', 直接: false, 凭据: 'c', 人数: 4, 读不出: 1 }
  await desk.again()
  expect(desk.page).toMatchObject({ 步: '问', 发给: 'Codex', 人数: 4, 读不出: 1 })
  desk.cancel()
  ask = { 能: false, 原因: '总管不在，先自己分' }
  await desk.first()
  expect(desk.page).toMatchObject({ 类: '部门', 说: '总管不在，先自己分' })
})

test('规-08 记录坏了：说一声，员工照旧全在', async () => {
  await build('写作', '甲')
  const dir = path.join(place.state, '部门')
  fs.writeFileSync(path.join(dir, fs.readdirSync(dir)[0]!), '{坏')
  await desk.load()
  expect(desk.rail).toBe(false)
  expect(desk.view.tab).toBe('')
  expect(desk.view.tips.知道了).toMatchObject({ 话: expect.stringContaining('记录坏了'), 知道了: true })
  vi.advanceTimersByTime(60_000)
  expect(desk.view.tips.知道了).toBeTruthy()
})

test('动-03 搜索：名字、介绍、每一件在做的事；分身和总管搜得到；拆开的字；标绿', () => {
  const emps = [chief, emp('视频剪辑师', { 头衔: '剪片子', 后台活: 2, 后台在做: ['装脚本', '第二版片头'] }), emp('字幕员', { 头衔: '给视频加字幕' }), emp('GitHub Bot', { 头衔: 'issues' }), emp('字幕员-2', { 名字: '字幕员 · 2', 分身: { 本人: '字幕员', 编号: 2 } })]
  const find = (q: string) => findPeople(q, searchOrder(emps)).map(e => e.id)
  expect(find('')).toEqual(['总管', '视频剪辑师', '字幕员', '字幕员-2', 'GitHub Bot'])
  expect(find('视频')).toEqual(['视频剪辑师', '字幕员'])
  expect(find('片头')).toEqual(['视频剪辑师'])
  expect(find('· 2')).toEqual(['字幕员-2'])
  expect(find('总管')).toEqual(['总管'])
  expect(find('github')).toEqual(['GitHub Bot'])
  expect(find('加字幕的人')).toContain('字幕员')
  expect(find('gitlab')).toEqual([]) // 英文按整个词，不拆成两个字母乱对
  expect(find('修水管')).toEqual([])
  expect(likeDept('视频组', emps).map(e => e.id)[0]).toBe('视频剪辑师')
  expect(marks('给视频加字幕', '视频')).toEqual([{ t: '给', on: false }, { t: '视频', on: true }, { t: '加字幕', on: false }])
  // 搜到了就看得见是哪儿对上的
  const busy = emp('甲', { 头衔: '会做海报', 后台在做: ['剪片', '写周报'] })
  expect(['海报', '周报', '做海报的人', '甲', ''].map(q => doingShown(q, busy))).toEqual([undefined, '写周报', undefined, '剪片', '剪片'])
  expect(marks('Aİb', 'b').map(m => m.t).join('')).toBe('Aİb')
  expect(findDepts('视', [{ 名字: '视频' }, { 名字: '钱' }])).toHaveLength(1)
})

test('拖放只有三种结果；坐标落在哪由一处说了算', () => {
  const at = { side: { left: 0, right: 312, top: 0, bottom: 700 }, column: { left: 62, right: 312, top: 52, bottom: 700 }, rail: { left: 8, right: 62, top: 150, bottom: 400 },
    tabs: [{ id: 'a', box: { left: 8, right: 62, top: 150, bottom: 192 } }, { id: 'b', box: { left: 8, right: 62, top: 198, bottom: 240 } }, { id: NONE, box: { left: 8, right: 62, top: 246, bottom: 288 } }, { id: 'c', box: { left: 8, right: 62, top: 390, bottom: 432 } }], now: 'a' }
  expect(dropAt(30, 210, at)).toEqual({ 部门: 'b' })
  expect(dropAt(30, 170, at)).toBeUndefined() // 本来就在这
  expect(dropAt(30, 260, at)).toBeUndefined() // 没分部门
  expect(dropAt(30, 420, at)).toBeUndefined() // 滚出去看不见的
  expect(dropAt(30, 100, at)).toBeUndefined() // 总管、全部
  expect(dropAt(200, 300, at)).toEqual({ 排: true })
  expect(dropAt(200, 20, at)).toEqual({ 排: true })
  expect(dropAt(400, 300, at)).toBeUndefined()
  expect(dropAt(30, 300, { ...at, rail: undefined, column: { left: 0, right: 268, top: 0, bottom: 700 }, tabs: [] })).toEqual({ 排: true })
})

test('规-05 在部门里排先后：别人的位置一个不动，分身跟着本人', () => {
  const emps = [chief, emp('甲'), emp('甲-2', { 分身: { 本人: '甲', 编号: 2 } }), emp('乙'), emp('丙'), emp('丁')]
  expect(reordered(emps, '丁', 0, ['甲', '丙', '丁'])!.map(e => e.id)).toEqual(['总管', '丁', '乙', '甲', '甲-2', '丙'])
  expect(reordered(emps, '甲', 1, ['甲', '丙', '丁'])).toBeUndefined()
  expect(twoLines('电脑和杂事')).toEqual(['电脑和', '杂事'])
})

test('部门换先后：松手马上是新顺序，不等存完；没存上退回原来的顺序并说一声', async () => {
  const [a, b, c] = [await build('写作', '甲'), await build('设计', '乙'), await build('钱', '丙')]
  const order = () => desk.view.state.部门.map(d => d.id)
  const saving = desk.sort(c, a)
  expect(order()).toEqual([c, a, b])
  await saving
  expect(order()).toEqual([c, a, b])
  expect(D.read().部门.map(d => d.id)).toEqual([c, a, b])
  const act = vi.spyOn(D, 'act').mockImplementation(() => { throw new Error('盘满了') })
  const failing = desk.sort(c, null)
  expect(order()).toEqual([a, b, c])
  await failing
  expect(order()).toEqual([c, a, b])
  expect(desk.view.tips.话?.话).toContain('没存上')
  act.mockRestore()
})
