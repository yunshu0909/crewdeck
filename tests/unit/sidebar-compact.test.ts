import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { Notifier } from '../../src/main/notify'
import { SidebarState } from '../../src/main/sidebar'
import { doingLine, rowStatus, shortDuration } from '../../src/renderer/components/sidebarModel'
import type { EmployeeSummary } from '../../src/shared/types'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// #104 侧栏紧凑清单（A ＋ 签名）：时长只到分钟、在做哪件事、未读计数、存密钥进「要你做的」

const minute = 60000
const hour = 60 * minute

it('时长写短：不到 1 分钟写刚开始，满 1 小时只写小时，满 1 天只写天', () => {
  expect(shortDuration(undefined)).toBe('刚开始')
  expect(shortDuration(0)).toBe('刚开始')
  expect(shortDuration(59 * 1000)).toBe('刚开始')
  expect(shortDuration(minute)).toBe('1 分')
  expect(shortDuration(59 * minute + 59000)).toBe('59 分')
  expect(shortDuration(hour)).toBe('1 小时')
  expect(shortDuration(3 * hour + 34 * minute)).toBe('3 小时')
  expect(shortDuration(24 * hour)).toBe('1 天')
  expect(shortDuration(2 * 24 * hour + 4 * hour)).toBe('2 天')
})

const person: EmployeeSummary = { id: '甲', 名字: '甲', 头衔: '', 颜色: '', 问题: [], 核对: { 状态: '一致' } }

it('在做哪件事：有后台活写第一件，多件带件数；只在主对话干活写正在干活', () => {
  expect(doingLine({ ...person, 状态: '在干活' })).toEqual({ what: '正在干活', count: 1 })
  expect(doingLine({ ...person, 后台活: 2, 后台在做: ['修侧栏', '写测试'] })).toEqual({ what: '修侧栏', count: 2 })
  expect(doingLine({ ...person, 状态: '在干活', 后台活: 1, 后台在做: ['修侧栏'] })).toEqual({ what: '修侧栏', count: 2 })
  expect(doingLine(person)).toBeUndefined()
})

it('#139 R6：后台活交回后那一轮侧栏也写「正在干活」，和普通一轮一样', () => {
  expect(rowStatus({ ...person, 状态: '在看后台的活' })).toEqual({ av: 'working', st: '正在干活' })
  expect(rowStatus({ ...person, 状态: '在干活' })).toEqual({ av: 'working', st: '正在干活' })
})

function notifier(place = tempPlace()) {
  const counts: Array<Record<string, number>> = []
  const n = new Notifier({
    place, settings: () => ({ 问了你: true, 做完了: true, 程序坞: true }), nameOf: (id) => id,
    show: () => undefined, badge: () => undefined, changed: (u) => counts.push(u.数目), open: () => undefined
  })
  return { n, place, counts }
}

it('未读按员工计新来的轮数：同一轮只算一次，例行也算，看过清零，重开还在，旧记录当 1', () => {
  const { n, place, counts } = notifier()
  n.setViewing('乙', true)
  n.turnEnded('甲', { 结果: '做完了' }, '好了', { seq: 3 })
  n.asked('甲', '要不要合', 4, '卡1')
  n.turnEnded('甲', { 结果: '问了你' }, '要不要合', { seq: 4 })
  n.turnEnded('甲', { 结果: '做完了' }, '巡检完了', { seq: 6, routine: '巡检' })
  expect(n.counts()).toEqual({ 甲: 3 })
  expect(counts.at(-1)).toEqual({ 甲: 3 })
  expect(notifier(place).n.counts()).toEqual({ 甲: 3 })
  n.setViewing('甲', true)
  expect(n.counts()).toEqual({})
  // 旧版只记了谁没看：数字从 1 算起
  const old = tempPlace()
  fs.mkdirSync(old.state, { recursive: true })
  fs.writeFileSync(path.join(old.state, '没看.json'), JSON.stringify({ [Object.keys(JSON.parse(fs.readFileSync(path.join(place.state, '没看.json'), 'utf8')))[0]!]: ['丙'] }))
  expect(notifier({ root: place.root, state: old.state }).n.counts()).toEqual({ 丙: 1 })
})

it('改-01 改-02 留-07 红数字等干完再亮：干到一半说的话不算，收轮才算一轮；看着它时不算；轮外的回执单算', () => {
  const { n } = notifier()
  n.setViewing('乙', true)
  n.touched('甲', 1)
  n.touched('甲', 2)
  expect(n.counts()).toEqual({})
  expect(n.list()).toEqual([])
  n.turnEnded('甲', { 结果: '做完了' }, '好了', { seq: 2 })
  expect(n.counts()).toEqual({ 甲: 1 })
  // 点开看了开头，切走后它才说完：收轮时算新的一轮
  n.touched('甲', 4)
  n.setViewing('甲', true)
  n.setViewing('乙', true)
  n.touched('甲', 5)
  expect(n.counts()).toEqual({})
  n.turnEnded('甲', { 结果: '做完了' }, '又好了', { seq: 5 })
  expect(n.counts()).toEqual({ 甲: 1 })
  n.noted('甲')
  expect(n.counts()).toEqual({ 甲: 2 })
  // 你自己停下的：停之前说的半截话不算
  n.touched('甲', 7)
  n.turnEnded('甲', { 结果: '被你停下' }, undefined, { seq: 8 })
  expect(n.counts()).toEqual({ 甲: 2 })
})

it('改-04 干到一半要你定（挂卡、出选择题）：立刻亮，这一轮收尾不重复加', () => {
  const { n } = notifier()
  n.setViewing('乙', true)
  n.touched('甲', 1)
  n.asked('甲', '用 A 还是 B？', 2, '卡1')
  expect(n.counts()).toEqual({ 甲: 1 })
  n.touched('甲', 3)
  n.roundClosed('甲')
  n.turnEnded('甲', { 结果: '做完了' }, '好了', { seq: 3 })
  expect(n.counts()).toEqual({ 甲: 1 })
  n.touched('丙', 4)
  n.question('丙', '选哪个？', 4)
  expect(n.counts()).toEqual({ 甲: 1, 丙: 1 })
  n.roundClosed('丙')
  n.turnEnded('丙', { 结果: '问了你' }, '选哪个？', { seq: 4, choice: true })
  expect(n.counts()).toEqual({ 甲: 1, 丙: 1 })
})

it('员工请存密钥还没处理：进「要你做的」，写服务名称和变量名', () => {
  const place = tempPlace()
  writeEmployee(place.root, '甲', goodConfig())
  const relay = {
    keyCard: () => ({ id: 'k1', name: 'Brave 搜索', variable: 'BRAVE_API_KEY' }),
    pendingCards: () => [] as string[],
    status: () => '等你确认' as const,
    questionSeq: (): number | undefined => undefined
  }
  const info = new SidebarState(place, () => false).read('甲', relay)
  expect(info.actions).toMatchObject([{ label: '存密钥', text: 'Brave 搜索 · BRAVE_API_KEY' }])
  const none = new SidebarState(place, () => false).read('甲', { ...relay, keyCard: () => undefined, status: () => '空闲' as const })
  expect(none.actions.filter(a => a.label === '存密钥')).toEqual([])
})

it('改-03 留-04 派活后大脑静默收轮（不弹通知）：还在干，不亮；后台做完来汇报才亮，每轮汇报各算一轮', () => {
  const { n } = notifier()
  n.setViewing('乙', true)
  n.touched('甲', 3)
  n.roundClosed('甲')
  expect(n.counts()).toEqual({})
  n.touched('甲', 6)
  n.roundClosed('甲')
  n.turnEnded('甲', { 结果: '做完了' }, '员工汇报：结果-复核单', { seq: 6 })
  expect(n.counts()).toEqual({ 甲: 1 })
  n.touched('甲', 8)
  n.roundClosed('甲')
  n.turnEnded('甲', { 结果: '做完了' }, '又一轮', { seq: 8 })
  expect(n.counts()).toEqual({ 甲: 2 })
})

it('看过的话：切走后只来一个收轮，不算新的；切走后真有新话才算', () => {
  // 先看着它时它问了一句，切走后才收轮
  const { n } = notifier()
  n.setViewing('甲', true)
  n.touched('甲', 3)
  n.asked('甲', '用 A 还是 B？', 3, '卡1')
  n.setViewing('乙', true)
  n.roundClosed('甲')
  n.turnEnded('甲', { 结果: '问了你' }, '用 A 还是 B？', { seq: 3 })
  expect(n.counts()).toEqual({})
  n.touched('甲', 5)
  n.roundClosed('甲')
  n.turnEnded('甲', { 结果: '做完了' }, '好了', { seq: 5 })
  expect(n.counts()).toEqual({ 甲: 1 })
  // 先没看时它说了一句，点开看了，再切走，它才收轮：看过了，不算
  const other = notifier().n
  other.setViewing('乙', true)
  other.touched('甲', 3)
  other.setViewing('甲', true)
  other.setViewing('乙', true)
  other.roundClosed('甲')
  other.turnEnded('甲', { 结果: '做完了' }, '说完了', { seq: 3 })
  expect(other.counts()).toEqual({})
  // 出错停住带的是新的结束序号：照样算
  other.roundClosed('甲')
  other.turnEnded('甲', { 结果: '出错停住' }, undefined, { seq: 4 })
  expect(other.counts()).toEqual({ 甲: 1 })
})
