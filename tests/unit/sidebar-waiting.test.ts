import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, expect, it } from 'vitest'
import { actionsFor, agoText, waitingFor } from '../../src/renderer/components/sidebarModel'
import { DeptDesk } from '../../src/renderer/components/departments/desk'
import type { EmployeeSummary, SidebarInfo, UnseenState } from '../../src/shared/types'

// #114 侧栏「等你的」：白卡在上，回了话没看的会话一行一个、最新在上；下面名单不挂红数字

const minute = 60000
const hour = 60 * minute
const now = Date.now()

const emp = (id: string, over: Partial<EmployeeSummary> = {}): EmployeeSummary =>
  ({ id, 名字: id, 头衔: '', 颜色: '', 问题: [], 核对: { 状态: '一致' }, ...over })
const chief = emp('总管', { 总管: true })
const clone = emp('丙-2', { 名字: '丙 · 2', 分身: { 本人: '丙', 编号: 2 } })
const emps = [chief, emp('甲'), emp('乙'), emp('丙'), clone, emp('丁', { 结果: { 结果: '出错停住' } })]
// 甲有一张白卡（回答）；它的未读被白卡盖着
const details: Record<string, SidebarInfo> = { 甲: { actions: [{ label: '回答', text: '选哪个？', at: 1, seq: 3 }] } }
const unseen: UnseenState = {
  名单: ['总管', '甲', '乙', '丙', '丙-2'],
  数目: { 总管: 2, 甲: 1, 乙: 128, 丙: 1, '丙-2': 3 },
  时间: { 总管: now, 甲: now, 乙: now - 26 * minute, 丙: now - 3 * hour, '丙-2': now - 20 * 1000 }
}

let Sidebar: typeof import('../../src/renderer/components/Sidebar').Sidebar
beforeAll(async () => {
  const g = globalThis as Record<string, unknown>
  if (!g.window) g.window = { crewdeck: {} }
  Sidebar = (await import('../../src/renderer/components/Sidebar')).Sidebar
})
const render = (props: { emps?: EmployeeSummary[]; details?: Record<string, SidebarInfo>; unseen?: UnseenState; sel?: string }) =>
  renderToStaticMarkup(createElement(Sidebar, {
    emps: props.emps ?? emps, sidebarInfo: props.details ?? details, unseen: props.unseen ?? unseen, sel: props.sel,
    desk: new DeptDesk({} as never, () => undefined), onFind: () => undefined, onSelect: () => undefined, onAction: () => undefined
  }))
const count = (html: string, needle: string) => html.split(needle).length - 1
const waitIds = (html: string) => [...html.matchAll(/class="wait-row"[^>]*data-wait="([^"]+)"/g)].map(m => m[1])

it('没看的时间四档：不到 1 分钟刚刚，1～59 分，1～23 小时，满 24 小时写天', () => {
  expect(agoText(0)).toBe('刚刚')
  expect(agoText(59 * 1000)).toBe('刚刚')
  expect(agoText(minute)).toBe('1 分前')
  expect(agoText(59 * minute + 59000)).toBe('59 分前')
  expect(agoText(hour)).toBe('1 小时前')
  expect(agoText(23 * hour + 59 * minute)).toBe('23 小时前')
  expect(agoText(24 * hour)).toBe('1 天前')
  expect(agoText(52 * hour)).toBe('2 天前')
  expect(agoText(-5000)).toBe('刚刚')
})

it('谁进没看行：不是总管、有未读、这个会话没有白卡；本人和分身各一行，最新在上', () => {
  const actions = actionsFor(emps, details, [])
  const rows = waitingFor(emps, unseen, actions)
  expect(rows.map(r => r.employee.id)).toEqual(['丙-2', '乙', '丙'])
  expect(rows.map(r => r.count)).toEqual([3, 128, 1])
  expect(rows[0]!.at).toBe(unseen.时间['丙-2'])
  // 白卡被外面处理掉、对话还没看：下一次算就出现在没看行，排位照它最后一条新回复的时间
  expect(waitingFor(emps, unseen, []).map(r => r.employee.id)).toEqual(['甲', '丙-2', '乙', '丙'])
  // 员工已经不在名册里、没有未读：都不算
  expect(waitingFor([emp('乙')], { 名单: ['戊'], 数目: { 戊: 1 }, 时间: { 戊: now } }, [])).toEqual([])
  expect(waitingFor(emps, undefined, [])).toEqual([])
})

it('「等你的 N」：白卡和没看行之间一条细线，名单不挂红数字也不因未读加粗，总管的未读只在顶上', () => {
  const html = render({})
  expect(html).toContain('<h2>等你的<span>4</span></h2>')
  expect(html).not.toContain('要你做的')
  expect(count(html, 'class="wait-sep"')).toBe(1)
  expect(html.indexOf('class="todo-row')).toBeLessThan(html.indexOf('class="wait-sep"'))
  expect(html.indexOf('class="wait-sep"')).toBeLessThan(html.indexOf('class="wait-row"'))
  expect(waitIds(html)).toEqual(['丙-2', '乙', '丙'])
  // 没看行：名字 → 红数字（最多 99+）→ 时间
  expect(html).toMatch(/data-wait="乙"[^>]*>.*?<span class="name">乙<\/span><i class="dot badge" aria-label="128 条没看">99\+<\/i><span class="wait-when">26 分前<\/span><\/button>/)
  expect(html).toMatch(/data-wait="丙-2"[^>]*>.*?<span class="name-tail"> · 2<\/span><\/span><i class="dot badge"[^>]*>3<\/i><span class="wait-when">刚刚<\/span>/)
  expect(html).toMatch(/data-wait="丙"[^>]*>.*?<span class="wait-when">3 小时前<\/span>/)
  // 红数字只出现在没看行和总管行：3 行 + 总管
  expect(count(html, 'class="dot badge"')).toBe(4)
  expect(html).toMatch(/class="chief[^"]*"[^>]*>.*?<i class="dot badge" aria-label="2 条没看">2<\/i>/)
  expect(html).not.toContain('data-wait="总管"')
  expect(html).not.toContain(' unread')
  // 「出错」浅红标签照旧
  expect(html).toMatch(/data-emp="丁"[^>]*>.*?<i class="row-err">出错<\/i>/)
})

it('只有一种时不画线；都没有只留一条「等你的 …… 没有」', () => {
  const onlyWaiting = render({ details: {} })
  expect(onlyWaiting).toContain('<h2>等你的<span>4</span></h2>')
  expect(onlyWaiting).not.toContain('wait-sep')
  const onlyCards = render({ unseen: { 名单: [], 数目: {}, 时间: {} } })
  expect(onlyCards).toContain('<h2>等你的<span>1</span></h2>')
  expect(onlyCards).not.toContain('wait-sep')
  expect(onlyCards).not.toContain('wait-row')
  const none = render({ details: {}, unseen: { 名单: ['总管'], 数目: { 总管: 1 }, 时间: { 总管: now } } })
  expect(none).toContain('<div class="todo-empty">等你的<span>没有</span></div>')
  expect(none).not.toContain('<h2>等你的')
})

it('选中只亮下面名单那一行：白卡、没看行都不出选中底', () => {
  for (const sel of ['甲', '乙', '丙-2']) {
    const html = render({ sel })
    expect(html).not.toMatch(/todo-row[^"]*sel/)
    expect(html).not.toMatch(/wait-row[^"]*sel/)
    expect(html.match(/class="[^"]*\bsel\b[^"]*"/g)).toHaveLength(1)
    expect(html).toMatch(new RegExp(`class="row emp sel[^"]*"[^>]*data-emp="${sel}"`))
  }
})

it('没看超过 5 行：只露最新 5 行，下面「展开其余 N 人」，N 算进「等你的」', () => {
  const many = Array.from({ length: 9 }, (_, i) => emp('员工' + i))
  const u: UnseenState = {
    名单: many.map(e => e.id),
    数目: Object.fromEntries(many.map(e => [e.id, 1])),
    时间: Object.fromEntries(many.map((e, i) => [e.id, now - i * minute]))
  }
  const html = render({ emps: [chief, ...many], details: {}, unseen: u })
  expect(html).toContain('<h2>等你的<span>9</span></h2>')
  expect(waitIds(html)).toEqual(['员工0', '员工1', '员工2', '员工3', '员工4'])
  expect(html).toMatch(/<button type="button" class="wait-more" aria-expanded="false">展开其余 4 人<svg/)
  // 正好 5 行不出这一条
  const five = { 名单: u.名单.slice(0, 5), 数目: u.数目, 时间: u.时间 }
  expect(render({ emps: [chief, ...many], details: {}, unseen: five })).not.toContain('wait-more')
})
