import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { DshBrain, dshPatch } from '../../src/main/brains/dsh'
import type { BrainEvent } from '../../src/main/brains/types'
import { fakeEnv, until } from './brain-helpers'

const FAKE_DSH = fileURLToPath(new URL('../fakes/fake-dsh.mjs', import.meta.url))
let brain: DshBrain | undefined
afterEach(() => brain?.close())

async function boot(extra: Record<string, string> = {}, resume?: string) {
  const f = fakeEnv(extra)
  const home = path.join(f.mark, '..', 'dsh-home')
  const creds = path.join(f.mark, '..', 'creds.yaml')
  fs.writeFileSync(creds, 'x') // 只为「有没有」；接头不读它
  const patch = path.join(f.mark, '..', 'patch.yml')
  fs.writeFileSync(patch, dshPatch(creds))
  brain = new DshBrain(FAKE_DSH, f.env, { home, patch, credentials: creds })
  const events: BrainEvent[] = []
  brain.onEvent((e) => events.push(e))
  const info = await brain.open()
  const s = await brain.start({ cwd: f.mark, instructions: '你是演练员工', ...(resume ? { resume } : {}) })
  return { f, events, info, s, home, patch }
}
const asks = (ev: BrainEvent[]) => ev.filter((e): e is Extract<BrainEvent, { t: 'ask' }> => e.t === 'ask')

describe('DeepSeek Harness 接头（假程序）', () => {
  it('H1 程序、版本、按量扣钱；起的是 acp 入口、自己的数据目录、覆盖层；覆盖层只写凭据文件位置和模型', async () => {
    const { f, info, home, patch } = await boot()
    expect(info).toMatchObject({ 脑: 'dsh', 程序: FAKE_DSH, 计费: '按量扣钱' })
    expect(info.版本).toContain('fake-dsh')
    expect(info.登录).toMatch(/钥匙/)
    const env = f.read().find((l) => l.类 === '环境')!
    expect(env.参数).toEqual(['--profile', 'acp', '--patch', patch])
    expect(env.DSH_HOME).toBe(home)
    const text = fs.readFileSync(patch, 'utf8')
    expect(text).toContain('creds.yaml')
    expect(text).toContain('deepseek-flash')
    expect(text).not.toMatch(/api[_-]?key|sk-/i)
  })

  it('H2 员工说明放在新会话第一句前面；之后的句子不再带', async () => {
    const { f, events } = await boot()
    await brain!.send('你好')
    await until(() => events.some((e) => e.t === 'turn-end'))
    events.length = 0
    await brain!.send('再说一句')
    await until(() => events.some((e) => e.t === 'turn-end'))
    const turns = f.read().filter((l) => l.类 === '一轮').map((l) => String(l.内容))
    expect(turns[0]).toContain('你是演练员工')
    expect(turns[0]).toContain('你好')
    expect(turns[1]).toBe('再说一句')
    expect((events.find((e) => e.t === 'say') as { text: string }).text).toBe('收到：再说一句')
  })

  it('H3 越界：卡上写清命令、要的权限、理由；不点就一直等；拒绝回 reject-once 不执行，允许回 allow-once 才执行', async () => {
    const { f, events } = await boot()
    await brain!.send('越界')
    await until(() => asks(events).length > 0)
    const a = asks(events)[0]!
    expect(a.ask).toMatchObject({ 种类: '命令', 理由: '要在工作目录以外建一个文件', 额外权限: 'danger-full-access', 可允许: true })
    expect(a.ask.命令).toContain('touch')
    await new Promise((r) => setTimeout(r, 1500))
    expect(f.read().filter((l) => l.类 === '回答')).toHaveLength(0)
    brain!.answer(a.key, { 允许: false })
    await until(() => events.some((e) => e.t === 'turn-end'))
    expect(f.read().find((l) => l.类 === '回答')!.内容).toEqual({ outcome: { outcome: 'selected', optionId: 'reject-once' } })
    expect(fs.readdirSync(f.mark)).toEqual([])
    events.length = 0
    await brain!.send('越界，总是也给了')
    await until(() => asks(events).length > 0)
    brain!.answer(asks(events)[0]!.key, { 允许: true })
    await until(() => events.some((e) => e.t === 'turn-end'))
    expect(f.read().filter((l) => l.类 === '回答').at(-1)!.内容).toEqual({ outcome: { outcome: 'selected', optionId: 'allow-once' } })
    expect(fs.readdirSync(f.mark)).toHaveLength(1)
  })

  it('H4 对不上先报的工具调用：看不清，点允许也按拒绝回', async () => {
    const { f, events } = await boot()
    await brain!.send('看不清')
    await until(() => asks(events).length > 0)
    expect(asks(events)[0]!.ask.种类).toBe('看不清')
    brain!.answer(asks(events)[0]!.key, { 允许: true })
    await until(() => events.some((e) => e.t === 'turn-end'))
    expect(f.read().find((l) => l.类 === '回答')!.内容).toEqual({ outcome: { outcome: 'selected', optionId: 'reject-once' } })
  })

  it('H5 停下回 cancel，这一轮按被打断收；中途退出发退出', async () => {
    const { events } = await boot()
    await brain!.send('慢慢说')
    await until(() => events.filter((e) => e.t === 'delta').length >= 2)
    await brain!.interrupt()
    await until(() => events.some((e) => e.t === 'turn-end'))
    expect((events.find((e) => e.t === 'turn-end') as { 状态: string }).状态).toBe('被打断')
    events.length = 0
    await brain!.send('退出')
    await until(() => events.some((e) => e.t === 'exit'))
  })

  it('H6 接上次会话；接不上就新开', async () => {
    const r1 = await boot({}, 's-old')
    expect(r1.s).toEqual({ sessionId: 's-old', resumed: true })
    brain!.close()
    const r2 = await boot({}, 'bad')
    expect(r2.s.resumed).toBe(false)
  })

  it('H7 DEEPSEEK_ 等钥匙变量不带给它', async () => {
    const { f } = await boot({ DEEPSEEK_API_KEY: 'sk-x', OPENAI_API_KEY: 'k' })
    const names = f.read().find((l) => l.类 === '环境')!.名字 as string[]
    expect(names).not.toContain('DEEPSEEK_API_KEY')
    expect(names).not.toContain('OPENAI_API_KEY')
  })
})

describe('DeepSeek Harness 接头：计划审核后补的', () => {
  it('H8 接上的会话第一句也带最新说明；覆盖层钉了权限预设；DSH_ 变量不带', async () => {
    const { f, events } = await boot({ DSH_PERMISSION_MODE: 'danger-full-access' }, 's-old')
    await brain!.send('你好')
    await until(() => events.some((e) => e.t === 'turn-end'))
    expect(String(f.read().find((l) => l.类 === '一轮')!.内容)).toContain('你是演练员工')
    const env = f.read().find((l) => l.类 === '环境')!
    expect(env.名字 as string[]).not.toContain('DSH_PERMISSION_MODE')
    expect(fs.readFileSync(String((env.参数 as string[])[3]), 'utf8')).toContain('defaultPreset: danger-full-access')
  })

  it('H9 停下时挂着的卡回「已取消」并作废', async () => {
    const { f, events } = await boot()
    await brain!.send('越界')
    await until(() => events.some((e) => e.t === 'ask'))
    await brain!.interrupt()
    await until(() => events.some((e) => e.t === 'ask-gone'))
    await until(() => f.read().some((l) => l.类 === '回答'))
    expect(f.read().find((l) => l.类 === '回答')!.内容).toEqual({ outcome: { outcome: 'cancelled' } })
  })
})

describe('DeepSeek Harness 接头：首审后补的', () => {
  it('H10 覆盖层按条目编号钉权限预设；装了 dsh 的话，用它合并后的配置核对', async () => {
    const text = dshPatch('/x/.credentials.yaml')
    expect(text).toContain('- id: permission')
    const { execFileSync } = await import('node:child_process')
    let dsh = ''
    try {
      dsh = execFileSync('/bin/zsh', ['-lc', 'command -v dsh'], { encoding: 'utf8' }).trim()
    } catch {
      return // 没装就只核对写法
    }
    const dir = fakeEnv().mark
    const patch = path.join(dir, 'p.yml')
    fs.writeFileSync(patch, text)
    const merged = execFileSync(dsh, ['--profile', 'acp', '--patch', patch, '--dump-config'], { encoding: 'utf8', env: { ...process.env, DSH_HOME: path.join(dir, 'home') } })
    expect(merged).toMatch(/- id: permission[\s\S]{0,120}defaultPreset: danger-full-access/)
  })

  it('H11 卡上：命令的 workdir 按会话目录算出实际位置；编辑写清旧的换成新的、替换所有；整文件写空写明会覆盖；都带上要的权限', async () => {
    const { f, events } = await boot()
    const next = async (text: string) => {
      events.length = 0
      await brain!.send(text)
      await until(() => events.some((e) => e.t === 'ask'))
      const a = events.find((e) => e.t === 'ask') as Extract<BrainEvent, { t: 'ask' }>
      brain!.answer(a.key, { 允许: false })
      await until(() => events.some((e) => e.t === 'turn-end'))
      return a.ask
    }
    const cmd = await next('换目录')
    expect(cmd.目录).toBe(path.resolve(f.mark, '../另一目录'))
    const ed = await next('编辑')
    expect(ed.文件?.[0]).toMatchObject({ 路径: '/演练项目/config.txt', 改法: '替换（所有出现的地方）' })
    expect(ed.文件?.[0]?.差异).toContain('-  enabled=true')
    expect(ed.额外权限).toBe('danger-full-access')
    const wr = await next('写空')
    expect(wr.文件?.[0]).toMatchObject({ 改法: '整个写成下面的内容（原来的会被覆盖）', 差异: '（写成空文件）' })
  })
})

describe('DeepSeek Harness 接头：复查后补的', () => {
  it('H12 工作目录经软链接再用 ..：卡上写真实位置', async () => {
    const { f, events } = await boot()
    const base = path.join(f.mark, '..')
    fs.mkdirSync(path.join(base, 'elsewhere', 'sub'), { recursive: true })
    fs.symlinkSync(path.join(base, 'elsewhere', 'sub'), path.join(f.mark, 'link'))
    const b = brain as unknown as { onRequest: (id: number, m: string, p: Record<string, unknown>) => void; tools: Map<string, unknown>; turnId?: string }
    b.tools.set('c1', { title: 'bash', rawInput: { command: 'pwd', workdir: 'link/..' } })
    b.turnId = 't'
    b.onRequest(1, 'session/request_permission', { toolCall: { toolCallId: 'c1' }, options: [{ optionId: 'a', kind: 'allow_once' }] })
    const a = events.find((e) => e.t === 'ask') as Extract<BrainEvent, { t: 'ask' }>
    expect(a.ask.目录).toBe(fs.realpathSync(path.join(base, 'elsewhere')))
  })

  it('H13 改动太长卡上看不全：只能拒绝', async () => {
    const { events } = await boot()
    const b = brain as unknown as { onRequest: (id: number, m: string, p: Record<string, unknown>) => void; tools: Map<string, unknown>; turnId?: string }
    b.tools.set('c2', { title: 'edit', rawInput: { file_path: '/a.txt', old_string: 'x'.repeat(9000), new_string: '新的' } })
    b.turnId = 't'
    b.onRequest(2, 'session/request_permission', { toolCall: { toolCallId: 'c2' }, options: [{ optionId: 'a', kind: 'allow_once' }, { optionId: 'r', kind: 'reject_once' }] })
    const a = events.find((e) => e.t === 'ask') as Extract<BrainEvent, { t: 'ask' }>
    expect(a.ask.可允许).toBe(false)
    expect(a.ask.理由).toMatch(/没法看全/)
  })
})

describe('0.6 权限全开', () => {
  it('P3 覆盖层把权限预设钉在「完全放开」', () => {
    expect(dshPatch('/x/creds.yaml')).toMatch(/- id: permission[\s\S]{0,120}defaultPreset: danger-full-access/)
  })
})

describe('最后一句比「结束」晚到', () => {
  it('H-late 先回结束、最后一句随后才到：这句在 turn-end 之前作为说完的话发出', async () => {
    const { events } = await boot()
    await brain!.send('晚到')
    await until(() => events.some((e) => e.t === 'turn-end'))
    await new Promise((r) => setTimeout(r, 100))
    const end = events.findIndex((e) => e.t === 'turn-end')
    const last = events.findIndex((e) => e.t === 'say' && e.text.includes('最后一句晚到了'))
    expect(last).toBeGreaterThanOrEqual(0)
    expect(last).toBeLessThan(end)
    expect(events.slice(end + 1).filter((e) => e.t === 'delta' || e.t === 'say')).toEqual([])
  })
})

describe('整轮唯一一段话在结束之后才到', () => {
  it('H-late2 结束后 80 毫秒才到的唯一一句照样算这一轮说完的话；下一句不重复带说明', async () => {
    const { f, events } = await boot()
    await brain!.send('只晚到')
    await until(() => events.some((e) => e.t === 'turn-end'))
    const end = events.findIndex((e) => e.t === 'turn-end')
    const last = events.findIndex((e) => e.t === 'say' && e.text.includes('唯一一句晚到了'))
    expect(last).toBeGreaterThanOrEqual(0)
    expect(last).toBeLessThan(end)
    await brain!.send('再说一句')
    await until(() => events.filter((e) => e.t === 'turn-end').length === 2)
    const turns = f.read().filter((l) => l.类 === '一轮').map((l) => String(l.内容))
    expect(turns[1]).toBe('再说一句')
  })
})
