import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CodexBrain } from '../../src/main/brains/codex'
import { readLog } from '../../src/main/conversation/log'
import { acceptGuard } from '../../src/main/employees/guard'
import { Relay } from '../../src/main/relay'
import { readNotify, writeNotify } from '../../src/main/settings'
import { FAKE_CODEX, fakeEnv, until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// 0.8 第 2 件：设置读写（U1）、连按两下停下不误停下一轮（U2）

let relay: Relay | undefined
afterEach(() => relay?.shutdown())

describe('0.8 设置和停下', () => {
  it('U1 通知开关默认全开；写了读得回；坏文件当默认；只认四个开关', () => {
    const { state } = tempPlace()
    expect(readNotify(state)).toEqual({ 问了你: true, 做完了: true, 出错: true, 程序坞: true })
    expect(writeNotify(state, { 做完了: false, 别的: 1 })).toEqual({ 问了你: true, 做完了: false, 出错: true, 程序坞: true })
    expect(readNotify(state).做完了).toBe(false)
    expect(Object.keys(JSON.parse(fs.readFileSync(path.join(state, '设置.json'), 'utf8')).通知).sort()).toEqual(['做完了', '出错', '程序坞', '问了你'].sort())
    fs.writeFileSync(path.join(state, '设置.json'), '{ 坏了')
    expect(readNotify(state)).toEqual({ 问了你: true, 做完了: true, 出错: true, 程序坞: true })
  })

  it('U2 连按两下停下：到点关掉的计时只有一个、这一轮收尾就清掉，不会误停下一轮', async () => {
    const place = tempPlace()
    const dir = writeEmployee(place.root, '甲', goodConfig({ 名字: '甲', 工作目录: '{根}/项目' }))
    acceptGuard(place, '甲')
    fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
    const f = fakeEnv()
    relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, f.env), () => undefined, { stopTimeoutMs: 400 })
    const marks = () => readLog(dir).entries.filter((e) => e.类 === '标记').map((e) => e.内容)
    await relay.send('甲', '第一轮慢慢说')
    await relay.stop('甲')
    await relay.stop('甲')
    await until(() => relay!.status('甲') === '空闲')
    await relay.send('甲', '第二轮慢慢说')
    await new Promise((r) => setTimeout(r, 900))
    expect(relay.status('甲')).toBe('在干活')
    expect(marks()).not.toContain('停不下来，关掉了大脑')
    await relay.stop('甲')
    await until(() => relay!.status('甲') === '空闲')
  })
})
