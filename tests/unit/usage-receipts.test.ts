import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { tempPlace, tempRoot, writeEmployee, goodConfig } from './helpers'
import { employeeIdentity } from '../../src/main/brains/current'
import { cleanEnv } from '../../src/main/brains/locate'
import { readDayFile, settingsFile } from '../../src/main/usage/day'
import { noteSession, readLedger } from '../../src/main/usage/ledger'
import { scanUsage } from '../../src/main/usage/scan'
import { withReceipts } from '../../src/main/usage/receipts'

// 回执（#54）：员工通过包装脚本送审时，脚本把会话号写进这位员工的回执目录，扫库时记成「另起命令行」。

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
  return { place, home, env: { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, 'claude'), CODEX_HOME: path.join(home, 'codex') } }
}

function write(file: string, text: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
  return file
}

// 规则 R1：<状态目录>/用量/回执/<员工身份的 sha256 前 16 位>/
const receiptsDir = (place: { state: string }, identity: string): string =>
  path.join(place.state, '用量', '回执', crypto.createHash('sha256').update(identity).digest('hex').slice(0, 16))

const SCAN_AT = '2026-12-02T12:00:00+08:00'
const scan = (w: World, iso = SCAN_AT) => scanUsage({ place: w.place, home: w.home, env: w.env, now: () => new Date(iso) })

function hire(w: World, folder: string, name: string): { dir: string; receipts: string } {
  const dir = writeEmployee(w.place.root, folder, goodConfig({ 名字: name, 主脑: 'claude' }))
  return { dir, receipts: receiptsDir(w.place, employeeIdentity(dir)) }
}

function receipt(dir: string, brain: string, session: string, time = '2026-12-02T11:00:00+08:00', name = `${brain}-${session}.json`): string {
  return write(path.join(dir, name), JSON.stringify({ 大脑: brain, 会话号: session, 时间: time }))
}

function claudeLine(iso: string, id: string, input: number, output: number, model = 'claude-fable-5-2'): string {
  return JSON.stringify({ type: 'assistant', timestamp: iso, message: { id, model, usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } })
}

function codexRollout(w: World, id: string, iso: string, input: number, cached: number, output: number, model = 'gpt-6.2-sol'): string {
  const rows = [
    { timestamp: iso, type: 'session_meta', payload: { id, timestamp: iso } },
    { timestamp: iso, type: 'turn_context', payload: { model, cwd: '/tmp/proj' } },
    { timestamp: iso, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output, total_tokens: input + output } } } }
  ]
  return write(path.join(w.env.CODEX_HOME!, 'sessions', '2026', '12', '02', `rollout-2026-12-02T11-00-00-${id}.jsonl`), rows.map((r) => JSON.stringify(r)).join('\n') + '\n')
}

const CLAUDE_ID = '6f1c2b8e-1111-4a2b-9c3d-0123456789ab'
const CODEX_ID = '01a23ef1-6a7b-75d2-9db3-15409f4d9ae6'

describe('审核员用量按回执记账（#54）', () => {
  it('T1 回执记进会话账：来路另起命令行、归这位员工、时间取回执的；记下后回执删掉；Codex 会话号转小写', async () => {
    const w = world()
    const 甲 = hire(w, '甲', '甲')
    const a = receipt(甲.receipts, 'claude', CLAUDE_ID, '2026-12-02T11:05:00+08:00')
    const b = receipt(甲.receipts, 'codex', CODEX_ID.toUpperCase(), '2026-12-02T11:06:00+08:00')
    const result = await scan(w)
    expect(result.错误).toEqual([])
    const ledger = readLedger(w.place)
    const c = ledger.find((x) => x.大脑 === 'claude' && x.会话号 === CLAUDE_ID)!
    expect(c.来路).toBe('另起命令行')
    expect(c.员工).toBe('甲')
    expect(c.员工身份).toBe(employeeIdentity(甲.dir))
    expect(c.名字).toBe('甲')
    expect(c.时间).toBe(new Date('2026-12-02T11:05:00+08:00').toISOString())
    const x = ledger.find((e) => e.大脑 === 'codex')!
    expect(x.会话号).toBe(CODEX_ID)
    expect(x.来路).toBe('另起命令行')
    expect(fs.existsSync(a)).toBe(false)
    expect(fs.existsSync(b)).toBe(false)
  })

  it('T2 扫库后用量按大脑·模型记到这位员工的「另起命令行」，Claude 子代理也算', async () => {
    const w = world()
    const 甲 = hire(w, '甲', '甲')
    receipt(甲.receipts, 'claude', CLAUDE_ID)
    receipt(甲.receipts, 'codex', CODEX_ID)
    write(path.join(w.env.CLAUDE_CONFIG_DIR!, 'projects', 'task-dir', `${CLAUDE_ID}.jsonl`),
      [claudeLine('2026-12-02T11:01:00+08:00', 'm1', 100, 7)].join('\n') + '\n')
    write(path.join(w.env.CLAUDE_CONFIG_DIR!, 'projects', 'task-dir', CLAUDE_ID, 'subagents', 'agent-1.jsonl'),
      [claudeLine('2026-12-02T11:02:00+08:00', 'm2', 20, 3)].join('\n') + '\n')
    codexRollout(w, CODEX_ID, '2026-12-02T11:03:00+08:00', 500, 300, 9)
    const result = await scan(w)
    expect(result.错误).toEqual([])
    const day = readDayFile(w.place, '2026-12-02')!
    const emp = day.员工[employeeIdentity(甲.dir)]!
    const fable = emp.大脑.claude!.模型['claude-fable-5-2']!['另起命令行']!
    expect(fable.输入).toBe(120)
    expect(fable.输出).toBe(10)
    const sol = emp.大脑.codex!.模型['gpt-6.2-sol']!['另起命令行']!
    expect(sol.输入 + sol.缓存读).toBe(500)
    expect(sol.输出).toBe(9)
  })

  it('T3 同一会话只算一次：别的来路先记过的不重复、不改归属；两份回执同一会话只记一行', async () => {
    const w = world()
    const 甲 = hire(w, '甲', '甲')
    const 乙 = hire(w, '乙', '乙')
    noteSession(w.place, { 员工: '乙', 文件夹: 乙.dir, 大脑: 'codex', 会话号: CODEX_ID, 来路: '另起命令行' }, new Date('2026-12-02T10:30:00+08:00'))
    receipt(甲.receipts, 'codex', CODEX_ID)
    receipt(甲.receipts, 'claude', CLAUDE_ID)
    receipt(甲.receipts, 'claude', CLAUDE_ID, '2026-12-02T11:09:00+08:00', 'again.json')
    write(path.join(w.env.CLAUDE_CONFIG_DIR!, 'projects', 'p', `${CLAUDE_ID}.jsonl`), claudeLine('2026-12-02T11:01:00+08:00', 'm1', 50, 1) + '\n')
    codexRollout(w, CODEX_ID, '2026-12-02T11:03:00+08:00', 40, 0, 2)
    await scan(w)
    await scan(w, '2026-12-02T12:05:00+08:00')
    const ledger = readLedger(w.place)
    expect(ledger.filter((x) => x.大脑 === 'codex' && x.会话号 === CODEX_ID)).toHaveLength(1)
    expect(ledger.find((x) => x.大脑 === 'codex')!.员工).toBe('乙')
    expect(ledger.filter((x) => x.大脑 === 'claude' && x.会话号 === CLAUDE_ID)).toHaveLength(1)
    const day = readDayFile(w.place, '2026-12-02')!
    expect(day.员工[employeeIdentity(甲.dir)]!.大脑.claude!.模型['claude-fable-5-2']!['另起命令行']!.输入).toBe(50)
    expect(day.员工[employeeIdentity(甲.dir)]!.大脑.codex).toBeUndefined()
    expect(day.员工[employeeIdentity(乙.dir)]!.大脑.codex!.模型['gpt-6.2-sol']!['另起命令行']!.输入).toBe(40)
  })

  it('T4 坏回执跳过不报错；新鲜的留着，超过 1 小时的删掉；点开头的临时文件不读', async () => {
    const w = world()
    const 甲 = hire(w, '甲', '甲')
    const bad = [
      write(path.join(甲.receipts, 'notjson.json'), '{坏'),
      write(path.join(甲.receipts, 'brain.json'), JSON.stringify({ 大脑: 'dsh', 会话号: CLAUDE_ID, 时间: '2026-12-02T11:00:00+08:00' })),
      write(path.join(甲.receipts, 'slash.json'), JSON.stringify({ 大脑: 'claude', 会话号: '../../etc/passwd', 时间: '2026-12-02T11:00:00+08:00' })),
      write(path.join(甲.receipts, 'short.json'), JSON.stringify({ 大脑: 'claude', 会话号: 'abc', 时间: '2026-12-02T11:00:00+08:00' })),
      write(path.join(甲.receipts, 'null.json'), 'null')
    ]
    const tmp = receipt(甲.receipts, 'claude', CLAUDE_ID, '2026-12-02T11:00:00+08:00', '.claude-x.tmp.json')
    const old = write(path.join(甲.receipts, 'old.json'), '{坏')
    const oldTime = new Date(Date.parse(SCAN_AT) - 2 * 60 * 60 * 1000)
    fs.utimesSync(old, oldTime, oldTime)
    for (const f of bad) fs.utimesSync(f, new Date(SCAN_AT), new Date(SCAN_AT))
    const result = await scan(w)
    expect(result.错误).toEqual([])
    expect(readLedger(w.place)).toEqual([])
    for (const f of bad) expect(fs.existsSync(f)).toBe(true)
    expect(fs.existsSync(tmp)).toBe(true)
    expect(fs.existsSync(old)).toBe(false)
  })

  it('T4b 回执时间不对时用扫库时刻记', async () => {
    const w = world()
    const 甲 = hire(w, '甲', '甲')
    receipt(甲.receipts, 'claude', CLAUDE_ID, '不是时间')
    await scan(w)
    expect(readLedger(w.place)[0]!.时间).toBe(new Date(SCAN_AT).toISOString())
  })

  it('T5 只认自己目录：乙目录里的回执记给乙，不记给甲；不在员工名单里的目录不读', async () => {
    const w = world()
    const 甲 = hire(w, '甲', '甲')
    const 乙 = hire(w, '乙', '乙')
    receipt(乙.receipts, 'claude', CLAUDE_ID)
    const stray = receipt(path.join(path.dirname(甲.receipts), 'nobody'), 'codex', CODEX_ID)
    await scan(w)
    const ledger = readLedger(w.place)
    expect(ledger).toHaveLength(1)
    expect(ledger[0]!.员工).toBe('乙')
    expect(fs.existsSync(stray)).toBe(true)
    expect(甲.receipts).not.toBe(乙.receipts)
  })

  it('T6 大脑环境放行回执变量，别的 Crewdeck 变量照删', () => {
    const out = cleanEnv({ PATH: '/bin', CREWDECK_USAGE_RECEIPTS: '/s/用量/回执/x', CREWDECK_HOME: '/x', CREWDECK_TASK_TOKEN: 't' })
    expect(Object.keys(out).sort()).toEqual(['CREWDECK_TASK_TOKEN', 'CREWDECK_USAGE_RECEIPTS', 'PATH'])
  })
})

describe('回执防护（计划审核意见 3、4、5）', () => {
  it('T7 会话号不是 UUID（subagents、项目目录名）不记；null、子目录、超过 4 KB 不读；回执目录是链接时整个不读、不删别处文件', async () => {
    const w = world()
    const 甲 = hire(w, '甲', '甲')
    receipt(甲.receipts, 'claude', 'subagents', '2026-12-02T11:00:00+08:00', 'a.json')
    receipt(甲.receipts, 'claude', '-Users-me-Documents-projects-xxx', '2026-12-02T11:00:00+08:00', 'b.json')
    write(path.join(甲.receipts, 'arr.json'), '[1,2]')
    fs.mkdirSync(path.join(甲.receipts, 'dir.json'))
    write(path.join(甲.receipts, 'big.json'), JSON.stringify({ 大脑: 'claude', 会话号: CLAUDE_ID, 时间: '2026-12-02T11:00:00+08:00', 填充: 'x'.repeat(5000) }))
    // 子代理文件：会话号写成 subagents 时，不能把老板自己会话的子代理归给甲
    write(path.join(w.env.CLAUDE_CONFIG_DIR!, 'projects', 'p', 'boss', 'subagents', 'agent-1.jsonl'), claudeLine('2026-12-02T11:01:00+08:00', 'm1', 999, 1) + '\n')
    const 乙 = hire(w, '乙', '乙')
    const elsewhere = tempRoot()
    const victim = write(path.join(elsewhere, 'package.json'), '{坏')
    fs.utimesSync(victim, new Date(Date.parse(SCAN_AT) - 3 * 60 * 60 * 1000), new Date(Date.parse(SCAN_AT) - 3 * 60 * 60 * 1000))
    receipt(elsewhere, 'claude', CLAUDE_ID)
    fs.mkdirSync(path.dirname(乙.receipts), { recursive: true })
    fs.symlinkSync(elsewhere, 乙.receipts)
    const result = await scan(w)
    expect(result.错误).toEqual([])
    expect(readLedger(w.place)).toEqual([])
    expect(fs.existsSync(victim)).toBe(true)
    expect(fs.statSync(path.join(甲.receipts, 'dir.json')).isDirectory()).toBe(true)
    const day = readDayFile(w.place, '2026-12-02')
    expect(day?.总计.输入 ?? 0).toBe(0)
  })

  it('T7b 回执时间太晚或太早的按扫库时刻记', async () => {
    const w = world()
    const 甲 = hire(w, '甲', '甲')
    receipt(甲.receipts, 'claude', CLAUDE_ID, '2099-01-01T00:00:00Z')
    receipt(甲.receipts, 'codex', CODEX_ID, '1970-01-02T00:00:00Z')
    await scan(w)
    for (const e of readLedger(w.place)) expect(e.时间).toBe(new Date(SCAN_AT).toISOString())
    expect(readLedger(w.place)).toHaveLength(2)
  })

  it('T8 给大脑环境加回执目录：总是新对象；有目录就带上，没有就连继承来的也去掉', () => {
    const base: NodeJS.ProcessEnv = { PATH: '/bin', CREWDECK_USAGE_RECEIPTS: '/别人的' }
    const mine = withReceipts(base, '/我的')
    expect(mine.CREWDECK_USAGE_RECEIPTS).toBe('/我的')
    const none = withReceipts(base, undefined)
    expect('CREWDECK_USAGE_RECEIPTS' in none).toBe(false)
    expect(none.PATH).toBe('/bin')
    expect(base.CREWDECK_USAGE_RECEIPTS).toBe('/别人的')
    expect(mine).not.toBe(base)
  })
})
