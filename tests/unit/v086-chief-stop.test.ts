import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CodexBrain } from '../../src/main/brains/codex'
import { readLog } from '../../src/main/conversation/log'
import { acceptGuard } from '../../src/main/employees/guard'
import { Relay } from '../../src/main/relay'
import { FAKE_CODEX, fakeEnv, until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// 0.8.7 第 3 件（#9）复查意见 4：旧总管停不下来时文件夹被挪走/换掉，
// 到点照样关掉旧进程、放开状态，不把旧那一轮写进（新）档案。

let relay: Relay | undefined
afterEach(() => relay?.shutdown())

describe('0.8.7 叫回总管：旧实例还在干活', () => {
  it('S1 停不下来时把文件夹挪走再放回：到点关掉旧进程、状态放开、还能再发', async () => {
    const place = tempPlace()
    const f = fakeEnv()
    const dir = writeEmployee(place.root, '甲', goodConfig({ 工作目录: '{根}/项目' }), '我是甲')
    acceptGuard(place, '甲')
    fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
    const make = () => {
      const b = new CodexBrain(FAKE_CODEX, f.env)
      b.interrupt = async () => undefined // 不理停下
      return b
    }
    relay = new Relay(place, make, () => undefined, { stopTimeoutMs: 300 })
    const kinds = () => readLog(dir).entries.map((e) => `${e.类}:${String(e.内容)}`)
    await relay.send('甲', '慢慢说')
    await until(() => kinds().includes('标记:开始'))
    await relay.stop('甲')
    const away = `${dir}-挪走`
    fs.renameSync(dir, away)
    await until(() => relay!.status('甲') === '空闲', 4000)
    fs.renameSync(away, dir)
    expect(relay.status('甲')).toBe('空闲')
    await relay.send('甲', '你好')
    await until(() => kinds().includes('员工:收到：你好'), 4000)
    await until(() => kinds().includes('标记:结束'))
    expect(relay.status('甲')).toBe('空闲')
  })
})