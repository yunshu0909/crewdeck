import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { Brain, BrainEvent } from '../../src/main/brains/types'
import { setCurrentBrain } from '../../src/main/brains/current'
import { writeBrainSetting } from '../../src/main/employees/brain-settings'
import { listEmployees } from '../../src/main/employees/store'
import { draftLimit, officialDraft } from '../../src/main/handoff/official'
import { fakeEnv } from './brain-helpers'
import { firstPageLimit, FirstPages } from '../../src/main/memory/first-page'
import { acceptGuard } from '../../src/main/employees/guard'
import { buildHandoff } from '../../src/main/handoff/build'
import { readLog } from '../../src/main/conversation/log'
import { addMemory, listMemory, memoryAfter } from '../../src/main/memory/store'
import { Relay } from '../../src/main/relay'
import * as service from '../../src/main/service'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

const blank = '### 老板的规矩和偏好\n\n### 项目里定下的\n\n### 还生效的委托\n\n### 东西在哪\n'
const before = blank.replace('偏好\n', '偏好\n- **汇报**：先说结论（老板 2025-01-02）\n')
const after = before.replace('先说结论', '先说细节')
let relay: Relay
afterEach(async () => { vi.useRealTimers(); await relay?.shutdown() })

function setup(page?: string) {
  const place = tempPlace()
  const dir = writeEmployee(place.root, '甲', goodConfig({ 工作目录: '{根}/项目' }))
  const file = path.join(dir, '记忆/长期要记的.md')
  const history = path.join(dir, '记忆/长期页历史')
  if (page !== undefined) {
    fs.writeFileSync(file, page)
    fs.utimesSync(file, 1, 1)
  }
  acceptGuard(place, '甲')
  const starts: string[] = [], sent: string[] = []
  const replies = new Map<string, (text: string) => void>()
  const fragments = new Map<string, (text: string) => void>()
  const steps = new Map<string, () => void>()
  const ends = new Map<string, () => void>()
  const draft = vi.fn<NonNullable<Brain['draftHandoff']>>(async () => before)
  const open = (Runtime = Relay) => relay = new Runtime(place, (employee, id): Brain => {
    let event: (e: BrainEvent) => void
    return {
      id, onEvent: cb => { event = cb }, draftHandoff: draft,
      async open() { return { 脑: id, 程序: 'fake', 版本: 'test', 登录: '已登录', 计费: '不知道' } },
      async start(opts) { starts.push(opts.instructions); return { sessionId: employee, resumed: !!opts.resume } },
      async send(text) {
        const turnId = String(sent.push(text))
        replies.set(employee, text => event({ t: 'say', itemId: '答复', text }))
        fragments.set(employee, text => event({ t: 'delta', itemId: '答复', text }))
        steps.set(employee, () => event({ t: 'step-end', itemId: '改页', 种类: '改文件', 标题: '长期页', 结果: '成功' }))
        ends.set(employee, () => event({ t: 'turn-end', turnId, 状态: '完成' }))
        return { turnId }
      },
      async interrupt() {}, answer() {}, close() {}
    }
  }, () => {})
  open()
  const turn = async (body?: string, text = '你好', who = '甲') => {
    await relay.send(who, text)
    if (body !== undefined) fs.writeFileSync(file, body)
    ends.get(who)!()
  }
  const read = () => fs.readFileSync(file, 'utf8')
  const card = () => service.detail(place, '甲').长期页?.卡
  const decide = (use: boolean) => service.decideLongPage(place, '甲', card()!.id, use)
  // 丢弃本轮内存，不调用 finish 或 shutdown。只用重开后重新加载的模块读界面。
  const reopen = async (startup = true) => {
    vi.resetModules()
    open((await import('../../src/main/relay')).Relay)
    const fresh = await import('../../src/main/service')
    if (startup) await relay.startup()
    return () => fresh.detail(place, '甲').长期页
  }
  const stateDir = path.join(place.state, '长期页')
  const review = () => path.join(stateDir, fs.readdirSync(stateDir).find(f => f.endsWith('.json'))!)
  const backups = () => fs.existsSync(history) ? fs.readdirSync(history).map(f => fs.readFileSync(path.join(history, f), 'utf8')) : []
  return { place, dir, file, history, turn, ends, steps, replies, fragments, starts, sent, read, card, decide, draft, open, reopen, review, backups }
}

it('长-10 新员工空白四节，开场不教旧写法', async () => {
  const s = setup()
  await s.turn()
  expect(s.starts[0]).toContain('长期要记的（你自己维护）')
  expect(s.starts[0]).not.toContain('记住：')
  expect(s.read().trim()).toBe(blank.trim())
  expect(s.card()).toBeUndefined()
})

it('测-01/04 备份原件，当天新加、改、删和另外三节的修改直接生效', async () => {
  const s = setup(blank)
  await s.turn(before)
  expect(fs.existsSync(s.history)).toBe(true)
  expect(fs.readFileSync(path.join(s.history, fs.readdirSync(s.history)[0]!), 'utf8')).toBe(blank)
  for (const body of [after, blank, blank + '- **代码**：路径', blank]) {
    await s.turn(body)
    expect(s.read()).toBe(body)
    expect(s.card()).toBeUndefined()
  }
  expect(fs.readdirSync(s.history)).toHaveLength(5)
})

it('测-02 限用退回，普通轮打码，备份失败也退回', async () => {
  const s = setup(before)
  await s.turn(before + '不可传', '这事不许记录')
  expect(s.read()).toBe(before)
  expect(s.card()).toBeUndefined()
  await s.turn(before + 'password=DemoOnly473')
  expect(s.read()).toBe(before + 'password=［已打码］')
  fs.renameSync(s.history, s.history + '旧')
  fs.writeFileSync(s.history, '不能建目录')
  await s.turn(before + '新稿')
  expect(s.read()).toBe(before + 'password=［已打码］')
})

it.each([after, blank, before.replace('汇报', '沟通'), '', before.replace('### 东西在哪', '')])('测-03 被拦整轮退回，可丢弃、再次出卡、采用 %#', async body => {
  const s = setup(before)
  await s.turn(body)
  expect(s.read()).toBe(before)
  expect(s.card()?.类型).toBe('改动')
  s.decide(false)
  expect(s.card()).toBeUndefined()
  await s.turn(body)
  s.decide(true)
  expect(s.read()).toBe(body)
  expect(s.card()).toBeUndefined()
})

it('测-05/06 同一员工覆盖旧卡，分身改动不被旧稿抹掉，下一句只同步变动行并请重改', async () => {
  const s = setup(before)
  const clone = relay.openClone('甲')
  await s.turn(after)
  const old = s.card()?.id
  await s.turn(blank)
  expect(s.card()?.id).toBeTruthy()
  expect(s.card()?.id).not.toBe(old)
  await s.turn(before + '- **位置**：仓库在山顶', '继续', clone)
  expect(s.starts.at(-1)).toContain(s.file)
  expect(s.starts.at(-1)).not.toContain('里面的东西由 Crewdeck 管，你不要改')
  expect(s.decide(true)).toContain('长期页刚被改过，已请它照最新的重改')
  expect(s.read()).toContain('仓库在山顶')
  await s.turn()
  expect(s.sent.at(-1)).toMatch(/长期页刚被改了：[\s\S]*仓库在山顶/)
  expect(s.sent.at(-1)!.split('长期页刚被改过')[0]).not.toContain('先说结论')
  expect(s.sent.at(-1)).toContain('重改')
  expect(s.sent.at(-1)).toContain('删掉：- **汇报**')
  await s.turn()
  expect(s.sent.at(-1)).not.toContain('仓库在山顶')
})

it.each([true, false])('测-07 首句不等整理，读足原文，处理后只跑一次 %s', async use => {
  const s = setup()
  const long = '旧文'.repeat(150) + '最后几个字'
  for (let i = 0; i < 21; i++) addMemory(s.dir, i ? '旧条目' + i : long)
  writeBrainSetting(s.dir, 'codex', { 模型: 'chosen' })
  let release!: () => void
  s.draft.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(before) }))
  const start = performance.now()
  await s.turn()
  console.log('首句到收轮（毫秒）', performance.now() - start)
  expect(s.starts[0]).toContain('旧条目20')
  expect(s.starts[0]).not.toContain('旧文')
  await vi.waitFor(() => expect(s.draft).toHaveBeenCalledTimes(1))
  expect(s.draft.mock.calls[0]![0]).toContain(long)
  expect(s.draft.mock.calls[0]![1].setting.模型).toBe('chosen')
  release()
  await vi.waitFor(() => expect(s.card()?.类型).toBe('过目'))
  await relay.shutdown()
  s.open()
  s.decide(use)
  await s.turn()
  expect(s.starts.at(-1)).toContain('长期要记的（你自己维护）')
  expect(s.starts.at(-1)).not.toContain('旧条目20')
  expect(s.read().trim()).toBe((use ? before : blank).trim())
  expect(s.draft).toHaveBeenCalledTimes(1)
})

it.each(['换大脑', '新开会话'] as const)('测-08 %s 带长期页全文，旧记忆不带', 原因 => {
  const s = setup(before)
  addMemory(s.dir, '旧文')
  const body = buildHandoff({ dir: s.dir, 名字: '甲', 到: 'codex', 原因 })
  expect(body).toContain(before.trim())
  expect(body).not.toContain('旧文')
})

it('测-04 本地 02:59 加的规矩在 03:00 起受保护，三节不受旧日期影响', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 19, 2, 59))
  const s = setup(blank)
  const extended = after.replace('委托\n', '委托\n- **汇报**：做完再说\n').replace('定下的\n','定下的\n- **汇报**：只说中文\n')
  await s.turn(before)
  await s.turn(extended)
  expect(s.read()).toBe(extended)
  vi.setSystemTime(new Date(2026, 11, 19, 3))
  await s.turn(after + '- **位置**：门口')
  expect(s.card()).toBeUndefined()
  await s.turn(before)
  expect(s.card()?.变化).toMatchObject([{ name: '汇报' }])
  expect(s.read()).toContain('门口')
})

it('测-07 整理失败本次继续用旧开场，重开再试，确认前后都不改旧底档', async () => {
  const s = setup()
  const memory = addMemory(s.dir, '只读的旧底档')
  const originals = () => ['MEMORY.md', memory.文件].map(file => fs.readFileSync(path.join(s.dir, '记忆', file), 'utf8'))
  const archive = originals()
  s.draft.mockResolvedValueOnce('缺了四节')
  await s.turn()
  await vi.waitFor(() => expect(s.draft).toHaveBeenCalledTimes(1))
  await s.turn()
  expect(s.card()).toBeUndefined()
  await relay.shutdown()
  s.open()
  await relay.prepare('甲')
  await vi.waitFor(() => expect(s.card()?.类型).toBe('过目'))
  s.decide(false)
  await s.turn()
  expect(s.read().trim()).toBe(blank.trim())
  expect(originals()).toEqual(archive)
  expect(s.draft).toHaveBeenCalledTimes(2)
})

it('测-07 在原会话点过目卡，下一句拿到整页和维护规则，下一轮不重复', async () => {
  const s = setup()
  addMemory(s.dir, '旧档')
  await s.turn()
  await vi.waitFor(() => expect(s.card()?.类型).toBe('过目'))
  s.decide(true)
  await s.turn()
  expect(s.sent.at(-1)).toContain('先说结论')
  expect(s.sent.at(-1)).toContain('长期要记的（你自己维护）')
  await s.turn()
  expect(s.sent.at(-1)).not.toContain('先说结论')
})

it('测-01 两个会话同时开轮，按收轮时磁盘最新的两版依次存档', async () => {
  const s = setup(before)
  const clone = relay.openClone('甲')
  await relay.send('甲', '本人先开始')
  await relay.send(clone, '分身同时开始')
  const a = before + '- **位置**：甲\n'
  fs.writeFileSync(s.file, a)
  s.ends.get('甲')!()
  fs.writeFileSync(s.file, a + '- **位置**：乙\n')
  s.ends.get(clone)!()
  expect(s.read()).toContain('乙')
  expect(fs.readdirSync(s.history).map(f => fs.readFileSync(path.join(s.history, f), 'utf8')).sort()).toEqual([before, a].sort())
})

it('测-03 卡片凭据过时不能接受替换后的新卡，文件改成链接也不跟写', async () => {
  const s = setup(before)
  await s.turn(after)
  const old = s.card()!.id
  await s.turn(blank)
  expect(() => relay.reviewPage('甲', old, true)).toThrow()
  const current = s.card()!.id
  const target = s.file + '.safe'
  fs.renameSync(s.file, target)
  fs.symlinkSync(target, s.file)
  expect(() => relay.reviewPage('甲', current, true)).toThrow()
  expect(fs.readFileSync(target, 'utf8')).toBe(before)
  fs.unlinkSync(s.file)
  fs.renameSync(target, s.file)
  s.decide(true)
  expect(s.read()).toBe(blank)
})

it('测-04/12 跨凌晨三点收轮的新条目，当天仍能改，次日重开后才受保护', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 19, 2, 59))
  const s = setup(blank)
  await relay.send('甲', '先说结论')
  vi.setSystemTime(new Date(2026, 11, 19, 3, 1))
  fs.writeFileSync(s.file, before)
  fs.utimesSync(s.file, new Date(), new Date())
  s.ends.get('甲')!()
  await s.turn(after)
  expect(s.read()).toBe(after)
  expect(s.card()).toBeUndefined()
  await relay.shutdown()
  vi.setSystemTime(new Date(2026, 11, 20, 4))
  s.open()
  await s.turn(before)
  expect(s.card()?.变化).toMatchObject([{ name: '汇报' }])
  s.decide(false)
  vi.setSystemTime(new Date(2026, 11, 21, 4))
  await s.turn(blank)
  expect(s.card()?.变化).toMatchObject([{ name: '汇报' }])
  expect(s.read()).toBe(after)
})

it('测-01 先后写完文件才一起收轮，磁盘留最新一版，两个改动前的版本都在历史里', async () => {
  const s = setup(before)
  const clone = relay.openClone('甲')
  await relay.send('甲', '本人开始')
  await relay.send(clone, '分身开始')
  const a = before + '- **位置**：甲\n'
  const b = before + '- **位置**：乙\n'
  fs.writeFileSync(s.file, a)
  s.steps.get('甲')!()
  fs.writeFileSync(s.file, b)
  s.steps.get(clone)!()
  s.ends.get('甲')!()
  s.ends.get(clone)!()
  expect(s.read()).toBe(b)
  expect(fs.readdirSync(s.history).map(f => fs.readFileSync(path.join(s.history, f), 'utf8')).sort()).toEqual([before, a].sort())
})

it('测-04 凌晨三点前写完，三点以后收轮，刚写的规矩也已经受保护', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 19, 2, 59))
  const s = setup(blank)
  await relay.send('甲', '先说结论')
  fs.writeFileSync(s.file, before)
  fs.utimesSync(s.file, new Date(), new Date())
  vi.setSystemTime(new Date(2026, 11, 19, 3, 1))
  s.ends.get('甲')!()
  await s.turn(after)
  expect(s.read()).toBe(before)
  expect(s.card()?.变化).toMatchObject([{ name: '汇报' }])
})

it('测-06 移动同一句到另一节，另一个会话也拿到变动', async () => {
  const s = setup(blank + '- **入口**：办公室\n')
  await s.turn()
  const clone = relay.openClone('甲')
  await s.turn(blank.replace('委托\n', '委托\n- **入口**：办公室\n'), '改一下', clone)
  await s.turn()
  expect(s.sent.at(-1)).toContain('还生效的委托')
  expect(s.sent.at(-1)).toContain('办公室')
  expect(s.sent.at(-1)).not.toContain('老板的规矩和偏好')
})

it.each([false, true])('测-07 第三方模型先核对程序版本，准备中换掉选择则不送出旧记忆 %s', async change => {
  const place = tempPlace()
  const dir = writeEmployee(place.root, '甲', goodConfig({ 主脑: 'claude', 工作目录: '{根}/项目' }))
  addMemory(dir, '待整理的资料')
  acceptGuard(place, '甲')
  const chosen = 'deepseek/deepseek-flash'
  writeBrainSetting(dir, 'claude', { 模型: chosen })
  const close = vi.fn()
  let versionKnown = false
  const draft = vi.fn<NonNullable<Brain['draftHandoff']>>(async () => versionKnown ? before : undefined)
  const pages = new FirstPages(place.state, (_, id) => ({
    id, close, draftHandoff: draft, onEvent() {}, answer() {}, async interrupt() {},
    async open() {
      versionKnown = true
      if (change) writeBrainSetting(dir, 'claude', { 模型: 'sonnet' })
      return { 脑: id, 程序: 'fake', 版本: 'test', 登录: '已登录', 计费: '不知道' }
    },
    async start() { throw new Error() },
    async send() { throw new Error() }
  }), () => {}, { record() {}, forget() {} })
  pages.schedule(listEmployees(place)[0]!, dir)
  await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1))
  if (change) expect(draft).not.toHaveBeenCalled()
  else {
    expect(draft.mock.calls[0]![1].setting.模型).toBe(chosen)
    expect(service.detail(place, '甲').长期页?.卡?.类型).toBe('过目')
  }
})

it.each(['dsh', 'agy'] as const)('测-07 %s 独立整理用自己的模型，下架就停，回收用过的会话', async kind => {
  const place = tempPlace()
  const dir = writeEmployee(place.root, '甲', goodConfig({ 主脑: kind, 能换成: ['codex'], 工作目录: '{根}/项目' }))
  addMemory(dir, '独立整理资料')
  acceptGuard(place, '甲')
  writeBrainSetting(dir, kind, { 模型: 'chosen' })
  let event!: (e: BrainEvent) => void
  const close = vi.fn()
  const send = vi.fn(async () => {
    event({ t: 'say', itemId: '1', text: before })
    event({ t: 'turn-end', turnId: '1', 状态: '完成' })
    return { turnId: '1' }
  })
  const picks: string[] = []
  const pages = new FirstPages(place.state, (_, id) => ({
    id, close, send, onEvent(f) { event = f }, answer() {}, async interrupt() {},
    async open() { return { 脑: id, 程序: 'fake', 版本: 'test', 登录: '已登录', 计费: '不知道' } },
    async start() { return { resumed: false } },
    setTurnSettings(pick) {
      picks.push(id + '/' + pick.模型)
      if (kind === 'agy') event({ t: 'delisted', 模型: pick.模型 })
    }
  }), () => {}, { record() {}, forget() {} })
  pages.schedule(listEmployees(place)[0]!, dir)
  await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1))
  expect(picks).toEqual([kind + '/chosen'])
  expect(send).toHaveBeenCalledTimes(kind === 'agy' ? 0 : 1)
  expect(service.detail(place, '甲').长期页?.卡?.类型).toBe(kind === 'agy' ? undefined : '过目')
})

it.each(['旧档待过目', '不许记录', '普通轮'])('整-12 测-02/07 只回复「记住」不出保存回执，保留原话 · %s', async mode => {
  const old = mode === '旧档待过目'
  const s = setup(old ? undefined : before)
  if (old) addMemory(s.dir, '历史记录')
  await relay.send('甲', mode)
  const words = '记住：以后发版前先对账'
  s.replies.get('甲')!(words)
  s.ends.get('甲')!()
  if (old) await vi.waitFor(() => expect(s.card()?.类型).toBe('过目'))
  const entries = readLog(s.dir).entries
  expect(entries.some(e => e.类 === '员工' && e.内容 === words)).toBe(true)
  if (old) {
    expect(fs.existsSync(s.file)).toBe(false)
    expect(fs.readFileSync(path.join(s.dir, '记忆/MEMORY.md'), 'utf8')).toContain('先对账')
  } else expect(s.read()).toBe(before)
  expect(entries.filter(e => e.类 === '记住')).toEqual([])
})

it('测-03/07 第一版确认当天保护原有短名字，新增的规矩仍能自由改删', async () => {
  const s = setup()
  addMemory(s.dir, '历史规矩')
  const first = before.replace('### 项目', '- **发版**：每次问老板\n### 项目')
  s.draft.mockResolvedValueOnce(first)
  await s.turn()
  await vi.waitFor(() => expect(s.card()?.类型).toBe('过目'))
  relay.reviewPage('甲', s.card()!.id, true)
  await relay.shutdown()
  s.open()
  for (const body of [first.replace('先说结论', '先说细节'), first.replace('汇报', '沟通'), blank]) {
    await s.turn(body)
    expect(s.read()).toBe(first)
    expect(s.card()?.变化.map(c => c.name)).toEqual(body === blank ? ['汇报', '发版'] : ['汇报'])
    s.decide(false)
  }
  await s.turn(first.replace('偏好\n', '偏好\n- **新条**：当天新增\n'))
  await s.turn(first)
  expect(s.card()).toBeUndefined()
  expect(s.read()).toBe(first)
})

it.each([false, true])('测-05 原分身优先收到批准的改动，关闭时本人接手，重启后只送一次 · 关闭 %s', async closed => {
  const s = setup(before)
  const author = relay.openClone('甲')
  const other = relay.openClone('甲')
  await s.turn(after + '- **项目入口**：新楼\n', '改规矩', author)
  const latest = before + '- **仓库**：山顶\n'
  await s.turn(latest, '补位置', other)
  expect(relay.reviewPage('甲', s.card()!.id, true)).toContain('已请它照最新的重改')
  if (closed) await relay.closeClone(author, 'now')
  await relay.shutdown()
  s.open()
  if (!closed) {
    await s.turn()
    expect(s.sent.at(-1)).not.toContain('重改')
  }
  const recipient = closed ? '甲' : author
  await s.turn(undefined, '继续', recipient)
  expect(s.sent.at(-1)).toContain('重改')
  expect(s.sent.at(-1)).toContain('汇报')
  expect(s.sent.at(-1)).toContain('先说细节')
  expect(s.sent.at(-1)).toContain('新楼')
  expect(s.read()).toBe(latest)
  await s.turn(undefined, '继续', recipient)
  expect(s.sent.at(-1)).not.toContain('重改')
})

it('测-05 本人换会话仍知道获批的是删哪条，保留其他会话更新', async () => {
  const s = setup(before)
  await s.turn(blank)
  await s.turn(before + '- **地址**：新址', '补地址', relay.openClone('甲'))
  s.decide(true)
  await relay.shutdown()
  s.open()
  await s.turn()
  expect(s.sent.at(-1)).toMatch(/删[^\n]*汇报/)
  expect(s.read()).toContain('新址')
})

it('测-07 一条旧文缺失用索引摘要，其余仍取全文，底档不补写', async () => {
  const s = setup()
  const missing = addMemory(s.dir, '发版前先对账')
  const full = '第二条'.repeat(100) + '最后一句'
  addMemory(s.dir, full)
  const file = path.join(s.dir, '记忆', missing.文件)
  fs.unlinkSync(file)
  await s.turn()
  await vi.waitFor(() => expect(s.card()?.类型).toBe('过目'))
  expect(s.draft.mock.calls[0]![0]).toContain('发版前先对账')
  expect(s.draft.mock.calls[0]![0]).toContain(full)
  expect(fs.existsSync(file)).toBe(false)
})

it('测-05 两次冲突各有接收者，限用轮不取走重改提醒', async () => {
  const s = setup(before)
  const a = relay.openClone('甲')
  const b = relay.openClone('甲')
  let latest = before
  for (const [author, change] of [[a, '先列日期'], [b, '仅列标题']] as const) {
    await s.turn(latest.replace('先说结论', change), '改写', author)
    latest += '- **入口**：' + change.length + '\n'
    await s.turn(latest)
    expect(s.decide(true)).toContain('重改')
  }
  await s.turn(undefined, '此轮不许记录', a)
  expect(s.sent.at(-1)).not.toContain('重改')
  for (const [author, yes, no] of [[b, '仅列标题', '先列日期'], [a, '先列日期', '仅列标题']] as const) {
    await s.turn(undefined, '继续', author)
    expect(s.sent.at(-1)).toContain(yes)
    expect(s.sent.at(-1)).not.toContain(no)
  }
  expect(s.read()).toBe(latest)
})

it('测-07 旧文是链接时不能当作文件缺失绕过原有检查', async () => {
  const s = setup()
  const item = addMemory(s.dir, '索引摘要')
  const file = path.join(s.dir, '记忆', item.文件)
  fs.unlinkSync(file)
  fs.symlinkSync(path.join(s.dir, '我是谁.md'), file)
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    await s.turn()
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith(expect.stringContaining('第一版长期页没整理好')))
    expect(s.draft).not.toHaveBeenCalled()
    expect(s.card()).toBeUndefined()
    expect(fs.lstatSync(file).isSymbolicLink()).toBe(true)
  } finally { log.mockRestore() }
})

it.each(['老规矩', '缺标题', '删文件', '普通更新', '不许记录', '后来说不许记录'])('测-01/02/03 轮中强退，先核对再给面板和分身看 · %s', async mode => {
  const s = setup(before)
  const clone = relay.openClone('甲')
  const free = mode === '普通更新'
  const limited = mode.includes('不许记录')
  const next = limited ? before + '- **计划**：不该留下\n'
    : free ? before + '- **位置**：新库房\n' : mode === '缺标题' ? before.replace('### 东西在哪', '') : after
  await relay.send('甲', mode === '不许记录' ? '这事不许记录' : '开始')
  expect(s.backups()).toEqual([])
  if (mode === '删文件') fs.unlinkSync(s.file)
  else fs.writeFileSync(s.file, next)
  if (mode === '后来说不许记录') s.replies.get('甲')!('这事不许记录')
  const view = await s.reopen()
  expect(view()?.全文).toBe(free ? next : before)
  expect(s.read()).toBe(free ? next : before)
  expect(s.backups()).toEqual([before])
  if (free || limited) expect(view()?.卡).toBeUndefined()
  else {
    expect(view()?.卡?.类型).toBe('改动')
    expect(view()?.卡?.全文).toBe(mode === '删文件' ? '' : next)
  }
  await s.turn(undefined, '继续', clone)
  expect(s.starts.at(-1)).toContain(free ? '新库房' : '先说结论')
  expect(s.starts.at(-1) + s.sent.at(-1)!).not.toMatch(/不该留下|先说细节/)
  const cardId = view()?.卡?.id
  await relay.shutdown()
  const again = await s.reopen()
  expect(again()?.卡?.id).toBe(cardId)
  expect(s.backups()).toEqual([before])
})

it('测-02 轮中强退，跳过启动流程先发话也不能把限用内容交给新分身', async () => {
  const s = setup(before)
  const clone = relay.openClone('甲')
  await relay.send('甲', '不许记录')
  fs.writeFileSync(s.file, before + '保密演练正文')
  await s.reopen(false)
  await s.turn(undefined, '第一句', clone)
  expect(s.starts.at(-1)).not.toContain('保密演练正文')
  expect(s.read()).toBe(before)
})

it('测-01 并行时一轮正常完成，另一轮强退，以最后一次通过的版本为准', async () => {
  const s = setup(before)
  const clone = relay.openClone('甲')
  await relay.send('甲', '甲开始')
  await relay.send(clone, '乙开始')
  const accepted = before + '- **地址**：新地方\n'
  fs.writeFileSync(s.file, accepted)
  s.ends.get('甲')!()
  fs.writeFileSync(s.file, accepted.replace('先说结论', '先说细节'))
  const view = await s.reopen()
  expect(view()?.全文).toBe(accepted)
  expect(view()?.卡?.变化[0]?.name).toBe('汇报')
  expect(s.backups().sort()).toEqual([before, accepted].sort())
})

it('测-01 无改动强退不造历史，再次强退时仍能回收', async () => {
  const s = setup(before)
  await relay.send('甲', '普通一轮')
  await s.reopen()
  expect(s.backups()).toEqual([])
  for (let i = 0; i < 2; i++) {
    await relay.send('甲', '开始')
    fs.writeFileSync(s.file, after)
    const view = await s.reopen()
    expect(view()?.全文).toBe(before)
    relay.reviewPage('甲', view()!.卡!.id, false)
    await s.turn()
    expect(s.backups()).toHaveLength(i + 1)
  }
})

it.each(['', '{"day":', '{}', 'null', '{"protected":42}'])('测-03 核对记录损坏留底重建，丢弃旧卡，保守保护并恢复正常改页 · %#', async bad => {
  const s = setup(before)
  await s.turn(after)
  expect(s.card()?.类型).toBe('改动')
  const latest = before.replace('偏好\n', '偏好\n- **新规**：新加\n')
  await s.turn(latest)
  const file = s.review()
  fs.writeFileSync(file, bad)
  const view = service.detail(s.place, '甲').长期页
  expect(view?.全文).toBe(latest)
  expect(view?.卡).toBeUndefined()
  expect(view?.重建提示).toContain('已重建')
  const copies = fs.readdirSync(path.dirname(file)).filter(name => name.endsWith('.bad'))
  expect(copies).toHaveLength(1)
  expect(fs.readFileSync(path.join(path.dirname(file), copies[0]!), 'utf8')).toBe(bad)
  const publicPage = latest + '- **位置**：新库房\n'
  await s.turn(publicPage)
  expect(s.read()).toBe(publicPage)
  await s.turn(before)
  expect(s.read()).toBe(publicPage)
  expect(s.card()?.变化[0]?.name).toBe('新规')
})

it('测-07 核对记录损坏，旧员工重开重新排首次整理，提示保留', async () => {
  const s = setup()
  addMemory(s.dir, '老规矩')
  await s.turn()
  await vi.waitFor(() => expect(s.card()?.类型).toBe('过目'))
  await relay.shutdown()
  fs.writeFileSync(s.review(), '')
  const view = await s.reopen()
  await relay.prepare('甲')
  await vi.waitFor(() => expect(view()?.卡?.类型).toBe('过目'))
  expect(s.draft).toHaveBeenCalledTimes(2)
  expect(view()?.重建提示).toContain('已重建')
})

it('测-01 强退发生在备份之后，重复补核只留一份原件', async () => {
  const s = setup(before)
  await relay.send('甲', '开始')
  const pending = s.review() + '.pending'
  const record = fs.readFileSync(pending)
  const next = before + '新位置\n'
  fs.writeFileSync(s.file, next)
  s.ends.get('甲')!()
  fs.writeFileSync(pending, record)
  const view = await s.reopen()
  expect(view()?.全文).toBe(next)
  expect(s.backups()).toEqual([before])
  expect(fs.existsSync(pending)).toBe(false)
})

it('测-01 并行一轮退回，另一轮再改后强退，两次改动各有一份历史', async () => {
  const s = setup(before)
  const clone = relay.openClone('甲')
  await relay.send('甲', '开始')
  await relay.send(clone, '开始')
  fs.writeFileSync(s.file, after)
  s.ends.get('甲')!()
  expect(s.read()).toBe(before)
  const next = before + '新位置\n'
  fs.writeFileSync(s.file, next)
  const view = await s.reopen()
  expect(view()?.全文).toBe(next)
  expect(s.backups()).toEqual([before, before])
})

it.each([true, false])('测-02/03 核对记录损坏又强退，按原件补核，流式限用为 %s', async limited => {
  const s = setup(before)
  await relay.send('甲', '开始')
  fs.writeFileSync(s.file, after)
  if (limited) {
    s.fragments.get('甲')!('这事不许')
    s.fragments.get('甲')!('记录')
  }
  fs.writeFileSync(s.review(), '')
  const view = await s.reopen()
  expect(view()?.全文).toBe(before)
  expect(view()?.重建提示).toContain('已重建')
  expect(view()?.卡?.类型).toBe(limited ? undefined : '改动')
  expect(s.backups()).toEqual([before])
})

it('测-02 并行分身先结束时，本人流式限用内容不能趁机生效，强退后也不能', async () => {
  const s = setup(before)
  const clone = relay.openClone('甲')
  await relay.send('甲', '开始')
  await relay.send(clone, '开始')
  fs.writeFileSync(s.file, before + '不可公开\n')
  s.fragments.get('甲')!('不许记录')
  s.ends.get(clone)!()
  expect(s.read()).toBe(before)
  fs.writeFileSync(s.file, before + '也不可公开\n')
  const view = await s.reopen()
  expect(view()?.全文).toBe(before)
  expect(s.backups()).toEqual([before, before])
})

it('测-03 核对记录损坏，重建过程中写失败仍有原件，下次打开可自救', async () => {
  const s = setup(before)
  await s.turn()
  const file = s.review()
  fs.writeFileSync(file, '{"day":')
  const sync = vi.spyOn(fs, 'fsyncSync').mockImplementation(() => { throw new Error('模拟写失败') })
  try {
    expect(service.detail(s.place, '甲').长期页?.读失败).toBe(true)
    expect(fs.readFileSync(file, 'utf8')).toBe('{"day":')
    expect(s.read()).toBe(before)
  } finally { sync.mockRestore() }
  expect(service.detail(s.place, '甲').长期页?.重建提示).toContain('已重建')
  await s.turn(after)
  expect(s.read()).toBe(before)
  expect(s.card()?.类型).toBe('改动')
})

it('整-01/02/03/04/12 同次重试读入新增规矩，限用不留，重试互斥，采用后停止写旧档', async () => {
  const s = setup()
  addMemory(s.dir, '原文')
  const view = () => service.detail(s.place, '甲').长期页!
  const say = async (text: string, request = '好') => {
    await relay.send('甲', request)
    s.replies.get('甲')!('记住：' + text)
    s.ends.get('甲')!()
  }
  let fail!: () => void
  s.draft.mockImplementationOnce(() => new Promise(resolve => { fail = () => resolve(before.replace('### 东西在哪', '')) }))
  await say('整理中的约定')
  await vi.waitFor(() => expect(s.draft).toHaveBeenCalledOnce())
  expect(s.starts[0]).toContain('记住：')
  expect(s.draft.mock.calls[0]![1].firstPage?.timeout).toBe(1200000)
  expect(view().整理?.状态).toBe('在整理')
  fail()
  await vi.waitFor(() => expect(view().整理?.原因).toContain('缺「东西在哪」'))
  await say('失败后的约定')
  await say('演练限用', '不要记住这件事')
  expect(s.draft).toHaveBeenCalledOnce()
  relay.retryPage('甲')
  relay.retryPage('甲')
  await vi.waitFor(() => expect(s.card()?.类型).toBe('过目'))
  expect(s.draft).toHaveBeenCalledTimes(2)
  const prompt = s.draft.mock.calls[1]![0]
  expect(prompt).toContain('整理中的约定')
  expect(prompt).toContain('失败后的约定')
  expect(prompt).not.toContain('演练限用')
  await say('待看时的约定')
  s.decide(true)
  await say('用上后不再保存')
  const index = fs.readFileSync(path.join(s.dir, '记忆/MEMORY.md'), 'utf8')
  expect(index).toContain('待看时的约定')
  expect(index).not.toContain('用上后不再保存')
})

it('整-03/09/10 失败原因先打码再限长，下一次打开仍能重试', async () => {
  const s = setup()
  addMemory(s.dir, '原文')
  s.draft.mockRejectedValueOnce(new Error('password=' + 'x'.repeat(110) + ' ' + '慢'.repeat(120)))
  await s.turn()
  const view = () => service.detail(s.place, '甲').长期页!
  await vi.waitFor(() => expect(view().整理?.状态).toBe('没整理好'))
  const reason = view().整理!.原因!
  expect(reason).toContain('已打码')
  expect(reason).not.toContain('xxx')
  expect(Array.from(reason.split('「')[1]!.split('」')[0]!).length).toBeLessThanOrEqual(80)
  await relay.shutdown()
  s.open()
  await relay.prepare('甲')
  await vi.waitFor(() => expect(s.card()?.类型).toBe('过目'))
  expect(view().整理).toBeUndefined()
})

it('整-01 交接和日报原限时，隔离测试可缩短第一版，打包后忽略', () => {
  const req = { cwd: '.', setting: {} }
  vi.stubEnv('CREWDECK_FIRST_PAGE_MS', '300')
  try {
    expect(firstPageLimit(true, true)).toBe(1200000)
    expect(firstPageLimit(false, false)).toBe(1200000)
    expect(firstPageLimit(false, true)).toBe(300)
    expect(draftLimit(req)).toBe(85000)
    expect(draftLimit({ ...req, daily: { record() {}, current: () => true } })).toBe(300000)
    expect(draftLimit({ ...req, firstPage: { timeout: 1200000, record() {} } })).toBe(1200000)
  } finally { vi.unstubAllEnvs() }
})

it.each(['claude', 'codex', 'dsh', 'agy'] as const)('整-01/03/08 %s 大脑超时后关闭，迟到结果不盖掉失败原因', async kind => {
  const place = tempPlace()
  const dir = writeEmployee(place.root, '甲', goodConfig({ 主脑: kind, 工作目录: '{根}/项目' }))
  addMemory(dir, '旧条目')
  const close = vi.fn()
  let late!: () => void
  let event!: (e: BrainEvent) => void
  const pages = new FirstPages(place.state, (_, id) => ({
    id, close, onEvent(cb) { event = cb }, answer() {}, async interrupt() {},
    async open() { return { 脑: id, 程序: 'fake', 版本: 'test', 登录: '已登录', 计费: '不知道' } },
    async start() { return { resumed: false } },
    async send() {
      late = () => {
        event({ t: 'say', itemId: '1', text: before })
        event({ t: 'turn-end', turnId: '1', 状态: '完成' })
      }
      return { turnId: '1' }
    },
    draftHandoff: kind === 'codex' || kind === 'claude'
      ? () => new Promise(resolve => { late = () => resolve(before) }) : undefined
  }), () => {}, { record() {}, forget() {} })
  const states: boolean[] = []
  pages.changed = id => states.push(!!pages.activity(id))
  pages.timeout = 200
  pages.schedule(listEmployees(place)[0]!, dir)
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce(), { timeout: 3000 })
  late()
  await pages.shutdown()
  expect(states).toEqual([true, false])
  const view = service.detail(place, '甲').长期页
  expect(view?.整理?.原因).toContain('20 分钟没写完')
  expect(view?.卡).toBeUndefined()
})

it('整-03 Claude 的错误结果只给整理显示，交接仍然静默退回', async () => {
  const { state } = tempPlace()
  const error = path.join(state, '模拟错误')
  fs.writeFileSync(error, '使用上限，稍后再试。')
  const { env } = fakeEnv({ FAKE_PROVIDER_DRAFT_ERROR_FILE: error })
  const program = path.resolve(import.meta.dirname, '../fakes/fake-claude-provider.mjs')
  const req = { cwd: state, setting: {} }
  await expect(officialDraft('claude', program, env, '演练', req)).resolves.toBeUndefined()
  await expect(officialDraft('claude', program, env, '演练', {
    ...req, firstPage: { timeout: 1200000, record() {} }
  })).rejects.toThrow('使用上限，稍后再试。')
})

it('整-03/04 整理结果与失败记录均写不进时可在同次打开重试', async () => {
  const s = setup()
  addMemory(s.dir, '原档')
  let finish!: () => void
  s.draft.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(before) }))
  await s.turn()
  await vi.waitFor(() => expect(s.draft).toHaveBeenCalledOnce())
  const sync = vi.spyOn(fs, 'fsyncSync').mockImplementation(() => { throw new Error('模拟状态目录写失败') })
  try {
    finish()
    await vi.waitFor(() => expect(service.detail(s.place, '甲').长期页?.整理?.原因).toContain('写不进去'))
    expect(fs.existsSync(s.file)).toBe(false)
  } finally { sync.mockRestore() }
  relay.retryPage('甲')
  await vi.waitFor(() => expect(s.card()?.类型).toBe('过目'))
  expect(service.detail(s.place, '甲').长期页?.整理).toBeUndefined()
})

it.each([true, false])('整-12 RV-A 整理中和待看时新增原文，决定 %s 后持续带到归位，重启与分身共用', async use => {
  const s = setup()
  addMemory(s.dir, '快照里的老资料')
  let release!: () => void
  s.draft.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(before) }))
  await s.turn()
  await vi.waitFor(() => expect(s.draft).toHaveBeenCalledOnce())
  await relay.send('甲', '补充')
  s.replies.get('甲')!('记住：周报发给小王')
  s.ends.get('甲')!()
  release()
  await vi.waitFor(() => expect(s.card()?.原条数).toBe(1))
  await relay.send('甲', '再补充')
  s.replies.get('甲')!('记住：' + '长'.repeat(220) + '周五下班前发')
  s.ends.get('甲')!()
  s.decide(use)
  expect(s.read()).toBe(use ? before : blank)
  await s.turn()
  const heading = '整理之后又记下的 2 条，请归进长期页合适的节'
  expect(s.sent.at(-1)).toContain(heading)
  expect(s.sent.at(-1)).toContain('周报发给小王')
  expect(s.sent.at(-1)).toContain('周五下班前发')
  expect(s.sent.at(-1)).not.toContain('快照里的老资料')
  await s.reopen()
  const clone = relay.openClone('甲')
  await s.turn(undefined, '你好', clone)
  expect(s.starts.at(-1)).toContain(heading)
  expect(s.sent.at(-1)).not.toContain(heading)
  await s.turn(s.read() + '- **临时**：不留', '这事不许记录', clone)
  await s.turn(s.read() + '- **周报**：每周五发给小王', '归位', clone)
  expect(s.sent.at(-1)).toContain(heading)
  await s.turn()
  expect(s.sent.at(-1)).not.toContain('整理之后又记下的')
  expect(s.starts.at(-1)).not.toContain(heading)
})

it.each([true, false])('整-12 RV-B 决定 %s 时仍在回复，收轮后记住不丢、打码、迟到的新条目不被并行归位清掉', async use => {
  const s = setup()
  addMemory(s.dir, '原有条目')
  await s.turn()
  await vi.waitFor(() => expect(s.card()?.类型).toBe('过目'))
  const clone = relay.openClone('甲')
  await relay.send('甲', '补充')
  await relay.send(clone, '分身补充')
  s.replies.get('甲')!('记住：周报发给小李')
  s.decide(use)
  s.ends.get('甲')!()
  await relay.send('甲', '归位')
  expect(s.sent.at(-1)).toContain('周报发给小李')
  s.replies.get(clone)!('记住：项目演练 password=DemoOnly473')
  s.ends.get(clone)!()
  fs.writeFileSync(s.file, s.read() + '- **周报**：周报发给小李')
  s.ends.get('甲')!()
  expect(fs.readFileSync(s.review(), 'utf8')).not.toContain('DemoOnly473')
  await s.turn()
  expect(s.sent.at(-1)).toContain('整理之后又记下的 1 条')
  expect(s.sent.at(-1)).toContain('项目演练 password=［已打码］')
  expect(s.sent.at(-1)).not.toContain('周报发给小李')
  fs.appendFileSync(s.file, '\n- **项目**：项目演练 password=［已打码］')
  await s.turn()
  expect(s.sent.at(-1)).not.toContain('整理之后又记下的')
})

it.each(['模型', '大脑', '设置损坏'])('整-03/08 RV-C 整理中变更%s，半秒内中止旧调用，收起托盘，允许重试', async mode => {
  const s = setup()
  addMemory(s.dir, '原有条目')
  s.draft.mockImplementationOnce(() => new Promise(() => {}))
  await s.turn()
  await vi.waitFor(() => expect(s.draft).toHaveBeenCalledOnce())
  const signal = s.draft.mock.calls[0]![1].signal!
  expect(relay.firstPages.activity('甲')).toBeTruthy()
  if (mode === '模型') writeBrainSetting(s.dir, 'codex', { 模型: 'second' })
  else if (mode === '大脑') setCurrentBrain(s.place.state, s.dir, 'dsh')
  else fs.writeFileSync(path.join(s.dir, '大脑设置.json'), '{')
  await vi.waitFor(() => {
    expect(signal.aborted).toBe(true)
    expect(relay.firstPages.activity('甲')).toBeUndefined()
  }, { timeout: 500, interval: 20 })
  expect(service.detail(s.place, '甲').长期页?.整理?.原因).toBe(mode === '设置损坏' ? '大脑设置读不出来，请检查设置后重试。' : '大脑设置已更换，请重新整理。')
  if (mode === '设置损坏') fs.unlinkSync(path.join(s.dir, '大脑设置.json'))
  relay.retryPage('甲')
  await vi.waitFor(() => expect(s.card()?.类型).toBe('过目'))
})

it('整-03 RV-C 旧档正文读失败不冒充大脑报错，不带路径', async () => {
  const s = setup()
  const item = addMemory(s.dir, '演练条目')
  const file = path.join(s.dir, '记忆', item.文件)
  fs.unlinkSync(file)
  fs.mkdirSync(file)
  await s.turn()
  await vi.waitFor(() => expect(service.detail(s.place, '甲').长期页?.整理?.状态).toBe('没整理好'))
  expect(service.detail(s.place, '甲').长期页?.整理?.原因).toBe('旧记忆读不出来，请检查员工文件夹后重试。')
  expect(s.draft).not.toHaveBeenCalled()
})

it('整-03 RV-C 本机起草程序无法启动，原因不冒充大脑发话也不带路径', async () => {
  const s = setup()
  addMemory(s.dir, '旧档')
  s.draft.mockImplementationOnce((prompt, req) =>
    officialDraft('codex', path.join(s.place.state, '没有这个程序'), {}, prompt, req))
  await s.turn()
  await vi.waitFor(() => expect(service.detail(s.place, '甲').长期页?.整理?.状态).toBe('没整理好'))
  const reason = service.detail(s.place, '甲').长期页?.整理?.原因
  expect(reason).toContain('没能启动')
  expect(reason).not.toContain('说')
  expect(reason).not.toContain(s.place.state)
})

it('整-12 RV-A 待看时补记，状态写失败不切页，恢复后取齐两次补记，拒绝改页不清空', async () => {
  const s = setup()
  addMemory(s.dir, '原文')
  await s.turn()
  await vi.waitFor(() => expect(s.card()?.类型).toBe('过目'))
  addMemory(s.dir, '第一条新规矩')
  const sync = vi.spyOn(fs, 'fsyncSync').mockImplementationOnce(() => { throw new Error('模拟存储故障') })
  try { expect(() => s.decide(true)).toThrow('写不进去') } finally { sync.mockRestore() }
  expect(fs.existsSync(s.file)).toBe(false)
  expect(s.card()?.类型).toBe('过目')
  addMemory(s.dir, '第二条新规矩')
  s.decide(true)
  await s.turn(after)
  expect(s.card()?.类型).toBe('改动')
  s.decide(false)
  await s.turn()
  expect(s.sent.at(-1)).toContain('整理之后又记下的 2 条')
  expect(s.sent.at(-1)).toContain('第一条新规矩')
  expect(s.sent.at(-1)).toContain('第二条新规矩')
})

it('整-03 RV-C 本地第三方设置核对失败，未调用程序也不显示为大脑原话', async () => {
  const s = setup()
  addMemory(s.dir, '旧档')
  s.draft.mockImplementationOnce((prompt, req) =>
    officialDraft('claude', 'fake', {}, prompt, { ...req, setting: { 模型: 'deepseek/deepseek-flash' } }))
  await s.turn()
  await vi.waitFor(() => expect(service.detail(s.place, '甲').长期页?.整理?.状态).toBe('没整理好'))
  expect(service.detail(s.place, '甲').长期页?.整理?.原因).toBe('第三方大脑暂时无法使用，请检查接入设置后重试。')
})

it('整-12 RV-D 待看期间分身记入本人旧档，用新的后本人和分身下一句均收到待归位', async () => {
  const s = setup()
  addMemory(s.dir, '老资料')
  await s.turn()
  await vi.waitFor(() => expect(s.card()?.类型).toBe('过目'))
  const clone = relay.openClone('甲')
  await relay.send(clone, '再交代一件事')
  s.replies.get(clone)!('记住：分身周报发给小林')
  s.ends.get(clone)!()
  expect(listMemory(s.dir).at(-1)?.一句话).toBe('分身周报发给小林')
  expect(fs.readFileSync(path.join(s.dir, '记忆/MEMORY.md'), 'utf8')).toContain(' · ' + clone)
  expect(memoryAfter(s.dir, 1)).toEqual(['分身周报发给小林'])
  s.decide(true)
  for (const who of ['甲', clone]) {
    await s.turn(undefined, '继续', who)
    expect(s.sent.at(-1)).toContain('整理之后又记下的 1 条，请归进长期页合适的节\n- 分身周报发给小林')
  }
})
