import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgyBrain } from '../../src/main/brains/agy'
import { ClaudeBrain } from '../../src/main/brains/claude'
import { ClaudeModels } from '../../src/main/brains/claude-models'
import { CodexBrain } from '../../src/main/brains/codex'
import { DshBrain, dshPatch } from '../../src/main/brains/dsh'
import type { AskAnswer, Brain, BrainEvent, BrainInfo, StartOptions } from '../../src/main/brains/types'
import { readLog } from '../../src/main/conversation/log'
import { writeBrainSetting } from '../../src/main/employees/brain-settings'
import { acceptGuard } from '../../src/main/employees/guard'
import { Relay } from '../../src/main/relay'
import { TaskRunner } from '../../src/main/tasks/runner'
import { FAKE_CODEX, fakeEnv, until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// 用例见任务材料 cd-model-lists/计划.md「怎么验证」1～11：四家大脑的模型、思考等级都问它们自己要；
// 出新模型、下架、换默认、升级都用假大脑模拟。

const FAKE_CLAUDE = fileURLToPath(new URL('../fakes/fake-claude.mjs', import.meta.url))
const FAKE_DSH = fileURLToPath(new URL('../fakes/fake-dsh.mjs', import.meta.url))
const FAKE_AGY = fileURLToPath(new URL('../fakes/fake-agy.mjs', import.meta.url))

const closers: Array<() => void | Promise<void>> = []
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c()
  vi.unstubAllEnvs()
})

const FIVE = ['low', 'medium', 'high', 'xhigh', 'max']
type Raw = { value: string; resolvedModel?: string; displayName?: string; supportsEffort?: boolean; supportedEffortLevels?: string[] }
const claudeList = (extra: Raw[] = []): Raw[] => [
  { value: 'default', resolvedModel: 'claude-opus-9-1', displayName: 'Default (recommended)', supportsEffort: true, supportedEffortLevels: FIVE },
  { value: 'opus', resolvedModel: 'claude-opus-9-1', displayName: 'Opus 9.1', supportsEffort: true, supportedEffortLevels: FIVE },
  { value: 'fable', resolvedModel: 'claude-fable-9-0', displayName: 'Fable 9.0', supportsEffort: true, supportedEffortLevels: FIVE },
  { value: 'sonnet', resolvedModel: 'claude-sonnet-9-1', displayName: 'Sonnet 9.1', supportsEffort: true, supportedEffortLevels: FIVE },
  { value: 'haiku', resolvedModel: 'claude-haiku-9-1', displayName: 'Haiku 9.1' },
  { value: 'claude-opus-8-8', resolvedModel: 'claude-opus-8-8', displayName: 'Opus 8.8', supportsEffort: true, supportedEffortLevels: FIVE },
  ...extra
]
const initCount = (f: ReturnType<typeof fakeEnv>) => f.read().filter((l) => l.类 === '初始化').length
const lastInfo = (events: BrainEvent[]) => events.filter((e): e is Extract<BrainEvent, { t: 'info' }> => e.t === 'info').at(-1)?.info
const delisted = (events: BrainEvent[]) => events.filter((e) => e.t === 'delisted') as Array<{ t: 'delisted'; 模型?: string; 思考?: string }>

function claudeModels(extra: Record<string, string> = {}, opts: { stamp?: () => string; seen?: () => Record<string, string>; state?: string } = {}) {
  const f = fakeEnv({ FAKE_CLAUDE_LIST: '1', ...extra })
  const state = opts.state ?? fs.mkdtempSync(path.join(path.dirname(f.log), 'state-'))
  const m = new ClaudeModels(state, { program: () => FAKE_CLAUDE, env: f.env, stamp: opts.stamp ?? (() => 'v1'), seen: opts.seen ?? (() => ({})) })
  return { f, m, state }
}

describe('Claude Code：模型和思考等级问它自己要', () => {
  it('M1 它报出新系列：面板多一项；各自的思考档位照它报的；default 指向的那项标默认；实际版本照它报的', async () => {
    const file = path.join(fs.mkdtempSync(path.join(fakeEnv().mark, '..', 'm-')), 'models.json')
    fs.writeFileSync(file, JSON.stringify(claudeList([{ value: 'nova', resolvedModel: 'claude-nova-1-0', displayName: 'Nova 1', supportsEffort: true, supportedEffortLevels: ['low', 'high'] }])))
    const { m, state } = claudeModels({ FAKE_CLAUDE_MODELS_FILE: file })
    await m.refresh(true)
    const got = m.get()
    expect(got.问到).toBe(true)
    expect(got.列表.map((x) => x.id)).toEqual(['opus', 'fable', 'sonnet', 'haiku', 'nova'])
    expect(got.列表.find((x) => x.id === 'nova')).toMatchObject({ 名字: 'Nova 1', 思考: ['low', 'high'] })
    expect(got.列表.find((x) => x.id === 'haiku')?.思考).toEqual([])
    expect(got.列表.filter((x) => x.默认).map((x) => x.id)).toEqual(['opus'])
    expect(got.版本).toMatchObject({ opus: 'claude-opus-9-1', nova: 'claude-nova-1-0' })
    // 重启后（这次问不到）先用存下的那份
    const again = new ClaudeModels(state, { program: () => undefined, seen: () => ({}) })
    expect(again.get().列表.map((x) => x.id)).toEqual(['opus', 'fable', 'sonnet', 'haiku', 'nova'])
    expect(again.get().问到).toBe(true)
  })

  it('M1b 新系列它只报了全名（还没有简称）：列它报的全名；系列已有简称的旧全名不列', async () => {
    const file = path.join(fs.mkdtempSync(path.join(fakeEnv().mark, '..', 'm-')), 'models.json')
    fs.writeFileSync(file, JSON.stringify(claudeList([{ value: 'claude-nova-1-0', resolvedModel: 'claude-nova-1-0', displayName: 'Nova 1', supportsEffort: true, supportedEffortLevels: ['high'] }])))
    const { m } = claudeModels({ FAKE_CLAUDE_MODELS_FILE: file })
    await m.refresh()
    expect(m.get().列表.map((x) => x.id)).toEqual(['opus', 'fable', 'sonnet', 'haiku', 'claude-nova-1-0'])
  })

  it('M2 旧版不回列表：从没问到过时用四个简称 + 记录里出现过的新系列（用记录里的全名）+ 五档兜底，标成猜的', async () => {
    const { m } = claudeModels({ FAKE_CLAUDE_NO_MODELS: '1' }, { seen: () => ({ opus: 'claude-opus-9-1', nova: 'claude-nova-1-0' }) })
    await m.refresh(true)
    const got = m.get()
    expect(got.问到).toBe(false)
    expect(got.列表.map((x) => [x.id, x.名字])).toEqual([['fable', 'fable'], ['opus', 'opus'], ['sonnet', 'sonnet'], ['haiku', 'haiku'], ['claude-nova-1-0', 'nova']])
    for (const x of got.列表) expect(x.思考).toEqual(FIVE)
  })

  it('M3 问到过一次后再问不到：照用上次问到的', async () => {
    const { m, state } = claudeModels()
    await m.refresh(true)
    const later = new ClaudeModels(state, { program: () => FAKE_CLAUDE, env: fakeEnv({ FAKE_CLAUDE_NO_MODELS: '1' }).env, stamp: () => 'v2', seen: () => ({}) })
    await later.refresh(true)
    expect(later.get().问到).toBe(true)
    expect(later.get().列表.map((x) => x.id)).toEqual(['opus', 'fable', 'sonnet', 'haiku'])
  })

  it('M4 启动那种问法只在升级（程序指纹变了）后重问；打开面板每次都问，同时打开的只问一次', async () => {
    let stamp = 'v1'
    const { f, m } = claudeModels({}, { stamp: () => stamp })
    await m.refresh(true)
    await m.refresh(true)
    expect(initCount(f)).toBe(1)
    stamp = 'v2'
    await m.refresh(true)
    expect(initCount(f)).toBe(2)
    await m.refresh()
    await m.refresh()
    expect(initCount(f)).toBe(4)
    await Promise.all([m.refresh(), m.refresh()])
    expect(initCount(f)).toBe(5)
  })
})

describe('Codex：打开面板时重新问；下架的退回它的默认', () => {
  const codexModel = (id: string, opts: { 默认?: boolean; efforts?: string[] } = {}) => ({
    id, model: id, displayName: id, description: '', hidden: false, isDefault: !!opts.默认, defaultReasoningEffort: (opts.efforts ?? ['low'])[0],
    supportedReasoningEfforts: (opts.efforts ?? ['low', 'high']).map((reasoningEffort) => ({ reasoningEffort }))
  })

  it('M5 它换了一份列表（多一个、少一个、换默认）：重新问就拿到新的', async () => {
    const f = fakeEnv()
    const file = path.join(path.dirname(f.log), 'codex-models.json')
    fs.writeFileSync(file, JSON.stringify([codexModel('gpt-a', { 默认: true }), codexModel('gpt-b')]))
    f.env.FAKE_CODEX_MODELS_FILE = file
    const brain = new CodexBrain(FAKE_CODEX, f.env)
    closers.push(() => brain.close())
    const events: BrainEvent[] = []
    brain.onEvent((e) => events.push(e))
    const info = await brain.open()
    expect(info.可选模型?.map((m) => m.id)).toEqual(['gpt-a', 'gpt-b'])
    fs.writeFileSync(file, JSON.stringify([codexModel('gpt-a'), codexModel('gpt-c', { 默认: true })]))
    await brain.refreshModels!()
    const now = lastInfo(events)!
    expect(now.可选模型?.map((m) => m.id)).toEqual(['gpt-a', 'gpt-c'])
    expect(now.可选模型?.find((m) => m.默认)?.id).toBe('gpt-c')
  })

  it('M6 选的模型、思考等级被下架：这一句照它自己的默认发，报一次「没用上」', async () => {
    const f = fakeEnv()
    const file = path.join(path.dirname(f.log), 'codex-models.json')
    // 假 Codex 这个工作目录的默认模型是 gpt-fake-default
    fs.writeFileSync(file, JSON.stringify([codexModel('gpt-fake-default', { 默认: true, efforts: ['low', 'high'] }), codexModel('gpt-b')]))
    f.env.FAKE_CODEX_MODELS_FILE = file
    const brain = new CodexBrain(FAKE_CODEX, f.env)
    closers.push(() => brain.close())
    const events: BrainEvent[] = []
    brain.onEvent((e) => events.push(e))
    await brain.open()
    await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
    brain.setTurnSettings({ 模型: 'gpt-gone', 思考: 'max' })
    expect(delisted(events)).toEqual([{ t: 'delisted', 模型: 'gpt-gone', 思考: 'max' }])
    await brain.send('你好')
    await until(() => f.read().some((l) => l.类 === '一轮'))
    const sent = f.read().find((l) => l.类 === '一轮')!.参数 as { model?: string; effort?: string }
    expect(sent.model).not.toBe('gpt-gone')
    expect(sent.effort).not.toBe('max')
  })
})

async function dsh(extra: Record<string, string> = {}) {
  const f = fakeEnv(extra)
  const home = path.join(f.mark, '..', 'dsh-home')
  const creds = path.join(f.mark, '..', 'creds.yaml')
  fs.writeFileSync(creds, 'x')
  const patch = path.join(f.mark, '..', 'patch.yml')
  fs.writeFileSync(patch, dshPatch(creds))
  const brain = new DshBrain(FAKE_DSH, f.env, { home, patch, credentials: creds })
  closers.push(() => brain.close())
  const events: BrainEvent[] = []
  brain.onEvent((e) => events.push(e))
  const info = await brain.open()
  return { f, brain, events, info }
}

describe('DeepSeek Harness：列表全用它目录里报的', () => {
  it('M7 目录回来前不列写死的两项；它出了新的官方模型：列表里有、名字照它报的；没问过的不先填四档', async () => {
    const dir = fs.mkdtempSync(path.join(fakeEnv().mark, '..', 'cat-'))
    const file = path.join(dir, 'catalog.json')
    fs.writeFileSync(file, JSON.stringify([{ provider: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'deepseek-flash', name: 'Flash 新名字' }, { id: 'deepseek-v9', name: 'DeepSeek V9' }] }]))
    const { f, brain, events, info } = await dsh({ FAKE_DSH_CATALOG_FILE: file })
    expect(info.可选模型 ?? []).toEqual([])
    await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
    const list = lastInfo(events)!.可选模型!
    expect(list.map((m) => [m.id, m.名字])).toEqual([['deepseek-flash', 'Flash 新名字'], ['deepseek-v9', 'DeepSeek V9']])
    expect(list.find((m) => m.id === 'deepseek-v9')?.档位).toBeUndefined()
  })

  it('M8 选的模型、思考等级不在目录里：不报错，退回起步模型 / 它的默认档位，报「没用上」', async () => {
    const { f, brain, events } = await dsh()
    await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
    await expect(brain.setTurnSettings({ 模型: 'deepseek-gone', 思考: 'high' }, () => false)).resolves.toBeUndefined()
    expect(delisted(events).at(-1)).toMatchObject({ 模型: 'deepseek-gone' })
    expect(lastInfo(events)!.模型).toBe('deepseek-flash')
    await expect(brain.setTurnSettings({ 模型: 'deepseek-flash', 思考: 'ultra' }, () => false)).resolves.toBeUndefined()
    expect(delisted(events).at(-1)).toMatchObject({ 思考: 'ultra' })
  })
})

describe('Antigravity：下架的退回它的默认', () => {
  it('M9 选的模型、思考等级不在它这次报的列表里：不报错、照发，报「没用上」', async () => {
    const f = fakeEnv()
    const brain = new AgyBrain(FAKE_AGY, f.env, { usage: path.join(path.dirname(f.log), '用量') })
    closers.push(() => brain.close())
    const events: BrainEvent[] = []
    brain.onEvent((e) => events.push(e))
    await brain.open()
    await brain.probe!(f.mark)
    await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
    await expect(brain.setTurnSettings!({ 模型: 'gemini-9' }, () => false)).resolves.toBeUndefined()
    expect(delisted(events).at(-1)).toMatchObject({ 模型: 'gemini-9' })
    await expect(brain.setTurnSettings!({ 思考: 'max' }, () => false)).resolves.toBeUndefined()
    expect(delisted(events).at(-1)).toMatchObject({ 思考: 'max' })
  })
})

function relayPlace(brain: 'codex' | 'claude') {
  const place = tempPlace()
  const dir = writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 工作目录: '{根}/项目', 主脑: brain }), '我是甲')
  acceptGuard(place, '甲')
  fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
  const marks = () => readLog(dir).entries.filter((e) => e.类 === '标记').map((e) => String(e.内容))
  const ended = () => marks().filter((x) => x === '结束').length
  return { place, dir, marks, ended }
}

describe('带话那层：对话里说一声，同一个值只说一次', () => {
  it('M10 Codex 选的模型下架：这一句照发，对话里一行提示；下一句不再重复', async () => {
    const { place, dir, marks, ended } = relayPlace('codex')
    writeBrainSetting(dir, 'codex', { 模型: 'gpt-gone' })
    const f = fakeEnv()
    const relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, f.env), () => undefined)
    closers.push(() => relay.shutdown())
    await relay.send('甲', '你好')
    await until(() => ended() === 1)
    await relay.send('甲', '再来')
    await until(() => ended() === 2)
    const notes = marks().filter((x) => x.includes('已下架'))
    expect(notes).toEqual(['已选的模型 gpt-gone 已下架，这一句先用 Codex 自己的默认模型'])
  })

  it('M11 Claude Code 选的简称不在它报的列表里：这一句不切过去，用它自己的默认，对话里说一声', async () => {
    const { place, dir, marks, ended } = relayPlace('claude')
    writeBrainSetting(dir, 'claude', { 模型: 'nova' })
    const f = fakeEnv({ FAKE_CLAUDE_SESSIONS: path.join(place.state, '假会话') })
    const list = { 问到: true, 版本: {}, 列表: [{ id: 'opus', 名字: 'Opus', 思考: FIVE, 默认: true as const }, { id: 'sonnet', 名字: 'Sonnet', 思考: FIVE }] }
    const relay = new Relay(place, () => new ClaudeBrain(FAKE_CLAUDE, f.env), () => undefined, { claudeModels: () => list })
    closers.push(() => relay.shutdown())
    await relay.send('甲', '你好')
    await until(() => ended() === 1)
    expect(marks()).toContain('已选的模型 nova 已下架，这一句先用 Claude Code 自己的默认模型')
    const sets = f.read().filter((l) => l.类 === '选项控制').map((l) => (l.请求 as { model?: string }).model)
    expect(sets).not.toContain('nova')
  })
})

class FakeBrain implements Brain {
  readonly id = 'claude'
  callback?: (e: BrainEvent) => void
  sent = false
  async open(): Promise<BrainInfo> { return { 脑: this.id, 程序: 'fake', 版本: 'fake', 登录: '订阅', 计费: '订阅' } }
  async start(_o: StartOptions) { return { sessionId: '子活', resumed: false } }
  async setTurnSettings() { this.callback?.({ t: 'delisted', 模型: 'opus' }) }
  async send() {
    this.sent = true
    setTimeout(() => this.callback?.({ t: 'turn-end', turnId: '一', 状态: '完成' }), 10)
    return { turnId: '一' }
  }
  async interrupt() {}
  answer(_k: string, _a: AskAnswer) {}
  close() {}
  onEvent(cb: (e: BrainEvent) => void) { this.callback = cb }
}

describe('后台帮手：已选的下架了不落回默认', () => {
  it('M12 停下说清、不发话', async () => {
    vi.stubEnv('CREWDECK_TASKS', '1')
    const place = tempPlace()
    const dir = writeEmployee(place.root, '甲', goodConfig({ 工作目录: '{根}/项目', 主脑: 'claude' }))
    fs.mkdirSync(path.join(place.root, '项目'))
    acceptGuard(place, '甲')
    writeBrainSetting(dir, 'claude', { 模型: 'opus' })
    const brain = new FakeBrain()
    const lane = new TaskRunner(place, () => brain, { snapshot: () => [] })
    closers.push(() => lane.shutdown())
    const result = await lane.run({ employee: '甲', uuid: crypto.randomUUID(), instructions: '只做这一件', prompt: '查一行' })
    expect(brain.sent).toBe(false)
    expect(result?.normal).toBe(false)
    expect(JSON.stringify(result?.outcome)).toContain('已下架')
  })
})

describe('破例后检查员看的：等重读那一会儿点停下', () => {
  it('M24 发话前判要不要重开 DeepSeek 时在等面板那次重读，等的这一会儿点停下：不重开、不发话', async () => {
    const { place, ended } = relayPlace('claude')
    let opens = 0
    let asked = false
    let release!: () => void
    class SlowStale extends FakeBrain {
      gate?: Promise<void>
      async open() { opens++; return super.open() }
      async setTurnSettings() {}
      stale() {
        if (!this.gate) return Promise.resolve(false)
        asked = true
        return this.gate.then(() => true)
      }
    }
    const brain = new SlowStale()
    const relay = new Relay(place, () => brain, () => undefined)
    closers.push(() => relay.shutdown())
    await relay.send('甲', '一')
    await until(() => ended() === 1)
    brain.sent = false
    brain.gate = new Promise((r) => { release = r })
    const p = relay.send('甲', '二').then(() => '发了', (e: Error) => e.message)
    await until(() => asked)
    await relay.stop('甲')
    release()
    expect(await p).toBe('你停下了（还没发给大脑）')
    expect(opens).toBe(1)
    expect(brain.sent).toBe(false)
    expect(relay.status('甲')).toBe('空闲')
  })
})

describe('员工设置：新出的名字存得进', () => {
  it('M13 Claude Code 新简称、DeepSeek 新官方模型、新的思考等级名都收；带空格、多段斜杠的照旧不收', () => {
    const place = tempPlace()
    const dir = writeEmployee(place.root, '甲', goodConfig())
    expect(() => writeBrainSetting(dir, 'claude', { 模型: 'nova', 思考: 'ultra' })).not.toThrow()
    expect(() => writeBrainSetting(dir, 'dsh', { 模型: 'deepseek-v9', 思考: 'ultra' })).not.toThrow()
    expect(() => writeBrainSetting(dir, 'claude', { 模型: 'a b' })).toThrow()
    expect(() => writeBrainSetting(dir, 'dsh', { 模型: 'x/y/z' })).toThrow()
  })
})

describe('DeepSeek Harness：没手选的跟它自己设置里的默认（老板选 A）', () => {
  const QIANFAN = 'baiduqianfan/deepseek-v4.1-flash-1017'
  async function dshWithDefault(d: Record<string, string> | undefined, extra: Record<string, string> = {}) {
    const dir = fs.mkdtempSync(path.join(fakeEnv().mark, '..', 'def-'))
    const file = path.join(dir, 'default.json')
    if (d) fs.writeFileSync(file, JSON.stringify(d))
    const got = await dsh({ FAKE_DSH_DEFAULT_FILE: file, ...extra })
    return { ...got, file }
  }
  const turns = (f: ReturnType<typeof fakeEnv>) => f.read().filter((l) => l.类 === '一轮')
  async function say(brain: DshBrain, events: BrainEvent[], text: string) {
    const before = events.filter((e) => e.t === 'turn-end').length
    await brain.send(text)
    await until(() => events.filter((e) => e.t === 'turn-end').length > before)
  }

  it('M14 它的默认是千帆 · medium：没手选的这一句走千帆、等级 medium，面板默认标在千帆；它改了默认，打开面板重问后下一句跟上', async () => {
    const { f, brain, events, file } = await dshWithDefault({ provider: 'baiduqianfan', model: 'deepseek-v4.1-flash-1017', reasoningEffort: 'medium' })
    await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
    expect(lastInfo(events)!.可选模型!.filter((m) => m.默认).map((m) => m.id)).toEqual([QIANFAN])
    await brain.setTurnSettings({}, () => false)
    await say(brain, events, '一')
    expect(turns(f).at(-1)).toMatchObject({ 供应商: 'baiduqianfan', 模型: 'deepseek-v4.1-flash-1017', 思考: 'medium' })
    expect(lastInfo(events)!.计费).toBe('订阅')
    // 只留默认模型和等级：配置里别的（像只写环境变量名的 apiKeyEnv）不进 Crewdeck 写的任何文件
    expect(JSON.stringify(f.read())).not.toContain('FAKE_PROVIDER_API_KEY')
    fs.writeFileSync(file, JSON.stringify({ provider: 'deepseek-official', model: 'deepseek-v4-pro' }))
    await brain.refreshModels!()
    await brain.setTurnSettings({}, () => false)
    await say(brain, events, '二')
    expect(turns(f).at(-1)).toMatchObject({ 供应商: 'deepseek-official', 模型: 'deepseek-v4-pro' })
  })

  it('M15 手选过模型、等级的不跟默认', async () => {
    const { f, brain, events } = await dshWithDefault({ provider: 'baiduqianfan', model: 'deepseek-v4.1-flash-1017', reasoningEffort: 'medium' })
    await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
    await brain.setTurnSettings({ 模型: 'deepseek-v4-pro', 思考: 'low' }, () => false)
    await say(brain, events, '一')
    expect(turns(f).at(-1)).toMatchObject({ 供应商: 'deepseek-official', 模型: 'deepseek-v4-pro', 思考: 'low' })
  })

  it('M16 读不到它的默认（命令报错）：提示并停发，不猜着走官方按量', async () => {
    const { f, brain } = await dshWithDefault(undefined, { FAKE_DSH_DUMP_FAIL: '1' })
    await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
    await expect(brain.setTurnSettings({}, () => false)).rejects.toThrow(/默认模型|没发/)
    expect(turns(f)).toHaveLength(0)
  })
})

describe('首审修的几处', () => {
  it('M17 交给别的大脑的帮手：启动这一会儿面板里把模型清空了，照样不接、不发话', async () => {
    vi.stubEnv('CREWDECK_TASKS', '1')
    const place = tempPlace()
    const dir = writeEmployee(place.root, '甲', goodConfig({ 工作目录: '{根}/项目', 主脑: 'codex' }))
    fs.mkdirSync(path.join(place.root, '项目'))
    acceptGuard(place, '甲')
    writeBrainSetting(dir, 'claude', { 模型: 'opus' })
    const brain = new FakeBrain()
    brain.setTurnSettings = async () => {}
    brain.start = async () => {
      writeBrainSetting(dir, 'claude', {})
      return { sessionId: '子活', resumed: false }
    }
    const lane = new TaskRunner(place, () => brain, { snapshot: () => [] })
    closers.push(() => lane.shutdown())
    const result = await lane.run({ employee: '甲', uuid: crypto.randomUUID(), instructions: '只做这一件', prompt: '查一行', brain: 'claude' })
    expect(brain.sent).toBe(false)
    expect(result?.normal).toBe(false)
  })

  it('M18 Antigravity 选的和记着的默认都下架了、这段对话正用着下架的：问它现在的默认（不是列表第一个），不接着用下架的', async () => {
    const f = fakeEnv({ FAKE_AGY_MODELS: 'gemini-b:B,gemini-c:C' })
    const defaults = path.join(path.dirname(f.log), 'agy-defaults.json')
    const first = new AgyBrain(FAKE_AGY, f.env, { usage: path.join(path.dirname(f.log), '用量'), defaultsFile: defaults })
    closers.push(() => first.close())
    await first.open()
    const s = await first.start({ cwd: f.mark, instructions: '你是演练员工' })
    await first.setTurnSettings!({ 模型: 'gemini-b' }, () => false)
    first.close()
    fs.writeFileSync(defaults, JSON.stringify({ 模型: 'gemini-a', 思考: 'high' }))
    const second = new AgyBrain(FAKE_AGY, { ...f.env, FAKE_AGY_MODELS: 'gemini-c:C,gemini-d:D', FAKE_AGY_DEFAULT_MODEL: 'gemini-d' }, { usage: path.join(path.dirname(f.log), '用量'), defaultsFile: defaults })
    closers.push(() => second.close())
    const events: BrainEvent[] = []
    second.onEvent((e) => events.push(e))
    await second.open()
    await second.start({ cwd: f.mark, instructions: '你是演练员工', resume: s.sessionId })
    await second.setTurnSettings!({ 模型: 'gemini-b' }, () => false)
    expect(delisted(events).at(-1)).toMatchObject({ 模型: 'gemini-b' })
    expect(lastInfo(events)!.模型).toBe('gemini-d')
  })

  it('M19 DeepSeek 正在读它的默认配置时关掉接头：不再起它', async () => {
    const f = fakeEnv({ FAKE_DSH_DUMP_DELAY: '600' })
    const home = path.join(f.mark, '..', 'dsh-home')
    const creds = path.join(f.mark, '..', 'creds.yaml')
    fs.writeFileSync(creds, 'x')
    const patch = path.join(f.mark, '..', 'patch.yml')
    fs.writeFileSync(patch, dshPatch(creds))
    const brain = new DshBrain(FAKE_DSH, f.env, { home, patch, credentials: creds })
    const opening = brain.open()
    await until(() => f.read().some((l) => l.类 === '读配置'))
    brain.close()
    await expect(opening).rejects.toThrow()
    await new Promise((r) => setTimeout(r, 300))
    expect(f.read().filter((l) => l.类 === '环境')).toHaveLength(0)
  })
})

describe('体检修的几处', () => {
  async function agyResumed(firstModels: string, secondEnv: Record<string, string>, firstPick: string) {
    const f = fakeEnv({ FAKE_AGY_MODELS: firstModels })
    const defaults = path.join(path.dirname(f.log), 'agy-defaults.json')
    const opts = { usage: path.join(path.dirname(f.log), '用量'), defaultsFile: defaults }
    const first = new AgyBrain(FAKE_AGY, f.env, opts)
    closers.push(() => first.close())
    await first.open()
    const s = await first.start({ cwd: f.mark, instructions: '你是演练员工' })
    await first.setTurnSettings!({ 模型: firstPick }, () => false)
    first.close()
    const second = new AgyBrain(FAKE_AGY, { ...f.env, ...secondEnv }, opts)
    closers.push(() => second.close())
    const events: BrainEvent[] = []
    second.onEvent((e) => events.push(e))
    await second.open()
    await second.start({ cwd: f.mark, instructions: '你是演练员工', resume: s.sessionId })
    return { second, events }
  }

  it('M20 Antigravity 换了默认：重开后接旧会话、没手选的这一句用它新的默认', async () => {
    const { second, events } = await agyResumed('gemini-a:A,gemini-d:D', { FAKE_AGY_MODELS: 'gemini-a:A,gemini-d:D', FAKE_AGY_DEFAULT_MODEL: 'gemini-d' }, 'gemini-a')
    await second.setTurnSettings!({}, () => false)
    expect(lastInfo(events)!.模型).toBe('gemini-d')
  })

  it('M21 Antigravity 选的下架了、上一句用的还在列表里：退到它的默认，不接着用上一句的', async () => {
    const { second, events } = await agyResumed('gemini-b:B,gemini-c:C,gemini-d:D', { FAKE_AGY_MODELS: 'gemini-b:B,gemini-d:D', FAKE_AGY_DEFAULT_MODEL: 'gemini-d' }, 'gemini-b')
    await second.setTurnSettings!({ 模型: 'gemini-c' }, () => false)
    expect(delisted(events).at(-1)).toMatchObject({ 模型: 'gemini-c' })
    expect(lastInfo(events)!.模型).toBe('gemini-d')
  })

  it('M22 DeepSeek 设置里的默认不在这个进程的目录里：没手选的要重开它，手选了在目录里的不用', async () => {
    const dir = fs.mkdtempSync(path.join(fakeEnv().mark, '..', 'def-'))
    const file = path.join(dir, 'default.json')
    fs.writeFileSync(file, JSON.stringify({ provider: 'new-vendor', model: 'new-model' }))
    const { f, brain } = await dsh({ FAKE_DSH_DEFAULT_FILE: file })
    await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
    expect(await brain.stale({})).toBe(true)
    expect(await brain.stale({ 模型: 'deepseek-v4-pro' })).toBe(false)
    fs.writeFileSync(file, JSON.stringify({ provider: 'baiduqianfan', model: 'deepseek-v4.1-flash-1017' }))
    await brain.refreshModels!()
    expect(await brain.stale({})).toBe(false)
  })

  it('M23 DeepSeek 打开面板后马上发话、面板那次重读还没完：先等它读完再判要不要重开，不走旧默认（体检意见 19）', async () => {
    const dir = fs.mkdtempSync(path.join(fakeEnv().mark, '..', 'def-'))
    const file = path.join(dir, 'default.json')
    fs.writeFileSync(file, JSON.stringify({ provider: 'baiduqianfan', model: 'deepseek-v4.1-flash-1017' }))
    const { f, brain } = await dsh({ FAKE_DSH_DEFAULT_FILE: file })
    await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
    expect(await brain.stale({})).toBe(false)
    // 你在桌面版加了新供应商并设成默认，回来打开面板（重读要一会儿），没等它读完就发话
    fs.writeFileSync(file, JSON.stringify({ provider: 'new-vendor', model: 'new-model' }))
    f.env.FAKE_DSH_DUMP_DELAY = '600'
    const refreshing = brain.refreshModels!()
    expect(await brain.stale({})).toBe(true)
    await refreshing
  })
})
