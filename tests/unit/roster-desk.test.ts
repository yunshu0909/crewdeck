import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { appendEntry } from '../../src/main/conversation/log'
import { Departments } from '../../src/main/employees/departments'
import { hiredList, noteHired } from '../../src/main/employees/hired'
import { rootDirs, type Place } from '../../src/main/paths'
import { RosterDesk } from '../../src/main/roster/desk'
import { KeptEmployees } from '../../src/main/roster/kept'
import { ASKS, REPLIES, ROSTER_FILE } from '../../src/main/roster/post'
import { heldRoutines, resumeRoutines } from '../../src/main/routines/scheduler'
import * as service from '../../src/main/service'
import { rosterExtras } from '../../src/renderer/components/RosterCards'
import { askText, type RosterCard } from '../../src/shared/roster'
import type { EmployeeDetail } from '../../src/shared/types'
import { goodConfig, REPO, tempPlace, writeEmployee } from './helpers'

// #168 总管管员工：老板当面说的才办；分部门当场办、能撤销；删员工只出卡，点了才删，资料留着。

const TEMPLATES = path.join(REPO, 'templates')
let place: Place
let kept: KeptEmployees
let desk: RosterDesk
let D: Departments
let busy: Record<string, string>
let clones: Record<string, string[]>
let fail: Record<string, string>
let now: Date
let n = 0
let going: boolean
let released: string[]
let crash: (() => void) | undefined

const folder = (id: string) => path.join(rootDirs(place.root).employees, id)
const chief = () => folder('总管')
const open = () => {
  D = new Departments(place, () => '总管')
  desk = new RosterDesk({
    place, kept, departments: new Departments(place, () => '总管'), chief: () => service.chiefOf(place), list: () => service.list(place),
    busy: id => busy[id], clones: id => clones[id] ?? [], release: id => { released.push(id) }, going: () => going, changed: () => undefined, now: () => now,
    remove: async (id, list, who) => {
      if (fail[id]) throw new Error(fail[id])
      if (list.join() !== (clones[id] ?? []).join()) throw new Error('开着的分身有变化，请重新确认删除')
      kept.only.set(id, who)
      await kept.keep(folder(id)).finally(() => kept.only.delete(id))
      crash?.()
    }
  })
}
beforeEach(() => {
  place = tempPlace()
  service.ensureChief(place, TEMPLATES)
  for (const id of ['甲', '乙', '丙', '丁']) writeEmployee(place.root, id, goodConfig({ 名字: `${id}员工`, 工作目录: `{根}/${id}的桌面` }))
  busy = {}; clones = {}; fail = {}; going = true; released = []; crash = undefined
  now = new Date('2027-01-01T10:00:00')
  kept = new KeptEmployees(place, () => now)
  open()
})
afterEach(() => { vi.restoreAllMocks(); desk.ended('总管', false) }) // 一条没过，模拟的读写出错不带到下一条

/** 照这几件事说的一句人话。 */
type Loose = { 操作: string; 改?: { 谁: string; 到: string }[]; 谁?: string[]; 部门?: string | string[]; 改成?: string }
const plain = (asks: unknown[]) => asks.map(a => {
  const x = a as Loose
  switch (x.操作) {
    case '分部门': return x.改!.map(m => m.到 && m.到 !== '没分部门' ? `把${m.谁}放到${m.到}` : `把${m.谁}挪出来`).join('，')
    case '删除': return `把${x.谁!.join('和')}删了`
    case '找回': return `把${x.谁!.join('和')}找回来`
    case '改部门名': return `把${String(x.部门)}改名叫${x.改成}`
    case '删部门': return `把${String(x.部门)}这个部门删了`
    case '建部门': return `建部门：${[x.部门].flat().join('、')}，都建上`
    default: return ''
  }
}).join('。')
/** 总管这一轮写了这几份，收轮；返回每份的回话。 */
const code = () => (JSON.parse(fs.readFileSync(path.join(chief(), ROSTER_FILE), 'utf8')) as { 口令: string }).口令
function turn(asks: unknown[], opts: { boss?: boolean; normal?: boolean; 话?: string; 口令?: string } = {}) {
  // 老板的话不写就当他照着这几件事说的
  desk.began('总管', chief(), opts.boss ?? true, opts.话 ?? plain(asks))
  const files = asks.map(a => {
    const file = `${++n}.json`
    fs.writeFileSync(path.join(chief(), ASKS, file), typeof a === 'string' ? a : JSON.stringify({ 口令: opts.口令 ?? code(), ...a as object }))
    return file
  })
  ;(desk as unknown as { look(): void }).look()
  const replies = files.map(f => {
    try { return JSON.parse(fs.readFileSync(path.join(chief(), REPLIES, f), 'utf8')) as Record<string, unknown> } catch { return undefined }
  })
  desk.ended('总管', opts.normal ?? true)
  now = new Date(now.getTime() + 60_000)
  return replies
}
const shape = () => Object.fromEntries(D.read().部门.map(d => [d.名字, d.名单.map(p => p.员工)]))
const last = <K extends RosterCard['类']>(k: K) => desk.cards().findLast(c => c.类 === k) as Extract<RosterCard, { 类: K }>
const put = (...rows: [string, string][]) => turn([{ 操作: '分部门', 改: rows.map(([谁, 到]) => ({ 谁, 到 })) }])[0]!
const del = (...谁: string[]) => turn([{ 操作: '删除', 谁 }])[0]!
const back = (...谁: string[]) => turn([{ 操作: '找回', 谁 }])[0]!
/** 点卡上的「找回来」。 */
const bring = (c = last('找回')) => desk.act({ 做: '找回', 卡: c.卡, 谁: c.谁.id, ...(c.谁.放在 ? { 放在: c.谁.放在 } : {}) })
const backs = () => desk.cards().flatMap(c => c.类 === '找回' ? [c] : [])
const intro = (id: string) => fs.readFileSync(path.join(folder(id), '我是谁.md'), 'utf8')
const press = async (c = last('删除')) => desk.act({ 做: '删除', 卡: c.卡, 人: c.人.filter(p => p.态 === '等').map(p => ({ id: p.id, 名字: p.名字, 分身: p.分身 })) })

test('分部门：说了就办，没有的新建，能全部撤销；撤销后新建的部门也没了', async () => {
  expect(put(['甲员工', '视频'])).toMatchObject({ 办成: true })
  const r = put(['甲员工', '写作'], ['乙员工', '写作'], ['丙', '视频'])
  expect(r.做了).toEqual(['甲员工：视频 → 写作（新建的部门）', '乙员工：没分部门 → 写作（新建的部门）', '丙员工：没分部门 → 视频'])
  expect(shape()).toEqual({ 视频: ['丙'], 写作: ['甲', '乙'] })
  const c = last('部门')
  expect(c).toMatchObject({ 题: '3 位换了部门', 态: '能撤' })
  expect(desk.cards()[0]).toMatchObject({ 态: '撤不了', 题: '甲员工 → 视频' }) // 前一次后来又改过
  await desk.act({ 做: '撤销', 卡: c.卡 })
  expect(shape()).toEqual({ 视频: ['甲'] })
  expect(last('部门').态).toBe('撤了')
  expect(put(['甲员工', ''])).toMatchObject({ 办成: true })
  expect(last('部门').题).toBe('甲员工 → 没分部门')
  expect(put(['甲员工', '没分部门'])).toMatchObject({ 说明: '本来就在那儿，没有要改的' })
})

test('改部门名、删部门：人都还在，能撤销；后来自己又改过就撤不了', async () => {
  put(['甲员工', '生活'], ['乙员工', '生活'])
  turn([{ 操作: '改部门名', 部门: '生活', 改成: '过日子' }])
  expect(last('部门')).toMatchObject({ 题: '生活 → 过日子', 说: '部门改了名，里面 2 位都还在' })
  turn([{ 操作: '删部门', 部门: '过日子' }])
  expect(shape()).toEqual({})
  await desk.act({ 做: '撤销', 卡: last('部门').卡 })
  expect(shape()).toEqual({ 过日子: ['甲', '乙'] })
  put(['丙', '过日子'])
  D.act({ 做: '建', 名字: '别的', 加: [] })
  expect(last('部门').态).toBe('撤不了')
  await expect(desk.act({ 做: '撤销', 卡: last('部门').卡 })).rejects.toThrow('后来又改过')
  expect(shape()).toEqual({ 过日子: ['甲', '乙', '丙'], 别的: [] })
})

test('不是老板当面说的一律不办；名字对不上、对上几位、写了总管，整份都不动', () => {
  const ask = { 操作: '分部门', 改: [{ 谁: '甲员工', 到: '视频' }] }
  expect(turn([ask, { 操作: '删除', 谁: ['甲员工'] }], { boss: false })).toMatchObject([{ 办成: false, 原因: expect.stringContaining('不是老板当面说的') }, { 办成: false }])
  expect(put(['甲员工', '视频'], ['不认识', '视频']).原因).toContain('没有叫「不认识」的员工')
  fs.writeFileSync(path.join(folder('丙'), '员工.json'), JSON.stringify(goodConfig({ 名字: '乙员工' })))
  expect(put(['乙员工', '视频']).原因).toContain('有 2 位')
  expect(put(['总管', '视频']).原因).toContain('总管自己')
  expect(del('总管').原因).toContain('总管自己')
  expect(put(['甲员工', '九个字的部门名字啊']).办成).toBe(false)
  expect(shape()).toEqual({})
  expect(desk.cards()).toEqual([])
})

test('删员工：说完才出卡，点了才删；资料留着，随时找回来，部门还在', async () => {
  put(['甲员工', '视频'])
  appendEntry(folder('甲'), '你', '你好', new Date('2026-12-23T09:00:00'))
  clones = { 甲: ['分身-1'] }
  expect(del('甲员工')).toMatchObject({ 办成: true, 这一轮说完出卡: ['甲员工'] })
  const c = last('删除')
  expect(c.态).toBe('等')
  expect(c.人[0]!.小字).toMatch(/^上次找它：12 月 23 日 · 还有 1 个分身，会一起关掉$/)
  expect(desk.sidebar('总管')).toMatchObject([{ label: '删除', text: '甲员工' }])
  expect(desk.sidebar('甲')).toEqual([])
  expect(fs.existsSync(folder('甲'))).toBe(true)
  await press()
  expect(fs.existsSync(folder('甲'))).toBe(false)
  expect(fs.existsSync(path.join(place.root, '删掉的员工', '甲', '对话'))).toBe(true)
  expect(last('删除')).toMatchObject({ 态: '完', 人: [{ 态: '删了', 小字: '资料留着' }] })
  expect(desk.sidebar('总管')).toEqual([])
  open() // 重开以后照样能找回
  await desk.act({ 做: '找回', 卡: c.卡, 谁: '甲' })
  expect(last('删除').人[0]).toMatchObject({ 态: '回来了', 小字: '回来了，在「视频」' })
  expect(shape()).toEqual({ 视频: ['甲'] })
  expect(service.list(place).find(e => e.id === '甲')!.问题).toEqual([])
})

test('老板叫停、出错的那一轮不出删除卡', () => {
  turn([{ 操作: '删除', 谁: ['甲员工'] }], { normal: false })
  expect(desk.cards()).toEqual([])
})

test('忙着的不删：全忙不出卡；有的忙单列、不算人数；点下去那一刻才忙的也不删，别的照删', async () => {
  busy = { 甲: '后台还有 1 件活' }
  expect(del('甲员工')).toMatchObject({ 办成: false, 在忙先不删: [{ 名字: '甲员工', 为什么: '后台还有 1 件活' }] })
  expect(desk.cards()).toEqual([])
  del('甲员工', '乙员工', '丙员工')
  const c = last('删除')
  expect(c.人.map(p => [p.id, p.态])).toEqual([['乙', '等'], ['丙', '等'], ['甲', '忙']])
  expect(c.人[2]!.小字).toBe('这次不删：后台还有 1 件活，做完才能删')
  expect(askText(c.人)).toBe('2 位：乙员工、丙员工')
  busy = { 甲: '后台还有 1 件活', 乙: '它正在干活' }
  await press(c)
  expect(last('删除').人.map(p => [p.id, p.态])).toEqual([['乙', '没删'], ['丙', '删了'], ['甲', '没删']])
  expect(fs.existsSync(folder('乙')) && fs.existsSync(folder('甲'))).toBe(true)
  busy = {}
  await desk.act({ 做: '再试', 卡: c.卡, 谁: '乙', 名字: '乙员工', 分身: [] })
  expect(last('删除').人[0]!.态).toBe('删了')
})

test('挪不动：那位还在，写清为什么；分身比卡上多了也不删', async () => {
  fail = { 甲: '电脑不让挪它的文件夹' }
  del('甲员工', '乙员工')
  await press()
  expect(last('删除').人).toMatchObject([{ 态: '没删', 小字: '没删成：电脑不让挪它的文件夹。它还在原来的地方，照样能用' }, { 态: '删了' }])
  expect(fs.existsSync(folder('甲'))).toBe(true)
})

test('同时只有一张没点的：又说一批并进新卡，旧的点不动；去掉一位、算了', async () => {
  del('甲员工')
  const old = last('删除')
  del('乙员工', '丙员工')
  const c = last('删除')
  expect(desk.cards().map(x => x.态)).toEqual(['换了', '等'])
  expect(c.人.map(p => p.id)).toEqual(['甲', '乙', '丙'])
  await expect(press(old)).rejects.toThrow('已经点过')
  await desk.act({ 做: '去掉', 卡: c.卡, 谁: '乙' })
  await desk.act({ 做: '去掉', 卡: c.卡, 谁: '丙' })
  await expect(desk.act({ 做: '去掉', 卡: c.卡, 谁: '甲' })).rejects.toThrow('算了')
  await desk.act({ 做: '算了', 卡: c.卡 })
  expect(last('删除').态).toBe('没删')
  expect(service.list(place)).toHaveLength(5)
})

test('自己在资料里先删掉的，从没点的卡里去掉；同名新招的不算它', async () => {
  del('甲员工', '乙员工')
  await kept.keep(folder('甲'))
  writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工' }))
  expect(last('删除').人.map(p => p.id)).toEqual(['乙'])
  await kept.keep(folder('乙'))
  expect(last('删除').态).toBe('没删')
  expect(desk.sidebar('总管')).toEqual([])
  expect(fs.existsSync(folder('甲'))).toBe(true)
})

test('删到一半 Crewdeck 关了：重开照实写，挪走的写删了、能找回，没挪的写没删；不会接着自己删', async () => {
  const file = path.join(place.state, '管员工.json')
  for (const again of [false, true]) { // 第二遍：从「再试」点下去的
    del('甲员工', '乙员工')
    if (again) {
      fail = { 甲: '电脑不让挪它的文件夹', 乙: '电脑不让挪它的文件夹' }
      await press()
      fail = {}
    }
    let disk = ''
    crash = () => { disk ||= fs.readFileSync(file, 'utf8') } // 甲刚挪走、卡还没记上的那一刻
    const c = last('删除')
    await (again ? desk.act({ 做: '再试', 卡: c.卡, 谁: '甲', 名字: '甲员工', 分身: [] }) : press(c))
    crash = undefined
    if (!again) kept.restore(kept.list().find(k => k.id === '乙')!.留, service.list(place))
    fs.writeFileSync(file, disk)
    open()
    const spy = glitch('lstatSync', p => p === path.join(place.root, '删掉的员工', '甲'), 0)
    desk.cards() // 留底这会儿看不清：先不下结论，不能记成没删
    spy.mockRestore()
    expect(last('删除')).toMatchObject({ 态: '完', 人: [{ id: '甲', 态: '删了', 小字: '资料留着' }, { id: '乙', 态: '没删' }] })
    expect(desk.sidebar('总管')).toEqual([])
    expect(fs.existsSync(folder('乙'))).toBe(true)
    await desk.act({ 做: '找回', 卡: c.卡, 谁: '甲' })
    expect(last('删除').人[0]!.态).toBe('回来了')
  }
})

test('找回挪完、卡没记上就关了：重开卡上写回来了', async () => {
  del('甲员工')
  await press()
  const disk = fs.readFileSync(path.join(place.state, '管员工.json'), 'utf8')
  await desk.act({ 做: '找回', 卡: last('删除').卡, 谁: '甲' })
  fs.writeFileSync(path.join(place.state, '管员工.json'), disk)
  open()
  expect(last('删除').人[0]).toMatchObject({ 态: '回来了', 小字: '回来了，没分部门' })
})

test('点「删除」时卡存不上：一位都不动手', async () => {
  del('甲员工')
  const c = last('删除')
  fs.chmodSync(place.state, 0o555)
  try { await expect(press(c)).rejects.toThrow('存不上') } finally { fs.chmodSync(place.state, 0o755) }
  expect(fs.existsSync(folder('甲'))).toBe(true)
  await press(c)
  expect(last('删除').人[0]!.态).toBe('删了')
})

const rename = (id: string, 名字: string) => fs.writeFileSync(path.join(folder(id), '员工.json'), JSON.stringify(goodConfig({ 名字 })))
test('出卡后改了名：卡跟着写新名字；照旧名字点的不删，看清再点才删；删的就是卡上那位', async () => {
  del('甲员工')
  const before = last('删除')
  rename('甲', '张三')
  rename('乙', '甲员工')
  await press(before) // 窗口还没刷新，卡上还写着「甲员工」
  expect(fs.existsSync(folder('甲')) && fs.existsSync(folder('乙'))).toBe(true)
  const c = last('删除')
  expect(c.人[0]).toMatchObject({ id: '甲', 名字: '张三', 态: '没删' })
  expect(c.人[0]!.小字).toContain('原来叫「甲员工」')
  await desk.act({ 做: '再试', 卡: c.卡, 谁: '甲', 名字: '张三', 分身: [] })
  expect(kept.list().map(k => k.名字)).toEqual(['张三'])
  // 没点的时候改名，又说删另一位：并进新卡还是同一个人
  del('丙员工')
  rename('丙', '李四')
  rename('丁', '丙员工')
  del('甲员工') // 现在是文件夹「乙」
  const both = last('删除')
  expect(both.人.map(p => [p.id, p.名字])).toEqual([['丙', '李四'], ['乙', '甲员工']])
  await press(both)
  expect(kept.list().map(k => k.名字).sort()).toEqual(['张三', '李四', '甲员工'].sort())
  expect(fs.existsSync(folder('丁'))).toBe(true)
})

test('两位同名：照名册里的写法能指明哪一位，卡上分得清，删的就是那位', async () => {
  rename('乙', '甲员工')
  expect(del('甲员工').原因).toContain('甲员工（甲）、甲员工（乙）')
  desk.began('总管', chief(), true, '')
  const book = JSON.parse(fs.readFileSync(path.join(chief(), ROSTER_FILE), 'utf8')) as { 员工: { 写法?: string }[] }
  expect(book.员工.flatMap(e => e.写法 ?? [])).toEqual(['甲员工（甲）', '甲员工（乙）'])
  desk.ended('总管', false)
  expect(del('甲员工（甲）')).toMatchObject({ 这一轮说完出卡: ['甲员工（甲）'] })
  expect(last('删除').人).toMatchObject([{ id: '甲', 小字: expect.stringContaining('文件夹叫「甲」') }])
  await press()
  expect(fs.existsSync(folder('甲'))).toBe(false)
  expect(fs.existsSync(folder('乙'))).toBe(true)
  expect(put(['甲员工（乙）', '视频'])).toMatchObject({ 办成: true })
  expect(shape()).toEqual({ 视频: ['乙'] })
})

test('关大脑那会儿文件夹换了人：挪之前再认一次，不挪', async () => {
  del('甲员工')
  const was = kept.only.set.bind(kept.only)
  kept.only.set = (id, 身份) => {
    fs.renameSync(folder('甲'), path.join(place.root, '别处'))
    writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工' }))
    return was(id, 身份)
  }
  await press()
  expect(fs.existsSync(folder('甲'))).toBe(true)
  expect(last('删除').人[0]!.小字).toContain('已经换了人')
  expect(kept.list()).toEqual([])
})

test('说了这次不删的，收轮前闲下来也不放进来；以后又说了一遍才算', async () => {
  busy = { 甲: '它正在干活' }
  desk.began('总管', chief(), true, '把甲员工、乙员工删了')
  fs.writeFileSync(path.join(chief(), ASKS, 'x.json'), JSON.stringify({ 口令: code(), 操作: '删除', 谁: ['甲员工', '乙员工'] }))
  ;(desk as unknown as { look(): void }).look()
  busy = {}
  desk.ended('总管', true)
  expect(last('删除').人.map(p => [p.id, p.态])).toEqual([['乙', '等'], ['甲', '忙']])
  del('丙员工')
  expect(last('删除').人.map(p => [p.id, p.态])).toEqual([['乙', '等'], ['丙', '等'], ['甲', '忙']]) // 并卡也不放进来
  del('甲员工')
  expect(last('删除').人.find(p => p.id === '甲')!.态).toBe('等')
  await press()
  expect(kept.list()).toHaveLength(3)
})

test('出卡后多开了分身：先不删，行上写清还有几个、会一起关掉，照这个再点才删', async () => {
  del('甲员工')
  const c = last('删除')
  clones = { 甲: ['分身-1', '分身-2'] }
  await press(c)
  const p = last('删除').人[0]!
  expect(p).toMatchObject({ 态: '没删', 分身: ['分身-1', '分身-2'] })
  expect(p.小字).toContain('还有 2 个分身，会一起关掉')
  clones = { 甲: ['分身-1', '分身-2', '分身-3'] } // 看过以后又多了：还是拦
  await desk.act({ 做: '再试', 卡: c.卡, 谁: '甲', 名字: p.名字, 分身: p.分身 })
  expect(fs.existsSync(folder('甲'))).toBe(true)
  const now = last('删除').人[0]!
  expect(now.小字).toContain('还有 3 个分身')
  await desk.act({ 做: '再试', 卡: c.卡, 谁: '甲', 名字: now.名字, 分身: now.分身 })
  expect(last('删除').人[0]!.态).toBe('删了')
})

test('没点的、还能找回的、还能撤的卡，再多的新卡也挤不掉；员工文件夹一时读不出也不当成没删', async () => {
  del('甲员工')
  await press()
  del('乙员工')
  for (let i = 0; i < 205; i++) put(['丙员工', i % 2 ? '视频' : '写作'])
  open()
  const cards = desk.cards()
  expect(cards.length).toBeLessThanOrEqual(200)
  expect(cards.filter(c => c.类 === '删除').map(c => c.态)).toEqual(['完', '等'])
  expect(cards.at(-1)!.态).toBe('能撤')
  const employees = path.join(place.root, '员工')
  fs.chmodSync(employees, 0o000)
  try {
    expect(last('删除').态).toBe('等')
    open()
    expect(last('删除').态).toBe('等')
  } finally { fs.chmodSync(employees, 0o755) }
  open()
  expect(desk.sidebar('总管')).toMatchObject([{ text: '乙员工' }])
  await press()
  expect(last('删除').人[0]!.态).toBe('删了')
  await desk.act({ 做: '找回', 卡: desk.cards().find(c => c.类 === '删除')!.卡, 谁: '甲' })
  expect(fs.existsSync(folder('甲'))).toBe(true)
}, 90_000)

test('部门的记录一时读不出：能撤的卡不丢那份原样，读得出了照样能撤', async () => {
  put(['甲员工', '视频'])
  const file = fs.readdirSync(path.join(place.state, '部门')).map(x => path.join(place.state, '部门', x))[0]!
  fs.chmodSync(file, 0o000)
  try {
    expect(last('部门').态).toBe('撤不了')
    del('乙员工') // 顺手存了一次卡
  } finally { fs.chmodSync(file, 0o600) }
  await desk.act({ 做: '撤销', 卡: last('部门').卡 })
  expect(shape()).toEqual({})
})

test('找回来：说名字就行，出一张卡，点了才回来；有同名的不覆盖；删过两位同名的先问；没删过的说清', async () => {
  expect(back('甲员工').原因).toContain('没删过')
  put(['甲员工', '运营'])
  del('甲员工')
  await press()
  expect(back('甲员工')).toMatchObject({ 办成: true, 这一轮说完出卡: ['甲员工'], 怎么说: expect.stringContaining('还没回来') })
  expect(fs.existsSync(folder('甲'))).toBe(false)
  expect(last('找回')).toMatchObject({ 态: '等', 谁: { 名字: '甲员工', 小字: '1 月 1 日删的' } })
  expect(desk.sidebar('总管')).toMatchObject([{ label: '找回', text: '甲员工' }])
  writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工' }))
  await bring()
  expect(last('找回')).toMatchObject({ 态: '没回来', 谁: { 小字: '1 月 1 日删的', 原因: '现在有一位同名的，旧的先没放回来，资料还留着' } })
  expect(desk.sidebar('总管')).toEqual([])
  await desk.act({ 做: '找回', 卡: last('删除').卡, 谁: '甲' })
  expect(last('删除').人[0]).toMatchObject({ 态: '重名' })
  expect(fs.existsSync(path.join(place.root, '删掉的员工', '甲'))).toBe(true)
  expect(released).toEqual([]) // 被拒：新来那位的会话、等你点的卡一样不动
  await kept.keep(folder('甲'))
  expect(back('甲员工').原因).toContain('删掉过 2 位')
  await bring() // 卡上的「再找回」
  expect(last('找回')).toMatchObject({ 态: '回来了', 谁: { id: '甲', 小字: '回来了，在「运营」' } })
  expect(last('找回').谁.原因).toBeUndefined()
  await expect(bring()).rejects.toThrow('已经点过了')
  expect(last('删除').人[0]!.态).toBe('回来了')
  expect(shape()).toEqual({ 运营: ['甲'] })
  expect(back('没这个人').原因).toContain('没有删掉过')
})

test.each(['你把甲员工找回来了吗？', '把甲员工找回来，算了，先别', '帮我把甲员工之前写的周报找回来，员工先别恢复', '今天天气怎么样'])('老板说「%s」，总管却写了找回：只出卡，老板不点就不回来', async 话 => {
  await kept.keep(folder('甲'))
  turn([{ 操作: '找回', 谁: ['甲员工'] }], { 话 })
  expect(fs.existsSync(folder('甲'))).toBe(false)
  await desk.act({ 做: '算了', 卡: last('找回').卡 })
  expect(last('找回').态).toBe('没找')
  expect(desk.sidebar('总管')).toEqual([])
  await expect(bring()).rejects.toThrow('已经点过了')
  expect(fs.existsSync(folder('甲'))).toBe(false)
  expect(kept.list()).toHaveLength(1)
})

test('不是老板当面说的、口令不对、这一轮被叫停的：不出找回卡', async () => {
  await kept.keep(folder('甲'))
  const ask = { 操作: '找回', 谁: ['甲员工'] }
  expect(turn([ask], { boss: false })[0]).toMatchObject({ 办成: false })
  expect(turn([ask], { 口令: '旧的' })[0]).toMatchObject({ 办成: false })
  turn([ask], { normal: false })
  expect(desk.cards()).toEqual([])
})

test('一次找回几位：一位一张，左边合成一行；各点各的；又说一遍挪到最下面、不多出一张；有一位没成照实写；重开还在', async () => {
  for (const id of ['甲', '乙', '丙']) await kept.keep(folder(id))
  back('甲员工', '乙员工', '丙员工')
  expect(backs().map(c => c.谁.名字)).toEqual(['甲员工', '乙员工', '丙员工'])
  expect(desk.sidebar('总管')).toMatchObject([{ label: '找回', text: '3 位：甲员工、乙员工、丙员工' }])
  back('甲员工')
  open()
  expect(backs().map(c => c.谁.名字)).toEqual(['乙员工', '丙员工', '甲员工'])
  fs.rmSync(path.join(place.root, '删掉的员工', '乙'), { recursive: true }) // 他自己从访达里删了
  const [b, c, a] = backs() as [ReturnType<typeof last<'找回'>>, ReturnType<typeof last<'找回'>>, ReturnType<typeof last<'找回'>>]
  await bring(b)
  await bring(c)
  await desk.act({ 做: '算了', 卡: a.卡 })
  expect(backs()).toMatchObject([{ 态: '看不清', 谁: { 原因: expect.stringContaining('对不上号') } }, { 态: '回来了', 谁: { id: '丙' } }, { 态: '没找' }])
  expect(desk.sidebar('总管')).toEqual([])
  expect(kept.list().map(k => k.名字)).toEqual(['甲员工'])
})

test.each(['在删除卡上先找回了', '挪回来了、卡没记上就关了'] as const)('要找回两位，其中甲%s：再把乙「算了」，甲照写回来了、能去找它，乙写没找回，重开也一样', async way => {
  const file = path.join(place.state, '管员工.json')
  del('甲员工', '乙员工')
  await press()
  back('甲员工', '乙员工')
  const disk = fs.readFileSync(file, 'utf8')
  if (way === '在删除卡上先找回了') await desk.act({ 做: '找回', 卡: last('删除').卡, 谁: '甲' })
  else {
    await bring(backs()[0])
    fs.writeFileSync(file, disk)
    open()
    await expect(desk.act({ 做: '算了', 卡: (JSON.parse(disk) as Record<string, { 卡: { 类: string; 卡: string }[] }>)[Object.keys(JSON.parse(disk) as object)[0]!]!.卡.find(c => c.类 === '找回')!.卡 })).rejects.toThrow('已经点过了') // 窗口还没刷新就点了「算了」
  }
  expect(desk.sidebar('总管')).toMatchObject([{ text: '乙员工' }])
  await desk.act({ 做: '算了', 卡: last('找回').卡 })
  for (let i = 0; i < 2; i++) {
    expect(backs()).toMatchObject([{ 态: '回来了', 谁: { id: '甲', 小字: '回来了，没分部门' } }, { 态: '没找', 谁: { 名字: '乙员工' } }])
    expect(last('删除').人).toMatchObject([{ 态: '回来了' }, { 态: '删了' }])
    expect(desk.sidebar('总管')).toEqual([])
    open()
  }
  expect(fs.existsSync(folder('乙'))).toBe(false)
})

test('删除卡还没点，其中一位在资料里先删了，窗口没刷新就点「算了」：只写还在的那位没删', async () => {
  del('甲员工', '乙员工')
  const c = last('删除')
  await kept.keep(folder('甲'))
  await desk.act({ 做: '算了', 卡: c.卡 })
  expect(last('删除')).toMatchObject({ 态: '没删', 人: [{ 名字: '乙员工' }] })
  expect(last('删除').人).toHaveLength(1)
})

test('删的时候例行任务开没开读不出：找回来以后，卡上和删除卡上都写着先关着', async () => {
  fs.writeFileSync(path.join(folder('甲'), '例行任务.md'), '- 每天 9:00 看一眼\n')
  fs.writeFileSync(path.join(place.state, '例行任务状态.json'), '坏了')
  del('甲员工')
  await press()
  back('甲员工')
  await bring()
  const said = expect.stringMatching(/^回来了，没分部门。例行任务原来开没开记不清了，先都关着/)
  expect(last('找回').谁.小字).toEqual(said)
  expect(last('删除').人[0]!.小字).toEqual(said)
})

test('老王、小张先后用过同一个文件夹：老王回来又删了、小张占了那个位置，老王的卡不再指到小张', async () => {
  const rename = (名字: string) => fs.writeFileSync(path.join(folder('甲'), '员工.json'), JSON.stringify(goodConfig({ 名字 })))
  rename('老王')
  del('老王')
  await press()
  const first = last('删除').卡
  writeEmployee(place.root, '甲', goodConfig({ 名字: '小张' }), '后来的')
  await kept.keep(folder('甲'))
  back('老王', '小张')
  const [wang, zhang] = backs() as [ReturnType<typeof last<'找回'>>, ReturnType<typeof last<'找回'>>]
  await bring(wang)
  await bring(zhang)
  expect(backs()).toMatchObject([{ 态: '回来了' }, { 态: '没回来', 谁: { 名字: '小张' } }])
  await kept.keep(folder('甲'))
  await bring(zhang)
  expect(intro('甲')).toContain('后来的')
  for (let i = 0; i < 2; i++) {
    expect(backs()).toMatchObject([{ 态: '走了', 谁: { 名字: '老王', 小字: '找回来过，后来又删了' } }, { 态: '回来了', 谁: { id: '甲', 名字: '小张' } }])
    expect(desk.cards().find(c => c.卡 === first)).toMatchObject({ 人: [{ 名字: '老王', 态: '走了', 小字: '找回来过，后来又删了' }] })
    open()
  }
  back('老王') // 还能再找，新出一张
  expect(last('找回')).toMatchObject({ 态: '等', 谁: { 名字: '老王' } })
  expect(backs()).toHaveLength(3)
})

test('同一天删了两位同名的，都因为重名没回来：资料在哪、为什么没成都写着，重开也分得清，点哪张回来的就是哪位', async () => {
  await kept.keep(folder('甲'))
  writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工' }), '后来的')
  await kept.keep(folder('甲'))
  writeEmployee(place.root, '占着', goodConfig({ 名字: '甲员工' }))
  back(...kept.list().map(k => k.留))
  for (const c of backs()) await bring(c)
  fs.writeFileSync(path.join(folder('占着'), '员工.json'), JSON.stringify(goodConfig({ 名字: '改了名' })))
  open()
  expect(backs().map(c => c.谁.小字).sort()).toEqual(['1 月 1 日删的 · 资料在「甲 2」', '1 月 1 日删的 · 资料在「甲」'].sort())
  for (const c of backs()) expect(c).toMatchObject({ 态: '没回来', 谁: { 原因: expect.stringContaining('同名') } })
  await bring(backs().find(c => c.谁.小字.includes('「甲」'))!)
  expect(intro('甲')).not.toContain('后来的')
  expect(kept.list().map(k => k.放在)).toEqual(['甲 2'])
})

test('删除卡和找回卡可以同时等着：左边各一行，各点各的', async () => {
  await kept.keep(folder('甲'))
  turn([{ 操作: '删除', 谁: ['乙员工'] }, { 操作: '找回', 谁: ['甲员工'] }], { 话: '把乙员工删了' })
  expect(desk.sidebar('总管').map(a => [a.label, a.text])).toEqual([['删除', '乙员工'], ['找回', '甲员工']])
  expect(new Set(desk.sidebar('总管').map(a => a.seq)).size).toBe(2)
  await bring()
  expect(desk.sidebar('总管').map(a => a.label)).toEqual(['删除'])
  expect(fs.existsSync(folder('乙'))).toBe(true)
})

test('名字跟别人的文件夹名只差大小写：总管写错了，卡上写的就是会删的那位；改了名再点，不删，让老板看清', async () => {
  for (const [id, name] of [['一号', 'Leo'], ['leo', '文案助手']] as const) writeEmployee(place.root, id, goodConfig({ 名字: name }))
  const shown = () => last('删除').人.map(p => p.名字)
  expect(turn([{ 操作: '删除', 谁: ['leo'] }], { 话: '把 Leo 删了' })[0]).toMatchObject({ 办成: true })
  expect(shown()).toEqual(['文案助手']) // 总管错写成了别人的文件夹名：卡上看得见不是 Leo
  await desk.act({ 做: '算了', 卡: last('删除').卡 })
  expect(turn([{ 操作: '删除', 谁: ['Leo'] }], { 话: '把 Leo 删了' })[0]).toMatchObject({ 办成: true })
  expect(shown()).toEqual(['Leo'])
  await press()
  expect([fs.existsSync(folder('一号')), fs.existsSync(folder('leo'))]).toEqual([false, true])
  expect(kept.list().map(k => k.名字)).toEqual(['Leo'])
})
test('名字带点号、一个名字是另一个开头的：直接说、回「可以」都动对人', async () => {
  for (const [id, name] of [['写', '文案助手2.0'], ['流', '线索'], ['侦', '线索侦探']] as const) writeEmployee(place.root, id, goodConfig({ 名字: name }))
  expect(turn([{ 操作: '删除', 谁: ['文案助手2.0'] }], { 话: '把文案助手2.0删了' })[0]).toMatchObject({ 办成: true })
  expect(turn([{ 操作: '分部门', 改: [{ 谁: '文案助手2.0', 到: '运营' }] }], { 话: '文案助手2.0放到运营' })[0]).toMatchObject({ 办成: true })
  expect(turn([{ 操作: '删除', 谁: ['线索侦探', '线索'] }], { 话: '把线索侦探删了' })[0]).toMatchObject({ 办成: false, 原因: expect.stringContaining('没提到「线索」') })
  appendEntry(chief(), '员工', '要把文案助手2.0删掉吗？')
  expect(turn([{ 操作: '删除', 谁: ['文案助手2.0'] }], { 话: '可以' })[0]).toMatchObject({ 办成: true })
  // 删掉过两位「文案助手2.0」：先问是哪位，照编号找对
  await kept.keep(folder('写'))
  writeEmployee(place.root, '写', goodConfig({ 名字: '文案助手2.0' }), '后来的')
  await kept.keep(folder('写'))
  expect(back('文案助手2.0').原因).toContain('删掉过 2 位')
  back(kept.list().find(k => k.放在 === '写 2')!.留)
  expect(last('找回').谁).toMatchObject({ 名字: '文案助手2.0', 小字: '1 月 1 日删的 · 资料在「写 2」' })
  await bring()
  expect(fs.readFileSync(path.join(folder('写'), '我是谁.md'), 'utf8')).toContain('后来的')
})

test('招人时说好的部门：草稿上写着，入职就进去；那时部门没了就不分、说一声；招人不让前面那次撤销失效', async () => {
  const draft = (name: string) => {
    const dir = path.join(place.root, '总管的桌面', '草稿', name)
    fs.mkdirSync(path.dirname(dir), { recursive: true })
    fs.renameSync(writeEmployee(place.root, `起草-${name}`, goodConfig({ 名字: name })), dir)
  }
  const join = (name: string) => {
    fs.renameSync(path.join(place.root, '总管的桌面', '草稿', name), folder(name))
    fs.writeFileSync(path.join(place.state, '已入职.json'), '{}')
    desk.hired(name)
  }
  put(['甲员工', '视频'], ['乙员工', '写作'])
  draft('新人')
  draft('晚到')
  expect(turn([{ 操作: '招人放部门', 草稿: '没有', 部门: '视频' }])[0]!.原因).toContain('没有「没有」这份草稿')
  turn([{ 操作: '招人放部门', 草稿: '新人', 部门: '视频' }, { 操作: '招人放部门', 草稿: '晚到', 部门: '写作' }])
  const drafts = ['新人', '晚到'].map(id => ({ id, 名字: id })) as Parameters<typeof desk.withDept>[0]
  expect(desk.withDept(drafts).map(d => d.部门)).toEqual(['视频', '写作'])
  join('新人')
  expect(shape().视频).toEqual(['甲', '新人'])
  expect(last('部门').态).toBe('能撤')
  await desk.act({ 做: '撤销', 卡: last('部门').卡 })
  expect(shape()).toEqual({ 视频: ['新人'] }) // 新来的留在原地
  join('晚到')
  expect(shape()).toEqual({ 视频: ['新人'] }) // 「写作」没了：不悄悄重建
  expect(hiredList(place)).toEqual([])
})

const hire = (name: string, 部门: string) => {
  const dir = path.join(place.root, '总管的桌面', '草稿', name)
  fs.mkdirSync(path.dirname(dir), { recursive: true })
  fs.renameSync(writeEmployee(place.root, `起草-${name}`, goodConfig({ 名字: name })), dir)
  const reply = turn([{ 操作: '招人放部门', 草稿: name, 部门 }])[0]!
  noteHired(place, { id: name, 名字: name, 头衔: '' })
  fs.renameSync(dir, folder(name))
  desk.hired(name)
  return reply
}
test.each(['改部门名', '删部门'] as const)('%s以后入职新建了同名部门，再撤销：旧的、新来的、别的部门都在，记录读得回来', async op => {
  put(['甲员工', '运营'], ['乙员工', '写作'])
  turn([{ 操作: op, 部门: '运营', 改成: '市场' }])
  hire('新人', '运营')
  expect(last('部门').态).toBe('能撤')
  await desk.act({ 做: '撤销', 卡: last('部门').卡 })
  expect(D.read().存档).toBe('好')
  expect(shape()).toEqual({ 运营: ['甲', '新人'], 写作: ['乙'] })
})

test('部门记录坏了又重建，版号从头数：旧卡不能撤，新部门不会被清空', async () => {
  put(['甲员工', '视频'])
  const old = last('部门')
  const file = path.join(place.state, '部门', fs.readdirSync(path.join(place.state, '部门'))[0]!)
  fs.writeFileSync(file, '坏了')
  expect(put(['乙员工', '写作'])).toMatchObject({ 办成: false, 原因: expect.stringContaining('记录坏了') }) // 总管不能从空的重建，把别人的都丢了
  expect(fs.readFileSync(file, 'utf8')).toBe('坏了')
  D.act({ 做: '建', 名字: '重新来', 加: [] })
  expect(D.read().版).toBe(1)
  expect(desk.cards().find(c => c.卡 === old.卡)!.态).toBe('撤不了')
  await expect(desk.act({ 做: '撤销', 卡: old.卡 })).rejects.toThrow('撤销不了')
  expect(shape()).toEqual({ 重新来: [] })
})

test('只建空部门：马上有，能撤；名字不行的当场说，不等到入职', async () => {
  expect(turn([{ 操作: '建部门', 部门: ['读书', '运动'] }])[0]).toMatchObject({ 办成: true })
  expect(shape()).toEqual({ 读书: [], 运动: [] })
  expect(last('部门')).toMatchObject({ 题: '建了 2 个部门', 态: '能撤' })
  await desk.act({ 做: '撤销', 卡: last('部门').卡 })
  expect(shape()).toEqual({})
  expect(turn([{ 操作: '建部门', 部门: ['九个字的部门名字啊'] }])[0]!.原因).toContain('最多 8 个字')
  expect(hire('新人', '九个字的部门名字啊')).toMatchObject({ 办成: false, 原因: expect.stringContaining('最多 8 个字') })
  expect(hire('新人二', '全部')).toMatchObject({ 办成: false, 原因: expect.stringContaining('现成的名字') })
  expect(hire('新人三', '读书')).toMatchObject({ 办成: true })
  expect(shape()).toEqual({ 读书: ['新人三'] })
})

test('入职时部门没放成：删掉的写没了，只是没存上的写没放成', () => {
  put(['甲员工', '视频'])
  const dir = path.join(place.state, '部门')
  const real = desk.hired.bind(desk)
  desk.hired = id => { fs.chmodSync(dir, 0o555); try { real(id) } finally { fs.chmodSync(dir, 0o755) } }
  hire('新人', '视频')
  expect(hiredList(place).at(-1)).toMatchObject({ 部门: '视频', 没放成: true })
  desk.hired = id => { D.act({ 做: '删', id: D.read().部门[0]!.id, 原名: '视频', 名单: D.read().部门[0]!.名单 }); real(id) }
  hire('新人二', '视频')
  expect(hiredList(place).at(-1)).toMatchObject({ 部门: '视频', 没了: true })
})

test('老板没提的人和事，总管写了也不办；接着上一条说「可以」、说一类人的能办', () => {
  const only = (话: string, ask: object, more = {}) => turn([ask], { 话, ...more })[0]!
  const cut = (...谁: string[]) => ({ 操作: '删除', 谁 })
  const say = (类: '你' | '员工', text: string) => appendEntry(chief(), 类, text)
  for (const 话 of ['今天天气怎么样', '你好呀', '帮我看看这个网页 https://x.test/a', '好奇怪的天气']) {
    expect(only(话, cut('甲员工'))).toMatchObject({ 办成: false, 原因: expect.stringContaining('他回了再办') })
    expect(only(话, { 操作: '分部门', 改: [{ 谁: '甲员工', 到: '视频' }] }).办成).toBe(false)
  }
  expect(only('把甲员工删了，顺便看看这个网页', cut('甲员工', '乙员工')).原因).toContain('没提到「乙员工」')
  expect(desk.cards()).toEqual([])
  expect(shape()).toEqual({})
  expect(only('把甲员工删了', cut('甲员工')).办成).toBe(true)
  expect(only('半年没找过的都不要了', cut('乙员工', '丙员工')).办成).toBe(true)
  expect(only('把没分部门的都分一下', { 操作: '分部门', 改: [{ 谁: '丁员工', 到: '视频' }] }).办成).toBe(true)
  expect(only('写东西的那两位放一块儿吧，就叫创作部', { 操作: '分部门', 改: [{ 谁: '甲员工', 到: '创作部' }, { 谁: '乙员工', 到: '创作部' }] }).办成).toBe(true) // 真 Claude 试跑时碰到的
  say('你', '那几个吃灰的怎么办')
  say('员工', '吃灰的是丙员工，要删的话我出卡')
  say('你', '可以，就这样')
  expect(only('可以，就这样', cut('丙员工')).办成).toBe(true)
  expect(only('可以，就这样', cut('丁员工')).原因).toContain('没提到「丁员工」')
})

test('不是这一轮总管写的都不办：没口令、上一轮的口令、收轮以后、被叫停、总管换了人', () => {
  const ask = { 操作: '分部门', 改: [{ 谁: '甲员工', 到: '视频' }] }
  const look = () => (desk as unknown as { look(): void }).look()
  const drop = (口令?: string) => fs.writeFileSync(path.join(chief(), ASKS, '外来.json'), JSON.stringify({ ...ask, 口令 }))
  expect(turn([ask], { 口令: '' })[0]!.原因).toContain('口令对不上')
  const old = code()
  expect(turn([ask], { 口令: old })[0]!.办成).toBe(false)
  const live = code()
  drop(live)
  look() // 已经收轮
  expect(shape()).toEqual({})
  desk.began('总管', chief(), true, '把甲员工分到视频')
  going = false
  drop(code())
  look() // 叫停了，还没收干净
  expect(shape()).toEqual({})
  desk.ended('总管', false)
  going = true
  desk.began('总管', chief(), true, '把甲员工分到视频')
  const now = code()
  fs.renameSync(chief(), path.join(place.root, '旧总管'))
  fs.cpSync(path.join(place.root, '旧总管'), chief(), { recursive: true })
  drop(now)
  look()
  desk.ended('总管', true)
  expect(shape()).toEqual({})
  // 上一轮的清不掉：没有新口令也不办
  drop(now)
  const asks = path.join(chief(), ASKS)
  fs.chmodSync(asks, 0o555)
  try { desk.began('总管', chief(), true, '把甲员工分到视频'); look() } finally { fs.chmodSync(asks, 0o755) }
  look()
  expect(shape()).toEqual({})
})

test('写到一半的等它写完；一直坏着的照实退回；名册每轮都是新的', () => {
  desk.began('总管', chief(), true, '把甲员工分到视频')
  const file = path.join(chief(), ASKS, '半截.json')
  const look = () => (desk as unknown as { look(): void }).look()
  fs.writeFileSync(file, '{"操作":"分部门","改":[{"谁":"甲')
  look()
  expect(fs.existsSync(file)).toBe(true)
  fs.writeFileSync(file, JSON.stringify({ 口令: code(), 操作: '分部门', 改: [{ 谁: '甲员工', 到: '视频' }] }))
  look()
  expect(shape()).toEqual({ 视频: ['甲'] })
  fs.writeFileSync(file, '{坏的')
  fs.utimesSync(file, new Date(Date.now() - 5000), new Date(Date.now() - 5000))
  look()
  expect(JSON.parse(fs.readFileSync(path.join(chief(), REPLIES, '半截.json'), 'utf8'))).toMatchObject({ 办成: false })
  busy = { 乙: '后台还有 2 件活' }
  desk.ended('总管', true)
  desk.began('总管', chief(), true)
  const book = JSON.parse(fs.readFileSync(path.join(chief(), ROSTER_FILE), 'utf8')) as { 部门: string[]; 员工: { 名字: string }[] }
  expect(book.部门).toEqual(['视频'])
  expect(book.员工.find(e => e.名字 === '甲员工')).toMatchObject({ 部门: '视频', 文件夹: '甲', 上次找它: '还没找过' })
  expect(book.员工.find(e => e.名字 === '乙员工')).toMatchObject({ 在忙: '后台还有 2 件活' })
  expect(book.员工.some(e => e.名字 === '总管')).toBe(false)
  expect(fs.readdirSync(path.join(chief(), REPLIES))).toEqual([])
})

test('卡摆着的时候同名换了人：点下去不删新来的', async () => {
  del('甲员工', '乙员工')
  const c = last('删除')
  await kept.keep(folder('甲'))
  writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工' }))
  await press(c)
  expect(fs.existsSync(folder('甲'))).toBe(true)
  expect(last('删除').人).toMatchObject([{ 态: '没删' }, { 态: '删了' }])
})

test('上次找它：被例行任务刷了几兆也翻得到老板那句；二十几位、每位几兆，一轮开头不卡', () => {
  const big = (id: string, rows: (i: number) => object, n: number) => fs.writeFileSync(path.join(folder(id), '对话', '0001.jsonl'),
    Array.from({ length: n }, (_, i) => JSON.stringify({ 序号: i + 1, 时间: new Date(Date.parse('2026-12-20T08:00:00') + i * 1000).toISOString(), ...rows(i) })).join('\n') + '\n')
  const talk = '演练'.repeat(500)
  big('甲', i => i === 0 ? { 类: '你', 内容: '你好' } : i % 2 ? { 类: '你', 内容: '到点了', 例行任务: { 事: '看', 时刻: '' } } : { 类: '员工', 内容: talk }, 2400)
  for (let k = 0; k < 24; k++) {
    writeEmployee(place.root, `多${k}`, goodConfig({ 名字: `多${k}` }))
    big(`多${k}`, i => i % 2 ? { 类: '员工', 内容: talk } : { 类: '你', 内容: '再看看' }, 2000)
  }
  const roster = () => (JSON.parse(fs.readFileSync(path.join(chief(), ROSTER_FILE), 'utf8')) as { 员工: { 名字: string; 上次找它: string }[] }).员工
  desk.began('总管', chief(), true)
  expect(roster().find(e => e.名字 === '甲员工')!.上次找它).toBe('12 月 20 日')
  const t = performance.now()
  desk.began('总管', chief(), true)
  const ms = performance.now() - t
  expect(roster().find(e => e.名字 === '甲员工')!.上次找它).toBe('12 月 20 日')
  expect(ms).toBeLessThan(400) // 平时几十毫秒，留足慢机器的余量
})

test('批量删的时候，前面那位还在关大脑，后面那位改了名：跳过，写清新旧名，看清再点才删', async () => {
  let spy: ReturnType<typeof glitch> | undefined
  for (const way of ['轮到之前', '挪之前', '读不出'] as const) {
    del('甲员工', '乙员工')
    const c = last('删除')
    const was = kept.only.set.bind(kept.only)
    if (way === '轮到之前') crash = () => rename('乙', '张三')
    else if (way === '挪之前') kept.only.set = (id, who) => { if (id === '乙') rename('乙', '李四'); return was(id, who) }
    else kept.only.set = (id, who) => {
      if (id === '乙') { // 改了名，核对的那一下又读不出
        rename('乙', '王五')
        spy = glitch('readFileSync', p => p === path.join(folder('乙'), '员工.json'), 1)
      }
      return was(id, who)
    }
    await press(c)
    crash = undefined
    kept.only.set = was
    spy?.mockRestore()
    if (way === '读不出') expect(last('删除').人[1]!.小字).toContain('这会儿叫什么读不出')
    const now = { 轮到之前: '张三', 挪之前: '李四', 读不出: '王五' }[way]
    expect(last('删除').人).toMatchObject([{ id: '甲', 态: '删了' }, { id: '乙', 名字: now, 态: '没删', 小字: expect.stringContaining('原来叫「乙员工」') }])
    expect(kept.list().map(k => k.id)).toEqual(['甲'])
    await desk.act({ 做: '再试', 卡: c.卡, 谁: '乙', 名字: now, 分身: [] })
    expect(kept.list().map(k => k.名字).sort()).toEqual([now, '甲员工'].sort())
    for (const k of kept.list()) kept.restore(k.留, service.list(place))
    rename('乙', '乙员工')
  }
})

test('同一轮里忙着的那位闲下来，总管又写一遍：还是不放进卡；下一轮老板再说才算', () => {
  busy = { 甲: '它正在干活' }
  desk.began('总管', chief(), true, '把甲员工、乙员工删了')
  const write = (n: string, 谁: string[]) => {
    fs.writeFileSync(path.join(chief(), ASKS, n), JSON.stringify({ 口令: code(), 操作: '删除', 谁 }))
    ;(desk as unknown as { look(): void }).look()
    return JSON.parse(fs.readFileSync(path.join(chief(), REPLIES, n), 'utf8')) as Record<string, unknown>
  }
  write('1.json', ['甲员工'])
  write('2.json', ['甲员工', '乙员工'])
  busy = {}
  expect(write('3.json', ['甲员工', '乙员工'])).toMatchObject({ 这一轮说完出卡: ['乙员工'], 在忙先不删: [{ 名字: '甲员工' }] })
  desk.ended('总管', true)
  expect(last('删除').人.map(p => [p.id, p.态])).toEqual([['乙', '等'], ['甲', '忙']])
  del('甲员工')
  expect(last('删除').人.every(p => p.态 === '等')).toBe(true)
})

/** 读这个文件（或看这个文件夹）的第 nth 次报一次错，别的照常；0 是每次都错。 */
function glitch(how: 'readFileSync' | 'lstatSync' | 'readdirSync', hit: (p: string) => boolean, nth = 1) {
  const real = fs[how] as (...a: unknown[]) => unknown
  let seen = 0
  return vi.spyOn(fs, how).mockImplementation(((p: unknown, ...more: unknown[]) => {
    if (typeof p === 'string' && hit(p) && (++seen === nth || !nth)) throw Object.assign(new Error('EIO'), { code: 'EIO' })
    return real(p, ...more)
  }) as never)
}
test('新建部门时部门记录读错过一次：不管错在第几次，撤销都不会清空原来的部门', async () => {
  put(['甲员工', '运营'])
  const file = path.join(place.state, '部门', fs.readdirSync(path.join(place.state, '部门'))[0]!)
  for (let nth = 1; nth <= 12; nth++) {
    const spy = glitch('readFileSync', p => p === file, nth)
    turn([{ 操作: '建部门', 部门: ['财务'] }], { 话: '建个财务部门' })
    spy.mockRestore()
    open()
    const c = last('部门')
    if (c.题.includes('财务') && c.态 === '能撤') await desk.act({ 做: '撤销', 卡: c.卡 })
    const now = D.read().部门
    expect(now.find(d => d.名字 === '运营')?.名单.map(p => p.员工), `第 ${nth} 次`).toEqual(['甲'])
    const left = now.find(d => d.名字 === '财务')
    if (left) D.act({ 做: '删', id: left.id, 原名: '财务', 名单: [] })
  }
})

test('留底那一份一时看不清：找回卡挤不掉，恢复、重开以后还能从原卡找回', async () => {
  del('甲员工')
  await press()
  for (let i = 0; i < 199; i++) put(['丙员工', i % 2 ? '视频' : '写作'])
  const spy = glitch('lstatSync', p => p === path.join(place.root, '删掉的员工', '甲'), 0)
  put(['丙员工', '视频'])
  put(['丙员工', '写作'])
  spy.mockRestore()
  put(['丙员工', '视频'])
  open()
  const c = last('删除')
  expect(c.人[0]!.态).toBe('删了')
  await desk.act({ 做: '找回', 卡: c.卡, 谁: '甲' })
  expect(fs.existsSync(folder('甲'))).toBe(true)
}, 90_000)

test('删掉过两位同名的，后来那位这会儿看不清：按名字找不猜，恢复了先问是哪位，照编号找对', async () => {
  await kept.keep(folder('甲'))
  writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工' }), '后来的')
  put(['甲员工', '运营'])
  await kept.keep(folder('甲'))
  const second = kept.list().find(k => k.放在 === '甲 2')!
  const spy = glitch('lstatSync', p => p === path.join(place.root, '删掉的员工', '甲 2'), 0)
  expect(turn([{ 操作: '找回', 谁: ['甲员工'] }])[0]).toMatchObject({ 办成: false, 原因: expect.stringContaining('看不清') })
  spy.mockRestore()
  expect(fs.existsSync(folder('甲'))).toBe(false)
  expect(turn([{ 操作: '找回', 谁: ['甲员工'] }])[0]).toMatchObject({ 办成: false, 原因: expect.stringContaining('删掉过 2 位') })
  back(second.留)
  await bring()
  expect(fs.readFileSync(path.join(folder('甲'), '我是谁.md'), 'utf8')).toContain('后来的')
  expect(shape()).toEqual({ 运营: ['甲'] })
})

test.each(['点卡', '跟总管说'] as const)('先后删了两位文件夹都叫甲的，第二位的记录全坏、全丢：%s找回，还是原来的文件夹、部门', async way => {
  await kept.keep(folder('甲'))
  writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工' }), '后来的')
  put(['甲员工', '运营'])
  del('甲员工')
  await press()
  const second = kept.list().find(k => k.放在 === '甲 2')!
  for (const home of [path.join(place.state, '删掉的员工', second.留), path.join(place.root, '删掉的员工', '.记录', second.留)]) {
    if (way === '点卡') fs.writeFileSync(path.join(home, '记录.json'), '坏了')
    else fs.rmSync(home, { recursive: true }) // 连旁边的名字都没了：照删除卡上记的
  }
  const c = last('删除')
  if (way === '点卡') await desk.act({ 做: '找回', 卡: c.卡, 谁: '甲' })
  else {
    back(second.留)
    await bring()
  }
  expect(last('删除').人[0]).toMatchObject({ id: '甲', 态: '回来了', 小字: expect.stringContaining('在「运营」') })
  expect(fs.readFileSync(path.join(folder('甲'), '我是谁.md'), 'utf8')).toContain('后来的')
  expect(shape()).toEqual({ 运营: ['甲'] })
})

/** 跑 f 的时候，第 nth 次读文件（不管读哪个、怎么读）出错：只错这一次、这个文件从此一直错、从此读什么都错。返回一共读了几次。 */
let paths: string[] = [] // 刚才那一遍依次动了哪些文件
/** 后两种是反过来：前面都错，到这一次才恢复；只算甲的文件夹，或者什么都算。 */
type Flaky = '只这一次' | '这个文件一直' | '什么都一直' | '甲错到这次' | '都错到这次'
const READS = ['readFileSync', 'lstatSync', 'readdirSync'] as const, WRITES = ['writeFileSync', 'renameSync', 'copyFileSync', 'mkdirSync', 'rmSync'] as const
function flaky(nth: number, how: Flaky, f: () => unknown, fns: readonly (typeof READS[number] | typeof WRITES[number])[] = READS) {
  let seen = 0, stuck = ''
  paths = []
  const spies = fns.map(fn => {
    const real = fs[fn] as (...a: unknown[]) => unknown
    return vi.spyOn(fs, fn).mockImplementation(((p: unknown, ...more: unknown[]) => {
      if (typeof p !== 'string' || !(p.startsWith(place.root) || p.startsWith(place.state))) return real(p, ...more)
      paths.push(p)
      if (++seen === nth) stuck = p
      if (seen <= nth && (how === '都错到这次' || (how === '甲错到这次' && p === folder('甲')))) throw Object.assign(new Error('EIO'), { code: 'EIO' })
      if (seen === nth || (stuck && (how === '什么都一直' || (how === '这个文件一直' && p === stuck)))) throw Object.assign(new Error('EIO'), { code: 'EIO' })
      return real(p, ...more)
    }) as never)
  })
  const done = () => { for (const s of spies) s.mockRestore(); return seen }
  if (f.constructor.name === 'AsyncFunction') return (f() as Promise<unknown>).catch(() => undefined).then(done) as unknown as number
  try { void f() } catch { /* 读不出就报错，窗口下次再读 */ } finally { done() }
  return seen
}
const quietly = (f: () => void) => { const e = vi.spyOn(console, 'error').mockImplementation(() => undefined); try { f() } finally { e.mockRestore() } }
/** 先数一共读几次，再让每一次轮流错一遍。 */
const everyRead = (reset: () => void, f: () => void, check: (when: string) => void) => quietly(() => {
  reset()
  const all = flaky(0, '只这一次', f)
  expect(all).toBeGreaterThan(5)
  for (const how of ['只这一次', '这个文件一直', '什么都一直', '甲错到这次', '都错到这次'] as const) for (let nth = 1; nth <= all; nth++) {
    reset()
    flaky(nth, how, f)
    check(`第 ${nth} 次读出错，${how}`)
  }
})

test('甲挪回来、卡没记上就关了，重开时不管哪一次读文件出错：点甲的「算了」都不会记成没找回；读得出以后甲能去找它，乙照样单独取消', async () => {
  const file = path.join(place.state, '管员工.json')
  put(['甲员工', '运营'])
  for (const id of ['甲', '乙']) await kept.keep(folder(id))
  back('甲员工', '乙员工')
  const disk = fs.readFileSync(file, 'utf8')
  const [a, b] = backs() as [ReturnType<typeof last<'找回'>>, ReturnType<typeof last<'找回'>>]
  await bring(a)
  everyRead(() => { fs.writeFileSync(file, disk); open() }, () => {
    desk.cards()
    void desk.act({ 做: '算了', 卡: a.卡 }).catch(() => undefined)
  }, when => {
    for (const again of [false, true]) {
      if (again) open()
      expect(backs(), when).toMatchObject([{ 态: '回来了', 谁: { id: '甲', 小字: expect.stringMatching(/在「运营」|哪个部门这会儿看不清/) } }, { 态: '等' }])
    }
  })
  fs.writeFileSync(file, disk) // 乙的留底一直读不出，也不耽误认出甲回来了
  const spy = glitch('lstatSync', p => p === path.join(place.root, '删掉的员工', '乙'), 0)
  open()
  expect(backs()).toMatchObject([{ 态: '回来了' }, { 态: '等' }])
  spy.mockRestore()
  await desk.act({ 做: '算了', 卡: b.卡 })
  expect(backs()).toMatchObject([{ 态: '回来了' }, { 态: '没找' }])
})

test('老王的文件夹位置现在是小张的：不管哪一次读文件出错，两种卡上老王那行都不给「去找它」', async () => {
  fs.writeFileSync(path.join(folder('甲'), '员工.json'), JSON.stringify(goodConfig({ 名字: '老王' })))
  del('老王')
  await press()
  back('老王')
  await bring()
  const file = path.join(place.state, '管员工.json')
  await kept.keep(folder('甲'))
  const disk = fs.readFileSync(file, 'utf8')
  writeEmployee(place.root, '甲', goodConfig({ 名字: '小张' }))
  let seen: RosterCard[] = []
  everyRead(() => { fs.writeFileSync(file, disk); open(); seen = [] }, () => { seen = desk.cards() }, when => {
    for (const c of seen) expect(c.类 === '找回' ? c.态 : c.类 === '删除' ? c.人[0]!.态 : '', when).not.toBe('回来了')
    expect(new Set(seen.map(c => c.类 === '找回' ? c.谁.小字 : c.类 === '删除' ? c.人[0]!.小字 : '')).size, `${when}：两张卡说法一样`).toBeLessThanOrEqual(1)
  })
  expect(desk.cards()).toMatchObject([{ 类: '删除', 人: [{ 态: '走了', 小字: '找回来过，后来又删了' }] }, { 类: '找回', 态: '走了', 谁: { 小字: '找回来过，后来又删了' } }])
})

test('同名的两张都没回来，留底有一份读不出：两张卡照样写着资料各在哪', async () => {
  await kept.keep(folder('甲'))
  writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工' }))
  await kept.keep(folder('甲'))
  back(...kept.list().map(k => k.留))
  const spy = glitch('lstatSync', p => p === path.join(place.root, '删掉的员工', '甲 2'), 0)
  open()
  expect(backs().map(c => c.谁.小字).sort()).toEqual(['1 月 1 日删的 · 上次看到时，资料在「甲 2」', '1 月 1 日删的 · 资料在「甲」'].sort())
  spy.mockRestore()
})

test.each([['读', READS], ['写', WRITES]] as const)('点「找回来」、点「删除」时不管哪一次%s文件出错：恢复、重开以后，卡上说的都和人实际在哪对得上，资料一份不少', async (_, fns) => {
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const gone = path.join(place.root, '删掉的员工', '甲')
  for (const id of ['乙', '丙', '丁']) fs.rmSync(folder(id), { recursive: true }) // 跟它们无关，少读几遍
  fs.writeFileSync(path.join(folder('甲'), '例行任务.md'), '- 每天 9:00 看一眼\n')
  const settle = async () => { // 回到：甲在名册里、没有卡
    open()
    if (fs.existsSync(gone)) kept.restore(kept.list().find(k => k.id === '甲')!.留, service.list(place))
    fs.rmSync(path.join(place.state, '管员工.json'), { force: true })
    open()
  }
  const truth = (when: string) => {
    open()
    kept.list() // 断在中转处的，看一眼就收回留底
    const here = fs.existsSync(folder('甲')), there = fs.existsSync(gone)
    expect([here, there].filter(Boolean), when).toHaveLength(1)
    expect(fs.readFileSync(path.join(here ? folder('甲') : gone, '例行任务.md'), 'utf8'), when).toContain('看一眼')
    const c = desk.cards(), del1 = c.find(x => x.类 === '删除'), back1 = c.find(x => x.类 === '找回')
    if (del1?.类 === '删除') expect(here ? ['等', '没删', '回来了'] : ['删了', '重名'], when).toContain(del1.人[0]!.态)
    if (back1?.类 === '找回') expect(here ? ['回来了'] : ['等', '没回来'], when).toContain(back1.态)
  }
  for (const step of ['删除', '找回'] as const) {
    const ready = async () => {
      await settle()
      del('甲员工')
      if (step === '删除') return
      await press()
      back('甲员工')
    }
    let now: RosterCard[] = []
    const go = async () => {
      now = []
      await (step === '删除' ? press() : bring()).catch(() => undefined)
      now = desk.cards()
    }
    const honest = (when: string) => { // 正读错着那会儿，卡上写死的话也不能和人实际在哪相反
      const here = fs.existsSync(folder('甲'))
      for (const c of now) {
        const 态 = c.类 === '删除' ? c.人[0]!.态 : c.态
        if (here) expect(['删了', '重名', '没找', '没回来'], `${when}，当时写着`).not.toContain(态)
        else expect(['回来了', '没删'], `${when}，当时写着`).not.toContain(态)
      }
    }
    await ready()
    const all = await flaky(0, '只这一次', go, fns)
    expect(all).toBeGreaterThan(5)
    const list = paths
    for (const how of ['只这一次', '这个文件一直'] as const) for (let nth = 1; nth <= all; nth++) {
      if (how === '这个文件一直' && list.indexOf(list[nth - 1]!) !== nth - 1) continue // 同一个文件从头错到尾，试一遍就够
      await ready()
      await flaky(nth, how, go, fns)
      honest(`${step}：第 ${nth} 次出错，${how}`)
      truth(`${step}：第 ${nth} 次出错，${how}`)
    }
  }
  quiet.mockRestore()
}, 120_000)

test('存着一张送审时几位挤一张的旧找回卡：重开照样读得出，旧的那张不要，别的卡都在', () => {
  del('乙员工')
  const file = path.join(place.state, '管员工.json')
  const all = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, { 卡: object[] }>
  for (const d of Object.values(all)) if (Array.isArray(d.卡)) d.卡.push({ 类: '找回', 卡: 'old', 时间: '2027-01-01T00:00:00.000Z', 态: '等', 人: [{ id: '甲', 留: 'x', 身份: 'y', 名字: '甲员工' }] })
  fs.writeFileSync(file, JSON.stringify(all))
  open()
  expect(desk.cards()).toMatchObject([{ 类: '删除', 态: '等' }])
  expect(desk.sidebar('总管')).toMatchObject([{ text: '乙员工' }])
})

test.each(['算了', '找回'] as const)('甲挪回来、卡没记上就关了，重开点「%s」时不管哪一次读文件出错：正读错着，哪张卡都不说甲没回来、还删着；读得出了自己写回来了，乙照样单独取消', async way => {
  const file = path.join(place.state, '管员工.json')
  put(['甲员工', '运营'])
  del('甲员工', '乙员工')
  await press()
  back('甲员工', '乙员工')
  const disk = fs.readFileSync(file, 'utf8')
  const [a, b] = backs() as [ReturnType<typeof last<'找回'>>, ReturnType<typeof last<'找回'>>]
  await bring(a)
  let seen: RosterCard[] = [], side = 0
  everyRead(() => { fs.writeFileSync(file, disk); open(); seen = [] }, () => {
    void desk.act(way === '算了' ? { 做: way, 卡: a.卡 } : { 做: way, 卡: a.卡, 谁: '甲' }).catch(() => undefined)
    seen = desk.cards()
    side = desk.sidebar('总管').length
  }, when => {
    for (const c of seen) {
      if (c.类 === '找回' && c.卡 === a.卡) expect(['等', '看不清', '回来了', '走了'], when).toContain(c.态)
      if (c.类 === '删除') expect(['看不清', '回来了', '走了'], when).toContain(c.人.find(p => p.id === '甲')!.态)
    }
    const one = seen.find(c => c.卡 === a.卡), two = seen.find(c => c.类 === '删除')
    if (one?.类 === '找回' && two?.类 === '删除') expect(two.人[0]!.态 === '回来了', `${when}：两张卡说法一样`).toBe(one.态 === '回来了')
    expect(JSON.stringify(seen), when).not.toMatch(/现在不在名册里了|后来又删了/)
    expect(side, when).toBeLessThanOrEqual(1)
    for (const again of [false, true]) {
      if (again) open()
      expect(backs(), when).toMatchObject([{ 态: '回来了', 谁: { id: '甲', 小字: '回来了，在「运营」' } }, { 态: '等' }])
      expect(last('删除').人, when).toMatchObject([{ 态: '回来了', 小字: '回来了，在「运营」' }, { 态: '删了' }])
    }
  })
  await desk.act({ 做: '算了', 卡: b.卡 })
  expect(backs()).toMatchObject([{ 态: '回来了' }, { 态: '没找' }])
})

test('认不清甲回没回来：两张卡都写看不清，不给按钮；它一直读不出，也不写没找回来', async () => {
  const file = path.join(place.state, '管员工.json')
  del('甲员工', '乙员工')
  await press()
  back('甲员工')
  const disk = fs.readFileSync(file, 'utf8')
  await bring()
  for (const 态 of ['等', '没回来'] as const) {
    fs.writeFileSync(file, disk.replace(/("类": ?"找回"[^}]*?"态": ?)"等"/, `$1"${态}"`))
    open()
    const spy = glitch('lstatSync', p => p === folder('甲'), 0)
    const c = last('找回')
    expect(c, 态).toMatchObject(态 === '等' ? { 态, 谁: { 原因: expect.stringContaining('看不清') } } : { 态: '看不清' })
    expect(last('删除').人).toMatchObject([{ 态: '看不清', 小字: '回没回来，这会儿看不清' }, { 态: '删了' }])
    const html = rosterExtras(desk.cards(), { 还有更早: false, 对话: [] } as unknown as EmployeeDetail, async () => undefined, () => undefined).map(x => renderToStaticMarkup(x.node as React.ReactElement))
    const row = html[0]!.split('data-who="甲"')[1]!.split('data-who=')[0]! // 删除卡上甲那一行
    expect(row).toContain('看不清')
    expect(row).not.toContain('<button')
    expect(html[1]).toContain('看不清')
    if (态 === '没回来') expect(html[1]).not.toMatch(/没找回来|<button/)
    await expect(desk.act({ 做: '找回', 卡: c.卡, 谁: '甲' })).rejects.toThrow('看不清')
    expect(last('找回').态).toBe(c.态)
    spy.mockRestore()
    expect(last('找回').态).toBe('回来了')
  }
})

/** 同一天删了两位「甲员工」，都因为重名没回来；名册里那位同名的随后挪走。返回两张卡，先删的那位在前。 */
async function twoKept() {
  for (const say of ['早新闻', '晚新闻']) {
    if (!fs.existsSync(folder('甲'))) writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工' }))
    fs.writeFileSync(path.join(folder('甲'), '例行任务.md'), `- 每天 9:00 ${say}\n`)
    await kept.keep(folder('甲'))
  }
  writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工' }))
  back(...kept.list().map(k => k.留))
  for (const c of backs()) await bring(c)
  fs.rmSync(folder('甲'), { recursive: true })
  return backs().sort((a, b) => a.谁.小字.length - b.谁.小字.length)
}
const bin = (...p: string[]) => path.join(place.root, '删掉的员工', ...p)
const news = () => fs.readFileSync(path.join(folder('甲'), '例行任务.md'), 'utf8')

test.each([['旧甲', '早新闻'], ['甲', '晚新闻']])('两份同名资料在文件夹里换过位置：卡上写现在的位置，点写着「%s」的回来的就是那份；照旧画面点的先不动', async (at, say) => {
  const old = await twoKept()
  fs.renameSync(bin('甲'), bin('旧甲'))
  fs.renameSync(bin('甲 2'), bin('甲'))
  for (const c of old) await expect(desk.act({ 做: '找回', 卡: c.卡, 谁: '甲', 放在: c.谁.放在! })).rejects.toThrow('换过位置')
  expect(fs.existsSync(folder('甲'))).toBe(false)
  open()
  const c = backs().find(x => x.谁.小字.endsWith(`资料在「${at}」`))!
  await desk.act({ 做: '找回', 卡: c.卡, 谁: '甲', 放在: c.谁.放在! })
  expect(news()).toContain(say)
})

test('上一版存的找回卡没记资料在哪：照现在的补上；读不出就不写，不写成 undefined', async () => {
  await twoKept()
  const file = path.join(place.state, '管员工.json')
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/"放在": ?"[^"]*",?/g, ''))
  open()
  const spy = glitch('lstatSync', p => p === bin('甲 2'), 0)
  expect(backs().map(c => c.谁.小字).join()).not.toContain('undefined')
  spy.mockRestore()
  expect(backs().map(c => c.谁.小字).sort()).toEqual(['1 月 1 日删的 · 资料在「甲 2」', '1 月 1 日删的 · 资料在「甲」'].sort())
})

test('找回时部门记录读不出：先写看不清，读得出了两张卡都写上在哪个部门', async () => {
  put(['甲员工', '运营'])
  del('甲员工')
  await press()
  back('甲员工')
  const spy = glitch('readFileSync', p => path.dirname(p) === path.join(place.state, '部门'), 0)
  await bring()
  expect(last('找回')).toMatchObject({ 态: '回来了', 谁: { 小字: '回来了，在哪个部门这会儿看不清' } })
  spy.mockRestore()
  expect(last('找回').谁.小字).toBe('回来了，在「运营」')
  expect(last('删除').人[0]!.小字).toBe('回来了，在「运营」')
})

test('文件夹已经挪走、收尾报了错，留底又读不出：不写它还在；读得出了自己写删了，能找回来', async () => {
  del('甲员工')
  let spy: { mockRestore: () => void } | undefined
  crash = () => {
    spy = glitch('lstatSync', p => p === bin() || p === folder('甲'), 0)
    throw new Error('收尾没成')
  }
  await press()
  expect(last('删除').人[0]!.小字).not.toContain('还在原来的地方')
  const shown = () => rosterExtras(desk.cards(), { 还有更早: false, 对话: [] } as unknown as EmployeeDetail, async () => undefined, () => undefined).map(x => renderToStaticMarkup(x.node as React.ReactElement))[0]!
  expect(last('删除').人[0]).toMatchObject({ 态: '看不清', 小字: expect.stringContaining('看不清') })
  expect(shown()).not.toMatch(/没删|再试|<button/)
  await expect(desk.act({ 做: '再试', 卡: last('删除').卡, 谁: '甲', 名字: '甲员工', 分身: [] })).rejects.toThrow()
  spy!.mockRestore()
  crash = undefined
  open()
  expect(last('删除').人[0]).toMatchObject({ 态: '删了', 小字: '资料留着' })
  expect(shown()).toContain('找回来</button>')
  await desk.act({ 做: '找回', 卡: last('删除').卡, 谁: '甲' })
  expect(last('删除').人[0]!.态).toBe('回来了')
})

test('资料好好的在留底里，点「找回来」时不管读到哪一步才恢复：可以先不办，不能说资料不在了', async () => {
  del('甲员工')
  await press()
  back('甲员工')
  const file = path.join(place.state, '管员工.json'), disk = fs.readFileSync(file, 'utf8')
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  for (const hit of [bin('甲'), bin()]) for (let nth = 1; nth <= 12; nth++) for (const how of ['只这一次', '到这次才好'] as const) {
    fs.writeFileSync(file, disk)
    open()
    const real = fs.lstatSync as (...a: unknown[]) => unknown
    let seen = 0
    const spy = vi.spyOn(fs, 'lstatSync').mockImplementation(((p: unknown, ...more: unknown[]) => {
      if (p === hit && (++seen === nth || (how === '到这次才好' && seen < nth))) throw Object.assign(new Error('EIO'), { code: 'EIO' })
      return real(p, ...more)
    }) as never)
    const err = await bring().then(() => '', (e: Error) => e.message)
    spy.mockRestore()
    const c = last('找回')
    expect(err + (c.谁.原因 ?? ''), `第 ${nth} 次，${how}`).not.toContain('里了')
    if (c.态 === '回来了') await kept.keep(folder('甲'))
  }
  quiet.mockRestore()
})

test('名册里明明还在、只是删的时候报了错又看不清：读得出了写没删成、能再试；几位一起删的，看不清那位不算进没删', async () => {
  del('甲员工', '乙员工')
  let spy: { mockRestore: () => void } | undefined
  fail = { get 甲() { spy ??= glitch('lstatSync', p => p === folder('甲'), 0); return '关不掉' } } as Record<string, string>
  await press()
  const shown = () => rosterExtras(desk.cards(), { 还有更早: false, 对话: [] } as unknown as EmployeeDetail, async () => undefined, () => undefined).map(x => renderToStaticMarkup(x.node as React.ReactElement))[0]!
  expect(last('删除').人).toMatchObject([{ 态: '看不清' }, { 态: '删了' }])
  expect(shown()).not.toMatch(/没删|再试/)
  spy!.mockRestore()
  fail = {}
  open()
  expect(last('删除').人).toMatchObject([{ 态: '没删', 小字: '没删成，它还在原来的地方，照样能用' }, { 态: '删了' }])
  expect(shown()).toContain('再试</button>')
})

test.each(['找回卡', '删除卡'] as const)('两份同名资料，点第一位「找回来」途中不管哪一步被人换了位置（%s）：回来的只能是第一位，不然就不办；两位的备份都还在', async from => {
  const old = await twoKept()
  const ids = kept.list().map(k => k.留).sort()
  const first = old.find(c => c.谁.放在 === '甲')!
  const file = path.join(place.state, '管员工.json')
  if (from === '删除卡') { // 第一位是从删除卡上删的
    const all = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, { 卡: { 卡: string; 谁?: { 身份: string; 留: string } }[] }>
    for (const d of Object.values(all)) {
      const who = d.卡.find(c => c.卡 === first.卡)?.谁
      if (who) d.卡.push({ 类: '删除', 卡: 'rm', 时间: '2027-01-01T02:00:00.000Z', 态: '完', 人: [{ id: '甲', 名字: '甲员工', 态: '删了', 小字: '资料留着', 身份: who.身份, 留: who.留 }] } as never)
    }
    fs.writeFileSync(file, JSON.stringify(all))
    open()
  }
  const disk = fs.readFileSync(file, 'utf8')
  const act = () => from === '找回卡' ? desk.act({ 做: '找回', 卡: first.卡, 谁: '甲', 放在: '甲' }) : desk.act({ 做: '找回', 卡: 'rm', 谁: '甲' })
  const move = fs.renameSync
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  let swapped = false
  /** 第 nth 次动文件之前换位置；返回一共动了几次。 */
  const run = async (nth: number) => {
    let seen = 0
    swapped = false
    const swap = () => {
      swapped = true
      move(bin('甲'), bin('旧甲'))
      move(bin('甲 2'), bin('甲'))
    }
    const spies = [...READS, ...WRITES].map(fn => {
      const real = fs[fn] as (...a: unknown[]) => unknown
      return vi.spyOn(fs, fn).mockImplementation(((...a: unknown[]) => {
        if (typeof a[0] === 'string' && a[0].includes(path.basename(place.root)) && ++seen === nth && fs.existsSync(bin('甲'))) swap()
        return real(...a)
      }) as never)
    })
    await act().catch(() => undefined)
    for (const s of spies) s.mockRestore()
    return seen
  }
  const total = await run(0)
  expect(news()).toContain('早新闻')
  for (let nth = 1; nth <= total; nth++) {
    if (fs.existsSync(folder('甲'))) await kept.keep(folder('甲')) // 回到：两位都在留底，第一位在「甲」
    const where = Object.fromEntries(fs.readdirSync(bin()).filter(x => !x.startsWith('.')).map(x => [fs.readFileSync(bin(x, '例行任务.md'), 'utf8').includes('早') ? '早' : '晚', x]))
    move(bin(where.早!), bin('a')); move(bin(where.晚!), bin('b')); move(bin('a'), bin('甲')); move(bin('b'), bin('甲 2'))
    fs.writeFileSync(file, disk)
    open()
    await run(nth)
    const here = fs.existsSync(folder('甲'))
    if (from === '找回卡') expect(here, `第 ${nth} 步换：卡上写了位置，挪之前换了就先不办`).toBe(!swapped)
    if (here) expect(news(), `第 ${nth} 步换`).toContain('早新闻')
    const spare = fs.readdirSync(path.join(place.state, '删掉的员工')).sort()
    expect(spare, `第 ${nth} 步换，备份`).toEqual(here ? ids.filter(x => x !== kept.idOf((JSON.parse(disk) as Record<string, { 卡: { 卡: string; 谁?: { 身份: string } }[] }>)[Object.keys(JSON.parse(disk) as object)[0]!]!.卡.find(c => c.卡 === first.卡)!.谁!.身份)) : ids)
    expect(kept.list().length, `第 ${nth} 步换`).toBe(here ? 1 : 2)
  }
  quiet.mockRestore()
}, 90_000)

/** 删甲：已经挪走、收尾报错、留底又读不出。返回一个把故障撤掉的。 */
async function halfGone(...who: string[]) {
  del(...who)
  let spy: { mockRestore: () => void } | undefined
  crash = () => {
    crash = undefined
    spy = glitch('lstatSync', p => p === bin() || p === folder('甲'), 0)
    throw new Error('收尾没成')
  }
  await press()
  return () => spy!.mockRestore()
}
const drawn = () => rosterExtras(desk.cards(), { 还有更早: false, 对话: [] } as unknown as EmployeeDetail, async () => undefined, () => undefined).map(x => renderToStaticMarkup(x.node as React.ReactElement))

test.each(['接着用', '挪回来就关了'] as const)('删除那行还没核实，就从找回卡找回来了（%s）：两张卡都写回来了，旧的「再试」点不动、不会再删一次', async way => {
  const file = path.join(place.state, '管员工.json')
  const ok = await halfGone('甲员工')
  const old = desk.cards()[0]!.卡
  ok()
  const before = fs.readFileSync(file, 'utf8')
  back('甲员工')
  const all = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, { 卡: { 类: string }[] }>, was = JSON.parse(before) as typeof all
  for (const [k, d] of Object.entries(all)) d.卡 = [...was[k]!.卡, ...d.卡.filter(c => c.类 === '找回')] // 删除那行还停在没核实
  const disk = JSON.stringify(all)
  fs.writeFileSync(file, disk)
  open()
  const c = JSON.parse(disk) as Record<string, { 卡: { 卡: string; 类: string }[] }>
  const spy = glitch('lstatSync', p => p === bin(), 1) // 点的那一下头一次又没读出来
  const card = Object.values(c).flatMap(d => d.卡).find(x => x.类 === '找回')!.卡
  await desk.act({ 做: '找回', 卡: card, 谁: '甲' }).catch(() => undefined)
  spy.mockRestore()
  if (!fs.existsSync(folder('甲'))) await desk.act({ 做: '找回', 卡: card, 谁: '甲' })
  if (way === '挪回来就关了') fs.writeFileSync(file, disk)
  open()
  expect(last('删除').人[0]!.态).toBe('回来了')
  expect(last('找回').态).toBe('回来了')
  await expect(desk.act({ 做: '再试', 卡: old, 谁: '甲', 名字: '甲员工', 分身: [] })).rejects.toThrow()
  expect(fs.existsSync(folder('甲'))).toBe(true)
})

test('几位一起删，有人看不清：标题写清几位看不清，删了、没删只数认准的；读得出了标题跟着对', async () => {
  del('乙员工', '丙员工', '甲员工')
  const c = last('删除')
  busy = { 丙: '它正在干活' }
  let spy: { mockRestore: () => void } | undefined
  crash = () => { // 乙先删成，轮到甲才出故障
    if (!fs.existsSync(bin('甲'))) return
    spy = glitch('lstatSync', p => p === bin('甲') || p === folder('甲'), 0)
    throw new Error('收尾没成')
  }
  await press(c)
  expect(drawn()[0]).toContain('删了 1 位，1 位没删，1 位这会儿看不清')
  spy!.mockRestore()
  open()
  expect(drawn()[0]).toContain('删了 2 位，1 位没删')
})

/** 挪文件夹时出岔子：第 nth 次挪之前、之后各做一件事；fail 说了算的那几次报权限错。 */
function moving(hook: (when: '前' | '后', nth: number, from: string, to: string) => void, no: (nth: number, from: string, to: string) => boolean = () => false) {
  const real = fs.renameSync
  let nth = 0
  return vi.spyOn(fs, 'renameSync').mockImplementation(((from: string, to: string) => {
    if (!from.startsWith(place.root)) return real(from, to)
    const i = ++nth
    hook('前', i, from, to)
    if (no(i, from, to)) throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
    real(from, to)
    hook('后', i, from, to)
  }) as never)
}
const mv = fs.renameSync
/** 例行任务、确认过这些按编号存的，都算它的东西。 */
const off = (id: string) => heldRoutines(place, id)

test.each(['放得回', '放不回', '中途退出'] as const)('点第一位「找回来」，真正挪的那一下被换成第二位（%s）：第二位不进名册，他停着的例行任务不会开，两位的资料、备份都还在', async how => {
  const old = await twoKept()
  const first = old.find(c => c.谁.放在 === '甲')!
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const spy = moving((when, nth, from) => {
    if (when === '前' && nth === 1) { expect(from).toBe(bin('甲')); mv(bin('甲'), bin('旧甲')); mv(bin('甲 2'), bin('甲')) }
  }, nth => how !== '放得回' && nth > 1)
  await desk.act({ 做: '找回', 卡: first.卡, 谁: '甲', 放在: '甲' }).catch(() => undefined)
  expect(fs.existsSync(folder('甲'))).toBe(false)
  spy.mockRestore()
  if (how === '中途退出') kept = new KeptEmployees(place, () => now)
  open()
  expect(fs.existsSync(folder('甲'))).toBe(false)
  expect(kept.list().map(k => k.放在).sort()).toEqual(['旧甲', '甲'].sort())
  expect(fs.readdirSync(path.join(place.state, '删掉的员工'))).toHaveLength(2)
  for (const [at, say] of [['旧甲', '早新闻'], ['甲', '晚新闻']] as const) {
    const c = backs().find(x => x.谁.小字.endsWith(`资料在「${at}」`))!
    await desk.act({ 做: '找回', 卡: c.卡, 谁: '甲', 放在: at })
    expect(news()).toContain(say)
    await kept.keep(folder('甲'))
  }
  quiet.mockRestore()
})

test('找回、删除刚挪完，外头又把别人改成这个名字：不碰那个别人，甲的资料和备份都在', async () => {
  del('甲员工')
  await press()
  back('甲员工')
  let spy = moving((when, _, __, to) => {
    if (when === '后' && to === folder('甲')) { mv(folder('甲'), folder('旧甲')); mv(folder('乙'), folder('甲')) }
  })
  await bring().catch(() => undefined)
  spy.mockRestore()
  expect(kept.list()).toEqual([])
  expect(JSON.parse(fs.readFileSync(path.join(folder('甲'), '员工.json'), 'utf8'))).toMatchObject({ 名字: '乙员工' })
  mv(folder('甲'), folder('乙'))
  mv(folder('旧甲'), folder('甲'))
  open()
  spy = moving((when, _, __, to) => {
    if (when === '后' && to === bin('甲')) { mv(bin('甲'), bin('旧甲')); mv(folder('乙'), bin('甲')) }
  })
  del('甲员工')
  await press()
  spy.mockRestore()
  open()
  expect(fs.existsSync(folder('甲'))).toBe(false) // 没把占着位置的乙搬回名册
  expect(last('删除').人[0]!.态).toBe('删了')
  expect(fs.readdirSync(path.join(place.state, '删掉的员工'))).toContain(kept.list().find(k => k.放在 === '旧甲')!.留)
})

test.each(['原处放不回', '原处有人了', '名册写不进'] as const)('删甲，真正挪的那一下换成了乙（%s）：乙不进留底，重开后还在名册，会话、开关都没动；甲没删', async how => {
  fs.writeFileSync(path.join(folder('乙'), '例行任务.md'), '- 每天 9:00 晚新闻\n')
  const was = off('乙'), quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const spy = moving((when, nth, from, to) => {
    if (from !== folder('甲')) return
    if (when === '前') { mv(folder('甲'), folder('旧甲')); mv(folder('乙'), folder('甲')) } else if (how === '原处有人了') mv(folder('旧甲'), folder('甲'))
  }, (_, from, to) => from.includes('.挪着') && (how === '名册写不进' || (how === '原处放不回' && to === folder('甲'))))
  del('甲员工')
  await press()
  const told = last('删除').人[0]!
  expect(told.态).toBe('没删')
  expect(told.小字).toContain('换成了「乙员工」，没删它')
  if (how !== '原处有人了') {
    expect(told.小字).toContain('资料先停在「删掉的员工/.挪着/删-')
  }
  expect(kept.list()).toEqual([])
  spy.mockRestore()
  kept = new KeptEmployees(place, () => now)
  open()
  expect(kept.look()).toEqual({ rows: [], 全: true })
  expect(service.list(place).map(e => e.名字).filter(x => /[甲乙]/.test(x)).sort()).toEqual(['乙员工', '甲员工'])
  expect(off('乙')).toEqual(was)
  expect(fs.readdirSync(bin('.挪着'))).toEqual([])
  quiet.mockRestore()
})

test('找回甲，刚落进名册又被换成乙：甲跟着现在的名字接着用，会话、开关都对；乙停着的例行任务不会开', async () => {
  fs.writeFileSync(path.join(folder('甲'), '例行任务.md'), '- 每天 9:00 早新闻\n')
  const talk = (id: string) => path.join(place.state, '会话', `${createHash('sha256').update(fs.realpathSync(folder(id))).digest('hex').slice(0, 32)}.json`)
  fs.mkdirSync(path.join(place.state, '会话'), { recursive: true })
  fs.writeFileSync(talk('甲'), '"甲聊到这"')
  const was = off('甲')
  del('甲员工')
  await press()
  fs.writeFileSync(path.join(folder('乙'), '例行任务.md'), '- 每天 9:00 晚新闻\n')
  back('甲员工')
  const spy = moving((when, _, __, to) => {
    if (when === '后' && to === folder('甲')) { mv(folder('甲'), folder('旧甲')); mv(folder('乙'), folder('甲')) }
  })
  await bring()
  spy.mockRestore()
  open()
  for (const k of ['删除', '找回'] as const) { const c = last(k); expect(c.类 === '删除' ? c.人[0]!.态 : c.态).toBe('回来了') }
  expect(last('找回').谁.id).toBe('旧甲')
  expect(fs.readFileSync(talk('旧甲'), 'utf8')).toBe('"甲聊到这"')
  expect(fs.existsSync(talk('甲'))).toBe(false)
  expect(off('旧甲')).toEqual(was)
  expect(off('甲')).toHaveLength(1) // 占了这个名字的乙：都先关着
})

/** 按文件夹位置存的那几样。 */
const notes = (id: string) => ['会话', '确认过'].map(sub => path.join(place.state, sub, `${createHash('sha256').update(path.join(fs.realpathSync(path.dirname(folder(id))), id)).digest('hex').slice(0, 32)}.json`))
const jot = (id: string) => { for (const p of notes(id)) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(`${id}的`)) } }
test.each([['互换', false], ['互换', true], ['三人轮换', false]] as const)('找回甲，刚落进名册就被外头把名字%s（写甲的记录会出错：%s）：别人的会话、过目记录、开关一样不少，甲的备份也留着', async (how, broken) => {
  const others = how === '互换' ? ['乙'] : ['乙', '丙']
  for (const id of ['甲', ...others]) { jot(id); fs.writeFileSync(path.join(folder(id), '例行任务.md'), '- 每天 9:00 看一眼\n') }
  del('甲员工')
  await press()
  for (const p of notes('甲')) fs.rmSync(p) // 真删的时候会清掉
  back('甲员工')
  const was = others.map(off), real = fs.writeFileSync
  const spy = moving((when, _, __, to) => {
    if (when !== '后' || to !== folder('甲')) return
    mv(folder('甲'), folder('空'))
    mv(folder('乙'), folder('甲'))
    if (how === '三人轮换') mv(folder('丙'), folder('乙'))
    mv(folder('空'), folder(others.at(-1)!))
    if (broken) vi.spyOn(fs, 'writeFileSync').mockImplementation(((p: string, ...more: [string]) => {
      if (notes('乙').includes(p)) throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      real(p, ...more)
    }) as never)
  })
  await bring()
  spy.mockRestore()
  vi.restoreAllMocks()
  open()
  for (const id of others) for (const p of notes(id)) expect(fs.readFileSync(p, 'utf8')).toBe(JSON.stringify(`${id}的`))
  expect(others.map(off)).toEqual(was)
  const home = fs.readdirSync(path.join(place.state, '删掉的员工')).find(x => !x.startsWith('.'))
  expect(fs.readFileSync(path.join(place.state, '删掉的员工', home!, '会话'), 'utf8')).toBe('"甲的"')
  expect(last('找回')).toMatchObject({ 态: '回来了', 谁: { id: others.at(-1), 小字: expect.stringContaining('以前聊到哪的记号没了') } })
  expect(last('删除').人[0]!.态).toBe('回来了')
  // 名字还在别人那儿就又删：甲原来那份、别人的那几份，一份都不少（可以挪到一边，不能清）
  const safe = () => { for (const id of ['甲', ...others]) expect(all().filter(x => x === JSON.stringify(`${id}的`)).length, id).toBeGreaterThanOrEqual(2) }
  const stuck = moving((when, _, from) => { if (when === '前' && from === folder(others.at(-1)!)) throw Object.assign(new Error('EACCES'), { code: 'EACCES' }) })
  await expect(kept.keep(folder(others.at(-1)!))).rejects.toThrow()
  stuck.mockRestore()
  safe()
  await kept.keep(folder(others.at(-1)!))
  safe()
  kept.restore(home!, [])
  safe()
})

const all = (d = place.state): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? all(path.join(d, e.name)) : [fs.readFileSync(path.join(d, e.name), 'utf8')])
test('找回时他名下已经有别人留下的记录：挪到一边，不清也不当成他的', async () => {
  jot('甲')
  await kept.keep(folder('甲'))
  for (const p of notes('甲')) fs.writeFileSync(p, '"别人的"')
  kept.restore(kept.list()[0]!.留, [])
  for (const p of notes('甲')) expect(fs.readFileSync(p, 'utf8')).toBe('"甲的"')
  expect(all().filter(x => x === '"别人的"')).toHaveLength(2)
})

test('找回时他名下已经有别人留下的记录，挪、写、核对哪一步出错都一样：别人的一份不少，再找回也成', async () => {
  jot('甲')
  await kept.keep(folder('甲'))
  const 留 = kept.list()[0]!.留
  for (const how of ['renameSync', 'writeFileSync', 'mkdirSync'] as const) for (let nth = 1, hit = true; hit; nth++) {
    for (const p of notes('甲')) fs.writeFileSync(p, `"别人的${how}${nth}"`)
    const real = fs[how] as (...a: unknown[]) => unknown
    let seen = 0
    hit = false
    const spy = vi.spyOn(fs, how).mockImplementation(((...a: unknown[]) => {
      if (++seen === nth) { hit = true; throw Object.assign(new Error('EACCES'), { code: 'EACCES' }) }
      return real(...a)
    }) as never), quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try { kept.restore(留, []) } catch { /* 没成的那几次 */ }
    spy.mockRestore()
    quiet.mockRestore()
    expect(all().filter(x => x === `"别人的${how}${nth}"`), `${how} 第 ${nth} 次`).toHaveLength(2)
    if (!fs.existsSync(folder('甲'))) kept.restore(留, [])
    for (const p of notes('甲')) expect(fs.readFileSync(p, 'utf8'), `${how} 第 ${nth} 次`).toBe('"甲的"')
    await kept.keep(folder('甲'))
  }
})

test('找回成功、只是旧备份没清掉：后来的新会话、新关的任务，再删再找回都照最新的', async () => {
  fs.writeFileSync(path.join(folder('甲'), '例行任务.md'), '- 每天 9:00 早新闻\n')
  jot('甲')
  await kept.keep(folder('甲'))
  const real = fs.rmSync, 留 = kept.list()[0]!.留
  const spy = vi.spyOn(fs, 'rmSync').mockImplementation(((p: string, ...more: [object]) => {
    if (p.endsWith(留)) throw new Error('EACCES')
    real(p, ...more)
  }) as never), quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  kept.restore(留, [])
  spy.mockRestore()
  quiet.mockRestore()
  expect(fs.existsSync(path.join(place.state, '删掉的员工', 留))).toBe(true)
  for (const p of notes('甲')) fs.writeFileSync(p, '"新的"')
  resumeRoutines(place, '甲', folder('甲'), undefined, now) // 关掉
  const was = off('甲')
  expect(was).toHaveLength(1)
  await kept.keep(folder('甲'))
  kept.restore(kept.list()[0]!.留, [])
  for (const p of notes('甲')) expect(fs.readFileSync(p, 'utf8')).toBe('"新的"')
  expect(off('甲')).toEqual(was)
})

test('上次的备份挪不开：这次先不删，原来那份还在', async () => {
  jot('甲')
  await kept.keep(folder('甲'))
  const 留 = kept.list()[0]!.留, home = path.join(place.state, '删掉的员工', 留)
  fs.cpSync(home, path.join(place.state, '备一份'), { recursive: true })
  kept.restore(留, [])
  fs.cpSync(path.join(place.state, '备一份'), home, { recursive: true })
  const spy = vi.spyOn(fs, 'renameSync').mockImplementation(((from: string, to: string) => {
    if (from === home) throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
    mv(from, to)
  }) as never)
  await expect(kept.keep(folder('甲'))).rejects.toThrow()
  spy.mockRestore()
  expect(fs.existsSync(folder('甲'))).toBe(true)
  expect(fs.readFileSync(path.join(home, '会话'), 'utf8')).toBe('"甲的"')
})

test.each([['原处', '还没点'], ['原处', '点过没成'], ['换个地方', '还没点']])('甲停在中转处，整份数据从备份恢复（%s，找回卡%s）、文件夹身份变了：看名册不会自己回来，点了才回来', async (where, before) => {
  const stuck = moving(() => undefined, (_, from) => from.includes('.挪着'))
  del('甲员工')
  await press()
  back('甲员工')
  if (before === '点过没成') await bring()
  stuck.mockRestore()
  if (before === '点过没成') expect(last('找回').态).toBe('没回来')
  const copy = path.join(path.dirname(place.root), `恢复的${n}`), names = ['员工', '删掉的员工'].filter(x => fs.existsSync(path.join(place.root, x)))
  for (const x of names) fs.cpSync(path.join(place.root, x), path.join(copy, x), { recursive: true, preserveTimestamps: true })
  if (where === '原处') for (const x of names) { fs.rmSync(path.join(place.root, x), { recursive: true }); mv(path.join(copy, x), path.join(place.root, x)) }
  else place = { ...place, root: copy }
  kept = new KeptEmployees(place, () => now)
  open()
  const old = { 态: '看不清', 小字: expect.stringContaining('对不上号') }
  if (where === '原处') {
    expect(last('删除').人).toMatchObject([old])
    expect(last('找回')).toMatchObject({ 态: '看不清', 谁: { 原因: old.小字 } })
    expect(desk.sidebar('总管')).toEqual([])
  }
  desk.cards()
  turn([])
  expect(fs.existsSync(folder('甲'))).toBe(false)
  expect(kept.list().map(k => k.名字)).toEqual(['甲员工'])
  if (where === '原处') {
    back('甲员工')
    expect(fs.existsSync(folder('甲'))).toBe(false)
    await bring()
    open()
    expect(last('找回').态).toBe('回来了')
    expect(last('删除').人).toMatchObject([old])
  } else kept.restore(kept.list()[0]!.留, service.list(place)) // 总管的登记跟着旧位置，出不了卡
  expect(fs.existsSync(folder('甲'))).toBe(true)
})

test('两位同名的，第二位停在中转处：卡上、给总管的名册里都写着各自真正的位置；挪好以后旧画面点不动', async () => {
  for (const say of ['早新闻', '晚新闻']) {
    if (!fs.existsSync(folder('甲'))) writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工' }))
    fs.writeFileSync(path.join(folder('甲'), '例行任务.md'), `- 每天 9:00 ${say}\n`)
    if (say === '早新闻') await kept.keep(folder('甲'))
  }
  const stuck = moving(() => undefined, (_, from) => from.includes('.挪着'))
  await kept.keep(folder('甲')).catch(() => undefined)
  const rows = kept.list()
  expect(new Set(rows.map(k => k.放在)).size).toBe(2)
  back(...rows.map(k => k.留))
  const cards = backs()
  for (const c of cards) expect(fs.readFileSync(bin(c.谁.放在!, '例行任务.md'), 'utf8')).toContain(c.谁.放在 === '甲' ? '早新闻' : '晚新闻')
  const book = JSON.parse(fs.readFileSync(path.join(chief(), ROSTER_FILE), 'utf8')) as { 删掉的: { 资料在: string }[] }
  expect(book.删掉的.map(x => x.资料在).sort()).toEqual(rows.map(k => bin(k.放在)).sort())
  stuck.mockRestore()
  const late = cards.find(c => c.谁.放在 !== '甲')!
  await expect(desk.act({ 做: '找回', 卡: late.卡, 谁: '甲', 放在: late.谁.放在! })).rejects.toThrow('换过位置')
  await bring(backs().find(c => c.卡 === late.卡)!)
  expect(news()).toContain('晚新闻')
})

test('两位都停在中转处，一位读不出：另一位照样列着、能找回', async () => {
  const stuck = moving(() => undefined, (_, from) => from.includes('.挪着'))
  for (const id of ['甲', '乙']) await kept.keep(folder(id)).catch(() => undefined)
  const [a, b] = fs.readdirSync(bin('.挪着')).map(x => bin('.挪着', x))
  const other = JSON.parse(fs.readFileSync(path.join(b!, fs.readdirSync(b!)[0]!, '员工.json'), 'utf8')) as { 名字: string }
  const dim = glitch('readdirSync', p => p === a, 0)
  stuck.mockRestore()
  expect(kept.look()).toMatchObject({ rows: [{ 名字: other.名字 }], 全: false })
  kept.restore(kept.look().rows[0]!.留, [])
  dim.mockRestore()
  expect(kept.look()).toMatchObject({ rows: [{}], 全: true })
})

test('删除时挪完认不出、又放不回去：备份不清，读得出了写删了，找回来以后例行任务照旧停着', async () => {
  fs.writeFileSync(path.join(folder('甲'), '例行任务.md'), '- 每天 9:00 看一眼\n')
  const was = off('甲')
  del('甲员工')
  let dim: { mockRestore: () => void } | undefined
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const spy = moving((when, _, from, to) => { if (when === '后' && from === folder('甲')) dim = glitch('lstatSync', p => p === to, 0) }, (_, from) => from.includes('.挪着'))
  await press()
  dim!.mockRestore()
  spy.mockRestore()
  quiet.mockRestore()
  open()
  expect(last('删除').人[0]).toMatchObject({ 态: '删了', 小字: '资料留着' })
  expect(fs.readdirSync(path.join(place.state, '删掉的员工'))).toHaveLength(1)
  await desk.act({ 做: '找回', 卡: last('删除').卡, 谁: '甲' })
  expect(last('删除').人[0]!.小字).toBe('回来了，没分部门')
  expect(off('甲')).toEqual(was)
})

test('一起删的两位，卡没存上就关了，乙又读不出：甲照写删了；甲找回来以后，旧的整张删除、旧的「再试」都删不到他，乙读得出了也一样', async () => {
  const file = path.join(place.state, '管员工.json')
  del('甲员工', '乙员工')
  const old = last('删除')
  const ask = { 做: '删除' as const, 卡: old.卡, 人: old.人.map(p => ({ id: p.id, 名字: p.名字, 分身: p.分身 })) }
  let disk = ''
  crash = () => { disk ||= fs.readFileSync(file, 'utf8') } // 甲刚挪走、还没记上的那一刻
  await press(old)
  crash = undefined
  fs.writeFileSync(file, disk)
  let dim = glitch('lstatSync', p => p === bin('乙'), 0)
  open()
  expect(last('删除')).toMatchObject({ 态: '完', 人: [{ 态: '删了' }, expect.anything()] })
  expect(desk.sidebar('总管')).toEqual([])
  back(kept.list().find(k => k.名字 === '甲员工')!.留)
  await bring()
  for (const clear of [false, true]) {
    if (clear) dim.mockRestore()
    for (const again of [false, true]) {
      if (again) open()
      expect(last('删除').人[0]!.态).toBe('回来了')
      await expect(desk.act(ask)).rejects.toThrow()
      await expect(desk.act({ 做: '再试', 卡: old.卡, 谁: '甲', 名字: '甲员工', 分身: [] })).rejects.toThrow()
      expect(fs.existsSync(folder('甲'))).toBe(true)
    }
  }
  expect(last('删除').人[1]!.态).toBe('删了')
  // 还没看过卡就先找回来的：卡上那一位照样认得出
  await kept.keep(folder('甲'))
  fs.writeFileSync(file, disk)
  dim = glitch('lstatSync', p => p === bin('甲') || p === bin('乙'), 0)
  open()
  desk.cards()
  dim.mockRestore()
  expect(last('删除').人.map(p => p.态)).toEqual(['删了', '删了'])
})
