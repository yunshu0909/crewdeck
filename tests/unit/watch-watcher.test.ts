import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Bar, Days, Quote } from '../../src/main/watch/market'
import { Watcher, type WatchDeps } from '../../src/main/watch/watcher'
import { watchLabel, type WatchView } from '../../src/shared/watch'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// 出事就叫你：时钟、行情、员工全是假的。时间一律写北京时间。
const at = (s: string) => new Date(`2026-11-${s}+08:00`).getTime()
const bar = (s: string, 低: number, 高 = 低): Bar => ({ t: at(s), 低, 高, 收: (低 + 高) / 2 })
const CLOSE = [bar('20T02:25:00', 3685.5), bar('20T02:35:00', 3690)]
const TEXT = '行情：金价\n- 涨跌满 2%\n- 碰到 3,620：到了，提醒我再看一眼行情\n'

function mk(text: string | null = TEXT) {
  const place = tempPlace()
  const dir = writeEmployee(place.root, '黄金', goodConfig())
  const file = path.join(dir, '在盯.md')
  if (text !== null) fs.writeFileSync(file, text)
  const t = {
    place, dir, file, now: at('19T21:00:00'), bars: [bar('19T20:50:00', 3700)] as Bar[], fail: false, blocked: false, asked: 0, days: { 价: {} } as Days, days0: undefined as Quote['场'], identity: undefined as (() => void) | undefined, ended: true, last: undefined as { 价: number; 时刻: number } | undefined, contract: 'Gold Feb 27', hang: undefined as Promise<void> | undefined, ranges: [] as string[], ids: ['黄金'],
    free: '空闲' as ReturnType<WatchDeps['free']>, asking: false, told: '说了' as ReturnType<WatchDeps['told']>['态'], sendError: undefined as (() => Error) | undefined,
    sent: [] as Array<{ text: string; meta: { 事: string; 时刻: string; 盯: string } }>, marks: [] as string[], pops: [] as string[], views: [] as Array<WatchView | null>
  }
  const make = () => new Watcher({
    place, now: () => new Date(t.now), employees: () => t.ids.map(id => ({ id, dir })), blocked: () => t.blocked,
    quote: async (_m, range): Promise<Quote> => {
      t.asked++
      t.ranges.push(range)
      t.identity?.()
      if (t.fail) throw new Error('fetch failed')
      const 柱 = t.bars.filter(b => b.t <= t.now - 600_000)
      return { 价: 柱.at(-1)!.收, 时刻: 柱.at(-1)!.t + 299_000, 笔: true, ...t.last, 合约: t.contract, 柱, ...(t.days0 ? { 场: t.days0 } : {}) }
    },
    days: async () => t.days,
    free: () => t.free, asking: () => t.asking, told: () => (t.told === '说了' ? { 态: '说了', 话: '重开后补弹' } : { 态: t.told }),
    send: async (_id, text, meta) => { if (t.sendError) throw t.sendError(); t.sent.push({ text, meta }); await t.hang },
    mark: (_id, x) => { t.marks.push(x) }, pop: (_id, a, b) => { t.pops.push(`${a}｜${b}`) },
    changed: (_id, v) => { t.views.push(v) }
  })
  let w = make()
  return Object.assign(t, {
    w,
    reopen: () => { w = make(); (t as unknown as { w: Watcher }).w = w },
    go: async (s: string, slept = false) => {
      t.now = at(s)
      const n = t.sent.length
      await w.tick(slept)
      await new Promise(r => setImmediate(r))
      if (t.ended && t.told === '说了' && t.sent.length > n) w.ended('黄金', t.sent.at(-1)!.meta.事, '它说的原因')
    },
    state: () => JSON.parse(fs.readFileSync(path.join(place.state, '在盯状态.json'), 'utf8')) as Record<string, Record<string, { 待说: unknown[]; 在说?: unknown }>>
  })
}
/** 正常盯了一晚，早上 7:35 跌到 3,594。 */
async function night(text = TEXT) {
  const t = mk(text)
  await t.go('19T21:00:00')
  t.bars.push(...CLOSE, bar('20T07:20:00', 3650), bar('20T07:35:00', 3594, 3630))
  await t.go('20T07:31:00')
  return t
}

describe('到了就叫醒', () => {
  it('没有「在盯.md」的员工：不取行情、不出小字、不写状态', async () => {
    const t = mk(null)
    await t.go('19T21:00:00')
    expect([t.asked, t.views, fs.existsSync(path.join(t.place.state, '在盯状态.json'))]).toEqual([0, [], false])
  })
  it('跌满 2% 又碰到线：合成一条，只叫一次，给的数是程序算好的', async () => {
    const t = await night()
    expect(t.sent).toEqual([])
    await t.go('20T07:46:00')
    await t.go('20T07:49:00')
    await t.go('20T08:10:00')
    expect(t.sent).toHaveLength(1)
    expect(t.sent[0]!.meta).toMatchObject({ 事: '金价碰到 3,620，还跌满了 2%', 盯: '07:35 金价跌满 2%，还碰到了 3,620' })
    for (const x of ['到 3,594，比上一个收盘 3,685.5 低 2.5%', '到了，提醒我再看一眼行情', '不提问', '不是老板说的话']) expect(t.sent[0]!.text).toContain(x)
    expect(t.w.view('黄金')!.行[1]).toMatchObject({ 开着: false, 说明: '今天 07:35 到了，先歇着' })
  })
  it('又跌满 4% 再叫一次；第二天重新算', async () => {
    const t = await night()
    await t.go('20T07:46:00')
    t.bars.push(bar('20T10:20:00', 3536), bar('21T02:25:00', 3700), bar('21T02:30:00', 3700), bar('23T07:30:00', 3610))
    await t.go('20T10:31:00')
    await t.go('21T02:50:00')
    await t.go('23T07:42:00')
    expect(t.sent.map(s => s.meta.事)).toEqual(['金价碰到 3,620，还跌满了 2%', '金价今天跌了 4.1%', '金价今天跌了 2.4%'])
  })
  it('新写的线在对话里说一声「开始盯」，等它把话说完再出；之后不重复', async () => {
    const t = mk()
    t.free = '忙'
    await t.go('19T21:00:00')
    expect(t.marks).toEqual([])
    t.free = '空闲'
    await t.go('19T21:01:00')
    t.reopen()
    await t.go('19T21:02:00')
    expect(t.marks).toEqual(['开始盯：涨跌满 2%、碰到 3,620'])
  })
})

describe('走岔的', () => {
  it('它正忙：先弹一句、记一行，忙完接着说，小字不再出第二遍', async () => {
    const t = await night()
    t.free = '忙'
    await t.go('20T07:46:00')
    await t.go('20T07:48:30')
    expect(t.pops).toEqual(['金价碰到 3,620，还跌满了 2%｜它正在忙，忙完马上告诉你原因。'])
    expect(t.marks.at(-1)).toBe('07:35 金价跌满 2%，还碰到了 3,620，它忙完手上的就来说原因')
    expect(t.sent).toEqual([])
    t.free = '空闲'
    await t.go('20T08:00:00')
    expect(t.sent.map(s => s.meta.盯)).toEqual([''])
  })
  it('有一道题没答：照样叫，并交代那道题留着', async () => {
    const t = await night()
    t.asking = true
    await t.go('20T07:46:00')
    expect(t.sent[0]!.text).toContain('那道题他还没答')
  })
  it('电脑合着时到过又回去了：打开后照样说，写明几点', async () => {
    const t = await night()
    t.bars.push(bar('20T08:30:00', 3680))
    await t.go('20T08:52:00', true)
    expect(t.sent).toHaveLength(1)
    expect(t.sent[0]!.meta.盯).toBe('07:35 电脑合着时，金价跌满 2%，还碰到了 3,620')
    expect(t.sent[0]!.text).toContain('最新价 3,680')
  })
  it('关掉 Crewdeck 期间到的：重开后补说一次', async () => {
    const t = await night()
    t.reopen()
    await t.go('20T09:00:00')
    await t.go('20T09:03:00')
    expect(t.sent.map(s => s.meta.盯)).toEqual(['07:35 Crewdeck 没开着时，金价跌满 2%，还碰到了 3,620'])
  })
  it('断网时不取、不说；联网后补上，之后再出事照样叫', async () => {
    const t = await night()
    t.blocked = true
    const before = t.asked
    await t.go('20T07:50:00')
    expect([t.asked, t.sent.length]).toEqual([before, 0])
    t.blocked = false
    await t.go('20T08:20:00')
    t.bars.push(bar('20T10:20:00', 3536))
    await t.go('20T10:31:00')
    expect(t.sent).toHaveLength(2)
  })
  it('行情取不到满 30 分钟才说看不到，每 5 分钟再试；好了就恢复，再断再说', async () => {
    const t = await night()
    const label = () => watchLabel(t.w.view('黄金')!, t.now)
    expect(label().字).toBe('金价 3,650 · 刚看过')
    t.fail = true
    await t.go('20T07:34:00')
    const n = t.asked
    await t.go('20T07:36:00')
    expect(t.asked).toBe(n)
    expect(label().字).toBe('金价 3,650 · 5 分钟前看过')
    await t.go('20T08:05:00')
    expect(label()).toEqual({ 字: '看不到行情，从 07:34 起', 提醒: true })
    t.fail = false
    t.bars.push(bar('20T08:00:00', 3600))
    await t.go('20T08:11:00')
    expect(label().字).toBe('金价 3,600 · 刚看过')
    expect(t.sent[0]!.meta.盯).toContain('看不到行情时，')
    t.fail = true
    await t.go('20T08:14:00')
    await t.go('20T08:50:00')
    expect(label().字).toBe('看不到行情，从 08:14 起')
  })
  it('大脑没说成（额度用完、被停下）：事情照样弹出来，不反复重发', async () => {
    const t = await night()
    t.told = '在说'
    await t.go('20T07:46:00')
    t.free = '忙'
    await t.go('20T07:46:30')
    expect(t.pops).toEqual([])
    t.told = '没说'
    t.free = '空闲'
    await t.go('20T07:48:00')
    await t.go('20T07:55:00')
    expect([t.sent.length, t.pops.length]).toEqual([1, 1])
    expect(t.marks.at(-1)).toContain('这次没说成原因')
  })
  it('发不出去：弹出来说清原因；只是被别的话抢先了就等下一遍', async () => {
    const t = await night()
    t.sendError = () => { t.free = '忙'; return new Error('它还在干活') }
    await t.go('20T07:46:00')
    expect(t.marks.join()).not.toContain('没说成')
    t.sendError = () => new Error('没登录')
    t.free = '空闲'
    await t.go('20T07:49:00')
    expect(t.marks.at(-1)).toContain('原因没说成：没登录')
    expect(t.state()[Object.keys(t.state())[0]!]!.黄金!.待说).toEqual([])
  })
  it('发到一半 Crewdeck 被关：话没出去就重发，出去了就不重发', async () => {
    for (const [told, n] of [['没发', 2], ['说了', 1]] as const) {
      const t = await night()
      await t.go('20T07:46:00') // 发出去了，记号还留着「在说」
      t.told = told
      t.reopen()
      await t.go('20T07:47:00')
      expect(t.sent).toHaveLength(n)
    }
  })
})

it('给员工的话写明从哪边过来、比上一个收盘高还是低：不然它会把上涨说成下跌的原因', async () => {
  const t = mk('行情：金价\n- 碰到 3,722：先看看再做打算\n')
  await t.go('19T21:00:00')
  t.bars.push(...CLOSE, bar('20T07:20:00', 3700), bar('20T07:35:00', 3718, 3724))
  await t.go('20T07:46:00')
  expect(t.sent[0]!.text).toContain('金价碰到 3,722（从下面涨上来，到了 3,724）')
  expect(t.sent[0]!.text).toContain('比上一个收盘 3,685.5 高 1.0%')
})

describe('开关和删除', () => {
  it('到过的线再打开：还在线下面先不叫，回去再碰到才叫', async () => {
    const t = mk('行情：金价\n- 跌到 3,620\n')
    await t.go('19T21:00:00')
    t.bars.push(bar('19T21:10:00', 3600))
    await t.go('19T21:21:00')
    const id = t.w.view('黄金')!.行[0]!.id
    expect(t.w.set('黄金', id, true)!.行[0]).toMatchObject({ 开着: true, 说明: '现在就在线那边，等它回来以后再盯' })
    t.bars.push(bar('19T21:25:00', 3605), bar('19T21:35:00', 3640))
    await t.go('19T21:46:00')
    expect(t.sent).toHaveLength(1)
    t.bars.push(bar('19T21:40:00', 3610))
    await t.go('19T21:51:00')
    expect(t.sent).toHaveLength(2)
  })
  it('重新打开后几分钟里回去又跌回来：照样再叫一次，补齐、重开都不重复；点开关和对话里重盯一样', async () => {
    for (const how of ['开关', '对话'] as const) {
      const t = mk('行情：金价\n- 跌到 3,620\n')
      t.bars = [bar('20T07:20:00', 3680), bar('20T07:25:00', 3680), bar('20T07:30:00', 3680), bar('20T07:35:00', 3610)]
      await t.go('20T07:31:00')
      await t.go('20T07:46:00')
      expect(t.sent).toHaveLength(1)
      if (how === '开关') t.w.set('黄金', t.w.view('黄金')!.行[0]!.id, true)
      else fs.writeFileSync(t.file, '行情：金价\n- 跌到 3,620（11-20 07:46 重新盯）\n')
      await t.go('20T07:48:10')
      t.bars.push(bar('20T07:40:00', 3610), bar('20T07:45:00', 3610))
      t.last = { 价: 3621, 时刻: at('20T07:50:50') }
      await t.go('20T08:01:00')
      expect([t.sent.length, t.w.view('黄金')!.行.at(-1)!.说明]).toEqual([1, '到了就叫你'])
      t.last = { 价: 3619, 时刻: at('20T07:52:50') }
      await t.go('20T08:03:10')
      expect([how, t.sent.length]).toEqual([how, 2])
      t.last = undefined
      t.bars.push({ t: at('20T07:50:00'), 高: 3621, 低: 3610, 收: 3619 }, bar('20T07:55:00', 3615), bar('20T08:00:00', 3615))
      t.reopen()
      await t.go('20T08:12:00')
      expect(t.sent).toHaveLength(2)
    }
  })
  it('到过的线，员工照老板的话在行末写「重新盯」：算新的一条，回去再到才叫；名字和打算不带那句', async () => {
    const t = await night()
    fs.writeFileSync(t.file, '行情：金价\n- 跌到 3,620：再看一眼\n')
    await t.go('20T07:50:00')
    t.bars.push(bar('20T07:55:00', 3590))
    await t.go('20T08:06:00')
    expect(t.w.view('黄金')!.行[0]!.开着).toBe(false)
    const n = t.sent.length
    fs.writeFileSync(t.file, '行情：金价\n- 跌到 3,620：再看一眼（11-20 08:10 重新盯）\n')
    await t.go('20T08:10:00')
    t.bars.push(bar('20T08:15:00', 3595))
    await t.go('20T08:30:00')
    expect(t.sent).toHaveLength(n)
    expect(t.w.view('黄金')!.行).toMatchObject([{ 名: '跌到 3,620', 开着: true }])
    t.bars.push(bar('20T08:35:00', 3640), bar('20T09:00:00', 3610))
    await t.go('20T09:12:00')
    expect(t.sent).toHaveLength(n + 1)
    expect(t.sent.at(-1)!.text).toContain('老板定这条线时说：再看一眼。')
  })
  it('全关掉：不再取行情，小字写「没在盯」；打开后接着取', async () => {
    const t = mk('行情：金价\n- 涨跌满 2%\n')
    await t.go('19T21:00:00')
    const id = t.w.view('黄金')!.行[0]!.id
    expect(watchLabel(t.w.set('黄金', id, false)!, t.now).字).toBe('没在盯')
    const n = t.asked
    await t.go('19T21:10:00')
    expect(t.asked).toBe(n)
    t.w.set('黄金', id, true)
    await t.go('19T21:11:00')
    expect(t.asked).toBe(n + 1)
  })
  it('删一条只去掉那一行，涨跌那条不让删', async () => {
    const t = mk()
    await t.go('19T21:00:00')
    const [pct, line] = t.w.view('黄金')!.行
    expect(() => t.w.remove('黄金', pct!.id)).toThrow('只能关')
    expect(t.w.remove('黄金', line!.id)!.行).toHaveLength(1)
    expect(fs.readFileSync(t.file, 'utf8')).toBe('行情：金价\n- 涨跌满 2%\n')
    expect(() => t.w.set('黄金', line!.id, true)).toThrow('没有这一条')
  })
  it('改文件的半道上读到空的、文件短暂不在：关过的、到过的、开着的都照旧，不重新说开始盯', async () => {
    for (const blip of [(f: string) => fs.writeFileSync(f, ''), (f: string) => fs.rmSync(f), (f: string) => fs.chmodSync(f, 0)]) {
      const text = TEXT + '- 跌到 3,500\n- 跌到 3,400\n'
      const t = await night(text)
      await t.go('20T07:46:00')
      const off = t.w.view('黄金')!.行[2]!.id
      t.w.set('黄金', off, false)
      blip(t.file)
      await t.go('20T07:46:30')
      await t.go('20T07:47:00') // 连着两遍都没看到，也还没满一分钟
      t.reopen()
      await t.go('20T07:47:10')
      fs.rmSync(t.file, { force: true })
      fs.writeFileSync(t.file, text)
      await t.go('20T07:47:30')
      expect(t.w.view('黄金')!.行.map(l => l.开着)).toEqual([true, false, false, true])
      expect(t.marks.filter(m => m.startsWith('开始盯'))).toHaveLength(1)
      expect(t.sent).toHaveLength(1)
    }
  })
  it('「在盯.md」是链接：不读，不动状态', async () => {
    const t = mk(null)
    const real = path.join(t.place.state, 'x.md')
    fs.mkdirSync(t.place.state, { recursive: true })
    fs.writeFileSync(real, TEXT)
    fs.symlinkSync(real, t.file)
    await t.go('19T21:00:00')
    expect([t.asked, t.w.view('黄金')]).toEqual([0, { 行: [], 问题: '「在盯.md」这会儿读不出，先没在盯' }])
  })
  it('状态文件一时读不出：这一遍不叫、不盖掉；读得出了接着原来的，到过的不再叫', async () => {
    const t = await night()
    await t.go('20T07:46:00')
    const file = path.join(t.place.state, '在盯状态.json')
    const before = fs.readFileSync(file, 'utf8')
    fs.chmodSync(file, 0)
    t.reopen()
    await t.go('20T07:50:00')
    t.w.forget('黄金')
    fs.chmodSync(file, 0o600)
    expect(fs.readFileSync(file, 'utf8')).toBe(before)
    await t.go('20T07:53:00')
    expect(t.sent).toHaveLength(1)
  })
  it('状态文件坏了：留底；关过的不替他打开，都停着请他点，点了就恢复', async () => {
    const t = await night()
    await t.go('20T07:46:00')
    fs.writeFileSync(path.join(t.place.state, '在盯状态.json'), '{坏')
    t.reopen()
    await t.go('20T07:50:00')
    expect(fs.readdirSync(t.place.state).some(f => f.includes('坏了'))).toBe(true)
    expect(t.w.view('黄金')!.行.map(l => [l.开着, l.说明.includes('记录坏过')])).toEqual([[false, true], [false, true]])
    expect(watchLabel(t.w.view('黄金')!, t.now)).toEqual({ 字: '有几条线要你重新打开', 提醒: true })
    for (const l of t.w.view('黄金')!.行) t.w.set('黄金', l.id, true)
    expect(watchLabel(t.w.view('黄金')!, t.now).提醒).toBeUndefined()
    expect(t.sent).toHaveLength(1)
  })
  it('开关写不进：报出来、退回原样，到了照样叫；弹通知不被写不进挡住，也不重复', async () => {
    const t = mk('行情：金价\n- 跌到 3,620\n')
    await t.go('19T21:00:00')
    const id = t.w.view('黄金')!.行[0]!.id
    fs.chmodSync(t.place.state, 0o500)
    try {
      expect(() => t.w.set('黄金', id, false)).toThrow('还是原来的样子')
      expect(t.w.view('黄金')!.行[0]!.开着).toBe(true)
      t.free = '忙'
      t.bars.push(bar('19T21:10:00', 3610))
      await t.go('19T21:21:00')
      await t.go('19T21:22:00')
      expect(t.pops).toHaveLength(1)
    } finally { fs.chmodSync(t.place.state, 0o700) }
    await t.go('19T21:23:00')
    t.reopen()
    await t.go('19T21:24:00')
    expect(t.pops).toHaveLength(1)
  })
  it('员工删了：记录清掉、页面收起；取行情取到一半删的也不留；同名换了文件夹，先请他确认', async () => {
    const t = await night()
    t.w.forget('黄金')
    expect(JSON.stringify(t.state())).not.toContain('黄金')
    expect(t.views.at(-1)).toBeNull()
    await t.go('20T07:46:00') // 重新认识它：从现在起盯
    fs.renameSync(t.dir, t.dir + '-移走')
    t.ids = []
    await t.go('20T07:47:00')
    await t.go('20T07:48:30')
    expect(JSON.stringify(t.state())).not.toContain('黄金')
    fs.renameSync(t.dir + '-移走', t.dir)
    t.ids = ['黄金']
    await t.go('20T07:50:00')
    fs.cpSync(t.dir, t.dir + '-新', { recursive: true })
    fs.rmSync(t.dir, { recursive: true })
    fs.renameSync(t.dir + '-新', t.dir)
    await t.go('20T07:52:00')
    expect(t.w.view('黄金')!.待认).toBe(true)
  })
})

describe('该响的响一次，不多不少', () => {
  it('大脑收下得慢、查得慢：不到一分钟先弹事情本身，补原因不再响；期间又跌满 4% 另外弹', async () => {
    const t = await night()
    let done = () => {}
    t.hang = new Promise(r => { done = r })
    t.told = '没发'
    await t.go('20T07:46:00')
    await t.go('20T07:46:30')
    expect(t.pops).toEqual([])
    await t.go('20T07:47:00')
    expect(t.pops).toEqual(['金价碰到 3,620，还跌满了 2%｜它在查原因，说完会写在对话里。'])
    t.told = '在说'
    t.free = '忙'
    done()
    t.bars.push(bar('20T07:50:00', 3530))
    await t.go('20T08:01:00')
    expect(t.pops.slice(1)).toEqual(['金价今天跌了 4.2%｜它正在忙，忙完马上告诉你原因。'])
    t.told = '说了'
    t.free = '空闲'
    await t.go('20T08:02:00')
    expect([t.sent.length, t.sent.at(-1)!.meta.盯]).toEqual([2, ''])
    await t.go('20T08:03:00')
    expect([t.sent.length, t.pops.length]).toEqual([2, 2])
  })
  it('对话记录一时读不出：不重说也不当成说了，事情先弹；读得出了再认', async () => {
    const t = await night()
    t.told = '读不出'
    await t.go('20T07:46:00')
    await t.go('20T07:47:00')
    await t.go('20T07:49:00')
    expect([t.sent.length, t.pops.length]).toEqual([1, 1])
    t.told = '没说'
    await t.go('20T07:50:00')
    expect([t.sent.length, t.pops.length, t.marks.at(-1)!.includes('这次没说成原因')]).toEqual([1, 1, true])
  })
  it('断着网但事情已经知道：先弹，联网后补原因不再响', async () => {
    const t = await night()
    t.free = '忙'
    await t.go('20T07:46:00')
    t.bars.push(bar('20T07:50:00', 3530))
    await t.go('20T08:01:00')
    expect(t.pops).toHaveLength(2)
    t.free = '空闲'
    t.blocked = true
    await t.go('20T08:02:00')
    expect([t.sent.length, t.pops.length]).toEqual([0, 2])
    t.blocked = false
    await t.go('20T08:03:00')
    expect([t.sent.length, t.pops.length]).toEqual([1, 2])
  })
})

describe('说好 15 分钟叫到', () => {
  it('行情来得晚：再等就超过 15 分钟了，当场先弹；发现时就超过的，照常等它说', async () => {
    const t = await night()
    t.told = '在说'
    await t.go('20T07:49:30')
    expect(t.pops).toEqual(['金价碰到 3,620，还跌满了 2%｜它在查原因，说完会写在对话里。'])
    expect(t.sent[0]!.meta.盯).toContain('金价跌满 2%') // 弹了，对话里照样有那行小字
    const late = await night()
    late.told = '在说'
    await late.go('20T08:30:00')
    expect(late.pops).toEqual([])
    await late.go('20T08:31:00')
    expect(late.pops).toHaveLength(1)
  })
  it('他说完就弹、带上他的话；同一件事说完不再弹；重开后才认出说完的，补弹一次', async () => {
    const t = await night()
    await t.go('20T07:46:00')
    await t.go('20T07:46:30')
    expect(t.pops).toEqual(['金价碰到 3,620，还跌满了 2%｜它说的原因'])
    expect(t.w.ended('黄金', t.sent[0]!.meta.事, '断网接着做的那轮又说了一遍')).toBe('弹过')
    expect(t.w.ended('黄金', '别的例行任务', '日报')).toBeUndefined()
    const u = await night()
    u.ended = false
    await u.go('20T07:46:00')
    u.reopen()
    await u.go('20T07:46:30')
    await u.go('20T07:47:00')
    expect(u.pops).toEqual(['金价碰到 3,620，还跌满了 2%｜重开后补弹'])
  })
  it('最新价走在五分钟线前面：两处写同一个时间', async () => {
    const t = mk('行情：金价\n- 跌到 3,620\n')
    await t.go('19T21:00:00')
    t.last = { 价: 3600, 时刻: at('19T21:14:00') }
    await t.go('19T21:16:00')
    expect(t.sent[0]!.text).toContain('- 21:14 金价跌到 3,620')
    expect(t.sent[0]!.text).toContain('最新价 3,600（21:14 的')
    t.last = undefined
    t.bars.push(bar('19T21:10:00', 3600, 3660))
    await t.go('19T21:25:00')
    expect(t.sent).toHaveLength(1)
  })
})

describe('取行情的那几秒里人变了', () => {
  const swap = (t: Awaited<ReturnType<typeof night>>) => {
    fs.renameSync(t.dir, t.dir + '-旧')
    writeEmployee(t.place.root, '黄金', goodConfig({ 名字: '新' }))
    fs.writeFileSync(t.file, '行情：金价\n- 涨跌满 2%\n')
  }
  it('同名换了人：旧的话不给新人、不弹、不写；他的线先请老板打开', async () => {
    const t = await night()
    t.free = '忙'
    await t.go('20T07:46:00') // 留着一句没说的
    t.free = '空闲'
    const [marks, pops] = [t.marks.length, t.pops.length]
    t.bars.push(bar('20T07:50:00', 3530))
    t.identity = () => { t.identity = undefined; swap(t) }
    await t.go('20T08:01:00')
    await t.go('20T08:02:00')
    await t.go('20T08:04:00')
    expect([t.sent, t.marks.length, t.pops.length]).toEqual([[], marks, pops])
    expect(t.state()[Object.keys(t.state())[0]!]!['黄金']!.待说).toEqual([])
    expect(t.w.view('黄金')).toMatchObject({ 待认: true })
  })
  it('删成了的不留；没删成的照样补说', async () => {
    const t = await night()
    t.identity = () => { t.identity = undefined; fs.renameSync(t.dir, t.dir + '-废纸篓'); t.w.forget('黄金') }
    await t.go('20T07:46:00')
    expect([t.sent, JSON.stringify(t.state()).includes('黄金')]).toEqual([[], false])
    const u = await night()
    u.free = '删除中'
    await u.go('20T07:46:00')
    expect(u.sent).toEqual([])
    u.free = '空闲'
    await u.go('20T07:46:30')
    expect(u.sent).toHaveLength(1)
  })
})

describe('看不到的时候不装作在看', () => {
  it('整机断网也算：满 30 分钟变橙，恢复后说断网时到的；再断再说', async () => {
    const t = await night()
    const label = () => watchLabel(t.w.view('黄金')!, t.now)
    t.blocked = true
    for (const m of ['32', '40', '50']) await t.go(`20T07:${m}:00`)
    await t.go('20T08:02:00')
    expect(label()).toEqual({ 字: '看不到行情，从 07:32 起', 提醒: true })
    t.blocked = false
    await t.go('20T08:03:00')
    expect(label().提醒).toBeUndefined()
    expect(t.sent[0]!.meta.盯).toBe('07:35 断网时，金价跌满 2%，还碰到了 3,620')
    t.blocked = true
    await t.go('20T08:10:00')
    await t.go('20T08:41:00')
    expect(label().字).toBe('看不到行情，从 08:10 起')
  })
  it('单子读不出、整份移走：页面跟着变，不留旧价', async () => {
    const t = await night()
    fs.chmodSync(t.file, 0)
    await t.go('20T07:32:00')
    expect(watchLabel(t.views.at(-1)!, t.now).提醒).toBe(true)
    fs.chmodSync(t.file, 0o600)
    await t.go('20T07:33:00')
    expect(t.views.at(-1)!.问题).toBeUndefined()
    fs.rmSync(t.file)
    await t.go('20T07:34:00')
    await t.go('20T07:35:30')
    expect(t.views.at(-1)).toBeNull()
  })
  it('缺上一个收盘价：说出来；官方日线来了就补算', async () => {
    const t = mk('行情：金价\n- 涨跌满 2%\n')
    await t.go('19T21:00:00')
    t.bars.push(bar('20T02:20:00', 3700), bar('20T02:30:00', 3650), bar('20T07:35:00', 3594))
    await t.go('20T07:46:00')
    expect(watchLabel(t.w.view('黄金')!, t.now)).toEqual({ 字: '缺收盘价，涨跌先算不了', 提醒: true })
    t.days = { 价: { '2026-11-18': 3741, '2026-11-19': 3686 }, 到: '2026-11-19' }
    await t.go('20T08:20:00')
    expect(t.sent[0]!.text).toContain('比上一个收盘 3,686 低 2.5%')
    expect(watchLabel(t.w.view('黄金')!, t.now).提醒).toBeUndefined()
  })
  it('隔了好几天才打开：往回取一个月，中间没有行情的那段写出来', async () => {
    const t = await night()
    t.reopen()
    t.bars.push(bar('26T10:00:00', 3650), bar('26T10:05:00', 3650))
    await t.go('26T10:16:00')
    expect(t.ranges.at(-1)).toBe('1mo')
    expect(t.w.view('黄金')!.空当).toBeDefined()
  })
  it('一个月前看过、这次够不着：中间那段写出来，留两天；补回来的缺口就不写了', async () => {
    const t = mk('行情：金价\n- 跌到 3,000\n')
    await t.go('19T21:00:00')
    t.bars.push(bar('19T20:55:00', 3700), bar('19T21:00:00', 3700), bar('19T21:10:00', 3700))
    await t.go('19T21:21:00')
    const gap = () => t.w.view('黄金')!.空当
    expect(gap()).toEqual([{ 从: at('19T21:05:00'), 到: at('19T21:10:00') }])
    t.bars.splice(3, 0, bar('19T21:05:00', 3700))
    await t.go('19T21:23:00')
    expect(gap()).toBeUndefined()
    t.bars = [bar('30T10:00:00', 3700), bar('30T10:05:00', 3700)]
    await t.go('30T10:16:00')
    expect(gap()).toEqual([{ 从: at('19T21:15:00'), 到: at('30T10:00:00') }])
    t.bars.push(bar('30T10:10:00', 3700))
    await t.go('30T10:21:00')
    expect(gap()).toHaveLength(1)
  })
})

describe('几件事、换合约', () => {
  it('最后一条线到了、全歇着：之前没看全的那段还写着，重开也在；补回来就不写，没补回来留两天，不多叫', async () => {
    for (const text of ['行情：金价\n- 跌到 3,620\n', '行情：金价\n- 涨跌满 9%\n- 跌到 3,620\n']) {
      for (const seen of [true, false]) {
        const t = mk(text)
        const gap = () => t.w.view('黄金')!.空当
        t.bars = [bar('20T07:15:00', 3680), bar('20T07:20:00', 3680), bar('20T07:25:00', 3680), bar('20T07:30:00', 3680)]
        await t.go('20T07:31:00')
        if (seen) {
          t.last = { 价: 3670, 时刻: at('20T07:46:00') }
          await t.go('20T07:52:00')
          expect(gap()).toEqual([{ 从: at('20T07:35:00'), 到: at('20T07:46:00') }])
        }
        t.last = { 价: 3600, 时刻: at('20T07:54:00') }
        await t.go('20T07:56:00')
        const want = [{ 从: at('20T07:35:00'), 到: at('20T07:54:00') }]
        expect([t.sent.length, gap()]).toEqual([1, want])
        expect(t.w.view('黄金')!.行.at(-1)).toMatchObject({ 开着: false, 说明: '今天 07:54 到了，先歇着' })
        t.reopen()
        t.last = { 价: 3600, 时刻: at('20T07:58:00') }
        await t.go('20T08:00:00')
        expect(gap()![0]!.从).toBe(want[0]!.从)
        if (text.includes('9%')) continue
        expect(gap()).toEqual(want) // 歇着以后的不算没看全
        // 补回来一部分，再全补回来
        t.last = undefined
        t.bars.push(bar('20T07:35:00', 3670), bar('20T07:40:00', 3670), bar('20T07:45:00', 3650), bar('20T07:55:00', 3600))
        await t.go('20T08:06:00')
        expect(gap()).toEqual([{ 从: at('20T07:50:00'), 到: at('20T07:54:00') }])
        t.bars.push(bar('20T07:50:00', 3600))
        t.bars.sort((a, b) => a.t - b.t)
        await t.go('20T08:09:00')
        expect(gap()).toBeUndefined()
        const n = t.asked
        await t.go('20T08:12:00')
        expect([t.asked, t.sent.length]).toEqual([n, 1]) // 都补齐了就不再取
      }
    }
    const t = mk('行情：金价\n- 跌到 3,620\n')
    t.bars = [bar('20T07:15:00', 3680), bar('20T07:20:00', 3680), bar('20T07:25:00', 3680), bar('20T07:30:00', 3680)]
    await t.go('20T07:31:00')
    t.last = { 价: 3600, 时刻: at('20T07:54:00') }
    await t.go('20T07:56:00')
    t.fail = true
    await t.go('20T08:40:00')
    await t.go('20T09:20:00')
    expect(t.w.view('黄金')).toMatchObject({ 空当: [{ 到: at('20T07:54:00') }] })
    expect(t.w.view('黄金')!.断自).toBeUndefined() // 没在盯了，不说看不到行情
    await t.go('22T08:00:00')
    expect(t.w.view('黄金')!.空当).toBeUndefined()
  })
  it('缺口按补回来的那几根扣：只补一根，剩下的还写着、接着取，补满才没；重开也在', async () => {
    for (const text of ['行情：金价\n- 跌到 3,620\n', '行情：金价\n- 涨跌满 9%\n- 跌到 3,620\n']) {
      const t = mk(text)
      const gap = () => t.w.view('黄金')!.空当
      t.bars = [bar('20T07:15:00', 3680), bar('20T07:20:00', 3680), bar('20T07:25:00', 3680), bar('20T07:30:00', 3680)]
      await t.go('20T07:31:00')
      t.last = { 价: 3600, 时刻: at('20T07:44:00') }
      await t.go('20T07:54:30')
      expect(gap()).toEqual([{ 从: at('20T07:35:00'), 到: at('20T07:44:00') }])
      t.bars.push(bar('20T07:35:00', 3670))
      t.last = { 价: 3600, 时刻: at('20T07:45:00') }
      await t.go('20T07:56:30')
      const rest = [{ 从: at('20T07:40:00'), 到: at('20T07:44:00') }]
      expect(gap()).toEqual(rest)
      t.reopen()
      t.last = undefined
      t.bars.push(bar('20T07:45:00', 3600), bar('20T07:50:00', 3600))
      await t.go('20T08:01:00')
      expect(gap()!.map(h => h.从)).toEqual([rest[0]!.从])
      t.bars.splice(5, 0, bar('20T07:40:00', 3660))
      await t.go('20T08:04:00')
      expect([gap(), t.sent.length]).toEqual([undefined, 1])
    }
  })
  it('自己关掉、删掉最后一条在盯的：前面还缺着也不再取行情，重开也不取；再打开就接着取', async () => {
    for (const how of ['关', '删', '员工删'] as const) {
      const t = mk('行情：金价\n- 跌到 3,620\n- 涨到 4,200\n')
      t.bars = [bar('20T07:15:00', 3680), bar('20T07:20:00', 3680), bar('20T07:25:00', 3680), bar('20T07:30:00', 3680), bar('20T07:35:00', 3600), bar('20T07:50:00', 3600)]
      await t.go('20T07:31:00')
      await t.go('20T07:46:00')
      await t.go('20T08:01:00')
      expect(t.w.view('黄金')).toMatchObject({ 空当: [{ 从: at('20T07:40:00'), 到: at('20T07:50:00') }], 行: [{ 开着: false }, { 开着: true }] })
      const id = t.w.view('黄金')!.行[1]!.id
      if (how === '关') t.w.set('黄金', id, false)
      else if (how === '删') t.w.remove('黄金', id)
      else {
        fs.writeFileSync(t.file, '行情：金价\n- 跌到 3,620\n')
        await t.go('20T08:02:00')
        await t.go('20T08:03:10')
      }
      const n = t.asked
      await t.go('20T08:06:00')
      t.reopen()
      await t.go('20T08:09:00')
      await t.go('20T08:20:00')
      expect([how, t.asked, t.sent.length]).toEqual([how, n, 1])
      t.w.set('黄金', t.w.view('黄金')!.行[0]!.id, true)
      await t.go('20T08:23:00')
      expect(t.asked).toBe(n + 1)
      // 再打开的这条自己到了：前面缺的照样接着取
      t.bars.push(bar('20T08:20:00', 3680), bar('20T08:25:00', 3680), bar('20T08:35:00', 3600))
      await t.go('20T08:46:00')
      const m = t.asked
      await t.go('20T08:49:00')
      expect([t.sent.length, t.asked]).toEqual([2, m + 1])
    }
  })
  it('缺口只算每条线自己在盯的那段：两条线之间没人盯的不写', async () => {
    for (const [second, want] of [['20T07:45:30', undefined], ['20T07:44:00', [{ 从: at('20T07:44:00'), 到: at('20T07:45:00') }]]] as const) {
      const t = mk('行情：金价\n- 跌到 3,620\n')
      t.bars = [bar('20T07:15:00', 3680), bar('20T07:20:00', 3680), bar('20T07:25:00', 3680), bar('20T07:30:00', 3680)]
      await t.go('20T07:31:00')
      fs.appendFileSync(t.file, '- 跌到 3,500\n')
      await t.go(second)
      t.bars.push(bar('20T07:35:00', 3600), bar('20T07:45:00', 3600))
      await t.go('20T07:56:30')
      expect([t.sent.length, t.w.view('黄金')!.空当]).toEqual([1, want])
    }
  })
  it('到了以后才缺的那段不写：那时候已经歇着了', async () => {
    const t = mk('行情：金价\n- 跌到 3,620\n')
    t.bars = [bar('20T07:20:00', 3680), bar('20T07:35:00', 3600), bar('20T07:50:00', 3600)]
    t.bars.splice(1, 0, bar('20T07:25:00', 3680), bar('20T07:30:00', 3680))
    await t.go('20T07:31:00')
    await t.go('20T08:02:00')
    expect([t.sent.length, t.w.view('黄金')!.空当]).toEqual([1, undefined])
  })
  it('收盘到了以后才缺的那半段也不写', async () => {
    const t = mk('行情：金价\n- 收盘跌破 3,680\n')
    await t.go('19T21:00:00')
    t.bars = [bar('19T20:50:00', 3700), ...Array.from({ length: 65 }, (_, i) => ({ t: at('19T21:00:00') + i * 300_000, 高: 3700, 低: 3700, 收: 3700 })), bar('20T02:40:00', 3650), bar('20T02:45:00', 3650)]
    t.days = { 价: { '2026-11-19': 3650 }, 到: '2026-11-19' }
    await t.go('20T13:15:00')
    expect([t.sent.length, t.w.view('黄金')!.空当!.at(-1)]).toEqual([1, { 从: at('20T02:25:00'), 到: at('20T02:30:00') }])
  })
  it('只知道哪天收盘跌破的：资料里也只写哪天；分不清先后的写明还在盯', async () => {
    for (const [起, 说明, 开着] of [['19T21:00:00', '纽约 11 月 19 日收盘到了，先歇着', false], ['20T02:12:00', '纽约 11 月 19 日收盘到过，分不清是不是开始盯以前的，还在盯', true]] as const) {
      const t = mk('行情：金价\n- 收盘跌破 3,680\n')
      t.bars = [bar('19T20:50:00', 3700), bar('20T01:55:00', 3650)]
      await t.go(起)
      t.days = { 价: { '2026-11-19': 3650 }, 到: '2026-11-19' }
      await t.go('20T13:15:00')
      expect(t.w.view('黄金')!.行[0]).toMatchObject({ 说明, 开着 })
      expect([t.sent.length, t.marks.some(m => /\d\d:\d\d 金价/.test(m))]).toEqual([开着 ? 0 : 1, false])
    }
  })
  it('不是同一时候的各写各的几点', async () => {
    const t = mk()
    await t.go('19T21:00:00')
    t.bars.push(...CLOSE, bar('20T07:10:00', 3618, 3640), bar('20T07:25:00', 3600, 3625))
    await t.go('20T07:36:00')
    expect(t.sent[0]!.meta.盯).toBe('Crewdeck 没开着时，07:10 金价碰到 3,620；07:25 金价跌满 2%'.replace('Crewdeck 没开着时', '电脑合着时'))
    expect(t.sent[0]!.text).toContain('07:10～07:15 之间')
  })
  it('换了合约：先弹的那条、小字、给员工的话都写明，隔天补说也还在', async () => {
    const t = await night()
    t.contract = 'Gold Apr 27'
    t.free = '忙'
    await t.go('20T07:46:00')
    expect(t.pops[0]).toContain('换过合约，可能掺了差价')
    expect(t.marks.at(-1)).toContain('换过合约')
    t.reopen()
    t.free = '空闲'
    await t.go('21T09:00:00')
    expect(t.sent[0]!.text).toContain('掺了两份合约的差价')
  })
})

describe('名字旁那行小字', () => {
  const base: WatchView = { 行情: '金价', 行: [{ id: 'a', 名: '涨跌满 2%', 说明: '', 开着: true, 能删: false }] }
  const say = (o: Partial<WatchView>, now = at('20T10:00:00')) => watchLabel({ ...base, ...o }, now).字
  it('各种状态', () => {
    expect(say({ 最近: { 价: 3716.4, 时刻: 0, 查于: at('20T09:58:00') } })).toBe('金价 3,716 · 2 分钟前看过')
    expect(say({ 开市: at('23T07:00:00') }, at('21T12:00:00'))).toBe('休市，周一早上开')
    expect(say({ 开市: at('20T07:00:00') }, at('20T06:20:00'))).toBe('休市，07:00 开')
    expect(say({ 停在: at('20T02:00:00'), 最近: { 价: 1, 时刻: 0, 查于: 0 } })).toBe('没有新成交，停在 02:00')
    expect(say({ 行: [] })).toBe('没在盯')
    expect(say({ 问题: 'x' })).toBe('在盯的单子有问题')
  })
})

describe('删了又找回来（#168）', () => {
  const lines = (t: ReturnType<typeof mk>) => t.w.view('黄金')!.行.map(l => [l.名, l.开着, l.说明] as const)
  it('到过的接着歇、关着的还关着、今天叫过的档不再叫；重开以后也一样', async () => {
    const t = await night(TEXT + '- 碰到 3,900\n')
    await t.go('20T07:46:00')
    const off = t.w.view('黄金')!.行[2]!
    t.w.set('黄金', off.id, false)
    const before = lines(t), calls = t.sent.length
    expect(calls).toBe(1)
    const held = JSON.parse(JSON.stringify(t.w.held('黄金'))) as ReturnType<Watcher['held']>
    t.w.forget('黄金')
    t.now = at('20T08:00:00')
    t.w.resume('黄金', t.dir, held)
    for (const again of [false, true]) {
      if (again) t.reopen()
      await t.go(again ? '20T08:12:00' : '20T08:06:00')
      expect(lines(t)).toEqual(before)
    }
    expect(t.sent).toHaveLength(calls)
  })
  it('删的时候记录读不出：找回来先都停着，等他自己点；写不进去要报错', async () => {
    const t = mk()
    await t.go('19T21:00:00')
    t.w.forget('黄金')
    t.w.resume('黄金', t.dir, undefined)
    expect(t.w.view('黄金')).toMatchObject({ 待认: true, 行: [{ 开着: false }, { 开着: false }] })
    fs.chmodSync(t.place.state, 0o555)
    try { expect(() => t.w.resume('黄金', t.dir, undefined)).toThrow() } finally { fs.chmodSync(t.place.state, 0o755) }
  })
})
