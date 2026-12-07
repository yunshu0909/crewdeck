import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { AgyBrain } from '../../src/main/brains/agy'
import { CodexBrain } from '../../src/main/brains/codex'
import { DshBrain, dshPatch } from '../../src/main/brains/dsh'
import type { BrainEvent } from '../../src/main/brains/types'
import { readLog } from '../../src/main/conversation/log'
import { writeBrainSetting } from '../../src/main/employees/brain-settings'
import { acceptGuard } from '../../src/main/employees/guard'
import { Relay } from '../../src/main/relay'
import { FAKE_CODEX, fakeEnv, until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// cd-model-lists 收尾：体检-2、体检-3 里判「这次修」的 4 条（意见 1、20、22、23）。
// 每条都照体检给的实际步骤：假程序、同一进程/同一接头，看实际发出去的模型和提示。

const FAKE_DSH = fileURLToPath(new URL('../fakes/fake-dsh.mjs', import.meta.url))
const FAKE_AGY = fileURLToPath(new URL('../fakes/fake-agy.mjs', import.meta.url))

const closers: Array<() => void | Promise<void>> = []
let relay: Relay | undefined
afterEach(async () => {
  relay?.shutdown()
  relay = undefined
  for (const c of closers.splice(0).reverse()) await c()
})

type Row = Record<string, unknown>
const rows = (f: ReturnType<typeof fakeEnv>, kind: string): Row[] => f.read().filter((l) => l.类 === kind)
const lastInfo = (events: BrainEvent[]) => events.filter((e): e is Extract<BrainEvent, { t: 'info' }> => e.t === 'info').at(-1)?.info
const delisted = (events: BrainEvent[]) => events.filter((e) => e.t === 'delisted') as Array<{ t: 'delisted'; 模型?: string; 思考?: string }>

/** 把桌面层文件的修改时间往后推：测试里几毫秒内连着改，靠它稳定地让接头看出「你后来改过」。 */
function touchLater(file: string): void {
  const later = new Date(Date.now() + 5000)
  fs.utimesSync(file, later, later)
}

describe('DeepSeek Harness：没打开面板也要用当下的默认（意见 1、23）', () => {
  async function dshFixture(opts: { desktop?: boolean; default?: object; env?: Record<string, string> } = {}) {
    const f = fakeEnv(opts.env)
    const dir = fs.mkdtempSync(path.join(path.dirname(f.log), 'dsh-'))
    const defaultFile = path.join(dir, 'default.json')
    if (opts.default) fs.writeFileSync(defaultFile, JSON.stringify(opts.default))
    const desktopPatch = path.join(dir, 'yours', 'profiles', 'desktop', 'cordis.patch.yml')
    if (opts.desktop) {
      fs.mkdirSync(path.dirname(desktopPatch), { recursive: true })
      fs.writeFileSync(desktopPatch, '# 桌面版那层配置\n')
    }
    f.env.FAKE_DSH_DEFAULT_FILE = defaultFile
    // 假程序按启动时实际收到的 --patch 决定看不看得到千帆（和真机一样）
    f.env.FAKE_DSH_DESKTOP_ONLY = desktopPatch
    const home = path.join(dir, 'home')
    const creds = path.join(dir, 'creds.yaml')
    fs.writeFileSync(creds, 'x')
    const patch = path.join(dir, 'patch.yml')
    fs.writeFileSync(patch, dshPatch(creds))
    const brain = new DshBrain(FAKE_DSH, f.env, { home, patch, credentials: creds, desktopPatch })
    closers.push(() => brain.close())
    const events: BrainEvent[] = []
    brain.onEvent((e) => events.push(e))
    return { f, brain, events, defaultFile, desktopPatch }
  }

  const QIANFAN = { provider: 'baiduqianfan', model: 'deepseek-v4.1-flash-1017', reasoningEffort: 'medium' }

  async function say(brain: DshBrain, events: BrainEvent[], text: string) {
    const before = events.filter((e) => e.t === 'turn-end').length
    await brain.send(text)
    await until(() => events.filter((e) => e.t === 'turn-end').length > before)
  }

  it('M25 没打开面板、桌面层改了默认：发这一句前先重读，走新的默认', async () => {
    const { f, brain, events, defaultFile, desktopPatch } = await dshFixture({ desktop: true, default: { provider: 'deepseek-official', model: 'deepseek-v4-pro' } })
    await brain.open()
    await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
    // 你在 DeepSeek 桌面版把默认改成千帆，没打开 Crewdeck 的面板
    fs.writeFileSync(defaultFile, JSON.stringify(QIANFAN))
    touchLater(desktopPatch)
    await brain.stale({})
    await brain.setTurnSettings({}, () => false)
    await say(brain, events, '一')
    expect(rows(f, '一轮').at(-1)).toMatchObject({ 供应商: 'baiduqianfan', 模型: 'deepseek-v4.1-flash-1017', 思考: 'medium' })
    // 这次重读确实带上了桌面层（不是凭空猜到的）
    expect(rows(f, '读配置').at(-1)!.参数).toEqual(expect.arrayContaining(['--patch', desktopPatch]))
  })

  it('M26 桌面层在、重读失败：提示并停发，不落回官方按量', async () => {
    const { f, brain, desktopPatch } = await dshFixture({ desktop: true, default: { provider: 'deepseek-official', model: 'deepseek-v4-pro' } })
    await brain.open()
    await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
    f.env.FAKE_DSH_DUMP_FAIL = '1'
    touchLater(desktopPatch)
    await expect(brain.stale({})).rejects.toThrow(/默认模型|没发/)
    expect(rows(f, '一轮')).toHaveLength(0)
  })

  it('M32 没有桌面版、读配置临时失败后故障过去：直接重发能恢复，不用打开面板', async () => {
    const { f, brain, events } = await dshFixture({ desktop: false, default: undefined })
    f.env.FAKE_DSH_DUMP_FAIL = '1'
    await brain.open()
    await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
    await expect(brain.setTurnSettings({}, () => false)).rejects.toThrow(/默认模型|没发/)
    expect(rows(f, '一轮')).toHaveLength(0)
    // 故障过去，直接重发（没有打开面板）
    delete f.env.FAKE_DSH_DUMP_FAIL
    await brain.setTurnSettings({}, () => false)
    await say(brain, events, '一')
    expect(rows(f, '一轮').at(-1)).toMatchObject({ 供应商: 'deepseek-official', 模型: 'deepseek-flash' })
  })

  it('M26c 桌面层删掉后读配置失败：提示并停发，不再沿用旧千帆', async () => {
    const { f, brain, events, desktopPatch } = await dshFixture({ desktop: true, default: { provider: 'baiduqianfan', model: 'deepseek-v4.1-flash-1017', reasoningEffort: 'medium' } })
    await brain.open()
    await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
    await brain.setTurnSettings({}, () => false)
    await say(brain, events, '一')
    expect(rows(f, '一轮').at(-1)).toMatchObject({ 供应商: 'baiduqianfan', 模型: 'deepseek-v4.1-flash-1017' })
    // 桌面层删掉，同时读配置失败：分不清是没配过还是读不了，停发、不猜
    fs.rmSync(desktopPatch)
    f.env.FAKE_DSH_DUMP_FAIL = '1'
    await expect(brain.stale({})).rejects.toThrow(/默认模型|没发/)
    expect(rows(f, '一轮')).toHaveLength(1)
  })

  it('M26b 读配置的命令已经发出、桌面层才第一次出现：这次官方结果作废，重读后的第一句走千帆', async () => {
    const f = fakeEnv()
    const dir = fs.mkdtempSync(path.join(path.dirname(f.log), 'dsh-'))
    const defaultFile = path.join(dir, 'default.json')
    fs.writeFileSync(defaultFile, JSON.stringify(QIANFAN))
    const desktopPatch = path.join(dir, 'yours', 'profiles', 'desktop', 'cordis.patch.yml')
    f.env.FAKE_DSH_DEFAULT_FILE = defaultFile
    f.env.FAKE_DSH_DESKTOP_ONLY = desktopPatch
    f.env.FAKE_DSH_DUMP_DELAY = '400'
    const home = path.join(dir, 'home')
    const creds = path.join(dir, 'creds.yaml')
    fs.writeFileSync(creds, 'x')
    const patch = path.join(dir, 'patch.yml')
    fs.writeFileSync(patch, dshPatch(creds))
    const brain = new DshBrain(FAKE_DSH, f.env, { home, patch, credentials: creds, desktopPatch })
    closers.push(() => brain.close())
    const events: BrainEvent[] = []
    brain.onEvent((e) => events.push(e))
    // 读配置的命令还在跑（要 400ms），这时才第一次在桌面版配好千帆
    const opening = brain.open()
    await until(() => rows(f, '读配置').length === 1)
    fs.mkdirSync(path.dirname(desktopPatch), { recursive: true })
    fs.writeFileSync(desktopPatch, '# 第一次配桌面版\n')
    await opening
    await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
    await brain.setTurnSettings({}, () => false)
    await say(brain, events, '一')
    expect(rows(f, '一轮').at(-1)).toMatchObject({ 供应商: 'baiduqianfan', 模型: 'deepseek-v4.1-flash-1017', 思考: 'medium' })
    expect(rows(f, '读配置').length).toBeGreaterThanOrEqual(2)
    expect(rows(f, '读配置').at(-1)!.参数).toEqual(expect.arrayContaining(['--patch', desktopPatch]))
  })

  it('M25b 桌面默认是 @ 开头的模型 ID：照它发，不落回官方', async () => {
    const dir = fs.mkdtempSync(path.join(path.dirname(fakeEnv().log), 'cat-'))
    const catalog = path.join(dir, 'catalog.json')
    const MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast'
    fs.writeFileSync(catalog, JSON.stringify([
      { provider: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'deepseek-flash', name: 'Flash' }] },
      { provider: 'cf', name: 'Cloudflare', models: [{ id: MODEL, name: 'Llama' }] }
    ]))
    const { f, brain, events } = await dshFixture({ desktop: true, default: { provider: 'cf', model: MODEL }, env: { FAKE_DSH_CATALOG_FILE: catalog } })
    await brain.open()
    await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
    await brain.setTurnSettings({}, () => false)
    await say(brain, events, '一')
    expect(rows(f, '一轮').at(-1)).toMatchObject({ 供应商: 'cf', 模型: MODEL })
  })

  it('M25c 桌面默认读不懂：提示并停发，不把「读不懂」当成没设默认', async () => {
    const { f, brain } = await dshFixture({ desktop: true, default: { provider: 'cf', model: '!bad model' } })
    await brain.open()
    await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
    await expect(brain.stale({})).rejects.toThrow(/默认模型|没发/)
    expect(rows(f, '一轮')).toHaveLength(0)
  })

  it('M25e 读配置期间桌面层被换成目录、随后又读不了：提示并停发', async () => {
    const { f, brain, desktopPatch } = await dshFixture({ desktop: true, default: { provider: 'baiduqianfan', model: 'deepseek-v4.1-flash-1017' }, env: { FAKE_DSH_DUMP_DELAY: '400' } })
    const opening = brain.open()
    await until(() => rows(f, '读配置').length === 1)
    fs.rmSync(desktopPatch)
    fs.mkdirSync(desktopPatch)
    await opening
    await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
    // 这次读取从可查变成查不了；后面的读也失败（不是「从没配过桌面版」）
    fs.rmSync(desktopPatch, { recursive: true, force: true })
    f.env.FAKE_DSH_DUMP_FAIL = '1'
    await expect(brain.stale({})).rejects.toThrow(/默认模型|没发/)
    expect(rows(f, '一轮')).toHaveLength(0)
  })

  it('M25d 桌面层文件变成读不了（目录）：提示并停发', async () => {
    const { f, brain, desktopPatch } = await dshFixture({ desktop: true, default: { provider: 'deepseek-official', model: 'deepseek-v4-pro' } })
    await brain.open()
    await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
    fs.rmSync(desktopPatch)
    fs.mkdirSync(desktopPatch)
    await expect(brain.stale({})).rejects.toThrow(/配置文件|默认模型|没发/)
    expect(rows(f, '一轮')).toHaveLength(0)
  })

  it('M30 配置读到千帆、恢复会话却没回目录：官方收到零条；恢复后重试才发千帆', async () => {
    const place = tempPlace()
    const f = fakeEnv()
    const dir = writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 主脑: 'dsh', 能换成: [], 工作目录: '{根}/项目' }), '我是甲员工。')
    fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
    acceptGuard(place, '甲')
    const dshDir = fs.mkdtempSync(path.join(path.dirname(f.log), 'dsh-'))
    const defaultFile = path.join(dshDir, 'default.json')
    fs.writeFileSync(defaultFile, JSON.stringify({ provider: 'deepseek-official', model: 'deepseek-v4-pro' }))
    const desktopPatch = path.join(dshDir, 'yours', 'profiles', 'desktop', 'cordis.patch.yml')
    const resumeNoConfig = path.join(dshDir, 'resume-no-config')
    f.env.FAKE_DSH_DEFAULT_FILE = defaultFile
    f.env.FAKE_DSH_DESKTOP_ONLY = desktopPatch
    f.env.FAKE_DSH_RESUME_NO_CONFIG_FILE = resumeNoConfig
    const home = path.join(dshDir, 'home')
    const creds = path.join(dshDir, 'creds.yaml')
    fs.writeFileSync(creds, 'x')
    const patch = path.join(dshDir, 'patch.yml')
    fs.writeFileSync(patch, dshPatch(creds))
    const paths = { home, patch, credentials: creds, desktopPatch }
    relay = new Relay(place, () => new DshBrain(FAKE_DSH, f.env, paths), () => undefined)
    const turns = () => rows(f, '一轮')

    await relay.send('甲', '起点')
    await until(() => turns().length === 1)
    await until(() => relay!.status('甲') === '空闲')
    // 桌面版第一次配千帆（刷新已经读到它），恢复会话这次偏偏没回目录
    fs.mkdirSync(path.dirname(desktopPatch), { recursive: true })
    fs.writeFileSync(desktopPatch, '# 千帆\n')
    fs.writeFileSync(defaultFile, JSON.stringify(QIANFAN))
    await relay.refreshModels('甲')
    fs.writeFileSync(resumeNoConfig, '1')
    await expect(relay.send('甲', '二')).rejects.toThrow(/默认模型|没发/)
    expect(turns()).toHaveLength(1)
    // 目录恢复后重试：接回同一段会话，这一句走千帆
    fs.rmSync(resumeNoConfig, { force: true })
    await relay.send('甲', '三')
    await until(() => turns().length === 2)
    await until(() => relay!.status('甲') === '空闲')
    expect(turns().at(-1)).toMatchObject({ 供应商: 'baiduqianfan', 模型: 'deepseek-v4.1-flash-1017', 思考: 'medium' })
    expect(turns()[0]!.会话).toBe(turns()[1]!.会话)
  })
})

describe('Antigravity：同一进程换了目录，旧默认和手选都下架（意见 20）', () => {
  it('M28 不发给列表第一项，先问它现在的默认 gemini-d，提示仍是「用默认」', async () => {
    const f = fakeEnv()
    const dir = fs.mkdtempSync(path.join(path.dirname(f.log), 'agy-'))
    const modelsFile = path.join(dir, 'models.txt')
    const defaultFile = path.join(dir, 'default.json')
    fs.writeFileSync(modelsFile, 'gemini-a:A,gemini-b:B')
    fs.writeFileSync(defaultFile, JSON.stringify({ model: 'gemini-a' }))
    f.env.FAKE_AGY_MODELS_FILE = modelsFile
    f.env.FAKE_AGY_DEFAULT_MODEL_FILE = defaultFile
    const brain = new AgyBrain(FAKE_AGY, f.env, { usage: path.join(dir, '用量'), defaultsFile: path.join(dir, 'agy-defaults.json') })
    closers.push(() => brain.close())
    const events: BrainEvent[] = []
    brain.onEvent((e) => events.push(e))
    await brain.open()
    await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
    await brain.setTurnSettings!({ 模型: 'gemini-b' }, () => false)
    // 不重开、同一个进程里收到新目录：旧默认和手选都下架，新默认是 gemini-d
    fs.writeFileSync(modelsFile, 'gemini-c:C,gemini-d:D')
    fs.writeFileSync(defaultFile, JSON.stringify({ model: 'gemini-d' }))
    await brain.refreshModels!()
    await brain.setTurnSettings!({ 模型: 'gemini-b' }, () => false)
    expect(delisted(events).at(-1)).toMatchObject({ 模型: 'gemini-b' })
    expect(lastInfo(events)).toMatchObject({ 模型: 'gemini-d', 默认模型: 'gemini-d' })
    // 它是问过默认的（临时会话），不是直接拿列表第一项
    expect(rows(f, '新会话')).toHaveLength(2)
    expect(rows(f, '关会话')).toHaveLength(1)
  })

  it('M28b 临时会话问到的默认只在它那份新目录里：用它、在原会话切过去并核对回执', async () => {
    const f = fakeEnv()
    const dir = fs.mkdtempSync(path.join(path.dirname(f.log), 'agy-'))
    const modelsFile = path.join(dir, 'models.txt')
    const defaultFile = path.join(dir, 'default.json')
    fs.writeFileSync(modelsFile, 'gemini-a:A,gemini-b:B')
    fs.writeFileSync(defaultFile, JSON.stringify({ model: 'gemini-a' }))
    f.env.FAKE_AGY_MODELS_FILE = modelsFile
    f.env.FAKE_AGY_DEFAULT_MODEL_FILE = defaultFile
    const brain = new AgyBrain(FAKE_AGY, f.env, { usage: path.join(dir, '用量'), defaultsFile: path.join(dir, 'agy-defaults.json') })
    closers.push(() => brain.close())
    const events: BrainEvent[] = []
    brain.onEvent((e) => events.push(e))
    await brain.open()
    await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
    await brain.setTurnSettings!({ 模型: 'gemini-b' }, () => false)
    // 刷新先看到 c/d；发话前 agy 又换了目录，默认 gemini-e 只出现在临时会话的回执里
    fs.writeFileSync(modelsFile, 'gemini-c:C,gemini-d:D')
    fs.writeFileSync(defaultFile, JSON.stringify({ model: 'gemini-d' }))
    await brain.refreshModels!()
    fs.writeFileSync(modelsFile, 'gemini-c:C,gemini-d:D,gemini-e:E')
    fs.writeFileSync(defaultFile, JSON.stringify({ model: 'gemini-e' }))
    await brain.setTurnSettings!({ 模型: 'gemini-b' }, () => false)
    expect(delisted(events).at(-1)).toMatchObject({ 模型: 'gemini-b' })
    expect(lastInfo(events)).toMatchObject({ 模型: 'gemini-e', 默认模型: 'gemini-e' })
  })
})

describe('Codex：面板刷新期间发话（意见 22）', () => {
  const model = (id: string, efforts: string[], def = false) => ({
    id, model: id, displayName: id, description: '', hidden: false, isDefault: def,
    defaultReasoningEffort: efforts[0], supportedReasoningEfforts: efforts.map((reasoningEffort) => ({ reasoningEffort }))
  })

  function codexRelay(delayMs = '600') {
    const place = tempPlace()
    const f = fakeEnv()
    const dir = writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 主脑: 'codex', 能换成: [], 工作目录: '{根}/项目' }), '我是甲员工。')
    fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
    acceptGuard(place, '甲')
    const slow = path.join(place.state, 'codex-slow')
    const modelsFile = path.join(place.state, 'codex-models.json')
    const defaultFile = path.join(place.state, 'codex-default.json')
    const listHang = path.join(place.state, 'codex-list-hang')
    const configHang = path.join(place.state, 'codex-config-hang')
    f.env.FAKE_CODEX_CONFIG_DELAY_FILE = slow
    f.env.FAKE_CODEX_CONFIG_DELAY = delayMs
    f.env.FAKE_CODEX_MODELS_FILE = modelsFile
    f.env.FAKE_CODEX_DEFAULT_FILE = defaultFile
    f.env.FAKE_CODEX_MODELS_HANG_FILE = listHang
    f.env.FAKE_CODEX_CONFIG_HANG_FILE = configHang
    fs.writeFileSync(defaultFile, JSON.stringify({ model: 'gpt-fake-default', effort: 'medium' }))
    fs.writeFileSync(modelsFile, JSON.stringify([
      model('gpt-fake-default', ['low', 'medium', 'high'], true),
      model('gpt-fake-big', ['high'])
    ]))
    relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, f.env), () => undefined)
    const turns = () => rows(f, '一轮')
    const marks = () => readLog(dir).entries.filter((e) => e.类 === '标记').map((e) => String(e.内容))
    return { place, f, dir, slow, modelsFile, defaultFile, listHang, configHang, turns, marks }
  }

  async function toNewDefault(o: ReturnType<typeof codexRelay>) {
    fs.writeFileSync(o.defaultFile, JSON.stringify({ model: 'gpt-fake-big', effort: 'high' }))
    fs.writeFileSync(o.modelsFile, JSON.stringify([
      model('gpt-fake-default', ['low', 'medium', 'high']),
      model('gpt-fake-big', ['high'], true)
    ]))
  }

  it('M29 刷新还没回来就发话：先等它读完，用新默认；下架提示和实发参数一致', async () => {
    const o = codexRelay()
    writeBrainSetting(o.dir, 'codex', { 思考: 'medium' })
    await relay!.send('甲', '起点')
    await until(() => o.turns().length === 1)
    await until(() => relay!.status('甲') === '空闲')
    await toNewDefault(o)
    fs.writeFileSync(o.slow, '1')
    const refreshing = relay!.refreshModels('甲')
    await relay!.send('甲', '二')
    await until(() => o.turns().length === 2)
    expect(o.turns()[1]!.参数).toMatchObject({ model: 'gpt-fake-big', effort: 'high' })
    expect(o.marks().some((m) => m.includes('思考等级 medium 已下架'))).toBe(true)
    await refreshing
  })

  it('M29 等待刷新时点停下：不再发这一句（turn/start 零次）', async () => {
    const o = codexRelay()
    await relay!.send('甲', '起点')
    await until(() => o.turns().length === 1)
    await until(() => relay!.status('甲') === '空闲')
    fs.writeFileSync(o.slow, '1')
    const before = rows(o.f, '读配置延迟').length
    const refreshing = relay!.refreshModels('甲')
    const sending = relay!.send('甲', '二')
    await until(() => rows(o.f, '读配置延迟').length > before)
    await relay!.stop('甲')
    await sending
    await refreshing
    await new Promise((r) => setTimeout(r, 300))
    expect(o.turns()).toHaveLength(1)
  })

  it('M29b 列表不回、配置不回都按总时限放行；回执恢复后下一次刷新能拿到新默认', async () => {
    const o = codexRelay()
    const { listHang, configHang } = o
    await relay!.send('甲', '起点')
    await until(() => o.turns().length === 1)
    await until(() => relay!.status('甲') === '空闲')

    // 列表一直不回：刷新必须在总时限内结束，发话用旧默认照发
    await toNewDefault(o)
    fs.writeFileSync(listHang, '1')
    const t1 = Date.now()
    await relay!.refreshModels('甲')
    expect(Date.now() - t1).toBeLessThan(12000)
    await relay!.send('甲', '列表不回')
    await until(() => o.turns().length === 2)
    await until(() => relay!.status('甲') === '空闲')
    expect((o.turns()[1]!.参数 as Record<string, unknown>).model ?? 'gpt-fake-default').toBe('gpt-fake-default')
    fs.rmSync(listHang, { force: true })

    // 配置一直不回：同样放行，用旧默认
    fs.writeFileSync(configHang, '1')
    const t2 = Date.now()
    await relay!.refreshModels('甲')
    expect(Date.now() - t2).toBeLessThan(12000)
    await relay!.send('甲', '配置不回')
    await until(() => o.turns().length === 3)
    await until(() => relay!.status('甲') === '空闲')
    expect((o.turns()[2]!.参数 as Record<string, unknown>).model ?? 'gpt-fake-default').toBe('gpt-fake-default')
    fs.rmSync(configHang, { force: true })

    // 都恢复后：下一次刷新拿到新默认，下一句就用它
    await relay!.refreshModels('甲')
    await relay!.send('甲', '恢复')
    await until(() => o.turns().length === 4)
    await until(() => relay!.status('甲') === '空闲')
    expect(o.turns()[3]!.参数).toMatchObject({ model: 'gpt-fake-big', effort: 'high' })
  })

  it('M29c 真改了 Codex 的 config.toml、刷新期间发话：重启后的读配置也有时限，不挂住', async () => {
    const o = codexRelay('9000')
    const cfg = path.join(process.env.CODEX_HOME!, 'config.toml')
    fs.mkdirSync(path.dirname(cfg), { recursive: true })
    const had = fs.existsSync(cfg) ? fs.readFileSync(cfg, 'utf8') : undefined
    fs.writeFileSync(cfg, 'model = "gpt-fake-default"\n')
    closers.push(() => {
      if (had === undefined) fs.rmSync(cfg, { force: true })
      else fs.writeFileSync(cfg, had)
    })
    await relay!.send('甲', '起点')
    await until(() => o.turns().length === 1)
    await until(() => relay!.status('甲') === '空闲')
    // 真改了 Codex 的配置文件：Relay 会重开进程再接回会话；配置回执要 9 秒
    await toNewDefault(o)
    fs.writeFileSync(cfg, 'model = "gpt-fake-big"\n')
    fs.writeFileSync(o.slow, '1')
    const t0 = Date.now()
    await relay!.send('甲', '二')
    await until(() => o.turns().length === 2)
    expect(Date.now() - t0).toBeLessThan(7000)
    expect(rows(o.f, '环境').length).toBeGreaterThanOrEqual(2)
    expect(o.turns()[1]).toMatchObject({ 实际模型: 'gpt-fake-big', 实际思考: 'high' })
  })

  it('M29d 列表读到了、配置超时：这次刷新整份不发布，不混用新列表和旧默认', async () => {
    const o = codexRelay()
    writeBrainSetting(o.dir, 'codex', { 模型: 'gpt-fake-big', 思考: 'high' })
    await relay!.send('甲', '起点')
    await until(() => o.turns().length === 1)
    await until(() => relay!.status('甲') === '空闲')
    // 新列表里只剩 medium、没有手选的 big；配置回执一直不回
    fs.writeFileSync(o.modelsFile, JSON.stringify([model('gpt-fake-default', ['medium'], true)]))
    fs.writeFileSync(o.configHang, '1')
    await relay!.refreshModels('甲')
    await relay!.send('甲', '二')
    await until(() => o.turns().length === 2)
    await until(() => relay!.status('甲') === '空闲')
    expect(o.turns()[1]).toMatchObject({ 实际模型: 'gpt-fake-big', 实际思考: 'high' })
    expect(o.marks().some((m) => m.includes('已下架'))).toBe(false)
  })
})

describe('换大脑时别让旧接头拦住这一句（首审意见 5）', () => {
  it('M31 主脑已改成 Codex、旧 DeepSeek 又读不到默认：这一句照常交给 Codex', async () => {
    const place = tempPlace()
    const dshF = fakeEnv()
    const codexF = fakeEnv()
    const dir = writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 主脑: 'dsh', 能换成: [], 工作目录: '{根}/项目' }), '我是甲员工。')
    fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
    acceptGuard(place, '甲')
    const dshDir = fs.mkdtempSync(path.join(path.dirname(dshF.log), 'dsh-'))
    const defaultFile = path.join(dshDir, 'default.json')
    fs.writeFileSync(defaultFile, JSON.stringify({ provider: 'deepseek-official', model: 'deepseek-v4-pro' }))
    const desktopPatch = path.join(dshDir, 'yours', 'profiles', 'desktop', 'cordis.patch.yml')
    fs.mkdirSync(path.dirname(desktopPatch), { recursive: true })
    fs.writeFileSync(desktopPatch, '# 桌面版\n')
    dshF.env.FAKE_DSH_DEFAULT_FILE = defaultFile
    dshF.env.FAKE_DSH_DESKTOP_ONLY = desktopPatch
    const home = path.join(dshDir, 'home')
    const creds = path.join(dshDir, 'creds.yaml')
    fs.writeFileSync(creds, 'x')
    const patch = path.join(dshDir, 'patch.yml')
    fs.writeFileSync(patch, dshPatch(creds))
    const paths = { home, patch, credentials: creds, desktopPatch }
    const codexDefault = path.join(dshDir, 'codex-default.json')
    fs.writeFileSync(codexDefault, JSON.stringify({ model: 'gpt-fake-default', effort: 'medium' }))
    codexF.env.FAKE_CODEX_DEFAULT_FILE = codexDefault
    relay = new Relay(place, (_id, brain) => brain === 'dsh' ? new DshBrain(FAKE_DSH, dshF.env, paths) : new CodexBrain(FAKE_CODEX, codexF.env), () => undefined)

    await relay.send('甲', '起点')
    await until(() => rows(dshF, '一轮').length === 1)
    await until(() => relay!.status('甲') === '空闲')
    // 员工的主脑改成 Codex 并重新过目；旧 DeepSeek 这时配置读失败、桌面层又被改过
    const cfgFile = path.join(dir, '员工.json')
    const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8')) as Record<string, unknown>
    cfg.主脑 = 'codex'
    fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2))
    acceptGuard(place, '甲')
    dshF.env.FAKE_DSH_DUMP_FAIL = '1'
    touchLater(desktopPatch)
    await relay.send('甲', '二')
    await until(() => rows(codexF, '一轮').length === 1)
    expect(rows(dshF, '一轮')).toHaveLength(1)
    expect(rows(codexF, '一轮')[0]!.内容).toBe('二')
  })
})
