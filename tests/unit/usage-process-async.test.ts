import { execFile, execFileSync } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import { tempPlace } from './helpers'
import { UsageProcesses } from '../../src/main/usage/processes'

// /bin/ps 的假输出：一行一个进程，格式和 parseRows 一致。
const PS_ROWS = [
  '  100     1   100 Wed Dec  2 11:00:00 2026 node',
  '  200   100   100 Wed Dec  2 11:00:01 2026 codex',
  ''
].join('\n')

const ps = vi.hoisted(() => ({ output: '', delay: 120 }))

vi.mock('node:child_process', () => ({
  execFile: vi.fn((_file: string, _args: string[], _opts: unknown, cb: (error: Error | null, out: string) => void) => {
    setTimeout(() => cb(null, ps.output), ps.delay)
  }),
  execFileSync: vi.fn(() => {
    throw new Error('看进程不该同步跑 ps')
  })
}))

const nowAt = (iso: string) => () => new Date(iso)

describe('用量看进程走异步 ps', () => {
  it('默认快照不阻塞主线程，自检毫秒只算真正被占用的时间', async () => {
    ps.output = PS_ROWS
    // 等 ps 的时间放到 600 毫秒，和「被占用」的门槛差得远：机器忙时被别的进程抢占几百毫秒也分得清（#52）
    ps.delay = 600
    const place = tempPlace()
    const proc = new UsageProcesses({
      place,
      now: nowAt('2026-12-02T11:00:02+08:00'),
      env: { ...process.env },
      home: place.root
    })
    let ticks = 0
    const timer = setInterval(() => { ticks += 1 }, 10)
    const started = Date.now()
    const result = await proc.poll()
    clearInterval(timer)
    // 假 ps 要 600 毫秒才回来：这段时间里主线程应该还能跑定时器。
    expect(Date.now() - started).toBeGreaterThanOrEqual(590)
    expect(ticks).toBeGreaterThanOrEqual(3)
    expect(execFile).toHaveBeenCalled()
    expect(execFileSync).not.toHaveBeenCalled()
    expect(result.毫秒).toBeLessThan(300)
    expect(result.认下).toBe(0)
  })

  it('同步慢快照的时间仍算占用；异步快照的等待不算', async () => {
    const place = tempPlace()
    const busy = new UsageProcesses({
      place,
      now: nowAt('2026-12-02T11:00:02+08:00'),
      env: { ...process.env },
      home: place.root,
      snapshot: () => {
        const until = Date.now() + 80
        while (Date.now() < until) {
          // 模拟同步等 ps
        }
        return []
      }
    })
    const blocked = await busy.poll()
    expect(blocked.毫秒).toBeGreaterThanOrEqual(70)

    const waiting = new UsageProcesses({
      place,
      now: nowAt('2026-12-02T11:00:02+08:00'),
      env: { ...process.env },
      home: place.root,
      snapshot: async () => {
        await new Promise((resolve) => setTimeout(resolve, 600))
        return []
      }
    })
    const idle = await waiting.poll()
    expect(idle.毫秒).toBeLessThan(300)
  })
})