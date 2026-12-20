import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CodexBrain } from '../../src/main/brains/codex'
import { readLog, appendEntry } from '../../src/main/conversation/log'
import { acceptGuard } from '../../src/main/employees/guard'
import { Relay } from '../../src/main/relay'
import { FAKE_CODEX, fakeEnv, until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

let relay: Relay | undefined
afterEach(() => relay?.shutdown())

const setupPlace = (dirs: Record<string, string>) => ({ root: path.dirname(path.dirname(dirs['甲']!)), state: lastState })
let lastState = ''

function setup(names = ['甲']) {
  const place = tempPlace()
  lastState = place.state
  const f = fakeEnv({ FAKE_LONG_PAGE: path.join(place.root, '员工/甲/记忆/长期要记的.md') })
  const dirs: Record<string, string> = {}
  for (const n of names) {
    dirs[n] = writeEmployee(place.root, n, goodConfig({ 名字: `${n}员工`, 工作目录: '{根}/项目' }), `我是${n}`)
    acceptGuard(place, n)
  }
  fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
  const emitted: Array<{ who: string; e: { t?: string } & Record<string, unknown> }> = []
  relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, f.env), (who, e) => emitted.push({ who, e: e as { t?: string } }))
  const kinds = (n: string) => readLog(dirs[n]!).entries.map((e) => `${e.类}:${typeof e.内容 === 'string' ? e.内容 : (e.内容 as { 状态?: string; 种类?: string }).状态 ?? (e.内容 as { 种类?: string }).种类}`)
  return { place, f, dirs, emitted, kinds }
}

const lastCard = (dir: string) =>
  readLog(dir).entries.filter((e) => e.类 === '确认').map((e) => e.内容 as { 卡: string; 状态: string }).at(-1)!

describe('带话', () => {
  it('Y1 说一句：记你、开始、员工、结束；状态在干活到空闲', async () => {
    const { kinds } = setup()
    await relay!.send('甲', '你好')
    await until(() => kinds('甲').includes('标记:结束'))
    expect(kinds('甲')).toEqual(['你:你好', '标记:开始', '员工:收到：你好', '标记:结束'])
    expect(relay!.status('甲')).toBe('空闲')
  })

  it('握手失败保留一次原话，重试恢复，再断开仍能处理下一次启动失败', async () => {
    const { place, f, kinds } = setup()
    relay!.shutdown()
    const missing = path.join(f.mark, '启动时已移走')
    let program = missing
    relay = new Relay(place, () => new CodexBrain(program, f.env), () => undefined)
    const failed = async (text: string) => {
      const before = kinds('甲').length
      await expect(relay!.submit('甲', text)).resolves.toMatchObject({ 已记下: { 类: '你', 内容: text }, 失败: expect.stringMatching(/ENOENT/) })
      expect(kinds('甲').slice(before)).toEqual(['你:' + text, '标记:开始', expect.stringMatching(/^标记:大脑没接上：/), '标记:结束'])
      expect(kinds('甲').filter(k => k === '你:' + text)).toHaveLength(1)
      expect(relay!.status('甲')).toBe('空闲')
    }
    await failed('第一次')
    await expect(relay.retryLast('甲')).rejects.toThrow(/ENOENT/)
    expect(kinds('甲').filter(k => k === '你:第一次')).toHaveLength(1)
    program = FAKE_CODEX
    await relay.retryLast('甲')
    await until(() => kinds('甲').includes('员工:收到：第一次') && relay!.status('甲') === '空闲')
    expect(kinds('甲').filter(k => k === '你:第一次')).toHaveLength(1)
    await relay.submit('甲', '退出')
    await until(() => kinds('甲').includes('标记:被打断'))
    program = missing
    await failed('第二次')
  })

  it('Y2 员工写页、进度入档，对话不自动提示已记住', async () => {
    const { dirs, kinds } = setup()
    await relay!.send('甲', '演练写偏好')
    await until(() => kinds('甲').includes('标记:结束'))
    expect(kinds('甲').some(k => k.startsWith('记住:'))).toBe(false)
    expect(fs.readFileSync(path.join(dirs['甲']!, '记忆', '长期要记的.md'), 'utf8')).toContain('老板喜欢短句')
    expect(fs.readFileSync(path.join(dirs['甲']!, '工作记录', '记录.md'), 'utf8')).toContain('记下了老板的偏好')
  })

  it('Y3 确认：等你、拒绝；同一张卡答第二次、别的员工去答都被拒；大脑只收到一次', async () => {
    const { dirs, f, kinds } = setup(['甲', '乙'])
    await relay!.send('甲', '越界')
    await until(() => lastCard(dirs['甲']!)?.状态 === '等你')
    expect(relay!.status('甲')).toBe('等你确认')
    const card = lastCard(dirs['甲']!).卡
    expect(() => relay!.answer('乙', card, { 允许: true })).toThrow()
    relay!.answer('甲', card, { 允许: false })
    expect(() => relay!.answer('甲', card, { 允许: true })).toThrow()
    await until(() => kinds('甲').includes('标记:结束'))
    expect(kinds('甲')).toContain('确认:你拒绝了')
    expect(f.read().filter((l) => l.类 === '回答')).toHaveLength(1)
    expect(fs.readdirSync(f.mark)).toEqual([])
  })

  it('Y4 大脑不等了：卡作废，再点被拒', async () => {
    const { dirs, kinds } = setup()
    await relay!.send('甲', '等很久')
    await until(() => lastCard(dirs['甲']!)?.状态 === '等你')
    const card = lastCard(dirs['甲']!).卡
    await until(() => kinds('甲').includes('确认:作废'), 6000)
    expect(() => relay!.answer('甲', card, { 允许: true })).toThrow(/作废/)
  })

  it('Y5 大脑中途退出：被打断，不自动重跑；下一句重新起', async () => {
    const { f, kinds } = setup()
    await relay!.send('甲', '退出')
    await until(() => kinds('甲').includes('标记:被打断'))
    expect(relay!.status('甲')).toBe('空闲')
    const turns = () => f.read().filter((l) => l.类 === '一轮').length
    await new Promise((r) => setTimeout(r, 500))
    expect(turns()).toBe(1)
    await relay!.send('甲', '还在吗')
    await until(() => kinds('甲').filter((k) => k === '标记:结束').length >= 1)
    expect(turns()).toBe(2)
  })

  it('Y6 在干活时再发被拒；停下记一笔', async () => {
    const { kinds } = setup()
    await relay!.send('甲', '慢慢说')
    await expect(relay!.send('甲', '插一句')).rejects.toThrow(/还在干活/)
    await relay!.stop('甲')
    await until(() => kinds('甲').includes('标记:结束'))
    expect(kinds('甲')).toContain('标记:你停下了')
  })

  it('Y7 重启：没结束的一轮补被打断，挂着的卡补作废（重启过）', async () => {
    const { place, dirs, kinds } = setup()
    appendEntry(dirs['甲']!, '你', '越界')
    appendEntry(dirs['甲']!, '标记', '开始')
    appendEntry(dirs['甲']!, '确认', { 卡: 'old-card', 状态: '等你', 种类: '命令', 命令: 'touch x' })
    relay!.shutdown()
    relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, fakeEnv().env), () => undefined)
    relay.startup()
    expect(kinds('甲')).toContain('标记:被打断')
    const cards = readLog(dirs['甲']!).entries.filter((e) => e.类 === '确认').map((e) => e.内容 as { 卡: string; 状态: string; 原因?: string })
    expect(cards.at(-1)).toMatchObject({ 卡: 'old-card', 状态: '作废' })
    expect(() => relay!.answer('甲', 'old-card', { 允许: true })).toThrow()
  })

  it('Y8 设置被改过的员工发不出去，什么都不记、不起大脑', async () => {
    const { dirs, f } = setup()
    fs.writeFileSync(path.join(dirs['甲']!, '我是谁.md'), '被改了')
    await expect(relay!.send('甲', '你好')).rejects.toThrow(/改过/)
    expect(readLog(dirs['甲']!).entries).toEqual([])
    expect(f.read()).toEqual([])
  })

  it('Y9 关掉再开：接上次的会话', async () => {
    const { place, f, kinds } = setup()
    await relay!.send('甲', '第一句')
    await until(() => kinds('甲').includes('标记:结束'))
    relay!.shutdown()
    relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, f.env), () => undefined)
    relay.startup()
    await relay.send('甲', '第二句')
    await until(() => kinds('甲').filter((k) => k === '标记:结束').length === 2)
    expect(f.read().some((l) => l.类 === '接会话')).toBe(true)
  })
})

describe('带话：审核后补的', () => {
  it('Y10 大脑起着时你改了设置（改了头衔）：下一句按新设置重起', async () => {
    const { place, dirs, f, kinds } = setup()
    await relay!.send('甲', '第一句')
    await until(() => kinds('甲').includes('标记:结束'))
    const cfg = JSON.parse(fs.readFileSync(path.join(dirs['甲']!, '员工.json'), 'utf8'))
    cfg.头衔 = '换了个头衔'
    fs.writeFileSync(path.join(dirs['甲']!, '员工.json'), JSON.stringify(cfg))
    acceptGuard(place, '甲')
    await relay!.send('甲', '第二句')
    await until(() => kinds('甲').filter((k) => k === '标记:结束').length === 2)
    expect(f.read().filter((l) => l.类 === '环境')).toHaveLength(2)
  })

  it('Y11 能事先查的错：工作目录不存在、在员工文件夹里、主脑这版没接——拒绝并说明，什么都不记、不起大脑', async () => {
    const { place, dirs, f } = setup()
    const set = (over: Record<string, unknown>) => {
      const cfg = { ...JSON.parse(fs.readFileSync(path.join(dirs['甲']!, '员工.json'), 'utf8')), ...over }
      fs.writeFileSync(path.join(dirs['甲']!, '员工.json'), JSON.stringify(cfg))
      acceptGuard(place, '甲')
    }
    set({ 工作目录: '/nonexistent-crewdeck-test/没有这个目录' })
    await expect(relay!.send('甲', 'hi')).rejects.toThrow(/不存在/)
    set({ 工作目录: '{根}/员工/甲' })
    await expect(relay!.send('甲', 'hi')).rejects.toThrow(/员工文件夹/)
    relay!.shutdown()
    relay = new Relay(place, (_id, b) => { if (b !== 'codex') throw new Error('DeepSeek Harness 这一版还没接上'); return new CodexBrain(FAKE_CODEX, f.env) }, () => undefined)
    set({ 工作目录: '{根}/项目', 主脑: 'dsh' })
    await expect(relay.send('甲', 'hi')).rejects.toThrow(/还没接上/)
    expect(readLog(dirs['甲']!).entries).toEqual([])
    expect(f.read()).toEqual([])
    expect(relay.status('甲')).toBe('空闲')
  })

  it('Y12 卡只认它允许的回答：选择题点允许被拒、卡还在；之后正常回答才回给大脑', async () => {
    const { dirs, f, kinds } = setup()
    await relay!.send('甲', '选择')
    await until(() => lastCard(dirs['甲']!)?.状态 === '等你')
    const card = lastCard(dirs['甲']!).卡
    expect(() => relay!.answer('甲', card, { 允许: true })).toThrow(/选一个/)
    expect(relay!.pendingCards('甲')).toEqual([card])
    relay!.answer('甲', card, { 回答: { color: '白色' } })
    await until(() => kinds('甲').includes('标记:结束'))
    expect(f.read().filter((l) => l.类 === '回答')).toHaveLength(1)
  })

  it('Y13 停下：已经流出来的半截话记下（没说完）；大脑不理停下，到点关掉它、记被打断', async () => {
    const place = tempPlace()
    const f = fakeEnv()
    const dir = writeEmployee(place.root, '甲', goodConfig({ 工作目录: '{根}/项目' }), '我是甲')
    acceptGuard(place, '甲')
    fs.mkdirSync(path.join(place.root, '项目'))
    relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, f.env), () => undefined, { stopTimeoutMs: 800 })
    const kinds = () => readLog(dir).entries.map((e) => `${e.类}:${String(e.内容)}`)
    await relay.send('甲', '慢慢说')
    await new Promise((r) => setTimeout(r, 400))
    await relay.stop('甲')
    await until(() => kinds().includes('标记:结束'))
    expect(kinds().some((k) => k.startsWith('员工:第1句') && k.endsWith('（没说完）'))).toBe(true)
    await relay.send('甲', '不理停下')
    await new Promise((r) => setTimeout(r, 200))
    await relay.stop('甲')
    await until(() => kinds().includes('标记:停不下来，关掉了大脑'), 4000)
    expect(kinds()).toContain('员工:我就是不停（没说完）')
    expect(relay.status('甲')).toBe('空闲')
  })

  it('Y14 上次强行关掉留下的大脑进程，下次启动清掉', async () => {
    const { place, kinds } = setup()
    await relay!.send('甲', '慢慢说')
    await until(() => kinds('甲').includes('标记:开始'))
    const pids = JSON.parse(fs.readFileSync(path.join(place.state, '大脑进程.json'), 'utf8')) as Record<string, { pid: number }>
    const pid = pids['甲']!.pid
    expect(() => process.kill(pid, 0)).not.toThrow()
    relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, fakeEnv().env), () => undefined) // 不经 shutdown，当它被强行关掉了
    relay.startup()
    await until(() => {
      try {
        process.kill(pid, 0)
        return false
      } catch {
        return true
      }
    })
  })
})

describe('带话：首审后补的', () => {
  it('Y15 点停下时会话还没开好：这一轮不发给大脑', async () => {
    const { f, kinds } = setup()
    const p = relay!.send('甲', '你好')
    await relay!.stop('甲') // 还在起大脑、开会话
    await p
    await until(() => kinds('甲').includes('标记:结束'))
    expect(kinds('甲')).toContain('标记:你停下了（还没发给大脑）')
    expect(f.read().filter((l) => l.类 === '一轮')).toHaveLength(0)
  })

  it('Y16 对话文件写不进去：状态放开，修好后直接重发', async () => {
    const { dirs, f, kinds } = setup()
    fs.mkdirSync(path.join(dirs['甲']!, '对话'), { recursive: true })
    fs.writeFileSync(path.join(dirs['甲']!, '对话', '0001.jsonl'), '')
    fs.chmodSync(path.join(dirs['甲']!, '对话', '0001.jsonl'), 0o444)
    await expect(relay!.send('甲', '你好')).rejects.toThrow()
    expect(relay!.status('甲')).toBe('空闲')
    fs.chmodSync(path.join(dirs['甲']!, '对话', '0001.jsonl'), 0o644)
    await relay!.send('甲', '你好')
    await until(() => kinds('甲').includes('标记:结束'))
    expect(f.read().filter((l) => l.类 === '一轮')).toHaveLength(1)
  })

  it('Y17 保密题的回答不记原文；说明送给大脑前打码', async () => {
    const { dirs, f, kinds } = setup()
    fs.writeFileSync(path.join(dirs['甲']!, '我是谁.md'), '我是甲。api_key = "SyntheticWhoami99"')
    acceptGuard(setupPlace(dirs), '甲')
    await relay!.send('甲', '保密')
    await until(() => lastCard(dirs['甲']!)?.状态 === '等你')
    relay!.answer('甲', lastCard(dirs['甲']!).卡, { 回答: { pin: 'SyntheticPin99' } })
    await until(() => kinds('甲').includes('标记:结束'))
    const raw = fs.readFileSync(path.join(dirs['甲']!, '对话', '0001.jsonl'), 'utf8')
    expect(raw).not.toContain('SyntheticPin99')
    expect(raw).toContain('保密，没记下')
    expect(JSON.stringify(f.read())).not.toContain('SyntheticWhoami99')
  })

  it('Y18 这一轮结束后才送来的确认：不出卡、不执行', async () => {
    const { dirs, kinds } = setup()
    await relay!.send('甲', '你好')
    await until(() => kinds('甲').includes('标记:结束'))
    const handler = (relay as unknown as { onEvent: (id: string, b: unknown, e: unknown) => void }).onEvent.bind(relay)
    let answered: unknown
    const fakeBrain = { answer: (_k: string, a: unknown) => (answered = a), close: () => undefined }
    ;(relay as unknown as { rt: Map<string, { brain: unknown }> }).rt.get('甲')!.brain = fakeBrain
    handler('甲', fakeBrain, { t: 'ask', key: 'late', ask: { 种类: '命令', 命令: 'rm -rf x' } })
    expect(relay!.pendingCards('甲')).toEqual([])
    expect(answered).toEqual({ 允许: false })
    expect(readLog(dirs['甲']!).entries.at(-1)!.内容).toMatch(/已经过时，没有执行/)
  })
})

describe('带话：复查后补的', () => {
  it('Y19 大脑照念你答过的保密值，记录里也打掉；半截文件里的命令标题打码', async () => {
    const { dirs, place, kinds } = setup()
    await relay!.send('甲', '保密')
    await until(() => lastCard(dirs['甲']!)?.状态 === '等你')
    relay!.answer('甲', lastCard(dirs['甲']!).卡, { 回答: { pin: 'SyntheticPin77' } })
    await until(() => kinds('甲').includes('标记:结束'))
    const handler = (relay as unknown as { onEvent: (id: string, b: unknown, e: unknown) => void }).onEvent.bind(relay)
    const rt = (relay as unknown as { rt: Map<string, { brain: unknown; turnOpen: boolean }> }).rt.get('甲')!
    rt.turnOpen = true
    handler('甲', rt.brain, { t: 'say', itemId: 'x', text: '你的口令是 SyntheticPin77' })
    handler('甲', rt.brain, { t: 'step-start', itemId: 's', 种类: '命令', 标题: 'echo api_key=SyntheticTitle77' })
    const raw = fs.readFileSync(path.join(dirs['甲']!, '对话', '0001.jsonl'), 'utf8')
    expect(raw).not.toContain('SyntheticPin77')
    const partialDir = path.join(place.state, '半截')
    const files = fs.readdirSync(partialDir)
    expect(fs.readFileSync(path.join(partialDir, files[0]!), 'utf8')).not.toContain('SyntheticTitle77')
    rt.turnOpen = false
  })
})

describe('带话：体检后补的', () => {
  it('Y20 写「结束」失败也放开状态；保密值经「记住」也不进记忆', async () => {
    const { dirs, kinds } = setup()
    await relay!.send('甲', '保密')
    await until(() => lastCard(dirs['甲']!)?.状态 === '等你')
    relay!.answer('甲', lastCard(dirs['甲']!).卡, { 回答: { pin: 'SyntheticPin55' } })
    await until(() => kinds('甲').includes('标记:结束'))
    const rt = (relay as unknown as { rt: Map<string, { brain: unknown; turnOpen: boolean }> }).rt.get('甲')!
    const handler = (relay as unknown as { onEvent: (id: string, b: unknown, e: unknown) => void }).onEvent.bind(relay)
    // 再开一个真实的公开回合，保密答案在这一轮仍需打码。笔记直到结束才落盘。
    await relay!.send('甲', '越界')
    await until(() => lastCard(dirs['甲']!)?.状态 === '等你')
    fs.appendFileSync(path.join(dirs['甲']!, '记忆/长期要记的.md'), '- **测试**：口令是 SyntheticPin55\n')
    handler('甲', rt.brain, { t: 'say', itemId: 'm', text: '记住：口令是 SyntheticPin55\n进度：用 SyntheticPin55 登录了' })
    relay!.answer('甲', lastCard(dirs['甲']!).卡, { 允许: false })
    await until(() => kinds('甲').filter(e => e === '标记:结束').length === 2)
    const mem = fs.readFileSync(path.join(dirs['甲']!, '记忆', '长期要记的.md'), 'utf8') + fs.readFileSync(path.join(dirs['甲']!, '工作记录', '记录.md'), 'utf8')
    expect(mem).toContain('口令是')
    expect(mem).toContain('登录了')
    expect(mem).not.toContain('SyntheticPin55')
    rt.turnOpen = true
    const f = path.join(dirs['甲']!, '对话', '0001.jsonl')
    fs.chmodSync(f, 0o444)
    try {
      // 写不进记录也不往外抛（不变成主进程没接住的错），状态照样放开
      expect(() => handler('甲', rt.brain, { t: 'turn-end', turnId: 'x', 状态: '完成' })).not.toThrow()
      expect(relay!.status('甲')).toBe('空闲')
    } finally {
      fs.chmodSync(f, 0o644)
    }
  })
})

describe('0.1 留下的：内部编号', () => {
  it('Y21 步骤号恰好含你答过的保密值：步骤号原样，显示的字照打', async () => {
    const { dirs, kinds } = setup()
    await relay!.send('甲', '保密')
    await until(() => lastCard(dirs['甲']!)?.状态 === '等你')
    relay!.answer('甲', lastCard(dirs['甲']!).卡, { 回答: { pin: '7788' } })
    await until(() => kinds('甲').includes('标记:结束'))
    const rt = (relay as unknown as { rt: Map<string, { brain: unknown; turnOpen: boolean }> }).rt.get('甲')!
    const handler = (relay as unknown as { onEvent: (id: string, b: unknown, e: unknown) => void }).onEvent.bind(relay)
    rt.turnOpen = true
    handler('甲', rt.brain, { t: 'step-end', itemId: 'exec-7788-x', 种类: '命令', 标题: 'echo 7788', 结果: '做完了' })
    const last = readLog(dirs['甲']!).entries.at(-1)!.内容 as { 步骤号: string; 标题: string }
    expect(last.步骤号).toBe('exec-7788-x')
    expect(last.标题).not.toContain('7788')
    rt.turnOpen = false
  })
})

import { DshBrain, dshPatch } from '../../src/main/brains/dsh'
const FAKE_DSH_PATH = fileURLToPath(new URL('../fakes/fake-dsh.mjs', import.meta.url))

function dshSetup(level: '原样' | '只读' = '原样') {
  const place = tempPlace()
  const f = fakeEnv()
  const dir = writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 主脑: 'dsh', 能换成: ['codex'], 权限档: level, 工作目录: '{根}/项目' }), '我是甲')
  acceptGuard(place, '甲')
  fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
  const creds = path.join(f.mark, '..', 'creds.yaml')
  fs.writeFileSync(creds, 'x')
  const patch = path.join(f.mark, '..', 'p.yml')
  fs.writeFileSync(patch, dshPatch(creds))
  const make = () => new DshBrain(FAKE_DSH_PATH, f.env, { home: path.join(f.mark, '..', 'h'), patch, credentials: creds })
  const kinds = () => readLog(dir).entries.map((e) => `${e.类}:${typeof e.内容 === 'string' ? e.内容 : (e.内容 as { 状态?: string; 种类?: string }).状态 ?? (e.内容 as { 种类?: string }).种类}`)
  return { place, f, dir, make, kinds }
}

describe('带话（DeepSeek Harness）：首审后补的', () => {
  it('Y22 停下时截到半句「记住：」：照实记成没说完，不进记忆', async () => {
    const { place, dir, make, kinds } = dshSetup()
    relay = new Relay(place, make, () => undefined)
    await relay.send('甲', '慢记住')
    await new Promise((r) => setTimeout(r, 300))
    await relay.stop('甲')
    await until(() => kinds().includes('标记:结束'))
    // 假程序确实发出了半句「记住：」，记成了没说完、没进记忆
    expect(readLog(dir).entries.some((e) => e.类 === '员工' && String(e.内容) === '记住：演练项目的开关应当（没说完）')).toBe(true)
    expect(kinds()).not.toContain('记住:演练项目的开关应当')
    expect(fs.existsSync(path.join(dir, '记忆', '长期要记的.md')) ? fs.readFileSync(path.join(dir, '记忆', '长期要记的.md'), 'utf8') : '').not.toContain('开关应当')
  })

  it('Y23 一轮还开着时刷新大脑信息：不换大脑，卡还能答', async () => {
    const { place, dir, make, kinds } = dshSetup()
    relay = new Relay(place, make, () => undefined)
    await relay.send('甲', '越界')
    await until(() => relay!.pendingCards('甲').length > 0)
    fs.writeFileSync(path.join(dir, '我是谁.md'), '我是改过的甲')
    acceptGuard(place, '甲')
    await relay.prepare('甲')
    relay.answer('甲', relay.pendingCards('甲')[0]!, { 允许: false })
    await until(() => kinds().includes('标记:结束'))
    expect(kinds()).toContain('确认:你拒绝了')
  })

  it('Y25 回答送出后记录写不进去：窗口照实显示你的回答，下次启动补记、不记成作废', async () => {
    const { place, dir, make, kinds } = dshSetup()
    relay = new Relay(place, make, () => undefined)
    await relay.send('甲', '越界')
    await until(() => relay!.pendingCards('甲').length > 0)
    const card = relay.pendingCards('甲')[0]!
    const file = path.join(dir, '对话', '0001.jsonl')
    fs.chmodSync(file, 0o444)
    try {
      relay.answer('甲', card, { 允许: false })
      expect(relay.unloggedAnswers('甲')).toEqual({ [card]: '你拒绝了' })
    } finally {
      fs.chmodSync(file, 0o644)
    }
    relay.shutdown()
    relay = new Relay(place, make, () => undefined)
    relay.startup()
    const last = readLog(dir).entries.filter((e) => e.类 === '确认' && (e.内容 as { 卡: string }).卡 === card).map((e) => (e.内容 as { 状态: string }).状态)
    expect(last).toContain('你拒绝了')
    expect(last.at(-1)).toBe('你拒绝了')
    void kinds
  })

  it('Y26 停不下来又写不进记录：不抛错，状态放开', async () => {
    const { place, dir, make } = dshSetup()
    const f2 = (() => {
      let b: ReturnType<typeof make> | undefined
      return () => {
        b = make()
        const orig = b.interrupt.bind(b)
        b.interrupt = async () => undefined // 不理停下
        void orig
        return b
      }
    })()
    relay = new Relay(place, f2, () => undefined, { stopTimeoutMs: 200 })
    await relay.send('甲', '慢慢说')
    await new Promise((r) => setTimeout(r, 300))
    fs.chmodSync(path.join(dir, '对话', '0001.jsonl'), 0o444)
    try {
      await relay.stop('甲')
      await new Promise((r) => setTimeout(r, 500))
      expect(relay.status('甲')).toBe('空闲')
    } finally {
      fs.chmodSync(path.join(dir, '对话', '0001.jsonl'), 0o644)
    }
  })
})

describe('带话：复查后补的', () => {
  it('Y27 停不下来、记录写不进去：半截内容留在状态目录，下次启动补进对话', async () => {
    const { place, dir, make } = dshSetup()
    const stubborn = () => {
      const b = make()
      b.interrupt = async () => undefined
      return b
    }
    relay = new Relay(place, stubborn, () => undefined, { stopTimeoutMs: 200 })
    await relay.send('甲', '慢慢说')
    await new Promise((r) => setTimeout(r, 500))
    const file = path.join(dir, '对话', '0001.jsonl')
    fs.chmodSync(file, 0o444)
    try {
      await relay.stop('甲')
      await new Promise((r) => setTimeout(r, 500))
      expect(relay.status('甲')).toBe('空闲')
      expect(fs.readdirSync(path.join(place.state, '半截'))).toHaveLength(1)
    } finally {
      fs.chmodSync(file, 0o644)
    }
    relay.shutdown()
    relay = new Relay(place, make, () => undefined)
    relay.startup()
    expect(readLog(dir).entries.some((e) => e.类 === '员工' && String(e.内容).includes('（没说完）'))).toBe(true)
  })

  it('Y28 回答送出后记录写不进去、重启时还写不进去：照实显示你的回答，不记成作废', async () => {
    const { place, dir, make } = dshSetup()
    relay = new Relay(place, make, () => undefined)
    await relay.send('甲', '越界')
    await until(() => relay!.pendingCards('甲').length > 0)
    const card = relay.pendingCards('甲')[0]!
    const file = path.join(dir, '对话', '0001.jsonl')
    fs.chmodSync(file, 0o444)
    try {
      relay.answer('甲', card, { 允许: true })
      relay.shutdown()
      relay = new Relay(place, make, () => undefined)
      relay.startup()
      expect(relay.unloggedAnswers('甲')).toEqual({ [card]: '你允许了' })
    } finally {
      fs.chmodSync(file, 0o644)
    }
    relay.shutdown()
    relay = new Relay(place, make, () => undefined)
    relay.startup()
    const states = readLog(dir).entries.filter((e) => e.类 === '确认' && (e.内容 as { 卡: string }).卡 === card).map((e) => (e.内容 as { 状态: string }).状态)
    expect(states).not.toContain('作废')
    expect(states.at(-1)).toBe('你允许了')
  })
})

describe('带话：体检后补的', () => {
  it('Y29 正常答完时对话写不进去：半截备份不删，恢复后补回；下一轮开始前先补上一轮的', async () => {
    const { place, dir, make } = dshSetup()
    relay = new Relay(place, make, () => undefined)
    await relay.send('甲', '你好')
    const file = path.join(dir, '对话', '0001.jsonl')
    await until(() => readLog(dir).entries.some((e) => String(e.内容) === '标记:开始' || e.内容 === '开始'))
    fs.chmodSync(file, 0o444)
    await new Promise((r) => setTimeout(r, 600))
    fs.chmodSync(file, 0o644)
    await relay.send('甲', '第二句')
    await until(() => readLog(dir).entries.filter((e) => e.内容 === '结束').length >= 1)
    expect(readLog(dir).entries.some((e) => String(e.内容).startsWith('收到：你好'))).toBe(true)
  })
})

describe('0.2 第一件留下的', () => {
  it('Y30 回答的备用记录先打码；一次性说完的整段话写不进对话时留在备份里', async () => {
    const { dirs, place } = setup()
    await relay!.send('甲', '选择')
    await until(() => lastCard(dirs['甲']!)?.状态 === '等你')
    const file = path.join(dirs['甲']!, '对话', '0001.jsonl')
    fs.chmodSync(file, 0o444)
    try {
      relay!.answer('甲', lastCard(dirs['甲']!).卡, { 回答: { color: '红色 ghp_abcdefghijklmnopqrstuvwxyz0123456789' } })
      const rt = (relay as unknown as { rt: Map<string, { brain: unknown; turnOpen: boolean }> }).rt.get('甲')!
      const handler = (relay as unknown as { onEvent: (id: string, b: unknown, e: unknown) => void }).onEvent.bind(relay)
      rt.turnOpen = true
      handler('甲', rt.brain, { t: 'say', itemId: 'whole', text: '一次性说完的整段话' })
      const all = (fs.readdirSync(place.state, { recursive: true }) as string[]).filter((f) => fs.statSync(path.join(place.state, f)).isFile())
      const text = all.map((f) => fs.readFileSync(path.join(place.state, f), 'utf8')).join('\n')
      expect(text).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789')
      expect(text).toContain('一次性说完的整段话')
      rt.turnOpen = false
    } finally {
      fs.chmodSync(file, 0o644)
    }
  })

  it('Y31 状态目录写不进去时不重复补上一轮的半截', async () => {
    const { dirs, place } = setup()
    const r = (relay as unknown as { runtime: (id: string, d: string) => unknown; recoverPartial: (r: unknown) => void; partialFile: (d: string) => string })
    const f = r.partialFile(dirs['甲']!)
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.writeFileSync(f, JSON.stringify({ 话: ['旧半句'], 命令: [] }))
    fs.chmodSync(path.dirname(f), 0o500)
    try {
      const rt = r.runtime('甲', dirs['甲']!)
      r.recoverPartial(rt)
      r.recoverPartial(rt)
    } finally {
      fs.chmodSync(path.dirname(f), 0o700)
    }
    expect(readLog(dirs['甲']!).entries.filter((e) => String(e.内容) === '旧半句（没说完）')).toHaveLength(0)
    void place
  })
})
