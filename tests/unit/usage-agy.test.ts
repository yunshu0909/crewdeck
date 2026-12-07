import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { tempPlace, tempRoot, writeEmployee, goodConfig } from './helpers'
import { employeeIdentity } from '../../src/main/brains/current'
import { readDayFile, settingsFile } from '../../src/main/usage/day'
import { noteSession } from '../../src/main/usage/ledger'
import { scanUsage } from '../../src/main/usage/scan'
import { agyUsageName } from '../../src/main/usage/agy'

// 用例 U8：Antigravity 每句的用量由 Crewdeck 写进 <状态目录>/agy/用量/<会话号>.jsonl，扫库按会话账认人、按天记进用量页。

const SCAN_AT = '2026-12-02T12:00:00+08:00'

function world() {
  const place = tempPlace()
  const home = tempRoot()
  fs.mkdirSync(path.join(place.state, '用量'), { recursive: true })
  fs.writeFileSync(settingsFile(place), JSON.stringify({ 起算时刻: '2026-12-02T10:00:00+08:00', 时区: 'Asia/Shanghai', 算法版本: 1 }))
  const dir = writeEmployee(place.root, '甲', goodConfig({ 名字: '甲', 主脑: 'agy' }))
  const env = { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, 'claude'), CODEX_HOME: path.join(home, 'codex') }
  const scan = (iso = SCAN_AT) => scanUsage({ place, home, env, now: () => new Date(iso) })
  return { place, dir, scan }
}

const row = (编号: string, 时间: string, input: number, cached: number, output: number, 模型 = 'gemini-4-hydrogen') =>
  JSON.stringify({ 编号, 时间, 模型, 用量: { inputTokens: input, outputTokens: output, cachedReadTokens: cached, cachedWriteTokens: 0, thoughtTokens: 3, totalTokens: input + cached + output } })

function usageFile(place: { state: string }, session: string, rows: string[], append = false): string {
  const file = path.join(place.state, 'agy', '用量', `${agyUsageName(session)}.jsonl`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  if (append) fs.appendFileSync(file, rows.join('\n') + '\n')
  else fs.writeFileSync(file, rows.join('\n') + '\n')
  return file
}

describe('Antigravity 用量', () => {
  it('U8-1 会话账里的 agy 会话：每句四项记进这一天、这位员工、Antigravity、按模型分', async () => {
    const w = world()
    noteSession(w.place, { 员工: '甲', 文件夹: w.dir, 大脑: 'agy', 会话号: 's1', 来路: '主对话' }, new Date('2026-12-02T10:30:00+08:00'))
    usageFile(w.place, 's1', [
      row('a', '2026-12-02T10:31:00+08:00', 4512, 16956, 343),
      row('b', '2026-12-02T10:32:00+08:00', 100, 0, 10)
    ])
    const result = await w.scan()
    expect(result.错误).toEqual([])
    const day = readDayFile(w.place, '2026-12-02')!
    const leaf = day.员工[employeeIdentity(w.dir)]!.大脑.agy!.模型['gemini-4-hydrogen']!['主对话']!
    expect(leaf).toMatchObject({ 输入: 4612, 缓存读: 16956, 缓存写: 0, 输出: 353 })
  })

  it('U8-2 扫两遍不重算；新加的行只算新的；文件被换掉从头读也不重算', async () => {
    const w = world()
    noteSession(w.place, { 员工: '甲', 文件夹: w.dir, 大脑: 'agy', 会话号: 's2', 来路: '后台帮手' }, new Date('2026-12-02T10:30:00+08:00'))
    const file = usageFile(w.place, 's2', [row('a', '2026-12-02T10:31:00+08:00', 100, 0, 10)])
    await w.scan()
    await w.scan('2026-12-02T12:01:00+08:00')
    usageFile(w.place, 's2', [row('b', '2026-12-02T10:40:00+08:00', 50, 0, 5)], true)
    await w.scan('2026-12-02T12:02:00+08:00')
    // 换成一份新文件（比原来短）：从头读，记过的编号不再算
    fs.rmSync(file)
    usageFile(w.place, 's2', [row('a', '2026-12-02T10:31:00+08:00', 100, 0, 10)])
    await w.scan('2026-12-02T12:03:00+08:00')
    const leaf = readDayFile(w.place, '2026-12-02')!.员工[employeeIdentity(w.dir)]!.大脑.agy!.模型['gemini-4-hydrogen']!['后台帮手']!
    expect(leaf).toMatchObject({ 输入: 150, 输出: 15 })
  })

  it('U8-3 起算时刻之前的不记；不在会话账里的文件不认', async () => {
    const w = world()
    noteSession(w.place, { 员工: '甲', 文件夹: w.dir, 大脑: 'agy', 会话号: 's3', 来路: '主对话' }, new Date('2026-12-02T09:00:00+08:00'))
    usageFile(w.place, 's3', [row('early', '2026-12-02T09:10:00+08:00', 999, 0, 9), row('late', '2026-12-02T10:10:00+08:00', 7, 0, 1)])
    usageFile(w.place, '没记账', [row('x', '2026-12-02T10:10:00+08:00', 5000, 0, 50)])
    await w.scan()
    const brains = readDayFile(w.place, '2026-12-02')!.员工[employeeIdentity(w.dir)]!.大脑
    expect(brains.agy!.模型['gemini-4-hydrogen']!['主对话']).toMatchObject({ 输入: 7, 输出: 1 })
    expect(readDayFile(w.place, '2026-12-02')!.总计.输入).toBe(7)
  })

  it('U8-4 会话号里带路径记号也只在用量目录里找；用量文件是链接就不读', async () => {
    const w = world()
    const outside = path.join(w.place.state, 'outside.jsonl')
    fs.writeFileSync(outside, row('o', '2026-12-02T10:31:00+08:00', 800, 0, 8) + '\n')
    noteSession(w.place, { 员工: '甲', 文件夹: w.dir, 大脑: 'agy', 会话号: '../../outside', 来路: '主对话' }, new Date('2026-12-02T10:30:00+08:00'))
    noteSession(w.place, { 员工: '甲', 文件夹: w.dir, 大脑: 'agy', 会话号: 'linked', 来路: '主对话' }, new Date('2026-12-02T10:30:00+08:00'))
    const link = path.join(w.place.state, 'agy', '用量', `${agyUsageName('linked')}.jsonl`)
    fs.mkdirSync(path.dirname(link), { recursive: true })
    fs.symlinkSync(outside, link)
    expect(agyUsageName('../../outside')).toMatch(/^[0-9a-f]{32}$/)
    await w.scan()
    const day = readDayFile(w.place, '2026-12-02')
    expect(day?.员工[employeeIdentity(w.dir)]?.大脑.agy).toBeUndefined()
  })
})
