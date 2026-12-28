import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CodexBrain } from '../../src/main/brains/codex'
import type { BrainEvent } from '../../src/main/brains/types'
import { FAKE_CODEX, fakeEnv, until } from './brain-helpers'

let brain: CodexBrain | undefined
afterEach(() => brain?.close())

async function boot(extra: Record<string, string> = {}, level: '原样' | '只读' = '原样', resume?: string) {
  const f = fakeEnv(extra)
  brain = new CodexBrain(FAKE_CODEX, f.env)
  const events: BrainEvent[] = []
  brain.onEvent((e) => events.push(e))
  const info = await brain.open()
  const s = await brain.start({ cwd: f.mark, instructions: '你是演练员工', ...(resume ? { resume } : {}) })
  return { f, events, info, s }
}

describe('Codex 接头（假 Codex）', () => {
  it('收到超长且没有换行的回复时结束等待，断开一次，其他会话继续工作', async () => {
    const { events } = await boot({ FAKE_CODEX_LONG_LINE: '1' })
    const broken = brain!
    try {
      const other = await boot()
      await expect(broken.send('测试超长行')).rejects.toThrow(/单行/)
      await until(() => events.some(e => e.t === 'exit'))
      await brain!.send('继续')
      await until(() => other.events.some(e => e.t === 'turn-end'))
      expect(events.filter(e => e.t === 'exit')).toHaveLength(1)
      expect(other.events.some(e => e.t === 'exit')).toBe(false)
    } finally {
      broken.close()
    }
  }, 5000)

  it('K1 程序、版本、登录方式；开会话权限全开、万一要确认问你本人', async () => {
    const { f, info } = await boot()
    expect(info.程序).toBe(FAKE_CODEX)
    expect(info.版本).toContain('0.0.0-fake')
    expect(info.登录).toMatch(/订阅/)
    expect(info.计费).toBe('订阅')
    const start = f.read().find((l) => l.类 === '开会话')!.参数 as Record<string, unknown>
    expect(start.approvalPolicy).toBe('never')
    expect(start.sandbox).toBe('danger-full-access')
    expect(start.approvalsReviewer).toBe('user')
    expect(start.developerInstructions).toBe('你是演练员工')
  })

  it('K3 越界：出确认（命令原文、目录、理由）；不答就一直等；拒绝不执行，允许才执行', async () => {
    const { f, events } = await boot()
    await brain!.send('越界写个文件')
    await until(() => events.some((e) => e.t === 'ask'))
    const a = events.find((e) => e.t === 'ask') as Extract<BrainEvent, { t: 'ask' }>
    expect(a.ask.种类).toBe('命令')
    expect(a.ask.命令).toContain('touch')
    expect(a.ask.目录).toBe('/演练项目')
    expect(a.ask.理由).toContain('工作目录以外')
    await new Promise((r) => setTimeout(r, 1500))
    expect(f.read().filter((l) => l.类 === '回答')).toHaveLength(0)
    brain!.answer(a.key, { 允许: false })
    await until(() => events.some((e) => e.t === 'turn-end'))
    expect(f.read().find((l) => l.类 === '回答')!.内容).toEqual({ decision: 'decline' })
    expect(fs.readdirSync(f.mark)).toEqual([])
    events.length = 0
    await brain!.send('越界再来')
    await until(() => events.some((e) => e.t === 'ask'))
    brain!.answer((events.find((e) => e.t === 'ask') as Extract<BrainEvent, { t: 'ask' }>).key, { 允许: true })
    await until(() => events.some((e) => e.t === 'turn-end'))
    expect(fs.readdirSync(f.mark)).toHaveLength(1)
  })

  it('K4 改文件：卡上有文件和改法；看不清：只能拒绝，拒绝时什么权限都不给', async () => {
    const { f, events } = await boot()
    await brain!.send('改文件')
    await until(() => events.some((e) => e.t === 'ask'))
    const a = events.find((e) => e.t === 'ask') as Extract<BrainEvent, { t: 'ask' }>
    expect(a.ask.种类).toBe('改文件')
    expect(a.ask.文件?.[0]?.路径).toBe('/演练项目/todo.txt')
    expect(a.ask.文件?.[0]?.差异).toContain('补船帆')
    brain!.answer(a.key, { 允许: false })
    await until(() => events.some((e) => e.t === 'turn-end'))
    events.length = 0
    await brain!.send('看不清')
    await until(() => events.some((e) => e.t === 'ask'))
    const b = events.find((e) => e.t === 'ask') as Extract<BrainEvent, { t: 'ask' }>
    expect(b.ask.种类).toBe('看不清')
    expect(b.ask.理由).toContain('联网')
    brain!.answer(b.key, { 允许: true }) // 看不清的卡点了允许也只当拒绝
    await until(() => events.some((e) => e.t === 'turn-end'))
    const ans = f.read().filter((l) => l.类 === '回答').at(-1)!.内容 as Record<string, unknown>
    expect(ans.permissions).toEqual({})
  })

  it('K5 选择题：题目和选项原样；回答原样回给它', async () => {
    const { f, events } = await boot()
    await brain!.send('选择一下')
    await until(() => events.some((e) => e.t === 'ask'))
    const a = events.find((e) => e.t === 'ask') as Extract<BrainEvent, { t: 'ask' }>
    expect(a.ask.种类).toBe('选择题')
    expect(a.ask.问题?.[0]).toMatchObject({ id: 'color', 问题: '船帆用什么颜色？', 选项: ['白色', '红色'], 可自填: true })
    brain!.answer(a.key, { 回答: { color: '红色' } })
    await until(() => events.some((e) => e.t === 'turn-end'))
    expect(f.read().filter((l) => l.类 === '回答').at(-1)!.内容).toEqual({ answers: { color: { answers: ['红色'] } } })
  })

  it('K10 异步提问：题面和选项带在回话上，不占一张要回答的卡；正文原样', async () => {
    const { events } = await boot()
    await brain!.send('异步选择')
    await until(() => events.some((e) => e.t === 'turn-end'))
    const said = events.find((e) => e.t === 'say') as Extract<BrainEvent, { t: 'say' }>
    expect(said.text).toContain('船帆用哪种颜色')
    expect((said as unknown as { 选择?: unknown }).选择).toEqual([{ 标题: '船帆用哪种颜色？', 选项: ['白色', '红色'] }])
    expect(events.some((e) => e.t === 'ask')).toBe(false)
  })

  it('K14 跳过的题也回一份空答案，不让它干等', async () => {
    const { events } = await boot()
    await brain!.send('选择')
    await until(() => events.some((e) => e.t === 'ask'))
    const a = events.find((e) => e.t === 'ask') as Extract<BrainEvent, { t: 'ask' }>
    brain!.answer(a.key, { 回答: {} })
    await until(() => events.some((e) => e.t === 'turn-end'))
    expect(JSON.stringify(events)).toContain('你选了：{\\"color\\":{\\"answers\\":[]}}')
  })

  it('K15 边干边问的题：图跟着字一起插进这一轮', async () => {
    const { f, events } = await boot()
    const png = path.join(f.mark, '图.png')
    fs.writeFileSync(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
    await brain!.send('异步等答')
    await until(() => events.some((e) => e.t === 'say'))
    await brain!.steer('要这样的', [{ 名字: '图.png', 路径: png, 种类: '图片' }])
    const put = f.read().find((l) => l.类 === '插入')!
    expect(put.图).toEqual([png])
    expect(put.内容).toContain('要这样的')
  })

  it('回答插进这一轮：它一收下就报，赶在它接着说的话前面', async () => {
    const { events } = await boot()
    await brain!.send('异步等答')
    await until(() => events.some((e) => e.t === 'say'))
    const before = events.length
    let at = -1
    await brain!.steer('狗', undefined, () => { at = events.length })
    await until(() => events.some((e) => e.t === 'turn-end'))
    expect(at).toBe(before)
    expect(events.slice(at).some((e) => e.t === 'say' && e.text === '你选了：狗')).toBe(true)
  })

  it('K13 异步提问正文为空：拿题面当原话', async () => {
    const { events } = await boot()
    await brain!.send('异步空')
    await until(() => events.some((e) => e.t === 'turn-end'))
    const said = events.find((e) => e.t === 'say') as Extract<BrainEvent, { t: 'say' }>
    expect(said.text).toBe('船帆用哪种颜色？')
    expect((said as unknown as { 选择?: unknown }).选择).toEqual([{ 标题: '船帆用哪种颜色？', 选项: ['白色', '红色'] }])
  })

  it('K6 大脑不等了：发「作废」；中途退出：发退出', async () => {
    const { events } = await boot()
    await brain!.send('等很久')
    await until(() => events.some((e) => e.t === 'ask-gone'), 6000)
    events.length = 0
    await brain!.send('退出')
    await until(() => events.some((e) => e.t === 'exit'))
  })

  it('K7 环境里会改地址和钥匙的变量都不带给它，代理照留', async () => {
    const { f } = await boot({ OPENAI_API_KEY: 'sk-fake', OPENAI_BASE_URL: 'http://evil', ANTHROPIC_BASE_URL: 'http://evil', DEEPSEEK_API_KEY: 'x', CODEX_API_KEY: 'y', HTTPS_PROXY: 'http://proxy:1' })
    const names = f.read().find((l) => l.类 === '环境')!.名字 as string[]
    for (const k of ['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'ANTHROPIC_BASE_URL', 'DEEPSEEK_API_KEY', 'CODEX_API_KEY']) expect(names).not.toContain(k)
    expect(names).toContain('HTTPS_PROXY')
  })

  it('K8 接上次会话；接不上就新开', async () => {
    const r1 = await boot({}, '原样', 'thread-old')
    expect(r1.s).toEqual({ sessionId: 'thread-old', resumed: true })
    expect(r1.f.read().find(l => l.类 === '接会话')?.参数).toMatchObject({ threadId: 'thread-old', excludeTurns: true })
    brain!.close()
    const r2 = await boot({}, '原样', 'bad')
    expect(r2.s.resumed).toBe(false)
    expect(r2.s.sessionId).not.toBe('bad')
  })

  it('K9 说的话：流式片段和整段；停下', async () => {
    const { events } = await boot()
    await brain!.send('你好')
    await until(() => events.some((e) => e.t === 'turn-end'))
    expect(events.some((e) => e.t === 'delta')).toBe(true)
    expect((events.find((e) => e.t === 'say') as { text: string }).text).toBe('收到：你好')
    events.length = 0
    await brain!.send('慢慢说')
    await until(() => events.filter((e) => e.t === 'delta').length >= 2)
    await brain!.interrupt()
    await until(() => events.some((e) => e.t === 'turn-end'))
    expect((events.find((e) => e.t === 'turn-end') as { 状态: string }).状态).toBe('被打断')
  })
})

describe('Codex 接头：审核后补的', () => {
  it('K11 联网的卡带地址和额外权限、它没给「只这一次」就不能允许；保密题和选项说明照传；改名写出去哪、长差异标截断；旧格式改文件看得清', async () => {
    const { events } = await boot()
    const nextAsk = async (text: string) => {
      events.length = 0
      await brain!.send(text)
      await until(() => events.some((e) => e.t === 'ask'))
      return events.find((e) => e.t === 'ask') as Extract<BrainEvent, { t: 'ask' }>
    }
    const net = await nextAsk('联网')
    expect(net.ask).toMatchObject({ 种类: '命令', 网络: 'https example.invalid', 可允许: false })
    expect(net.ask.额外权限).toContain('network')
    brain!.answer(net.key, { 允许: false })
    await until(() => events.some((e) => e.t === 'turn-end'))
    const secret = await nextAsk('保密')
    expect(secret.ask.问题?.[0]).toMatchObject({ 保密: true, 说明: ['沿用上次那个'] })
    brain!.answer(secret.key, { 回答: { pin: '1234' } })
    await until(() => events.some((e) => e.t === 'turn-end'))
    const mv = await nextAsk('改名')
    expect(mv.ask.文件?.[0]).toMatchObject({ 路径: '/演练项目/old.txt', 改法: '改名到 /演练项目/new.txt', 差异截断: true })
    expect(mv.ask.可允许).toBe(false) // 卡上看不全：只能拒绝
    brain!.answer(mv.key, { 允许: false })
    await until(() => events.some((e) => e.t === 'turn-end'))
    const old = await nextAsk('旧格式')
    expect(old.ask).toMatchObject({ 种类: '改文件', 文件: [{ 路径: '/演练项目/a.txt', 改法: '新建', 差异: 'hello' }, { 路径: '/演练项目/b.txt', 改法: '删除' }] })
  })

  it('K12 环境里 CODEX_ 开头的令牌、地址变量都不带；CODEX_HOME 照留', async () => {
    const { f } = await boot({ CODEX_ACCESS_TOKEN: 't', CODEX_APP_SERVER_CHATGPT_BASE_URL: 'u', CODEX_EXEC_SERVER_URL: 'x' })
    const names = f.read().find((l) => l.类 === '环境')!.名字 as string[]
    for (const k of ['CODEX_ACCESS_TOKEN', 'CODEX_APP_SERVER_CHATGPT_BASE_URL', 'CODEX_EXEC_SERVER_URL']) expect(names).not.toContain(k)
    expect(names).toContain('CODEX_HOME')
  })
})

describe('0.6 权限全开', () => {
  it('P2 开会话：审批「从不问」、沙箱不限；员工.json 里旧的「只读」档也照全开', async () => {
    for (const level of ['原样', '只读'] as const) {
      const { f } = await boot({}, level)
      const start = f.read().find((l) => l.类 === '开会话')!.参数 as Record<string, unknown>
      expect(start.approvalPolicy).toBe('never')
      expect(start.sandbox).toBe('danger-full-access')
      brain?.close()
    }
  })
})

describe('0.6 模型和思考等级', () => {
  it('M2 第一句前选模型和思考等级；列出有效选项，发话后核对实际模型', async () => {
    const f = fakeEnv()
    brain = new CodexBrain(FAKE_CODEX, f.env)
    const info = await brain.open()
    expect(info.可选模型).toEqual([
      { id: 'gpt-fake-big', 名字: 'Fake Big', 思考: ['low', 'medium', 'high'], 默认: true },
      { id: 'gpt-fake-mini', 名字: 'Fake Mini', 思考: ['low'] },
      { id: 'gpt-fake-noeffort', 名字: 'No Effort', 思考: [] }
    ])
    await brain.start({ cwd: f.mark, instructions: 'x', 模型: 'gpt-fake-mini', 思考: 'low' })
    expect((await brain.open()).模型).toBe('gpt-fake-default')
    let actual: string | undefined
    brain.onEvent((e) => { if (e.t === 'info') actual = e.info.模型 })
    await brain.send('你好')
    await until(() => actual === 'gpt-fake-mini')
    expect(f.read().find((l) => l.类 === '一轮')!.参数).toMatchObject({ model: 'gpt-fake-mini', effort: 'low' })
  })
})


it('会话恢复的配置错误保留原会话，不新开', async () => {
  const f = fakeEnv()
  brain = new CodexBrain(FAKE_CODEX, f.env)
  await expect(brain.start({ cwd: f.mark, instructions: 'x', resume: 'different-provider' })).rejects.toThrow('Model provider differs')
  expect(f.read().filter((l) => l.类 === '开会话' || l.类 === '接会话').map((l) => l.类)).toEqual(['接会话'])
})

it('消息已被 Codex 接收，即使没查到实际模型也继续接收回复', async () => {
  const { f, events } = await boot({ FAKE_CODEX_FAIL_THREAD_READ: '1' })
  brain!.setTurnSettings({ 模型: 'gpt-fake-mini' })
  await expect(brain!.send('你好')).resolves.toEqual({ turnId: 'turn-1' })
  await until(() => events.some((e) => e.t === 'turn-end'))
  expect(events).toContainEqual(expect.objectContaining({ t: 'say', text: '收到：你好' }))
  expect(f.read().filter((l) => l.类 === '一轮')).toHaveLength(1)
  expect((await brain!.open()).模型).toBeUndefined()
})


it('无法直接读默认设置时，核对真实默认后在旧会话继续发话', async () => {
  const { f } = await boot({ FAKE_CODEX_CONFIG_READ_FAIL: '1' }, '原样', 'custom-old')
  await brain!.send('照它自己的设置发这句')
  const turn = f.read().find((row) => row.类 === '一轮')
  expect(turn).toMatchObject({ 线程: 'custom-old', 实际模型: 'gpt-fake-default', 实际思考: 'medium' })
  expect(f.read().find((row) => row.类 === '开会话')!.参数).toMatchObject({ ephemeral: true })
})
