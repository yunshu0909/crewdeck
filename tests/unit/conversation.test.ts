import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { appendEntry, forEachLogEntry, markInterruptedIfNeeded, readLog, startSegment } from '../../src/main/conversation/log'
import { MASK, redact } from '../../src/main/conversation/redact'
import { addMemory, addWorkNote, listMemory, slugOf } from '../../src/main/memory/store'
import { goodConfig, tempRoot, writeEmployee } from './helpers'

const emp = () => writeEmployee(tempRoot(), '演练员工', goodConfig())

/** 原钥匙任何 8 位以上的片段都不能留在输出里。 */
function leaks(secret: string, out: string): string | undefined {
  const core = secret.replace(/^(Authorization: Bearer |DEEPSEEK_API_KEY=|password: "|export API_KEY="|"client_secret": ")/, '').replace(/^[A-Z_]+=/, '').replace(/"$/, '')
  for (let i = 0; i + 8 <= core.length; i++) {
    const piece = core.slice(i, i + 8)
    if (/^[A-Za-z0-9_-]{8}$/.test(piece) && !/^(BEGIN|END|PRIVATE|OPENSSH)/.test(piece) && out.includes(piece)) return piece
  }
  return undefined
}

describe('打码', () => {
  const secrets = [
    'sk-proj-abcdefghijklmnopqrstuvwxyz012345',
    'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
    'sk_live_51HabcdefghijKLMNOP',
    'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    'ghu_abcdefghijklmnopqrstuvwxyz0123456789',
    'github_pat_11ABCDEFG0abcdefghijkl_mnopqrstuvwxyz0123456789ABCDEF',
    'xo' + 'xb-123456789012-123456789012-abcdefghijklmnopqrstuvwx', // 拆开写：整串是假令牌，免得被 GitHub 推送保护当成真钥匙
    'xa' + 'pp-1-A012345-6789012345-abcdef0123456789',
    'glpat-abcdefghij0123456789',
    'AIzaSyA1234567890abcdefghijklmnopqrstuv',
    'hf_abcdefghijklmnopqrstuvwxyz012345',
    'npm_abcdefghijklmnopqrstuvwxyz0123456789',
    'AKIAIOSFODNN7EXAMPLE',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk',
    'Authorization: Bearer abcdefghijklmnopqrstuvwxyz',
    'DEEPSEEK_API_KEY=sk3f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c',
    'password: "Hunter2Hunter2Hunter2"',
    'export API_KEY="q8w7e6r5t4y3u2i1o0p9"',
    '"client_secret": "zxcvbnmasdfghjklqwer"',
    'AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY',
    'PASSWORD=CorrectHorseBattery',
    'https://bot:s3cr3tPassw0rd@git.example.com/repo.git',
    '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ==\n-----END OPENSSH PRIVATE KEY-----'
  ]
  for (const s of secrets) {
    it(`U7 打掉：${s.slice(0, 24)}`, () => {
      const out = redact(`前面 ${s} 后面`)
      expect(out).toContain(MASK)
      expect(out.startsWith('前面 ')).toBe(true)
      expect(leaks(s, out)).toBeUndefined()
    })
  }

  it('U7 私钥被截断、没有结尾：打到文末', () => {
    const out = redact('看这个\n-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAabcdefghijklmnop\nqrstuvwx')
    expect(out).toBe(`看这个\n${MASK}`)
  })

  it('U7 不该打的不打', () => {
    for (const plain of [
      '这次 token 用量 6813，key 是员工编号，password 字段留空，跑 npm test',
      'task-list-for-today 和 risk-assessment-report',
      '打开 https://github.com/yunshu/crewdeck 看看',
      'author: 某某某某某某某某',
      '演练员工 · Codex · 23:41'
    ]) {
      expect(redact(plain), plain).toBe(plain)
    }
  })
})

describe('对话记录', () => {
  it('U6 只追加：后写的不改动先写的；序号跨段连续；段号到 10 仍按顺序', () => {
    const dir = emp()
    appendEntry(dir, '你', '一')
    appendEntry(dir, '员工', '二')
    appendEntry(dir, '你', '三')
    expect(fs.readdirSync(path.join(dir, '对话'))).toEqual(['0001.jsonl'])
    const before = fs.readFileSync(path.join(dir, '对话', '0001.jsonl'))
    appendEntry(dir, '员工', '四')
    startSegment(dir)
    const e5 = appendEntry(dir, '你', '五')
    const after = fs.readFileSync(path.join(dir, '对话', '0001.jsonl'))
    expect(after.subarray(0, before.length).equals(before)).toBe(true)
    expect(e5.序号).toBe(5)
    expect(fs.readdirSync(path.join(dir, '对话')).sort()).toEqual(['0001.jsonl', '0002.jsonl'])
    for (let i = 6; i <= 14; i++) {
      startSegment(dir)
      appendEntry(dir, '你', String(i))
    }
    const { entries } = readLog(dir)
    expect(entries.map((e) => e.内容)).toEqual(['一', '二', '三', '四', '五', ...Array.from({ length: 9 }, (_, i) => String(i + 6))])
    expect(entries.map((e) => e.序号)).toEqual(Array.from({ length: 14 }, (_, i) => i + 1))
  })

  it('U7 写进对话的结构里每一层都打码', () => {
    const dir = emp()
    appendEntry(dir, '过程', { 命令: 'echo ghp_abcdefghijklmnopqrstuvwxyz0123456789', 输出: ['ok', 'AKIAIOSFODNN7EXAMPLE'] })
    const raw = fs.readFileSync(path.join(dir, '对话', '0001.jsonl'), 'utf8')
    expect(raw).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789')
    expect(raw).not.toContain('AKIAIOSFODNN7EXAMPLE')
    expect(raw).toContain(MASK)
  })

  it('U10 异步提问的选项写进对话；旧记录没有这个字段照旧读', () => {
    const dir = emp()
    appendEntry(dir, '员工', '颜色？', undefined, { 选择: [{ 标题: '颜色？', 选项: ['白色', '红色'] }] } as never)
    appendEntry(dir, '员工', '旧话')
    const { entries } = readLog(dir)
    expect((entries[0] as unknown as { 选择?: unknown }).选择).toEqual([{ 标题: '颜色？', 选项: ['白色', '红色'] }])
    expect((entries[1] as unknown as { 选择?: unknown }).选择).toBeUndefined()
  })

  it('U8 坏行：半截写入只跳过那一行；半行后再追加，新的那条读得出', () => {
    const dir = emp()
    appendEntry(dir, '你', '一')
    appendEntry(dir, '员工', '二')
    fs.appendFileSync(path.join(dir, '对话', '0001.jsonl'), '{"序号":3,"时间":"2026')
    let r = readLog(dir)
    expect(r.entries.map((e) => e.内容)).toEqual(['一', '二'])
    expect(r.bad).toBe(1)
    const e = appendEntry(dir, '你', '三')
    expect(e.序号).toBe(3)
    r = readLog(dir)
    expect(r.entries.map((x) => x.内容)).toEqual(['一', '二', '三'])
    expect(r.bad).toBe(1)
    fs.appendFileSync(path.join(dir, '对话', '0001.jsonl'), JSON.stringify({ 序号: 9, 内容: '缺时间和类' }) + '\n')
    expect(readLog(dir).bad).toBe(2)
  })

  it('U9 被打断：有开始没结束补一条，只补一次；结束了的不补', () => {
    const dir = emp()
    appendEntry(dir, '标记', '开始')
    appendEntry(dir, '员工', '半截')
    expect(markInterruptedIfNeeded(dir)).toBe(true)
    expect(markInterruptedIfNeeded(dir)).toBe(false)
    expect(readLog(dir).entries.map((e) => `${e.类}:${String(e.内容)}`)).toEqual(['标记:开始', '员工:半截', '标记:被打断'])
    const dir2 = emp()
    appendEntry(dir2, '标记', '开始')
    appendEntry(dir2, '标记', '结束')
    expect(markInterruptedIfNeeded(dir2)).toBe(false)
  })

  it('读最近 N 条', () => {
    const dir = emp()
    for (let i = 1; i <= 5; i++) appendEntry(dir, '你', String(i))
    expect(readLog(dir, { limit: 2 }).entries.map((e) => e.内容)).toEqual(['4', '5'])
  })
})

describe('记忆', () => {
  it('U10 加一条：多一个文件、索引多一行；同一秒同名不覆盖', () => {
    const dir = emp()
    const now = new Date('2026-11-27T15:00:00Z')
    const a = addMemory(dir, '老板不喜欢一次删整个目录', now)
    const b = addMemory(dir, '老板不喜欢一次删整个目录', now)
    expect(a.文件).not.toBe(b.文件)
    expect(fs.existsSync(path.join(dir, '记忆', a.文件))).toBe(true)
    expect(fs.existsSync(path.join(dir, '记忆', b.文件))).toBe(true)
    const index = fs.readFileSync(path.join(dir, '记忆', 'MEMORY.md'), 'utf8')
    expect(index.split('\n').filter((l) => l.startsWith('- 老板不喜欢一次删整个目录 · ')).length).toBe(2)
    expect(listMemory(dir).map((m) => m.一句话)).toEqual(['老板不喜欢一次删整个目录', '老板不喜欢一次删整个目录'])
  })

  it('U10 记忆和工作记录里的钥匙落盘已打码；短名只留文字数字', () => {
    const dir = emp()
    const m = addMemory(dir, '测试钥匙是 ghp_abcdefghijklmnopqrstuvwxyz0123456789 别外传')
    addWorkNote(dir, '用了 AKIAIOSFODNN7EXAMPLE 跑了一次')
    const all = [path.join('记忆', m.文件), path.join('记忆', 'MEMORY.md'), path.join('工作记录', '记录.md')]
      .map((f) => fs.readFileSync(path.join(dir, f), 'utf8'))
      .join('\n')
    expect(all).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789')
    expect(all).not.toContain('AKIAIOSFODNN7EXAMPLE')
    expect(m.文件).not.toContain('ghp_')
    expect(slugOf('../../etc/passwd\n换行')).toBe('etcpasswd换行')
    expect(slugOf('////')).toBe('一条')
    expect(Array.from(slugOf('一二三四五六七八九十一二三四五六七八')).length).toBe(16)
  })
})

describe('首审后补的回归', () => {
  it('R1 带引号的值整段打掉：空格、分号、转义引号、短前缀', () => {
    for (const s of [
      'password="SyntheticLead99 SyntheticFragment99"',
      'password="abc SyntheticFragment99"',
      "token='part1;part2;SyntheticTail99'",
      'secret="esc\\"aped SyntheticTail99"',
      '{"api_key": "abc SyntheticTail99"}'
    ]) {
      const out = redact(s)
      expect(out, s).not.toContain('SyntheticTail99')
      expect(out, s).not.toContain('SyntheticFragment99')
      expect(out, s).not.toContain('SyntheticLead99')
      expect(out, s).toContain(MASK)
    }
  })

  it('R2 多行和带结构的对话：返回的、落盘的、重读的三者一致，不少半截、不变坏行', () => {
    const dir = emp()
    const a = appendEntry(dir, '你', 'token: abcdefgh12345\n第二行普通中文')
    const b = appendEntry(dir, '过程', { output: { token: 123456789 }, 说明: '跑完了' })
    const { entries, bad } = readLog(dir)
    expect(bad).toBe(0)
    expect(entries[0]!.内容).toEqual(a.内容)
    expect(String(entries[0]!.内容)).toContain('第二行普通中文')
    expect(String(entries[0]!.内容)).not.toContain('abcdefgh12345')
    expect(entries[1]!.内容).toEqual(b.内容)
  })

  it('R3 序号不是正的安全整数算坏行；同一段里乱序按序号排', () => {
    const dir = emp()
    fs.mkdirSync(path.join(dir, '对话'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, '对话', '0001.jsonl'),
      ['{"序号":2,"时间":"t","类":"你","内容":"二"}', '{"序号":1,"时间":"t","类":"你","内容":"一"}', '{"序号":1e309,"时间":"t","类":"你","内容":"坏"}'].join('\n') + '\n'
    )
    const r = readLog(dir)
    expect(r.entries.map((e) => e.内容)).toEqual(['一', '二'])
    expect(r.bad).toBe(1)
    expect(readLog(dir, { limit: 1 }).entries.map((e) => e.内容)).toEqual(['二'])
    expect(appendEntry(dir, '你', '三').序号).toBe(3)
  })

  it('R4 一段里条数很多仍能接着写（不把整段序号当参数展开）', () => {
    const dir = emp()
    fs.mkdirSync(path.join(dir, '对话'), { recursive: true })
    const n = 200000
    const lines: string[] = []
    for (let i = 1; i <= n; i++) lines.push(`{"序号":${i},"时间":"t","类":"你","内容":"x"}`)
    fs.writeFileSync(path.join(dir, '对话', '0001.jsonl'), lines.join('\n') + '\n')
    expect(appendEntry(dir, '你', '接着写').序号).toBe(n + 1)
    expect(readLog(dir, { limit: 200 }).entries).toHaveLength(200)
  })

  it('R5 一段对话整段读不出（是个文件夹），报出来，别的段照常', () => {
    const dir = emp()
    fs.mkdirSync(path.join(dir, '对话', '0001.jsonl'), { recursive: true })
    fs.writeFileSync(path.join(dir, '对话', '0002.jsonl'), '{"序号":1,"时间":"t","类":"你","内容":"还在"}\n')
    const r = readLog(dir)
    expect(r.entries.map((e) => e.内容)).toEqual(['还在'])
  })
})

describe('复查后补的回归', () => {
  it('R12 跨行的引号值整段打；token: 后面换行不误打下一行；结构里字段名像钥匙的值打掉', () => {
    const out = redact('password="SyntheticLine1\nSyntheticLine2"')
    expect(out).not.toContain('SyntheticLine1')
    expect(out).not.toContain('SyntheticLine2')
    expect(redact('token:\n下一步点击')).toBe('token:\n下一步点击')
    const dir = emp()
    appendEntry(dir, '过程', { output: { token: 'abcdSynthetic99', 次数: 3, api_key: 12345678 } })
    const raw = fs.readFileSync(path.join(dir, '对话', '0001.jsonl'), 'utf8')
    expect(raw).not.toContain('abcdSynthetic99')
    expect(raw).not.toContain('12345678')
    expect(raw).toContain('"次数":3')
  })
})

describe('体检后补的回归', () => {
  it('R16 字段名像钥匙的数组、对象里每个值都打掉；token: 下一行带引号的普通文字不被吞', () => {
    const dir = emp()
    appendEntry(dir, '过程', { output: { token: ['SyntheticArr1', 'SyntheticArr2'], tokens: { a: 'SyntheticObj1' } } })
    const raw = fs.readFileSync(path.join(dir, '对话', '0001.jsonl'), 'utf8')
    for (const s of ['SyntheticArr1', 'SyntheticArr2', 'SyntheticObj1']) expect(raw).not.toContain(s)
    expect(redact('token:\n"下一步点击保存"')).toBe('token:\n"下一步点击保存"')
  })
})

it('流读归档跳过超长行，不误标完成，也不丢后面正常的记录', async () => {
  const dir = emp()
  appendEntry(dir, '标记', '开始')
  const file = path.join(dir, '对话', '0001.jsonl')
  const block = Buffer.alloc(1024 * 1024, 120)
  for (let n = 0; n < 33; n++) fs.appendFileSync(file, block)
  fs.appendFileSync(file, '\n' + JSON.stringify({ 序号: 3, 时间: '2026-12-14', 类: '标记', 内容: '结束' }))
  const size = fs.statSync(file).size
  const seen: number[] = []
  const result = await forEachLogEntry(dir, entry => seen.push(entry.序号))
  expect(result.ok).toBe(false)
  expect(result.errors).toHaveLength(1)
  expect(seen).toEqual([1, 3])
  expect(fs.statSync(file).size).toBe(size)
})
