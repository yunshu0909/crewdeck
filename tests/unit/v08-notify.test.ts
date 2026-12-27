import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { explicitHelp, Notifier, type Shown } from '../../src/main/notify'
import { readNotify, writeNotify } from '../../src/main/settings'
import type { LogEntry, UnseenState } from '../../src/shared/types'
import { tempPlace } from './helpers'

// 0.8 第 4 件：没看的记录、该不该弹（U1、U2）

function make(place = tempPlace(), s = { 问了你: true, 做完了: true, 程序坞: true }) {
  const shown: Shown[] = []
  const badges: number[] = []
  const n = new Notifier({ place, settings: () => s, nameOf: (id) => `${id}员工`, show: (x) => shown.push(x), badge: (b) => badges.push(b), changed: () => undefined, open: () => undefined })
  return { n, shown, badges, place, s }
}

describe('0.8 通知和没看的点', () => {
  it('U1 没看的：没在看它时记下、看着它清掉；重开还在；按数据目录分开；坏文件当空', () => {
    const { n, place } = make()
    n.setViewing('乙', true)
    n.noted('甲')
    expect(n.list()).toEqual(['甲'])
    expect(make(place).n.list()).toEqual(['甲'])
    expect(make({ root: tempPlace().root, state: place.state }).n.list()).toEqual([])
    n.setViewing('甲', true)
    expect(n.list()).toEqual([])
    fs.writeFileSync(path.join(place.state, '没看.json'), '{ 坏了')
    expect(make(place).n.list()).toEqual([])
  })

  it('U2 每件待回或完成分开计数、正在看时静默、回复才扣掉待回', () => {
    const { n, shown, badges, s } = make()
    n.setViewing('乙', true)
    n.turnEnded('甲', { 结果: '做完了' }, '改好了')
    n.turnEnded('甲', { 结果: '问了你' }, '要合到本地吗？')
    n.turnEnded('甲', { 结果: '出错停住', 一句: '找不到文件夹' }, undefined)
    n.turnEnded('甲', { 结果: '被你停下' }, undefined)
    n.turnEnded('乙', { 结果: '做完了' }, '好了')
    expect(shown.map((x) => [x.种类, x.标题, x.正文])).toEqual([
      ['做完了', '甲员工 · 做完了', '改好了'],
      ['等你定', '甲员工 · 等你定', '要合到本地吗？'],
      ['等你定', '甲员工 · 等你定', '找不到文件夹']
    ])
    expect(badges.at(-1)).toBe(3)
    n.setViewing('甲', true)
    expect(badges.at(-1)).toBe(2)
    n.setViewing('乙', true)
    s.做完了 = false
    n.turnEnded('甲', { 结果: '做完了' }, '又好了')
    expect(shown).toHaveLength(3)
    s.程序坞 = false
    n.settingsChanged()
    expect(badges.at(-1)).toBe(0)
  })
  it('U3 名册里没有的不算（数字、名单都不算）', () => {
    const place = tempPlace()
    const badges: number[] = []
    const n = new Notifier({ place, exists: (id) => id !== '走了的', settings: () => ({ 问了你: true, 做完了: true, 程序坞: true }), nameOf: (id) => id, show: () => undefined, badge: (b) => badges.push(b), changed: () => undefined, open: () => undefined })
    n.noted('走了的')
    n.noted('甲')
    expect(n.list()).toEqual(['甲'])
    expect(badges.at(-1)).toBe(0) // 普通未看点不算待办
  })
})

it('沿用旧版三个开关的值，明确移除独立的出错开关', () => {
  const { state } = tempPlace()
  const file = path.join(state, '设置.json')
  const expected = { 问了你: false, 做完了: true, 程序坞: false }
  fs.writeFileSync(file, JSON.stringify({ 通知: { ...expected, 出错: true }, 其他: 1 }))
  expect(readNotify(state)).toEqual(expected)
  expect(writeNotify(state, {})).toEqual(expected)
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ 通知: expected, 其他: 1 })
})

it('两道题与两份未看结果分别入账，看过结果后仍保留待回', () => {
  const { n, badges, shown, place } = make()
  n.question('甲', '选甲还是乙？', 41)
  n.question('甲', '选黑白还是彩色？', 42)
  n.turnEnded('甲', { 结果: '问了你' }, '选黑白还是彩色？', { seq: 42, choice: true })
  n.turnEnded('甲', { 结果: '做完了' }, '排好了', { seq: 50 })
  n.turnEnded('甲', { 结果: '做完了' }, '检查完了', { seq: 55 })
  n.turnEnded('甲', { 结果: '做完了' }, '日报', { seq: 60, routine: '每天汇报' })
  n.turnEnded('甲', { 结果: '做完了' }, undefined, { seq: 70 })
  expect(badges.at(-1)).toBe(4)
  expect(shown.map((x) => [x.种类, x.静音])).toEqual([
    ['等你定', false], ['等你定', false], ['做完了', true], ['做完了', true], ['例行', true]
  ])
  const restored = make(place)
  restored.n.setViewing('甲', true)
  expect(restored.badges.at(-1)).toBe(2)
  restored.n.replied('甲', 41)
  expect(restored.badges.at(-1)).toBe(1)
})

it('先排队的消息不扣后来提出的普通问询，陈述式求助也算待回', () => {
  const { n, badges } = make()
  n.turnEnded('甲', { 结果: '问了你' }, '用哪一份？', { seq: 11 })
  n.replied('甲', undefined, 10)
  expect(badges.at(-1)).toBe(1)
  n.replied('甲', undefined, 11)
  expect(badges.at(-1)).toBe(0)
  expect(explicitHelp('请你重新登录后我才能继续')).toBe(true)
  expect(explicitHelp('做完了，详情见汇报')).toBe(false)
})

it('U4 「等你的」排序用的时刻：每次加一记下这一刻，随名单发给侧栏、存盘重开还在；看过、员工没了一起清；旧存档按读到存档的时刻算', () => {
  vi.useFakeTimers({ now: 1_000_000 })
  try {
    const place = tempPlace()
    const sent: UnseenState[] = []
    const open = () => new Notifier({ place, exists: (id) => id !== '走了的', settings: () => ({ 问了你: true, 做完了: true, 程序坞: true }), nameOf: (id) => id, show: () => undefined, badge: () => undefined, changed: (u) => sent.push(u), open: () => undefined })
    const n = open()
    n.setViewing('乙', true)
    n.noted('甲')
    vi.setSystemTime(1_060_000)
    n.roundClosed('甲')
    n.noted('甲')
    n.noted('丙')
    n.noted('走了的')
    vi.setSystemTime(1_120_000)
    n.roundClosed('丙')
    n.noted('丙')
    expect(n.snapshot()).toEqual({ 名单: ['甲', '丙'], 数目: { 甲: 2, 丙: 2 }, 时间: { 甲: 1_060_000, 丙: 1_120_000 } })
    expect(sent.at(-1)).toEqual(n.snapshot())
    // 重开：时刻照存档，不按重开那一刻
    vi.setSystemTime(5_000_000)
    expect(open().snapshot().时间).toEqual({ 甲: 1_060_000, 丙: 1_120_000 })
    // 看过、员工没了：时刻一起清
    n.setViewing('甲', true)
    expect(n.snapshot().时间).toEqual({ 丙: 1_120_000 })
    n.forget('丙')
    expect(n.snapshot()).toEqual({ 名单: [], 数目: {}, 时间: {} })
    expect(sent.at(-1)).toEqual(n.snapshot())
    n.setViewing('乙', true)
    vi.setSystemTime(6_000_000)
    n.noted('丙')
    // 旧存档只有名单和数目：按读到存档的时刻算
    const file = path.join(place.state, '没看.json')
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, Record<string, unknown>>
    const key = Object.keys(saved)[0]!
    expect(saved[key]!.lastAt).toEqual({ 走了的: 1_060_000, 丙: 6_000_000 }) // 和名单一样原样存，读出来时再按名册筛
    delete saved[key]!.lastAt
    fs.writeFileSync(file, JSON.stringify(saved))
    vi.setSystemTime(7_000_000)
    expect(open().snapshot()).toEqual({ 名单: ['丙'], 数目: { 丙: 1 }, 时间: { 丙: 7_000_000 } })
  } finally {
    vi.useRealTimers()
  }
})

it('新开对话：等你答的数字收掉；撤回只放回还答得了的，不重复弹，重开也一样', () => {
  const first = make()
  const at = '2026-12-27T00:00:00.000Z'
  const asked = (序号: number): LogEntry => ({ 序号, 时间: at, 类: '员工', 内容: '选哪个？', 选择: [{ 标题: '选哪个', 选项: ['甲', '乙'] }] })
  const mark = (序号: number, 内容: string): LogEntry => ({ 序号, 时间: at, 类: '标记', 内容 })
  const log = [asked(3), asked(4)]
  first.n.question('甲', '第一问', 3)
  first.n.question('甲', '第二问', 4)
  first.n.question('乙', '别人的题', 9)
  expect(first.badges.at(-1)).toBe(3)
  log.push({ ...mark(5, '新对话'), 分段: { 号: 'a' } })
  first.n.marked('甲', log.at(-1)!, () => log)
  expect(first.badges.at(-1)).toBe(1)
  // 新对话里例行任务又问了一道，然后撤回；第二问在别处已经答过
  log.push(asked(6))
  first.n.question('甲', '新段的题', 6)
  const { n, badges, shown } = make(first.place)
  log.push(mark(7, '答了题 #4'), { ...mark(8, '撤回了新对话'), 分段: { 号: 'a', 撤回: true } })
  n.marked('甲', log.at(-1)!, () => log)
  expect(badges.at(-1)).toBe(2)
  expect(shown).toEqual([])
  n.replied('甲', 3)
  expect(badges.at(-1)).toBe(1)
})
