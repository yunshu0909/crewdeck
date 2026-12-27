import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadSession } from '../../src/main/brains/sessions'
import { chats } from '../../src/shared/new-chat'
import { closeOffices, FakeBrain, faultAt, office, type Kind } from './new-chat-helpers'

// 从点新开到第一句说完、以及撤回：挨个让第 n 次读或写失败一次，直到走完全程。
// 不管坏在哪一下，每一句都只能进该进的那段会话，会话开场也不能带别段的话。

type Office = ReturnType<typeof office>
afterEach(() => { closeOffices(); vi.restoreAllMocks() })

const got = (text: string) => FakeBrain.mail.filter((m) => m.话.startsWith(text))
/** 说一句，没送到就再说一次（老板看到没接上会重发）。 */
async function tell(o: Office, text: string, times = 2) {
  for (let i = 0; i < times && !got(text).length; i++) {
    await o.relay.send('研发', text).catch(() => undefined)
    await o.idle()
  }
}
type Before = '只聊过' | '换过大脑还没说' | '换过大脑又聊了'
async function prepare(before: Before) {
  FakeBrain.mail = []
  const o = office()
  await o.say('暗号是蓝鲸')
  if (before !== '只聊过') await o.relay.switchBrain('研发', 'claude')
  if (before === '换过大脑又聊了') await o.say('再记红茶')
  return { o, old: loadSession(o.place.state, o.dir)?.会话, used: new Set(FakeBrain.mail.map((m) => m.会话)) }
}
const ordered = (o: Office) => o.log().every((e, i, all) => !i || e.序号 > all[i - 1]!.序号)
const now = (o: Office) => chats(o.log())

const cases = (['只聊过', '换过大脑还没说', '换过大脑又聊了'] as Before[]).flatMap((b) => (['读', '写'] as Kind[]).map((k) => [b, k] as const))

describe('新开对话：任何一次读写失败都不串段', () => {
  it.each(cases)('%s，点新开到第一句之间，任何一次%s失败', async (before, kind) => {
    let n = 1
    for (; ; n++) {
      const { o, used } = await prepare(before)
      const f = faultAt(kind, n)
      await o.relay.newChat('研发').catch(() => undefined)
      const drawn = o.events.some((e) => e.t === 'entry' && !!e.entry.分段)
      if (drawn) await tell(o, '甲项目')
      const where = f.off()
      const opened = now(o).now > 0
      expect(opened, `${where}：画没画上`).toBe(drawn)
      if (!opened) await o.relay.newChat('研发')
      const texts = ['甲项目', '乙补充', '丙重开']
      await tell(o, texts[0]!)
      await tell(o, texts[1]!)
      closeOffices()
      const again = office('codex', o.place)
      await tell(again, texts[2]!)
      const chat = now(again)
      for (const text of texts) {
        const mail = got(text)
        expect(mail.length, `${where}：「${text}」送了几次`).toBe(1)
        expect(used.has(mail[0]!.会话), `${where}：「${text}」进了旧会话`).toBe(false)
        expect(mail[0]!.开场, `${where}：「${text}」那段的开场`).not.toMatch(/蓝鲸|红茶/)
        expect(again.log().some((e) => e.类 === '你' && e.内容 === text && chat.of(e.序号) === chat.now), `${where}：「${text}」没记在这段`).toBe(true)
      }
      expect(ordered(again), `${where}：编号乱了`).toBe(true)
      closeOffices()
      if (!where) break
    }
    expect(n).toBeGreaterThan(10)
  }, 120_000)

  it.each(cases.filter(([b]) => b !== '换过大脑还没说'))('%s，撤回时任何一次%s失败', async (before, kind) => {
    let n = 1
    for (; ; n++) {
      const { o, old } = await prepare(before)
      await o.relay.newChat('研发')
      const f = faultAt(kind, n)
      await o.relay.undoNewChat('研发').catch(() => undefined)
      const where = f.off()
      if (o.relay.pendingChat('研发')) await o.relay.undoNewChat('研发')
      expect(now(o).lines.size, `${where}：分隔线还在`).toBe(0)
      await tell(o, '接着聊')
      closeOffices()
      const again = office('codex', o.place)
      await tell(again, '重开再聊')
      for (const text of ['接着聊', '重开再聊']) expect(got(text).map((m) => m.会话), `${where}：「${text}」`).toEqual([old])
      expect(ordered(again), `${where}：编号乱了`).toBe(true)
      closeOffices()
      if (!where) break
    }
    expect(n).toBeGreaterThan(2)
  }, 120_000)

  it.each(['点新开', '撤回', '发第一句'])('%s时，任何一次认不出员工文件夹：没成就是没成，成了就能撤回，话不进旧会话', async (step) => {
    let n = 1
    for (; ; n++) {
      const { o, old, used } = await prepare('换过大脑又聊了')
      if (step !== '点新开') await o.relay.newChat('研发')
      const f = faultAt('认', n)
      if (step === '发第一句') await o.relay.send('研发', '甲项目').catch(() => undefined)
      else await (step === '撤回' ? o.relay.undoNewChat('研发') : o.relay.newChat('研发')).catch(() => undefined)
      const where = f.off()
      await o.idle()
      if (step === '点新开') {
        const drawn = now(o).now
        expect(o.relay.pendingChat('研发') ?? 0, `${where}：画了线却撤不回`).toBe(drawn)
        if (!drawn) await o.relay.newChat('研发')
      }
      if (step === '撤回') {
        if (o.relay.pendingChat('研发')) await o.relay.undoNewChat('研发')
        expect(now(o).lines.size, where).toBe(0)
        await tell(o, '接着聊')
        expect(got('接着聊').map((m) => m.会话), where).toEqual([old])
      } else {
        await tell(o, '甲项目')
        await tell(o, '乙补充')
        for (const text of ['甲项目', '乙补充']) for (const mail of got(text)) {
          expect(used.has(mail.会话), `${where}：「${text}」进了旧会话`).toBe(false)
          expect(mail.开场, where).not.toMatch(/蓝鲸|红茶/)
        }
      }
      closeOffices()
      if (!where) break
    }
    expect(n).toBeGreaterThan(2)
  }, 60_000)
})
