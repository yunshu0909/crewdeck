import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ClaudeBrain } from '../../src/main/brains/claude'
import { CodexBrain } from '../../src/main/brains/codex'
import { DshBrain, dshPatch } from '../../src/main/brains/dsh'
import { addMemory } from '../../src/main/memory/store'
import type { BrainEvent } from '../../src/main/brains/types'
import { cachedLogin, forgetLogin, loginTicket, rememberLogin, setReady, WAIT_FILE, WaitLine, WaitStats } from '../../src/main/brains/wait'
import { noteCandidate, previewExternal, switchRoute } from '../../src/main/handoff/route'
import { BrainPids } from '../../src/main/brains/pids'
import { loadSession } from '../../src/main/brains/sessions'
import { doingLine as bodyLine } from '../../src/renderer/components/Timeline'
import { doingLine as sidebarLine } from '../../src/renderer/components/sidebarModel'
import { appendEntry, readLog } from '../../src/main/conversation/log'
import { acceptGuard } from '../../src/main/employees/guard'
import { Relay } from '../../src/main/relay'
import { routeStatus } from '../../src/renderer/components/BrainLine'
import type { EmployeeSummary, SwitchRoute, WaitView } from '../../src/shared/types'
import { FAKE_CODEX, fakeEnv, until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// #118 等大脑：新建会话的真实步骤、平时约几秒、预热和缓存、换大脑走哪条路。编号照定稿 R1～R11。

const FAKE_CLAUDE = fileURLToPath(new URL('../fakes/fake-claude.mjs', import.meta.url))
let relay: Relay | undefined
const brains: Array<{ close(): void }> = []
afterEach(async () => {
  await relay?.shutdown()
  relay = undefined
  for (const b of brains.splice(0)) b.close()
})

type Emitted = { t?: string; 等待?: WaitView; 在想?: boolean; 唤醒中?: boolean; 状态?: string; at?: number }

const FAKE_DSH = fileURLToPath(new URL('../fakes/fake-dsh.mjs', import.meta.url))

function office(brain: 'codex' | 'claude' | 'dsh', extra: Record<string, string> = {}, can: string[] = [], claude = FAKE_CLAUDE) {
  const place = tempPlace()
  const f = fakeEnv(extra)
  const creds = path.join(f.mark, '..', 'creds.yaml')
  fs.writeFileSync(creds, 'x')
  const patch = path.join(f.mark, '..', 'p.yml')
  fs.writeFileSync(patch, dshPatch(creds))
  const dsh = () => new DshBrain(FAKE_DSH, f.env, { home: path.join(f.mark, '..', 'h'), patch, credentials: creds })
  const dir = writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 主脑: brain, 能换成: can, 工作目录: '{根}/项目' }), '我是甲')
  acceptGuard(place, '甲')
  fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
  const emitted: Emitted[] = []
  const make = (_id: string, b: string) => b === 'claude' ? new ClaudeBrain(claude, f.env) : b === 'dsh' ? dsh() : new CodexBrain(FAKE_CODEX, f.env)
  relay = new Relay(place, make, (_who, e) => emitted.push({ ...(e as Emitted), at: Date.now() }))
  const statuses = () => emitted.filter((e) => e.t === 'status')
  const samples = () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(place.state, WAIT_FILE), 'utf8')) as { 新建?: Record<string, number[]>; 交接?: Record<string, number[]> }
    } catch {
      return undefined
    }
  }
  return { place, f, dir, emitted, statuses, samples, make }
}

describe('R3 / R9 平时约几秒', () => {
  it('不满 3 次用默认值，满了取最近 10 次中位数四舍五入，重启后还在', () => {
    const file = path.join(tempPlace().state, WAIT_FILE)
    const stats = new WaitStats(file)
    expect([stats.start('claude'), stats.start('codex'), stats.start('dsh'), stats.start('agy')]).toEqual([12, 6, 3, 7])
    expect([stats.handoff('claude'), stats.handoff('codex'), stats.handoff('dsh')]).toEqual([15, 18, 16])
    stats.addStart('claude', 9000)
    stats.addStart('claude', 14000)
    expect(stats.start('claude')).toBe(12)
    for (const ms of [11400, 11400, 99000, 1000, 11400, 11400, 12000, 9000, 13000, 14000]) stats.addStart('claude', ms)
    // 只留最近 10 次（9000、14000 和 99000 之前的两次被挤掉以外的都算）：中位数 11400 → 11
    expect(stats.start('claude')).toBe(11)
    expect(new WaitStats(file).start('claude')).toBe(11)
    expect((JSON.parse(fs.readFileSync(file, 'utf8')) as { 新建: { claude: number[] } }).新建.claude).toHaveLength(10)
    stats.addHandoff('codex', 20000)
    stats.addHandoff('codex', 21000)
    stats.addHandoff('codex', 22000)
    expect(stats.handoff('codex')).toBe(21)
    expect(stats.handoff('claude')).toBe(15)
  })

  it('样本文件坏了照默认值算，下一次照常记', () => {
    const file = path.join(tempPlace().state, WAIT_FILE)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '{坏的')
    const stats = new WaitStats(file)
    expect(stats.start('codex')).toBe(6)
    stats.addStart('codex', 5000)
    expect(new WaitStats(file).start('codex')).toBe(6)
  })
})

describe('R1 / R1a / R1b 等待行', () => {
  it('四家步骤名照 R1a；做完一步往后走，后一步做完前面的一并算完', () => {
    const names = (kind: 'claude' | 'codex' | 'dsh' | 'agy') => {
      const line = new WaitLine()
      line.begin(kind, undefined, false, 1000)
      return line.view(() => 9)!.步骤
    }
    expect(names('claude')).toEqual(['叫醒 Claude Code', '准备对话', '在想'])
    expect(names('codex')).toEqual(['叫醒 Codex', '检查登录', '在想'])
    expect(names('dsh')).toEqual(['叫醒 DeepSeek Harness', '准备对话', '在想'])
    expect(names('agy')).toEqual(['叫醒 Antigravity', '准备对话', '在想'])
    const line = new WaitLine()
    line.begin('codex', undefined, false, 1000)
    expect(line.view(() => 6)).toEqual({ 步骤: ['叫醒 Codex', '检查登录', '在想'], 到: 0, 起: 1000, 平时: 6, 开会话中: true })
    expect(line.thinking).toBe(false)
    expect(line.done('login')).toBe(true)
    expect(line.view(() => 6)!.到).toBe(2)
    expect(line.thinking).toBe(false) // Codex 的 thread/start 还没回来
    expect(line.opened()).toBe(true)
    expect(line.view(() => 6)!.开会话中).toBeUndefined()
    expect(line.thinking).toBe(true)
    expect(line.finish(7000)).toEqual({ kind: 'codex', ms: 6000 })
    expect(line.active).toBe(false)
  })

  it('预热、缓存做完的步骤不画；只剩在想时不画步骤，也不算冷启动样本', () => {
    const brain = {}
    setReady(brain, 'wake', true)
    const line = new WaitLine()
    line.begin('claude', brain, false)
    expect(line.view(() => 12)!.步骤).toEqual(['准备对话', '在想'])
    setReady(brain, 'session', true)
    line.begin('claude', brain, false)
    expect(line.view(() => 12)).toBeUndefined()
    expect(line.thinking).toBe(true)
    expect(line.finish()).toBeUndefined()
    // 预热的进程对不上被关掉重开：这一步真要做，补回来
    line.begin('claude', brain, false)
    expect(line.need('session')).toBe(true)
    expect(line.view(() => 12)!.步骤).toEqual(['准备对话', '在想'])
    rememberLogin('claude', FAKE_CLAUDE, { 版本: '2.1.999', 登录: 'claude.ai 订阅', 计费: '订阅' })
    line.begin('claude', undefined, false)
    expect(line.view(() => 12)!.步骤).toEqual(['准备对话', '在想'])
  })
})

describe('R6 查版本、查登录的 10 分钟记忆', () => {
  it('记 10 分钟，过时、清掉或程序换了就不算', () => {
    const now = Date.now()
    rememberLogin('codex', FAKE_CODEX, { 版本: '1', 登录: 'ChatGPT 订阅', 计费: '订阅' }, loginTicket('codex', FAKE_CODEX), now)
    expect(cachedLogin('codex', FAKE_CODEX, now + 9 * 60000)?.登录).toBe('ChatGPT 订阅')
    expect(cachedLogin('codex', '/别的/codex', now)).toBeUndefined()
    expect(cachedLogin('codex', FAKE_CODEX, now + 10 * 60000)).toBeUndefined()
    rememberLogin('codex', FAKE_CODEX, { 版本: '1', 登录: 'ChatGPT 订阅', 计费: '订阅' })
    forgetLogin('codex')
    expect(cachedLogin('codex')).toBeUndefined()
  })

  it('Claude 已登录才记；命中时不再起 --version 和 auth status', async () => {
    const f = fakeEnv()
    const first = new ClaudeBrain(FAKE_CLAUDE, f.env)
    brains.push(first)
    expect((await first.open()).登录).toContain('claude.ai')
    // 之后在终端退出了登录：10 分钟内新开的接头照记着的来，不再起子进程查
    const second = new ClaudeBrain(FAKE_CLAUDE, { ...f.env, FAKE_CLAUDE_LOGIN: 'none' })
    brains.push(second)
    expect((await second.open()).登录).toContain('claude.ai')
    forgetLogin()
    const third = new ClaudeBrain(FAKE_CLAUDE, { ...f.env, FAKE_CLAUDE_LOGIN: 'none' })
    brains.push(third)
    expect((await third.open()).登录).toBe('没登录')
    // 没登录不记
    const fourth = new ClaudeBrain(FAKE_CLAUDE, f.env)
    brains.push(fourth)
    expect((await fourth.open()).登录).toContain('claude.ai')
  })

  it('Codex 命中时仍做 initialize，只跳过查版本和 account/read', async () => {
    const flag = path.join(fakeEnv().mark, '没登录')
    const f = fakeEnv({ FAKE_CODEX_LOGGED_OUT_FILE: flag })
    const events: BrainEvent[] = []
    const first = new CodexBrain(FAKE_CODEX, f.env)
    brains.push(first)
    first.onEvent((e) => events.push(e))
    expect((await first.open()).登录).toContain('ChatGPT')
    expect(events).toContainEqual({ t: 'wake', 步: 'wake', 好: true })
    fs.writeFileSync(flag, '')
    const second = new CodexBrain(FAKE_CODEX, f.env)
    brains.push(second)
    const info = await second.open()
    expect(info.登录).toContain('ChatGPT')
    expect(info.可选模型?.length).toBeGreaterThan(0)
    forgetLogin('codex')
    const third = new CodexBrain(FAKE_CODEX, f.env)
    brains.push(third)
    expect((await third.open()).登录).toBe('没登录')
  })
})

describe('R6 出错就清掉', () => {
  it('起大脑没成：记着的登录清掉，下次重新查', async () => {
    const place = tempPlace()
    writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 主脑: 'codex', 能换成: [], 工作目录: '{根}/项目' }), '我是甲')
    acceptGuard(place, '甲')
    fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
    rememberLogin('codex', FAKE_CODEX, { 版本: '1', 登录: 'ChatGPT 订阅', 计费: '订阅' })
    relay = new Relay(place, () => new CodexBrain(path.join(place.root, '没有这个程序'), fakeEnv().env), () => undefined)
    await relay.send('甲', '你好').catch(() => undefined)
    await until(() => relay!.status('甲') === '空闲')
    expect(cachedLogin('codex')).toBeUndefined()
  })
})

describe('R1 / R2 / R3 新建会话时的等待行（带话层）', () => {
  it('Codex 冷启动：叫醒 Codex → 检查登录 → 在想，跟着真实事件打勾；见字后记一次冷启动样本', async () => {
    const { statuses, samples } = office('codex')
    await relay!.send('甲', '你好')
    await until(() => relay!.status('甲') === '空闲')
    const waits = statuses().map((e) => e.等待).filter((w): w is WaitView => !!w)
    expect(waits[0]).toMatchObject({ 步骤: ['叫醒 Codex', '检查登录', '在想'], 到: 0, 平时: 6 })
    expect(waits.map((w) => w.到)).toContain(2)
    // 叫醒在 initialize 回来时就打勾，早于检查登录
    expect(waits.map((w) => w.到)).toContain(1)
    expect(statuses().some((e) => e.在想 && e.状态 === '在干活')).toBe(true)
    expect(statuses().filter((e) => e.等待).every((e) => e.唤醒中 === true)).toBe(true)
    expect(samples()?.新建?.codex).toHaveLength(1)
  })

  it('点开员工时预热完：发第一句只剩在想，不画步骤、不记冷启动样本（R1b / R5）', async () => {
    const { statuses, samples } = office('codex')
    await relay!.prepare('甲')
    await relay!.send('甲', '你好')
    await until(() => relay!.status('甲') === '空闲')
    expect(statuses().some((e) => e.等待?.步骤.length)).toBe(false)
    expect(statuses().some((e) => e.在想 && e.状态 === '在干活')).toBe(true)
    expect(statuses().some((e) => e.唤醒中 && !e.等待?.开会话中 && e.状态 === '在干活')).toBe(false)
    expect(samples()?.新建?.codex).toBeUndefined()
  })

  it('Claude 点开员工时预热到 system/init，第一句直接用这个进程（R5、S2）', async () => {
    const { f, statuses } = office('claude', { FAKE_CLAUDE_EARLY_INIT: '1' })
    await relay!.prepare('甲')
    await until(() => f.read().some((l) => l.类 === '预热读设置'))
    expect(f.read().filter((l) => l.类 === '一轮')).toHaveLength(0)
    await new Promise((r) => setTimeout(r, 100))
    await relay!.send('甲', '你好')
    await until(() => relay!.status('甲') === '空闲')
    expect(f.read().filter((l) => l.类 === '起')).toHaveLength(1)
    expect(statuses().some((e) => e.等待)).toBe(false)
    expect(f.read().filter((l) => l.类 === '一轮').map((l) => l.内容)).toEqual(['你好'])
  })

  it('Claude 冷启动：叫醒 Claude Code → 准备对话（收到 system/init）→ 在想', async () => {
    const { statuses } = office('claude', { FAKE_CLAUDE_EARLY_INIT: '1' })
    await relay!.send('甲', '你好')
    await until(() => relay!.status('甲') === '空闲')
    const waits = statuses().map((e) => e.等待).filter((w): w is WaitView => !!w)
    expect(waits[0]).toMatchObject({ 步骤: ['叫醒 Claude Code', '准备对话', '在想'], 到: 0, 平时: 12 })
    expect(waits.map((w) => w.到)).toEqual(expect.arrayContaining([1, 2]))
  })
})

describe('R5 Claude 预热的进程', () => {
  it('说明或待交接变了：关掉预热的进程按新的重开，不拿旧的发', async () => {
    const f = fakeEnv({ FAKE_CLAUDE_EARLY_INIT: '1' })
    const brain = new ClaudeBrain(FAKE_CLAUDE, f.env)
    brains.push(brain)
    const events: BrainEvent[] = []
    brain.onEvent((e) => events.push(e))
    await brain.prewarm({ cwd: f.mark, instructions: '旧说明' })
    expect(events).toContainEqual({ t: 'wake', 步: 'session', 好: true })
    const warmPid = brain.pid
    expect(warmPid).toBeTruthy()
    await brain.start({ cwd: f.mark, instructions: '新说明' })
    expect(brain.pid).not.toBe(warmPid)
    await until(() => f.read().filter((l) => l.类 === '起').length >= 2)
    const starts = f.read().filter((l) => l.类 === '起').map((l) => (l.参数 as string[]).join(' '))
    expect(starts).toHaveLength(2)
    expect(starts[1]).toContain('新说明')
    expect(cachedLogin('claude')).toBeDefined()
    expect(events.filter((e) => e.t === 'wake' && !e.好)).toHaveLength(2)
  })

  it('对得上就直接用，不另起进程', async () => {
    const f = fakeEnv({ FAKE_CLAUDE_EARLY_INIT: '1' })
    const brain = new ClaudeBrain(FAKE_CLAUDE, f.env)
    brains.push(brain)
    await brain.prewarm({ cwd: f.mark, instructions: '说明', handoffIfNew: '交接' })
    const pid = brain.pid
    const s = await brain.start({ cwd: f.mark, instructions: '说明', handoffIfNew: '交接' })
    expect(brain.pid).toBe(pid)
    expect(s.resumed).toBe(false)
    expect(f.read().filter((l) => l.类 === '起')).toHaveLength(1)
    const events: BrainEvent[] = []
    brain.onEvent((e) => events.push(e))
    await brain.send('你好')
    await until(() => events.some((e) => e.t === 'turn-end'))
    expect(events.some((e) => e.t === 'say' && e.text.includes('你好'))).toBe(true)
  })
})

describe('R5 预热还没准备好时', () => {
  it('发第一句只等进程起来、不等 system/init，照样用这个进程', async () => {
    const f = fakeEnv({ FAKE_CLAUDE_EARLY_INIT: '1', FAKE_CLAUDE_INIT_DELAY: '4000' })
    const brain = new ClaudeBrain(FAKE_CLAUDE, f.env)
    brains.push(brain)
    await brain.open()
    const warming = brain.prewarm({ cwd: f.mark, instructions: '说明' })
    const t0 = Date.now()
    await brain.start({ cwd: f.mark, instructions: '说明' })
    expect(Date.now() - t0).toBeLessThan(2000)
    const pid = brain.pid
    expect(pid).toBeTruthy()
    await warming
    expect(brain.pid).toBe(pid)
    expect(f.read().filter((l) => l.类 === '起')).toHaveLength(1)
  })
})

describe('R8 / R9 换大脑走哪条路', () => {
  const typical = (k: string) => (k === 'claude' ? 15 : k === 'codex' ? 18 : 16)
  it('五条路的中间那步文字，只有补写是半路改名', () => {
    const at = (o: Partial<Parameters<typeof switchRoute>[0]>) => switchRoute({ from: 'claude', to: 'codex', short: false, old: false, recipient: false, turns: 30, ...o }, typical, 'handover', 1)
    expect(at({ old: true, recipient: true })).toMatchObject({ 路线: 1, 中间: 'Claude Code 写交接', 写: 'claude', 约: 15, 轮数: 30 })
    expect(at({ short: true, old: true })).toMatchObject({ 路线: 2, 中间: '直接带入对话' })
    expect(at({ from: 'codex', to: 'claude', old: true, recipient: true, fallback: true })).toMatchObject({ 路线: 3, 中间: 'Claude Code 补写交接', 写: 'claude', 约: 15 })
    expect(at({ from: 'dsh', recipient: true })).toMatchObject({ 路线: 4, 中间: 'Codex 写交接', 写: 'codex', 约: 18 })
    expect(at({ from: 'dsh', to: 'agy' })).toMatchObject({ 路线: 5, 中间: '整理交接摘要' })
  })

  it('右上角：每阶段从 0 计秒，满 5 秒加「已 N 秒 /」，「约 X 秒」一直留', () => {
    const route = (o: Partial<SwitchRoute>): SwitchRoute => ({ 阶段: 'handover', 路线: 1, 中间: '', 轮数: 30, 约: 15, 写: 'claude', 起: 0, ...o })
    expect(routeStatus('connecting', route({ 阶段: 'connecting' }), 4999)).toBe('检查登录 · 约 2～6 秒')
    expect(routeStatus('connecting', route({ 阶段: 'connecting' }), 6000)).toBe('检查登录 · 已 6 秒 / 约 2～6 秒')
    expect(routeStatus('handover', route({}), 3000)).toBe('30 轮对话 · 约 15 秒')
    expect(routeStatus('handover', route({}), 8200)).toBe('30 轮对话 · 已 8 秒 / 约 15 秒')
    expect(routeStatus('handover', route({ 路线: 3, 起: 10000 }), 12000)).toBe('改由 Claude Code 整理 · 约 15 秒')
    expect(routeStatus('handover', route({ 路线: 3, 起: 10000 }), 17000)).toBe('改由 Claude Code 整理 · 已 7 秒 / 约 15 秒')
    expect(routeStatus('handover', route({ 路线: 2, 约: undefined }), 9000)).toBe('对话很短，马上好')
    expect(routeStatus('handover', route({ 路线: 5, 约: undefined }), 9000)).toBe('马上好')
    expect(routeStatus('done', route({}), 9000)).toBe('')
  })

  it('旧会话没写成改由目标补写时报一声；写成的那份记下用时', async () => {
    const place = tempPlace()
    const dir = writeEmployee(place.root, '甲', goodConfig())
    for (let i = 0; i < 6; i++) appendEntry(dir, '你', `这一句比较长的原话 ${i} `.repeat(30))
    const { prepareSwitchHandoff } = await import('../../src/main/handoff/switch')
    const plan = prepareSwitchHandoff({ dir, root: place.root, 名字: '甲', 从: 'codex', 到: 'claude', 原因: '换大脑' })
    expect(plan.turns).toBe(6)
    expect(plan.simple).toBe(false)
    const valid = '## 手上的活\n交接事名\n\n## 最近委托和没定的事\n等确定\n\n## 最近几轮原话\n原话\n\n## 更多去哪看\n记录'
    const told: string[] = []
    await plan.compose(async () => '无效正文', async () => valid, { fallback: () => told.push('补写'), wrote: (who, ms) => told.push(`${who}:${ms >= 0}`) })
    expect(told).toEqual(['补写', 'target:true'])
  })

  it('点切换时就推走哪条路：短对话直接带入，连上后推交接阶段', async () => {
    const { dir } = office('codex', {}, ['claude'])
    appendEntry(dir, '你', '一句话')
    const routes: SwitchRoute[] = []
    await relay!.switchBrain('甲', 'claude', undefined, { controller: new AbortController(), handover: (r) => { if (r) routes.push(r) } })
    expect(routes.map((r) => [r.阶段, r.路线, r.中间])).toEqual([['connecting', 2, '直接带入对话'], ['handover', 2, '直接带入对话']])
    expect(routes[0]!.轮数).toBe(1)
  })

  it('长对话、旧 Codex 有原会话：中间那步写「Codex 写交接」，写成后记下 Codex 的用时', async () => {
    const valid = '## 手上的活\n交接事名\n\n## 最近委托和没定的事\n等确定\n\n## 最近几轮原话\n原话\n\n## 更多去哪看\n记录'
    const { samples } = office('codex', { FAKE_HANDOFF_BODY: valid, FAKE_CODEX_THREAD_ID: '0d2f1c3e-6a4b-4c5d-8e9f-a0b1c2d3e4f5' }, ['claude'])
    for (let i = 0; i < 4; i++) {
      await relay!.send('甲', `第 ${i} 件事，说得长一点 `.repeat(20))
      await until(() => relay!.status('甲') === '空闲')
    }
    const routes: SwitchRoute[] = []
    await relay!.switchBrain('甲', 'claude', undefined, { controller: new AbortController(), handover: (r) => { if (r) routes.push(r) } })
    expect(routes.map((r) => [r.阶段, r.路线, r.中间, r.写, r.约])).toEqual([
      ['connecting', 1, 'Codex 写交接', 'codex', 18],
      ['handover', 1, 'Codex 写交接', 'codex', 18]
    ])
    expect(routes[1]!.轮数).toBe(4)
    expect(samples()?.交接?.codex).toHaveLength(1)
  })

  it('旧 Codex 写不了：中间那步半路改名「Claude Code 补写交接」，右上角换成新大脑的约几秒（S7）', async () => {
    const { dir } = office('codex', {}, ['claude'])
    for (let i = 0; i < 4; i++) {
      await relay!.send('甲', `第 ${i} 件事，说得长一点 `.repeat(20))
      await until(() => relay!.status('甲') === '空闲')
    }
    // 假 Codex 的会话号不是正式格式：旧会话代写直接没成，转由新大脑补写
    const routes: SwitchRoute[] = []
    await relay!.switchBrain('甲', 'claude', undefined, { controller: new AbortController(), handover: (r) => { if (r) routes.push(r) } })
    expect(routes.map((r) => [r.阶段, r.路线, r.中间, r.写, r.约])).toEqual([
      ['connecting', 1, 'Codex 写交接', 'codex', 18],
      ['handover', 1, 'Codex 写交接', 'codex', 18],
      ['handover', 3, 'Claude Code 补写交接', 'claude', 15]
    ])
    expect(routes[2]!.起).toBeGreaterThanOrEqual(routes[1]!.起)
    expect(fs.existsSync(path.join(dir, '交接'))).toBe(true)
  })
})

// ———— 返修 1（审核-1 的 1-1～1-9）————

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const pidsOf = (state: string) => {
  try {
    return Object.values(JSON.parse(fs.readFileSync(path.join(state, '大脑进程.json'), 'utf8')) as Record<string, { pid: number }>).map((r) => r.pid)
  } catch {
    return []
  }
}

/** 只报 init、收到终止信号也不退的假 Claude（拒绝正常退出）。 */
function stubbornClaude(): string {
  const dir = fs.mkdtempSync(path.join(tempPlace().root, '..', 'stubborn-'))
  const file = path.join(dir, 'claude.mjs')
  fs.writeFileSync(file, `#!/usr/bin/env node\nif (!process.argv.includes('--version') && process.argv[2] !== 'auth') process.on('SIGTERM', () => undefined)\nawait import(${JSON.stringify(FAKE_CLAUDE)})\n`, { mode: 0o755 })
  return file
}

it('旧 Claude 正写交接时退出：写稿进程和不理终止信号的候选 Codex 都要收掉', async () => {
  const root = tempPlace().root
  const draft = path.join(root, '写稿进程')
  const pids = path.join(root, '会话进程')
  const cli = path.join(root, 'claude.mjs')
  fs.writeFileSync(cli, `#!/usr/bin/env node
import fs from 'node:fs'
if (process.argv.includes('json')) {
  fs.writeFileSync(${JSON.stringify(draft)}, String(process.pid))
  setInterval(() => {}, 1000)
} else await import(${JSON.stringify(FAKE_CLAUDE)})
`, { mode: 0o755 })
  const { dir, place } = office('claude', { FAKE_BRAIN_PIDS: pids, FAKE_CODEX_IGNORE_TERM: '1' }, ['codex'], cli)
  await relay!.send('甲', '请核对')
  await until(() => relay!.status('甲') === '空闲')
  for (let i = 0; i < 4; i++) appendEntry(dir, '你', `旧对话 ${i}`)
  const [old] = pidsOf(place.state)
  const switching = expect(relay!.switchBrain('甲', 'codex')).rejects.toThrow('正在关闭')
  await until(() => fs.existsSync(draft) && Number(fs.readFileSync(draft, 'utf8')) > 1)
  const writer = Number(fs.readFileSync(draft, 'utf8'))
  const sessions = fs.readdirSync(pids).map(Number)
  expect(sessions).toHaveLength(2)
  expect(sessions).toContain(old)
  expect([...sessions, writer].every(alive)).toBe(true)
  await relay!.shutdown()
  await switching
  await until(() => !alive(old!) && !alive(writer))
  const candidate = sessions.find(pid => pid !== old)!
  try {
    await expect.poll(() => alive(candidate), { timeout: 1000 }).toBe(false)
  } finally {
    if (alive(candidate)) process.kill(candidate, 'SIGKILL')
  }
  await until(() => pidsOf(place.state).length === 0)
  expect(loadSession(place.state, dir)?.脑).toBe('claude')
})

describe('1-1 预热进程起来就登记，换进程后旧进程追踪到确认退出', () => {
  it('预热进程一起来就记进进程表；对不上换新进程后，不理终止信号的旧进程也被收掉', async () => {
    const { place, f, dir } = office('claude', { FAKE_CLAUDE_EARLY_INIT: '1', FAKE_CLAUDE_INIT_DELAY: '3000' }, [], stubbornClaude())
    await relay!.prepare('甲')
    await until(() => f.read().some((l) => l.类 === '起'))
    // 预热还在等 system/init：进程号已经在进程表里（强退后下次启动能回收）
    await until(() => pidsOf(place.state).length === 1, 1500)
    const warm = pidsOf(place.state)[0]!
    expect(alive(warm)).toBe(true)
    addMemory(dir, '预热以后新记的一条') // 说明变了：发话时对不上，换新进程
    await relay!.send('甲', '你好')
    await until(() => f.read().filter((l) => l.类 === '起').length >= 2)
    // 旧进程不理终止信号：仍在追踪，直到确认退出
    await until(() => !alive(warm), 5000)
    await until(() => !pidsOf(place.state).includes(warm), 2000)
    expect(pidsOf(place.state).length).toBe(1)
  }, 20000)

  it('换进程后马上退出应用：不理终止信号的旧进程、新进程都不留下', async () => {
    const { place, f, dir } = office('claude', { FAKE_CLAUDE_EARLY_INIT: '1', FAKE_CLAUDE_INIT_DELAY: '3000' }, [], stubbornClaude())
    await relay!.prepare('甲')
    await until(() => pidsOf(place.state).length === 1, 3000)
    await until(() => f.read().some((l) => l.类 === '起')) // 旧进程已经装好「不理终止信号」
    const warm = pidsOf(place.state)[0]!
    addMemory(dir, '预热以后新记的一条')
    void relay!.send('甲', '你好').catch(() => undefined)
    await until(() => pidsOf(place.state).some((p) => p !== warm), 3000)
    const fresh = pidsOf(place.state).find((p) => p !== warm)!
    await relay!.shutdown()
    relay = undefined
    await until(() => !alive(warm) && !alive(fresh), 5000)
  }, 20000)
})

describe('1-2 / 1-9 用时样本读不出、结构不对', () => {
  it('已有文件暂时读不了：照默认值算、这次不写，原件逐字不变；恢复后接着追加', () => {
    const file = path.join(tempPlace().state, WAIT_FILE)
    const stats = new WaitStats(file)
    for (const ms of [20000, 21000, 22000]) stats.addHandoff('codex', ms)
    for (const ms of [9000, 10000, 11000]) stats.addStart('claude', ms)
    const before = fs.readFileSync(file, 'utf8')
    const real = fs.readFileSync
    const spy = vi.spyOn(fs, 'readFileSync').mockImplementation(((p: fs.PathOrFileDescriptor, o?: unknown) => {
      if (p === file) throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' })
      return real(p, o as never)
    }) as typeof fs.readFileSync)
    try {
      expect(stats.handoff('codex')).toBe(18)
      stats.addStart('codex', 8000)
    } finally {
      spy.mockRestore()
    }
    expect(fs.readFileSync(file, 'utf8')).toBe(before)
    stats.addStart('codex', 8000)
    const after = JSON.parse(fs.readFileSync(file, 'utf8')) as { 新建: Record<string, number[]>; 交接: Record<string, number[]> }
    expect(after.交接.codex).toEqual([20000, 21000, 22000])
    expect(after.新建.claude).toEqual([9000, 10000, 11000])
    expect(after.新建.codex).toEqual([8000])
  })

  it('能解析但结构不对：坏项回默认、别的有效记录保留，发话照常收尾', async () => {
    const { place } = office('codex')
    fs.mkdirSync(place.state, { recursive: true })
    const file = path.join(place.state, WAIT_FILE)
    fs.writeFileSync(file, JSON.stringify({ 新建: { codex: {}, claude: [9000, 'x', 10000, 11000] }, 交接: { claude: [15000, 16000, 17000] }, 别的: 1 }))
    const stats = new WaitStats(file)
    expect(stats.start('codex')).toBe(6)
    expect(stats.start('claude')).toBe(10)
    expect(stats.handoff('claude')).toBe(16)
    await relay!.send('甲', '第一句')
    await until(() => relay!.status('甲') === '空闲')
    await relay!.send('甲', '第二句')
    await until(() => relay!.status('甲') === '空闲')
    const after = JSON.parse(fs.readFileSync(file, 'utf8')) as { 新建: Record<string, unknown>; 交接: Record<string, number[]> }
    expect(after.交接.claude).toEqual([15000, 16000, 17000])
    expect(after.新建.codex).toHaveLength(1)

    fs.writeFileSync(file, JSON.stringify({ 新建: [], 交接: 'x' }))
    expect(new WaitStats(file).start('codex')).toBe(6)
    expect(new WaitStats(file).handoff('codex')).toBe(18)
  })
})

describe('1-3 失败出口清登录记忆；清掉时作废在途查询', () => {
  it('发话时接头直接拒绝（turn/start 报错）：记着的登录清掉', async () => {
    office('codex')
    await relay!.send('甲', '你好')
    await until(() => relay!.status('甲') === '空闲')
    expect(cachedLogin('codex')).toBeDefined()
    await relay!.send('甲', '通知接不上').catch(() => undefined)
    await until(() => relay!.status('甲') === '空闲')
    expect(cachedLogin('codex')).toBeUndefined()
  })

  it('大脑中途退出：记着的登录清掉', async () => {
    office('codex')
    await relay!.send('甲', '你好')
    await until(() => relay!.status('甲') === '空闲')
    expect(cachedLogin('codex')).toBeDefined()
    await relay!.send('甲', '退出').catch(() => undefined)
    await until(() => relay!.status('甲') === '空闲')
    expect(cachedLogin('codex')).toBeUndefined()
  })

  it('查登录途中点了重测：旧查询回来也不再写回记忆', async () => {
    const f = fakeEnv({ FAKE_CODEX_ACCOUNT_DELAY: '600' })
    const brain = new CodexBrain(FAKE_CODEX, f.env)
    brains.push(brain)
    // initialize 回来、正在查 account/read（拖 600 毫秒）时点了重测
    brain.onEvent((e) => { if (e.t === 'wake' && e.步 === 'wake') forgetLogin('codex') })
    expect((await brain.open()).登录).toContain('ChatGPT')
    expect(cachedLogin('codex')).toBeUndefined()
    const ticket = loginTicket('codex', FAKE_CODEX)
    forgetLogin()
    rememberLogin('codex', FAKE_CODEX, { 版本: '1', 登录: 'ChatGPT 订阅', 计费: '订阅' }, ticket)
    expect(cachedLogin('codex')).toBeUndefined()
  })
})

describe('1-4 登录记忆和换版检查共用完整程序指纹', () => {
  it('入口不变、ChatGPT 应用包里的 Codex 换了：记着的版本作废；查询途中换了也不写回', () => {
    const root = fs.mkdtempSync(path.join(tempPlace().root, '..', 'codex-app-'))
    const bin = path.join(root, 'Codex.app', 'Contents', 'Resources')
    const inner = path.join(root, 'Codex.app', 'Contents', 'CodexCLI.app', 'Contents', 'MacOS', 'codex')
    fs.mkdirSync(bin, { recursive: true })
    fs.mkdirSync(path.dirname(inner), { recursive: true })
    const entry = path.join(bin, 'codex')
    fs.writeFileSync(entry, '#!/bin/sh\n')
    fs.writeFileSync(inner, 'v1')
    const later = (n: number) => new Date(Date.now() + n * 60000)
    rememberLogin('codex', entry, { 版本: '0.1.0', 登录: 'ChatGPT 订阅', 计费: '订阅' }, loginTicket('codex', entry))
    expect(cachedLogin('codex', entry)?.版本).toBe('0.1.0')
    fs.utimesSync(inner, later(1), later(1))
    expect(cachedLogin('codex', entry)).toBeUndefined()
    const ticket = loginTicket('codex', entry)
    fs.utimesSync(inner, later(2), later(2))
    rememberLogin('codex', entry, { 版本: '0.2.0', 登录: 'ChatGPT 订阅', 计费: '订阅' }, ticket)
    expect(cachedLogin('codex', entry)).toBeUndefined()
  })
})

describe('1-5 可续的官方旧会话也预热（接回）', () => {
  it.each(['立即发', '稍后发'])('重开后选中聊过的员工，%s 沿用预热进程和原会话', async mode => {
    const sessions = path.join(fs.mkdtempSync(path.join(tempPlace().root, '..', 'sessions-')), 's')
    const first = office('claude', { FAKE_CLAUDE_EARLY_INIT: '1', FAKE_CLAUDE_SESSIONS: sessions })
    await relay!.send('甲', '第一句')
    await until(() => relay!.status('甲') === '空闲')
    await relay!.shutdown()
    relay = new Relay(first.place, first.make, () => undefined)
    await relay.prepare('甲')
    if (mode === '稍后发') await until(() => first.f.read().some((l) => l.类 === '预热读设置'))
    await relay.send('甲', '第二句')
    await until(() => relay!.status('甲') === '空闲')
    const starts = () => first.f.read().filter((l) => l.类 === '起').map((l) => (l.参数 as string[]).join(' '))
    expect(starts()[1]).toContain('--resume')
    expect(new Set(first.f.read().filter(l => l.类 === '一轮').map(l => l.会话)).size).toBe(1)
    expect(starts()).toHaveLength(2)
    expect(first.f.read().filter((l) => l.类 === '一轮').map((l) => l.内容)).toEqual(['第一句', '第二句'])
  })
})

describe('1-5 预热时确认接不上原会话', () => {
  it.each(['立即发', '稍后发', '登录变化', '必须接回', '写入后才报缺失'] as const)('%s：只在确定缺失且允许新开时带交接送一次', async (mode) => {
    const sessions = path.join(fs.mkdtempSync(path.join(tempPlace().root, '..', 'sessions-')), 's')
    const first = office('claude', { FAKE_CLAUDE_EARLY_INIT: '1', FAKE_CLAUDE_SESSIONS: sessions })
    await relay!.send('甲', '第一句')
    await until(() => relay!.status('甲') === '空闲')
    const previous = loadSession(first.place.state, first.dir)!.会话
    await relay!.shutdown()
    fs.rmSync(sessions, { recursive: true, force: true }) // 原会话在 Claude 那边没了
    if (mode === '写入后才报缺失') {
      first.f.env.FAKE_CLAUDE_EARLY_INIT = ''
      first.f.env.FAKE_CLAUDE_SLOW_MISSING = '1'
    }
    relay = new Relay(first.place, first.make, () => undefined)
    await relay.prepare('甲')
    if (mode === '稍后发' || mode === '登录变化') {
      await until(() => first.f.read().filter((l) => l.类 === '起').length === 2)
      await until(() => !pidsOf(first.place.state).length)
    }
    if (mode === '登录变化') {
      first.f.env.FAKE_CLAUDE_LOGIN = 'none'
      expect((await relay.prepare('甲'))?.登录).toBe('没登录')
      first.f.env.FAKE_CLAUDE_LOGIN = 'claude.ai'
    }
    if (mode === '必须接回') {
      await expect(relay.send('甲', '答复', undefined, undefined, { 要求会话: previous })).rejects.toThrow(/接不上/)
      expect(first.f.read().filter(l => l.类 === '起')).toHaveLength(2)
      expect(first.f.read().filter(l => l.类 === '一轮')).toHaveLength(1)
      expect(loadSession(first.place.state, first.dir)?.会话).toBe(previous)
      first.f.env.FAKE_CLAUDE_LOGIN = 'none'
      expect((await relay.prepare('甲'))?.登录).toBe('没登录')
      return
    }
    const result = await relay.submit('甲', '第二句')
    expect(result).toHaveProperty('已送')
    await until(() => relay!.status('甲') === '空闲')
    const starts = first.f.read().filter((l) => l.类 === '起').map((l) => (l.参数 as string[]).join(' '))
    expect(readLog(first.dir).entries.filter(e => e.类 === '你' && e.内容 === '第二句')).toHaveLength(1)
    if (mode === '写入后才报缺失') {
      expect(starts).toHaveLength(2)
      expect(first.f.read().filter(l => l.类 === '一轮' && l.内容 === '第二句')).toHaveLength(1)
      expect(loadSession(first.place.state, first.dir)?.已失效).toBe(true)
      return
    }
    expect(first.f.read().filter(l => l.类 === '一轮').at(-1)?.说明).toContain('第一句')
    expect(readLog(first.dir).entries.some(e => e.类 === '标记' && String(e.内容).startsWith('接不上上次的会话，新开了一段'))).toBe(true)
    expect(starts).toHaveLength(3)
    expect(starts.filter((a) => a.includes('--resume'))).toHaveLength(1)
    expect(first.f.read().filter((l) => l.类 === '一轮').map((l) => l.内容)).toEqual(['第一句', '第二句'])
  })
})

describe('1-6 打勾时机照 R1a 的真实信号', () => {
  it('Codex：account/read 回来就勾「检查登录」（不等列模型），thread/start 回来才进「在想」', async () => {
    const { statuses } = office('codex', { FAKE_CODEX_MODELS_DELAY: '700', FAKE_CODEX_START_DELAY: '700' })
    const t0 = Date.now()
    await relay!.send('甲', '你好')
    await until(() => relay!.status('甲') === '空闲')
    const loginDone = statuses().find((e) => e.等待 && e.等待.到 >= 2)
    expect(loginDone).toBeDefined()
    expect(loginDone!.at! - t0).toBeLessThan(600) // 列模型还在拖着
    expect(loginDone!.等待!.开会话中).toBe(true)
    expect(loginDone!.在想).toBeFalsy()
    const thinking = statuses().find((e) => e.在想 && e.状态 === '在干活')
    expect(thinking).toBeDefined()
    expect(thinking!.at! - t0).toBeGreaterThanOrEqual(1300) // 列模型 + 开会话都回来以后
    expect(thinking!.等待?.开会话中).toBeFalsy()
  })

  it('Codex：thread/start 回来就进「在想」，之后读默认设置算在在想里', async () => {
    const gate = path.join(fs.mkdtempSync(path.join(tempPlace().root, '..', 'gate-')), '延迟读设置')
    fs.writeFileSync(gate, '')
    const { statuses } = office('codex', { FAKE_CODEX_CONFIG_DELAY_FILE: gate, FAKE_CODEX_CONFIG_DELAY: '1200' })
    const t0 = Date.now()
    await relay!.send('甲', '你好')
    await until(() => relay!.status('甲') === '空闲', 10000)
    const thinking = statuses().find((e) => e.在想 && e.状态 === '在干活')
    expect(thinking).toBeDefined()
    expect(thinking!.at! - t0).toBeLessThan(1000)
  })

  it('DeepSeek：initialize 回来就勾「叫醒」，查版本不算进去', async () => {
    const { statuses } = office('dsh', { FAKE_DSH_VERSION_DELAY: '1200' })
    const t0 = Date.now()
    await relay!.send('甲', '你好')
    await until(() => relay!.status('甲') === '空闲', 10000)
    const woke = statuses().find((e) => e.等待 && e.等待.到 >= 1)
    expect(woke).toBeDefined()
    expect(woke!.at! - t0).toBeLessThan(1100)
  })

  it('预热时也记下做完的步骤：选中员工后再发，Codex 只剩在想', async () => {
    const { statuses } = office('codex', { FAKE_CODEX_START_DELAY: '300' })
    await relay!.prepare('甲')
    await relay!.send('甲', '你好')
    await until(() => relay!.status('甲') === '空闲')
    expect(statuses().some((e) => e.等待?.步骤.length)).toBe(false)
  })
})

describe('1-7 跟随第三方默认：用已核实的候选默认判断路线', () => {
  it('候选列表报了第三方默认：没选模型时一开始就按第三方算', () => {
    expect(previewExternal('乙', 'dsh', {})).toBeUndefined()
    noteCandidate('乙', 'dsh', { 脑: 'dsh', 程序: 'x', 版本: '1', 登录: 'x', 计费: '按量扣钱', 可选模型: [{ id: 'baiduqianfan/flash', 名字: 'flash', 思考: [], 默认: true }, { id: 'deepseek-flash', 名字: 'flash', 思考: [] }] })
    expect(previewExternal('乙', 'dsh', {})).toBe('baiduqianfan/flash')
    expect(previewExternal('乙', 'dsh', { 模型: 'deepseek-flash' })).toBeUndefined()
    noteCandidate('乙', 'dsh', { 脑: 'dsh', 程序: 'x', 版本: '1', 登录: 'x', 计费: '按量扣钱', 可选模型: [{ id: 'deepseek-flash', 名字: 'flash', 思考: [], 默认: true }] })
    expect(previewExternal('乙', 'dsh', {})).toBeUndefined()
  })

  it('长对话、有 Codex 旧会话，切到跟随第三方默认的 DeepSeek：连接时就写「整理交接摘要」，交接阶段不改', async () => {
    const defaults = path.join(fs.mkdtempSync(path.join(tempPlace().root, '..', 'dsh-default-')), 'default.json')
    fs.writeFileSync(defaults, JSON.stringify({ provider: 'baiduqianfan', model: 'deepseek-v4.1-flash-1017', reasoningEffort: 'medium' }))
    office('codex', { FAKE_DSH_DEFAULT_FILE: defaults }, ['dsh'])
    for (let i = 0; i < 4; i++) {
      await relay!.send('甲', `第 ${i} 件事，说得长一点 `.repeat(20))
      await until(() => relay!.status('甲') === '空闲')
    }
    const options = await relay!.switchOptions('甲', 'dsh')
    expect(options.models.find((m) => m.默认)?.id).toContain('/')
    const routes: SwitchRoute[] = []
    await relay!.switchBrain('甲', 'dsh', {}, { controller: new AbortController(), handover: (r) => { if (r) routes.push(r) } })
    expect(routes.map((r) => [r.阶段, r.路线, r.中间])).toEqual([['connecting', 5, '整理交接摘要'], ['handover', 5, '整理交接摘要']])
  })
})

describe('1-8 N 只算已送达、不是例行任务的老板消息', () => {
  it('例行任务、没发出去的不算；失败后重试送达的算一次', async () => {
    const place = tempPlace()
    const dir = writeEmployee(place.root, '甲', goodConfig())
    for (let i = 0; i < 4; i++) appendEntry(dir, '你', `人发的第 ${i} 句`)
    appendEntry(dir, '你', '每天九点看一眼', new Date(), { 例行任务: { 事: '每天九点看一眼' } })
    const failed = appendEntry(dir, '你', '没发出去的一句')
    appendEntry(dir, '标记', '大脑没接上：网络断了')
    const retried = appendEntry(dir, '你', '先失败后重试成功的一句')
    appendEntry(dir, '标记', '大脑没接上：网络断了')
    appendEntry(dir, '标记', `重试已送达 #${retried.序号}`)
    expect(failed.序号).toBeGreaterThan(0)
    const { prepareSwitchHandoff } = await import('../../src/main/handoff/switch')
    const plan = prepareSwitchHandoff({ dir, root: place.root, 名字: '甲', 从: 'codex', 到: 'claude', 原因: '换大脑' })
    expect(plan.turns).toBe(5)
  })
})

describe('员工进程归属和退出回收', () => {
  it.each(['codex', 'claude'] as const)('删除甲不打断甲#2 的 %s 原轮', async (brain) => {
    const { place, make, dir } = office(brain)
    const other = writeEmployee(place.root, '甲#2', goodConfig({ 主脑: brain, 工作目录: '{根}/项目' }))
    acceptGuard(place, '甲#2')
    relay = new Relay(place, make, () => undefined, { trash: async d => fs.renameSync(d, path.join(place.root, '模拟废纸篓')) })
    await relay.send('甲#2', '越界')
    await until(() => relay!.status('甲#2') === '等你确认')
    const card = relay.pendingCards('甲#2')[0]!
    const pid = pidsOf(place.state)[0]!
    await relay.remove('甲')
    expect(fs.existsSync(dir)).toBe(false)
    expect(fs.existsSync(other)).toBe(true)
    expect(alive(pid)).toBe(true)
    expect(new BrainPids(place.state).entries('甲#2').map(row => row.pid)).toEqual([pid])
    relay.answer('甲#2', card, { 允许: false })
    await until(() => relay!.status('甲#2') === '空闲')
    expect(readLog(other).entries.some(e => e.类 === '员工' && String(e.内容).includes('没建'))).toBe(true)
  })

  it('旧表里的 # 和数字是完整编号的一部分', () => {
    const { state } = tempPlace()
    const old = { pid: 1234, 启动: '旧记录', 脑: 'claude' }
    fs.writeFileSync(path.join(state, '大脑进程.json'), JSON.stringify({ '甲#1234': old }))
    const pids = new BrainPids(state)
    pids.forget('甲', 'all')
    expect(pids.entries('甲#1234').map(row => row.pid)).toEqual([old.pid])
  })

  it('身份未确认时不强关也不清表，退出后再清', async () => {
    const { state } = tempPlace()
    const pids = new BrainPids(state)
    const child = spawn('sleep', ['60'], { stdio: 'ignore' })
    try {
      pids.record('甲', 'claude', child.pid!)
      await pids.killLeftovers()
      expect(alive(child.pid!)).toBe(true)
      expect(pidsOf(state)).toEqual([child.pid])
    } finally {
      child.kill()
      await until(() => !alive(child.pid!))
    }
    await pids.killLeftovers()
    expect(pidsOf(state)).toEqual([])
  })

  it.each(['正常退出', '强退后重开'])('%s：父进程真正结束，不留忽略终止信号和输入关闭的预热进程', async mode => {
    const { place, f } = office('claude')
    const program = path.join(place.root, 'fake-claude.mjs')
    fs.writeFileSync(program, `#!/usr/bin/env node
import fs from 'node:fs'
if (process.argv.includes('--version') || process.argv[2] === 'auth') await import(${JSON.stringify(FAKE_CLAUDE)})
process.on('SIGTERM', () => {})
setInterval(() => {}, 1000)
process.stdin.once('data', () => {
  console.log(JSON.stringify({ type: 'system', subtype: 'init' }))
  fs.writeFileSync(process.env.FAKE_LOG, String(process.pid))
})
`, { mode: 0o755 })
    // 独立 Node 加载本副本的 TypeScript，父进程退出时没有测试框架帮它运行收尾定时器。
    const parent = path.join(place.root, 'parent.ts')
    fs.writeFileSync(parent, `
      import fs from 'node:fs'
      import { setTimeout as pause } from 'node:timers/promises'
      import { Relay } from ${JSON.stringify(path.resolve('src/main/relay.ts'))}
      import { ClaudeBrain } from ${JSON.stringify(path.resolve('src/main/brains/claude.ts'))}
      const r = new Relay(${JSON.stringify(place)}, () => new ClaudeBrain(${JSON.stringify(program)}, process.env), () => {})
      await r.prepare('甲')
      while (!fs.existsSync(process.env.FAKE_LOG)) await pause(10)
      if (${mode === '正常退出'}) await r.shutdown()
      process.exit(0)
    `)
    const { build } = await import('vite')
    const outDir = path.join(place.root, 'bundle')
    await build({ configFile: false, logLevel: 'error', build: { ssr: parent, outDir, rolldownOptions: { output: { entryFileNames: 'parent.mjs' } } } })
    let pid = 0
    try {
      execFileSync(process.execPath, [path.join(outDir, 'parent.mjs')], { env: f.env, timeout: 10000, stdio: 'pipe' })
      pid = Number(fs.readFileSync(f.log, 'utf8'))
      expect(pid).toBeGreaterThan(1)
      if (mode === '强退后重开') {
        expect(pidsOf(place.state)).toEqual([pid])
        expect(alive(pid)).toBe(true)
        await relay!.startup()
      }
      expect(alive(pid)).toBe(false)
      expect(pidsOf(place.state)).toEqual([])
    } finally {
      if (!pid && fs.existsSync(f.log)) pid = Number(fs.readFileSync(f.log, 'utf8'))
      if (pid > 1 && alive(pid)) {
        process.kill(pid, 'SIGKILL')
        await until(() => !alive(pid))
      }
    }
  })
})

it.each(['重新打开', '直接发话'])('Claude 预热异常退出后，同一位员工%s重查登录，恢复后再次退出也生效', async (action) => {
  const { place, f, dir, make } = office('claude', { FAKE_CLAUDE_EARLY_INIT: '1' })
  f.env.FAKE_CLAUDE_SESSIONS = path.join(f.mark, '会话')
  const sent = () => f.read().filter(l => l.类 === '一轮').map(l => l.内容)
  for (const text of ['第一句', '第二句']) {
    const before = sent()
    expect((await relay!.prepare('甲'))?.登录).toContain('订阅')
    await until(() => !!relay!.info('甲')?.模型)
    const pid = pidsOf(place.state)[0]!
    process.kill(pid, 'SIGKILL')
    await until(() => !pidsOf(place.state).includes(pid))
    f.env.FAKE_CLAUDE_LOGIN = 'none'
    if (action === '重新打开') {
      const info = relay!.info('甲') ?? await relay!.prepare('甲')
      expect(info?.登录).toBe('没登录')
    } else {
      const result = relay!.send('甲', text).finally(() => until(() => relay!.status('甲') === '空闲'))
      await expect(result).rejects.toThrow(/没登录/)
    }
    expect(sent()).toEqual(before)
    expect(relay!.status('甲')).toBe('空闲')
    expect(readLog(dir).entries.some(e => e.内容 === '被打断')).toBe(false)
    f.env.FAKE_CLAUDE_LOGIN = 'claude.ai'
    if (action === '直接发话') await relay!.retryLast('甲')
    else await relay!.send('甲', text)
    await until(() => relay!.status('甲') === '空闲')
    expect(sent()).toEqual([...before, text])
    await relay!.shutdown()
    relay = new Relay(place, make, () => undefined)
  }
})

it('Claude 预热转为正式发话后退出，报本轮失败，不重发，下一次重查登录', async () => {
  const { f, dir } = office('claude', { FAKE_CLAUDE_EARLY_INIT: '1' })
  await relay!.prepare('甲')
  await until(() => !!relay!.info('甲')?.模型)
  await relay!.send('甲', '退出')
  await until(() => relay!.status('甲') === '空闲')
  expect(readLog(dir).entries.filter(e => e.内容 === '这一轮没做成：Claude Code 退出了')).toHaveLength(1)
  f.env.FAKE_CLAUDE_LOGIN = 'none'
  expect((await relay!.prepare('甲'))?.登录).toBe('没登录')
  expect(f.read().filter(l => l.类 === '一轮')).toHaveLength(1)
})

it('Claude 主动关闭预热进程保留登录记忆', async () => {
  office('claude', { FAKE_CLAUDE_EARLY_INIT: '1' })
  await relay!.prepare('甲')
  await until(() => !!relay!.info('甲')?.模型)
  expect(cachedLogin('claude')).toBeDefined()
  await relay!.shutdown()
  expect(cachedLogin('claude')).toBeDefined()
})

it('Claude 预热异常退出后，另一位员工重查登录，旧查询不能回填', async () => {
  const { place, f } = office('claude', { FAKE_CLAUDE_EARLY_INIT: '1' })
  for (const id of ['乙', '丙']) {
    writeEmployee(place.root, id, goodConfig({ 主脑: 'claude', 工作目录: '{根}/项目' }))
    acceptGuard(place, id)
  }
  for (const [current, next] of [['甲', '乙'], ['乙', '丙']] as const) {
    f.env.FAKE_CLAUDE_LOGIN = 'claude.ai'
    expect((await relay!.prepare(current))?.登录).toContain('订阅')
    await until(() => !!relay!.info(current)?.模型)
    const ticket = loginTicket('claude', FAKE_CLAUDE)
    const pid = pidsOf(place.state)[0]!
    process.kill(pid, 'SIGKILL')
    await until(() => !alive(pid))
    f.env.FAKE_CLAUDE_LOGIN = 'none'
    if (current === '乙') rememberLogin('claude', FAKE_CLAUDE, { 版本: '1', 登录: '旧登录', 计费: '订阅' }, ticket)
    expect((await relay!.prepare(next))?.登录).toBe('没登录')
    expect(pidsOf(place.state)).not.toContain(pid)
  }
})

it.each(['开会话', '接会话'])('Codex 预热后%s：正文和侧栏从回执起才同步在想', async action => {
  const { statuses, f, place, make, emitted } = office('codex')
  if (action === '接会话') {
    await relay!.send('甲', '第一句')
    await until(() => relay!.status('甲') === '空闲')
    await relay!.shutdown()
    relay = new Relay(place, make, (_, e) => emitted.push(e as Emitted))
    emitted.length = 0
  }
  f.env.FAKE_CODEX_START_DELAY = '1100'
  await relay!.prepare('甲')
  const lines = (e: Emitted) => [
    bodyLine({ text: '', steps: [], 等待: e.等待, 唤醒中: e.唤醒中 }),
    sidebarLine({ 状态: e.状态, 在想: e.在想 } as EmployeeSummary)?.what
  ]
  const sending = relay!.submit('甲', '新问题')
  await until(() => statuses().some(e => e.状态 === '在干活'))
  await new Promise(r => setTimeout(r, 300))
  const before = statuses().at(-1)!
  const received = f.read().some(l => l.类 === action)
  await sending
  await until(() => relay!.status('甲') === '空闲')
  expect(received).toBe(false)
  expect(lines(before)).toEqual(['正在干活', '正在干活'])
  expect(before.等待?.开会话中).toBe(true)
  expect(before.等待?.步骤).toEqual([])
  expect(f.read().some(l => l.类 === action)).toBe(true)
  const after = statuses().find(e => e.在想)!
  expect(lines(after)).toEqual(['在想', '在想'])
  expect(after.等待).toBeUndefined()
})
