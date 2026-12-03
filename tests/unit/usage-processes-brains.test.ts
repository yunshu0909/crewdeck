import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { tempPlace, tempRoot } from './helpers'
import { readLedger, rememberBrainProcess } from '../../src/main/usage/ledger'
import { processCounts, UsageProcesses } from '../../src/main/usage/processes'

const STARTED = '2026-12-02T11:00:00+08:00'

interface World {
  place: { root: string; state: string }
  home: string
  env: NodeJS.ProcessEnv
}

function world(): World {
  const home = tempRoot()
  return {
    place: tempPlace(),
    home,
    env: {
      ...process.env,
      HOME: home,
      CLAUDE_CONFIG_DIR: path.join(home, 'claude'),
      CODEX_HOME: path.join(home, 'codex')
    }
  }
}

const nowAt = (iso: string) => () => new Date(iso)

function rowsOf(...items: Array<[number, number, string]>): Array<{ pid: number; ppid: number; group: number; started: string; command: string }> {
  return items.map(([pid, ppid, command]) => ({ pid, ppid, group: pid, started: STARTED, command }))
}

function processLedgerFile(w: World): string {
  return path.join(w.place.state, '用量', '进程账.jsonl')
}

function processLedgerLines(w: World): Array<Record<string, unknown>> {
  let text = ''
  try {
    text = fs.readFileSync(processLedgerFile(w), 'utf8')
  } catch {
    return []
  }
  return text.split('\n').filter((x) => x.trim()).map((x) => JSON.parse(x) as Record<string, unknown>)
}

function writeCodexSession(w: World, id: string): string {
  const file = path.join(w.env.CODEX_HOME!, 'sessions', '2026', '12', '02', `rollout-2026-12-02T11-00-00-${id}.jsonl`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ type: 'session_meta', payload: { id } }) + '\n')
  return file
}

afterEach(() => {
  vi.useRealTimers()
})

describe('进程账只记认得出的大脑命令行', () => {
  it('员工另起的普通 node、bun 小程序不进进程账、不计「没认出」', async () => {
    const w = world()
    rememberBrainProcess(w.place, { 员工: 'emp1', 员工身份: 'id-甲', 名字: '甲', 大脑: 'claude', 进程号: 100, 启动: STARTED }, new Date('2026-12-02T11:00:01+08:00'))
    const rows = rowsOf([100, 1, 'claude'], [200, 100, 'node'], [300, 200, 'node'], [400, 100, 'bun'])
    const lsof = vi.fn(() => '')
    let clock = new Date('2026-12-02T11:00:02+08:00')
    const proc = new UsageProcesses({ place: w.place, now: () => clock, env: w.env, home: w.home, snapshot: () => rows, lsof })
    const first = await proc.poll()
    expect(first.认下).toBe(0)
    expect(first.没认出).toBe(0)
    expect(processLedgerLines(w)).toEqual([])
    expect(lsof).toHaveBeenCalledTimes(1)
    clock = new Date('2026-12-02T11:00:08+08:00')
    const second = await proc.poll()
    expect(second.没认出).toBe(0)
    expect(processLedgerLines(w)).toEqual([])
  })

  it('node 下起的 Codex 会话照旧认得下，记一条「认下」，用量不走样', async () => {
    const w = world()
    rememberBrainProcess(w.place, { 员工: 'emp1', 员工身份: 'id-甲', 名字: '甲', 大脑: 'claude', 进程号: 100, 启动: STARTED }, new Date('2026-12-02T11:00:01+08:00'))
    const rows = rowsOf([100, 1, 'claude'], [200, 100, 'node'])
    const codexId = '12121212-1212-1212-1212-121212121212'
    const file = writeCodexSession(w, codexId)
    let clock = new Date('2026-12-02T11:00:02+08:00')
    const lsof = vi.fn(() => `p200\nn${file}\n`)
    const proc = new UsageProcesses({ place: w.place, now: () => clock, env: w.env, home: w.home, snapshot: () => rows, lsof })
    const result = await proc.poll()
    expect(result.认下).toBe(1)
    expect(result.没认出).toBe(0)
    const lines = processLedgerLines(w)
    expect(lines).toHaveLength(1)
    expect(lines[0]!.程序).toBe('node')
    expect(lines[0]!.认下).toBe(true)
    expect(lines[0]!.大脑).toBe('codex')
    expect(lines[0]!.会话号).toBe(codexId)
    expect(readLedger(w.place).some((x) => x.会话号 === codexId && x.大脑 === 'codex' && x.来路 === '另起命令行' && x.员工 === 'emp1')).toBe(true)
    expect(processCounts(w.place)).toEqual({ '2026-12-02': { 认下: 1, 没认出: 0 } })
    // 认下之后不再查、也不再补账
    clock = new Date('2026-12-02T11:00:08+08:00')
    await proc.poll()
    expect(lsof).toHaveBeenCalledTimes(1)
    expect(processLedgerLines(w)).toHaveLength(1)
  })

  it('找得到大脑会话目录却认不出会话号：只记一条「没认出」，不重复', async () => {
    const w = world()
    rememberBrainProcess(w.place, { 员工: 'emp1', 员工身份: 'id-甲', 名字: '甲', 大脑: 'claude', 进程号: 100, 启动: STARTED }, new Date('2026-12-02T11:00:01+08:00'))
    const rows = rowsOf([100, 1, 'claude'], [200, 100, 'node'])
    // 会话目录里、但不是能认出会话号的 .jsonl（比如 Codex 的状态文件）
    const file = path.join(w.env.CODEX_HOME!, 'sessions', '2026', '12', '02', 'state.json')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '{}\n')
    let clock = new Date('2026-12-02T11:00:02+08:00')
    const lsof = vi.fn(() => `p200\nn${file}\n`)
    const proc = new UsageProcesses({ place: w.place, now: () => clock, env: w.env, home: w.home, snapshot: () => rows, lsof })
    const first = await proc.poll()
    expect(first.认下).toBe(0)
    expect(first.没认出).toBe(1)
    const lines = processLedgerLines(w)
    expect(lines).toHaveLength(1)
    expect(lines[0]!.程序).toBe('node')
    expect(lines[0]!.认下).toBe(false)
    expect(lines[0]!.疑似).toBe(true)
    expect(processCounts(w.place)).toEqual({ '2026-12-02': { 认下: 0, 没认出: 1 } })
    clock = new Date('2026-12-02T11:00:08+08:00')
    const second = await proc.poll()
    expect(second.没认出).toBe(1)
    expect(processLedgerLines(w)).toHaveLength(1)
  })

  it('已经记下的旧账行一字不动，新的普通 node 不往里追加', async () => {
    const w = world()
    fs.mkdirSync(path.dirname(processLedgerFile(w)), { recursive: true })
    const old = JSON.stringify({
      时间: '2026-12-02T10:00:00.000Z', 员工: 'emp1', 员工身份: 'id-甲', 名字: '甲',
      程序: 'node', 进程号: 999, 启动时刻: STARTED, 最后看到: '2026-12-02T10:00:00.000Z', 认下: false
    }) + '\n'
    fs.writeFileSync(processLedgerFile(w), old)
    rememberBrainProcess(w.place, { 员工: 'emp1', 员工身份: 'id-甲', 名字: '甲', 大脑: 'claude', 进程号: 100, 启动: STARTED }, new Date('2026-12-02T11:00:01+08:00'))
    const rows = rowsOf([100, 1, 'claude'], [200, 100, 'node'])
    const proc = new UsageProcesses({
      place: w.place, now: nowAt('2026-12-02T11:00:02+08:00'), env: w.env, home: w.home,
      snapshot: () => rows, lsof: () => ''
    })
    const result = await proc.poll()
    expect(result.没认出).toBe(0)
    expect(fs.readFileSync(processLedgerFile(w), 'utf8')).toBe(old)
  })

  it('工作目录、程序库、只读打开的文件都不算大脑凭据（意见 1、3）', async () => {
    const w = world()
    rememberBrainProcess(w.place, { 员工: 'emp1', 员工身份: 'id-甲', 名字: '甲', 大脑: 'claude', 进程号: 100, 启动: STARTED }, new Date('2026-12-02T11:00:01+08:00'))
    const rows = rowsOf([100, 1, 'claude'], [200, 100, 'node'])
    const codexId = '34343434-3434-3434-3434-343434343434'
    const codexFile = writeCodexSession(w, codexId)
    const sessionDir = path.join(w.env.CODEX_HOME!, 'sessions', '2026', '12', '02')
    const libs = Array.from({ length: 40 }, (_, i) => `ftxt\na \nn/usr/lib/lib${i}.dylib`).join('\n')
    // 和真 lsof 一样的输出：cwd 在会话目录、程序库一堆、会话日志是只读打开的
    const output = `p200\nfcwd\na \nn${sessionDir}\n${libs}\nf10\nar\nn${codexFile}\n`
    const real = fs.realpathSync.native
    let calls = 0
    fs.realpathSync.native = ((...args: Parameters<typeof real>) => {
      calls += 1
      return real(...args)
    }) as typeof real
    try {
      const proc = new UsageProcesses({
        place: w.place, now: nowAt('2026-12-02T11:00:02+08:00'), env: w.env, home: w.home,
        snapshot: () => rows, lsof: () => output
      })
      const result = await proc.poll()
      expect(result.认下).toBe(0)
      expect(result.没认出).toBe(0)
      expect(processLedgerLines(w)).toEqual([])
      // 每轮只解析一次会话根、每个候选文件只解析一次：不会跟着路径条数线性涨
      expect(calls).toBeLessThan(20)
    } finally {
      fs.realpathSync.native = real
    }
  })

  it('写打开的 Codex 会话文件照旧认下（意见 1 的正面）', async () => {
    const w = world()
    rememberBrainProcess(w.place, { 员工: 'emp1', 员工身份: 'id-甲', 名字: '甲', 大脑: 'claude', 进程号: 100, 启动: STARTED }, new Date('2026-12-02T11:00:01+08:00'))
    const rows = rowsOf([100, 1, 'claude'], [200, 100, 'node'])
    const codexId = '45454545-4545-4545-4545-454545454545'
    const codexFile = writeCodexSession(w, codexId)
    const proc = new UsageProcesses({
      place: w.place, now: nowAt('2026-12-02T11:00:02+08:00'), env: w.env, home: w.home,
      snapshot: () => rows,
      lsof: () => `p200\nfcwd\na \nn${path.dirname(codexFile)}\nf11\naw\nn${codexFile}\n`
    })
    const result = await proc.poll()
    expect(result.认下).toBe(1)
    expect(processLedgerLines(w)).toHaveLength(1)
    expect(readLedger(w.place).some((x) => x.会话号 === codexId && x.员工 === 'emp1')).toBe(true)
  })

  it('claude 进程查不到会话号也记一条「没认出」，之后查到再认下（意见 2）', async () => {
    const w = world()
    rememberBrainProcess(w.place, { 员工: 'emp1', 员工身份: 'id-甲', 名字: '甲', 大脑: 'claude', 进程号: 100, 启动: STARTED }, new Date('2026-12-02T11:00:01+08:00'))
    const rows = rowsOf([100, 1, 'claude'], [200, 100, 'claude'])
    let clock = new Date('2026-12-02T11:00:02+08:00')
    const lsof = vi.fn(() => '')
    const proc = new UsageProcesses({ place: w.place, now: () => clock, env: w.env, home: w.home, snapshot: () => rows, lsof })
    const first = await proc.poll()
    expect(first.认下).toBe(0)
    expect(first.没认出).toBe(1)
    expect(lsof).not.toHaveBeenCalled()
    expect(processLedgerLines(w)).toHaveLength(1)
    expect(processLedgerLines(w)[0]!.程序).toBe('claude')
    expect(processLedgerLines(w)[0]!.认下).toBe(false)
    clock = new Date('2026-12-02T11:00:08+08:00')
    expect((await proc.poll()).没认出).toBe(1)
    expect(processLedgerLines(w)).toHaveLength(1)
    // 会话文件晚到：下一轮重新查到就认下，之前的「没认出」被同一进程的最后一行盖掉
    fs.mkdirSync(path.join(w.env.CLAUDE_CONFIG_DIR!, 'sessions'), { recursive: true })
    fs.writeFileSync(path.join(w.env.CLAUDE_CONFIG_DIR!, 'sessions', '200.json'), JSON.stringify({ sessionId: 'sess-late' }))
    clock = new Date('2026-12-02T11:00:14+08:00')
    const later = await proc.poll()
    expect(later.认下).toBe(1)
    expect(later.没认出).toBe(0)
    expect(readLedger(w.place).some((x) => x.会话号 === 'sess-late' && x.来路 === '另起命令行')).toBe(true)
    expect(processCounts(w.place)).toEqual({ '2026-12-02': { 认下: 1, 没认出: 0 } })
  })

  it('node 下起的 DeepSeek Harness 锁文件照旧认下', async () => {
    const w = world()
    rememberBrainProcess(w.place, { 员工: 'emp1', 员工身份: 'id-甲', 名字: '甲', 大脑: 'claude', 进程号: 100, 启动: STARTED }, new Date('2026-12-02T11:00:01+08:00'))
    const rows = rowsOf([100, 1, 'claude'], [200, 100, 'node'])
    const lock = path.join(w.place.state, 'dsh', 'home', 'sessions', 'sess-dsh', 'session.lock')
    fs.mkdirSync(path.dirname(lock), { recursive: true })
    fs.writeFileSync(lock, '')
    const proc = new UsageProcesses({
      place: w.place, now: nowAt('2026-12-02T11:00:02+08:00'), env: w.env, home: w.home,
      snapshot: () => rows, lsof: () => `p200\nf9\nau\nn${lock}\n`
    })
    const result = await proc.poll()
    expect(result.认下).toBe(1)
    expect(processLedgerLines(w)).toHaveLength(1)
    expect(processLedgerLines(w)[0]!.大脑).toBe('dsh')
    expect(processLedgerLines(w)[0]!.会话号).toBe('sess-dsh')
    expect(readLedger(w.place).some((x) => x.会话号 === 'sess-dsh' && x.来路 === '另起命令行')).toBe(true)
  })

  it('CODEX_HOME 下 sessions 子目录自己是指向别处的链接也照旧认下（复查意见 6）', async () => {
    const w = world()
    rememberBrainProcess(w.place, { 员工: 'emp1', 员工身份: 'id-甲', 名字: '甲', 大脑: 'claude', 进程号: 100, 启动: STARTED }, new Date('2026-12-02T11:00:01+08:00'))
    const rows = rowsOf([100, 1, 'claude'], [200, 100, 'node'])
    const realSessions = path.join(w.home, 'codex-sessions-elsewhere')
    const codexId = '56565656-5656-5656-5656-565656565656'
    const file = path.join(realSessions, '2026', '12', '02', `rollout-2026-12-02T11-00-00-${codexId}.jsonl`)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ type: 'session_meta', payload: { id: codexId } }) + '\n')
    fs.mkdirSync(w.env.CODEX_HOME!, { recursive: true })
    fs.symlinkSync(realSessions, path.join(w.env.CODEX_HOME!, 'sessions'), 'dir')
    const proc = new UsageProcesses({
      place: w.place, now: nowAt('2026-12-02T11:00:02+08:00'), env: w.env, home: w.home,
      snapshot: () => rows, lsof: () => `p200\nf11\naw\nn${file}\n`
    })
    const result = await proc.poll()
    expect(result.认下).toBe(1)
    expect(processLedgerLines(w)).toHaveLength(1)
    expect(processLedgerLines(w)[0]!.会话号).toBe(codexId)
    expect(readLedger(w.place).some((x) => x.会话号 === codexId && x.来路 === '另起命令行')).toBe(true)
  })
})
