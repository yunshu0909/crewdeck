import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { DshBrain, dshPatch } from '../../src/main/brains/dsh'
import type { BrainEvent } from '../../src/main/brains/types'
import { readBrainSettings, writeBrainSetting } from '../../src/main/employees/brain-settings'
import { fakeEnv, until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

const FAKE_DSH = fileURLToPath(new URL('../fakes/fake-dsh.mjs', import.meta.url))
let brain: DshBrain | undefined
afterEach(() => brain?.close())

async function setup(desktop = false, extra: Record<string, string> = {}) {
  const f = fakeEnv(extra)
  const home = path.join(f.mark, '..', 'dsh-home')
  const creds = path.join(f.mark, '..', 'creds.yaml')
  fs.writeFileSync(creds, 'x') // 只为「有没有」；接头不读它
  const patch = path.join(f.mark, '..', 'patch.yml')
  fs.writeFileSync(patch, dshPatch(creds))
  let desktopPatch: string | undefined
  if (desktop) {
    desktopPatch = path.join(f.mark, '..', 'desktop.yml')
    fs.writeFileSync(desktopPatch, '[]\n')
  }
  brain = new DshBrain(FAKE_DSH, f.env, { home, patch, credentials: creds, ...(desktopPatch ? { desktopPatch } : {}) })
  const events: BrainEvent[] = []
  brain.onEvent((e) => events.push(e))
  const info = await brain.open()
  return { f, events, info, home, patch, desktopPatch }
}

async function boot(desktop = false, extra: Record<string, string> = {}) {
  const base = await setup(desktop, extra)
  const s = await brain!.start({ cwd: base.f.mark, instructions: '你是演练员工' })
  return { ...base, s }
}
const lastInfo = (events: BrainEvent[]) => events.filter((e): e is Extract<BrainEvent, { t: 'info' }> => e.t === 'info').at(-1)!.info

describe('0.8.8 DeepSeek Harness 按供应商列模型、原会话切（假程序）', () => {
  it('P1 分组列全：官方、别的供应商、百度千帆（名字去掉前导空格）；实际模型照旧', async () => {
    const { events } = await boot()
    const info = lastInfo(events)
    expect(info.模型).toBe('deepseek-flash')
    expect(info.可选模型?.map((m) => [m.id, m.组, m.名字])).toEqual([
      ['deepseek-flash', 'DeepSeek', 'DeepSeek V4.1 Flash'],
      ['deepseek-v4-pro', 'DeepSeek', 'DeepSeek V4 Pro'],
      ['other-vendor/other-model', 'Other Vendor', 'Other Model'],
      ['baiduqianfan/deepseek-v4.1-flash-1017', '百度千帆', 'DeepSeek-V4.1-Flash-1017']
    ])
    expect(info.可选模型?.[0]?.默认).toBe(true)
  })

  it('P2 原会话切千帆 + 中等思考：先 model 后 reasoning_effort，会话不变，计费变订阅', async () => {
    const { f, events, s } = await boot()
    await brain!.setTurnSettings({ 模型: 'baiduqianfan/deepseek-v4.1-flash-1017', 思考: 'medium' }, () => false)
    await brain!.send('走千帆')
    await until(() => events.some((e) => e.t === 'turn-end'))
    const sets = f.read().filter((l) => l.类 === '设选项')
    expect(sets.map((l) => (l.参数 as Record<string, unknown>).configId)).toEqual(['model', 'reasoning_effort'])
    const turn = f.read().find((l) => l.类 === '一轮')!
    expect(turn).toMatchObject({ 供应商: 'baiduqianfan', 模型: 'deepseek-v4.1-flash-1017', 思考: 'medium', 会话: s.sessionId })
    const info = lastInfo(events)
    expect(info).toMatchObject({ 计费: '订阅', 供应商: '百度千帆', 模型: 'deepseek-v4.1-flash-1017' })
  })

  it('P3 起进程：桌面层在前、Crewdeck 覆盖层在后；覆盖层里没有供应商和钥匙', async () => {
    const { f, patch, desktopPatch } = await boot(true)
    const env = f.read().find((l) => l.类 === '环境')!
    expect(env.参数).toEqual(['--profile', 'acp', '--patch', desktopPatch, '--patch', patch])
    const text = fs.readFileSync(patch, 'utf8')
    expect(text).not.toMatch(/api[_-]?key|sk-/i)
    expect(text).not.toMatch(/baiduqianfan|zhipu|kimi|zai/i)
  })

  it('P4 大脑设置：组合模型键和 medium 能存能读，旧的官方裸 id 照认，乱写的仍拒', () => {
    const place = tempPlace()
    const dir = writeEmployee(place.root, '甲', goodConfig({}))
    writeBrainSetting(dir, 'dsh', { 模型: 'baiduqianfan/deepseek-v4.1-flash-1017', 思考: 'medium' })
    expect(readBrainSettings(dir).dsh).toEqual({ 模型: 'baiduqianfan/deepseek-v4.1-flash-1017', 思考: 'medium' })
    writeBrainSetting(dir, 'dsh', { 模型: 'openai/gpt-5', 思考: 'xhigh' })
    expect(readBrainSettings(dir).dsh).toEqual({ 模型: 'openai/gpt-5', 思考: 'xhigh' })
    writeBrainSetting(dir, 'dsh', { 模型: 'deepseek-v4-pro', 思考: 'off' })
    expect(readBrainSettings(dir).dsh).toEqual({ 模型: 'deepseek-v4-pro', 思考: 'off' })
    for (const 模型 of ['gpt 6', 'a b/c', '../x', 'baiduqianfan/../x']) {
      expect(() => writeBrainSetting(dir, 'dsh', { 模型 })).toThrow(/不认/)
    }
    // 模型 ID 含 / 和 : 时内部键是编码过的，也存得下
    writeBrainSetting(dir, 'dsh', { 模型: 'openrouter-review/qwen%2Fqwen3-235b-a22b%3Afree' })
    expect(readBrainSettings(dir).dsh).toEqual({ 模型: 'openrouter-review/qwen%2Fqwen3-235b-a22b%3Afree' })
  })

  it('P5 探测会话晚回也不抢真实会话：start 等探测完，只开一个会话', async () => {
    const { f, events } = await setup(false, { FAKE_DSH_NEW_DELAY: '200' })
    const probing = brain!.probe(f.mark)
    const s = await brain!.start({ cwd: f.mark, instructions: '你是演练员工' })
    await probing
    const news = f.read().filter((l) => l.类 === '开会话')
    expect(news).toHaveLength(1)
    expect(s.resumed).toBe(false)
    expect(lastInfo(events).模型).toBe('deepseek-flash')
  })

  it('P7 千帆路线附图片仍然内联（官方和千帆是已知支持图片的两条路线）', async () => {
    const { f, events } = await boot(false, { FAKE_DSH_IMAGE: '1' })
    await brain!.setTurnSettings({ 模型: 'baiduqianfan/deepseek-v4.1-flash-1017' }, () => false)
    const image = path.join(f.mark, 'x.png')
    fs.writeFileSync(image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'))
    await brain!.send('看图', [{ 名字: 'x.png', 路径: image, 种类: '图片' }])
    await until(() => events.some((e) => e.t === 'turn-end'))
    const turn = f.read().find((l) => l.类 === '一轮')!
    expect(turn.块).toEqual([
      expect.objectContaining({ type: 'text' }),
      expect.objectContaining({ type: 'image' })
    ])
  })

  it('P6 设值超时后改回官方：不凭旧缓存跳过，下一句仍走官方', async () => {
    const { f, events } = await boot(false, { FAKE_DSH_CONTROL_DELAY: '6500', FAKE_DSH_CONTROL_DELAY_ONCE: '1' })
    await expect(brain!.setTurnSettings({ 模型: 'baiduqianfan/deepseek-v4.1-flash-1017', 思考: 'high' }, () => false)).rejects.toThrow(/超时|未确认|没有返回/)
    await brain!.setTurnSettings({ 模型: 'deepseek-flash', 思考: 'high' }, () => false)
    await brain!.send('回官方')
    await until(() => events.some((e) => e.t === 'turn-end'))
    const turn = f.read().filter((l) => l.类 === '一轮').at(-1)!
    expect(turn).toMatchObject({ 供应商: 'deepseek-official', 模型: 'deepseek-flash', 思考: 'high' })
  })
})

describe('接旧会话时原来的模型下架了（假程序）', () => {
  const OLD = { provider: 'baiduqianfan', model: 'deepseek-v4.1-flash-0901' }
  async function delisted(extra: Record<string, string> = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-fake-'))
    const file = path.join(dir, 'delisted.json')
    fs.writeFileSync(file, JSON.stringify({ sessionId: 's-old', ...OLD }))
    const base = await setup(false, { FAKE_DSH_DELISTED_FILE: file, ...extra })
    return { ...base, file }
  }
  const processes = (f: { read: () => Array<Record<string, unknown>> }) => f.read().filter((l) => l.类 === '环境')

  it('D1 改过来接回原来的对话：临时进程只带一层占位配置（不带桌面层、覆盖层和用户凭据，官方两条通道关掉）把模型改到面板选的，随后在原会话里发；对话里说一声', async () => {
    const { f, events, patch, file } = await delisted({ MY_SERVICE_API_TOKEN: 'fake-secret-value' })
    let handoffAsked = false
    const s = await brain!.start({ cwd: f.mark, instructions: '你是演练员工', resume: 's-old', 模型: 'baiduqianfan/deepseek-v4.1-flash-1017', prepareHandoffIfNew: async () => { handoffAsked = true; return '交接' } })
    expect(s).toMatchObject({ sessionId: 's-old', resumed: true })
    expect(s.note).toMatch(/deepseek-v4\.1-flash-0901 已下架.*接回原来的对话/)
    expect(handoffAsked).toBe(false)
    // 临时进程：正常那几层在前、占位层在最后；占位层没有钥匙、地址不存在；改到它的默认模型；用完关会话、删占位文件
    const procs = processes(f)
    expect(procs).toHaveLength(2)
    const repairArgs = procs[1]!.参数 as string[]
    // 员工环境里你存的密钥不带给临时进程（只查有没有这个名字）
    expect(procs[0]!.名字 as string[]).toContain('MY_SERVICE_API_TOKEN')
    expect(procs[1]!.名字 as string[]).not.toContain('MY_SERVICE_API_TOKEN')
    expect(repairArgs).toHaveLength(4)
    expect(repairArgs.slice(0, 3)).toEqual(['--profile', 'acp', '--patch'])
    expect(repairArgs[3]).toMatch(/patch\.yml\.repair-[0-9a-f-]{36}\.yml$/)
    expect(fs.readdirSync(path.dirname(patch)).filter((n) => n.includes('.repair'))).toEqual([])
    const fixed = f.read().find((l) => l.类 === '修会话')!
    expect(fixed).toMatchObject({ 会话: 's-old', 改成: JSON.stringify(['baiduqianfan', 'deepseek-v4.1-flash-1017']) })
    expect(fixed.占位).toContain('"deepseek-v4.1-flash-0901"')
    expect(fixed.占位).toContain('placeholder.invalid')
    expect(fixed.占位).not.toMatch(/api[_-]?key|sk-|deepseek-official/i)
    // 不拿用户凭据去问官方目录：凭据指向不存在的文件、官方两条通道关掉、不带覆盖层（覆盖层里写着用户凭据的位置）
    expect(fixed.占位).not.toContain(path.join(f.mark, '..', 'creds.yaml'))
    expect(fixed.占位).toMatch(/- id: credentials\n  config:\n    path: "\/nonexistent\//)
    expect(fixed.占位).toContain('- id: llm-deepseek\n  disabled: true')
    expect(fixed.占位).toContain('- id: llm-deepseek-account\n  disabled: true')
    expect(f.read().some((l) => l.类 === '关会话' && l.会话 === 's-old')).toBe(true)
    expect(fs.existsSync(file)).toBe(false)
    await brain!.setTurnSettings({ 模型: 'baiduqianfan/deepseek-v4.1-flash-1017' }, () => false)
    await brain!.send('接着聊')
    await until(() => events.some((e) => e.t === 'turn-end'))
    expect(f.read().find((l) => l.类 === '一轮')).toMatchObject({ 会话: 's-old', 供应商: 'baiduqianfan', 模型: 'deepseek-v4.1-flash-1017' })
    expect(f.read().filter((l) => l.类 === '开会话')).toHaveLength(0)
  })

  it('D2 改不过来：不再一直报 Internal error，新开一段带交接；点选项那种只许接原会话的照旧报接不上', async () => {
    const { f, patch } = await delisted({ FAKE_DSH_REPAIR_FAIL: '1' })
    let handoffAsked = false
    const s = await brain!.start({ cwd: f.mark, instructions: '你是演练员工', resume: 's-old', 模型: 'baiduqianfan/deepseek-v4.1-flash-1017', prepareHandoffIfNew: async () => { handoffAsked = true; return '交接' } })
    expect(s.resumed).toBe(false)
    expect(s.note).toBeUndefined()
    expect(handoffAsked).toBe(true)
    expect(fs.readdirSync(path.dirname(patch)).filter((n) => n.includes('.repair'))).toEqual([])
    brain!.close()
    const again = await delisted({ FAKE_DSH_REPAIR_FAIL: '1' })
    await expect(brain!.start({ cwd: again.f.mark, instructions: '你是演练员工', resume: 's-old', requireResume: 's-old' })).rejects.toThrow('原来的会话接不上了')
  })

  it('D3 读不到它的默认模型：不猜着改，也不起临时进程；照接不上新开一段', async () => {
    const { f } = await delisted({ FAKE_DSH_DUMP_FAIL: '1' })
    const s = await brain!.start({ cwd: f.mark, instructions: '你是演练员工', resume: 's-old', prepareHandoffIfNew: async () => '交接' })
    expect(s.resumed).toBe(false)
    expect(processes(f)).toHaveLength(1)
    expect(f.read().some((l) => l.类 === '修会话')).toBe(false)
  })

  it('D5 对话里：你发的这句接回原来的对话，先出一行「原来的模型已下架」，员工照常回', async () => {
    const { Relay } = await import('../../src/main/relay')
    const { acceptGuard } = await import('../../src/main/employees/guard')
    const { readLog } = await import('../../src/main/conversation/log')
    const { saveSession } = await import('../../src/main/brains/sessions')
    const place = tempPlace()
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-fake-')), 'delisted.json')
    fs.writeFileSync(file, JSON.stringify({ sessionId: 's-old', ...OLD }))
    // 它设置里的默认是千帆新版（像真机那样：千帆 1017 换成新版后默认也跟着换）；没手选模型就改到它
    const def = path.join(path.dirname(file), 'default.json')
    fs.writeFileSync(def, JSON.stringify({ provider: 'baiduqianfan', model: 'deepseek-v4.1-flash-1017' }))
    const f = fakeEnv({ FAKE_DSH_DELISTED_FILE: file, FAKE_DSH_DEFAULT_FILE: def })
    const creds = path.join(f.mark, '..', 'creds.yaml')
    fs.writeFileSync(creds, 'x')
    const patch = path.join(f.mark, '..', 'patch.yml')
    fs.writeFileSync(patch, dshPatch(creds))
    const work = path.join(place.root, '项目')
    fs.mkdirSync(work, { recursive: true })
    const dir = writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 主脑: 'dsh', 能换成: [], 工作目录: '{根}/项目' }), '我是甲')
    acceptGuard(place, '甲')
    saveSession(place.state, dir, { 脑: 'dsh', 会话: 's-old', 工作目录: work })
    const relay = new Relay(place, (() => new DshBrain(FAKE_DSH, f.env, { home: path.join(f.mark, '..', 'h'), patch, credentials: creds })) as never, () => undefined)
    try {
      await relay.send('甲', '接着聊')
      await until(() => readLog(dir).entries.some((e) => e.内容 === '结束'), 15000)
      const marks = readLog(dir).entries.filter((e) => e.类 === '标记').map((e) => String(e.内容))
      expect(marks).toContain('原来用的模型 deepseek-v4.1-flash-0901 已下架，已接回原来的对话，接着用现在的模型')
      expect(marks.some((m) => m.includes('大脑没接上') || m.includes('新开了一段'))).toBe(false)
      expect(readLog(dir).entries.some((e) => e.类 === '员工')).toBe(true)
      expect(f.read().find((l) => l.类 === '一轮')).toMatchObject({ 会话: 's-old' })
    } finally {
      relay.shutdown()
    }
  })

  it('D6 两个员工同时修各自的旧会话（共用同一份覆盖层和会话目录）：占位文件互不覆盖、互不误删，两边都接回原对话', async () => {
    const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-fake-'))
    const creds = path.join(shared, 'creds.yaml')
    fs.writeFileSync(creds, 'x')
    const patch = path.join(shared, 'patch.yml')
    fs.writeFileSync(patch, dshPatch(creds))
    const one = (session: string, model: string) => {
      const file = path.join(shared, `${session}.json`)
      fs.writeFileSync(file, JSON.stringify({ sessionId: session, provider: 'baiduqianfan', model }))
      const f = fakeEnv({ FAKE_DSH_DELISTED_FILE: file })
      return { f, b: new DshBrain(FAKE_DSH, f.env, { home: path.join(shared, 'home'), patch, credentials: creds }) }
    }
    const a = one('s-a', 'old-model-a')
    const b = one('s-b', 'old-model-b')
    try {
      await Promise.all([a.b.open(), b.b.open()])
      const [sa, sb] = await Promise.all([
        a.b.start({ cwd: a.f.mark, instructions: '甲', resume: 's-a', 模型: 'baiduqianfan/deepseek-v4.1-flash-1017', prepareHandoffIfNew: async () => '交接' }),
        b.b.start({ cwd: b.f.mark, instructions: '乙', resume: 's-b', 模型: 'baiduqianfan/deepseek-v4.1-flash-1017', prepareHandoffIfNew: async () => '交接' })
      ])
      expect(sa).toMatchObject({ sessionId: 's-a', resumed: true })
      expect(sb).toMatchObject({ sessionId: 's-b', resumed: true })
      expect(fs.readdirSync(shared).filter((n) => n.includes('.repair'))).toEqual([])
    } finally {
      a.b.close()
      b.b.close()
    }
  })

  it('D7 要换去的是官方模型（没选、默认是官方）：官方目录要联网带凭据才拿得到，不修、不起临时进程；新开一段带交接，对话照常接着聊', async () => {
    const { f } = await delisted()
    let handoffAsked = false
    const s = await brain!.start({ cwd: f.mark, instructions: '你是演练员工', resume: 's-old', prepareHandoffIfNew: async () => { handoffAsked = true; return '交接' } })
    expect(s.resumed).toBe(false)
    expect(handoffAsked).toBe(true)
    expect(processes(f)).toHaveLength(1)
    expect(f.read().some((l) => l.类 === '修会话')).toBe(false)
  })

  it('D8 面板还选着下架的那个模型：不拿它当目标，改到它设置里可用的第三方默认，接回原来的对话', async () => {
    const def = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-fake-')), 'default.json')
    fs.writeFileSync(def, JSON.stringify({ provider: 'baiduqianfan', model: 'deepseek-v4.1-flash-1017' }))
    const { f } = await delisted({ FAKE_DSH_DEFAULT_FILE: def })
    const s = await brain!.start({ cwd: f.mark, instructions: '你是演练员工', resume: 's-old', 模型: `${OLD.provider}/${OLD.model}`, prepareHandoffIfNew: async () => '交接' })
    expect(s).toMatchObject({ sessionId: 's-old', resumed: true })
    expect(f.read().find((l) => l.类 === '修会话')).toMatchObject({ 改成: JSON.stringify(['baiduqianfan', 'deepseek-v4.1-flash-1017']) })
  })

  it('D9 要换去的是官方账号通道的模型：和按量那条一样不修，新开一段带交接', async () => {
    const { f } = await delisted()
    let handoffAsked = false
    const s = await brain!.start({ cwd: f.mark, instructions: '你是演练员工', resume: 's-old', 模型: 'deepseek-account/deepseek-flash', prepareHandoffIfNew: async () => { handoffAsked = true; return '交接' } })
    expect(s.resumed).toBe(false)
    expect(handoffAsked).toBe(true)
    expect(processes(f)).toHaveLength(1)
  })

  it('D10 新会话的接手模型和准备交接时以为的不一样：实际是官方就照常带说明和交接；实际是另一家第三方只扣交接、员工说明照带', async () => {
    const { f, events } = await setup(false)
    await brain!.start({ cwd: f.mark, instructions: '你是演练员工', handoffIfNew: '交接要点X', handoffRecipient: 'baiduqianfan/deepseek-v4.1-flash-0901' })
    await brain!.setTurnSettings({}, () => false)
    await brain!.send('继续')
    await until(() => events.some((e) => e.t === 'turn-end'))
    const first = f.read().find((l) => l.类 === '一轮')!
    expect(first).toMatchObject({ 供应商: 'deepseek-official' })
    expect(String(first.内容)).toContain('你是演练员工')
    expect(String(first.内容)).toContain('交接要点X')
    expect(events.some((e) => e.t === 'handoff-skipped')).toBe(false)
    brain!.close()
    const other = await setup(false)
    await brain!.start({ cwd: other.f.mark, instructions: '你是演练员工', handoffIfNew: '交接要点Y', handoffRecipient: 'baiduqianfan/deepseek-v4.1-flash-0901' })
    await brain!.setTurnSettings({ 模型: 'baiduqianfan/deepseek-v4.1-flash-1017' }, () => false)
    await brain!.send('继续')
    await until(() => other.events.some((e) => e.t === 'turn-end'))
    const second = other.f.read().find((l) => l.类 === '一轮')!
    expect(second).toMatchObject({ 供应商: 'baiduqianfan', 模型: 'deepseek-v4.1-flash-1017' })
    expect(String(second.内容)).toContain('你是演练员工')
    expect(String(second.内容)).not.toContain('交接要点Y')
    expect(other.events.some((e) => e.t === 'handoff-skipped')).toBe(true)
  })

  it('D4 别的接会话报错不当成下架：照旧报原话', async () => {
    const { f } = await setup(false)
    await expect(brain!.start({ cwd: f.mark, instructions: '你是演练员工', resume: 'bad', requireResume: 'bad' })).rejects.toThrow('原来的会话接不上了')
    const err = Object.assign(new Error('Internal error'), { details: { details: 'something else broke' } })
    const { delistedRoute, resumeGone } = await import('../../src/main/brains/dsh-resume')
    expect(delistedRoute(err)).toBeUndefined()
    expect(resumeGone(err, 's-old')).toBe(false)
    expect(delistedRoute(Object.assign(new Error('Internal error'), { details: { details: 'pi-ai provider "baiduqianfan" has no configured model "deepseek-v4.1-flash-1017"' } }))).toEqual({ provider: 'baiduqianfan', model: 'deepseek-v4.1-flash-1017' })
  })
})
