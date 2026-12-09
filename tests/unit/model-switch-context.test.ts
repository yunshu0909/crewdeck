import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { BrainId } from '../../src/shared/types'
import { employeeIdentity } from '../../src/main/brains/current'
import { loadSession, saveSession } from '../../src/main/brains/sessions'
import type { Brain, BrainEvent, StartOptions } from '../../src/main/brains/types'
import { appendEntry, readLog } from '../../src/main/conversation/log'
import { type BrainSetting, writeBrainSetting } from '../../src/main/employees/brain-settings'
import { acceptGuard } from '../../src/main/employees/guard'
import type { HandoffRequest } from '../../src/main/handoff/official'
import { parsePick, PickBlocked, ProviderSwitch } from '../../src/main/provider/guard'
import { Relay } from '../../src/main/relay'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

const previous = '之前正在核对订单里的合计数字，尚未完成'
const next = '接着刚才那件事'
const summary = '复核订单金额'
const draft = `## 手上的活
${summary}

## 最近委托和没定的事
确认合计。

## 最近几轮原话
仅交接要点。

## 更多去哪看
本机记录。`

const relays: Relay[] = []
afterEach(() => relays.splice(0).forEach((relay) => relay.shutdown()))

function scene(kind: BrainId = 'claude') {
  const place = tempPlace()
  fs.mkdirSync(path.join(place.root, '演练项目'))
  const dir = writeEmployee(place.root, '甲', goodConfig({ 主脑: kind, 工作目录: '{根}/演练项目' }))
  acceptGuard(place, '甲')
  const starts: StartOptions[] = []
  const sent: { session: string; text: string }[] = []
  const drafts: { brain: BrainId; prompt: string; request: HandoffRequest }[] = []
  const conditions = { lost: false, effortRefused: false, draftsFail: false, oldDraftFails: false, startRefused: false, pickBlocked: false, stale: false, holdReply: false }
  let created = 0
  let duringDraft: ((request: HandoffRequest) => void | Promise<void>) | undefined
  let completeReply: (() => void) | undefined
  const makeRelay = () => {
    const relay = new Relay(place, (_id, brainId): Brain => {
      let consumer: (event: BrainEvent) => void
      let chosen: ReturnType<typeof parsePick>
      let session: string
      let handoff = ''
      return {
        id: brainId,
        get provider() { return chosen?.providerId },
        get providerModel() { return chosen?.modelName },
        async open() { return { 脑: brainId, 登录: '已登录', 程序: '替身', 版本: '替身', 计费: '不知道', 默认模型: 'default-model' } },
        async start(o) {
          starts.push(o)
          chosen = parsePick(o.模型)
          if (chosen && conditions.startRefused) throw new PickBlocked('演练：模型还不可用')
          const resumed = !!o.resume && !conditions.lost
          session = resumed ? o.resume! : `session-${++created}`
          const lazy = o as StartOptions & { prepareHandoffIfNew?: () => Promise<string | undefined> }
          handoff = o.handoffPending ?? (resumed ? '' : await lazy.prepareHandoffIfNew?.() ?? o.handoffIfNew ?? '')
          return { sessionId: session, resumed }
        },
        async stale() { return conditions.stale },
        async setTurnSettings() {
          if (conditions.pickBlocked) throw new PickBlocked('演练：模型还不可用')
          if (sent.at(-1)?.session === session && conditions.effortRefused) {
            conditions.effortRefused = false
            throw new ProviderSwitch('演练：思考档位没有切成功')
          }
        },
        async draftHandoff(prompt, request) {
          drafts.push({ brain: brainId, prompt, request })
          await duringDraft?.(request)
          return conditions.draftsFail || (conditions.oldDraftFails && request.session) ? undefined : draft
        },
        async send(text) {
          sent.push({ session, text: handoff + '\n' + text })
          handoff = ''
          const finish = () => {
            consumer({ t: 'say', itemId: session, text: '收到' })
            consumer({ t: 'turn-end', turnId: session, 状态: '完成' })
          }
          if (conditions.holdReply) completeReply = finish
          else queueMicrotask(finish)
          return { turnId: session }
        },
        onEvent(callback) { consumer = callback },
        close() {},
        async interrupt() {},
        answer() {}
      }
    }, () => undefined)
    relays.push(relay)
    return relay
  }
  let relay = makeRelay()
  return {
    dir, place, starts, sent, drafts, conditions,
    pick(setting: BrainSetting) { writeBrainSetting(dir, kind, setting) },
    restart() { relay.shutdown(); relay = makeRelay() },
    duringDraft(run: (request: HandoffRequest) => void | Promise<void>) { duringDraft = run },
    stop() { return relay.stop('甲') },
    stopProvider() { return relay.stopProvider('deepseek') },
    submit(text: string) { return relay.submit('甲', text) },
    complete() { completeReply?.() },
    say(text: string) { return relay.send('甲', text) },
    log() { return readLog(dir).entries.map((e) => e.内容).join('\n') },
    files() {
      const folder = path.join(dir, '交接')
      return fs.existsSync(folder) ? fs.readdirSync(folder) : []
    },
    oldSession() {
      return loadSession(place.state, dir)?.会话
    },
    requireSession(session: string) { return relay.send('甲', next, undefined, undefined, { 要求会话: session }) }
  }
}

it('1 官方换到第三方只给核对过的摘要，旧官方会话号用于代写', async () => {
  const s = scene()
  await s.say(previous)
  const old = s.oldSession()
  s.pick({ 模型: 'deepseek/deepseek-flash' })
  await s.say(next)
  expect(s.starts.at(-1)?.resume).toBeUndefined()
  expect(s.drafts[0]).toMatchObject({ brain: 'claude', request: { session: old } })
  expect(s.drafts[0]?.prompt).toContain('核对用台账')
  expect(s.sent.at(-1)?.text).toContain(summary)
  expect(s.sent.at(-1)?.text).not.toContain(previous)
  expect(s.sent.filter(({ text }) => text.includes(next))).toHaveLength(1)
  expect(s.files()).toHaveLength(1)
})

it('2 从第三方切回官方用本机已核对的交接线索，第三方原话不回放', async () => {
  const s = scene()
  await s.say(previous)
  s.pick({ 模型: 'deepseek/deepseek-flash' })
  await s.say('第三方轮里的独有内容')
  s.pick({ 模型: 'sonnet' })
  await s.say(next)
  expect(s.starts.at(-1)?.resume).toBeUndefined()
  expect(s.sent.at(-1)?.text).toContain(summary)
  expect(s.sent.at(-1)?.text).not.toContain('第三方轮里的独有内容')
  expect(s.drafts.at(-1)?.prompt).not.toContain('第三方轮里的独有内容')
  expect(s.drafts.at(-1)?.prompt).toContain(summary)
  expect(s.oldSession()).toBe(s.sent.at(-1)?.session)
  const official = s.oldSession()
  s.restart()
  await s.say('再核一遍')
  expect(s.starts.at(-1)?.resume).toBe(official)
  expect(s.sent.at(-1)?.text).not.toContain(summary)
})

it.each([
  ['跨供应商', 'kimi-api/kimi-k2.6'],
  ['同供应商换模型', 'deepseek/deepseek-pro']
])('3 第三方%s，接到摘要并用新会话发送', async (_label, model) => {
  const s = scene()
  await s.say(previous)
  s.pick({ 模型: 'deepseek/deepseek-flash' })
  await s.say('在第一家供应商核对')
  s.pick({ 模型: model })
  await s.say(next)
  expect(s.starts.at(-1)?.resume).toBeUndefined()
  expect(s.sent[1]?.session).not.toBe(s.sent[2]?.session)
  expect(s.sent.at(-1)?.text).toContain(summary)
  expect(s.sent.at(-1)?.text).not.toContain(previous)
})

it('4 第三方切不动档位时重开一次，第一句用新档带交接', async () => {
  const s = scene()
  await s.say(previous)
  s.pick({ 模型: 'deepseek/deepseek-flash', 思考: 'high' })
  await s.say('开始核对')
  s.conditions.effortRefused = true
  s.pick({ 模型: 'deepseek/deepseek-flash', 思考: 'low' })
  await s.say(next)
  expect(s.starts).toHaveLength(3)
  expect(s.starts.at(-1)?.思考).toBe('low')
  expect(s.sent.at(-1)?.text).toContain(summary)
  expect(s.sent.at(-1)?.text).not.toContain(previous)
  expect(s.sent.filter(({ text }) => text.includes(next))).toHaveLength(1)
})

it.each(['claude', 'codex', 'dsh', 'agy'] as const)('4 %s 原会话切档和模型时不会多出交接', async (kind) => {
  const s = scene(kind)
  await s.say(previous)
  s.pick({ 模型: 'another-model', 思考: 'high' })
  await s.say(next)
  expect(s.starts).toHaveLength(1)
  expect(s.sent.at(-1)?.session).toBe(s.sent[0]?.session)
  expect(s.drafts).toHaveLength(0)
  expect(s.files()).toHaveLength(0)
})

it('4 第三方原会话改得动档位，不开新会话、不交接', async () => {
  const s = scene()
  s.pick({ 模型: 'deepseek/deepseek-flash', 思考: 'high' })
  await s.say(previous)
  s.pick({ 模型: 'deepseek/deepseek-flash', 思考: 'low' })
  await s.say(next)
  expect(s.starts).toHaveLength(1)
  expect(s.sent.at(-1)?.session).toBe(s.sent[0]?.session)
  expect(s.files()).toHaveLength(0)
})

it.each(['claude', 'codex', 'dsh', 'agy'] as const)('5 %s 接不回旧会话，短话原样交过去', async (kind) => {
  const s = scene(kind)
  await s.say(previous)
  s.pick({ 模型: 'another-model' })
  s.conditions.lost = true
  s.restart()
  await s.say(next)
  expect(s.sent.at(-1)?.session).not.toBe(s.sent[0]?.session)
  expect(s.sent.at(-1)?.text).toContain('## 最近几轮原话')
  expect(s.sent.at(-1)?.text).toContain(previous)
  expect(s.drafts).toHaveLength(0)
  expect(s.files()).toHaveLength(1)
})

it('5 长对话旧会话写不了，新官方模型读记录代写', async () => {
  const s = scene('codex')
  for (let i = 0; i < 4; i++) appendEntry(s.dir, '你', `${previous} ${i}`)
  const old = '00000000-0000-4000-8000-000000000000'
  saveSession(s.place.state, s.dir, { 脑: 'codex', 会话: old, 身份: employeeIdentity(s.dir) })
  s.conditions.lost = true
  s.conditions.oldDraftFails = true
  s.pick({ 模型: 'new-model', 思考: 'high' })
  await s.say(next)
  expect(s.drafts.map(({ request }) => request.session)).toEqual([old, undefined])
  expect(s.drafts[1]?.request.setting.模型).toBe('new-model')
  expect(s.drafts[1]?.prompt).toContain(previous)
  expect(s.drafts[1]?.prompt).not.toContain(next)
  expect(s.sent.at(-1)?.text).toContain(summary)
})

it('5 换设置后成功接回旧会话，不写交接', async () => {
  const s = scene('codex')
  await s.say(previous)
  s.pick({ 模型: 'another-model' })
  s.restart()
  await s.say(next)
  expect(s.sent.at(-1)?.session).toBe(s.sent[0]?.session)
  expect(s.drafts).toHaveLength(0)
  expect(s.files()).toHaveLength(0)
})

it('5 官方压缩失败时，简版留本机，第三方首句只收到新请求', async () => {
  const s = scene()
  await s.say(previous)
  s.conditions.draftsFail = true
  s.pick({ 模型: 'deepseek/deepseek-flash' })
  await s.say(next)
  expect(s.log()).toContain('简版留在本机，第三方未收到交接')
  expect(s.files()).toHaveLength(1)
  expect(s.sent.at(-1)?.text.trim()).toBe(next)
})

it('6 改到第三方后答选项，不能新开会话发旧问题的答案', async () => {
  const s = scene()
  await s.say(previous)
  const old = s.oldSession()!
  s.pick({ 模型: 'deepseek/deepseek-flash' })
  await expect(s.requireSession(old)).rejects.toThrow('原来的会话接不上了')
  expect(s.sent).toHaveLength(1)
  expect(s.files()).toHaveLength(0)
})

it('6 压缩期间改了第三方收件模型，旧选择的交接不会发出', async () => {
  const s = scene()
  await s.say(previous)
  s.pick({ 模型: 'deepseek/deepseek-flash' })
  s.duringDraft(() => s.pick({ 模型: 'kimi-api/kimi-k2.6' }))
  await expect(s.say(next)).rejects.toThrow(/模型|选择/)
  expect(s.sent).toHaveLength(1)
  expect(s.files()).toHaveLength(0)
})

it('6 压缩期间只改档位，继续发送给同一模型', async () => {
  const s = scene()
  await s.say(previous)
  s.pick({ 模型: 'deepseek/deepseek-flash', 思考: 'high' })
  s.duringDraft(() => s.pick({ 模型: 'deepseek/deepseek-flash', 思考: 'low' }))
  await s.say(next)
  expect(s.starts.at(-1)?.思考).toBe('high')
  expect(s.sent.at(-1)?.text).toContain(summary)
})

it('6 压缩期间停下，首句和交接都不会发出', async () => {
  const s = scene()
  await s.say(previous)
  s.pick({ 模型: 'deepseek/deepseek-flash' })
  let cancelled = false
  s.duringDraft(async ({ signal }) => {
    await new Promise<void>((resolve) => {
      signal?.addEventListener('abort', () => {
        cancelled = true
        resolve()
      }, { once: true })
      void s.stop()
    })
  })
  await expect(s.say(next)).rejects.toThrow(/已经停下/)
  expect(cancelled).toBe(true)
  expect(s.drafts).toHaveLength(1)
  expect(s.sent).toHaveLength(1)
  expect(s.files()).toHaveLength(0)
})

it('6 重启后旧官方会话仍能代写，第三方启动失败时保留旧来源', async () => {
  const s = scene()
  s.pick({ 模型: 'opus', 思考: 'high' })
  await s.say(previous)
  const old = s.oldSession()
  s.restart()
  s.pick({ 模型: 'deepseek/deepseek-flash' })
  s.conditions.startRefused = true
  await expect(s.say(next)).rejects.toThrow(/还不可用/)
  expect(s.oldSession()).toBe(old)
  s.conditions.startRefused = false
  s.conditions.oldDraftFails = true
  await s.say(next)
  expect(s.drafts[0]?.request).toMatchObject({ session: old, setting: { 模型: 'opus', 思考: 'high' } })
  expect(s.drafts.at(-1)?.prompt).toContain(previous)
  expect(s.drafts.at(-1)?.prompt).not.toContain(next)
  expect(s.sent.filter(({ text }) => text.includes(next))).toHaveLength(1)
})

it('4 已阻塞的供应商选择不自动重开，主动清理后下一句有交接', async () => {
  const s = scene()
  await s.say(previous)
  s.pick({ 模型: 'deepseek/deepseek-flash' })
  await s.say('第三方先接手')
  s.conditions.pickBlocked = true
  await expect(s.say(next)).rejects.toThrow(/还不可用/)
  expect(s.starts).toHaveLength(2)
  await s.stopProvider()
  s.conditions.pickBlocked = false
  await s.say(next)
  expect(s.starts).toHaveLength(3)
  expect(s.sent.at(-1)?.text).toContain(summary)
  expect(s.sent.at(-1)?.text).not.toContain('第三方先接手')
})

it('5 没有本机可核对的上下文时只留简版，第三方原话不交给下一家', async () => {
  const s = scene()
  s.pick({ 模型: 'deepseek/deepseek-flash' })
  await s.say(previous)
  s.pick({ 模型: 'kimi-api/kimi-k2.6' })
  await s.say(next)
  expect(s.sent.at(-1)?.text.trim()).toBe(next)
  expect(s.log()).toContain('简版留在本机，第三方未收到交接')
  expect(s.drafts).toHaveLength(0)
})

it('6 排队首句在确认送达后记入新会话，旧交接里没有这句', async () => {
  const s = scene()
  s.conditions.holdReply = true
  await s.say(previous)
  s.pick({ 模型: 'deepseek/deepseek-flash' })
  expect(await s.submit(next)).toEqual({ 已入队: true })
  s.conditions.holdReply = false
  s.complete()
  await vi.waitFor(() => expect(s.sent).toHaveLength(2))
  expect(s.drafts.at(-1)?.prompt).not.toContain(next)
  expect(s.sent.at(-1)?.text.split(next)).toHaveLength(2)
  expect(s.sent.at(-1)?.text).toContain(summary)
  expect(readLog(s.dir).entries.filter((entry) => entry.类 === '你' && entry.内容 === next)).toHaveLength(1)
})

it.each([false, true])('5 进程为刷新 DeepSeek 默认模型重开，只有旧会话失效为 %s 才另写交接', async (lost) => {
  const s = scene('dsh')
  await s.say(previous)
  s.conditions.stale = true
  s.conditions.lost = lost
  await s.say(next)
  expect(s.starts).toHaveLength(2)
  expect(s.starts.at(-1)?.resume).toBe(s.sent[0]?.session)
  expect(s.files()).toHaveLength(lost ? 1 : 0)
  if (lost) expect(s.sent.at(-1)?.text).toContain(previous)
  else expect(s.sent.at(-1)?.session).toBe(s.sent[0]?.session)
})

it.each(['停下', '改回官方'])('6 第三方还没开成时%s，下一句仍可接回原官方会话', async (action) => {
  const s = scene()
  await s.say(previous)
  const official = s.oldSession()
  s.pick({ 模型: 'deepseek/deepseek-flash' })
  s.duringDraft(() => action === '停下' ? s.stop() : s.pick({ 模型: 'sonnet' }))
  await expect(s.say(next)).rejects.toThrow(/已.*停下|面板里的选择变了/)
  s.duringDraft(() => undefined)
  s.pick({ 模型: 'sonnet' })
  await s.say('接回原来的对话')
  expect(s.starts.at(-1)?.resume).toBe(official)
  expect(s.oldSession()).toBe(official)
  expect(s.files()).toHaveLength(0)
})
