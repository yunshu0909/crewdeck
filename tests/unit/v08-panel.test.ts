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
  it('U1 通知开关默认全开；写了读得回；坏文件当默认；只认三个开关', () => {
    const { state } = tempPlace()
    expect(readNotify(state)).toEqual({ 问了你: true, 做完了: true, 程序坞: true })
    expect(writeNotify(state, { 做完了: false, 别的: 1 })).toEqual({ 问了你: true, 做完了: false, 程序坞: true })
    expect(readNotify(state).做完了).toBe(false)
    expect(Object.keys(JSON.parse(fs.readFileSync(path.join(state, '设置.json'), 'utf8')).通知).sort()).toEqual(['做完了', '程序坞', '问了你'].sort())
    fs.writeFileSync(path.join(state, '设置.json'), '{ 坏了')
    expect(readNotify(state)).toEqual({ 问了你: true, 做完了: true, 程序坞: true })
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

it('H7 已有名单、重读、最近一次变化、登录恢复和到期，坏文件不替换上次快照', async () => {
  const { profileHelpers } = await import('../../src/main/helpers/profile')
  const { ModelCatalog } = await import('../../src/main/tasks/models')
  const place = tempPlace()
  const dir = writeEmployee(place.root, '甲', goodConfig())
  const file = path.join(dir, '帮手名单.md')
  const catalog = new ModelCatalog(place.state)
  const view = (offset = 0) => profileHelpers(place, '甲', new Date(fs.statSync(file).mtimeMs + offset), catalog, (_, s) => s)
  const changed = (offset = 0) => view(offset).名单.filter(r => r.刚改).map(r => r.名字)
  const row = '- Carbon · agy · gemini-4-carbon · high · 审核'
  fs.writeFileSync(file, row)
  expect(changed()).toEqual([])
  fs.writeFileSync(file, row + '\n- 自己 · 沟通')
  fs.utimesSync(file, 1700000000.1239, 1700000000.1239)
  expect(changed()).toEqual(['自己'])
  const note = (登录: string) => catalog.noteInfo({ 脑: 'agy', 版本: '假版本', 程序: '假程序', 计费: '账号额度', 登录, 目录已加载: false })
  note('没登录')
  expect(view().名单.map(r => !!r.没登录)).toEqual([true, false])
  note('Google 账号')
  expect(view().名单[0]?.没登录).toBeFalsy()
  fs.writeFileSync(file, Buffer.from([0xff]))
  expect(view().问题).toContain('读不出')
  fs.writeFileSync(file, row.replace('审核', '改稿') + '\n- 自己 · 沟通')
  fs.utimesSync(file, 1700000100.1239, 1700000100.1239)
  expect(changed()).toEqual(['Carbon'])
  expect(changed(1799999)).toEqual(['Carbon'])
  expect(changed(1800000)).toEqual([])
  const later = new Date(fs.statSync(file).mtimeMs + 1801000)
  fs.utimesSync(file, later, later)
  expect(changed()).toEqual([]) // 只动文件时间，不让旧标记复活
  fs.writeFileSync(file, row)
  expect(changed()).toEqual(['Carbon'])
  expect(fs.readFileSync(file, 'utf8')).toBe(row)
})

it('H7 Claude 官方没登录时，只对官方模型标记，第三方模型不受影响', async () => {
  const { profileHelpers } = await import('../../src/main/helpers/profile')
  const { ModelCatalog } = await import('../../src/main/tasks/models')
  const place = tempPlace()
  const dir = writeEmployee(place.root, '甲', goodConfig())
  fs.writeFileSync(path.join(dir, '帮手名单.md'), [
    '- 官方 · claude · opus · 审核',
    '- 第三方 · claude · deepseek/deepseek-flash · 写稿'
  ].join('\n'))
  const catalog = new ModelCatalog(place.state)
  const note = (登录: string) => catalog.noteInfo({ 脑: 'claude', 版本: '测试', 程序: '假程序', 计费: '订阅', 登录 })
  note('没登录')
  try {
    const { 名单 } = profileHelpers(place, '甲', new Date(), catalog, (_, text) => text)
    expect(名单.map(row => [row.模型, !!row.没登录])).toEqual([['opus', true], ['deepseek/deepseek-flash', false]])
  } finally {
    note('已登录')
  }
})
