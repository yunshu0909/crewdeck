import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { clearPendingHandoff, currentBrainInfo, employeeIdentity, setCurrentBrain, verifiedExternalHandoff } from '../../src/main/brains/current'
import { ClaudeBrain } from '../../src/main/brains/claude'
import { CodexBrain } from '../../src/main/brains/codex'
import { saveSession } from '../../src/main/brains/sessions'
import { Relay } from '../../src/main/relay'
import { readBrainSettings, writeBrainSetting } from '../../src/main/employees/brain-settings'
import { appendEntry } from '../../src/main/conversation/log'
import { acceptGuard } from '../../src/main/employees/guard'
import { buildHandoff, writeHandoff, type HandoffOptions } from '../../src/main/handoff/build'
import { addMemory } from '../../src/main/memory/store'
import { assertUsable, handoff } from '../../src/main/service'
import { FAKE_CODEX, fakeEnv } from './brain-helpers'
import { ProviderStore } from '../../src/main/provider/store'
import { goodConfig, REPO, tempPlace, writeEmployee } from './helpers'

it('短对话直交时只带一遍原话，窗口打开交接时展开本机位置', () => {
  const place = tempPlace()
  const dir = writeEmployee(place.root, '甲', goodConfig())
  acceptGuard(place, '甲')
  appendEntry(dir, '你', '短对话的第一句')
  appendEntry(dir, '员工', '短对话的回答')
  addMemory(dir, '很早以前记住的整段内容')
  const options: HandoffOptions = { dir, root: place.root, 名字: '甲', 从: 'codex', 到: 'claude', 原因: '换大脑' }
  const body = buildHandoff(options)
  expect(body.match(/短对话的第一句/g)).toHaveLength(1)
  expect(body).not.toContain('很早以前记住的整段内容')
  expect(body).not.toContain('最早几句')
  const display = handoff(place, '甲', writeHandoff(dir, body, options))
  expect(display).not.toContain('{员工文件夹}')
  expect(display).toContain(path.join(dir, '对话'))
})

it('接手四块并在失败后走新官方模型，代写失败时简版保留原话', async () => {
  const place = tempPlace()
  const dir = writeEmployee(place.root, '甲', goodConfig())
  for (let i = 0; i < 4; i++) appendEntry(dir, '你', `当前对话原话 ${i}`)
  const { prepareSwitchHandoff } = await import('../../src/main/handoff/switch')
  const options: HandoffOptions = { dir, root: place.root, 名字: '甲', 从: 'codex', 到: 'claude', 原因: '换大脑' }
  const plan = prepareSwitchHandoff(options)
  const valid = '## 手上的活\n交接事名\n\n## 最近委托和没定的事\n等确定\n\n## 最近几轮原话\n原话\n\n## 更多去哪看\n记录'
  const order: string[] = []
  const result = await plan.compose(
    async (prompt) => { order.push('旧'); expect(prompt).not.toContain('当前对话原话 0'); return '无效正文' },
    async (prompt) => { order.push('新'); expect(prompt).toContain('当前对话原话 0'); return valid }
  )
  expect(order).toEqual(['旧', '新'])
  expect(result.simplified).toBe(false)
  expect(result.body).toContain(valid)
  const fallback = await plan.compose(undefined, async () => '没有四个标题')
  expect(fallback.simplified).toBe(true)
  expect(fallback.body).toContain('当前对话原话 0')
})

it('重启一致取到所选脑和模型，第三方待交接只认可原文和原收件模型', () => {
  const place = tempPlace()
  const dir = writeEmployee(place.root, '甲', goodConfig({ 主脑: 'codex' }))
  acceptGuard(place, '甲')
  const cfg = assertUsable(place, '甲').config!
  const body = '合格的原交接要点'
  const model = 'qianfan/deepseek-flash'
  setCurrentBrain(place.state, dir, 'dsh', '0001-交接.md', employeeIdentity(dir), undefined, undefined, {
    切换设置: { 模型: model },
    外发交接: { 收件模型: model, 校验: createHash('sha256').update(body).digest('hex') }
  })
  expect(currentBrainInfo(place.state, dir, cfg).脑).toBe('dsh')
  expect(readBrainSettings(dir).dsh?.模型).toBe(model)
  expect(verifiedExternalHandoff(place.state, dir, model, body)).toBe(true)
  expect(verifiedExternalHandoff(place.state, dir, model, body + '新增旧对话')).toBe(false)
  expect(verifiedExternalHandoff(place.state, dir, 'other/model', body)).toBe(false)
  clearPendingHandoff(place.state, dir)
  expect(verifiedExternalHandoff(place.state, dir, model, body)).toBe(false)
})

it('旧 ZCode 的换脑交接也使用四块、不带旧记忆', () => {
  const place = tempPlace()
  const dir = writeEmployee(place.root, '甲', goodConfig())
  appendEntry(dir, '你', '刚提的这件事')
  addMemory(dir, '老记忆里写的秘密暗号')
  const body = buildHandoff({ dir, 名字: '甲', 从名字: 'ZCode', 到: 'codex', 原因: '换大脑' })
  expect(body).toContain('ZCode → Codex')
  expect(body).toContain('## 手上的活')
  expect(body).toContain('刚提的这件事')
  expect(body).not.toContain('老记忆里写的秘密暗号')
  expect(body).not.toContain('最早几句')
})

it('长对话切换恢复旧 Claude 会话，采用命令行写的交接', async () => {
  const place = tempPlace()
  const cmdDir = path.join(place.root, '临时项目')
  fs.mkdirSync(cmdDir)
  const dir = writeEmployee(place.root, '甲', goodConfig({ 主脑: 'claude', 工作目录: '{根}/临时项目' }))
  acceptGuard(place, '甲')
  writeBrainSetting(dir, 'claude', { 模型: 'opus', 思考: 'high' })
  for (let i = 0; i < 4; i++) appendEntry(dir, '你', `旧大脑已经读过的原话 ${i}`)
  const session = randomUUID()
  saveSession(place.state, dir, { 脑: 'claude', 会话: session, 工作目录: cmdDir, 身份: employeeIdentity(dir) })
  const draft = '## 手上的活\n旧 Claude 写的交接。\n\n## 最近委托和没定的事\n继续查证。\n\n## 最近几轮原话\n老板原话。\n\n## 更多去哪看\n看本机记录。'
  const cli = path.join(cmdDir, 'claude.mjs')
  const trace = path.join(cmdDir, 'trace.json')
  fs.writeFileSync(cli, [
    '#!/usr/bin/env node',
    'import fs from "node:fs"',
    `fs.writeFileSync(${JSON.stringify(trace)}, JSON.stringify({ args: process.argv.slice(2), input: fs.readFileSync(0, 'utf8') }))`,
    `console.log(process.env.FAKE_HANDOFF_BROKEN ? '坏 JSON' : JSON.stringify({ result: ${JSON.stringify(draft)} }))`
  ].join('\n'), { mode: 0o755 })
  const fake = fakeEnv()
  const relay = new Relay(place, (_id, kind) => kind === 'claude'
    ? new ClaudeBrain(cli, fake.env) : new CodexBrain(FAKE_CODEX, fake.env), () => undefined)
  try {
    await relay.switchBrain('甲', 'codex', {})
    const { args, input } = JSON.parse(fs.readFileSync(trace, 'utf8')) as { args: string[]; input: string }
    expect(args[args.indexOf('--resume') + 1]).toBe(session)
    expect(args[args.indexOf('--model') + 1]).toBe('opus')
    expect(args[args.indexOf('--tools') + 1]).toBe('')
    expect(args).toContain('--no-session-persistence')
    expect(input).toContain('核对用台账')
    expect(input).not.toContain('旧大脑已经读过的原话')
    const file = fs.readdirSync(path.join(dir, '交接'))[0]!
    expect(fs.readFileSync(path.join(dir, '交接', file), 'utf8')).toContain(draft)
    const broken = new ClaudeBrain(cli, { ...fake.env, FAKE_HANDOFF_BROKEN: '1' })
    await expect(broken.draftHandoff('只读核对', { cwd: cmdDir, setting: {} })).resolves.toBeUndefined()
  } finally {
    relay.shutdown()
  }
})

it.each([
  ['deepseek', 'deepseek-flash', 'https://api.deepseek.com/anthropic', false],
  ['kimi-api', 'kimi-k2.6', 'https://api.moonshot.cn/anthropic', false],
  ['zhipu-api', 'glm-5.3', 'https://open.bigmodel.cn/api/anthropic', true]
] as const)('第三方只读代写由 %s 假程序收到，沿用所选档位、地址和原生模型', async (id, model, baseUrl, apiKey) => {
  const place = tempPlace()
  const store = new ProviderStore(place.state)
  store.setKey(id, 'sk-' + randomUUID())
  if (id === 'kimi-api') store.addModel(id, model)
  store.writeStatus(id, store.modelOf(id, model), { ok: true, reason: null, message: null }, '2.1.999')
  const launches = path.join(place.root, 'launches')
  const drafts = path.join(place.root, 'drafts')
  const fault = path.join(place.root, 'fault')
  const brain = new ClaudeBrain(path.join(REPO, 'tests/fakes/fake-claude-provider.mjs'), {
    PATH: process.env.PATH, HOME: place.root, FAKE_CLAUDE_LOGIN: 'none', FAKE_PROVIDER_ENV_LOG: launches,
    FAKE_PROVIDER_DRAFT_LOG: drafts, FAKE_HANDOFF_BODY: '交接成功', FAKE_PROVIDER_DRAFT_ERROR_FILE: fault
  }, undefined, store)
  const request = { cwd: place.root, setting: { 模型: id + '/' + model, 思考: 'low' } }
  const quote = '第三方轮独有的客户报价细节甲乙丙'
  await brain.open()
  await expect(brain.draftHandoff(quote, request)).resolves.toBe('交接成功')
  const call = JSON.parse(fs.readFileSync(launches, 'utf8'))
  expect(call).toMatchObject({ baseUrl, model, apiKey, authToken: !apiKey, oauth: false, effort: 'low', configDir: path.join(store.home, 'claude-home') })
  const args: string[] = call.args
  const option = (name: string) => args[args.indexOf(name) + 1]
  expect(option('--model')).toBe(model)
  expect(option('--tools')).toBe('')
  expect(args).toEqual(expect.arrayContaining(['--safe-mode', '--no-session-persistence', '--strict-mcp-config']))
  expect(args).not.toContain('--resume')
  expect(JSON.parse(option('--settings')!)).toMatchObject({ env: { CLAUDE_CODE_EFFORT_LEVEL: 'low' } })
  const sent = JSON.parse(fs.readFileSync(drafts, 'utf8'))
  expect(sent.input).toBe(quote)
  expect(sent.cwd).not.toBe(fs.realpathSync(place.root))
  for (const error of ['401', '429']) {
    fs.writeFileSync(fault, error)
    await expect(brain.draftHandoff(quote, request)).resolves.toBeUndefined()
  }
  fs.unlinkSync(fault)
  await expect(brain.draftHandoff(quote, { ...request, session: randomUUID() })).resolves.toBeUndefined()
  expect(fs.readFileSync(launches, 'utf8').trim().split('\n').map(line => JSON.parse(line).baseUrl)).toEqual([baseUrl, baseUrl, baseUrl])
  // 在假命令行能回成功稿之前走过整段超时，确认超时不取它的结果。
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const waiting = brain.draftHandoff(quote, request)
    vi.advanceTimersByTime(90000)
    await expect(waiting).resolves.toBeUndefined()
  } finally {
    vi.useRealTimers()
  }
  const before = fs.readFileSync(launches, 'utf8')
  store.setKey(id, 'sk-' + randomUUID())
  await expect(brain.draftHandoff(quote, request)).resolves.toBeUndefined()
  expect(fs.readFileSync(launches, 'utf8')).toBe(before)
})
