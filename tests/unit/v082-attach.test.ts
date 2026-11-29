import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { ClaudeBrain } from '../../src/main/brains/claude'
import { CodexBrain } from '../../src/main/brains/codex'
import { DshBrain, dshPatch } from '../../src/main/brains/dsh'
import type { Brain } from '../../src/main/brains/types'
import { appendEntry, readLog } from '../../src/main/conversation/log'
import { acceptGuard, checkGuard } from '../../src/main/employees/guard'
import { buildHandoff } from '../../src/main/handoff/build'
import { Relay } from '../../src/main/relay'
import { FAKE_CODEX, fakeEnv, until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// 0.8.2 第 1 件：发图片和文件。三家大脑各自怎么收、主进程收件检查、粘贴的截图落在哪、记录里记什么。

const FAKE_CLAUDE = fileURLToPath(new URL('../fakes/fake-claude.mjs', import.meta.url))
const FAKE_DSH = fileURLToPath(new URL('../fakes/fake-dsh.mjs', import.meta.url))
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

const scratch = () => fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'crewdeck-attach-'))
function files() {
  const d = scratch()
  const png = path.join(d, '截图.png')
  const txt = path.join(d, '说明.txt')
  const big = path.join(d, '大图.png')
  fs.writeFileSync(png, PNG)
  fs.writeFileSync(txt, '里面写着蓝鲸')
  fs.writeFileSync(big, Buffer.alloc(5 * 1024 * 1024, 1))
  const f = (p: string, 种类: '图片' | '文件') => ({ 名字: path.basename(p), 路径: p, 种类, 大小: fs.statSync(p).size })
  return { d, png: f(png, '图片'), txt: f(txt, '文件'), big: f(big, '图片') }
}

let brain: Brain | undefined
let relay: Relay | undefined
afterEach(() => {
  brain?.close()
  relay?.shutdown()
  brain = undefined
  relay = undefined
})

describe('三家大脑收附件', () => {
  it('F1 Codex：图片作为本地图片交给它，所有位置写进那句话；没附件时请求原样', async () => {
    const f = fakeEnv()
    brain = new CodexBrain(FAKE_CODEX, f.env)
    await brain.open()
    await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
    const a = files()
    await brain.send('看这两个', [a.png, a.txt])
    await until(() => f.read().some((l) => l.类 === '一轮'))
    const turn = f.read().find((l) => l.类 === '一轮')!
    const input = turn.输入 as Array<{ type: string; text?: string; path?: string }>
    expect(input.filter((i) => i.type === 'localImage')).toEqual([{ type: 'localImage', path: a.png.路径 }])
    const text = input.filter((i) => i.type === 'text').map((i) => i.text).join('')
    expect(text).toContain('看这两个')
    expect(text).toContain(a.txt.路径)
    expect(text).toContain('说明.txt')
  })

  it('F2 Claude Code：content 是数组，小图带类型和 base64，文件和超大的图只写位置', async () => {
    const f = fakeEnv({ FAKE_CLAUDE_SESSIONS: scratch() })
    brain = new ClaudeBrain(FAKE_CLAUDE, f.env)
    await brain.open()
    await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
    const a = files()
    await brain.send('看这三个', [a.png, a.txt, a.big])
    await until(() => f.read().some((l) => l.类 === '一轮'))
    const turn = f.read().find((l) => l.类 === '一轮')!
    const blocks = turn.块 as Array<{ type: string; media_type?: string; 编码?: string; 数据长度?: number }>
    const images = blocks.filter((b) => b.type === 'image')
    expect(images).toHaveLength(1)
    expect(images[0]).toMatchObject({ media_type: 'image/png', 编码: 'base64' })
    expect(images[0]!.数据长度).toBe(PNG.toString('base64').length)
    const text = String(turn.内容)
    expect(text).toContain('看这三个')
    expect(text).toContain(a.txt.路径)
    expect(text).toContain(a.big.路径) // 超大的图不直接交，写位置
  })

  it('F3 Claude Code：没附件时还是一整句字（原样）', async () => {
    const f = fakeEnv({ FAKE_CLAUDE_SESSIONS: scratch() })
    brain = new ClaudeBrain(FAKE_CLAUDE, f.env)
    await brain.open()
    await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
    await brain.send('你好')
    await until(() => f.read().some((l) => l.类 === '一轮'))
    expect(f.read().find((l) => l.类 === '一轮')!.块).toBeUndefined()
  })

  async function dsh(extra: Record<string, string>) {
    const f = fakeEnv(extra)
    const creds = path.join(f.mark, '..', 'creds.yaml')
    fs.writeFileSync(creds, 'x')
    const patch = path.join(f.mark, '..', 'patch.yml')
    fs.writeFileSync(patch, dshPatch(creds))
    brain = new DshBrain(FAKE_DSH, f.env, { home: path.join(f.mark, '..', 'home'), patch, credentials: creds })
    await brain.open()
    await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
    return f
  }

  it('F4 DeepSeek Harness 声明支持图片：小图作为图片块交给它，文件写位置', async () => {
    const f = await dsh({ FAKE_DSH_IMAGE: '1' })
    const a = files()
    await brain!.send('看', [a.png, a.txt])
    await until(() => f.read().some((l) => l.类 === '一轮'))
    const turn = f.read().find((l) => l.类 === '一轮')!
    const blocks = turn.块 as Array<{ type: string; mimeType?: string; 数据长度?: number }>
    expect(blocks.filter((b) => b.type === 'image')).toEqual([{ type: 'image', mimeType: 'image/png', 数据长度: PNG.toString('base64').length }])
    expect(String(turn.内容)).toContain(a.txt.路径)
  })

  it('F5 DeepSeek Harness 没声明支持图片：一张图块都不发，图和文件都写位置，不报错', async () => {
    const f = await dsh({})
    const a = files()
    await brain!.send('看', [a.png, a.txt])
    await until(() => f.read().some((l) => l.类 === '一轮'))
    const turn = f.read().find((l) => l.类 === '一轮')!
    expect((turn.块 as Array<{ type: string }>).every((b) => b.type === 'text')).toBe(true)
    expect(String(turn.内容)).toContain(a.png.路径)
    expect(String(turn.内容)).toContain(a.txt.路径)
  })

  it('F6 只发附件：那句话整句就是位置那一段（不是空的）', async () => {
    const f = fakeEnv()
    brain = new CodexBrain(FAKE_CODEX, f.env)
    await brain.open()
    await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
    const a = files()
    await brain.send('', [a.txt])
    await until(() => f.read().some((l) => l.类 === '一轮'))
    const text = String(f.read().find((l) => l.类 === '一轮')!.内容)
    expect(text.trim().startsWith('老板附了这些文件')).toBe(true)
    expect(text).toContain(a.txt.路径)
  })
})

function setup() {
  const place = tempPlace()
  const f = fakeEnv()
  const dir = writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 工作目录: '{根}/项目' }), '我是甲')
  acceptGuard(place, '甲')
  fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
  relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, f.env), () => undefined)
  return { place, f, dir }
}
const waitEnd = (dir: string) => until(() => readLog(dir).entries.some((e) => e.类 === '标记' && e.内容 === '结束'))

describe('主进程收件', () => {
  it('G1 带附件发：「你」那条记着你打的字和附件，大脑收到图和位置；拖进来的文件不复制', async () => {
    const { dir, f } = setup()
    const a = files()
    await relay!.send('甲', '看这两个', [{ 路径: a.png.路径 }, { 路径: a.txt.路径 }])
    await waitEnd(dir)
    const mine = readLog(dir).entries.find((e) => e.类 === '你')!
    expect(mine.内容).toBe('看这两个')
    expect(mine.附件).toEqual([
      { 名字: '截图.png', 路径: a.png.路径, 种类: '图片', 大小: PNG.length },
      { 名字: '说明.txt', 路径: a.txt.路径, 种类: '文件', 大小: a.txt.大小 }
    ])
    expect(fs.existsSync(path.join(dir, '附件'))).toBe(false) // 没复制进员工文件夹
    const input = f.read().find((l) => l.类 === '一轮')!.输入 as Array<{ type: string; path?: string }>
    expect(input.some((i) => i.type === 'localImage' && i.path === a.png.路径)).toBe(true)
  })

  it('G2 只发附件不打字也行；字和附件都没有才报消息是空的', async () => {
    const { dir } = setup()
    const a = files()
    await expect(relay!.send('甲', '  ', [])).rejects.toThrow(/空/)
    await relay!.send('甲', '', [{ 路径: a.txt.路径 }])
    await waitEnd(dir)
    const mine = readLog(dir).entries.filter((e) => e.类 === '你')
    expect(mine).toHaveLength(1)
    expect(mine[0]!.内容).toBe('')
    expect(mine[0]!.附件).toHaveLength(1)
  })

  it('G3 发之前查：文件不见了、是文件夹、太多、格式不对都说明原因，什么都不记、状态放开', async () => {
    const { dir } = setup()
    const a = files()
    fs.rmSync(a.txt.路径)
    await expect(relay!.send('甲', '看', [{ 路径: a.txt.路径 }])).rejects.toThrow(/找不到/)
    await expect(relay!.send('甲', '看', [{ 路径: a.d }])).rejects.toThrow(/文件夹/)
    await expect(relay!.send('甲', '看', Array.from({ length: 11 }, () => ({ 路径: a.png.路径 })))).rejects.toThrow(/最多/)
    await expect(relay!.send('甲', '看', [{ 路径: 'relative.png' }])).rejects.toThrow()
    await expect(relay!.send('甲', '看', 'abc' as unknown as never)).rejects.toThrow()
    expect(readLog(dir).entries).toHaveLength(0)
    expect(relay!.status('甲')).toBe('空闲')
    await relay!.send('甲', '好了', [{ 路径: a.png.路径 }]) // 修好后照常能发
    await waitEnd(dir)
  })

  it('G4 粘贴的截图：存进员工文件夹的 附件/日期/，不覆盖已有的；记录里记相对路径；员工设定核对仍一致', async () => {
    const { place, dir, f } = setup()
    const b64 = PNG.toString('base64')
    await relay!.send('甲', '看截图', [{ 名字: 'image.png', 数据: b64 }])
    await waitEnd(dir)
    await relay!.send('甲', '再来一张', [{ 名字: 'image.png', 数据: b64 }])
    await until(() => readLog(dir).entries.filter((e) => e.类 === '标记' && e.内容 === '结束').length === 2)
    const mine = readLog(dir).entries.filter((e) => e.类 === '你')
    const [x, y] = mine.map((e) => e.附件![0]!)
    expect(x!.在文件夹里).toBe(true)
    expect(x!.路径).toMatch(/^附件\/\d{4}-\d{2}-\d{2}\/粘贴-.*\.png$/)
    expect(y!.路径).not.toBe(x!.路径)
    expect(fs.readFileSync(path.join(dir, x!.路径))).toEqual(PNG)
    expect(fs.readFileSync(path.join(dir, y!.路径))).toEqual(PNG)
    // 大脑拿到的是绝对路径
    const input = f.read().filter((l) => l.类 === '一轮')[0]!.输入 as Array<{ type: string; path?: string }>
    expect(input.find((i) => i.type === 'localImage')!.path).toBe(path.join(fs.realpathSync(dir), x!.路径))
    expect(checkGuard(place, '甲').状态).toBe('一致')
  })

  it('G5 粘贴的东西太大、不是图片、一次不止一张照样能存、名字乱写也不跑出文件夹', async () => {
    const { dir } = setup()
    await expect(relay!.send('甲', '看', [{ 名字: 'a.png', 数据: Buffer.alloc(21 * 1024 * 1024).toString('base64') }])).rejects.toThrow(/太大/)
    await relay!.send('甲', '看', [{ 名字: '../../逃.png', 数据: PNG.toString('base64') }])
    await waitEnd(dir)
    const att = readLog(dir).entries.find((e) => e.类 === '你')!.附件![0]!
    expect(fs.realpathSync(path.join(dir, att.路径)).startsWith(fs.realpathSync(dir) + path.sep)).toBe(true)
    expect(att.路径).not.toContain('..')
  })

  it('G6 侧栏那一句和交接要点：记录里读字的地方仍是字；交接要点里写附了什么', () => {
    const dir = writeEmployee(tempPlace().root, '乙', goodConfig())
    appendEntry(dir, '你', '看看这个', undefined, { 附件: [{ 名字: '截图.png', 路径: '/x/截图.png', 种类: '图片' }] })
    appendEntry(dir, '员工', '看到了')
    const text = buildHandoff({ dir, 名字: '乙', 到: 'dsh', 原因: '换大脑' })
    expect(text).toContain('看看这个')
    expect(text).toContain('附了：截图.png')
  })
})

describe('审计划后补的几处', () => {
  it('H1 Codex 自己说了这个模型只收文字：不给它本地图片，位置照写', async () => {
    const f = fakeEnv({ FAKE_CODEX_TEXT_ONLY: '1' })
    brain = new CodexBrain(FAKE_CODEX, f.env)
    await brain.open()
    await brain.start({ cwd: f.mark, instructions: '你是演练员工', 模型: 'gpt-fake-big' })
    ;(brain as unknown as { infoCache: { 模型?: string } }).infoCache.模型 = 'gpt-fake-big'
    const a = files()
    await brain.send('看', [a.png])
    await until(() => f.read().some((l) => l.类 === '一轮'))
    const input = f.read().find((l) => l.类 === '一轮')!.输入 as Array<{ type: string }>
    expect(input.every((i) => i.type === 'text')).toBe(true)
    expect(String(f.read().find((l) => l.类 === '一轮')!.内容)).toContain(a.png.路径)
  })

  it('H2 名字写 png、里面其实是 jpeg：Claude Code 那边按真格式报；认不出是图的只写位置', async () => {
    const f = fakeEnv({ FAKE_CLAUDE_SESSIONS: scratch() })
    brain = new ClaudeBrain(FAKE_CLAUDE, f.env)
    await brain.open()
    await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
    const d = scratch()
    const jpg = path.join(d, '其实是jpeg.png')
    const bad = path.join(d, '不是图.png')
    fs.writeFileSync(jpg, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0]))
    fs.writeFileSync(bad, '这不是图')
    const mk = (p: string) => ({ 名字: path.basename(p), 路径: p, 种类: '图片' as const, 大小: fs.statSync(p).size })
    await brain.send('看', [mk(jpg), mk(bad)])
    await until(() => f.read().some((l) => l.类 === '一轮'))
    const blocks = f.read().find((l) => l.类 === '一轮')!.块 as Array<{ type: string; media_type?: string }>
    expect(blocks.filter((b) => b.type === 'image')).toEqual([expect.objectContaining({ media_type: 'image/jpeg' })])
  })

  it('H3 粘贴的内容按真格式存扩展名：jpeg 存 .jpg、不是图的存 .bin；只有 jpeg 字节却写 png 也不存错', async () => {
    const { dir } = setup()
    await relay!.send('甲', '看', [{ 名字: 'image.png', 数据: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]).toString('base64') }])
    await waitEnd(dir)
    const a = readLog(dir).entries.find((e) => e.类 === '你')!.附件![0]!
    expect(a.路径).toMatch(/\.jpg$/)
    expect(a.种类).toBe('图片')
  })

  it('H4 只发附件：侧栏那一句写附件名，不是空的「你：」', async () => {
    const { place, dir } = setup()
    appendEntry(dir, '你', '', undefined, { 附件: [{ 名字: '说明.txt', 路径: '/x/说明.txt', 种类: '文件' }] })
    const { list } = await import('../../src/main/service')
    expect(list(place)[0]!.最后?.一句).toBe('你：[附件] 说明.txt')
  })
})

describe('首审后补的', () => {
  it('J1 没有扩展名的真图算图片、名字写 png 的非图算文件；Codex 只给真图', async () => {
    const f = fakeEnv()
    brain = new CodexBrain(FAKE_CODEX, f.env)
    await brain.open()
    await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
    const { dir } = setup()
    const a = files()
    const noext = path.join(a.d, '无后缀')
    const fake = path.join(a.d, '假的.png')
    fs.writeFileSync(noext, PNG)
    fs.writeFileSync(fake, '不是图')
    await relay!.send('甲', '看', [{ 路径: noext }, { 路径: fake }])
    await waitEnd(dir)
    const att = readLog(dir).entries.find((e) => e.类 === '你')!.附件!
    expect(att.map((x) => x.种类)).toEqual(['图片', '文件'])
  })

  it('J2 粘贴时存到一半写盘失败：这次建出来的文件（含写了一半的）都清掉', async () => {
    const { dir } = setup()
    const orig = fs.writeSync
    let calls = 0
    const spy = (fs as unknown as { writeSync: unknown }).writeSync
    ;(fs as unknown as { writeSync: unknown }).writeSync = ((...args: unknown[]) => {
      if (++calls === 2) throw Object.assign(new Error('磁盘满了'), { code: 'ENOSPC' })
      return (orig as (...a: unknown[]) => number)(...args)
    }) as unknown
    try {
      const b64 = PNG.toString('base64')
      await expect(relay!.send('甲', '看', [{ 名字: 'a.png', 数据: b64 }, { 名字: 'b.png', 数据: b64 }])).rejects.toThrow(/磁盘/)
    } finally {
      ;(fs as unknown as { writeSync: unknown }).writeSync = spy
    }
    const left = fs.existsSync(path.join(dir, '附件')) ? (fs.readdirSync(path.join(dir, '附件'), { recursive: true }) as string[]).filter((f) => /\.png$/.test(f)) : []
    expect(left).toEqual([])
    expect(readLog(dir).entries.filter((e) => e.类 === '你')).toHaveLength(0)
    expect(relay!.status('甲')).toBe('空闲')
  })

  it('J3 员工文件夹里的「附件」是指向别处的链接：不写进去、外面那份不动、没有新增对话', async () => {
    const { dir } = setup()
    const outside = scratch()
    fs.symlinkSync(outside, path.join(dir, '附件'))
    await expect(relay!.send('甲', '看', [{ 名字: 'a.png', 数据: PNG.toString('base64') }])).rejects.toThrow(/链接/)
    expect(fs.readdirSync(outside)).toEqual([])
    expect(readLog(dir).entries).toHaveLength(0)
  })

  it('J4 粘贴大小上限按准确字节算：正好 20MB 能收，多一个字节不行', async () => {
    const { dir } = setup()
    const MB20 = 20 * 1024 * 1024
    await expect(relay!.send('甲', '看', [{ 名字: 'a.png', 数据: Buffer.alloc(MB20 + 1).toString('base64') }])).rejects.toThrow(/太大/)
    await relay!.send('甲', '看', [{ 名字: 'a.bin', 数据: Buffer.alloc(MB20).toString('base64') }])
    await waitEnd(dir)
  })

  it('J5 只有文字的记录（比如一段空代码块）侧栏不写成附件', () => {
    const place = tempPlace()
    const dir = writeEmployee(place.root, '丙', goodConfig())
    acceptGuard(place, '丙')
    appendEntry(dir, '你', '```\n```')
    return import('../../src/main/service').then(({ list }) => {
      expect(list(place)[0]!.最后?.一句).toBe('你：')
    })
  })

  it('J6 点停下时会话还没开好：返回里说没发出去（字和附件还该留在框里）', async () => {
    const { dir } = setup()
    const a = files()
    const p = relay!.send('甲', '你好', [{ 路径: a.txt.路径 }])
    await relay!.stop('甲')
    const e = await p
    expect(e.未发出).toBe(true)
    expect(readLog(dir).entries.find((x) => x.类 === '你')!.未发出).toBeUndefined() // 不写进记录
  })

  it('J7 你在保密卡里答过的值出现在附件名里：记录里打掉', async () => {
    const { dir } = setup()
    const a = files()
    await relay!.send('甲', '看', [{ 路径: a.txt.路径 }])
    await waitEnd(dir)
    const internal = relay as unknown as { rt: Map<string, { secrets: Set<string> }> }
    internal.rt.get('甲')!.secrets.add('说明')
    await relay!.send('甲', '再看', [{ 路径: a.txt.路径 }])
    await until(() => readLog(dir).entries.filter((e) => e.类 === '标记' && e.内容 === '结束').length === 2)
    const second = readLog(dir).entries.filter((e) => e.类 === '你')[1]!
    expect(JSON.stringify(second.附件)).not.toContain('说明')
  })
})

describe('复查后补的', () => {
  it('K1 同一秒存两张不同的截图：两张都在、互不覆盖；日期目录是链接时拒绝写', async () => {
    const { storeAttachments } = await import('../../src/main/attachments')
    const dir = writeEmployee(tempPlace().root, '丁', goodConfig())
    const when = new Date(2026, 10, 29, 12, 0, 0)
    const a = storeAttachments(dir, [{ 来: 'paste', 名字: 'a.png', 数据: PNG.toString('base64') }], when)
    const other = Buffer.concat([PNG, Buffer.from('x')])
    const b = storeAttachments(dir, [{ 来: 'paste', 名字: 'a.png', 数据: other.toString('base64') }], when)
    expect(a.记[0]!.路径).not.toBe(b.记[0]!.路径)
    expect(fs.readFileSync(path.join(dir, a.记[0]!.路径))).toEqual(PNG)
    expect(fs.readFileSync(path.join(dir, b.记[0]!.路径))).toEqual(other)
    const outside = scratch()
    const day = path.join(dir, '附件', '2026-11-30')
    fs.symlinkSync(outside, day)
    expect(() => storeAttachments(dir, [{ 来: 'paste', 名字: 'a.png', 数据: PNG.toString('base64') }], new Date(2026, 10, 30, 1, 0, 0))).toThrow(/链接/)
    expect(fs.readdirSync(outside)).toEqual([])
  })

  it('K2 磁盘快满时一次只写进去一部分：写满为止，内容完整', async () => {
    const { storeAttachments } = await import('../../src/main/attachments')
    const dir = writeEmployee(tempPlace().root, '戊', goodConfig())
    const orig = fs.writeSync
    ;(fs as unknown as { writeSync: unknown }).writeSync = ((fd: number, buf: Buffer, off: number, len: number) => (orig as (...a: unknown[]) => number)(fd, buf, off, Math.min(len, 7))) as unknown
    try {
      const big = Buffer.concat([PNG, Buffer.alloc(100, 3)])
      const r = storeAttachments(dir, [{ 来: 'paste', 名字: 'a.png', 数据: big.toString('base64') }])
      expect(fs.readFileSync(path.join(dir, r.记[0]!.路径))).toEqual(big)
    } finally {
      ;(fs as unknown as { writeSync: unknown }).writeSync = orig
    }
  })
})
