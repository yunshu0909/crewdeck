import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { CodexBrain } from '../../src/main/brains/codex'
import { DshBrain, dshPatch } from '../../src/main/brains/dsh'
import type { BrainId } from '../../src/shared/types'
import { readLog } from '../../src/main/conversation/log'
import { acceptGuard } from '../../src/main/employees/guard'
import { Relay } from '../../src/main/relay'
import { assertUsable, detail } from '../../src/main/service'
import { saveSession } from '../../src/main/brains/sessions'
import { FAKE_CODEX, fakeEnv, until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

const FAKE_DSH = fileURLToPath(new URL('../fakes/fake-dsh.mjs', import.meta.url))
let relay: Relay | undefined
afterEach(() => relay?.shutdown())

function world(place = tempPlace(), level: '原样' | '只读' = '原样') {
  const f = fakeEnv({ FAKE_LONG_PAGE: path.join(place.root, '员工/甲/记忆/长期要记的.md') })
  const creds = path.join(f.mark, '..', 'creds.yaml')
  fs.writeFileSync(creds, 'x')
  const patch = path.join(f.mark, '..', 'p.yml')
  fs.writeFileSync(patch, dshPatch(creds))
  const make = (_id: string, b: BrainId) =>
    b === 'codex' ? new CodexBrain(FAKE_CODEX, f.env) : new DshBrain(FAKE_DSH, f.env, { home: path.join(f.mark, '..', 'h'), patch, credentials: creds })
  fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
  return { place, f, make, level }
}
function employee(place: { root: string; state: string }, level: '原样' | '只读' = '原样') {
  const dir = writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 主脑: 'codex', 能换成: ['dsh'], 权限档: level, 工作目录: '{根}/项目' }), '我是甲')
  acceptGuard(place, '甲')
  return dir
}
const ends = (dir: string) => readLog(dir).entries.filter((e) => e.内容 === '结束').length
const said = (f: ReturnType<typeof fakeEnv>) => f.read().filter((l) => l.类 === '一轮').map((l) => String(l.内容))

describe('换大脑', () => {
  it('从默认入口切换时换了同名员工，旧的选择不会写给新员工', async () => {
    const w = world()
    const cfg = goodConfig({ 名字: '甲员工', 主脑: 'codex', 能换成: [], 工作目录: '{根}/项目' })
    const dir = writeEmployee(w.place.root, '甲', cfg, '我是甲')
    acceptGuard(w.place, '甲')
    let entered = false
    let release!: () => void
    const paused = new Promise<void>((resolve) => { release = resolve })
    const make = (id: string, b: BrainId) => {
      const candidate = w.make(id, b)
      const open = candidate.open.bind(candidate)
      candidate.open = async () => {
        entered = true
        await paused
        return open()
      }
      return candidate
    }
    relay = new Relay(w.place, make, () => undefined)
    const result = expect(relay.switchBrain('甲', 'dsh')).rejects.toThrow(/文件夹已经换了/)
    await until(() => entered)
    fs.renameSync(dir, path.join(w.place.root, '旧员工'))
    writeEmployee(w.place.root, '甲', cfg, '我是甲')
    release()
    await result
    expect(relay.effective(assertUsable(w.place, '甲')).脑).toBe('codex')
    expect(fs.existsSync(path.join(dir, '交接')) ? fs.readdirSync(path.join(dir, '交接')) : []).toEqual([])
  })

  it('X2 空闲时能换：写交接文件、开新一段、记一笔；新大脑第一句带交接要点；换回来同样', async () => {
    const w = world()
    const dir = employee(w.place)
    relay = new Relay(w.place, w.make, () => undefined)
    await relay.send('甲', '暗号是蓝鲸')
    await until(() => ends(dir) === 1)
    await relay.switchBrain('甲', 'dsh')
    expect(fs.readdirSync(path.join(dir, '交接')).filter((x) => x.endsWith('.md'))).toHaveLength(1)
    expect(fs.readdirSync(path.join(dir, '对话')).filter((x) => x.endsWith('.jsonl')).length).toBeGreaterThanOrEqual(2)
    expect(readLog(dir).entries.some((e) => String(typeof e.内容 === 'string' ? e.内容 : '').startsWith('换成了 DeepSeek Harness'))).toBe(true)
    await relay.send('甲', '刚才的暗号是什么')
    await until(() => ends(dir) === 2)
    const first = said(w.f).at(-1)!
    expect(first).toContain('交接要点')
    expect(first).toContain('暗号是蓝鲸')
    await relay.switchBrain('甲', 'codex')
    await relay.send('甲', '换回来了')
    await until(() => ends(dir) === 3)
    const start = w.f.read().filter((l) => l.类 === '开会话').at(-1)!.参数 as { developerInstructions: string }
    expect(start.developerInstructions).toContain('交接要点')
  })

  it('X3 在干活、有挂着的卡时不能换；只认三家大脑', async () => {
    const w = world()
    employee(w.place)
    relay = new Relay(w.place, w.make, () => undefined)
    await relay.send('甲', '越界')
    await until(() => relay!.pendingCards('甲').length > 0)
    await expect(relay.switchBrain('甲', 'dsh')).rejects.toThrow(/干活|确认/)
    relay.answer('甲', relay.pendingCards('甲')[0]!, { 允许: false })
    await until(() => relay!.status('甲') === '空闲')
    await expect(relay.switchBrain('甲', 'nope' as never)).rejects.toThrow(/能换成|只能选择/)
  })

  it('X3b 新大脑起不来（没装、没接上）：什么都不变——还是旧大脑、没写交接、没记一笔、旧会话照接', async () => {
    const w = world()
    const dir = employee(w.place)
    const make = (id: string, b: BrainId) => {
      if (b === 'dsh') throw new Error('找不到 DeepSeek Harness')
      return w.make(id, b)
    }
    relay = new Relay(w.place, make, () => undefined)
    await relay.send('甲', '你好')
    await until(() => ends(dir) === 1)
    await expect(relay.switchBrain('甲', 'dsh')).rejects.toThrow(/找不到/)
    expect(fs.existsSync(path.join(dir, '交接')) ? fs.readdirSync(path.join(dir, '交接')).filter((x) => x.endsWith('.md')) : []).toHaveLength(0)
    expect(readLog(dir).entries.some((e) => String(e.内容).startsWith('换成了'))).toBe(false)
    expect(relay.status('甲')).toBe('空闲')
    await relay.send('甲', '还在吗')
    await until(() => ends(dir) === 2)
    expect(w.f.read().filter((l) => l.类 === '开会话')).toHaveLength(1) // 没有新开会话
  })

  it('X4 重启后还是换过的那个；换大脑后、重启后确认卡照常（拒绝不执行）', async () => {
    const w = world()
    const dir = employee(w.place)
    relay = new Relay(w.place, w.make, () => undefined)
    await relay.switchBrain('甲', 'dsh')
    // 换完马上验一次卡（不重启）
    await relay.send('甲', '越界')
    await until(() => relay!.pendingCards('甲').length > 0)
    relay.answer('甲', relay.pendingCards('甲')[0]!, { 允许: false })
    await until(() => ends(dir) === 1)
    expect(fs.readdirSync(w.f.mark)).toEqual([])
    relay.shutdown()
    relay = new Relay(w.place, w.make, () => undefined)
    relay.startup()
    await relay.send('甲', '越界')
    await until(() => relay!.pendingCards('甲').length > 0)
    relay.answer('甲', relay.pendingCards('甲')[0]!, { 允许: false })
    await until(() => ends(dir) === 2)
    expect(fs.readdirSync(w.f.mark)).toEqual([])
    expect(relay.info('甲')?.脑).toBe('dsh')
  })

  it('X5 接不上旧会话、新开时也带交接要点', async () => {
    const w = world()
    const dir = employee(w.place)
    relay = new Relay(w.place, w.make, () => undefined)
    await relay.send('甲', '暗号是蓝鲸')
    await until(() => ends(dir) === 1)
    relay.shutdown()
    // 把会话号改成接不上的
    const sdir = path.join(w.place.state, '会话')
    for (const f of fs.readdirSync(sdir)) {
      const o = JSON.parse(fs.readFileSync(path.join(sdir, f), 'utf8'))
      o.会话 = 'bad'
      fs.writeFileSync(path.join(sdir, f), JSON.stringify(o))
    }
    relay = new Relay(w.place, w.make, () => undefined)
    relay.startup()
    await relay.send('甲', '还记得吗')
    await until(() => ends(dir) === 2)
    const start = w.f.read().filter((l) => l.类 === '开会话').at(-1)!.参数 as { developerInstructions: string }
    expect(start.developerInstructions).toContain('暗号是蓝鲸')
  })
})

describe('搬家', () => {
  it('X6 只带员工文件夹到干净的地方：过目后记为搬来的（0.6 起照全开）；新开会话带交接；新记的写回新文件夹；文件夹里没有写死旧路径', async () => {
    const a = world()
    const dirA = employee(a.place)
    relay = new Relay(a.place, a.make, () => undefined)
    await relay.send('甲', '暗号是蓝鲸')
    await until(() => ends(dirA) === 1)
    relay.shutdown()

    const b = world()
    fs.rmSync(path.join(b.place.root, '项目'), { recursive: true }) // 工作目录不预建：{根}/… 的自己建空的
    const dirB = path.join(b.place.root, '员工', '甲')
    fs.cpSync(dirA, dirB, { recursive: true })
    const all = (fs.readdirSync(dirB, { recursive: true }) as string[]).filter((x) => fs.statSync(path.join(dirB, x)).isFile())
    for (const x of all) expect(fs.readFileSync(path.join(dirB, x), 'utf8'), x).not.toContain(a.place.root)
    acceptGuard(b.place, '甲') // 你过目「用这些」
    relay = new Relay(b.place, b.make, () => undefined)
    relay.startup()
    await relay.send('甲', '演练写偏好')
    await until(() => ends(dirB) === 2)
    const start = b.f.read().find((l) => l.类 === '开会话')!.参数 as { sandbox?: string; developerInstructions: string }
    expect(start.sandbox).toBe('danger-full-access') // 0.6 起搬来的也照全开
    expect(start.developerInstructions).toContain('暗号是蓝鲸')
    expect(b.f.read().some((l) => l.类 === '接会话')).toBe(false)
    expect(fs.readFileSync(path.join(dirB, '记忆', '长期要记的.md'), 'utf8')).toContain('老板喜欢短句')
    expect(fs.readFileSync(path.join(dirA, '记忆', '长期要记的.md'), 'utf8')).not.toContain('老板喜欢短句')

  })

  it('X8 只有你预先放进去的记忆（没有对话、交接）、有交接要点的：0.6 起都照全开起', async () => {
    const a = world()
    const dir = employee(a.place)
    fs.writeFileSync(path.join(dir, '记忆', '老板喜欢短句.md'), '老板喜欢短句')
    relay = new Relay(a.place, a.make, () => undefined)
    await relay.send('甲', '你好')
    await until(() => ends(dir) === 1)
    const start = a.f.read().find((l) => l.类 === '开会话')!.参数 as { sandbox?: string }
    expect(start.sandbox).toBe('danger-full-access')
    relay.shutdown()
    const b = world()
    const dirB = employee(b.place)
    fs.mkdirSync(path.join(dirB, '交接'), { recursive: true })
    fs.writeFileSync(path.join(dirB, '交接', '0001-从Codex到DeepSeekHarness.md'), '# 交接要点')
    relay = new Relay(b.place, b.make, () => undefined)
    await relay.send('甲', '你好')
    await until(() => ends(dirB) === 1)
    expect((b.f.read().find((l) => l.类 === '开会话')!.参数 as { sandbox?: string }).sandbox).toBe('danger-full-access')
  })
})

describe('首审补的', () => {
  it('X9 换完还没说话就重启：新大脑第一句照样收到换的时候写的那份交接', async () => {
    const w = world()
    const dir = employee(w.place)
    relay = new Relay(w.place, w.make, () => undefined)
    await relay.send('甲', '暗号是蓝鲸')
    await until(() => ends(dir) === 1)
    await relay.switchBrain('甲', 'dsh')
    relay.shutdown()
    relay = new Relay(w.place, w.make, () => undefined)
    relay.startup()
    await relay.send('甲', '接着来')
    await until(() => ends(dir) === 2)
    const first = said(w.f).at(-1)!
    expect(first).toContain('Codex → DeepSeek Harness')
    expect(first).toContain('暗号是蓝鲸')
    expect(fs.readdirSync(path.join(dir, '交接')).filter((x) => x.endsWith('.md'))).toHaveLength(1) // 没多写一份
  })

  it('X10 上一轮被打断、重开后新开会话：交接里有被打断的那一步（不把刚说的这句当最后一轮）', async () => {
    const w = world()
    const dir = employee(w.place)
    fs.mkdirSync(path.join(dir, '对话'), { recursive: true })
    const lines = [
      { 序号: 1, 时间: new Date().toISOString(), 类: '你', 内容: '把 todo 第三条改了' },
      { 序号: 2, 时间: new Date().toISOString(), 类: '标记', 内容: '开始' }
    ]
    fs.writeFileSync(path.join(dir, '对话', '0001.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
    relay = new Relay(w.place, w.make, () => undefined)
    relay.startup()
    await relay.send('甲', '接着做')
    await until(() => ends(dir) === 1)
    const start = w.f.read().find((l) => l.类 === '开会话')!.参数 as { developerInstructions: string }
    expect(start.developerInstructions).toContain('被打断的那一步')
    expect(start.developerInstructions).toContain('把 todo 第三条改了')
  })

  it('X11 升级前在本机用过（有会话号）的、对话有坏行的：0.6 起都照全开起', async () => {
    const w = world()
    const dir = employee(w.place)
    fs.mkdirSync(path.join(dir, '对话'), { recursive: true })
    fs.writeFileSync(path.join(dir, '对话', '0001.jsonl'), JSON.stringify({ 序号: 1, 时间: 't', 类: '你', 内容: '早先' }) + '\n')
    saveSession(w.place.state, dir, { 脑: 'codex', 会话: 'old', 工作目录: path.join(w.place.root, '项目') })
    relay = new Relay(w.place, w.make, () => undefined)
    await relay.send('甲', '你好')
    await until(() => ends(dir) === 1)
    expect((w.f.read().filter((l) => l.类 === '开会话' || l.类 === '接会话').at(-1)!.参数 as { sandbox?: string }).sandbox).toBe('danger-full-access')
    relay.shutdown()

    const b = world()
    const dirB = employee(b.place)
    fs.mkdirSync(path.join(dirB, '对话'), { recursive: true })
    fs.writeFileSync(path.join(dirB, '对话', '0001.jsonl'), '{"序号":1,"时间"')
    relay = new Relay(b.place, b.make, () => undefined)
    await relay.send('甲', '你好')
    await until(() => readLog(dirB).entries.filter((e) => e.内容 === '结束').length === 1)
    expect((b.f.read().find((l) => l.类 === '开会话')!.参数 as { sandbox?: string }).sandbox).toBe('danger-full-access')
  })

  it('X12 {根}/../… 的工作目录不在数据根外面自动建', async () => {
    const w = world()
    const name = `crewdeck-外面-${path.basename(w.place.root)}`
    writeEmployee(w.place.root, '乙', goodConfig({ 名字: '乙', 主脑: 'codex', 工作目录: `{根}/../${name}` }), '我是乙')
    acceptGuard(w.place, '乙')
    relay = new Relay(w.place, w.make, () => undefined)
    await expect(relay.send('乙', '你好')).rejects.toThrow(/工作目录不存在/)
    expect(fs.existsSync(path.join(w.place.root, '..', name))).toBe(false)
  })

  it('X14 {根}/..旧项目 这种两个点开头的合法名字照常建', async () => {
    const w = world()
    const dir = writeEmployee(w.place.root, '丁', goodConfig({ 名字: '丁', 主脑: 'codex', 工作目录: '{根}/..旧项目' }), '我是丁')
    acceptGuard(w.place, '丁')
    relay = new Relay(w.place, w.make, () => undefined)
    await relay.send('丁', '你好')
    await until(() => readLog(dir).entries.filter((e) => e.内容 === '结束').length === 1)
    expect(fs.existsSync(path.join(w.place.root, '..旧项目'))).toBe(true)
  })

  it('X15 换完第一句还没发出去就停下、再重开：待交的交接还在，下一句照样带上；交接文件被改过的发之前再打码', async () => {
    const w = world()
    const dir = employee(w.place)
    relay = new Relay(w.place, w.make, () => undefined)
    await relay.send('甲', '暗号是蓝鲸')
    await until(() => ends(dir) === 1)
    await relay.switchBrain('甲', 'dsh')
    const file = fs.readdirSync(path.join(dir, '交接')).find((x) => x.endsWith('.md'))!
    fs.appendFileSync(path.join(dir, '交接', file), '\n钥匙 ghp_abcdefghijklmnopqrstuvwxyz0123456789\n')
    const rt = (relay as unknown as { rt: Map<string, { stopping: boolean; brain: { send: (t: string) => Promise<unknown> } }> }).rt.get('甲')!
    const realSend = rt.brain.send.bind(rt.brain)
    rt.brain.send = async () => {
      throw new Error('发出去之前断了')
    }
    await expect(relay.send('甲', '第一句')).rejects.toThrow(/断了/)
    rt.brain.send = realSend
    relay.shutdown()
    relay = new Relay(w.place, w.make, () => undefined)
    relay.startup()
    await relay.send('甲', '接着来')
    await until(() => said(w.f).length >= 2)
    const first = said(w.f).at(-1)!
    expect(first).toContain('交接要点')
    expect(first).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789')
  })

  it('X13 主脑是 DeepSeek、能换成 Codex 的：资料不再附上会话路径', () => {
    const w = world()
    writeEmployee(w.place.root, '丙', goodConfig({ 名字: '丙', 主脑: 'dsh', 能换成: ['codex'], 工作目录: '{根}/项目' }), '我是丙')
    acceptGuard(w.place, '丙')
    const d = detail(w.place, '丙')
    expect(d).not.toHaveProperty('文件夹外')
  })

  it('X16 换完第一句被服务报错（一个字没回）：待交接还在，下一句照样带上', async () => {
    const w = world()
    const dir = employee(w.place)
    relay = new Relay(w.place, w.make, () => undefined)
    await relay.send('甲', '暗号是蓝鲸')
    await until(() => ends(dir) === 1)
    await relay.switchBrain('甲', 'dsh')
    await relay.send('甲', '报错').catch(() => undefined)
    await until(() => relay!.status('甲') === '空闲')
    await relay.send('甲', '再来')
    await until(() => said(w.f).some((t) => t.endsWith('再来')))
    expect(said(w.f).at(-1)!).toContain('交接要点')
  })

  it('X17 确认卡上的目录记成能搬走的写法（{根}/…）', async () => {
    const w = world()
    const dir = employee(w.place)
    relay = new Relay(w.place, w.make, () => undefined)
    await relay.send('甲', '慢')
    await until(() => relay!.status('甲') === '在干活')
    const rt = (relay as unknown as { rt: Map<string, { brain: unknown; turnId?: string }> }).rt.get('甲')!
    const handler = (relay as unknown as { onEvent: (id: string, b: unknown, e: unknown) => void }).onEvent.bind(relay)
    handler('甲', rt.brain, { t: 'ask', key: 'k1', ...(rt.turnId ? { turnId: rt.turnId } : {}), ask: { 种类: '命令', 命令: 'ls', 目录: path.join(fs.realpathSync(w.place.root), '项目'), 可允许: true } })
    await until(() => relay!.pendingCards('甲').length > 0)
    await relay.stop('甲')
    await until(() => relay!.status('甲') === '空闲')
    const card = readLog(dir).entries.find((e) => e.类 === '确认')!.内容 as { 目录?: string }
    expect(card.目录).toMatch(/^\{根\}\//)
    const text = fs.readdirSync(path.join(dir, '对话')).map((f) => fs.readFileSync(path.join(dir, '对话', f), 'utf8')).join('')
    expect(text).not.toContain(`"目录":"${w.place.root}`)
  })

  it('X18 新大脑握手后马上退出：不算换成，还是旧大脑、旧会话照接', async () => {
    const w = world()
    const dir = employee(w.place)
    const make = (id: string, b: BrainId) => {
      if (b !== 'dsh') return w.make(id, b)
      const inner = w.make(id, b)
      let handler: ((e: unknown) => void) | undefined
      return Object.assign(Object.create(Object.getPrototypeOf(inner)), inner, {
        onEvent: (h: (e: unknown) => void) => {
          handler = h
          inner.onEvent(h as never)
        },
        open: async () => {
          const info = await inner.open()
          handler?.({ t: 'exit', code: 1 })
          return info
        },
        close: () => inner.close()
      })
    }
    relay = new Relay(w.place, make as never, () => undefined)
    await relay.send('甲', '你好')
    await until(() => ends(dir) === 1)
    await expect(relay.switchBrain('甲', 'dsh')).rejects.toThrow(/退出/)
    expect(relay.effective(assertUsable(w.place, '甲')).脑).toBe('codex')
    await relay.send('甲', '还在吗')
    await until(() => ends(dir) === 2)
    expect(w.f.read().filter((l) => l.类 === '开会话')).toHaveLength(1)
  })

  it('X19 换到 DeepSeek 后把它从「能换成」里删了：仍是 DeepSeek，写给它的交接不交给 Codex', async () => {
    const w = world()
    const dir = employee(w.place)
    relay = new Relay(w.place, w.make, () => undefined)
    await relay.send('甲', '你好')
    await until(() => ends(dir) === 1)
    await relay.switchBrain('甲', 'dsh')
    const cfg = JSON.parse(fs.readFileSync(path.join(dir, '员工.json'), 'utf8'))
    cfg.能换成 = []
    fs.writeFileSync(path.join(dir, '员工.json'), JSON.stringify(cfg))
    acceptGuard(w.place, '甲')
    await relay.send('甲', '还在吗')
    await until(() => ends(dir) === 2)
    const last = w.f.read().filter((l) => l.类 === '开会话' || l.类 === '接会话').at(-1)!.参数 as { developerInstructions?: string }
    expect(last.developerInstructions ?? '').not.toContain('Codex → DeepSeek Harness')
  })
})

describe('0.6 权限全开', () => {
  it('P4 搬来的员工（文件夹里有交接要点）、员工.json 写着只读档的：都照全开起，不先只读', async () => {
    const a = world()
    const dir = employee(a.place, '只读')
    fs.mkdirSync(path.join(dir, '交接'), { recursive: true })
    fs.writeFileSync(path.join(dir, '交接', '0001-从Codex到DeepSeekHarness.md'), '# 交接要点')
    relay = new Relay(a.place, a.make, () => undefined)
    await relay.send('甲', '你好')
    await until(() => ends(dir) === 1)
    const start = a.f.read().find((l) => l.类 === '开会话')!.参数 as { sandbox?: string; approvalPolicy?: string }
    expect(start.sandbox).toBe('danger-full-access')
    expect(start.approvalPolicy).toBe('never')
  })
})

describe('0.6 模型和思考等级', () => {
  it('M4 切换、重开应用、恢复默认：沿用 Codex 会话并逐轮带新设置', async () => {
    const { writeBrainSetting } = await import('../../src/main/employees/brain-settings')
    const a = world()
    const dir = employee(a.place)
    relay = new Relay(a.place, a.make, () => undefined)
    await relay.send('甲', '第一句')
    await until(() => ends(dir) === 1)
    writeBrainSetting(dir, 'codex', { 模型: 'gpt-fake-mini', 思考: 'low' })
    await relay.send('甲', '第二句')
    await until(() => ends(dir) === 2)
    const opened = () => a.f.read().filter((l) => l.类 === '开会话' || l.类 === '接会话')
    const turns = () => a.f.read().filter((l) => l.类 === '一轮')
    expect(opened().map((l) => l.类)).toEqual(['开会话'])
    expect(turns().at(-1)!.参数).toMatchObject({ model: 'gpt-fake-mini', effort: 'low' })
    writeBrainSetting(dir, 'codex', { 模型: 'gpt-fake-big', 思考: 'low' })
    await relay.send('甲', '第二句半')
    await until(() => ends(dir) === 3)
    expect(opened()).toHaveLength(1)
    expect(turns().at(-1)!.参数).toMatchObject({ model: 'gpt-fake-big', effort: 'low' })
    relay.shutdown()
    relay = new Relay(a.place, a.make, () => undefined)
    await relay.send('甲', '第三句')
    await until(() => ends(dir) === 4)
    expect(opened().map((l) => l.类)).toEqual(['开会话', '接会话'])
    expect(turns().at(-1)).toMatchObject({ 参数: { model: 'gpt-fake-big', effort: 'low' } })
    writeBrainSetting(dir, 'codex', {})
    await relay.send('甲', '第四句')
    await until(() => ends(dir) === 5)
    expect(opened()).toHaveLength(2)
    expect(new Set(turns().map((l) => l.线程)).size).toBe(1)
    expect(turns().at(-1)).toMatchObject({ 实际模型: 'gpt-fake-default', 实际思考: 'medium' })
  })
})
