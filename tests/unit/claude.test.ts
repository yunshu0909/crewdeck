import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, onTestFailed, vi } from 'vitest'
import { ClaudeBrain } from '../../src/main/brains/claude'
import { askReason } from '../../src/main/brains/claude-ask-reason'
import { forgetLogin } from '../../src/main/brains/wait'
import type { BrainEvent } from '../../src/main/brains/types'
import { fakeEnv, until } from './brain-helpers'

const FAKE_CLAUDE = fileURLToPath(new URL('../fakes/fake-claude.mjs', import.meta.url))
let brain: ClaudeBrain | undefined
afterEach(() => brain?.close())

async function boot(extra: Record<string, string> = {}, opts: { resume?: string; level?: '原样' | '只读'; handoff?: string } = {}) {
  const f = fakeEnv({ FAKE_CLAUDE_SESSIONS: path.join(fakeEnvDir(), 'sessions'), ...extra })
  brain = new ClaudeBrain(FAKE_CLAUDE, { ...f.env, ANTHROPIC_API_KEY: 'sk-ant-should-not-pass', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli' })
  const events: BrainEvent[] = []
  brain.onEvent((e) => events.push(e))
  // 挂了打出用时和最后收到的事件：分得清是起得慢、真卡在哪一步，还是电脑睡着（#52：只靠加长等待会把真卡死盖住）
  const t0 = Date.now()
  onTestFailed(() => {
    const tail = events.slice(-12).map((e) => JSON.stringify(e).slice(0, 200))
    console.error(`[claude 测试挂了] 起假程序后 ${Date.now() - t0} 毫秒，共收到 ${events.length} 个事件，最后几个：\n${tail.join('\n') || '（一个都没有）'}`)
  })
  const info = await brain.open()
  const s = await brain.start({
    cwd: f.mark,
    instructions: '你是演练员工',
    ...(opts.resume ? { resume: opts.resume } : {}),
    ...(opts.handoff ? { handoffIfNew: opts.handoff } : {})
  })
  return { f, events, info, s }
}
let lastDir = ''
function fakeEnvDir() {
  lastDir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'crewdeck-claude-'))
  return lastDir
}
const asks = (ev: BrainEvent[]) => ev.filter((e): e is Extract<BrainEvent, { t: 'ask' }> => e.t === 'ask')
const ends = (ev: BrainEvent[]) => ev.filter((e): e is Extract<BrainEvent, { t: 'turn-end' }> => e.t === 'turn-end')

describe('Claude Code 接头（假程序）', () => {
  it('C1 程序、版本、订阅；起它权限全开、要问的走标准输入输出、新会话由 Crewdeck 定编号；钥匙和它自己会话的变量不带；不读邮箱', async () => {
    const { f, info, s } = await boot({ CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '0' })
    expect(info).toMatchObject({ 脑: 'claude', 程序: FAKE_CLAUDE, 计费: '订阅' })
    expect(info.版本).toContain('2.1.999')
    expect(info.登录).toMatch(/claude\.ai/)
    expect(JSON.stringify(info)).not.toMatch(/fake-person|Fake Org/)
    await brain!.send('你好')
    await until(() => f.read().some((l) => l.类 === '起'))
    const start = f.read().find((l) => l.类 === '起')!
    const args = start.参数 as string[]
    expect(args).toEqual(expect.arrayContaining(['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--permission-mode', 'bypassPermissions', '--permission-prompt-tool', 'stdio']))
    expect(args[args.indexOf('--session-id') + 1]).toBe(s.sessionId)
    expect(args[args.indexOf('--append-system-prompt') + 1]).toContain('你是演练员工')
    expect(start.禁后台).toBe('1')
    const env = start.环境 as string[]
    expect(env).not.toContain('ANTHROPIC_API_KEY')
    expect(env).not.toContain('CLAUDECODE')
    expect(env).not.toContain('CLAUDE_CODE_ENTRYPOINT')
  })

  it('C1b 钥匙登录写按量扣钱；没登录写没登录', async () => {
    brain = new ClaudeBrain(FAKE_CLAUDE, { ...fakeEnv().env, FAKE_CLAUDE_LOGIN: 'apikey' })
    expect(await brain.open()).toMatchObject({ 计费: '按量扣钱', 登录: expect.stringMatching(/钥匙/) })
    brain.close()
    forgetLogin() // #118 R6：查到已登录会记 10 分钟；换登录方式后在设置里重测才重新查
    brain = new ClaudeBrain(FAKE_CLAUDE, { ...fakeEnv().env, FAKE_CLAUDE_LOGIN: 'none' })
    expect((await brain.open()).登录).toBe('没登录')
  })

  it('C3 说话：逐字、说完、过程一行和输出；一轮结束', async () => {
    const { events } = await boot()
    await brain!.send('你好')
    await until(() => ends(events).length === 1)
    expect(events.some((e) => e.t === 'delta')).toBe(true)
    expect(events.find((e) => e.t === 'say')).toMatchObject({ text: '收到：你好' })
    expect(events.find((e) => e.t === 'step-start')).toMatchObject({ 种类: '命令', 标题: 'ls' })
    expect(events.find((e) => e.t === 'step-end')).toMatchObject({ 种类: '命令', 标题: 'ls', 结果: expect.stringMatching(/做完/) })
    expect(ends(events)[0]!.状态).toBe('完成')
  })

  it('C4 Bash 卡：命令、目录、用途；拒绝不执行；允许这一次才执行；没有「以后都允许」', async () => {
    const { f, events } = await boot()
    await brain!.send('越界')
    await until(() => asks(events).length === 1)
    const a = asks(events)[0]!
    expect(a.ask).toMatchObject({ 种类: '命令', 理由: '在工作目录以外建一个文件' })
    expect(a.ask.目录).toContain(f.mark)
    expect(a.ask.目录).toMatch(/会话开始的目录/)
    expect(a.ask.命令).toContain('touch')
    expect(JSON.stringify(a.ask)).not.toMatch(/以后|always|addRules/)
    brain!.answer(a.key, { 允许: false })
    await until(() => ends(events).length === 1)
    expect(fs.readdirSync(f.mark)).toEqual([])
    expect(f.read().find((l) => l.类 === '回卡')!.回答).toMatchObject({ behavior: 'deny' })
    await brain!.send('越界')
    await until(() => asks(events).length === 2)
    brain!.answer(asks(events)[1]!.key, { 允许: true })
    await until(() => ends(events).length === 2)
    expect(fs.readdirSync(f.mark)).toHaveLength(1)
  })

  it('C5 改文件卡：哪个文件、把哪段换成哪段；整个写入写明会覆盖；联网卡写去哪', async () => {
    const { events } = await boot()
    await brain!.send('改文件')
    await until(() => asks(events).length === 1)
    const e = asks(events)[0]!.ask
    expect(e.种类).toBe('改文件')
    expect(e.文件![0]!.路径).toMatch(/todo\.txt$/)
    expect(e.文件![0]!.改法).toMatch(/一处/)
    expect(e.文件![0]!.差异).toContain('旧的一行')
    expect(e.文件![0]!.差异).toContain('新的一行')
    brain!.answer(asks(events)[0]!.key, { 允许: false })
    await until(() => ends(events).length === 1)
    await brain!.send('写文件')
    await until(() => asks(events).length === 2)
    expect(asks(events)[1]!.ask.文件![0]!.改法).toMatch(/覆盖/)
    brain!.answer(asks(events)[1]!.key, { 允许: false })
    await until(() => ends(events).length === 2)
    await brain!.send('联网')
    await until(() => asks(events).length === 3)
    expect(asks(events)[2]!.ask.网络).toBe('https://example.test/page')
  })

  it('C6 选择题：题目、选项、说明原样；你选的原样回给它', async () => {
    const { events } = await boot()
    await brain!.send('选择')
    await until(() => asks(events).length === 1)
    const a = asks(events)[0]!
    expect(a.ask.种类).toBe('选择题')
    expect(a.ask.问题![0]).toMatchObject({ 问题: '要哪种颜色？', 标题: '颜色', 选项: ['红色', '蓝色'], 说明: ['热烈', '安静'] })
    brain!.answer(a.key, { 回答: { [a.ask.问题![0]!.id]: '蓝色' } })
    await until(() => ends(events).length === 1)
    expect(events.filter((e) => e.t === 'say').map((e) => (e as { text: string }).text)).toContain('你选了蓝色')
  })

  it('C6b 能选几个的照实说，题面不掺操作说明；没答的题告诉它跳过了', async () => {
    const { f, events } = await boot()
    await brain!.send('多选')
    await until(() => asks(events).length > 0)
    const a = asks(events)[0]!
    expect(a.ask.问题![0]).toMatchObject({ 问题: '要哪种颜色？', 多选: true })
    brain!.answer(a.key, { 回答: {} })
    await until(() => ends(events).length > 0)
    expect(JSON.stringify(f.read().find((l) => l.类 === '回卡')!.回答)).toContain('（跳过，没答）')
  })

  it('C7 认不出的工具：看不到要做什么，点允许也按拒绝回', async () => {
    const { f, events } = await boot()
    await brain!.send('怪工具')
    await until(() => asks(events).length === 1)
    expect(asks(events)[0]!.ask).toMatchObject({ 种类: '看不清', 可允许: false })
    brain!.answer(asks(events)[0]!.key, { 允许: true })
    await until(() => ends(events).length === 1)
    expect(f.read().find((l) => l.类 === '回卡')!.回答).toMatchObject({ behavior: 'deny' })
  })

  it('C8 停下：这一轮按被打断收；挂着的卡作废', async () => {
    const { events } = await boot()
    await brain!.send('慢')
    await until(() => events.some((e) => e.t === 'delta'))
    await brain!.interrupt()
    await until(() => ends(events).length === 1)
    expect(ends(events)[0]!.状态).toBe('被打断')
    await brain!.send('越界')
    await until(() => asks(events).length === 1)
    await brain!.interrupt()
    await until(() => ends(events).length === 2)
    expect(events.some((e) => e.t === 'ask-gone' && e.key === asks(events)[0]!.key)).toBe(true)
  })

  it('C9 接上次会话；接不上就新开、带交接要点', async () => {
    const first = await boot()
    await brain!.send('你好')
    await until(() => ends(first.events).length === 1)
    brain!.close()
    const sessions = (first.f.env as Record<string, string>).FAKE_CLAUDE_SESSIONS!
    brain = new ClaudeBrain(FAKE_CLAUDE, { ...first.f.env })
    await brain.open()
    const again = await brain.start({ cwd: first.f.mark, instructions: '你是演练员工', resume: first.s.sessionId })
    expect(again).toEqual({ sessionId: first.s.sessionId, resumed: true })
    brain.close()
    brain = new ClaudeBrain(FAKE_CLAUDE, { ...first.f.env })
    const ev: BrainEvent[] = []
    brain.onEvent((e) => ev.push(e))
    await brain.open()
    const fresh = await brain.start({ cwd: first.f.mark, instructions: '你是演练员工', resume: '00000000-0000-4000-8000-000000000000', handoffIfNew: '交接要点：暗号是蓝鲸' })
    expect(fresh.resumed).toBe(false)
    expect(fresh.sessionId).not.toBe('00000000-0000-4000-8000-000000000000')
    await brain.send('还记得吗')
    await until(() => ends(ev).length === 1)
    const last = first.f.read().filter((l) => l.类 === '一轮').at(-1)!
    expect(String(last.说明)).toContain('暗号是蓝鲸')
    void sessions
  })

  it('C14 读文件卡：写清读哪，可以允许这一次', async () => {
    const { f, events } = await boot()
    await brain!.send('读')
    await until(() => asks(events).length === 1)
    expect(asks(events)[0]!.ask).toMatchObject({ 种类: '命令', 命令: '读文件 /elsewhere/方法/做事方法.md', 可允许: true })
    brain!.answer(asks(events)[0]!.key, { 允许: true })
    await until(() => ends(events).length === 1)
    expect(f.read().find((l) => l.类 === '回卡')!.回答).toMatchObject({ behavior: 'allow' })
  })

  it('C15 额度用完、登录失效（success 但带 is_error）：这一轮算没做成', async () => {
    const { events } = await boot()
    await brain!.send('额度用完')
    await until(() => ends(events).length === 1)
    expect(ends(events)[0]).toMatchObject({ 状态: '失败', 错误: expect.stringMatching(/usage limit/) })
  })

  it('C16 认不出的登录方式：写不知道，不默认成订阅', async () => {
    brain = new ClaudeBrain(FAKE_CLAUDE, { ...fakeEnv().env, FAKE_CLAUDE_LOGIN: 'other' })
    expect(await brain.open()).toMatchObject({ 计费: '不知道', 登录: expect.stringMatching(/不知道.*bedrock/) })
  })
})

describe('Claude Code 首审补的', () => {
  it('C17 点了停下之后它再来的卡直接回绝；它自己撤回的卡作废', async () => {
    const { events, f } = await boot()
    await brain!.send('撤回')
    await until(() => asks(events).length === 1)
    await until(() => events.some((e) => e.t === 'ask-gone' && e.key === asks(events)[0]!.key))
    expect(() => brain!.answer(asks(events)[0]!.key, { 允许: true })).toThrow(/作废/)
    await until(() => ends(events).length === 1)
    void f
  })

  it('C18 卡上写清要脱离沙箱、在后台跑', async () => {
    const { events } = await boot()
    await brain!.send('后台')
    await until(() => asks(events).length === 1)
    expect(asks(events)[0]!.ask.额外权限).toMatch(/脱离沙箱.*后台跑/)
  })

  it.each([
    ['拦下没看懂', /没能看懂整条命令.*排除不了误删/],
    ['拦下没查全', /没能看懂整条命令.*排除不了误删/],
    ['拦下要删', /有删除动作.*怕删错/],
    ['拦下别的', /原话：Some other check asked for a person\./]
  ])('权限全开仍被官方拦下（%s）：卡上写清为什么问，员工写的用途分开留着，仍由老板点', async (say, why) => {
    const { f, events } = await boot()
    await brain!.send(say)
    await until(() => asks(events).length === 1)
    expect(asks(events)[0]!.ask).toMatchObject({ 种类: '命令', 理由: '改小毛病', 问你的原因: expect.stringMatching(why), 可允许: true })
    expect(f.read().some((l) => l.类 === '回卡')).toBe(false)
    brain!.answer(asks(events)[0]!.key, { 允许: false })
    await until(() => ends(events).length === 1)
  })

  it('官方理由：查明有删除才说删除，没查成的说排除不了，别的原样照抄、一个字不少', () => {
    const why = (s: unknown) => askReason(s).问你的原因
    for (const s of ['Dangerous rm operation on drive root: /', 'Dangerous rmdir operation on mounted drive path: /x', 'Dangerous rm operation detected: the target cannot be checked before the command runs.'])
      expect(why(s)).toMatch(/有删除动作/)
    for (const s of ['This command could not be checked for dangerous rm operations: the shell may read it differently than it was parsed',
      'This command passes a shell -c script that runs rm, and Claude Code could not check the script for dangerous removals. Approve only if you have read the script.'])
      expect(why(s)).toMatch(/排除不了误删/)
    const other = `The dangerous rm check is off.  ${'长'.repeat(400)}\n结尾`
    expect(why(other)).toContain(other)
    expect([why(undefined), why(' '), why(3)]).toEqual([undefined, undefined, undefined])
  })

  it('官方没给理由的卡不多编一句', async () => {
    const { events } = await boot()
    await brain!.send('越界')
    await until(() => asks(events).length === 1)
    expect(asks(events)[0]!.ask).not.toHaveProperty('问你的原因')
  })

  it('C19 额度用完时它合成的报错不当员工说的话', async () => {
    const { events } = await boot()
    await brain!.send('额度用完')
    await until(() => ends(events).length === 1)
    expect(events.some((e) => e.t === 'say')).toBe(false)
  })

})

describe('Claude Code 体检补的', () => {
  it('C21 接上次会话、起来后才报找不到（启动器慢）：这一轮没做成，下一句新开一段、带交接要点，不再拿旧会话重试', async () => {
    const { Relay } = await import('../../src/main/relay')
    const { acceptGuard } = await import('../../src/main/employees/guard')
    const { readLog } = await import('../../src/main/conversation/log')
    const { saveSession } = await import('../../src/main/brains/sessions')
    const { goodConfig, tempPlace, writeEmployee } = await import('./helpers')
    const place = tempPlace()
    const f = fakeEnv({ FAKE_CLAUDE_SESSIONS: path.join(fakeEnvDir(), 'sessions'), FAKE_CLAUDE_SLOW_MISSING: '1' })
    fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
    const dir = writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 主脑: 'claude', 能换成: [], 工作目录: '{根}/项目' }), '我是甲')
    acceptGuard(place, '甲')
    fs.mkdirSync(path.join(dir, '对话'), { recursive: true })
    fs.writeFileSync(path.join(dir, '对话', '0001.jsonl'), [{ 序号: 1, 时间: new Date().toISOString(), 类: '你', 内容: '暗号是蓝鲸' }, { 序号: 2, 时间: new Date().toISOString(), 类: '员工', 内容: '记下了' }].map((x) => JSON.stringify(x)).join('\n') + '\n')
    saveSession(place.state, dir, { 脑: 'claude', 会话: '11111111-1111-4111-8111-111111111111', 工作目录: path.join(place.root, '项目') })
    let n = 0
    const relay = new Relay(place, (() => new ClaudeBrain(FAKE_CLAUDE, n++ === 0 ? f.env : { ...f.env, FAKE_CLAUDE_SLOW_MISSING: '' })) as never, () => undefined)
    const ends = () => readLog(dir).entries.filter((e) => e.内容 === '结束').length
    try {
      await relay.send('甲', '接着来')
      await until(() => ends() === 1, 15000)
      await relay.send('甲', '再来')
      await until(() => ends() === 2, 15000)
      const starts = f.read().filter((l) => l.类 === '起').map((l) => l.参数 as string[])
      expect(starts.at(-1)).toContain('--session-id')
      expect(starts.at(-1)).not.toContain('--resume')
      const newTurn = f.read().filter((l) => l.类 === '一轮').at(-1)!
      expect(String(newTurn.说明)).toContain('## 最近几轮原话')
      expect(String(newTurn.说明)).toContain('暗号是蓝鲸')
      expect(String(newTurn.说明)).not.toContain('接着来')
      expect(newTurn.内容).toBe('再来')
    } finally {
      relay.shutdown()
    }
  })
})

describe('Claude Code 接进带话和档案', () => {
  it('C11 演练员工 Codex → Claude Code → DeepSeek Harness → Codex 两两能换，每次新大脑第一句带交接要点', async () => {
    const { Relay } = await import('../../src/main/relay')
    const { CodexBrain } = await import('../../src/main/brains/codex')
    const { DshBrain, dshPatch } = await import('../../src/main/brains/dsh')
    const { acceptGuard } = await import('../../src/main/employees/guard')
    const { readLog } = await import('../../src/main/conversation/log')
    const { goodConfig, tempPlace, writeEmployee } = await import('./helpers')
    const { FAKE_CODEX } = await import('./brain-helpers')
    const FAKE_DSH = fileURLToPath(new URL('../fakes/fake-dsh.mjs', import.meta.url))
    const place = tempPlace()
    const f = fakeEnv({ FAKE_CLAUDE_SESSIONS: path.join(fakeEnvDir(), 'sessions') })
    const creds = path.join(f.mark, '..', 'creds.yaml')
    fs.writeFileSync(creds, 'x')
    const patch = path.join(f.mark, '..', 'p.yml')
    fs.writeFileSync(patch, dshPatch(creds))
    const make = (_id: string, b: string) =>
      b === 'codex' ? new CodexBrain(FAKE_CODEX, f.env) : b === 'dsh' ? new DshBrain(FAKE_DSH, f.env, { home: path.join(f.mark, '..', 'h'), patch, credentials: creds }) : new ClaudeBrain(FAKE_CLAUDE, f.env)
    fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
    const dir = writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 主脑: 'codex', 能换成: ['claude', 'dsh'], 工作目录: '{根}/项目' }), '我是甲')
    acceptGuard(place, '甲')
    const relay = new Relay(place, make as never, () => undefined)
    const ends = () => readLog(dir).entries.filter((e) => e.内容 === '结束').length
    try {
      await relay.send('甲', '暗号是蓝鲸')
      await until(() => ends() === 1)
      await relay.switchBrain('甲', 'claude')
      await relay.send('甲', '还记得吗')
      await until(() => ends() === 2, 15000)
      const toClaude = f.read().filter((l) => l.类 === '一轮').at(-1)!
      expect(String(toClaude.说明)).toContain('Codex → Claude Code')
      expect(String(toClaude.说明)).toContain('暗号是蓝鲸')
      // 从带话起 Claude Code（正常发话的入口）：权限全开，不加「改员工数据要问」那层设置
      const claudeArgs = f.read().filter((l) => l.类 === '起').at(-1)!.参数 as string[]
      expect(claudeArgs.join(' ')).toContain('--permission-mode bypassPermissions')
      expect(claudeArgs).not.toContain('--settings')
      await relay.switchBrain('甲', 'dsh')
      await relay.send('甲', '再记得吗')
      await until(() => ends() === 3, 15000)
      expect(String(f.read().filter((l) => l.类 === '一轮').at(-1)!.内容)).toContain('Claude Code → DeepSeek Harness')
      await relay.switchBrain('甲', 'codex')
      await relay.send('甲', '回来了')
      await until(() => ends() === 4, 15000)
      expect(fs.readdirSync(path.join(dir, '交接')).filter((x) => x.endsWith('.md'))).toHaveLength(3)
    } finally {
      relay.shutdown()
    }
  })

  it('C12 清单列出 Claude Code 技能；不带设置里的环境变量', async () => {
    const { detail } = await import('../../src/main/service')
    const { acceptGuard } = await import('../../src/main/employees/guard')
    const { goodConfig, tempPlace, writeEmployee } = await import('./helpers')
    const home = path.join(os.homedir(), '.claude')
    fs.mkdirSync(path.join(home, 'skills', 'x'), { recursive: true })
    fs.writeFileSync(path.join(home, 'skills', 'x', 'SKILL.md'), '---\nname: shipwright-build\ndescription: d\n---\n')
    fs.writeFileSync(path.join(home, 'CLAUDE.md'), '全局规矩')
    fs.writeFileSync(
      path.join(home, 'settings.json'),
      JSON.stringify({ env: { ANTHROPIC_API_KEY: 'sk-ant-secret-do-not-show' }, permissions: { defaultMode: 'bypassPermissions', allow: ['Bash(git push:*)', 'Bash(ls:*)', 'Bash(ssh 10.0.0.9:*)', 'Read(**)'] } })
    )
    const place = tempPlace()
    writeEmployee(place.root, '甲', goodConfig({ 主脑: 'claude', 能换成: [] }))
    acceptGuard(place, '甲')
    const { scanCatalog } = await import('../../src/main/skills/catalog')
    const { catalog: g } = await scanCatalog(place, new Set(['claude']))
    expect(g.items.some(x => x.name === 'Shipwright' && x.states.claude === '装好了')).toBe(true)
    expect(detail(place, '甲')).not.toHaveProperty('全局共用')
    expect(JSON.stringify(g)).not.toMatch(/sk-ant-secret|10\.0\.0\.9/)
  })
})

describe('0.6 权限全开', () => {
  it('P1 起它用「跳过全部确认」，不加「要问」的设置层；你设置里整类放行了也照起；它报的生效模式是全开也照用；选择题照样转来', async () => {
    const home = fakeEnvDir()
    fs.mkdirSync(path.join(home, 'cfg'), { recursive: true })
    fs.writeFileSync(path.join(home, 'cfg', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash'] } }))
    const { f, events } = await boot({ CLAUDE_CONFIG_DIR: path.join(home, 'cfg'), FAKE_CLAUDE_EFFECTIVE: 'bypassPermissions' })
    await brain!.send('选择')
    await until(() => asks(events).length === 1 || ends(events).length === 1)
    const args = f.read().find((l) => l.类 === '起')!.参数 as string[]
    expect(args.join(' ')).toContain('--permission-mode bypassPermissions')
    expect(args).not.toContain('--settings')
    expect(asks(events)[0]!.ask.种类).toBe('选择题')
  })
})

describe('0.6 模型和思考等级', () => {
  it('官方设置首次超时只补一次，按原选项发一句；明确拒绝不重试', async () => {
    const { f, events } = await boot({ FAKE_CLAUDE_EARLY_INIT: '1', FAKE_CLAUDE_FIRST_SETTINGS_MS: '60000', FAKE_CLAUDE_REJECT_EFFORT: 'max' })
    const pick = { 模型: 'opus', 思考: 'high' }
    vi.useFakeTimers()
    try {
      const ready = brain!.setTurnSettings(pick, () => false)
      vi.advanceTimersByTime(15000)
      await ready
    } finally {
      vi.useRealTimers()
    }
    await brain!.send('核对一次')
    await until(() => ends(events).length === 1)
    expect(f.read().filter(l => l.类 === '一轮')).toEqual([expect.objectContaining(pick)])
    await expect(brain!.setTurnSettings({ ...pick, 思考: 'max' }, () => false)).rejects.toThrow('effort rejected')
    expect(f.read().filter(l => (l.请求 as { settings?: { effortLevel?: string } })?.settings?.effortLevel === 'max')).toHaveLength(1)
  })

  it('官方设置连续两次超时才报错，下一轮仍可重试，停下不补发', async () => {
    const { f } = await boot({ FAKE_CLAUDE_EARLY_INIT: '1', FAKE_CLAUDE_INIT_DELAY: '60000' })
    const reads = () => f.read().filter(l => l.类 === '预热读设置').length
    for (const stop of [false, false, true]) {
      const before = reads()
      let stopped = false
      vi.useFakeTimers()
      try {
        const ready = brain!.setTurnSettings({ 模型: 'opus' }, () => stopped)
        const result = stop ? expect(ready).resolves.toBeUndefined() : expect(ready).rejects.toThrow('设置等待超时')
        stopped = stop
        await vi.advanceTimersByTimeAsync(30000)
        await result
      } finally {
        vi.useRealTimers()
      }
      await until(() => reads() >= before + (stop ? 1 : 2))
      expect(reads() - before).toBe(stop ? 1 : 2)
    }
    expect(f.read().some(l => l.类 === '一轮')).toBe(false)
  })

  it('M1 明确选择在第一句前交给会话；没选照它自己的设置', async () => {
    const f = fakeEnv({ FAKE_CLAUDE_SESSIONS: path.join(fakeEnvDir(), 'sessions') })
    brain = new ClaudeBrain(FAKE_CLAUDE, f.env)
    await brain.open()
    await brain.start({ cwd: f.mark, instructions: 'x', 模型: 'opus', 思考: 'high' })
    await brain.send('你好')
    // 等到这一轮也记下了再看（机器忙时「一轮」比「起」晚到，只等「起」会读到空的）
    await until(() => f.read().some((l) => l.类 === '起') && f.read().some((l) => l.类 === '一轮'))
    const args = (f.read().find((l) => l.类 === '起')!.参数 as string[]).join(' ')
    expect(args).not.toContain('--model')
    expect(args).not.toContain('--effort')
    const turn = f.read().find((l) => l.类 === '一轮')
    expect(turn).toMatchObject({ 模型: 'opus', 思考: 'high' })
    brain.close()
    const g = fakeEnv({ FAKE_CLAUDE_SESSIONS: path.join(fakeEnvDir(), 'sessions') })
    brain = new ClaudeBrain(FAKE_CLAUDE, g.env)
    await brain.open()
    await brain.start({ cwd: g.mark, instructions: 'x' })
    await brain.send('你好')
    await until(() => g.read().some((l) => l.类 === '起'))
    const plain = g.read().find((l) => l.类 === '起')!.参数 as string[]
    expect(plain).not.toContain('--model')
    expect(plain).not.toContain('--effort')
  })
})


it('工作目录的原生模型和按模型保存的等级，都能在已开的对话里恢复', async () => {
  const { f, events } = await boot({ FAKE_CLAUDE_PROJECT_DEFAULTS: '1' })
  const run = async (pick: { 模型?: string; 思考?: string }, turn: number) => {
    await brain!.setTurnSettings(pick, () => false)
    await brain!.send('你好')
    await until(() => events.filter((e) => e.t === 'turn-end').length === turn)
  }
  await run({ 模型: 'opus', 思考: 'low' }, 1)
  await run({ 模型: 'opus' }, 2)
  await run({}, 3)
  const turns = f.read().filter((row) => row.类 === '一轮')
  expect(turns.map((row) => [row.模型, row.思考])).toEqual([['opus', 'low'], ['opus', 'xhigh'], ['sonnet', 'high']])
  expect(new Set(turns.map((row) => row.会话)).size).toBe(1)
})

it('用 Claude 实际采用的等级，原生等级与全局选项不同时也能恢复', async () => {
  const { f, events } = await boot({ FAKE_CLAUDE_USER_DEFAULTS: '1' })
  const picks = [{ 模型: 'haiku' }, { 模型: 'opus', 思考: 'low' }, { 模型: 'haiku' }, { 模型: 'fable' }, {}]
  for (const [i, pick] of picks.entries()) {
    await brain!.setTurnSettings(pick, () => false)
    await brain!.send('你好')
    await until(() => events.filter((e) => e.t === 'turn-end').length === i + 1)
  }
  const turns = f.read().filter((row) => row.类 === '一轮')
  expect(turns.map((row) => [row.模型, row.思考])).toEqual([
    ['haiku', 'medium'], ['opus', 'low'], ['haiku', 'medium'], ['fable', 'high'], ['sonnet', 'medium']
  ])
  expect(new Set(turns.map((row) => row.会话)).size).toBe(1)
})
