import { expect, test, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { buildInstructions } from '../../src/main/brains/instructions'
import { redact, redactOutput } from '../../src/main/conversation/redact'
import { appendEntry } from '../../src/main/conversation/log'
import { addMemory } from '../../src/main/memory/store'
import { ApiKeys } from '../../src/main/api-keys/store'
import { maskFields, protect, safeStream } from '../../src/main/api-keys/mask'
import { keyRequest } from '../../src/main/api-keys/request'
import { readBook, writeBook, type TaskBook } from '../../src/main/tasks/ledger'
import { writeHandoff } from '../../src/main/handoff/build'

test('新老员工的规矩里有请存格式和不可打印的说明', () => {
  const text = buildInstructions({ 名字: '甲', 头衔: '', 我是谁: '', 文件夹: '/a', 工作目录: '/b', 方法: [], 记忆: [] })
  expect(text).toContain('存一把密钥：')
  expect(text).toContain('不许打印')
})

const variable = 'VOICE_API_KEY'
const value = () => randomUUID()
const temporary = () => fs.mkdtempSync(path.join(os.tmpdir(), 'api-keys-'))
const fake = () => {
  const entries = new Map<string, string>()
  return {
    read: async (key: string) => entries.get(key),
    write: async (key: string, s: string, replace: boolean) => {
      if (replace !== entries.has(key)) return replace ? 'missing' as const : 'duplicate' as const
      entries.set(key, s)
    },
    remove: async (key: string) => { if (!entries.delete(key)) return 'missing' as const }
  }
}
const input = (secret: string) => ({ name: '语音服务', variable, secret })
const mask = '••••（已打码）'

test('对话、原始报错、命令、记忆、交接、台账写盘前打码，换删后仍保护旧进程', async () => {
  const dir = temporary()
  const keys = new ApiKeys(dir, fake())
  await keys.load()
  const secret = value()
  const row = await keys.save(input(secret))
  expect(keys.environment()[variable] === secret).toBe(true)
  expect(redactOutput(secret) === mask).toBe(true)
  expect(redact('token=' + secret).includes(mask)).toBe(true)
  appendEntry(dir, '员工', secret, undefined, { 原文: secret })
  addMemory(dir, '演练 ' + secret)
  writeHandoff(dir, secret, { dir, 名字: '甲', 原因: '换大脑', 到: 'codex' })
  writeBook(dir, { 版本: 1, 内部已接: 0, 已纠正: false, 活: [{
    UUID: randomUUID(), 编号: 1, 标题: '演练', 交代: secret, 方式: '只读', 状态: '排队', 子轮: 1, 已交给: 0, 顺序: 1
  }] })
  for (const file of fs.readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    const f = path.join(dir, file)
    if (fs.statSync(f).isFile()) expect(fs.readFileSync(f).includes(secret)).toBe(false)
  }
  const short = value().slice(0, 4)
  const next = await keys.save({ ...input(short), expected: row.time })
  expect(next.tail === '').toBe(true)
  expect(redact(short) === mask && redact('prefix' + short) !== 'prefix' + mask).toBe(true)
  await keys.delete(variable, next.time)
  expect(variable in keys.environment()).toBe(false)
  expect(redact(secret) === mask).toBe(true)
})

test('并发新增只有一次成功，拒绝读取后重试，写删失败保留原记录，损坏目录不覆盖', async () => {
  const dir = temporary()
  const vault = fake()
  const keys = new ApiKeys(dir, vault)
  await keys.load()
  const result = await Promise.allSettled([keys.save(input(value())), keys.save(input(value()))])
  expect(result.filter(x => x.status === 'fulfilled')).toHaveLength(1)
  const { read } = vault
  vault.read = async () => { throw new Error() }
  const restarted = new ApiKeys(dir, vault)
  await restarted.load()
  expect(restarted.list()[0]?.unreadable).toBe(true)
  expect(!!restarted.environment()[variable]).toBe(false)
  vault.read = read
  await restarted.retry(variable)
  const row = restarted.list()[0]!
  expect(row.unreadable).toBeFalsy()
  vault.write = vault.remove = async () => { throw new Error() }
  await expect(restarted.save({ ...input(value()), expected: row.time })).rejects.toThrow()
  await expect(restarted.delete(variable, row.time)).rejects.toThrow()
  expect(restarted.list()[0]?.time).toBe(row.time)
  fs.writeFileSync(path.join(dir, 'API密钥.json'), '[]?')
  const broken = new ApiKeys(dir, vault)
  await broken.load()
  await expect(broken.save(input(value()))).rejects.toThrow(/清单/)
})

test('分段回声不发半截，旧说明有更新；非法请存、带值和过期卡都不能写', async () => {
  const { instructionSections, changedInstructionNotice } = await import('../../src/main/brains/instructions')
  const sections = instructionSections({ 名字: '甲', 头衔: '', 我是谁: '', 文件夹: '/a', 工作目录: '/b', 方法: [], 记忆: [] })
  expect(changedInstructionNotice({ 规矩: '旧版' }, sections)).toContain('存一把密钥：')
  const keys = new ApiKeys(temporary(), fake())
  await keys.load()
  const secret = value()
  const first = await keys.save(input(secret))
  for (let i = 1; i < secret.length; i++) expect(safeStream(secret.slice(0, i)) === '').toBe(true)
  expect(safeStream(secret) === mask).toBe(true)
  const marker = '存一把密钥：语音服务 · '
  expect(keyRequest(marker + 'PATH', keys).request).toBeUndefined()
  expect(keyRequest(marker + variable + ' · ' + secret, keys).request === undefined).toBe(true)
  const card = keyRequest(marker + variable, keys).request!
  expect(card.previous).toBe('语音服务')
  await keys.save({ ...input(value()), expected: first.time })
  await expect(keys.save({ ...card, secret: value() })).rejects.toThrow(/已变/)
})

test('清单仍在但条目丢失：重存、再丢失、仅移除登记、再新增', async () => {
  const dir = temporary()
  const vault = fake()
  const first = await new ApiKeys(dir, vault).save(input(value()))
  await vault.remove(variable)
  const keys = new ApiKeys(dir, vault)
  await keys.load()
  expect(keys.list()[0]?.missing).toBe(true)
  expect(keys.environment()[variable]).toBeUndefined()
  const secret = value()
  const next = await keys.save({ ...input(secret), expected: first.time })
  expect(keys.environment()[variable] === secret).toBe(true)
  expect(keys.list()[0]?.missing).toBeFalsy()
  await expect(keys.delete(variable, first.time)).rejects.toThrow(/已变/)
  await vault.remove(variable)
  const again = new ApiKeys(dir, vault)
  await again.load()
  expect(again.list()[0]?.missing).toBe(true)
  const remove = vi.spyOn(vault, 'remove')
  await again.delete(variable, next.time)
  expect(remove).not.toHaveBeenCalled()
  expect(again.list()).toEqual([])
  await again.save(input(value()))
  const check = new ApiKeys(dir, vault)
  await check.load()
  expect(check.list()[0]?.unreadable).toBe(false)
})

test('拒绝或临时失败不能清理或重存，重试确认缺失后可清理', async () => {
  const dir = temporary()
  const vault = fake()
  const first = await new ApiKeys(dir, vault).save(input(value()))
  const { read } = vault
  vault.read = async () => { throw new Error('denied') }
  const keys = new ApiKeys(dir, vault)
  await keys.load()
  expect(keys.list()[0]?.missing).toBeFalsy()
  await expect(keys.delete(variable, first.time)).rejects.toThrow(/重试/)
  await expect(keys.save({ ...input(value()), expected: first.time })).rejects.toThrow(/重试/)
  await expect(keys.retry(variable)).rejects.toThrow(/读不出/)
  expect(keys.list()[0]?.time).toBe(first.time)
  await vault.remove(variable)
  vault.read = read
  await keys.retry(variable)
  expect(keys.list()[0]?.missing).toBe(true)
  await keys.delete(variable, first.time)
})

test('钥匙串写后中断留下同名项，设置和请存卡都能补齐清单，重启仍可用', async () => {
  const dir = temporary()
  const vault = fake()
  for (const viaCard of [false, true]) {
    await vault.write(variable, value(), false)
    const keys = new ApiKeys(dir, vault)
    await keys.load()
    const secret = value()
    const card = keyRequest('存一把密钥：语音服务 · ' + variable, keys).request!
    const row = await keys.save(viaCard ? { ...card, secret } : input(secret))
    const restored = new ApiKeys(dir, vault)
    await restored.load()
    expect(restored.environment()[variable] === secret).toBe(true)
    await restored.delete(variable, row.time)
  }
})

test('清单改名失败，保住原件和钥匙串旧值，包括本地没有登记的残留', async () => {
  const dir = temporary()
  const vault = fake()
  const keys = new ApiKeys(dir, vault)
  const old = value()
  await vault.write(variable, old, false)
  const file = path.join(dir, 'API密钥.json')
  for (const action of ['补登记', '换', '删']) {
    const row = keys.list()[0]
    const before = fs.existsSync(file) ? fs.readFileSync(file) : undefined
    const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error() })
    try {
      await expect(action === '删' ? keys.delete(variable, row!.time) :
        keys.save({ ...input(value()), expected: row?.time })).rejects.toThrow(/没能更新/)
    } finally {
      rename.mockRestore()
    }
    expect((await vault.read(variable)) === old).toBe(true)
    expect(fs.existsSync(file) ? fs.readFileSync(file) : undefined).toEqual(before)
    if (!row) await keys.save(input(old))
  }
})

const at = '2026-12-14T12:00:00.000Z'
const id = '12345678-abcd-4f83-b000-000000000000'
const cwd = '/work/code/2026/12/claude'
const book = (): TaskBook => ({
  版本: 1, 内部已接: 0, 已纠正: false, 老板上次发话: at, 活: [{
    UUID: id, 编号: 1, 标题: '演练', 交代: '交代', 方式: '只读', 状态: '排队', 子轮: 1, 已交给: 0, 顺序: 1
  }]
})

test('旧台账读出后，拒绝覆盖为无法读回的记录', () => {
  const dir = temporary()
  const file = path.join(dir, '活', '台账.json')
  fs.mkdirSync(path.dirname(file))
  fs.writeFileSync(file, JSON.stringify(book()))
  const existing = readBook(dir)
  const original = fs.readFileSync(file)
  existing.活[0]!.UUID = '损坏'
  expect(() => writeBook(dir, existing)).toThrow(/台账/)
  expect(fs.readFileSync(file).equals(original)).toBe(true)
  expect(readBook(dir)).toEqual(book())
})

test('短值碰撞时台账往返保持结构，正文和多层历史仍打码', async () => {
  const dir = temporary()
  const keys = new ApiKeys(dir, fake())
  const parts = [at.slice(0, 4), at.slice(5, 7), id.split('-')[2]!, 'code', 'codex', 'claude']
  for (const [i, secret] of parts.entries()) await keys.save({ ...input(secret), variable: 'VOICE_KEY_' + i })
  const raw = parts.join(' ')
  const safe = parts.map(() => mask).join(' ')
  const record = (text: string): TaskBook => ({
    ...book(), 活: [{ ...book().活[0]!, 标题: text, 交代: text, 内容: text, 待续: text, 等老板定: text, 结果: text,
      目录: cwd, 接续项目: id, 验收页: cwd + '/index.html', 大脑: 'codex', 实际大脑: 'claude', 模型: 'claude-12',
      会话: { brain: 'claude', id: 'thread-' + id }, 结束: at, 交代于: at, 卡住初见于: at, 卡住复查: { 尝试于: at, 次数: 1 },
      经过: [{ 时间: at, 状态: '在做', 文本: text }], 进度记录: [{ 时间: at, 一句: text }], 重启前: { 题面: text, 待续: text } }]
  })
  writeBook(dir, record(raw))
  expect(readBook(dir)).toEqual(record(safe))
  expect(appendEntry(dir, '员工', raw).内容).toBe(safe)
  expect(addMemory(dir, raw).一句话).toBe(safe)
})

test('界面消息保留标识、切脑选项、时间和路径，正文、错误和未知文字仍打码', async () => {
  const keys = new ApiKeys(temporary(), fake())
  await keys.save(input('claude'))
  for (const part of [at.slice(0, 4), id.split('-')[2]!, 'step-start']) protect(part)
  const msg = { t: 'step-start', itemId: id, 员工: 'claude', 工作目录: cwd, 时间: at, 会话: id,
    大脑: { 脑: 'claude', 模型: 'claude-12' }, 能换成: ['claude'], 现在: 'claude', 请存密钥: { id },
    text: 'claude', 错误: 'claude', 其他: ['claude'], 内容: { 文本: 'claude' } }
  expect(maskFields(msg)).toEqual({ ...msg, text: mask, 错误: mask, 其他: [mask], 内容: { 文本: mask } })
})

test('台账临时文件写不全，原件逐字保留且不留半份文件', () => {
  const dir = temporary()
  writeBook(dir, book())
  const folder = path.join(dir, '活')
  const file = path.join(folder, '台账.json')
  const original = fs.readFileSync(file)
  const write = fs.writeFileSync
  const partial = vi.spyOn(fs, 'writeFileSync').mockImplementationOnce((target, _, options) => write(target, '{', options))
  try {
    expect(() => writeBook(dir, { ...book(), 活: [] })).toThrow(/台账/)
  } finally {
    partial.mockRestore()
  }
  expect(fs.readFileSync(file).equals(original)).toBe(true)
  expect(fs.readdirSync(folder)).toEqual(['台账.json'])
})

test('长值碰到路径时界面仍打码，台账保存拒绝改坏路径', async () => {
  const dir = temporary()
  const secret = value()
  await new ApiKeys(dir, fake()).save(input(secret))
  writeBook(dir, book())
  const next = book()
  next.活[0]!.目录 = '/work/' + secret
  expect(maskFields(next).活[0]!.目录 === '/work/' + mask).toBe(true)
  expect(() => writeBook(dir, next)).toThrow(/台账/)
  expect(readBook(dir)).toEqual(book())
})

test('加载后条目才消失，删除回滚不复活已丢失项，换密钥仍可恢复', async () => {
  const dir = temporary()
  const vault = fake()
  const keys = new ApiKeys(dir, vault)
  const row = await keys.save(input(value()))
  await vault.remove(variable)
  const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error() })
  try {
    await expect(keys.delete(variable, row.time)).rejects.toThrow(/没能更新/)
  } finally {
    rename.mockRestore()
  }
  expect((await vault.read(variable)) === undefined).toBe(true)
  const fresh = value()
  await keys.save({ ...input(fresh), expected: row.time })
  expect((await vault.read(variable)) === fresh).toBe(true)
})

test('覆盖残留项时拒绝授权或替换失败，不补假清单，原值仍在，恢复后能再存', async () => {
  const dir = temporary()
  const vault = fake()
  const keys = new ApiKeys(dir, vault)
  const old = value()
  await vault.write(variable, old, false)
  vi.spyOn(vault, 'read').mockRejectedValueOnce(new Error('denied'))
  await expect(keys.save(input(value()))).rejects.toThrow(/没能更新/)
  const { write } = vault
  vault.write = async (key, s, replace) => {
    if (replace) throw new Error()
    return write(key, s, replace)
  }
  await expect(keys.save(input(value()))).rejects.toThrow(/没能更新/)
  expect(keys.list()).toEqual([])
  expect(fs.readdirSync(dir)).toEqual([])
  expect((await vault.read(variable)) === old).toBe(true)
  vault.write = write
  await keys.save(input(value()))
  expect(keys.list()[0]?.unreadable).toBe(false)
})
