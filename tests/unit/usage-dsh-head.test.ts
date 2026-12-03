import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { tempPlace } from './helpers'
import { emptyState } from '../../src/main/usage/day'
import { discoverDsh, readDshFile } from '../../src/main/usage/dsh'
import { collectGarbage } from '../../src/main/usage/gc'
import type { LedgerEntry } from '../../src/main/usage/types'

vi.mock('../../src/main/usage/gc', () => ({ collectGarbage: vi.fn() }))

afterEach(() => {
  vi.restoreAllMocks()
})

const ledgerEntry = (session: string): LedgerEntry => ({
  时间: '2026-12-02T10:00:00+08:00',
  员工: 'emp1',
  员工身份: 'id-甲',
  名字: '甲',
  大脑: 'dsh',
  会话号: session,
  来路: '主对话'
})

function zstdFile(file: string, frames: Buffer[]): string {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, Buffer.concat(frames))
  return file
}

describe('DSH 发现只读会话日志的头', () => {
  it('大日志也只读文件头，并且认得会话头', () => {
    const place = tempPlace()
    const root = path.join(place.state, 'dsh', 'home', 'sessions')
    const file = path.join(root, 'cwd', 'sess-unrelated', 'session.v4.jsonl.zstd')
    const header = Buffer.from(JSON.stringify({ type: 'session', id: 'unrelated', cwd: '/tmp/x' }) + '\n')
    // 用随机字节当后续帧，压缩后不会缩水：整份远大于 4 KB，首帧仍只有几十字节。
    const body = Array.from({ length: 8 }, () =>
      zstdCompressSync(Buffer.concat([Buffer.from('{"type":"user/message"}\n'), crypto.randomBytes(16 * 1024)])))
    zstdFile(file, [zstdCompressSync(header), ...body])

    const realOpen = fs.openSync.bind(fs)
    const realRead = fs.readSync.bind(fs)
    const watched = new Set<number>()
    let bytes = 0
    vi.spyOn(fs, 'openSync').mockImplementation((...args: Parameters<typeof fs.openSync>) => {
      const fd = realOpen(...args)
      if (args[0] === file) watched.add(fd as number)
      return fd
    })
    vi.spyOn(fs, 'readSync').mockImplementation((...args: Parameters<typeof fs.readSync>) => {
      const got = realRead(...args)
      if (watched.has(args[0] as number)) bytes += got
      return got
    })

    const found = discoverDsh([root], [ledgerEntry('unrelated')], emptyState())

    expect(found.错误).toEqual([])
    expect(found.在.has('unrelated')).toBe(true)
    expect(bytes).toBeGreaterThan(0)
    expect(bytes).toBeLessThan(8 * 1024)
  })
})

describe('DSH 逐帧读', () => {
  it('回收计数跨文件累计，短日志也不会一轮都不收', () => {
    vi.mocked(collectGarbage).mockClear()
    const place = tempPlace()
    const root = path.join(place.state, 'dsh', 'home', 'sessions')
    const frame = () => zstdCompressSync(Buffer.from(JSON.stringify({ type: 'user/message' }) + '\n'))
    const first = zstdFile(path.join(root, 'a', 'session.v4.jsonl.zstd'), Array.from({ length: 60 }, frame))
    const second = zstdFile(path.join(root, 'b', 'session.v4.jsonl.zstd'), Array.from({ length: 60 }, frame))

    let lines = 0
    for (const file of [first, second]) {
      const read = readDshFile(file)
      expect(read.error).toBeUndefined()
      for (const line of read.lines) {
        expect(line).toContain('user/message')
        lines += 1
      }
    }

    expect(lines).toBe(120)
    expect(collectGarbage).toHaveBeenCalledTimes(1)
  })

  it('比读块还大的单帧不被当成坏数据截断', () => {
    const place = tempPlace()
    const root = path.join(place.state, 'dsh', 'home', 'sessions')
    // base64 里没有换行，整帧只有一行；随机内容压缩后约 8 MB，旧版「残块超过 4 MB 就收尾」会把它截断。
    const noise = crypto.randomBytes(8 * 1024 * 1024).toString('base64')
    const payload = Buffer.from(`{"type":"assistant/message","data":"${noise}"}\n`)
    const file = zstdFile(path.join(root, 'big', 'session.v4.jsonl.zstd'), [zstdCompressSync(payload)])

    const lines = [...readDshFile(file).lines]

    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('assistant/message')
  })
})