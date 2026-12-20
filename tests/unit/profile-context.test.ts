import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { Brain, BrainEvent } from '../../src/main/brains/types'
import { acceptGuard } from '../../src/main/employees/guard'
import { profileContext } from '../../src/main/profile-context'
import { Relay } from '../../src/main/relay'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

let relay: Relay | undefined
afterEach(async () => { await relay?.shutdown(); relay = undefined })

function office(roster?: string, who = '我是甲员工，负责演练。') {
  const place = tempPlace()
  const dir = writeEmployee(place.root, '甲', goodConfig({ 工作目录: '{根}/项目' }), who)
  fs.mkdirSync(path.join(dir, '方法'), { recursive: true })
  fs.writeFileSync(path.join(dir, '方法', '怎么干活.md'), '先看清再动手。'.repeat(10))
  if (roster !== undefined) fs.writeFileSync(path.join(dir, '帮手名单.md'), roster)
  acceptGuard(place, '甲')
  const starts: string[] = [], sent: string[] = []
  const ends: Array<() => void> = []
  relay = new Relay(place, (_employee, id): Brain => {
    let event: (e: BrainEvent) => void
    return {
      id, onEvent: cb => { event = cb },
      async open() { return { 脑: id, 程序: 'fake', 版本: 'test', 登录: '已登录', 计费: '不知道' } },
      async start(opts) { starts.push(opts.instructions); return { sessionId: 's1', resumed: !!opts.resume } },
      async send(text) { const turnId = String(sent.push(text)); ends.push(() => event({ t: 'turn-end', turnId, 状态: '完成' })); return { turnId } },
      async interrupt() {}, answer() {}, close() {}
    }
  }, () => {})
  return { place, dir, starts, sent, ends }
}

it('DP-CTX-01 面板算的开场字数和新开对话真正交给员工的说明一字不差；各节加换行正好等于总数', async () => {
  const o = office()
  const ctx = profileContext(o.place, relay!, '甲')
  await relay!.send('甲', '你好')
  o.ends[0]!()
  expect(o.starts).toHaveLength(1)
  expect(ctx.开场!.总).toBe(o.starts[0]!.length)
  expect(ctx.开场!.块.reduce((a, b) => a + b.字, 0) + ctx.开场!.换行).toBe(ctx.开场!.总)
  expect(ctx.开场!.块.map(b => b.名)).toContain('身份')
  // 没建过帮手名单：每轮不另附
  expect(ctx.另附).toBe(0)
  // 方法只带位置，全文字数单列
  expect(ctx.方法).toEqual([{ 文件: '怎么干活.md', 字: '先看清再动手。'.length * 10 }])
})

it('DP-CTX-01 建了帮手名单：每轮另附的字数就是附在这句话后面的那段', async () => {
  const o = office('- 自己 · 设计\n')
  const ctx = profileContext(o.place, relay!, '甲')
  await relay!.send('甲', '你好')
  o.ends[0]!()
  expect(ctx.另附).toBeGreaterThan(0)
  expect(o.sent[0]!.slice(-ctx.另附)).toMatch(/^\n\n【Crewdeck 本轮帮手名单，仅供分工，以此为准】\n- 自己 · 设计$/)
})

it('DP-CTX-01 设置有问题读不出开场说明：给「读不到」，不写成 0', () => {
  const o = office()
  fs.writeFileSync(path.join(o.dir, '员工.json'), '{坏的')
  const ctx = profileContext(o.place, relay!, '甲')
  expect(ctx.开场).toBeUndefined()
  expect(ctx.读不到).toBeTruthy()
})

it('审核 1-1 资料面板只读：不建工作目录、不重建坏了的长期页核对记录', () => {
  const o = office()
  fs.writeFileSync(path.join(o.dir, '记忆', '长期要记的.md'), '### 老板的规矩和偏好\n\n### 项目里定下的\n\n### 还生效的委托\n\n### 东西在哪\n')
  const work = path.join(o.place.root, '项目')
  fs.rmSync(work, { recursive: true, force: true })
  const reviews = path.join(o.place.state, '长期页')
  fs.mkdirSync(reviews, { recursive: true })
  const ctx = profileContext(o.place, relay!, '甲')
  expect(ctx.开场).toBeDefined()
  expect(fs.existsSync(work)).toBe(false)
  expect(fs.readdirSync(reviews).filter(f => f.endsWith('.bad'))).toEqual([])
})

it('审核 1-2 长期页读不出（换成了链接）：给「读不到」，不当成没有长期页', () => {
  const o = office()
  const page = path.join(o.dir, '记忆', '长期要记的.md')
  const elsewhere = path.join(o.place.root, '别处.md')
  fs.writeFileSync(elsewhere, '### 老板的规矩和偏好\n')
  fs.symlinkSync(elsewhere, page)
  const ctx = profileContext(o.place, relay!, '甲')
  expect(ctx.开场).toBeUndefined()
  expect(ctx.读不到).toMatch(/长期页读不出来/)
})

it('审核 1-4 面板算另附不记帮手名单指纹，「刚改」留给真正发话那一轮', () => {
  const o = office('- 自己 · 设计\n')
  const snaps = path.join(o.place.state, '帮手名单')
  profileContext(o.place, relay!, '甲')
  expect(fs.existsSync(snaps) ? fs.readdirSync(snaps) : []).toEqual([])
})

it('审核 1-5 我是谁里误贴了密钥样的字：面板字数按打码后算，和真正发出去的一样长', async () => {
  const o = office(undefined, '我是甲员工。别忘了 sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefgh 这串。')
  const ctx = profileContext(o.place, relay!, '甲')
  await relay!.send('甲', '你好')
  o.ends[0]!()
  expect(ctx.开场!.总).toBe(o.starts[0]!.length)
})
