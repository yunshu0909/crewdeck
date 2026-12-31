import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { ClaudeBrain } from '../../src/main/brains/claude'
import type { ClaudeChoices } from '../../src/main/brains/claude-models'
import { CodexBrain } from '../../src/main/brains/codex'
import { DshBrain, dshPatch } from '../../src/main/brains/dsh'
import * as lifecycle from '../../src/main/brains/lifecycle'
import type { Brain } from '../../src/main/brains/types'
import { forgetLogin } from '../../src/main/brains/wait'
import { connectivity } from '../../src/main/connectivity'
import { appendEntry, readLog } from '../../src/main/conversation/log'
import { acceptGuard } from '../../src/main/employees/guard'
import { writeBrainSetting } from '../../src/main/employees/brain-settings'
import { assertUsable } from '../../src/main/service'
import { Relay } from '../../src/main/relay'
import type { SwitchRoute } from '../../src/shared/types'
import { FAKE_CODEX, fakeEnv, until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// #156 换大脑不用等。编号照 需求对齐：动-01、规-01、规-02、留-02。

const fake = (n: string) => fileURLToPath(new URL('../fakes/' + n, import.meta.url))
const cap = (lifecycle as { OLD_WRITER?: { ms: number } }).OLD_WRITER ?? { ms: 0 }, capMs = cap.ms
const list = (lifecycle as { LIST_WAIT?: { ms: number } }).LIST_WAIT ?? { ms: 0 }, listMs = list.ms
const valid = '## 手上的活\n交接事名\n\n## 最近委托和没定的事\n等确定\n\n## 最近几轮原话\n原话\n\n## 更多去哪看\n记录'
let relay: Relay | undefined
afterEach(async () => {
  cap.ms = capMs
  list.ms = listMs
  await relay?.shutdown()
  relay = undefined
})

function office(brain: 'codex' | 'claude' | 'agy', extra: Record<string, string> = {}, agy?: Brain) {
  const place = tempPlace(), f = fakeEnv(extra), home = path.join(f.mark, '..')
  const hang = path.join(home, '不回'), claude = path.join(home, 'claude.mjs')
  // 「不回」在时一起来就不出声：演 Claude 用不了
  fs.writeFileSync(claude, `#!/usr/bin/env node\nimport fs from 'node:fs'\nif (fs.existsSync(${JSON.stringify(hang + '-坏了')})) process.exit(1)\nwhile (fs.existsSync(${JSON.stringify(hang)})) await new Promise(r => setTimeout(r, 50))\nawait import(${JSON.stringify(fake('fake-claude.mjs'))})\n`, { mode: 0o755 })
  const creds = path.join(home, 'creds.yaml'), patch = path.join(home, 'p.yml')
  fs.writeFileSync(creds, 'x')
  fs.writeFileSync(patch, dshPatch(creds))
  const dir = writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 主脑: brain, 能换成: ['claude', 'codex', 'dsh', 'agy'].filter((x) => x !== brain), 工作目录: '{根}/项目' }), '我是甲')
  acceptGuard(place, '甲')
  fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
  const again = (at: typeof place, opts?: ConstructorParameters<typeof Relay>[3]) => new Relay(at, (_id, b) => b === 'claude' ? new ClaudeBrain(claude, f.env) : b === 'agy' ? agy!
    : b === 'dsh' ? new DshBrain(fake('fake-dsh.mjs'), f.env, { home: path.join(home, 'h'), patch, credentials: creds }) : new CodexBrain(FAKE_CODEX, f.env), () => undefined, opts)
  relay = again(place)
  const routes: SwitchRoute[] = [], controller = new AbortController()
  const connection = { controller, handover: (r?: SwitchRoute) => { if (r) routes.push(r) } }
  return { f, dir, place, state: place.state, again, hang, routes, controller, connection }
}
const talk = async (n: number) => {
  for (let i = 0; i < n; i++) {
    await relay!.send('甲', `第 ${i} 件事，说得长一点 `.repeat(20))
    await until(() => relay!.status('甲') === '空闲')
  }
}
const said = (dir: string) => readLog(dir).entries.filter((e) => e.类 === '员工').map((e) => String(e.内容))

it('动-01.3 规-01 Claude 一直没连上：换 Codex 不等它，交接由 Codex 写，下一句由 Codex 答', async () => {
  const L = office('claude', { FAKE_HANDOFF_BODY: valid })
  for (let i = 0; i < 6; i++) appendEntry(L.dir, '你', `这一句比较长的原话 ${i} `.repeat(30))
  fs.writeFileSync(L.hang, '')
  const preparing = relay!.prepare('甲')
  await new Promise((r) => setTimeout(r, 300))
  const t = Date.now()
  await relay!.switchBrain('甲', 'codex', undefined, L.connection)
  expect(Date.now() - t).toBeLessThan(6000)
  expect(L.routes.map((r) => [r.阶段, r.中间])).toEqual([['connecting', 'Codex 写交接'], ['handover', 'Codex 写交接']])
  await preparing
  await relay!.send('甲', '换好以后说一句')
  await until(() => relay!.status('甲') === '空闲')
  expect(said(L.dir).join()).toContain('换好以后说一句')
  expect(relay!.info('甲')?.脑).toBe('codex')
}, 45000)

it('规-01 Claude 刚才已经没连上：换 Codex 也不再叫它写交接', async () => {
  const L = office('claude', { FAKE_HANDOFF_BODY: valid })
  await talk(4)
  await relay!.shutdown()
  const place = { root: path.dirname(path.dirname(L.dir)), state: L.state }
  forgetLogin('claude') // 记着的登录不算，真去叫它一次
  fs.writeFileSync(L.hang + '-坏了', '')
  relay = L.again(place)
  expect((await relay.prepare('甲'))?.登录).toBe('没登录')
  await relay.switchBrain('甲', 'codex', undefined, L.connection)
  expect(L.routes.map((r) => r.中间)).toEqual(['Codex 写交接', 'Codex 写交接'])
}, 45000)

it('动-01.3a 放手以后又取消：还是 Claude，它好了照样能说话', async () => {
  const L = office('claude', { FAKE_CODEX_ACCOUNT_DELAY: '600000' })
  fs.writeFileSync(L.hang, '')
  void relay!.prepare('甲')
  await new Promise((r) => setTimeout(r, 300))
  const switching = relay!.switchBrain('甲', 'codex', undefined, L.connection)
  await new Promise((r) => setTimeout(r, 500))
  L.controller.abort()
  await switching
  expect(relay!.status('甲')).toBe('空闲')
  fs.rmSync(L.hang)
  await relay!.send('甲', '取消以后说一句')
  await until(() => relay!.status('甲') === '空闲')
  expect(relay!.info('甲')?.脑).toBe('claude')
  expect(said(L.dir).join()).toContain('取消以后说一句')
}, 45000)

it('规-02 旧的那家连着但写不完：到点改由新的那家写', async () => {
  expect(capMs).toBe(30000)
  cap.ms = 400
  const wait = path.join(tempPlace().root, '一直写')
  fs.writeFileSync(wait, '')
  const L = office('codex', { FAKE_HANDOFF_BODY: valid, FAKE_HANDOFF_WAIT: wait, FAKE_CODEX_THREAD_ID: '0d2f1c3e-6a4b-4c5d-8e9f-a0b1c2d3e4f5' })
  await talk(4)
  const t = Date.now()
  await relay!.switchBrain('甲', 'claude', undefined, L.connection)
  expect(Date.now() - t).toBeLessThan(8000)
  expect(L.routes.map((r) => r.中间)).toEqual(['Codex 写交接', 'Codex 写交接', 'Claude Code 补写交接'])
}, 45000)

it('留-02 面板没写要单独收费、连上才发现：不换、不写交接；写明了才换', async () => {
  const defaults = path.join(tempPlace().root, 'default.json')
  fs.writeFileSync(defaults, JSON.stringify({ provider: 'baiduqianfan', model: 'deepseek-v4.1-flash-1017', reasoningEffort: 'medium' }))
  const L = office('codex', { FAKE_DSH_DEFAULT_FILE: defaults })
  await talk(1)
  await expect(relay!.switchBrain('甲', 'dsh', {}, { ...L.connection, shown: '' })).rejects.toThrow('单独收费')
  expect(relay!.info('甲')?.脑).toBe('codex')
  expect(L.routes.map((r) => r.阶段)).toEqual(['connecting'])
  expect(fs.existsSync(path.join(L.dir, '交接'))).toBe(false)
  const shown = (await relay!.switchOptions('甲', 'dsh')).models.find((m) => m.默认)!.id
  await relay!.switchBrain('甲', 'dsh', {}, { ...L.connection, shown })
  expect(relay!.info('甲')?.脑).toBe('dsh')
}, 45000)

it('旧的那家是 Antigravity、换的时候放手：不把「你停下了」当成它起不来的原因', async () => {
  const agy = { id: 'agy', open: () => new Promise(() => undefined), onEvent: () => undefined, close: () => undefined } as unknown as Brain
  const L = office('agy', { FAKE_CODEX_ACCOUNT_DELAY: '600000' }, agy)
  const preparing = relay!.prepare('甲')
  await new Promise((r) => setTimeout(r, 100))
  const switching = relay!.switchBrain('甲', 'codex', undefined, L.connection)
  await preparing
  L.controller.abort()
  await switching
  expect(relay!.startError('甲')).toBeUndefined()
}, 45000)

it('动-01.4 正在切到单独收费的模型时发的话，记的是发给它；取消以后停着，不发给原来那家', async () => {
  const L = office('codex')
  await talk(1)
  forgetLogin('claude')
  fs.writeFileSync(L.hang, '')
  const switching = relay!.switchBrain('甲', 'claude', { 模型: 'deepseek/deepseek-flash' }, L.connection)
  expect(await relay!.submit('甲', '发给收费的那家')).toEqual({ 已入队: true })
  L.controller.abort()
  await switching
  await until(() => relay!.queueState('甲').队列[0]?.状态 === '还没发')
  expect(relay!.queueState('甲').队列[0]).toMatchObject({ 文字: '发给收费的那家', 可发: true })
  expect(said(L.dir).join()).not.toContain('发给收费的那家')
}, 45000)

/** 还是原来那家、没写交接、话停在「还没发」。 */
const stayed = (L: ReturnType<typeof office>, brain: string, text: string) => {
  expect(relay!.effective({ ...rec(L) }).脑).toBe(brain)
  expect(fs.existsSync(path.join(L.dir, '交接'))).toBe(false)
  expect(relay!.queueState('甲').队列).toMatchObject([{ 文字: text, 状态: '还没发', 可发: true }])
  expect(said(L.dir).join()).not.toContain(text)
}
const rec = (L: ReturnType<typeof office>) => assertUsable(L.place, '甲')
const prompts = (L: ReturnType<typeof office>) => JSON.stringify(L.f.read())

it('动-01.4 DeepSeek 的列表到点没读到：不换，话留着，哪家都没收到（审核 1-1）', async () => {
  expect(listMs).toBe(25000)
  list.ms = 1500
  const L = office('codex', { FAKE_DSH_NEW_DELAY: '3000' })
  await talk(1)
  const switching = relay!.switchBrain('甲', 'dsh', { 模型: 'deepseek-flash' }, { ...L.connection, shown: '' })
  await relay!.submit('甲', '目录没读到时说的')
  await expect(switching).rejects.toThrow('没读到 DeepSeek Harness 现在能选的模型')
  await new Promise((r) => setTimeout(r, 300))
  stayed(L, 'codex', '目录没读到时说的')
  expect(prompts(L)).not.toContain('目录没读到时说的')
}, 60000)

it('动-01.4 Codex 报回来的列表是空的：不换，话留着（审核 1-1）', async () => {
  const file = path.join(tempPlace().root, 'models.json')
  fs.writeFileSync(file, '[]')
  const L = office('claude', { FAKE_CODEX_MODELS_FILE: file })
  await talk(1)
  const switching = relay!.switchBrain('甲', 'codex', { 模型: 'gpt-fake-mini' }, { ...L.connection, shown: '' })
  await relay!.submit('甲', '列表空着时说的')
  await expect(switching).rejects.toThrow('没读到 Codex 现在能选的模型')
  await new Promise((r) => setTimeout(r, 300))
  stayed(L, 'claude', '列表空着时说的')
}, 45000)

it('动-01.4 排着队关掉应用、DeepSeek 的默认从官方改成单独收费的：重开后停着说清楚，点「发出去」才发，只发一次（审核 1-1）', async () => {
  const defaults = path.join(tempPlace().root, 'default.json')
  const use = (provider: string, model: string) => fs.writeFileSync(defaults, JSON.stringify({ provider, model, reasoningEffort: 'medium' }))
  use('deepseek-official', 'deepseek-flash')
  const L = office('dsh' as 'codex', { FAKE_DSH_DEFAULT_FILE: defaults })
  await talk(1)
  const blocked = vi.spyOn(connectivity, 'blocked', 'get').mockReturnValue(true)
  try {
    await relay!.submit('甲', '排队等着的这句')
    await relay!.shutdown()
    use('baiduqianfan', 'deepseek-v4.1-flash-1017')
    relay = L.again(L.place)
    relay.startup()
    blocked.mockReturnValue(false)
    relay.networkChanged()
    await until(() => relay!.queueState('甲').队列[0]?.状态 === '还没发')
    expect(relay.queueState('甲').队列[0]).toMatchObject({ 可发: true, 原因: expect.stringContaining('baiduqianfan/deepseek-v4.1-flash-1017') })
    expect(prompts(L)).not.toContain('排队等着的这句')
    await relay.queueAction('甲', relay.queueState('甲').队列[0]!.id, 'send')
    await until(() => relay!.status('甲') === '空闲')
    expect(relay.queueState('甲').队列).toEqual([])
    expect(readLog(L.dir).entries.filter((e) => e.类 === '你' && e.内容 === '排队等着的这句')).toHaveLength(1)
  } finally { blocked.mockRestore() }
}, 60000)

it('动-01.4 一直用着单独收费的 DeepSeek 模型：排队的话照样自动发', async () => {
  const defaults = path.join(tempPlace().root, 'default.json')
  fs.writeFileSync(defaults, JSON.stringify({ provider: 'baiduqianfan', model: 'deepseek-v4.1-flash-1017', reasoningEffort: 'medium' }))
  const L = office('dsh' as 'codex', { FAKE_DSH_DEFAULT_FILE: defaults })
  await talk(1)
  await relay!.send('甲', '分段汇报 先占着')
  await relay!.submit('甲', '排队等着的这句')
  await until(() => readLog(L.dir).entries.some((e) => e.类 === '你' && e.内容 === '排队等着的这句'), 20000)
  await until(() => relay!.status('甲') === '空闲')
  expect(relay!.queueState('甲').队列).toEqual([])
}, 60000)

it('动-01.4 Claude 的列表还在更新就按了切换：等它问完，选的已下架就不换；取消了迟到的结果也不算（审核 1-2）', async () => {
  const L = office('codex')
  await talk(1)
  await relay!.shutdown()
  let 列表 = ['opus', 'sonnet'].map((id) => ({ id, 名字: id, 思考: ['low'] })), answer!: (ok: boolean) => void
  relay = L.again(L.place, {
    claudeModels: (): ClaudeChoices => ({ 列表, 版本: {}, 问到: true }),
    claudeListed: () => new Promise((r) => { answer = r })
  })
  const press = (模型: string, controller = new AbortController()) => {
    const done = relay!.switchBrain('甲', 'claude', { 模型 }, { ...L.connection, controller, shown: '' })
    return { controller, done, settled: done.then(() => '换了', (e: Error) => e.message) }
  }
  const first = press('opus')
  await relay.submit('甲', '等列表时说的')
  await until(() => !!answer)
  expect(relay.isSwitching('甲')).toBe(true)
  列表 = 列表.slice(1)
  answer(true)
  expect(await first.settled).toContain('已经不在列表里')
  stayed(L, 'codex', '等列表时说的')
  answer = undefined!
  const second = press('sonnet')
  await until(() => !!answer)
  second.controller.abort()
  await second.done
  answer(true)
  await new Promise((r) => setTimeout(r, 200))
  stayed(L, 'codex', '等列表时说的')
  answer = undefined!
  const third = press('sonnet')
  await until(() => !!answer)
  answer(false)
  expect(await third.settled).toContain('没读到 Claude Code 现在能选的模型')
  stayed(L, 'codex', '等列表时说的')
  answer = undefined!
  const last = press('sonnet')
  await until(() => !!answer)
  answer(true)
  expect(await last.settled).toBe('换了')
  expect(relay.effective(rec(L)).脑).toBe('claude')
}, 60000)

it('规-02 上一家没连上，不影响换过去以后的这一家：再换时它连着就由它写（审核 1-3）', async () => {
  const L = office('claude', { FAKE_HANDOFF_BODY: valid, FAKE_CODEX_THREAD_ID: '0d2f1c3e-6a4b-4c5d-8e9f-a0b1c2d3e4f5' })
  await talk(4)
  await relay!.shutdown()
  forgetLogin('claude')
  fs.writeFileSync(L.hang + '-坏了', '')
  relay = L.again(L.place)
  await relay.prepare('甲')
  await relay.switchBrain('甲', 'codex', undefined, L.connection)
  fs.rmSync(L.hang + '-坏了')
  await talk(4)
  L.routes.length = 0
  await relay.switchBrain('甲', 'claude', undefined, L.connection)
  expect(L.routes.map((r) => r.中间)).toEqual(['Codex 写交接', 'Codex 写交接'])
}, 60000)

it('规-01 旧的那家没连上、换别家又没换成：再换时还是不找它写（审核 1-3）', async () => {
  const L = office('claude', { FAKE_HANDOFF_BODY: valid })
  await talk(4)
  await relay!.shutdown()
  forgetLogin('claude')
  fs.writeFileSync(L.hang + '-坏了', '')
  relay = L.again(L.place)
  await relay.prepare('甲')
  await expect(relay.switchBrain('甲', 'codex', { 模型: 'gone-model' }, { ...L.connection, shown: '' })).rejects.toThrow('已经不在列表里')
  L.routes.length = 0
  await relay.switchBrain('甲', 'codex', undefined, L.connection)
  expect(L.routes.map((r) => r.中间)).toEqual(['Codex 写交接', 'Codex 写交接'])
}, 60000)

it('规-02 正在连的时候按了切换又取消：它后来连上了，再换时由它写（审核 1-3）', async () => {
  const L = office('claude', { FAKE_HANDOFF_BODY: valid, FAKE_CLAUDE_SESSION: '1' })
  await talk(4)
  await relay!.shutdown()
  forgetLogin('claude')
  relay = L.again(L.place)
  fs.writeFileSync(L.hang, '')
  void relay.prepare('甲')
  await new Promise((r) => setTimeout(r, 200))
  const controller = new AbortController()
  const switching = relay.switchBrain('甲', 'codex', undefined, { ...L.connection, controller })
  await new Promise((r) => setTimeout(r, 100))
  controller.abort()
  await switching
  fs.rmSync(L.hang)
  await relay.prepare('甲')
  L.routes.length = 0
  await relay.switchBrain('甲', 'codex', undefined, L.connection)
  expect(L.routes[0]!.中间).toBe('Claude Code 写交接')
}, 60000)

// 换的时候发的话记给谁，只看面板上写的目标，和原来是哪家无关（审核 2-1）。取消后：跟原来那家对得上才自动发，对不上停着。
const paidClaude = 'deepseek/deepseek-flash', paidDsh = 'baiduqianfan/deepseek-v4.1-flash-1017'
const from: Array<[string, 'codex' | 'claude' | 'dsh', string | undefined, string]> = [
  ['Codex', 'codex', undefined, 'official'], ['官方 Claude', 'claude', undefined, 'official'], ['收费的 Claude', 'claude', paidClaude, paidClaude],
  ['官方 DeepSeek', 'dsh', undefined, 'official'], ['收费的 DeepSeek', 'dsh', paidDsh, paidDsh]
]
const to: Array<[string, 'codex' | 'claude' | 'dsh', string | undefined, string]> = [
  ['Codex', 'codex', undefined, ''], ['官方 Claude', 'claude', undefined, ''], ['收费的 Claude', 'claude', paidClaude, paidClaude],
  ['DeepSeek 跟随默认', 'dsh', undefined, ''], ['点名官方 DeepSeek', 'dsh', 'deepseek-flash', ''], ['收费的 DeepSeek', 'dsh', paidDsh, paidDsh]
]
const pairs = from.flatMap((a) => to.filter((b) => b[1] !== a[1]).map((b) => ({ 从: a[0], 到: b[0], a, b })))
const source = (a: (typeof from)[number]) => {
  const L = office(a[1] as 'codex')
  relay = L.again(L.place, { claudeModels: (): ClaudeChoices => ({ 列表: ['opus', paidClaude].map((id) => ({ id, 名字: id, 思考: [] })), 版本: {}, 问到: true }) })
  if (a[2]) writeBrainSetting(L.dir, a[1], { 模型: a[2] })
  return L
}
const recorded = (L: ReturnType<typeof office>) => fs.readdirSync(path.join(L.state, '待发消息'))
  .flatMap((d) => (JSON.parse(fs.readFileSync(path.join(L.state, '待发消息', d, '队列.json'), 'utf8')) as { items: Array<{ 接收方?: string }> }).items.map((x) => x.接收方))

it.each(pairs)('动-01.4a 从 $从 换到 $到 时发的话，取消以后不发给没说好的那家（审核 2-1）', async ({ a, b }) => {
  const L = source(a)
  const switching = relay!.switchBrain('甲', b[1], b[2] ? { 模型: b[2] } : {}, { ...L.connection, shown: b[3] })
  const paste = [{ 名字: '图.png', 数据: 'iVBORw0KGgo=' }]
  await relay!.submit('甲', '换的时候说的', paste)
  expect(recorded(L)).toEqual([b[3] || 'official'])
  L.controller.abort()
  await switching
  expect(relay!.effective(rec(L)).脑).toBe(a[1])
  if ((b[3] || 'official') === a[3]) {
    await until(() => said(L.dir).join().includes('换的时候说的'))
    return
  }
  await until(() => relay!.queueState('甲').队列[0]?.状态 === '还没发')
  expect(prompts(L)).not.toContain('换的时候说的')
  // 关掉重开也不会自己发出去
  await relay!.shutdown()
  relay = L.again(L.place)
  relay.startup()
  relay.networkChanged()
  await relay.prepare('甲')
  await new Promise((r) => setTimeout(r, 200))
  expect(relay.queueState('甲').队列).toMatchObject([{ 文字: '换的时候说的', 附件: ['图.png'], 状态: '还没发', 可发: true }])
  expect(prompts(L)).not.toContain('换的时候说的')
}, 30000)

it.each(pairs.filter(({ b }) => b[3] !== paidClaude))('动-01.4 从 $从 换到 $到 时发的话，换好只发给新的那家一次（审核 2-1）', async ({ a, b }) => {
  const L = source(a)
  const switching = relay!.switchBrain('甲', b[1], b[2] ? { 模型: b[2] } : {}, { ...L.connection, shown: b[3] })
  await relay!.submit('甲', '换的时候说的')
  await switching
  await until(() => said(L.dir).join().includes('换的时候说的'))
  await until(() => relay!.status('甲') === '空闲')
  expect(relay!.effective(rec(L)).脑).toBe(b[1])
  expect(relay!.queueState('甲').队列).toEqual([])
  expect(readLog(L.dir).entries.filter((e) => e.类 === '你')).toHaveLength(1)
  if (b[1] === 'dsh') expect(!!relay!.info('甲')?.供应商 && relay!.info('甲')!.供应商 !== 'DeepSeek').toBe(!!b[3])
}, 30000)
