import fs from 'node:fs'
import path from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { tempPlace, tempRoot } from './helpers'
import { beijingDay, processLedgerFile, settingsFile } from '../../src/main/usage/day'
import { noteSession } from '../../src/main/usage/ledger'
import { processCounts } from '../../src/main/usage/processes'
import { forEachLine } from '../../src/main/usage/dedupe'
import { scanUsage } from '../../src/main/usage/scan'

// 真机 #48：进程账每行、每条用量事件都新建一个时区格式器，原生内存攒到近 300 MB。
// 这里不量内存（太抖），量「随记录量线性涨」的那两样：格式器新建次数、整份读进程账。

afterEach(() => {
  vi.restoreAllMocks()
})

function write(file: string, text: string | Buffer): string {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
  return file
}

function processLine(i: number, opts: { at?: string; started?: string; ok?: boolean; name?: string } = {}): string {
  return JSON.stringify({
    时间: opts.at ?? new Date(Date.parse('2026-12-01T20:00:00+08:00') + i * 60_000).toISOString(),
    员工: 'emp1',
    员工身份: 'id-甲',
    名字: opts.name ?? '甲',
    程序: 'codex',
    进程号: 1000 + i,
    启动时刻: opts.started ?? `Wed Dec  2 10:${String(i % 60).padStart(2, '0')}:00 2026`,
    最后看到: '2026-12-02T02:00:00.000Z',
    认下: opts.ok ?? i % 3 === 0
  })
}

/** 改前的数法留作对照：整份读、split、逐行解析（只多跳过 null 这类非对象行，改前会整轮扫库报错）。 */
function oldCounts(file: string): Record<string, { 认下: number; 没认出: number }> {
  const counts: Record<string, { 认下: number; 没认出: number }> = {}
  const seen = new Map<string, { day: string; 认下: boolean }>()
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue
    let o: Record<string, unknown>
    try {
      o = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }
    if (!o || typeof o !== 'object') continue
    if (typeof o.进程号 !== 'number' || typeof o.启动时刻 !== 'string' || typeof o.时间 !== 'string') continue
    seen.set(`${o.进程号}:${o.启动时刻}`, { day: beijingDay(o.时间), 认下: o.认下 === true })
  }
  for (const x of seen.values()) {
    const row = counts[x.day] ?? (counts[x.day] = { 认下: 0, 没认出: 0 })
    if (x.认下) row.认下 += 1
    else row.没认出 += 1
  }
  return counts
}

describe('扫库内存不随记录量线性涨（#48）', () => {
  it('进程账几千行、三家各几百条用量：时区格式器不按行新建', async () => {
    const place = tempPlace()
    const home = tempRoot()
    const env = { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, 'claude'), CODEX_HOME: path.join(home, 'codex') }
    fs.mkdirSync(path.join(place.state, '用量'), { recursive: true })
    fs.writeFileSync(settingsFile(place), JSON.stringify({ 起算时刻: '2026-12-01T10:00:00+08:00', 时区: 'Asia/Shanghai', 算法版本: 1 }))
    const who = { 员工: 'emp1', 员工身份: 'id-甲', 名字: '甲', 来路: '主对话' as const }
    const at = new Date('2026-12-01T10:00:00+08:00')
    noteSession(place, { ...who, 大脑: 'claude', 会话号: 'sess-c' }, at)
    noteSession(place, { ...who, 大脑: 'codex', 会话号: '11111111-2222-3333-4444-555555555555' }, at)
    noteSession(place, { ...who, 大脑: 'dsh', 会话号: 'dsh-m' }, at)

    const N = 300
    const t = (i: number) => new Date(Date.parse('2026-12-01T12:00:00+08:00') + i * 60_000).toISOString()
    write(path.join(env.CLAUDE_CONFIG_DIR, 'projects', 'proj', 'sess-c.jsonl'), Array.from({ length: N }, (_, i) => JSON.stringify({
      type: 'assistant',
      timestamp: t(i),
      message: { id: `m${i}`, model: 'claude-opus-5', usage: { input_tokens: 1, output_tokens: 1 } }
    })).join('\n') + '\n')
    const codexId = '11111111-2222-3333-4444-555555555555'
    write(path.join(env.CODEX_HOME, 'sessions', '2026', '12', '01', `rollout-2026-12-01T12-00-00-${codexId}.jsonl`), [
      JSON.stringify({ timestamp: t(0), type: 'session_meta', payload: { id: codexId, timestamp: t(0) } }),
      JSON.stringify({ timestamp: t(0), type: 'turn_context', payload: { model: 'gpt-6.2', cwd: '/tmp/proj' } }),
      ...Array.from({ length: N }, (_, i) => JSON.stringify({
        timestamp: t(i),
        type: 'event_msg',
        payload: { type: 'token_count', info: { total_token_usage: { input_tokens: (i + 1) * 10, cached_input_tokens: 0, output_tokens: i + 1, total_tokens: (i + 1) * 11 } } }
      }))
    ].join('\n') + '\n')
    write(path.join(place.state, 'dsh', 'home', 'sessions', 'cwd', 'dsh-m', 'session.v4.jsonl.zstd'), Buffer.concat([
      zstdCompressSync(Buffer.from(JSON.stringify({ type: 'session', id: 'dsh-m', cwd: '/tmp/proj' }) + '\n')),
      ...Array.from({ length: N }, (_, i) => zstdCompressSync(Buffer.from(JSON.stringify({
        type: 'assistant/message',
        time: Date.parse(t(i)),
        data: { turn: i, step: 1, usage: { inputTokens: 2, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } }
      }) + '\n')))
    ]))
    write(processLedgerFile(place), Array.from({ length: 3000 }, (_, i) => processLine(i)).join('\n') + '\n')

    const made = vi.spyOn(Intl, 'DateTimeFormat')
    const result = await scanUsage({ place, home, env, now: () => new Date('2026-12-02T12:00:00+08:00') })

    expect(result.错误).toEqual([])
    expect(result.用量).toBeGreaterThanOrEqual(3 * N - 10)
    // 改前：进程账每行一次 + 每条用量事件一次，几千次。
    expect(made.mock.calls.length).toBeLessThan(50)
  })

  it('数进程账不整份读进来，跨分块边界、中文、重复进程、坏行、末行没换行都和旧做法一致', () => {
    const place = tempPlace()
    fs.mkdirSync(path.join(place.state, '用量'), { recursive: true })
    const rows: string[] = []
    // 超过 1 MB，好让分块边界落在行中间；名字带中文，边界可能切在多字节字符里。
    for (let i = 0; i < 6000; i++) rows.push(processLine(i, { name: `甲乙丙丁戊己庚辛壬癸-${i}` }))
    rows.splice(10, 0, '{坏行')
    rows.splice(20, 0, '')
    rows.push(processLine(5, { ok: true, at: '2026-12-03T01:00:00+08:00' })) // 同一进程后来认下了、日子也换了
    const text = rows.join('\n') // 末行不带换行
    expect(Buffer.byteLength(text)).toBeGreaterThan(1024 * 1024)
    const file = write(processLedgerFile(place), text)

    const expected = oldCounts(file)
    const read = vi.spyOn(fs, 'readFileSync')
    const got = processCounts(place)
    const wholeReads = read.mock.calls.filter((c) => String(c[0]) === file)
    expect(wholeReads).toEqual([])
    expect(got).toEqual(expected)
    expect(Object.keys(got)).toEqual(Object.keys(expected))
  })

  it('进程账读不了照旧当空的', () => {
    const place = tempPlace()
    expect(processCounts(place)).toEqual({})
    fs.mkdirSync(processLedgerFile(place), { recursive: true }) // 是个目录，读不了
    expect(processCounts(place)).toEqual({})
  })

  it('只把重复出现的进程进表：位图大小怎么取，数出来和逐个记都一样（连日子先后）', () => {
    const place = tempPlace()
    fs.mkdirSync(path.join(place.state, '用量'), { recursive: true })
    const rows: string[] = []
    for (let i = 0; i < 2000; i++) rows.push(processLine(i % 700, { at: new Date(Date.parse('2026-12-01T20:00:00+08:00') + i * 97_000).toISOString(), ok: i % 5 === 0 }))
    // 认不准进程号、要每遍都解析的几种行：名字里也有「进程号」、键用 \u 转义、小数写法、嵌套、重复键、null。
    rows.push(JSON.stringify({ 时间: '2026-12-02T03:00:00.000Z', 名字: '进程号', 进程号: 1001, 启动时刻: 'Wed Dec  2 10:01:00 2026', 认下: true }))
    rows.push('{"时间":"2026-12-02T04:00:00.000Z","\\u8fdb\\u7a0b\\u53f7":1002,"启动时刻":"Wed Dec  2 10:02:00 2026","认下":true}')
    rows.push('{"时间":"2026-12-02T05:00:00.000Z","进程号":1003.0,"启动时刻":"Wed Dec  2 10:03:00 2026","认下":true}')
    rows.push('{"时间":"2026-12-02T06:00:00.000Z","x":{"进程号":1004},"启动时刻":"Wed Dec  2 10:04:00 2026"}')
    rows.push('{"时间":"2026-12-02T07:00:00.000Z","进程号":1,"进程号":1005,"启动时刻":"Wed Dec  2 10:05:00 2026","认下":true}')
    rows.push('null', '[1,2]', '"字"')
    rows.push(JSON.stringify({ 时间: '2026-12-02T08:00:00.000Z', 进程号: 7.5, 启动时刻: 'x', 认下: true }))
    const file = write(processLedgerFile(place), rows.join('\n') + '\n')
    expect(rows[2001]).toContain('\\u8fdb')

    const expected = oldCounts(file)
    for (const bytes of [4, 512, 4096, undefined]) { // 4 字节几乎全认成重复，走逐个记那条路
      const got = processCounts(place, bytes)
      expect(got).toEqual(expected)
      expect(Object.keys(got)).toEqual(Object.keys(expected))
    }
    expect(Object.values(expected).reduce((n, x) => n + x.认下 + x.没认出, 0)).toBeGreaterThan(700)
  })

  it('单独一行 null 不会让整份进程账算成空的', () => {
    const place = tempPlace()
    fs.mkdirSync(path.join(place.state, '用量'), { recursive: true })
    write(processLedgerFile(place), [processLine(1, { ok: true }), 'null', processLine(2, { ok: false })].join('\n') + '\n')
    const got = processCounts(place)
    expect(Object.values(got).reduce((n, x) => n + x.认下 + x.没认出, 0)).toBe(2)
  })

  it('逐行读和整份 split 切出来的行一模一样：一行跨好几块、多字节字符被块切开、空行、末行有没有换行', () => {
    const place = tempPlace()
    for (const text of ['', '\n', 'a', '甲乙丙\n\n丁' + '戊'.repeat(40) + '\nxyz\n', '短\n' + '长'.repeat(100) + '\n末行没换行']) {
      const file = write(path.join(place.state, 'x.jsonl'), text)
      for (const size of [1, 2, 7, 64, 1024 * 1024]) {
        const got: string[] = []
        forEachLine(file, (line) => got.push(line), size)
        expect(got).toEqual(text.split('\n'))
      }
    }
  })

  it('数着时主程序往进程账补了一行（同一进程认下了）：这一轮只按开读那一刻的账算，不会两头都算', () => {
    const place = tempPlace()
    fs.mkdirSync(path.join(place.state, '用量'), { recursive: true })
    const file = write(processLedgerFile(place), [processLine(1, { ok: false }), processLine(2, { ok: false })].join('\n') + '\n')
    const before = oldCounts(file)
    const realOpen = fs.openSync.bind(fs)
    let opens = 0
    vi.spyOn(fs, 'openSync').mockImplementation((...args: Parameters<typeof fs.openSync>) => {
      if (String(args[0]) === file && ++opens === 2) fs.appendFileSync(file, processLine(1, { ok: true }) + '\n')
      return realOpen(...args)
    })
    const got = processCounts(place)
    expect(opens).toBe(2)
    expect(got).toEqual(before)
    vi.restoreAllMocks()
    // 下一轮读到补的那行：同一进程只算一次、按认下算。
    const next = processCounts(place)
    expect(next).toEqual(oldCounts(file))
    expect(Object.values(next).reduce((n, x) => n + x.认下 + x.没认出, 0)).toBe(2)
  })

  it('逐行读给了上限就只看前那么多字节', () => {
    const place = tempPlace()
    const file = write(path.join(place.state, 'y.jsonl'), 'ab\ncd\nef\n')
    for (const size of [1, 4, 1024]) {
      const got: string[] = []
      forEachLine(file, (line) => got.push(line), size, 4)
      expect(got).toEqual(['ab', 'c'])
    }
  })
})

