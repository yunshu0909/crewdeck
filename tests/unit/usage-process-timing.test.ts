import { describe, expect, it, vi } from 'vitest'
import { tempPlace } from './helpers'
import { UsageProcesses } from '../../src/main/usage/processes'

// 只给默认路径注入「等 ps」和「解析输出」两段独立的耗时。
vi.mock('../../src/main/tasks/processes', () => ({
  snapshotOutputAsync: vi.fn(async () => {
    await new Promise((resolve) => setTimeout(resolve, 600))
    return 'raw ps output'
  }),
  parseRows: vi.fn(() => {
    const until = Date.now() + 60
    while (Date.now() < until) {
      // 模拟主线程同步解析 ps 输出
    }
    return []
  })
}))

describe('用量看进程计时', () => {
  it('解析 ps 输出的同步耗时算进自检，等子进程的时间不算', async () => {
    const place = tempPlace()
    const proc = new UsageProcesses({
      place,
      now: () => new Date('2026-12-02T11:00:02+08:00'),
      env: { ...process.env },
      home: place.root
    })
    const started = Date.now()
    const result = await proc.poll()
    expect(Date.now() - started).toBeGreaterThanOrEqual(590)
    // 60 毫秒解析要算进来；600 毫秒等待要扣掉。两段差得远：机器忙时解析那段被别的进程抢占拉长几百毫秒，也分得清（#52）
    expect(result.毫秒).toBeGreaterThanOrEqual(50)
    expect(result.毫秒).toBeLessThan(500)
  })
})
