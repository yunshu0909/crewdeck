import { expect, test } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { buildInstructions } from '../../src/main/brains/instructions'
import { redact, redactOutput } from '../../src/main/conversation/redact'
import { appendEntry } from '../../src/main/conversation/log'
import { addMemory } from '../../src/main/memory/store'
import { writeBook } from '../../src/main/tasks/ledger'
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
    write: async (key: string, s: string) => { entries.set(key, s) },
    remove: async (key: string) => { entries.delete(key) }
  }
}
const input = (secret: string) => ({ name: '语音服务', variable, secret })
const mask = '••••（已打码）'

test('对话、原始报错、命令、记忆、交接、台账写盘前打码，换删后仍保护旧进程', async () => {
  const { ApiKeys } = await import('../../src/main/api-keys/store')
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
  const { ApiKeys } = await import('../../src/main/api-keys/store')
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
  const { safeStream } = await import('../../src/main/api-keys/mask')
  const { ApiKeys } = await import('../../src/main/api-keys/store')
  const { keyRequest } = await import('../../src/main/api-keys/request')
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
