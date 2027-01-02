import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { CodexBrain } from '../../src/main/brains/codex'
import { currentBrain, employeeIdentity, setCurrentBrain } from '../../src/main/brains/current'
import { loadSession } from '../../src/main/brains/sessions'
import { readLog } from '../../src/main/conversation/log'
import { savedChat } from '../../src/main/conversation/new-chat'
import { Departments } from '../../src/main/employees/departments'
import { acceptGuard, checkGuard } from '../../src/main/employees/guard'
import { isMoved } from '../../src/main/employees/moved'
import { readEmployee } from '../../src/main/employees/store'
import { workDirOf } from '../../src/main/employees/work-dir'
import { plans, savePlan } from '../../src/main/memory/daily-files'
import type { Place } from '../../src/main/paths'
import { Relay } from '../../src/main/relay'
import { KeptEmployees, SameName } from '../../src/main/roster/kept'
import { forgetRoutines, heldRoutines, listRoutines, resumeRoutines, Routines } from '../../src/main/routines/scheduler'
import * as service from '../../src/main/service'
import { FAKE_CODEX, fakeEnv, until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// #168 删掉的员工留底：挪走以前记的全抄下，放回来接着聊、不用再过目、例行任务不补漏。

const KEPT_DIR = '删掉的员工'
let place: Place
let relay: Relay
let kept: KeptEmployees
let f: ReturnType<typeof fakeEnv>
let now: Date
const dirOf = (id: string) => path.join(place.root, '员工', id)
const keptDir = (name: string) => path.join(place.root, KEPT_DIR, name)
const talk = async (id: string, text: string) => {
  const ends = () => readLog(dirOf(id)).entries.filter(e => e.类 === '标记' && e.内容 === '结束').length
  const before = ends()
  await relay.send(id, text)
  await until(() => ends() > before)
}
const look = (id: string) => service.list(place).find(e => e.id === id)!

beforeEach(() => {
  place = tempPlace()
  now = new Date('2027-01-01T10:00:00')
  fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
  for (const id of ['甲', '乙', '丙']) {
    writeEmployee(place.root, id, goodConfig({ 名字: `${id}员工`, 工作目录: '{根}/项目' }), `我是${id}`)
    acceptGuard(place, id)
  }
  service.list(place)
  service.reorder(place, ['甲', '乙', '丙'])
  kept = new KeptEmployees(place, () => now)
  f = fakeEnv()
  relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, f.env), () => undefined, { trash: kept.keep })
})
afterEach(() => relay.shutdown())

test('删了再找回：接着原来的会话聊，不用再过目，位置、脸、大脑、每日总结、部门都在', async () => {
  const D = new Departments(place, () => undefined)
  D.act({ 做: '放', 人: D.people().filter(p => p.员工 === '乙').map(p => ({ ...p, 到: '视频' })) })
  await talk('乙', '你好')
  const session = loadSession(place.state, dirOf('乙'))!.会话
  setCurrentBrain(place.state, dirOf('乙'), 'codex')
  savePlan(place, '乙', { identity: employeeIdentity(dirOf('乙')), from: '2026-12-30' })
  const before = look('乙')
  await relay.remove('乙')
  expect(service.list(place).map(e => e.id)).toEqual(['甲', '丙'])
  expect(D.read().部门[0]!.名单).toEqual([])
  expect(plans(place).has('乙')).toBe(false)
  expect(kept.list()).toMatchObject([{ id: '乙', 名字: '乙员工', 放在: '乙', 删于: now.toISOString() }])
  expect(fs.existsSync(path.join(keptDir('乙'), '对话'))).toBe(true)

  relay.forget('乙')
  kept.restore(kept.list()[0]!.留, service.list(place))
  expect(service.list(place).map(e => e.id)).toEqual(['甲', '乙', '丙'])
  expect(look('乙').外形).toEqual(before.外形)
  expect(checkGuard(place, '乙').状态).toBe('一致')
  expect(isMoved(place.state, dirOf('乙'))).toBe(false)
  expect(currentBrain(place.state, dirOf('乙'), goodConfig() as never)).toBe('codex')
  expect(plans(place).get('乙')).toMatchObject({ identity: employeeIdentity(dirOf('乙')), from: '2027-01-01' })
  expect(D.read().部门[0]!.名单.map(p => p.员工)).toEqual(['乙'])
  expect(loadSession(place.state, dirOf('乙'))!.会话).toBe(session)
  await talk('乙', '还在吗')
  expect(readLog(dirOf('乙')).entries.filter(e => e.类 === '员工').at(-1)!.内容).toBe('收到：还在吗')
  expect(f.read().some(l => l.类 === '接会话')).toBe(true)
  expect(kept.list()).toEqual([])
  expect(fs.readdirSync(path.join(place.state, KEPT_DIR))).toEqual([])
})

test('没过目的删了再找回：还是要看一眼，不会顺手放行', async () => {
  fs.writeFileSync(path.join(dirOf('甲'), '我是谁.md'), '被人改过')
  expect(checkGuard(place, '甲').状态).not.toBe('一致')
  await relay.remove('甲')
  kept.restore(kept.list()[0]!.留, service.list(place))
  expect(checkGuard(place, '甲').状态).not.toBe('一致')
})

test('例行任务：删了就停；找回后从下一个点开始，漏掉的不补，关着的还关着', async () => {
  fs.writeFileSync(path.join(dirOf('甲'), '例行任务.md'), '- 每天 9:00 看新闻\n- 每天 9:30 查天气\n')
  const sent: string[] = []
  const routines = () => new Routines({
    place, now: () => now, employees: () => service.list(place).map(e => ({ id: e.id, dir: dirOf(e.id) })),
    status: () => '空闲', waiting: () => false, send: async (_id, text) => { sent.push(text) }, mark: () => undefined, finished: () => 'none'
  })
  const r = routines()
  now = new Date('2027-01-01T10:00:00')
  await r.tick()
  r.setEnabled('甲', listRoutines(place, '甲', dirOf('甲'))[1]!.id, false, dirOf('甲'))
  sent.length = 0
  await relay.remove('甲')
  now = new Date('2027-01-03T09:10:00')
  await r.tick()
  expect(sent).toEqual([])
  now = new Date('2027-01-06T12:00:00')
  kept.restore(kept.list()[0]!.留, service.list(place))
  await r.tick() // 同一个 Crewdeck 一直开着
  expect(sent).toEqual([])
  now = new Date('2027-01-07T09:31:00')
  await r.tick()
  expect(sent.join()).toContain('看新闻')
  expect(sent.join()).not.toContain('查天气')
})

test('同名的在就不放回：旧的新的都不动；两位同名的都留得下', async () => {
  fs.writeFileSync(path.join(dirOf('甲'), '旧的'), '1')
  await relay.remove('甲')
  writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工' }), '新来的')
  const old = kept.list()[0]!
  expect(() => kept.restore(old.留, service.list(place))).toThrow(SameName)
  expect(fs.existsSync(path.join(dirOf('甲'), '旧的'))).toBe(false)
  expect(fs.existsSync(path.join(keptDir('甲'), '旧的'))).toBe(true)
  now = new Date('2027-01-02T10:00:00')
  await relay.remove('甲')
  expect(kept.list().map(k => k.放在)).toEqual(['甲 2', '甲'])
  kept.restore(old.留, service.list(place))
  expect(fs.existsSync(path.join(dirOf('甲'), '旧的'))).toBe(true)
  // 名字改过、文件夹名不同的，也算同名
  writeEmployee(place.root, '别处', goodConfig({ 名字: '甲员工' }))
  expect(() => kept.restore(kept.list()[0]!.留, service.list(place))).toThrow(SameName)
})

test('挪不动：说清为什么，它还在、照样能聊，不留半份记录', async () => {
  await talk('甲', '你好')
  const employees = path.join(place.root, '员工')
  fs.chmodSync(employees, 0o555)
  try {
    await expect(relay.remove('甲')).rejects.toThrow('电脑不让挪它的文件夹')
  } finally { fs.chmodSync(employees, 0o755) }
  expect(kept.list()).toEqual([])
  expect(fs.readdirSync(path.join(place.state, KEPT_DIR))).toEqual([])
  expect(fs.readdirSync(keptDir('.记录'))).toEqual([])
  expect(checkGuard(place, '甲').状态).toBe('一致')
  await talk('甲', '还在吗')
  expect(f.read().some(l => l.类 === '接会话')).toBe(true)
})

const routines = (sent: string[]) => new Routines({
  place, now: () => now, employees: () => service.list(place).map(e => ({ id: e.id, dir: dirOf(e.id) })),
  status: () => '空闲', waiting: () => false, send: async (_id, text) => { sent.push(text) }, mark: () => undefined, finished: () => 'none'
})
const TASK = '- 每天 9:00 看新闻\n'
/** 甲有一条关着的例行任务，聊过，删掉；同名的又招一位、也删掉。 */
async function twice() {
  fs.writeFileSync(path.join(dirOf('甲'), '例行任务.md'), TASK)
  await talk('甲', '你好')
  routines([]).setEnabled('甲', listRoutines(place, '甲', dirOf('甲'))[0]!.id, false, dirOf('甲'))
  const session = loadSession(place.state, dirOf('甲'))!.会话
  await relay.remove('甲')
  writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 工作目录: '{根}/项目' }), '后来的')
  acceptGuard(place, '甲')
  fs.writeFileSync(path.join(dirOf('甲'), '例行任务.md'), TASK)
  routines([]).setEnabled('甲', listRoutines(place, '甲', dirOf('甲'))[0]!.id, false, dirOf('甲'))
  now = new Date('2027-01-02T10:00:00')
  await relay.remove('甲')
  return session
}
const both = (留: string) => [path.join(place.state, KEPT_DIR, 留, '记录.json'), keptDir(`.记录/${留}/记录.json`)]

test('一份记录丢了、坏了、读不出：照另一份，同名两位都对得上原来的编号、开关、会话', async () => {
  const session = await twice()
  const [second, first] = kept.list() as [ReturnType<typeof kept.list>[0], ReturnType<typeof kept.list>[0]]
  expect([first.放在, second.放在]).toEqual(['甲', '甲 2'])
  const was = kept.list().map(k => [k.留, k.id])
  fs.rmSync(both(first.留)[0]!)
  fs.writeFileSync(both(second.留)[1]!, '{坏')
  expect(kept.list().map(k => [k.留, k.id])).toEqual(was)
  fs.chmodSync(both(second.留)[0]!, 0o000)
  fs.writeFileSync(both(second.留)[1]!, JSON.stringify({ ...second, 有: [], 停用: [], 位置: 0 }))
  expect(kept.list().map(k => [k.留, k.id])).toEqual(was)
  expect(kept.restore(first.留, service.list(place)).提示).toBeUndefined() // 另一份还在，开关记得清
  expect(listRoutines(place, '甲', dirOf('甲'))).toMatchObject([{ 开着: false }])
  expect(loadSession(place.state, dirOf('甲'))!.会话).toBe(session)
  expect(checkGuard(place, '甲').状态).toBe('一致')
})

test('两份记录都没了：人照样找得回，编号不变；开关说不准就先关着，说一声；备份一时读不出就先不放', async () => {
  await twice()
  const [second, first] = kept.list() as [ReturnType<typeof kept.list>[0], ReturnType<typeof kept.list>[0]]
  for (const f of both(first.留)) fs.writeFileSync(f, '坏了')
  for (const f of both(second.留)) fs.rmSync(f)
  expect(kept.list().map(k => k.留).sort()).toEqual([first.留, second.留].sort())
  const back = kept.restore(first.留, service.list(place))
  expect(back.提示).toContain('例行任务原来开没开记不清了，先都关着')
  expect(listRoutines(place, '甲', dirOf('甲'))).toMatchObject([{ 开着: false }])
  const sent: string[] = []
  now = new Date('2027-01-05T09:00:30')
  await routines(sent).tick()
  expect(sent).toEqual([])
  await talk('甲', '还在吗') // 会话那份没坏，接得上
  expect(f.read().some(l => l.类 === '接会话')).toBe(true)
  await relay.remove('甲')
  const 留 = kept.list().find(k => k.id === '甲')!.留
  for (const f of both(留)) fs.chmodSync(f, 0o000)
  expect(() => kept.restore(留, service.list(place))).toThrow('这会儿读不出')
  for (const f of both(留)) fs.chmodSync(f, 0o600)
  expect(kept.restore(留, service.list(place)).提示).toBeUndefined()
})

test('找回时例行任务的记录读错过一次，不管第几次：要么没放回、能再找，要么全对；别人关着的还关着，到点不误跑', async () => {
  for (const id of ['甲', '乙']) {
    fs.writeFileSync(path.join(dirOf(id), '例行任务.md'), TASK)
    routines([]).setEnabled(id, listRoutines(place, id, dirOf(id))[0]!.id, false, dirOf(id))
  }
  const file = path.join(place.state, '例行任务状态.json')
  const real = fs.readFileSync
  const broken = (nth: number) => {
    let seen = 0
    return vi.spyOn(fs, 'readFileSync').mockImplementation(((p: never, o: never) => {
      if (p === file && ++seen === nth) throw Object.assign(new Error('EIO'), { code: 'EIO' })
      return real(p, o)
    }) as never)
  }
  const sent: string[] = []
  for (let nth = 1; nth <= 6; nth++) {
    let spy = broken(nth)
    await relay.remove('甲') // 删的时候也读错
    spy.mockRestore()
    relay.forget('甲')
    const 留 = kept.list()[0]!.留
    spy = broken(nth)
    try { kept.restore(留, service.list(place)) } catch (err) { expect((err as Error).message).toContain('没放回来') }
    spy.mockRestore()
    if (kept.list().length) kept.restore(留, service.list(place))
    spy = broken(nth)
    now = new Date(now.getTime() + 86400_000)
    await routines(sent).tick() // 到点那一遍也读错
    spy.mockRestore()
    await routines(sent).tick()
    for (const id of ['甲', '乙']) expect(listRoutines(place, id, dirOf(id)), `${id} 第 ${nth} 次`).toMatchObject([{ 开着: false }])
  }
  expect(sent).toEqual([])
})

test('找回时有一样写不进去：不报成功、人不放回、备份还在；弄好了再找，接着原来的会话', async () => {
  await talk('甲', '你好')
  const session = loadSession(place.state, dirOf('甲'))!.会话
  fs.writeFileSync(path.join(dirOf('甲'), '例行任务.md'), TASK)
  routines([]).setEnabled('甲', listRoutines(place, '甲', dirOf('甲'))[0]!.id, false, dirOf('甲'))
  await relay.remove('甲')
  const 留 = kept.list()[0]!.留
  for (const [what, path_] of [['会话', path.join(place.state, '会话')], ['状态', place.state], ['名册', path.join(place.root, '员工')]] as const) {
    fs.chmodSync(path_, 0o555)
    try { expect(() => kept.restore(留, service.list(place)), what).toThrow('没放回来') } finally { fs.chmodSync(path_, 0o755) }
    expect(fs.existsSync(dirOf('甲'))).toBe(false)
    expect(kept.list().map(k => k.留)).toEqual([留])
    expect(fs.existsSync(path.join(place.state, KEPT_DIR, 留, '会话'))).toBe(true)
  }
  kept.restore(留, service.list(place))
  expect(loadSession(place.state, dirOf('甲'))!.会话).toBe(session)
  expect(listRoutines(place, '甲', dirOf('甲'))).toMatchObject([{ 开着: false }])
})

test('找回到哪一步断了都不补跑、不丢：断在挪之前能再找一次，断在挪之后已经是齐的', async () => {
  fs.writeFileSync(path.join(dirOf('甲'), '例行任务.md'), TASK + '- 每天 9:30 查天气\n')
  routines([]).setEnabled('甲', listRoutines(place, '甲', dirOf('甲'))[1]!.id, false, dirOf('甲'))
  await relay.remove('甲')
  const 留 = kept.list()[0]!.留
  const real = fs.renameSync
  const state = { ...place }
  for (const after of [false, true]) {
    now = new Date('2027-01-06T12:00:00')
    // 像断电那样：挪文件夹的前一刻、后一刻，后面的一概没做
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => {
      if (String(b) !== dirOf('甲')) return real(a, b)
      if (after) real(a, b)
      vi.spyOn(fs, 'rmSync').mockImplementation(() => undefined)
      throw new Error('断电')
    })
    expect(() => new KeptEmployees(state, () => now).restore(留, service.list(place))).toThrow()
    spy.mockRestore()
    vi.restoreAllMocks()
    const sent: string[] = []
    await routines(sent).tick()
    expect(sent).toEqual([])
    expect(kept.list().length).toBe(after ? 0 : 1)
  }
  expect(listRoutines(place, '甲', dirOf('甲')).map(r => r.开着)).toEqual([true, false])
  expect(checkGuard(place, '甲').状态).toBe('一致')
  await relay.remove('甲') // 上次没清的备份不碍事
  kept.restore(kept.list()[0]!.留, service.list(place))
  expect(listRoutines(place, '甲', dirOf('甲')).map(r => r.开着)).toEqual([true, false])
})

/** 记录坏的几种样子：给这会儿好的那份，还一份坏的。 */
const BROKEN: [string, (good: string) => string][] = [
  ['解析不了', () => '{坏'],
  ['空的', () => ''],
  ['还能解析，关着的编号错了一位', good => good.replace(/("停用": \[\s*")(.)/, (_, head: string, c: string) => head + (c === '0' ? '1' : '0'))],
  ['还能解析，排着的时刻错了一位', good => good.replace(/("时刻": "202)7/, '$16')],
  ['还能解析，校验那一栏的名字坏了', good => good.replace('"校验"', '"校俭"')],
  ['还能解析，里面不成样子', () => '{"别的": 3}'],
  ['还能解析，整个变成了一串', () => '[]']
]
test.each(BROKEN)('例行任务的记录坏了（%s）：谁的都先停着、每位只在对话里说一次，自己打开才跑；找回、新加的照常；坏的那份留着', async (_, harm) => {
  for (const id of ['甲', '乙', '丙']) fs.writeFileSync(path.join(dirOf(id), '例行任务.md'), TASK)
  const employees = path.dirname(dirOf('甲')), file = path.join(place.state, '例行任务状态.json')
  fs.writeFileSync(path.join(employees, '.DS_Store'), '访达留下的')
  fs.symlinkSync(place.root, path.join(employees, '链接'))
  const sent: string[] = [], said: string[] = []
  let free = false
  const run = () => new Routines({
    place, now: () => now, employees: () => service.list(place).filter(e => !e.总管).map(e => ({ id: e.id, dir: dirOf(e.id) })),
    status: id => id === '丙' && !free ? '在干活' : '空闲', waiting: () => false, send: async id => { sent.push(id) }, mark: (id, text) => { said.push(`${id}：${text}`) }, finished: () => 'done'
  })
  const task = (id: string) => listRoutines(place, id, dirOf(id))[0]!.id
  await run().tick()
  run().setEnabled('乙', task('乙'), false, dirOf('乙'))
  now = new Date('2027-01-02T09:00:30')
  await run().tick()
  expect(run().pending('丙')).toBe(true)
  await relay.remove('甲')
  relay.forget('甲')
  sent.length = 0
  const good = fs.readFileSync(file, 'utf8'), bad = harm(good)
  expect(bad).not.toBe(good)
  fs.writeFileSync(file, bad)
  free = true
  kept.restore(kept.list()[0]!.留, service.list(place)) // 甲的留底里记得清：照旧开着
  expect(fs.readFileSync(`${file}.坏了`, 'utf8')).toBe(bad)
  for (const day of ['03', '04']) {
    now = new Date(`2027-01-${day}T09:00:30`)
    await run().tick()
  }
  expect(sent).toEqual(['甲', '甲'])
  const line = '例行任务开没开的记录坏了，先都停着。要用的，在它资料里打开'
  expect(said.sort()).toEqual([`丙：${line}`, `乙：${line}`])
  for (const id of ['乙', '丙']) expect(listRoutines(place, id, dirOf(id))).toMatchObject([{ 开着: false }])
  run().setEnabled('乙', task('乙'), true, dirOf('乙'))
  writeEmployee(place.root, '新来的', goodConfig({ 名字: '新来的' }))
  fs.writeFileSync(path.join(dirOf('新来的'), '例行任务.md'), TASK)
  fs.utimesSync(path.join(dirOf('新来的'), '例行任务.md'), now, now)
  now = new Date('2027-01-05T09:00:30')
  await run().tick()
  expect(sent.slice(2).sort()).toEqual(['乙', '新来的', '甲'].sort())
  expect(said).toHaveLength(2)
})

test('升级前存的例行任务记录没有校验：照常认，关着的还关着', () => {
  fs.writeFileSync(path.join(dirOf('甲'), '例行任务.md'), TASK)
  const file = path.join(place.state, '例行任务状态.json')
  const { id } = listRoutines(place, '甲', dirOf('甲'))[0]!
  forgetRoutines(place, '甲')
  resumeRoutines(place, '甲', dirOf('甲'), [id], now)
  const old = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
  delete old.校验
  fs.writeFileSync(file, JSON.stringify(old))
  expect(listRoutines(place, '甲', dirOf('甲'))).toMatchObject([{ 开着: false }])
  expect(heldRoutines(place, '甲')).toEqual([id])
})

test('例行任务的记录存不进去：开关还是原来的；到点没发出去的，能存了恰好补一次', async () => {
  fs.writeFileSync(path.join(dirOf('甲'), '例行任务.md'), TASK)
  const sent: string[] = []
  const make = (finished: 'none' | 'done') => new Routines({
    place, now: () => now, employees: () => [{ id: '甲', dir: dirOf('甲') }],
    status: () => '空闲', waiting: () => false, send: async id => { sent.push(id) }, mark: () => undefined, finished: () => finished
  })
  const run = make('done')
  await run.tick()
  const { id } = listRoutines(place, '甲', dirOf('甲'))[0]!
  const stuck = async (f: () => unknown) => {
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw Object.assign(new Error('满了'), { code: 'ENOSPC' }) })
    try { await f() } finally { spy.mockRestore() }
  }
  await stuck(() => expect(() => run.setEnabled('甲', id, false, dirOf('甲'))).toThrow())
  expect(listRoutines(place, '甲', dirOf('甲'))).toMatchObject([{ 开着: true }])
  run.setEnabled('甲', id, false, dirOf('甲'))
  await stuck(() => expect(() => run.setEnabled('甲', id, true, dirOf('甲'))).toThrow())
  expect(listRoutines(place, '甲', dirOf('甲'))).toMatchObject([{ 开着: false }])
  run.setEnabled('甲', id, true, dirOf('甲'))
  now = new Date('2027-01-02T09:00:30')
  await stuck(() => run.tick())
  expect(sent).toEqual([])
  await run.tick()
  expect(sent).toEqual(['甲'])
  // 那次其实没发出去就被关了：重开核对、补发时也存不进去，能存了照样恰好补一次
  const again = make('none')
  await stuck(async () => { again.start(); await again.tick() })
  expect(sent).toEqual(['甲'])
  await again.tick()
  await again.tick()
  expect(sent).toEqual(['甲', '甲'])
})

test('删的时候例行任务的状态读不出：找回来先都关着，不当成都开着', async () => {
  fs.writeFileSync(path.join(dirOf('甲'), '例行任务.md'), TASK)
  fs.writeFileSync(path.join(place.state, '例行任务状态.json'), '坏了')
  await kept.keep(dirOf('甲'))
  expect(kept.restore(kept.list()[0]!.留, service.list(place)).提示).toContain('例行任务')
  expect(listRoutines(place, '甲', dirOf('甲'))).toMatchObject([{ 开着: false }])
  expect(fs.readFileSync(path.join(place.state, '例行任务状态.json.坏了'), 'utf8')).toBe('坏了') // 坏的那份留着
})

test('新开了对话、还没说第一句就删：找回来、重开以后还能撤回到原来那段', async () => {
  await talk('甲', '你好')
  await relay.newChat('甲')
  expect(savedChat(place.state, dirOf('甲'))).toBeDefined()
  const was = savedChat(place.state, dirOf('甲'))
  await relay.remove('甲')
  expect(fs.readdirSync(path.join(place.state, '待新开'))).toEqual([])
  relay.forget('甲')
  kept.restore(kept.list()[0]!.留, service.list(place))
  expect(savedChat(place.state, dirOf('甲'))).toEqual(was)
  await relay.shutdown()
  relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, f.env), () => undefined, { trash: kept.keep })
  await relay.undoNewChat('甲')
  await talk('甲', '还在吗')
  expect(f.read().some(l => l.类 === '接会话')).toBe(true)
})

test('同名的新人在：找回被拒，新人手上的一样都不动；确定能放回了才放掉旧实例', async () => {
  await relay.remove('甲')
  writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工' }), '新来的')
  const 留 = kept.list()[0]!.留
  const release = vi.fn()
  expect(() => kept.restore(留, service.list(place), release)).toThrow(SameName)
  expect(release).not.toHaveBeenCalled()
  await relay.remove('甲')
  kept.restore(留, service.list(place), release)
  expect(release).toHaveBeenCalledOnce()
})

test('「删掉的员工」是个链接、被文件占了：不删，它还在、照样能用，资料不会落到别处', async () => {
  const other = fs.mkdtempSync(path.join(place.root, '..', '别处-'))
  const base = path.join(place.root, KEPT_DIR)
  for (const make of [() => fs.symlinkSync(other, base), () => fs.writeFileSync(base, '占着'), () => { fs.mkdirSync(base); fs.symlinkSync(other, path.join(base, '.记录')) }]) {
    make()
    await expect(relay.remove('甲')).rejects.toThrow('先把它挪走')
    expect(fs.readdirSync(other)).toEqual([])
    expect(checkGuard(place, '甲').状态).toBe('一致')
    fs.rmSync(base, { recursive: true })
  }
  await talk('甲', '还在吗')
})

test('谁的工作目录都不能放进留底：草稿查得出，启动也拦，链接、上级、大小写绕不过', async () => {
  await relay.remove('甲')
  fs.symlinkSync(keptDir('甲'), path.join(place.root, '别名'))
  fs.mkdirSync(path.join(place.root, '项目二'))
  const check = (raw: string) => {
    fs.writeFileSync(path.join(dirOf('乙'), '员工.json'), JSON.stringify(goodConfig({ 名字: '乙员工', 工作目录: raw })))
    return () => workDirOf(place, readEmployee('乙', dirOf('乙')))
  }
  const drafts = path.join(place.root, '总管的桌面', '草稿')
  fs.mkdirSync(drafts, { recursive: true })
  const draft = (raw: string) => {
    const dir = path.join(drafts, '新人')
    fs.rmSync(dir, { recursive: true, force: true })
    fs.renameSync(writeEmployee(place.root, '起草', goodConfig({ 名字: '新人', 工作目录: raw })), dir)
    return service.scanDrafts(place, undefined as never).草稿[0]!.问题.join()
  }
  for (const raw of ['{根}/删掉的员工/甲', '{根}/删掉的员工', '{根}/删掉的员工/甲/记忆', '{根}/别名', '{根}/删掉的员工/还没有']) {
    expect(check(raw), raw).toThrow()
    expect(draft(raw), raw).toContain('工作目录')
  }
  expect(fs.existsSync(keptDir('还没有'))).toBe(false)
  expect(check('{根}/项目二')()).toContain('项目二')
  expect(draft('{根}/项目二')).not.toContain('工作目录')
})

test('留底文件夹不算员工：名册、部门里都没有', async () => {
  await relay.remove('甲')
  expect(service.list(place).map(e => e.id)).toEqual(['乙', '丙'])
  expect(new Departments(place, () => undefined).people().map(p => p.员工).sort()).toEqual(['丙', '乙'].sort())
})
