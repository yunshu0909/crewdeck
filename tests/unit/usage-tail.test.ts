import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { tempPlace } from './helpers'
import { rememberCloneOwner } from '../../src/main/clones/store'
import { ledgerFile } from '../../src/main/usage/day'
import { backfillSessions, readLedger } from '../../src/main/usage/ledger'
import { ingestReceipts, receiptsDir } from '../../src/main/usage/receipts'

const now = new Date('2026-12-08T12:00:00+08:00')
const ids = ['6f1c2b8e-1111-4a2b-9c3d-0123456789ab', '6f1c2b8e-2222-4a2b-9c3d-0123456789ab']
const employee = { 员工: '甲', 员工身份: 'owner', 名字: '甲' }
const entry = (会话号: string) => JSON.stringify({ ...employee, 时间: now.toISOString(), 大脑: 'claude', 会话号, 来路: '另起命令行' })

function makeReceipts(place: ReturnType<typeof tempPlace>): string {
  const dir = receiptsDir(place, employee.员工身份)
  fs.mkdirSync(dir, { recursive: true })
  for (const [i, 会话号] of ids.entries()) fs.writeFileSync(path.join(dir, `${i}.json`), JSON.stringify({ 大脑: 'claude', 会话号 }))
  return dir
}

it('A52 已收空的 100 个旧分身回执目录不额外读 6000 行会话账', () => {
  const place = tempPlace()
  const file = ledgerFile(place)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const original = Array.from({ length: 6000 }, (_, i) => entry(`history-${i}`)).join('\n') + '\n'
  fs.writeFileSync(file, original)
  for (let i = 0; i < 100; i++) {
    const identity = `old-clone-${i}`
    rememberCloneOwner(place, { id: `.clone-00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, identity, ownerId: '甲', ownerDir: place.root, number: i + 2, dir: place.root })
    fs.mkdirSync(receiptsDir(place, identity), { recursive: true })
  }
  const read = vi.spyOn(fs, 'readFileSync')
  try {
    expect(backfillSessions(place, { now })).toHaveLength(6000)
    const reads = read.mock.calls.filter(([arg]) => arg === file).length
    console.log('A52 100 个空目录，读整账次数', reads)
    expect(reads).toBe(2)
    expect(fs.readFileSync(file, 'utf8')).toBe(original)
  } finally {
    read.mockRestore()
  }
})

it('A51 文件无法读写时保留回执，恢复后重收', () => {
  const place = tempPlace()
  const dir = makeReceipts(place)
  fs.mkdirSync(ledgerFile(place))
  ingestReceipts(place, employee, now)
  expect(fs.readdirSync(dir).sort()).toEqual(['0.json', '1.json'])
  fs.rmdirSync(ledgerFile(place))
  ingestReceipts(place, employee, now)
  expect(readLedger(place).map((row) => row.会话号).sort()).toEqual([...ids].sort())
  expect(fs.readdirSync(dir)).toEqual([])
})

it.each([entry(ids[0]!), entry(ids[0]!) + '\n{"会话号":'])('A51 账尾缺换行或部分追加，重试保留前缀并补齐会话', (prefix) => {
  const place = tempPlace()
  const dir = makeReceipts(place)
  const file = ledgerFile(place)
  fs.writeFileSync(file, prefix)
  ingestReceipts(place, employee, now)
  const raw = fs.readFileSync(file, 'utf8')
  expect(raw.startsWith(prefix + '\n')).toBe(true)
  expect(readLedger(place).map((row) => row.会话号).sort()).toEqual([...ids].sort())
  expect(fs.readdirSync(dir)).toEqual([])
})

it('A51 已有账在写入时读不出，不能当作空账，也不删回执', () => {
  const place = tempPlace()
  const dir = makeReceipts(place)
  const file = ledgerFile(place)
  const original = entry(ids[0]!) + '\n'
  fs.writeFileSync(file, original)
  const read = fs.readFileSync
  const spy = vi.spyOn(fs, 'readFileSync').mockImplementation(((arg: Parameters<typeof read>[0], ...args: unknown[]) => {
    if (arg === file || (typeof arg === 'number' && fs.fstatSync(arg).ino === fs.statSync(file).ino)) {
      throw new Error('演练：会话账暂时读不出')
    }
    return Reflect.apply(read, fs, [arg, ...args])
  }) as typeof read)
  try {
    ingestReceipts(place, employee, now)
    expect(fs.readdirSync(dir).sort()).toEqual(['0.json', '1.json'])
  } finally {
    spy.mockRestore()
  }
  expect(fs.readFileSync(file, 'utf8')).toBe(original)
  ingestReceipts(place, employee, now)
  expect(readLedger(place).map((row) => row.会话号).sort()).toEqual([...ids].sort())
  expect(fs.readdirSync(dir)).toEqual([])
})

it('A51 单份分身证据写不进时留待重收，其余回执照常入账', () => {
  const place = tempPlace()
  const dir = makeReceipts(place)
  const clone = { ...employee, 员工: '.clone-00000000-0000-4000-8000-000000000001' }
  const hash = (text: string) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 32)
  const blocked = path.join(place.state, '分身', '会话', hash(clone.员工身份), hash('claude:' + ids[0]) + '.json')
  fs.mkdirSync(blocked, { recursive: true })
  ingestReceipts(place, clone, now)
  expect(readLedger(place).map((row) => row.会话号)).toEqual([ids[1]])
  expect(fs.readdirSync(dir)).toEqual(['0.json'])
  fs.rmdirSync(blocked)
  ingestReceipts(place, clone, now)
  expect(readLedger(place).map((row) => row.会话号)).toEqual([ids[1], ids[0]])
  expect(fs.readdirSync(dir)).toEqual([])
})
