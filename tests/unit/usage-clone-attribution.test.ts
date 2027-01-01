import crypto from 'node:crypto'
import { zstdCompressSync } from 'node:zlib'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { employeeIdentity } from '../../src/main/brains/current'
import { CodexBrain } from '../../src/main/brains/codex'
import { closeClone, findClone, readCloneSessionEvidence, rememberCloneArchive, rememberCloneSessionByIdentity, syncCloneArchives, syncCloneAttributions, type CloneTarget } from '../../src/main/clones/store'
import { acceptGuard } from '../../src/main/employees/guard'
import { Relay } from '../../src/main/relay'
import { openClone } from '../../src/main/service'
import { beijingDay, emptyState, ledgerFile, readDayFile, saveState, settingsFile } from '../../src/main/usage/day'
import { noteSession, preserveCloneSessions, readLedger, rememberCloneChains } from '../../src/main/usage/ledger'
import { scanUsage } from '../../src/main/usage/scan'
import { receiptsDir } from '../../src/main/usage/receipts'
import { readDay, readEmployee, readUsagePage } from '../../src/main/usage/view'
import type { CodexSession, DayBrain, DayEmployee, DayFile, DaySession, Four, Leaf } from '../../src/main/usage/types'
import type { Place } from '../../src/main/paths'
import type { SessionNote, BrainProcessNote } from '../../src/main/usage/types'
import { FAKE_CODEX, fakeEnv, until } from './brain-helpers'
import { goodConfig, tempPlace, tempRoot, writeEmployee } from './helpers'

// #77 用量页：分身的三种来路都认回本人；点开按界面名字分列；关掉、删掉文件夹后仍认；没有分身不多出展开。
// 只读日文件 + 分身归属，不改老板的账。

const DAY = 24 * 60 * 60 * 1000
const END = '2026-12-08'
const NOW = new Date('2026-12-08T08:00:00+08:00')

const four = (n: number): Four => ({ 输入: n, 缓存读: 0, 缓存写: 0, 输出: 0 })
const zero = (): Four => four(0)

function writeStart(place: Place): void {
  fs.mkdirSync(path.join(place.state, '用量'), { recursive: true })
  fs.writeFileSync(settingsFile(place), JSON.stringify({ 起算时刻: '2026-11-01T00:00:00+08:00', 时区: 'Asia/Shanghai', 算法版本: 1 }))
}

function writeDay(place: Place, day: string, over: Partial<DayFile> = {}): DayFile {
  const dir = path.join(place.state, '用量', '日')
  fs.mkdirSync(dir, { recursive: true })
  const file: DayFile = {
    日期: day,
    时区: 'Asia/Shanghai',
    算法版本: 1,
    状态: '完整',
    更新时间: '2026-12-08T07:00:00.000Z',
    员工: {},
    总计: zero(),
    会话小计: [],
    另起命令行: { 认下: 0, 没认出: 0 },
    迟到记录: [],
    ...over
  }
  fs.writeFileSync(path.join(dir, `${day}.json`), JSON.stringify(file))
  return file
}

function empOf(名字: string, 合计: Four): DayEmployee {
  return { 名字, 大脑: {} as Record<string, DayBrain>, 合计 }
}

function brainOf(合计: Four, 模型: Record<string, Record<string, Leaf>> = {}): DayBrain {
  return { 模型, 合计 }
}

function sess(over: {
  会话号: string
  员工身份: string
  名字: string
  大脑?: DaySession['大脑']
  来路: DaySession['来路']
  层级?: number
  上一层?: string
  总量: number
}): DaySession {
  return {
    会话号: over.会话号,
    员工: over.名字,
    员工身份: over.员工身份,
    名字: over.名字,
    大脑: over.大脑 ?? 'codex',
    来路: over.来路,
    层级: over.层级 ?? 1,
    ...(over.上一层 ? { 上一层: over.上一层 } : {}),
    ...four(over.总量),
    总量: over.总量,
    不含缓存读: over.总量,
    最后看到: '2026-12-08T06:00:00.000Z'
  }
}

function world(place: Place) {
  const home = tempRoot()
  writeStart(place)
  return {
    place,
    home,
    env: {
      ...process.env,
      HOME: home,
      CLAUDE_CONFIG_DIR: path.join(home, 'claude'),
      CODEX_HOME: path.join(home, 'codex')
    }
  }
}

async function scan(w: ReturnType<typeof world>, now = NOW) {
  return scanUsage({ place: w.place, home: w.home, env: w.env, now: () => now })
}

function ownerAndClones(folder = '研发员工', name = '研发员工'): { place: Place; dir: string; owner: string; clones: CloneTarget[]; w: ReturnType<typeof world> } {
  const place = tempPlace()
  const dir = writeEmployee(place.root, folder, goodConfig({ 名字: name, 主脑: 'codex', 能换成: ['dsh'] }))
  acceptGuard(place, folder)
  const w = world(place)
  return { place, dir, owner: employeeIdentity(dir), clones: [], w }
}

function open(place: Place, folder = '研发员工'): CloneTarget {
  return findClone(place, openClone(place, folder))
}

/** 分身自己记下的「上次用的会话」，和 ledger.ts 的 sessionStateFile 同一算法。 */
function writeCloneSession(place: Place, clone: CloneTarget, brain: 'claude' | 'codex' | 'dsh', session: string): void {
  const real = fs.realpathSync(clone.dir)
  const file = path.join(place.state, '会话', crypto.createHash('sha256').update(real).digest('hex').slice(0, 32) + '.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ 脑: brain, 会话: session, 身份: clone.identity }))
}

function writeCloneTasks(clone: CloneTarget, brain: 'claude' | 'codex' | 'dsh', session: string, uuid = '11111111-2222-4333-8444-555555555555'): void {
  const file = path.join(clone.dir, '活', '台账.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ 活: [{ UUID: uuid, 会话: { brain, id: session } }] }))
}

describe('用量页把分身认回本人（#77）', () => {
  it('A1 三种来路并成一行、点开按界面名字分列；旧主对话能对上会话号就移回分身；总数不重复', async () => {
    const { place, owner, w } = ownerAndClones()
    const two = open(place)
    const three = open(place)
    // 升级前就记在本人名下的一段分身主对话：分身目录里还留着这个会话号，是可核实的证据。
    writeCloneSession(place, three, 'codex', 'old-main')
    await scan(w)

    writeDay(place, END, {
      总计: four(35_000_000),
      员工: {
        [owner]: empOf('研发员工', four(10_000_000)),
        [two.identity]: empOf('.clone-' + two.identity, four(20_000_000)),
        [three.identity]: empOf('.clone-' + three.identity, four(5_000_000))
      },
      会话小计: [
        sess({ 会话号: 'own-main', 员工身份: owner, 名字: '研发员工', 来路: '主对话', 总量: 3_000_000 }),
        sess({ 会话号: 'old-main', 员工身份: owner, 名字: '研发员工', 来路: '主对话', 总量: 2_000_000 }),
        sess({ 会话号: 'two-bg', 员工身份: two.identity, 名字: '.clone-' + two.identity, 来路: '后台帮手', 总量: 12_000_000 }),
        sess({ 会话号: 'two-cli', 员工身份: two.identity, 名字: '.clone-' + two.identity, 来路: '另起命令行', 总量: 8_000_000 }),
        sess({ 会话号: 'three-bg', 员工身份: three.identity, 名字: '.clone-' + three.identity, 来路: '后台帮手', 总量: 5_000_000 })
      ]
    })

    const day = readDay(place, END, NOW)
    expect(day.员工.map((x) => x.名字)).toEqual(['研发员工'])
    expect(day.员工[0]!.总量).toBe(35_000_000)
    expect(day.员工[0]!.身份).toBe(owner)
    expect(day.总量).toBe(35_000_000)

    const one = readEmployee(place, owner, END, NOW, END)
    expect(one.身份).toBe(owner)
    expect(one.分身?.map((x) => [x.名字, x.总量])).toEqual([
      ['本人', 8_000_000],
      ['研发员工 · 2', 20_000_000],
      ['研发员工 · 3', 7_000_000]
    ])
    expect(one.分身!.reduce((a, x) => a + x.总量, 0)).toBe(35_000_000)
    expect(one.来路.map((x) => [x.名, x.总量])).toEqual([
      ['主对话', 5_000_000],
      ['后台帮手', 17_000_000],
      ['另起命令行', 8_000_000]
    ])
    expect(one.每天[29]).toBe(35_000_000)

    // 别的地方点开也一样：页面给的展开还是这一个主人。
    const page = readUsagePage(place, { 选中日: END, 展开员工: owner }, { now: NOW, 名册: { 读不出: true, 名单: [] } })
    expect(page.选中天.员工).toHaveLength(1)
    expect(page.展开?.分身?.map((x) => x.名字)).toEqual(['本人', '研发员工 · 2', '研发员工 · 3'])
  })

  it('整月：分身每天的用量都并进本人一行，分列加起来等于这一行', async () => {
    const { place, owner, w } = ownerAndClones()
    const two = open(place)
    const three = open(place)
    writeCloneSession(place, three, 'codex', 'old-main')
    await scan(w)
    const row = (n: number, name = '研发员工') => empOf(name, four(n))
    writeDay(place, '2026-12-07', {
      总计: four(9_000_000),
      员工: { [owner]: row(4_000_000), [two.identity]: row(5_000_000, '.clone-' + two.identity) },
      会话小计: [sess({ 会话号: 'old-main', 员工身份: owner, 名字: '研发员工', 来路: '主对话', 总量: 1_000_000 })]
    })
    writeDay(place, END, {
      总计: four(10_000_000),
      员工: { [owner]: row(8_000_000), [two.identity]: row(2_000_000, '.clone-' + two.identity) },
      会话小计: [sess({ 会话号: 'old-main', 员工身份: owner, 名字: '研发员工', 来路: '主对话', 总量: 6_000_000 })]
    })
    const page = readUsagePage(place, { 按月: true, 展开员工: owner }, { now: NOW, 名册: { 读不出: true, 名单: [] } })
    expect(page.选中天.员工.map((x) => [x.名字, x.总量])).toEqual([['研发员工', 19_000_000]])
    expect(page.展开!.分身!.map((x) => [x.名字, x.总量])).toEqual([['本人', 5_000_000], ['研发员工 · 2', 7_000_000], ['研发员工 · 3', 7_000_000]])
  })

  it('A2 分身关掉、文件夹删了，旧用量仍认回主人；本人行不消失', () => {
    const { place, owner } = ownerAndClones()
    const two = open(place)
    writeDay(place, END, {
      总计: four(10_000_000),
      员工: {
        [owner]: empOf('研发员工', four(4_000_000)),
        [two.identity]: empOf('.clone-' + two.identity, four(6_000_000))
      },
      会话小计: [
        sess({ 会话号: 'own', 员工身份: owner, 名字: '研发员工', 来路: '主对话', 总量: 4_000_000 }),
        sess({ 会话号: 'two', 员工身份: two.identity, 名字: '.clone-' + two.identity, 来路: '后台帮手', 总量: 6_000_000 })
      ]
    })
    closeClone(place, two)
    fs.rmSync(two.dir, { recursive: true, force: true })

    const day = readDay(place, END, NOW)
    expect(day.员工.map((x) => [x.名字, x.总量])).toEqual([['研发员工', 10_000_000]])
    const one = readEmployee(place, owner, END, NOW, END)
    expect(one.分身?.map((x) => [x.名字, x.总量])).toEqual([['本人', 4_000_000], ['研发员工 · 2', 6_000_000]])
  })

  it('A3 没有分身的员工，那一行和现在一样，不多出展开', () => {
    const { place, owner } = ownerAndClones()
    writeDay(place, END, {
      总计: four(7_000_000),
      员工: { [owner]: empOf('研发员工', four(7_000_000)) }
    })
    const day = readDay(place, END, NOW)
    expect(day.员工).toEqual([{ 身份: owner, 名字: '研发员工', 总量: 7_000_000 }])
    expect(readEmployee(place, owner, END, NOW, END).分身).toBeUndefined()
  })

  it('A4 两个先后开出的「· 2」各列一项，用开出时间区分，不合并', () => {
    const { place, owner } = ownerAndClones()
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-12-08T09:00:00+08:00'))
      const first = open(place)
      closeClone(place, first)
      vi.setSystemTime(new Date('2026-12-08T10:00:00+08:00'))
      const second = open(place)
      expect([first.number, second.number]).toEqual([2, 2])
      writeDay(place, END, {
        总计: four(6_000_000),
        员工: {
          [owner]: empOf('研发员工', four(1_000_000)),
          [first.identity]: empOf('.clone-first', four(2_000_000)),
          [second.identity]: empOf('.clone-second', four(3_000_000))
        },
        会话小计: [
          sess({ 会话号: 'own', 员工身份: owner, 名字: '研发员工', 来路: '主对话', 总量: 1_000_000 }),
          sess({ 会话号: 'first', 员工身份: first.identity, 名字: '.clone-first', 来路: '后台帮手', 总量: 2_000_000 }),
          sess({ 会话号: 'second', 员工身份: second.identity, 名字: '.clone-second', 来路: '后台帮手', 总量: 3_000_000 })
        ]
      })
      const parts = readEmployee(place, owner, END, NOW, END).分身!
      expect(parts.map((x) => x.总量)).toEqual([1_000_000, 2_000_000, 3_000_000])
      expect(parts[1]!.名字).not.toBe(parts[2]!.名字)
      expect(parts[1]!.名字).toContain('研发员工 · 2')
      expect(parts[2]!.名字).toContain('研发员工 · 2')
    } finally {
      vi.useRealTimers()
    }
  })

  it('A5 没有归属依据的 .clone- 不并、不猜、不重复计，显示「归属待确认的分身」', () => {
    const { place, owner } = ownerAndClones()
    writeDay(place, END, {
      总计: four(9_000_000),
      员工: {
        [owner]: empOf('研发员工', four(5_000_000)),
        '16777234:999:1': empOf('.clone-deadbeef-0000-4000-8000-000000000000', four(4_000_000))
      }
    })
    const day = readDay(place, END, NOW)
    expect(day.总量).toBe(9_000_000)
    expect(day.员工.map((x) => x.名字)).toEqual(['研发员工', '归属待确认的分身'])
    expect(day.员工.map((x) => x.总量)).toEqual([5_000_000, 4_000_000])
    expect(JSON.stringify(day)).not.toContain('.clone-')
  })

  it('A6 扫库能从老文件夹补出已关闭分身的归属；读不出显示号的列「历史分身（编号未知）」', async () => {
    const { place, owner, w } = ownerAndClones()
    const ownerDir = path.join(place.root, '员工', '研发员工')
    const withNumber = path.join(ownerDir, '分身', '11111111-2222-4333-8444-555555555555')
    const noNumber = path.join(ownerDir, '分身', '66666666-7777-4888-8999-aaaaaaaaaaaa')
    fs.mkdirSync(withNumber, { recursive: true })
    fs.mkdirSync(noNumber, { recursive: true })
    fs.writeFileSync(path.join(withNumber, '分身.md'), '# 研发员工 · 4\n\n开出时间：2026-12-07T08:00:00.000Z\n')
    fs.writeFileSync(path.join(noNumber, '分身.md'), '# 研发员工\n')
    const idA = employeeIdentity(withNumber)
    const idB = employeeIdentity(noNumber)
    await scan(w)

    writeDay(place, END, {
      总计: four(6_000_000),
      员工: {
        [owner]: empOf('研发员工', four(1_000_000)),
        [idA]: empOf('.clone-old-4', four(2_000_000)),
        [idB]: empOf('.clone-old-x', four(3_000_000))
      },
      会话小计: [
        sess({ 会话号: 'own', 员工身份: owner, 名字: '研发员工', 来路: '主对话', 总量: 1_000_000 }),
        sess({ 会话号: 'a', 员工身份: idA, 名字: '.clone-old-4', 来路: '另起命令行', 总量: 2_000_000 }),
        sess({ 会话号: 'b', 员工身份: idB, 名字: '.clone-old-x', 来路: '后台帮手', 总量: 3_000_000 })
      ]
    })
    const day = readDay(place, END, NOW)
    expect(day.员工.map((x) => [x.名字, x.总量])).toEqual([['研发员工', 6_000_000]])
    const parts = readEmployee(place, owner, END, NOW, END).分身!
    expect(parts.map((x) => [x.名字, x.总量])).toEqual([
      ['本人', 1_000_000],
      ['研发员工 · 4', 2_000_000],
      ['历史分身（编号未知）', 3_000_000]
    ])
  })

  it('A7 分身关掉后、下次扫库前，回执仍按归属账收进这个分身名下；重扫不重复', async () => {
    const { place, w } = ownerAndClones()
    const two = open(place)
    const dir = receiptsDir(place, two.identity)
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'claude-receipt.json')
    const session = '6f1c2b8e-1111-4a2b-9c3d-0123456789ab'
    fs.writeFileSync(file, JSON.stringify({ 大脑: 'claude', 会话号: session, 时间: NOW.toISOString() }))
    closeClone(place, two)
    fs.rmSync(two.dir, { recursive: true, force: true })

    await scan(w)
    const ledger = readLedger(place).filter((x) => x.大脑 === 'claude' && x.会话号 === session)
    expect(ledger).toHaveLength(1)
    expect(ledger[0]).toMatchObject({ 员工: two.id, 员工身份: two.identity, 来路: '另起命令行' })
    expect(fs.existsSync(file)).toBe(false)
    await scan(w)
    expect(readLedger(place).filter((x) => x.会话号 === session)).toHaveLength(1)
  })

  it('A8 分身主对话和分身大脑进程都记在分身名下；窗口只读日文件不写账', async () => {
    const place = tempPlace()
    const dir = writeEmployee(place.root, '研发员工', goodConfig({ 名字: '研发员工', 主脑: 'codex', 工作目录: '{根}/项目' }))
    acceptGuard(place, '研发员工')
    fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
    const id = openClone(place, '研发员工')
    const clone = findClone(place, id)
    const notes: SessionNote[] = []
    const processes: BrainProcessNote[] = []
    const fake = fakeEnv()
    const relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, fake.env), () => undefined, {
      usage: {
        noteSession: (note) => { notes.push(note) },
        brainProcess: (note) => { processes.push(note) }
      }
    })
    try {
      await relay.send(id, '第一句')
      await until(() => notes.some((x) => x.来路 === '主对话'))
      expect(notes.find((x) => x.来路 === '主对话')).toMatchObject({ 员工: id, 文件夹: clone.dir, 名字: '研发员工 · 2' })
      await until(() => processes.length > 0)
      expect(processes[0]).toMatchObject({ 员工: id, 文件夹: clone.dir })
    } finally {
      relay.shutdown()
    }

    writeDay(place, END, {
      总计: four(1_000_000),
      员工: { [employeeIdentity(dir)]: empOf('研发员工', four(1_000_000)) }
    })
    const dayPath = path.join(place.state, '用量', '日', `${END}.json`)
    const before = fs.readFileSync(dayPath)
    const beforeState = snapshot(place.state)
    expect(() => readDay(place, END, NOW)).not.toThrow()
    expect(() => readEmployee(place, employeeIdentity(dir), END, NOW, END)).not.toThrow()
    expect(fs.readFileSync(dayPath).equals(before)).toBe(true)
    sameSnapshot(beforeState, snapshot(place.state))
  })

  it('A9 升级前的分身主对话派出子代理：沿上一层关系一起认回分身', async () => {
    const { place, owner, w } = ownerAndClones()
    const clone = open(place)
    writeCloneSession(place, clone, 'codex', 'old-main')
    await scan(w)
    writeDay(place, END, {
      总计: four(15_000_000),
      员工: { [owner]: empOf('研发员工', four(15_000_000)) },
      会话小计: [
        sess({ 会话号: 'old-main', 员工身份: owner, 名字: '研发员工', 来路: '主对话', 总量: 10_000_000 }),
        sess({ 会话号: 'child-1', 员工身份: owner, 名字: '研发员工', 来路: '主对话', 层级: 2, 上一层: 'old-main', 总量: 5_000_000 })
      ]
    })
    const parts = readEmployee(place, owner, END, NOW, END).分身!
    expect(parts.map((x) => [x.名字, x.总量])).toEqual([
      ['本人', 0],
      ['研发员工 · 2', 15_000_000]
    ])
    expect(readDay(place, END, NOW).员工[0]!.总量).toBe(15_000_000)
  })

  it('A10 同一秒先后开的两个同号分身：名字也分得开，不合并', () => {
    const { place, owner } = ownerAndClones()
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-12-08T09:15:05.123+08:00'))
      const first = open(place)
      closeClone(place, first)
      vi.setSystemTime(new Date('2026-12-08T09:15:05.798+08:00'))
      const second = open(place)
      expect([first.number, second.number]).toEqual([2, 2])
      writeDay(place, END, {
        总计: four(6_000_000),
        员工: {
          [owner]: empOf('研发员工', four(1_000_000)),
          [first.identity]: empOf('.clone-first', four(2_000_000)),
          [second.identity]: empOf('.clone-second', four(3_000_000))
        }
      })
      const parts = readEmployee(place, owner, END, NOW, END).分身!
      expect(parts.map((x) => x.总量)).toEqual([1_000_000, 2_000_000, 3_000_000])
      expect(parts[1]!.名字).not.toBe(parts[2]!.名字)
      expect(`${parts[1]!.名字}${parts[2]!.名字}`).toContain('第 1 段')
      expect(`${parts[1]!.名字}${parts[2]!.名字}`).toContain('第 2 段')
    } finally {
      vi.useRealTimers()
    }
  })

  it('A11 关停时会话账暂时写不进：证据留住，恢复后扫库补记，重扫不重复', async () => {
    const { place, w } = ownerAndClones()
    const clone = open(place)
    writeCloneSession(place, clone, 'codex', 'main-x')
    writeCloneTasks(clone, 'claude', 'task-x')
    // 把会话账临时弄成写不进的目录：主对话和后台帮手的 noteSession 都会失败。
    const ledger = ledgerFile(place)
    fs.rmSync(ledger, { force: true, recursive: true })
    fs.mkdirSync(ledger, { recursive: true })
    preserveCloneSessions(place, clone, '研发员工 · 2', NOW)
    fs.rmSync(ledger, { force: true, recursive: true })
    closeClone(place, clone)
    fs.rmSync(clone.dir, { recursive: true, force: true })

    await scan(w)
    const got = readLedger(place).filter((x) => x.会话号 === 'main-x' || x.会话号 === 'task-x')
    expect(got.map((x) => [x.会话号, x.来路])).toEqual([
      ['main-x', '主对话'],
      ['task-x', '后台帮手']
    ])
    expect(got.every((x) => x.员工 === clone.id && x.员工身份 === clone.identity)).toBe(true)
    await scan(w)
    expect(readLedger(place).filter((x) => x.会话号 === 'main-x' || x.会话号 === 'task-x')).toHaveLength(2)
  })

  it('A12 删除本人前，旧版已关闭、还没补扫的分身归属先保下来；删后仍认回主人', async () => {
    const { place, dir, owner } = ownerAndClones()
    const cloneDir = path.join(dir, '分身', '22222222-3333-4444-8555-666666666666')
    fs.mkdirSync(cloneDir, { recursive: true })
    fs.writeFileSync(path.join(cloneDir, '分身.md'), '# 研发员工 · 4\n\n开出时间：2026-12-07T08:00:00.000Z\n')
    const cloneIdentity = employeeIdentity(cloneDir)
    const trash = tempRoot()
    const fake = fakeEnv()
    const relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, fake.env), () => undefined, {
      trash: async (d: string) => {
        fs.mkdirSync(trash, { recursive: true })
        fs.renameSync(d, path.join(trash, path.basename(d)))
      }
    })
    try {
      await relay.remove('研发员工')
      expect(fs.existsSync(dir)).toBe(false)
      writeDay(place, END, {
        总计: four(6_000_000),
        员工: { [cloneIdentity]: empOf('.clone-old', four(6_000_000)) }
      })
      const day = readDay(place, END, NOW)
      expect(day.员工.map((x) => [x.名字, x.总量])).toEqual([['研发员工', 6_000_000]])
      expect(owner).toBeTruthy()
    } finally {
      relay.shutdown()
    }
  })

  it('A13 同一会话先记给本人、后来才收到分身回执：证据留住，展开时算给分身', async () => {
    const { place, dir, owner, w } = ownerAndClones()
    const clone = open(place)
    const session = '6f1c2b8e-1111-4a2b-9c3d-0123456789ab'
    noteSession(place, { 员工: '研发员工', 文件夹: dir, 大脑: 'codex', 会话号: session, 来路: '主对话' }, NOW)
    const receiptDir = receiptsDir(place, clone.identity)
    fs.mkdirSync(receiptDir, { recursive: true })
    const receipt = path.join(receiptDir, 'claude-receipt.json')
    fs.writeFileSync(receipt, JSON.stringify({ 大脑: 'codex', 会话号: session, 时间: NOW.toISOString() }))
    await scan(w)
    const same = readLedger(place).filter((x) => x.大脑 === 'codex' && x.会话号 === session)
    expect(same).toHaveLength(1)
    expect(same[0]!.员工).toBe('研发员工')
    expect(fs.existsSync(receipt)).toBe(false)

    writeDay(place, END, {
      总计: four(7_000_000),
      员工: { [owner]: empOf('研发员工', four(7_000_000)) },
      会话小计: [sess({ 会话号: session, 员工身份: owner, 名字: '研发员工', 来路: '主对话', 总量: 7_000_000 })]
    })
    const parts = readEmployee(place, owner, END, NOW, END).分身!
    expect(parts.map((x) => [x.名字, x.总量])).toEqual([
      ['本人', 0],
      ['研发员工 · 2', 7_000_000]
    ])
  })

  it('A14 旧分身的多层子代理跨日：中间一层当天没量，下一层仍沿证据认回分身', () => {
    const { place, owner } = ownerAndClones()
    const clone = open(place)
    rememberCloneSessionByIdentity(place, clone.identity, 'codex', 'root', '主对话')
    const state = emptyState()
    const bucket = (session: string, parent?: string) => ({
      员工: '研发员工',
      员工身份: owner,
      名字: '研发员工',
      大脑: 'codex' as const,
      会话号: session,
      来路: '主对话' as const,
      层级: parent ? 2 : 1,
      ...(parent ? { 上一层: parent } : {}),
      天: {}
    })
    state.会话桶['codex:root'] = bucket('root')
    state.会话桶['codex:leaf'] = bucket('leaf', 'mid')
    // 中间一层只继承了上下文、当天一点量都没有：会话桶里没有它，但日志留下了父子关系。
    state.父子 = { 'codex:mid': 'root', 'codex:leaf': 'mid' }
    rememberCloneChains(place, state)

    // 次日只有第三层还在产生用量，上一级当天没有小计。
    writeDay(place, '2026-12-09', {
      总计: four(25_000_000),
      员工: { [owner]: empOf('研发员工', four(25_000_000)) },
      会话小计: [
        sess({ 会话号: 'leaf', 员工身份: owner, 名字: '研发员工', 来路: '主对话', 层级: 3, 上一层: 'mid', 总量: 25_000_000 })
      ]
    })
    const parts = readEmployee(place, owner, '2026-12-09', new Date('2026-12-09T08:00:00+08:00'), '2026-12-09').分身!
    expect(parts.map((x) => [x.名字, x.总量])).toEqual([
      ['本人', 0],
      ['研发员工 · 2', 25_000_000]
    ])
  })

  it('A15 回执跨日补记：用回执原来的时间，不记到补扫当天', async () => {
    const { place, w } = ownerAndClones()
    const clone = open(place)
    const at = new Date('2026-12-07T23:57:00+08:00')
    const ledger = ledgerFile(place)
    fs.rmSync(ledger, { force: true, recursive: true })
    fs.mkdirSync(ledger, { recursive: true })
    expect(() => noteSession(place, {
      员工: clone.id,
      文件夹: clone.dir,
      大脑: 'claude',
      会话号: 'late-session',
      来路: '另起命令行'
    }, at)).toThrow()
    fs.rmSync(ledger, { force: true, recursive: true })
    closeClone(place, clone)
    fs.rmSync(clone.dir, { recursive: true, force: true })

    await scan(w, new Date('2026-12-08T00:10:00+08:00'))
    const entry = readLedger(place).find((x) => x.会话号 === 'late-session')!
    expect(entry.时间).toBe(at.toISOString())
    expect(entry.员工).toBe(clone.id)
  })

  it('A16 关停后补扫不会把分身审核会话派出的子代理多算成一次「另起命令行」', async () => {
    const { place, w } = ownerAndClones()
    const clone = open(place)
    noteSession(place, {
      员工: clone.id,
      文件夹: clone.dir,
      大脑: 'codex',
      会话号: 'parent-cli',
      来路: '另起命令行'
    }, NOW)
    rememberCloneSessionByIdentity(place, clone.identity, 'codex', 'child-cli', '另起命令行', undefined, true)
    closeClone(place, clone)
    fs.rmSync(clone.dir, { recursive: true, force: true })
    await scan(w)
    const day = readDayFile(place, beijingDay(NOW))
    expect(day?.另起命令行.认下).toBe(1)
    expect(readLedger(place).find((x) => x.会话号 === 'child-cli')?.子代理).toBe(true)
  })

  it('A17 升级保留旧版 Codex 已扫状态：中间层无用量、次日下级有量，仍认回分身；重扫不重计、账本不动', () => {
    const { place, owner } = ownerAndClones()
    const clone = open(place)
    rememberCloneSessionByIdentity(place, clone.identity, 'codex', 'root', '主对话')
    noteSession(place, { 员工: '研发员工', 员工身份: owner, 名字: '研发员工', 大脑: 'claude', 会话号: 'existing-ledger', 来路: '主对话' }, NOW)
    const ledgerBefore = fs.readFileSync(ledgerFile(place))

    const state = emptyState()
    const bucket = (session: string, level: number, parent?: string) => ({
      员工: '研发员工',
      员工身份: owner,
      名字: '研发员工',
      大脑: 'codex' as const,
      会话号: session,
      来路: '主对话' as const,
      层级: level,
      ...(parent ? { 上一层: parent } : {}),
      天: {}
    })
    state.会话桶['codex:root'] = bucket('root', 1)
    state.会话桶['codex:leaf'] = bucket('leaf', 3, 'mid')
    // 旧版已扫过中间层（state.codex 里有它和上一层），但新版父子表还没这一条。
    state.codex['codex:mid'] = {
      员工: '研发员工', 员工身份: owner, 名字: '研发员工', 大脑: 'codex', 会话号: 'mid',
      来路: '主对话', 层级: 2, 上一层: 'root', 记录根目录: '', 累计: four(0),
      原始累计: { 输入: 0, 缓存读: 0, 输出: 0 }, 模型: 'gpt', 文件: [], 最近快照: [],
      已见快照: {}, 已见累计: {}
    } as CodexSession
    state.父子 = {}
    rememberCloneChains(place, state)
    const countEvidence = (): number => {
      let n = 0
      const walk = (dir: string): void => {
        let entries: fs.Dirent[] = []
        try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
        for (const e of entries) {
          if (e.isDirectory()) walk(path.join(dir, e.name))
          else if (e.isFile() && e.name.endsWith('.json')) n += 1
        }
      }
      walk(path.join(place.state, '分身', '会话'))
      return n
    }
    const evidenceFirst = countEvidence()
    rememberCloneChains(place, state)
    expect(countEvidence()).toBe(evidenceFirst)
    expect(fs.readFileSync(ledgerFile(place)).equals(ledgerBefore)).toBe(true)

    writeDay(place, '2026-12-09', {
      总计: four(25_000_000),
      员工: { [owner]: empOf('研发员工', four(25_000_000)) },
      会话小计: [
        sess({ 会话号: 'leaf', 员工身份: owner, 名字: '研发员工', 来路: '主对话', 层级: 3, 上一层: 'mid', 总量: 25_000_000 })
      ]
    })
    const parts = readEmployee(place, owner, '2026-12-09', new Date('2026-12-09T08:00:00+08:00'), '2026-12-09').分身!
    expect(parts.map((x) => [x.名字, x.总量])).toEqual([
      ['本人', 0],
      ['研发员工 · 2', 25_000_000]
    ])
    expect(readDay(place, '2026-12-09', new Date('2026-12-09T08:00:00+08:00')).员工[0]!.总量).toBe(25_000_000)
  })

  it('A18 旧版答题记下的分身会话号留在对话归档：关停升级后仍认回分身，不改账本', async () => {
    const { place, owner } = ownerAndClones()
    const clone = open(place)
    const logDir = path.join(clone.dir, '对话')
    fs.mkdirSync(logDir, { recursive: true })
    fs.writeFileSync(path.join(logDir, '0001.jsonl'), JSON.stringify({
      序号: 1,
      时间: NOW.toISOString(),
      类: '员工',
      内容: '选一个',
      选择: [{ 标题: '选哪个', 选项: [] }],
      会话: 'archive-choice'
    }) + '\n')
    const ledgerBefore = fs.existsSync(ledgerFile(place)) ? fs.readFileSync(ledgerFile(place)) : undefined
    await rememberCloneArchive(place, clone)
    closeClone(place, clone)
    fs.rmSync(clone.dir, { recursive: true, force: true })
    if (ledgerBefore) expect(fs.readFileSync(ledgerFile(place)).equals(ledgerBefore)).toBe(true)

    writeDay(place, '2026-12-09', {
      总计: four(40_000_000),
      员工: { [owner]: empOf('研发员工', four(40_000_000)) },
      会话小计: [
        sess({ 会话号: 'archive-choice', 员工身份: owner, 名字: '研发员工', 来路: '主对话', 大脑: 'codex', 总量: 40_000_000 })
      ]
    })
    const parts = readEmployee(place, owner, '2026-12-09', new Date('2026-12-09T08:00:00+08:00'), '2026-12-09').分身!
    expect(parts.map((x) => [x.名字, x.总量])).toEqual([
      ['本人', 0],
      ['研发员工 · 2', 40_000_000]
    ])
    expect(readDay(place, '2026-12-09', new Date('2026-12-09T08:00:00+08:00')).员工[0]!.总量).toBe(40_000_000)
  })
})

afterEach(() => {
  vi.useRealTimers()
})

function snapshot(root: string): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.isFile()) {
        try { out.set(p, fs.readFileSync(p, 'utf8')) } catch { /* 旁边进程刚清掉，不算视图写的 */ }
      }
    }
  }
  walk(root)
  return out
}

function sameSnapshot(a: Map<string, string>, b: Map<string, string>): void {
  expect([...b.keys()].sort()).toEqual([...a.keys()].sort())
  for (const [k, v] of a) expect(b.get(k), k).toEqual(v)
}
describe('返工：历史证据只读、删除只碰本人（#77）', () => {
  it('A19 只知会话号的旧归档只用来读明细：不追加旧子代理进已有会话账，重复扫账本字节一致', async () => {
    const { place, owner, w } = ownerAndClones()
    const clone = open(place)
    fs.mkdirSync(path.join(clone.dir, '对话'), { recursive: true })
    fs.writeFileSync(path.join(clone.dir, '对话', '0001.jsonl'), JSON.stringify({
      序号: 1,
      时间: NOW.toISOString(),
      类: '员工',
      内容: '选一个',
      选择: [{ 标题: '选哪个', 选项: [] }],
      会话: 'archived-main'
    }) + '\n')
    await rememberCloneArchive(place, clone)
    closeClone(place, clone)
    fs.rmSync(clone.dir, { recursive: true, force: true })

    noteSession(place, { 员工: '研发员工', 员工身份: owner, 名字: '研发员工', 大脑: 'claude', 会话号: 'existing-ledger', 来路: '主对话' }, NOW)
    const ledgerBefore = fs.readFileSync(ledgerFile(place))

    const state = emptyState()
    const bucket = (session: string, parent?: string) => ({
      员工: '研发员工',
      员工身份: owner,
      名字: '研发员工',
      大脑: 'codex' as const,
      会话号: session,
      来路: '主对话' as const,
      层级: parent ? 3 : 1,
      ...(parent ? { 上一层: parent } : {}),
      天: {}
    })
    state.会话桶['codex:archived-main'] = bucket('archived-main')
    state.会话桶['codex:child-1'] = bucket('child-1', 'archived-main')
    saveState(place, state)

    await scan(w)
    await scan(w)
    expect(fs.readFileSync(ledgerFile(place)).equals(ledgerBefore)).toBe(true)

    writeDay(place, '2026-12-09', {
      总计: four(100_000_000),
      员工: { [owner]: empOf('研发员工', four(100_000_000)) },
      会话小计: [
        sess({ 会话号: 'archived-main', 员工身份: owner, 名字: '研发员工', 来路: '主对话', 大脑: 'codex', 总量: 40_000_000 }),
        sess({ 会话号: 'child-1', 员工身份: owner, 名字: '研发员工', 来路: '主对话', 大脑: 'codex', 层级: 3, 上一层: 'archived-main', 总量: 60_000_000 })
      ]
    })
    const parts = readEmployee(place, owner, '2026-12-09', new Date('2026-12-09T08:00:00+08:00'), '2026-12-09').分身!
    expect(parts.map((x) => [x.名字, x.总量])).toEqual([
      ['本人', 0],
      ['研发员工 · 2', 100_000_000]
    ])
    expect(readDay(place, '2026-12-09', new Date('2026-12-09T08:00:00+08:00')).员工[0]!.总量).toBe(100_000_000)

    noteSession(place, { 员工: clone.id, 员工身份: clone.identity, 名字: '研发员工 · 2', 大脑: 'codex', 会话号: 'new-normal', 来路: '主对话' }, NOW)
    expect(readLedger(place).some((x) => x.会话号 === 'new-normal')).toBe(true)
    expect(fs.readFileSync(ledgerFile(place)).length).toBeGreaterThan(ledgerBefore.length)
  })

  it('A20 删除员工只读该员工的分身归档，不碰无关员工；有分身主人的旧归属仍保下', async () => {
    const place = tempPlace()
    const aDir = writeEmployee(place.root, '甲', goodConfig({ 名字: '甲' }), '我是甲。')
    const bDir = writeEmployee(place.root, '乙', goodConfig({ 名字: '乙' }), '我是乙。')
    acceptGuard(place, '甲')
    const closedClone = (ownerDir: string, uuid: string, number: number) => {
      const dir = path.join(ownerDir, '分身', uuid)
      fs.mkdirSync(path.join(dir, '对话'), { recursive: true })
      fs.writeFileSync(path.join(dir, '分身.md'), `# 本人 · ${number}\n\n开出时间：2026-12-07T08:00:00.000Z\n`)
      fs.writeFileSync(path.join(dir, '对话', '0001.jsonl'), JSON.stringify({
        序号: 1, 时间: NOW.toISOString(), 类: '员工', 内容: '选一个', 选择: [{ 标题: '选哪个', 选项: [] }], 会话: 'old-answer'
      }) + '\n')
      return dir
    }
    const aClone = closedClone(aDir, 'a1111111-2222-4333-8444-555555555555', 2)
    closedClone(bDir, 'b1111111-2222-4333-8444-555555555555', 2)
    const aIdentity = employeeIdentity(aClone)
    const mutableFs = fs as unknown as { readFileSync: (...args: any[]) => any }
    const originalRead = mutableFs.readFileSync
    const readPaths: string[] = []
    mutableFs.readFileSync = (...args: any[]) => {
      readPaths.push(String(args[0]))
      return originalRead(...args)
    }
    const trash = tempRoot()
    const fake = fakeEnv()
    const relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, fake.env), () => undefined, {
      trash: async (d: string) => {
        fs.mkdirSync(trash, { recursive: true })
        fs.renameSync(d, path.join(trash, path.basename(d)))
      }
    })
    try {
      await relay.remove('甲')
    } finally {
      relay.shutdown()
      mutableFs.readFileSync = originalRead
    }
    const bReal = fs.realpathSync(path.join(place.root, '员工', '乙'))
    const bReads = readPaths.filter((file) => file.startsWith(bReal))
    expect(bReads).toEqual([])
    expect(fs.existsSync(aDir)).toBe(false)

    writeDay(place, '2026-12-09', {
      总计: four(6_000_000),
      员工: { [aIdentity]: empOf('.clone-old', four(6_000_000)) }
    })
    const day = readDay(place, '2026-12-09', new Date('2026-12-09T08:00:00+08:00'))
    expect(day.员工.map((x) => [x.名字, x.总量])).toEqual([['甲', 6_000_000]])
  })
})

describe('返工：旧归档跨日明细（#77）', () => {
  it('A21 旧归档只认得主会话时，次日更深一层子代理仍能认回分身；只读不补账', () => {
    const { place, owner } = ownerAndClones()
    const clone = open(place)
    rememberCloneSessionByIdentity(place, clone.identity, undefined, 'archived-main', '主对话')
    const state = emptyState()
    const bucket = (session: string, parent?: string) => ({
      员工: '研发员工',
      员工身份: owner,
      名字: '研发员工',
      大脑: 'codex' as const,
      会话号: session,
      来路: '主对话' as const,
      层级: parent ? 2 : 1,
      ...(parent ? { 上一层: parent } : {}),
      天: {}
    })
    state.会话桶['codex:archived-main'] = bucket('archived-main')
    state.会话桶['codex:mid'] = bucket('mid', 'archived-main')
    rememberCloneChains(place, state)

    writeDay(place, '2026-12-09', {
      总计: four(25_000_000),
      员工: { [owner]: empOf('研发员工', four(25_000_000)) },
      会话小计: [
        sess({ 会话号: 'leaf', 员工身份: owner, 名字: '研发员工', 来路: '主对话', 大脑: 'codex', 层级: 3, 上一层: 'mid', 总量: 25_000_000 })
      ]
    })
    const parts = readEmployee(place, owner, '2026-12-09', new Date('2026-12-09T08:00:00+08:00'), '2026-12-09').分身!
    expect(parts.map((x) => [x.名字, x.总量])).toEqual([
      ['本人', 0],
      ['研发员工 · 2', 25_000_000]
    ])
  })
})

describe('返工：归档只读一次（#77）', () => {
  it('A22 同一份已关闭分身的对话归档，反复补扫只读一次；归属已存下就不再整份重读', async () => {
    const place = tempPlace()
    const ownerDir = writeEmployee(place.root, '研发员工', goodConfig({ 名字: '研发员工' }), '我是研发员工。')
    const cloneDir = path.join(ownerDir, '分身', 'c1111111-2222-4333-8444-555555555555')
    fs.mkdirSync(path.join(cloneDir, '对话'), { recursive: true })
    fs.writeFileSync(path.join(cloneDir, '分身.md'), '# 研发员工 · 2\n\n开出时间：2026-12-07T08:00:00.000Z\n')
    const logFile = path.join(cloneDir, '对话', '0001.jsonl')
    fs.writeFileSync(logFile, JSON.stringify({ 序号: 1, 时间: NOW.toISOString(), 类: '员工', 内容: '选一个', 选择: [{ 标题: '选哪个', 选项: [] }], 会话: 'archive-once' }) + '\n')
    const realLog = fs.realpathSync(logFile)

    const mutableFs = fs as unknown as { createReadStream: (...args: any[]) => any }
    const originalRead = mutableFs.createReadStream
    let reads = 0
    mutableFs.createReadStream = (...args: any[]) => {
      if (String(args[0]) === realLog) reads += 1
      return originalRead(...args)
    }
    try {
      await syncCloneArchives(place)
      await syncCloneArchives(place)
    } finally {
      mutableFs.createReadStream = originalRead
    }
    expect(reads).toBe(1)
  })
})

describe('返工：归档并发与失败重试（#77）', () => {
  it('A23 关停和扫库同时遇到同一份归档：只整读一次，两边都等到证据', async () => {
    const place = tempPlace()
    const ownerDir = writeEmployee(place.root, '研发员工', goodConfig({ 名字: '研发员工' }), '我是研发员工。')
    const cloneDir = path.join(ownerDir, '分身', 'd1111111-2222-4333-8444-555555555555')
    fs.mkdirSync(path.join(cloneDir, '对话'), { recursive: true })
    fs.writeFileSync(path.join(cloneDir, '分身.md'), '# 研发员工 · 2\n\n开出时间：2026-12-07T08:00:00.000Z\n')
    const logFile = path.join(cloneDir, '对话', '0001.jsonl')
    fs.writeFileSync(logFile, JSON.stringify({ 序号: 1, 时间: NOW.toISOString(), 类: '员工', 内容: '选一个', 选择: [{ 标题: '选哪个', 选项: [] }], 会话: 'archive-race' }) + '\n')
    const realLog = fs.realpathSync(logFile)
    const identity = employeeIdentity(cloneDir)
    const mutableFs = fs as unknown as { createReadStream: (...args: any[]) => any }
    const originalRead = mutableFs.createReadStream
    let reads = 0
    mutableFs.createReadStream = (...args: any[]) => {
      if (String(args[0]) === realLog) reads += 1
      return originalRead(...args)
    }
    let results: boolean[] = []
    try {
      results = await Promise.all([
        rememberCloneArchive(place, { dir: cloneDir, identity }),
        rememberCloneArchive(place, { dir: cloneDir, identity })
      ])
    } finally {
      mutableFs.createReadStream = originalRead
    }
    expect(results).toEqual([true, true])
    expect(reads).toBe(1)
  })

  it('A24 首次补读失败不标完成；恢复可读后能重试并认回分身', async () => {
    const place = tempPlace()
    const ownerDir = writeEmployee(place.root, '研发员工', goodConfig({ 名字: '研发员工' }), '我是研发员工。')
    const cloneDir = path.join(ownerDir, '分身', 'e1111111-2222-4333-8444-555555555555')
    fs.mkdirSync(path.join(cloneDir, '对话'), { recursive: true })
    fs.writeFileSync(path.join(cloneDir, '分身.md'), '# 研发员工 · 2\n\n开出时间：2026-12-07T08:00:00.000Z\n')
    const identity = employeeIdentity(cloneDir)
    const logFile = path.join(cloneDir, '对话', '0001.jsonl')
    fs.symlinkSync(path.join(cloneDir, '不存在.jsonl'), logFile)
    expect(await rememberCloneArchive(place, { dir: cloneDir, identity })).toBe(false)
    fs.rmSync(logFile, { force: true })
    fs.writeFileSync(logFile, JSON.stringify({ 序号: 1, 时间: NOW.toISOString(), 类: '员工', 内容: '选一个', 选择: [{ 标题: '选哪个', 选项: [] }], 会话: 'archive-retry' }) + '\n')
    expect(await rememberCloneArchive(place, { dir: cloneDir, identity })).toBe(true)
    syncCloneAttributions(place)

    writeDay(place, '2026-12-09', {
      总计: four(13_000_000),
      员工: { [identity]: empOf('.clone', four(13_000_000)) }
    })
    const day = readDay(place, '2026-12-09', new Date('2026-12-09T08:00:00+08:00'))
    expect(day.员工.map((x) => [x.名字, x.总量])).toEqual([['研发员工', 13_000_000]])
  })
})

describe('返工：死锁留下的锁能立刻接手（#77）', () => {
  it('A25 扫库子进程被超时杀掉留下的锁：关停不必等满一次读的时间，直接接手补读', async () => {
    const place = tempPlace()
    const ownerDir = writeEmployee(place.root, '研发员工', goodConfig({ 名字: '研发员工' }), '我是研发员工。')
    const cloneDir = path.join(ownerDir, '分身', 'f1111111-2222-4333-8444-555555555555')
    fs.mkdirSync(path.join(cloneDir, '对话'), { recursive: true })
    fs.writeFileSync(path.join(cloneDir, '分身.md'), '# 研发员工 · 2\n\n开出时间：2026-12-07T08:00:00.000Z\n')
    fs.writeFileSync(path.join(cloneDir, '对话', '0001.jsonl'), JSON.stringify({ 序号: 1, 时间: NOW.toISOString(), 类: '员工', 内容: '选一个', 选择: [{ 标题: '选哪个', 选项: [] }], 会话: 'archive-dead-lock' }) + '\n')
    const identity = employeeIdentity(cloneDir)
    const hash = crypto.createHash('sha256').update(identity).digest('hex').slice(0, 32)
    const lock = path.join(place.state, '分身', '归档', hash + '.lock')
    fs.mkdirSync(lock, { recursive: true })
    fs.writeFileSync(path.join(lock, '进程号'), '99999999')
    const started = Date.now()
    expect(await rememberCloneArchive(place, { dir: cloneDir, identity })).toBe(true)
    expect(Date.now() - started).toBeLessThan(2_000)
  })
})



describe('返工：历史证据不逐份重读（#77）', () => {
  it('A29 页面连续刷新历史没变不重读证据；新增证据后立即可见', () => {
    const place = tempPlace()
    const ownerDir = writeEmployee(place.root, '研发员工', goodConfig({ 名字: '研发员工' }), '我是研发员工。')
    const cloneDir = path.join(ownerDir, '分身', 'a5555555-6666-4777-8888-999999999999')
    fs.mkdirSync(cloneDir, { recursive: true })
    fs.writeFileSync(path.join(cloneDir, '分身.md'), '# 研发员工 · 2\n\n开出时间：2026-12-07T08:00:00.000Z\n')
    const identity = employeeIdentity(cloneDir)
    for (let i = 0; i < 5; i++) rememberCloneSessionByIdentity(place, identity, 'codex', `s${i}`, '主对话')

    const mutableFs = fs as unknown as { readFileSync: (...args: any[]) => any }
    const originalRead = mutableFs.readFileSync
    let reads = 0
    mutableFs.readFileSync = (...args: any[]) => {
      const file = String(args[0])
      if (file.includes('/分身/会话/') && file.endsWith('.json')) reads += 1
      return originalRead(...args)
    }
    try {
      readUsagePage(place, {}, { now: NOW, 名册: { 读不出: true, 名单: [] } })
      const first = reads
      expect(first).toBeGreaterThan(0)
      readUsagePage(place, {}, { now: NOW, 名册: { 读不出: true, 名单: [] } })
      readUsagePage(place, {}, { now: NOW, 名册: { 读不出: true, 名单: [] } })
      expect(reads).toBe(first)
      rememberCloneSessionByIdentity(place, identity, 'codex', 'new-one', '主对话')
      readUsagePage(place, {}, { now: NOW, 名册: { 读不出: true, 名单: [] } })
      expect(reads).toBe(first + 1)
    } finally {
      mutableFs.readFileSync = originalRead
    }
  })
})



describe('返工：大目录扫描拿到完整证据（#77）', () => {
  it('A31 超过 200 条历史时扫描读取必须当次拿到完整证据，不能返回空表', () => {
    const place = tempPlace()
    const ownerDir = writeEmployee(place.root, '研发员工', goodConfig({ 名字: '研发员工' }), '我是研发员工。')
    const cloneDir = path.join(ownerDir, '分身', 'a7777777-8888-4999-8aaa-bbbbbbbbbbbb')
    fs.mkdirSync(cloneDir, { recursive: true })
    fs.writeFileSync(path.join(cloneDir, '分身.md'), '# 研发员工 · 2\n\n开出时间：2026-12-07T08:00:00.000Z\n')
    const identity = employeeIdentity(cloneDir)
    for (let i = 0; i < 220; i++) rememberCloneSessionByIdentity(place, identity, 'codex', `bulk-scan-${i}`, '主对话')
    const got = readCloneSessionEvidence(place)
    expect(got.get(identity)?.length).toBe(220)
  })
})
