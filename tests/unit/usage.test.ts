import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { tempPlace, tempRoot, writeEmployee, goodConfig } from './helpers'
import { employeeIdentity } from '../../src/main/brains/current'
import { beijingDay, buildDayFile, dayStatusFor, emptyState, finalizeDay, readDayFile, settingsFile } from '../../src/main/usage/day'
import { noteSession, readLedger, rememberBrainProcess, readBrainProcesses } from '../../src/main/usage/ledger'
import { scanUsage } from '../../src/main/usage/scan'

import { UsageProcesses } from '../../src/main/usage/processes'
import { createUsageStatistics } from '../../src/main/usage'
import { loadSelfCheck, recordProcessCheck, recordScan } from '../../src/main/usage/selfcheck'
import { readNewLines } from '../../src/main/usage/dedupe'
import { contribute } from '../../src/main/usage/day'
import type { UsageState } from '../../src/main/usage/types'

const HOUR = 60 * 60 * 1000

interface World {
  place: { root: string; state: string }
  home: string
  env: NodeJS.ProcessEnv
}

function world(): World {
  const place = tempPlace()
  const home = tempRoot()
  fs.mkdirSync(path.join(place.state, '用量'), { recursive: true })
  fs.writeFileSync(settingsFile(place), JSON.stringify({ 起算时刻: '2026-12-02T10:00:00+08:00', 时区: 'Asia/Shanghai', 算法版本: 1 }))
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

const nowAt = (iso: string) => () => new Date(iso)

function write(file: string, text: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
  return file
}

function append(file: string, text: string): void {
  fs.appendFileSync(file, text)
}

function lines(items: unknown[]): string {
  return items.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join('\n') + '\n'
}

function note(
  w: World,
  brain: 'claude' | 'codex' | 'dsh',
  session: string,
  opts: { route?: '主对话' | '后台帮手' | '另起命令行'; name?: string; identity?: string; employee?: string; at?: string } = {}
): void {
  noteSession(w.place, {
    员工: opts.employee ?? 'emp1',
    ...(opts.identity ? { 员工身份: opts.identity } : { 员工身份: 'id-甲' }),
    名字: opts.name ?? '甲',
    大脑: brain,
    会话号: session,
    来路: opts.route ?? '主对话'
  }, new Date(opts.at ?? '2026-12-02T10:00:00+08:00'))
}

function claudeLine(iso: string, id: string, usage: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number }, model = 'claude-opus-5'): string {
  return JSON.stringify({
    type: 'assistant',
    timestamp: iso,
    sessionId: 'ignored',
    message: {
      id,
      model,
      usage: {
        input_tokens: usage.input ?? 0,
        output_tokens: usage.output ?? 0,
        cache_read_input_tokens: usage.cacheRead ?? 0,
        cache_creation_input_tokens: usage.cacheWrite ?? 0
      }
    }
  })
}

function claudeFile(w: World, session: string, name = `${session}.jsonl`): string {
  return path.join(w.env.CLAUDE_CONFIG_DIR!, 'projects', 'proj', name)
}

async function scan(w: World, iso: string, extra: Partial<Parameters<typeof scanUsage>[0]> = {}) {
  return scanUsage({ place: w.place, home: w.home, env: w.env, now: nowAt(iso), ...extra })
}

function day(w: World, date: string) {
  return readDayFile(w.place, date)
}

function total(w: World, date: string): number {
  const d = day(w, date)
  return d ? d.总计.输入 + d.总计.缓存读 + d.总计.缓存写 + d.总计.输出 : 0
}

function codexLine(session: string, iso: string, input: number, cached: number, output: number, model = 'gpt-6.2'): string {
  return lines([
    {
      timestamp: iso,
      type: 'session_meta',
      payload: { id: session, timestamp: iso }
    },
    {
      timestamp: iso,
      type: 'turn_context',
      payload: { model, cwd: '/tmp/proj' }
    },
    {
      timestamp: iso,
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: {
            input_tokens: input,
            cached_input_tokens: cached,
            output_tokens: output,
            total_tokens: input + output
          }
        }
      }
    }
  ])
}

function codexFile(w: World, id: string, name?: string): string {
  return path.join(w.env.CODEX_HOME!, 'sessions', '2026', '12', '02', name ?? `rollout-2026-12-02T10-00-00-${id}.jsonl`)
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('Claude 解析与去重', () => {
  it('主会话和任意深度子代理只算一次，老板自己的会话不算', async () => {
    const w = world()
    note(w, 'claude', 'sess-a')
    const main = claudeFile(w, 'sess-a')
    write(main, lines([
      claudeLine('2026-12-02T11:00:00+08:00', 'm1', { input: 10, output: 5 }),
      claudeLine('2026-12-02T11:01:00+08:00', 'm2', { input: 20, cacheRead: 3 })
    ]))
    write(path.join(w.env.CLAUDE_CONFIG_DIR!, 'projects', 'proj', 'sess-a', 'subagents', 'agent-1.jsonl'),
      lines([claudeLine('2026-12-02T11:00:01+08:00', 'm1', { input: 10, output: 5 })]))
    write(path.join(w.env.CLAUDE_CONFIG_DIR!, 'projects', 'proj', 'sess-a', 'subagents', 'workflows', 'w1', 'agent-2.jsonl'),
      lines([claudeLine('2026-12-02T11:02:00+08:00', 'm3', { input: 7 })]))
    // 老板自己的 Claude 会话：没有会话账，不能进统计
    write(path.join(w.env.CLAUDE_CONFIG_DIR!, 'projects', 'proj', 'boss.jsonl'),
      lines([claudeLine('2026-12-02T11:03:00+08:00', 'boss-1', { input: 999 })]))
    // 同目录的 .key 存在，但永远不打开
    write(path.join(w.env.CLAUDE_CONFIG_DIR!, 'sessions', '999.key'), 'never-read')

    const result = await scan(w, '2026-12-02T12:00:00+08:00')
    expect(result.错误).toEqual([])
    const d = day(w, '2026-12-02')!
    expect(d.总计.输入).toBe(37)
    expect(d.总计.输出).toBe(5)
    expect(d.总计.缓存读).toBe(3)
    expect(d.会话小计.length).toBeGreaterThanOrEqual(2)
    const top = d.会话小计.find((x) => x.会话号 === 'sess-a')!
    expect(top.层级).toBe(1)
    expect(d.会话小计.some((x) => x.层级 === 2 && x.上一层 === 'sess-a')).toBe(true)
    expect(d.员工['id-甲']!.名字).toBe('甲')
  })

  it('同一 message.id 跨零点只留最终快照，两天合计不重复', async () => {
    const w = world()
    note(w, 'claude', 'sess-mid')
    const file = claudeFile(w, 'sess-mid')
    write(file, lines([claudeLine('2026-12-02T23:59:58+08:00', 'm1', { input: 8 })]))
    await scan(w, '2026-12-02T23:59:59+08:00')
    expect(total(w, '2026-12-02')).toBe(8)
    append(file, lines([claudeLine('2026-12-03T00:00:02+08:00', 'm1', { input: 16 })]))
    await scan(w, '2026-12-03T01:30:00+08:00')
    expect(total(w, '2026-12-02')).toBe(0)
    expect(total(w, '2026-12-03')).toBe(16)
    expect(day(w, '2026-12-03')!.会话小计).toHaveLength(1)
  })

  it('起算时刻之前的记录不计；装新版前就在用的会话只算之后的', async () => {
    const w = world()
    note(w, 'claude', 'sess-old')
    const file = claudeFile(w, 'sess-old')
    write(file, lines([
      claudeLine('2026-12-02T09:00:00+08:00', 'old', { input: 100 }),
      claudeLine('2026-12-02T10:30:00+08:00', 'new', { input: 4 })
    ]))
    await scan(w, '2026-12-02T11:00:00+08:00')
    expect(total(w, '2026-12-02')).toBe(4)
  })

  it('文件被删会话小计保留；文件变短重读不重复；读错不定稿', async () => {
    const w = world()
    note(w, 'claude', 'sess-keep')
    const file = claudeFile(w, 'sess-keep')
    write(file, lines([
      claudeLine('2026-12-02T10:10:00+08:00', 'k1', { input: 5 }),
      claudeLine('2026-12-02T10:11:00+08:00', 'k2', { input: 6 })
    ]))
    await scan(w, '2026-12-02T10:12:00+08:00')
    expect(total(w, '2026-12-02')).toBe(11)

    // 文件变短：从头重读，已计的 k1 不重复；k2 丢在文件外也不补扣
    write(file, lines([claudeLine('2026-12-02T10:10:00+08:00', 'k1', { input: 5 })]))
    await scan(w, '2026-12-02T10:13:00+08:00')
    expect(total(w, '2026-12-02')).toBe(11)

    fs.rmSync(file)
    await scan(w, '2026-12-03T01:30:00+08:00')
    expect(total(w, '2026-12-02')).toBe(11)
    expect(day(w, '2026-12-02')!.状态).toBe('按最后一次快照存档')
  })

  it('同一大小原地换文件会从头读，但已计的不重复', async () => {
    const w = world()
    note(w, 'claude', 'sess-swap')
    const file = claudeFile(w, 'sess-swap')
    write(file, lines([
      claudeLine('2026-12-02T10:10:00+08:00', 'k1', { input: 5 }),
      claudeLine('2026-12-02T10:11:00+08:00', 'k2', { input: 6 })
    ]))
    await scan(w, '2026-12-02T10:12:00+08:00')
    expect(total(w, '2026-12-02')).toBe(11)
    write(file, lines([
      claudeLine('2026-12-02T10:10:00+08:00', 'k1', { input: 5 }),
      claudeLine('2026-12-02T10:11:00+08:00', 'k3', { input: 7 })
    ]))
    fs.utimesSync(file, new Date(), new Date(Date.now() + 1000))
    await scan(w, '2026-12-02T10:13:00+08:00')
    expect(total(w, '2026-12-02')).toBe(18)
    await scan(w, '2026-12-02T10:14:00+08:00')
    expect(total(w, '2026-12-02')).toBe(18)
  })

  it('读错时不定稿，恢复后下一次再定稿', async () => {
    const w = world()
    note(w, 'claude', 'sess-bad')
    const file = claudeFile(w, 'sess-bad')
    write(file, lines([claudeLine('2026-12-02T10:10:00+08:00', 'b1', { input: 9 })]))
    await scan(w, '2026-12-02T10:11:00+08:00')
    expect(day(w, '2026-12-02')!.状态).toBe('未定稿')
    append(file, lines([claudeLine('2026-12-02T10:12:00+08:00', 'b2', { input: 1 }), claudeLine('2026-12-02T10:13:00+08:00', 'b3', { input: 1 })]))
    fs.chmodSync(file, 0o000)
    const bad = await scan(w, '2026-12-03T01:30:00+08:00')
    expect(bad.错误.length).toBeGreaterThan(0)
    expect(day(w, '2026-12-02')!.状态).toBe('未定稿')
    fs.chmodSync(file, 0o600)
    await scan(w, '2026-12-03T01:31:00+08:00')
    expect(day(w, '2026-12-02')!.状态).toBe('完整')
  })
})

describe('Codex 累计、fork 与续写', () => {
  it('先求累计差再切天，输入不含缓存读', async () => {
    const w = world()
    note(w, 'codex', '11111111-1111-1111-1111-111111111111')
    write(codexFile(w, '11111111-1111-1111-1111-111111111111'),
      codexLine('11111111-1111-1111-1111-111111111111', '2026-12-02T23:59:50+08:00', 100, 20, 50) +
      codexLine('11111111-1111-1111-1111-111111111111', '2026-12-03T00:00:10+08:00', 150, 30, 60))
    await scan(w, '2026-12-02T23:59:55+08:00')
    expect(total(w, '2026-12-02')).toBe(150)
    await scan(w, '2026-12-03T00:10:00+08:00')
    expect(total(w, '2026-12-02')).toBe(150)
    const d2 = day(w, '2026-12-03')!
    expect(d2.总计.输入).toBe(40)
    expect(d2.总计.缓存读).toBe(10)
    expect(d2.总计.输出).toBe(10)
  })

  it('forked_from_id 回放前缀不重复，之后的新增照算', async () => {
    const w = world()
    const A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
    const B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
    note(w, 'codex', A)
    const parent = codexFile(w, A)
    write(parent, codexLine(A, '2026-12-02T10:00:00+08:00', 100, 10, 20))
    const childFile = codexFile(w, B)
    write(childFile, lines([
      { timestamp: '2026-12-02T10:00:05+08:00', type: 'session_meta', payload: { id: B, forked_from_id: A } },
      { timestamp: '2026-12-02T10:00:05+08:00', type: 'turn_context', payload: { model: 'gpt-6.2' } },
      { timestamp: '2026-12-02T10:00:06+08:00', type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 10, output_tokens: 20, total_tokens: 120 } } } },
      { timestamp: '2026-12-02T10:00:20+08:00', type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 150, cached_input_tokens: 20, output_tokens: 35, total_tokens: 185 } } } }
    ]))
    await scan(w, '2026-12-02T10:01:00+08:00')
    expect(total(w, '2026-12-02')).toBe(120 + 65)
    expect(day(w, '2026-12-02')!.会话小计).toHaveLength(2)
  })

  it('同名续写和归档副本不重复计', async () => {
    const w = world()
    const A = 'cccccccc-cccc-cccc-cccc-cccccccccccc'
    const B = 'dddddddd-dddd-dddd-dddd-dddddddddddd'
    note(w, 'codex', A)
    const body = codexLine(A, '2026-12-02T10:00:00+08:00', 80, 0, 20)
    write(codexFile(w, A, `rollout-2026-12-02T10-00-00-${A}_${B}.jsonl`), body)
    write(codexFile(w, A, `rollout-2026-12-02T10-00-01-${A}.jsonl`), body)
    const archived = path.join(w.env.CODEX_HOME!, 'archived_sessions', '2026', '12', '02', `rollout-2026-12-02T10-00-02-${A}.jsonl`)
    write(archived, body)
    await scan(w, '2026-12-02T10:01:00+08:00')
    expect(total(w, '2026-12-02')).toBe(100)
    expect(day(w, '2026-12-02')!.会话小计).toHaveLength(1)
  })

  it('累计值重置时另起基线，不从负数倒扣', async () => {
    const w = world()
    const A = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee'
    note(w, 'codex', A)
    write(codexFile(w, A),
      codexLine(A, '2026-12-02T10:00:00+08:00', 100, 0, 20) +
      codexLine(A, '2026-12-02T10:01:00+08:00', 10, 0, 0) +
      codexLine(A, '2026-12-02T10:02:00+08:00', 40, 0, 5))
    await scan(w, '2026-12-02T10:03:00+08:00')
    expect(total(w, '2026-12-02')).toBe(120 + 45)
  })

  it('文件被删后 Codex 会话小计保留', async () => {
    const w = world()
    const A = 'abababab-abab-abab-abab-abababababab'
    note(w, 'codex', A)
    const file = codexFile(w, A)
    write(file, codexLine(A, '2026-12-02T10:10:00+08:00', 30, 0, 10))
    await scan(w, '2026-12-02T10:11:00+08:00')
    expect(total(w, '2026-12-02')).toBe(40)
    fs.rmSync(file)
    await scan(w, '2026-12-03T01:30:00+08:00')
    expect(total(w, '2026-12-02')).toBe(40)
    expect(day(w, '2026-12-02')!.状态).toBe('按最后一次快照存档')
  })

  it('只有文件名线索时退回 5 秒窗并标估算', async () => {
    const w = world()
    const A = 'ffffffff-ffff-ffff-ffff-ffffffffffff'
    const B = '99999999-9999-9999-9999-999999999999'
    note(w, 'codex', A)
    write(codexFile(w, A), codexLine(A, '2026-12-02T10:00:00+08:00', 50, 0, 10))
    write(codexFile(w, B, `rollout-2026-12-02T10-00-01-${A}_${B}.jsonl`),
      lines([
        { timestamp: '2026-12-02T10:00:01+08:00', type: 'session_meta', payload: { id: B } },
        { timestamp: '2026-12-02T10:00:02+08:00', type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 5, cached_input_tokens: 0, output_tokens: 1, total_tokens: 6 } } } },
        { timestamp: '2026-12-02T10:00:03+08:00', type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 50, cached_input_tokens: 0, output_tokens: 10, total_tokens: 60 } } } }
      ]))
    await scan(w, '2026-12-02T10:01:00+08:00')
    // 父会话 60；子会话 5 秒窗内的回放不计，窗外没有新增
    expect(total(w, '2026-12-02')).toBe(60)
    const state = JSON.parse(fs.readFileSync(path.join(w.place.state, '用量', '状态.json'), 'utf8')) as UsageState
    expect(state.codex[`codex:${B}`]!.估算).toBe(true)
  })
})

describe('DSH 多帧、步去重与父子', () => {
  function dshFile(w: World, session: string, header: Record<string, unknown>, events: unknown[], opts: { gen?: number; root?: 'crew' | 'home' } = {}): string {
    const base = opts.root === 'home'
      ? path.join(w.home, '.dsh', 'sessions')
      : path.join(w.place.state, 'dsh', 'home', 'sessions')
    const file = path.join(base, 'cwd-enc', session, `session.v${opts.gen ?? 4}.jsonl.zstd`)
    const frames = [
      zstdCompressSync(Buffer.from(JSON.stringify({ type: 'session', id: session, createdAt: Date.parse('2026-12-02T10:00:00+08:00'), cwd: '/tmp/proj', ...header }) + '\n')),
      ...events.map((event) => zstdCompressSync(Buffer.from(JSON.stringify(event) + '\n')))
    ]
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, Buffer.concat(frames))
    return file
  }

  function usageEvent(time: string, turn: number, step: number, four: { i?: number; o?: number; r?: number; w?: number }, seq?: number): Record<string, unknown> {
    return {
      type: 'assistant/message',
      time: Date.parse(time),
      ...(seq === undefined ? {} : { seq }),
      data: { turn, step, usage: { inputTokens: four.i ?? 0, outputTokens: four.o ?? 0, cacheReadTokens: four.r ?? 0, cacheWriteTokens: four.w ?? 0 } }
    }
  }

  it('同一步中间态 2、最终 7 只记 7；多帧和末尾残帧都容忍', async () => {
    const w = world()
    note(w, 'dsh', 'dsh-1')
    const file = dshFile(w, 'dsh-1', {}, [
      { type: 'request/context', data: { model: 'deepseek-v4' } },
      usageEvent('2026-12-02T10:10:00+08:00', 1, 1, { i: 2 }),
      usageEvent('2026-12-02T10:11:00+08:00', 1, 1, { i: 7 })
    ])
    // 末尾追加一个残帧
    fs.appendFileSync(file, Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00]))
    await scan(w, '2026-12-02T10:12:00+08:00')
    expect(total(w, '2026-12-02')).toBe(7)
    expect(day(w, '2026-12-02')!.员工['id-甲']!.大脑.dsh!.模型['deepseek-v4']!['主对话']!.输入).toBe(7)
  })

  it('同目录两代日志只取最高代；两处根 Crewdeck 优先', async () => {
    const w = world()
    note(w, 'dsh', 'dsh-gen')
    dshFile(w, 'dsh-gen', {}, [usageEvent('2026-12-02T10:10:00+08:00', 1, 1, { i: 100 })], { gen: 3 })
    dshFile(w, 'dsh-gen', {}, [usageEvent('2026-12-02T10:10:00+08:00', 1, 1, { i: 9 })], { gen: 4 })
    dshFile(w, 'dsh-gen', {}, [usageEvent('2026-12-02T10:10:00+08:00', 1, 1, { i: 50 })], { gen: 4, root: 'home' })
    await scan(w, '2026-12-02T10:12:00+08:00')
    expect(total(w, '2026-12-02')).toBe(9)
  })

  it('inheritedEventCount / seq 跳过继承前缀', async () => {
    const w = world()
    note(w, 'dsh', 'dsh-inherit')
    dshFile(w, 'dsh-inherit', { inheritedEventCount: 2 }, [
      usageEvent('2026-12-02T10:10:00+08:00', 1, 1, { i: 100 }, 1),
      usageEvent('2026-12-02T10:11:00+08:00', 1, 2, { i: 200 }, 2),
      usageEvent('2026-12-02T10:12:00+08:00', 1, 3, { i: 5 }, 3)
    ])
    await scan(w, '2026-12-02T10:13:00+08:00')
    expect(total(w, '2026-12-02')).toBe(5)
  })

  it('文件被删后 DSH 会话小计保留', async () => {
    const w = world()
    note(w, 'dsh', 'dsh-keep')
    const file = dshFile(w, 'dsh-keep', {}, [usageEvent('2026-12-02T10:10:00+08:00', 1, 1, { i: 8 })])
    await scan(w, '2026-12-02T10:11:00+08:00')
    expect(total(w, '2026-12-02')).toBe(8)
    fs.rmSync(file)
    await scan(w, '2026-12-03T01:30:00+08:00')
    expect(total(w, '2026-12-02')).toBe(8)
  })

  it('parentSession 子会话归到顶层员工；老板自己的 dsh 不算', async () => {
    const w = world()
    note(w, 'dsh', 'dsh-top')
    dshFile(w, 'dsh-top', {}, [usageEvent('2026-12-02T10:10:00+08:00', 1, 1, { i: 5, o: 1 })])
    dshFile(w, 'dsh-child', { parentSession: 'dsh-top', delegationDepth: 1 }, [usageEvent('2026-12-02T10:11:00+08:00', 1, 1, { i: 3 })])
    dshFile(w, 'boss-dsh', {}, [usageEvent('2026-12-02T10:12:00+08:00', 1, 1, { i: 999 })])
    await scan(w, '2026-12-02T10:13:00+08:00')
    expect(total(w, '2026-12-02')).toBe(9)
    const d = day(w, '2026-12-02')!
    expect(d.会话小计).toHaveLength(2)
    const child = d.会话小计.find((x) => x.会话号 === 'dsh-child')!
    expect(child.上一层).toBe('dsh-top')
    expect(child.员工身份).toBe('id-甲')
  })
})

describe('会话账、补漏与设置', () => {
  it('重复写只留一行；从 会话/*.json 和台账补漏', async () => {
    const w = world()
    note(w, 'claude', 'sess-1')
    note(w, 'claude', 'sess-1')
    expect(readLedger(w.place)).toHaveLength(1)

    const dir = writeEmployee(w.place.root, '甲', goodConfig({ 名字: '甲', 主脑: 'claude' }))
    const identity = employeeIdentity(dir)
    const hash = crypto.createHash('sha256').update(fs.realpathSync(dir)).digest('hex').slice(0, 32)
    write(path.join(w.place.state, '会话', `${hash}.json`), JSON.stringify({ 脑: 'claude', 会话: 'sess-file', 身份: identity }))
    const taskUuid = '12345678-1234-1234-1234-123456789abc'
    write(path.join(dir, '活', '台账.json'), JSON.stringify({
      版本: 1,
      内部已接: 0,
      已纠正: false,
      活: [{
        编号: 1, UUID: taskUuid, 标题: '后台一件', 交代: '做', 方式: '只读', 状态: '在做',
        子轮: 0, 已交给: 0, 顺序: 0, 会话: { brain: 'codex', id: 'sess-task' }
      }]
    }))
    await scan(w, '2026-12-02T11:00:00+08:00')
    const all = readLedger(w.place)
    expect(all.map((x) => `${x.大脑}:${x.会话号}`).sort()).toEqual(['claude:sess-1', 'claude:sess-file', 'codex:sess-task'])
    expect(all.find((x) => x.会话号 === 'sess-task')!.来路).toBe('后台帮手')
    expect(all.find((x) => x.会话号 === 'sess-file')!.来路).toBe('主对话')
  })

  it('写会话账抛错不影响开会话（noteSession 包了 try/catch）', () => {
    const w = world()
    fs.rmSync(path.join(w.place.state, '用量'), { recursive: true, force: true })
    write(path.join(w.place.state, '用量'), '这里故意是个文件，建不了目录')
    const stats = createUsageStatistics({ place: w.place, now: nowAt('2026-12-02T10:00:00+08:00') })
    expect(() => stats.noteSession({ 员工: 'emp1', 员工身份: 'id-甲', 名字: '甲', 大脑: 'claude', 会话号: 'sess-x', 来路: '主对话' })).not.toThrow()
  })

  it('起算时刻只写一次；北京时间切天', async () => {
    const w = world()
    fs.rmSync(settingsFile(w.place), { force: true })
    await scan(w, '2026-12-02T10:00:00+08:00')
    const first = JSON.parse(fs.readFileSync(settingsFile(w.place), 'utf8')) as { 起算时刻: string }
    await scan(w, '2026-12-02T12:00:00+08:00')
    const second = JSON.parse(fs.readFileSync(settingsFile(w.place), 'utf8')) as { 起算时刻: string }
    expect(second.起算时刻).toBe(first.起算时刻)
    expect(day(w, '2026-12-02')!.从时刻).toBe(first.起算时刻)
    expect(beijingDay('2026-12-02T15:59:59Z')).toBe('2026-12-02')
    expect(beijingDay('2026-12-02T16:00:00Z')).toBe('2026-12-03')
  })
})

describe('进程发现（另起命令行）', () => {
  it('复用 ps 快照，只跑一条合并 lsof，不存命令行，认下后不重复查', async () => {
    const w = world()
    const started = '2026-12-02T11:00:00+08:00'
    const rows = [
      { pid: 100, ppid: 1, group: 100, started, command: 'node' },
      { pid: 200, ppid: 100, group: 100, started, command: 'node' },
      { pid: 300, ppid: 100, group: 100, started, command: 'codex' },
      { pid: 400, ppid: 1, group: 400, started, command: 'codex' },
      { pid: 500, ppid: 100, group: 100, started, command: 'claude' }
    ]
    rememberBrainProcess(w.place, { 员工: 'emp1', 员工身份: 'id-甲', 名字: '甲', 大脑: 'claude', 进程号: 100, 启动: started }, new Date('2026-12-02T11:01:00+08:00'))
    write(path.join(w.env.CLAUDE_CONFIG_DIR!, 'sessions', '200.json'), JSON.stringify({ sessionId: 'sess-cli', cwd: '/tmp/x', entrypoint: 'cli' }))
    write(path.join(w.env.CLAUDE_CONFIG_DIR!, 'sessions', '200.key'), 'do-not-read')
    const codexId = '12121212-1212-1212-1212-121212121212'
    const calls: number[][] = []
    const lsof = vi.fn((pids: number[]) => {
      calls.push(pids)
      return `p300\nn${path.join(w.env.CODEX_HOME!, 'sessions', '2026', '12', '02', `rollout-2026-12-02T11-00-00-${codexId}.jsonl`)}\n`
    })
    const proc = new UsageProcesses({ place: w.place, now: nowAt('2026-12-02T11:02:00+08:00'), env: w.env, home: w.home, snapshot: () => rows, lsof })
    const result = await proc.poll()
    expect(result.认下).toBe(2)
    expect(lsof).toHaveBeenCalledTimes(1)
    expect(calls[0]!.sort()).toEqual([300])
    expect(calls[0]).not.toContain(500)
    const ledger = readLedger(w.place)
    expect(ledger.some((x) => x.会话号 === 'sess-cli' && x.来路 === '另起命令行')).toBe(true)
    expect(ledger.some((x) => x.会话号 === codexId && x.来路 === '另起命令行')).toBe(true)
    expect(ledger.some((x) => x.会话号 === codexId && x.大脑 === 'codex')).toBe(true)
    const rawLedger = fs.readFileSync(path.join(w.place.state, '用量', '进程账.jsonl'), 'utf8')
    expect(rawLedger).not.toContain('command')
    expect(rawLedger).not.toContain('prompt')
    expect(rawLedger).not.toContain('sess-cli --dangerously')
    // 已认下的进程下一轮不再查；老板自己（不在员工进程树）的 400 不算
    await proc.poll()
    expect(lsof).toHaveBeenCalledTimes(1)
    expect(readLedger(w.place).every((x) => x.员工 === 'emp1')).toBe(true)
  })

  it('空闲时不 5 秒轮询', async () => {
    vi.useFakeTimers()
    const poll = vi.fn(() => ({ 认下: 0, 没认出: 0, 毫秒: 1 }))
    const stats = createUsageStatistics({
      place: tempPlace(),
      now: nowAt('2026-12-02T11:00:00+08:00'),
      processes: { hasWork: () => false, poll },
      spawnScan: async () => undefined,
      scanEveryMs: 10 * HOUR,
      processEveryMs: 5000
    })
    stats.start()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(poll).not.toHaveBeenCalled()
    stats.stop()
  })
})

describe('自检、日文件与定稿', () => {
  it('看进程 60 毫秒、扫库 120 MB 各记一条警告', () => {
    const w = world()
    recordProcessCheck(w.place, 60, new Date('2026-12-02T10:00:00+08:00'))
    recordScan(w.place, 120, 170 * 1024 * 1024, new Date('2026-12-02T10:01:00+08:00'))
    const self = loadSelfCheck(w.place)
    expect(self.看进程.超时次数).toBe(1)
    expect(self.扫库.超峰值次数).toBe(1)
    expect(self.警告).toHaveLength(2)
    expect(self.看进程.累计次数).toBe(1)
    expect(self.扫库.累计次数).toBe(1)
  })

  it('日文件状态机：完整 / 部分源已不在 / 按最后快照 / 当天没有用量 / 没统计到', () => {
    const empty = emptyState()
    expect(dayStatusFor(empty, '2026-12-02')).toBe('没统计到')
    empty.覆盖['2026-12-02'] = { 首次: 'a', 最后: 'b' }
    expect(dayStatusFor(empty, '2026-12-02')).toBe('当天没有用量')

    const state = emptyState()
    state.覆盖['2026-12-03'] = { 首次: 'a', 最后: 'b' }
    const meta = { 员工: 'e', 员工身份: 'i', 名字: '甲', 大脑: 'claude' as const, 会话号: 's', 来路: '主对话' as const }
    contribute(state, meta, '2026-12-03', 'm', { 输入: 1, 缓存读: 0, 缓存写: 0, 输出: 0 })
    expect(dayStatusFor(state, '2026-12-03')).toBe('完整')
    state.会话桶['claude:s']!.源已不在 = true
    expect(dayStatusFor(state, '2026-12-03')).toBe('按最后一次快照存档')

    const state2 = emptyState()
    state2.覆盖['2026-12-04'] = { 首次: 'a', 最后: 'b' }
    contribute(state2, meta, '2026-12-04', 'm', { 输入: 1, 缓存读: 0, 缓存写: 0, 输出: 0 })
    contribute(state2, { ...meta, 会话号: 's2' }, '2026-12-04', 'm', { 输入: 2, 缓存读: 0, 缓存写: 0, 输出: 0 })
    state2.会话桶['claude:s']!.源已不在 = true
    expect(dayStatusFor(state2, '2026-12-04')).toBe('部分源已不在')

    const state3 = emptyState()
    state3.覆盖['2026-12-05'] = { 首次: 'a', 最后: 'b' }
    contribute(state3, meta, '2026-12-05', 'm', { 输入: 1, 缓存读: 0, 缓存写: 0, 输出: 0 })
    finalizeDay(state3, '2026-12-05', '2026-12-06T01:05:00+08:00')
    const file = buildDayFile(state3, '2026-12-05', '2026-12-06T01:05:00+08:00')
    expect(file.状态).toBe('完整')
    expect(file.算法版本).toBe(1)
  })

  it('没扫过的空白天定稿成没统计到，扫过没用量的是当天没有用量', async () => {
    const w = world()
    await scan(w, '2026-12-02T10:00:00+08:00')
    await scan(w, '2026-12-04T01:30:00+08:00')
    expect(day(w, '2026-12-02')!.状态).toBe('当天没有用量')
    expect(day(w, '2026-12-03')!.状态).toBe('没统计到')
  })

  it('定稿后同一 message 更晚快照只进迟到记录，不改数字；日文件原子写', async () => {
    const w = world()
    note(w, 'claude', 'sess-late')
    const file = claudeFile(w, 'sess-late')
    write(file, lines([claudeLine('2026-12-02T10:10:00+08:00', 'm1', { input: 10 })]))
    await scan(w, '2026-12-02T10:11:00+08:00')
    await scan(w, '2026-12-03T01:30:00+08:00')
    expect(day(w, '2026-12-02')!.状态).toBe('完整')
    const before = total(w, '2026-12-02')
    append(file, lines([claudeLine('2026-12-02T10:12:00+08:00', 'm1', { input: 99 })]))
    await scan(w, '2026-12-03T01:31:00+08:00')
    const d = day(w, '2026-12-02')!
    expect(total(w, '2026-12-02')).toBe(before)
    expect(d.迟到记录).toHaveLength(1)
    expect(d.迟到记录[0]!.四项.输入).toBe(99)
    const left = fs.readdirSync(path.join(w.place.state, '用量', '日'))
    expect(left.every((x) => x.endsWith('.json'))).toBe(true)
  })
})

describe('复查回归（首审意见）', () => {
  it('意见 2：Codex 多快照原文件移到归档后重读，不把历史累计当重置', async () => {
    const w = world()
    const A = 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1'
    note(w, 'codex', A)
    const file = codexFile(w, A)
    write(file,
      codexLine(A, '2026-12-02T23:59:50+08:00', 100, 20, 50) +
      codexLine(A, '2026-12-03T00:00:10+08:00', 150, 30, 60))
    await scan(w, '2026-12-02T23:59:55+08:00')
    expect(total(w, '2026-12-02')).toBe(150)
    await scan(w, '2026-12-03T00:10:00+08:00')
    expect(total(w, '2026-12-03')).toBe(60)
    const archived = path.join(w.env.CODEX_HOME!, 'archived_sessions', '2026', '12', '03', path.basename(file))
    fs.mkdirSync(path.dirname(archived), { recursive: true })
    fs.renameSync(file, archived)
    await scan(w, '2026-12-03T00:15:00+08:00')
    expect(total(w, '2026-12-02')).toBe(150)
    expect(total(w, '2026-12-03')).toBe(60)
  })

  it('意见 6：Codex 显式分叉回放多条前缀只算分叉后的新增；自己的首条也计', async () => {
    const w = world()
    const A = 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2'
    const B = 'b2b2b2b2-b2b2-b2b2-b2b2-b2b2b2b2b2b2'
    note(w, 'codex', A)
    const parent = codexFile(w, A)
    write(parent, codexLine(A, '2026-12-02T10:00:00+08:00', 100, 10, 20) + codexLine(A, '2026-12-02T10:01:00+08:00', 150, 20, 35))
    write(codexFile(w, B), lines([
      { timestamp: '2026-12-02T10:01:05+08:00', type: 'session_meta', payload: { id: B, forked_from_id: A } },
      { timestamp: '2026-12-02T10:01:05+08:00', type: 'turn_context', payload: { model: 'gpt-6.2' } },
      { timestamp: '2026-12-02T10:01:06+08:00', type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 10, output_tokens: 20, total_tokens: 120 } } } },
      { timestamp: '2026-12-02T10:01:07+08:00', type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 150, cached_input_tokens: 20, output_tokens: 35, total_tokens: 185 } } } },
      { timestamp: '2026-12-02T10:01:20+08:00', type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 180, cached_input_tokens: 25, output_tokens: 40, total_tokens: 220 } } } }
    ]))
    await scan(w, '2026-12-02T10:02:00+08:00')
    const d = day(w, '2026-12-02')!
    const child = d.会话小计.find((x) => x.会话号 === B)!
    expect(child.总量).toBe(35)
    expect(d.总计.输入 + d.总计.缓存读 + d.总计.缓存写 + d.总计.输出).toBe(220)
  })

  it('意见 9：同一 Codex 会话里续写文件的模型不覆盖原文件后续新增', async () => {
    const w = world()
    const A = 'a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3'
    const B = 'b3b3b3b3-b3b3-b3b3-b3b3-b3b3b3b3b3b3'
    note(w, 'codex', A)
    const fileA = codexFile(w, A, `a-rollout-2026-12-02T10-00-00-${A}.jsonl`)
    const fileB = codexFile(w, A, `z-rollout-2026-12-02T10-05-00-${B}.jsonl`)
    write(fileA, codexLine(A, '2026-12-02T10:00:00+08:00', 100, 0, 20, 'gpt-A'))
    write(fileB, codexLine(A, '2026-12-02T10:05:00+08:00', 100, 0, 20, 'gpt-B'))
    await scan(w, '2026-12-02T10:06:00+08:00')
    append(fileA, lines([
      { timestamp: '2026-12-02T10:06:30+08:00', type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 150, cached_input_tokens: 0, output_tokens: 25, total_tokens: 175 } } } }
    ]))
    await scan(w, '2026-12-02T10:07:00+08:00')
    const d = day(w, '2026-12-02')!
    const models = d.员工['id-甲']!.大脑.codex!.模型
    expect(models['gpt-A']!['主对话']!.输入).toBe(150)
    expect(models['gpt-A']!['主对话']!.输出).toBe(25)
    expect(models['gpt-B']).toBeUndefined()
  })

  it('意见 10：日档按员工→大脑→模型→来路分开，原始字段按整日相加', async () => {
    const w = world()
    note(w, 'claude', 'sess-front')
    note(w, 'claude', 'sess-back', { route: '后台帮手' })
    write(claudeFile(w, 'sess-front'), lines([
      claudeLine('2026-12-02T10:10:00+08:00', 'r1', { input: 5 }),
      claudeLine('2026-12-02T10:11:00+08:00', 'r2', { input: 8 })
    ]))
    write(claudeFile(w, 'sess-back'), lines([claudeLine('2026-12-02T10:12:00+08:00', 'r3', { input: 2 })]))
    await scan(w, '2026-12-02T10:13:00+08:00')
    const leaf = day(w, '2026-12-02')!.员工['id-甲']!.大脑.claude!.模型['claude-opus-5']!
    expect(leaf['主对话']!.输入).toBe(13)
    expect(leaf['主对话']!.原始!.input_tokens).toBe(13)
    expect(leaf['后台帮手']!.输入).toBe(2)
    expect(leaf['后台帮手']!.原始!.input_tokens).toBe(2)
  })

  it('意见 11：Claude 子代理文件没了，主文件还在时标「部分源已不在」', async () => {
    const w = world()
    note(w, 'claude', 'sess-tree')
    const main = claudeFile(w, 'sess-tree')
    write(main, lines([claudeLine('2026-12-02T10:10:00+08:00', 't1', { input: 4 })]))
    const sub = path.join(w.env.CLAUDE_CONFIG_DIR!, 'projects', 'proj', 'sess-tree', 'subagents', 'agent-x.jsonl')
    write(sub, lines([claudeLine('2026-12-02T10:11:00+08:00', 't2', { input: 6 })]))
    await scan(w, '2026-12-02T10:12:00+08:00')
    expect(total(w, '2026-12-02')).toBe(10)
    fs.rmSync(sub)
    await scan(w, '2026-12-03T01:30:00+08:00')
    expect(total(w, '2026-12-02')).toBe(10)
    expect(day(w, '2026-12-02')!.状态).toBe('部分源已不在')
  })

  it('意见 3：同一工作目录里没有父会话号的子代理，不硬归给员工', async () => {
    const w = world()
    note(w, 'dsh', 'dsh-known')
    const root = path.join(w.place.state, 'dsh', 'home', 'sessions', 'cwd-same')
    const frame = (o: unknown) => zstdCompressSync(Buffer.from(JSON.stringify(o) + '\n'))
    const writeSession = (id: string, header: Record<string, unknown>, usage: number): void => {
      const file = path.join(root, id, 'session.v4.jsonl.zstd')
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, Buffer.concat([
        frame({ type: 'session', id, createdAt: Date.parse('2026-12-02T10:00:00+08:00'), cwd: '/tmp/same', ...header }),
        frame({ type: 'assistant/message', time: Date.parse('2026-12-02T10:01:00+08:00'), data: { turn: 1, step: 1, usage: { inputTokens: usage } } })
      ]))
    }
    writeSession('dsh-known', {}, 7)
    writeSession('dsh-foreign', { delegationDepth: 1 }, 99)
    await scan(w, '2026-12-02T10:02:00+08:00')
    expect(total(w, '2026-12-02')).toBe(7)
  })

  it('意见 14：半行跨轮不会被拼两遍；只改 mtime 不递归爆栈', () => {
    const w = world()
    const file = path.join(w.home, 'half.jsonl')
    fs.writeFileSync(file, '{"a":')
    const first = readNewLines(file, undefined)
    expect(first.lines).toEqual(['{"a":'])
    fs.appendFileSync(file, '1}\n')
    const second = readNewLines(file, first.state)
    expect(second.lines).toEqual(['{"a":1}'])
    const prev = readNewLines(file, second.state).state!
    fs.utimesSync(file, new Date(Date.now() + 2000), new Date(Date.now() + 2000))
    expect(() => readNewLines(file, prev)).not.toThrow()
  })

  it('意见 15：定稿只留下旧草稿时，下一轮照状态投影覆盖回来', async () => {
    const w = world()
    note(w, 'claude', 'sess-draft')
    const file = claudeFile(w, 'sess-draft')
    write(file, lines([claudeLine('2026-12-02T10:10:00+08:00', 'd1', { input: 5 })]))
    await scan(w, '2026-12-02T10:11:00+08:00')
    const draft = fs.readFileSync(path.join(w.place.state, '用量', '日', '2026-12-02.json'), 'utf8')
    append(file, lines([claudeLine('2026-12-02T10:12:00+08:00', 'd1', { input: 15 })]))
    await scan(w, '2026-12-03T01:30:00+08:00')
    expect(total(w, '2026-12-02')).toBe(15)
    fs.writeFileSync(path.join(w.place.state, '用量', '日', '2026-12-02.json'), draft)
    await scan(w, '2026-12-03T01:31:00+08:00')
    expect(total(w, '2026-12-02')).toBe(15)
    expect(day(w, '2026-12-02')!.状态).toBe('完整')
  })

  it('意见 16：同一步跨起算时刻，后续快照只把新增加回来', async () => {
    const w = world()
    note(w, 'dsh', 'dsh-base')
    const file = path.join(w.place.state, 'dsh', 'home', 'sessions', 'cwd', 'dsh-base', 'session.v4.jsonl.zstd')
    const header = zstdCompressSync(Buffer.from(JSON.stringify({ type: 'session', id: 'dsh-base', cwd: '/tmp/x' }) + '\n'))
    const pre = zstdCompressSync(Buffer.from(JSON.stringify({ type: 'assistant/message', time: Date.parse('2026-12-02T09:59:00+08:00'), data: { turn: 1, step: 1, usage: { inputTokens: 100 } } }) + '\n'))
    const post = zstdCompressSync(Buffer.from(JSON.stringify({ type: 'assistant/message', time: Date.parse('2026-12-02T10:01:00+08:00'), data: { turn: 1, step: 1, usage: { inputTokens: 110 } } }) + '\n'))
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, Buffer.concat([header, pre, post]))
    await scan(w, '2026-12-02T10:02:00+08:00')
    expect(total(w, '2026-12-02')).toBe(10)
    fs.appendFileSync(file, zstdCompressSync(Buffer.from(JSON.stringify({ type: 'assistant/message', time: Date.parse('2026-12-02T10:03:00+08:00'), data: { turn: 1, step: 1, usage: { inputTokens: 120 } } }) + '\n')))
    await scan(w, '2026-12-02T10:04:00+08:00')
    expect(total(w, '2026-12-02')).toBe(20)
  })

  it('意见 5：进程号重用（启动时间对不上）不认；lsof 路径不在该大脑会话库里不认', async () => {
    const w = world()
    const startedA = '2026-12-02T11:00:00+08:00'
    const startedB = '2026-12-02T11:10:00+08:00'
    rememberBrainProcess(w.place, { 员工: 'emp1', 员工身份: 'id-甲', 名字: '甲', 大脑: 'claude', 进程号: 100, 启动: startedA }, new Date('2026-12-02T11:01:00+08:00'))
    const rows = [
      { pid: 100, ppid: 1, group: 100, started: startedB, command: 'node' },
      { pid: 200, ppid: 100, group: 100, started: startedB, command: 'codex' }
    ]
    const lsof = vi.fn(() => `p200\nn/tmp/evil/sessions/2026/12/02/rollout-2026-12-02T11-00-00-33333333-3333-3333-3333-333333333333.jsonl\n`)
    const proc = new UsageProcesses({ place: w.place, now: nowAt('2026-12-02T11:12:00+08:00'), env: w.env, home: w.home, snapshot: () => rows, lsof })
    const result = await proc.poll()
    expect(result.认下).toBe(0)
    expect(lsof).not.toHaveBeenCalled()
    expect(readLedger(w.place)).toEqual([])

    rows[0]!.started = startedA
    const result2 = await proc.poll()
    expect(result2.认下).toBe(0)
    expect(lsof).toHaveBeenCalledTimes(1)
    expect(readLedger(w.place)).toEqual([])
  })

  it('意见 8：活过 5 秒后才出现凭据的进程，下一轮重查并认下', async () => {
    const w = world()
    const started = '2026-12-02T11:00:00+08:00'
    rememberBrainProcess(w.place, { 员工: 'emp1', 员工身份: 'id-甲', 名字: '甲', 大脑: 'claude', 进程号: 100, 启动: started }, new Date('2026-12-02T11:00:01+08:00'))
    const rows = [
      { pid: 100, ppid: 1, group: 100, started, command: 'node' },
      { pid: 200, ppid: 100, group: 100, started, command: 'codex' }
    ]
    const valid = '44444444-4444-4444-4444-444444444444'
    const codexPath = path.join(w.env.CODEX_HOME!, 'sessions', '2026', '12', '02', `rollout-2026-12-02T11-00-00-${valid}.jsonl`)
    write(codexPath, codexLine(valid, '2026-12-02T11:00:00+08:00', 10, 0, 1))
    let clock = new Date('2026-12-02T11:00:02+08:00')
    let answer = ''
    const lsof = vi.fn(() => answer)
    const proc = new UsageProcesses({ place: w.place, now: () => clock, env: w.env, home: w.home, snapshot: () => rows, lsof })
    const early = await proc.poll()
    expect(early.认下).toBe(0)
    expect(lsof).toHaveBeenCalledTimes(1)
    answer = `p200\nn${codexPath}\n`
    clock = new Date('2026-12-02T11:00:07+08:00')
    const later = await proc.poll()
    expect(later.认下).toBe(1)
    expect(lsof).toHaveBeenCalledTimes(2)
    expect(readLedger(w.place).some((x) => x.会话号 === valid)).toBe(true)
    clock = new Date('2026-12-02T11:00:12+08:00')
    await proc.poll()
    expect(lsof).toHaveBeenCalledTimes(2)
  })

  it('意见 8：刚起不久的短命令看到就认，不再等活过 5 秒', async () => {
    const w = world()
    const started = '2026-12-02T11:00:00+08:00'
    rememberBrainProcess(w.place, { 员工: 'emp1', 员工身份: 'id-甲', 名字: '甲', 大脑: 'claude', 进程号: 100, 启动: started }, new Date('2026-12-02T11:00:01+08:00'))
    const rows = [
      { pid: 100, ppid: 1, group: 100, started, command: 'node' },
      { pid: 200, ppid: 100, group: 100, started, command: 'codex' }
    ]
    const valid = '55555555-5555-5555-5555-555555555555'
    const codexPath = path.join(w.env.CODEX_HOME!, 'sessions', '2026', '12', '02', `rollout-2026-12-02T11-00-00-${valid}.jsonl`)
    write(codexPath, codexLine(valid, '2026-12-02T11:00:00+08:00', 10, 0, 1))
    const proc = new UsageProcesses({
      place: w.place, now: nowAt('2026-12-02T11:00:01+08:00'), env: w.env, home: w.home,
      snapshot: () => rows, lsof: () => `p200\nn${codexPath}\n`
    })
    const result = await proc.poll()
    expect(result.认下).toBe(1)
    expect(readLedger(w.place).some((x) => x.会话号 === valid)).toBe(true)
  })

  it('意见 7：DSH 继承前缀按事件位置跳，不吞子代理自己的前几步', async () => {
    const w = world()
    note(w, 'dsh', 'dsh-mixed')
    const file = path.join(w.place.state, 'dsh', 'home', 'sessions', 'cwd', 'dsh-mixed', 'session.v4.jsonl.zstd')
    const frames = [
      zstdCompressSync(Buffer.from(JSON.stringify({ type: 'session', id: 'dsh-mixed', inheritedEventCount: 3, cwd: '/tmp/x' }) + '\n')),
      zstdCompressSync(Buffer.from(JSON.stringify({ type: 'request/context', data: { model: 'deepseek' } }) + '\n')),
      zstdCompressSync(Buffer.from(JSON.stringify({ type: 'user/message', seq: 1, time: Date.parse('2026-12-02T10:00:00+08:00') }) + '\n')),
      zstdCompressSync(Buffer.from(JSON.stringify({ type: 'assistant/message', seq: 2, time: Date.parse('2026-12-02T10:01:00+08:00'), data: { turn: 1, step: 1, usage: { inputTokens: 100 } } }) + '\n')),
      zstdCompressSync(Buffer.from(JSON.stringify({ type: 'assistant/message', seq: 3, time: Date.parse('2026-12-02T10:02:00+08:00'), data: { turn: 1, step: 2, usage: { inputTokens: 11 } } }) + '\n')),
      zstdCompressSync(Buffer.from(JSON.stringify({ type: 'assistant/message', seq: 4, time: Date.parse('2026-12-02T10:03:00+08:00'), data: { turn: 1, step: 3, usage: { inputTokens: 13 } } }) + '\n')),
      zstdCompressSync(Buffer.from(JSON.stringify({ type: 'assistant/message', seq: 5, time: Date.parse('2026-12-02T10:04:00+08:00'), data: { turn: 1, step: 4, usage: { inputTokens: 17 } } }) + '\n'))
    ]
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, Buffer.concat(frames))
    await scan(w, '2026-12-02T10:05:00+08:00')
    expect(total(w, '2026-12-02')).toBe(41)
  })
  it('意见 17：Codex 原始字段只加每条快照的增量，不把累计值再加一遍', async () => {
    const w = world()
    const A = 'a7a7a7a7-a7a7-a7a7-a7a7-a7a7a7a7a7a7'
    note(w, 'codex', A)
    write(codexFile(w, A),
      codexLine(A, '2026-12-02T10:00:00+08:00', 100, 0, 10) +
      codexLine(A, '2026-12-02T10:01:00+08:00', 150, 0, 20) +
      codexLine(A, '2026-12-02T10:02:00+08:00', 180, 0, 30))
    await scan(w, '2026-12-02T10:03:00+08:00')
    const d = day(w, '2026-12-02')!
    expect(d.总计.输入).toBe(180)
    expect(d.总计.原始!.input_tokens).toBe(180)
    expect(d.总计.输出).toBe(30)
    expect(d.总计.原始!.output_tokens).toBe(30)
  })

  it('意见 17：Claude 同一条消息更正后，原始字段跟着撤回旧的一笔', async () => {
    const w = world()
    note(w, 'claude', 'sess-raw')
    const file = claudeFile(w, 'sess-raw')
    write(file, lines([claudeLine('2026-12-02T10:10:00+08:00', 'raw0', { input: 10 })]))
    await scan(w, '2026-12-02T10:11:00+08:00')
    append(file, lines([claudeLine('2026-12-02T10:12:00+08:00', 'raw1', { input: 100, output: 2 })]))
    await scan(w, '2026-12-02T10:13:00+08:00')
    append(file, lines([claudeLine('2026-12-02T10:14:00+08:00', 'raw1', { input: 100, output: 300 })]))
    await scan(w, '2026-12-02T10:15:00+08:00')
    const d = day(w, '2026-12-02')!
    expect(d.总计.输入).toBe(110)
    expect(d.总计.输出).toBe(300)
    expect(d.总计.原始!.input_tokens).toBe(110)
    expect(d.总计.原始!.output_tokens).toBe(300)
  })

  it('意见 17：DSH 跨起算时刻的原始字段也只加已计入的增量', async () => {
    const w = world()
    note(w, 'dsh', 'dsh-raw')
    const file = path.join(w.place.state, 'dsh', 'home', 'sessions', 'cwd', 'dsh-raw', 'session.v4.jsonl.zstd')
    const frame = (o: unknown) => zstdCompressSync(Buffer.from(JSON.stringify(o) + '\n'))
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, Buffer.concat([
      frame({ type: 'session', id: 'dsh-raw', cwd: '/tmp/x' }),
      frame({ type: 'assistant/message', time: Date.parse('2026-12-02T09:59:00+08:00'), data: { turn: 1, step: 1, usage: { inputTokens: 100, outputTokens: 1 } } }),
      frame({ type: 'assistant/message', time: Date.parse('2026-12-02T10:01:00+08:00'), data: { turn: 1, step: 1, usage: { inputTokens: 110, outputTokens: 2 } } })
    ]))
    await scan(w, '2026-12-02T10:02:00+08:00')
    const d = day(w, '2026-12-02')!
    expect(d.总计.输入).toBe(10)
    expect(d.总计.输出).toBe(1)
    expect(d.总计.原始!.inputTokens).toBe(10)
    expect(d.总计.原始!.outputTokens).toBe(1)
  })

})
