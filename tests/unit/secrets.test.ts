import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AskDetail, AskAnswer, Brain, BrainEvent } from '../../src/main/brains/types'
import { askReason } from '../../src/main/brains/claude-ask-reason'
import { appendEntry, readLog } from '../../src/main/conversation/log'
import { acceptGuard } from '../../src/main/employees/guard'
import { Relay, type LiveEvent } from '../../src/main/relay'
import { choiceState } from '../../src/shared/choice'
import { until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'
import { hide, hideStream, hideText, scrub, Secrets } from '../../src/main/conversation/redact'

const learned = (answer: string, options: string[] = []) => { const s = new Secrets(); s.learn(answer, options); return s }

describe('你答过的保密值，员工再念一遍也不留在对话里', () => {
  it('选了再补充：单说补充那段也遮；选项是卡上明写的，不遮', () => {
    const s = learned('用旧的\n补充：K9x2', ['用旧的', '换新的'])
    expect(hideText('收到，口令是 K9x2，就用旧的', s)).toBe('收到，口令是 ［已打码］，就用旧的')
  })
  it('两三个字的短口令也遮，但不误伤连着的数字、文件位置、卡编号', () => {
    const s = learned('123')
    expect(hideText('口令 123，对吗？端口 51234', s)).toBe('口令 ［已打码］，对吗？端口 51234')
    expect(hide({ 卡: 'a-123', 标题: '试 123', 路径: '/a/123/b' }, s)).toEqual({ 卡: 'a-123', 标题: '试 ［已打码］', 路径: '/a/123/b' })
    expect(scrub('我要买 123 股', s)).toBe('我要买 123 股') // 要发给大脑的话不动
  })
  it('一个字一个字冒出来时，不先露前半截', () => {
    const s = learned('SyntheticPin99')
    expect(hideStream('口令是 Synthe', s)).toBe('口令是 ')
    expect(hideStream('口令是 SyntheticPin99，好', s)).toBe('口令是 ［已打码］，好')
  })

  it('重复字的口令一个字一个字冒，也不露首字；长短口令叠在一起先遮长的', () => {
    const s = learned('哈哈')
    expect(['口令哈', '口令哈哈', '口令哈哈哈', '口令哈哈，好'].map((t) => hideStream(t, s))).toEqual(['口令', '口令［已打码］', '口令［已打码］', '口令［已打码］，好'])
    expect(hideStream('121', learned('121'))).toBe('［已打码］')
    const both = learned('Pin4\n补充：Pin4567')
    expect(hideText('Pin4567', both)).toBe('［已打码］')
  })
})

describe('保密题答完，员工接着干：每个出口都遮，照常能答下一题', () => {
  let relay: Relay | undefined
  afterEach(() => relay?.shutdown())

  async function asked(secret: string, before: (dir: string) => void = () => undefined) {
    const place = tempPlace()
    fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
    const dir = writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 主脑: 'codex', 工作目录: '{根}/项目' }), '我是甲')
    acceptGuard(place, '甲')
    before(dir)
    const live: LiveEvent[] = [], answers: AskAnswer[] = [], sent: string[] = []
    let on: (e: BrainEvent) => void = () => undefined, turn = 0
    const brain: Brain = {
      id: 'codex',
      open: async () => ({ 脑: 'codex', 程序: '假的', 版本: '1', 登录: '已登录', 计费: '订阅' }),
      start: async () => ({ sessionId: 's1', resumed: false }),
      send: async (text) => { sent.push(text); return { turnId: `t${++turn}` } },
      steer: async (text) => { sent.push(text) },
      interrupt: async () => undefined,
      answer: (_key, a) => { answers.push(a) },
      close: () => undefined,
      onEvent: (f) => { on = f }
    }
    relay = new Relay(place, () => brain, (_who, e) => live.push(e))
    await relay.submit('甲', '开始')
    const card = (key: string, 问题: NonNullable<AskDetail['问题']>) => {
      on({ t: 'ask', key, turnId: 't1', ask: { 种类: '选择题', 问题 } })
      return live.flatMap((e) => e.t === 'entry' && e.entry.类 === '确认' ? [(e.entry.内容 as { 卡: string }).卡] : []).at(-1)!
    }
    relay.answer('甲', card('k1', [{ id: 'pin', 标题: '口令', 问题: '口令是什么？', 选项: [], 可自填: true, 保密: true }]), { 回答: { pin: secret } })
    const all = () => fs.readdirSync(dir, { recursive: true }).map((f) => path.join(dir, String(f))).filter((f) => fs.statSync(f).isFile()).map((f) => fs.readFileSync(f, 'utf8')).join('\n')
    return { dir, live, answers, sent, card, all, on: (e: BrainEvent) => on(e), relay }
  }

  it.each([['连着空格', 'Syn  thetic 77Pin'], ['跨第 300 字', 'Zq7'.repeat(11)]])('确认卡上官方的长理由（%s）：界面、对话、内部轮存档都不留半截', async (_name, secret) => {
    const s = await asked(secret)
    const token = `sk-ant-${'Ab3'.repeat(12)}`
    const ask = { 种类: '命令' as const, 命令: 'ls', 可允许: true, ...askReason(`${'x'.repeat(280)} ${secret} password="${token}" 结尾`) }
    s.on({ t: 'ask', key: 'k9', turnId: 't1', ask })
    const inner = s.relay as unknown as { rt: Map<string, unknown>; archiveInternal(r: unknown, k: string, v: unknown): void }
    inner.archiveInternal(inner.rt.get('甲'), 'ask', { ask })
    const shown = s.live.flatMap((e) => e.t === 'entry' && e.entry.类 === '确认' ? [e.entry.内容 as Record<string, unknown>] : []).at(-1)!
    expect(shown).toMatchObject({ 状态: '等你', 卡: expect.stringMatching(/^[0-9a-f-]{36}$/), 问你的原因: expect.stringMatching(/［已打码］.*结尾$/) })
    const everywhere = JSON.stringify(s.live) + JSON.stringify(readLog(s.dir).entries) + s.all()
    for (const part of [secret.slice(0, 10), token.slice(0, 14)]) expect(everywhere).not.toContain(part)
  })

  it.each(['蓝鲸', 'K9x', 'Synthetic77'])('%s：进度、工作记录、边干边问的题面选项说明，都没有原字', async (secret) => {
    const s = await asked(secret)
    expect(s.answers).toEqual([{ 回答: { pin: secret } }])
    s.on({ t: 'say', itemId: 'm1', text: `进度：口令 ${secret} 试过了` })
    s.on({ t: 'say', itemId: 'm2', text: '接着选', 选择: [{ 标题: `还用 ${secret} 吗？`, 选项: [`用 ${secret}`, '换'], 说明: [`就是 ${secret}`, ''] }] })
    s.on({ t: 'turn-end', turnId: 't1', 状态: '完成' })
    await until(() => s.relay.status('甲') === '空闲')
    expect(fs.readFileSync(path.join(s.dir, '工作记录', '记录.md'), 'utf8')).toContain('口令 ［已打码］ 试过了')
    expect(s.all()).not.toContain(secret)
    expect(JSON.stringify(s.live)).not.toContain(secret)
  })

  it('命令输出一截一截来：按拼好的那一行遮，几次推送拼起来也没有原字', async () => {
    const s = await asked('蓝鲸')
    s.on({ t: 'step-start', itemId: 'c1', 种类: '命令', 标题: '试口令' })
    for (const text of ['口令', '口令蓝', '口令蓝鲸', '口令蓝鲸，过了']) s.on({ t: 'step-output', itemId: 'c1', text })
    const out = s.live.flatMap((e) => e.t === 'step-output' ? [e.text] : [])
    expect(out).toEqual(['口令', '口令', '口令［已打码］', '口令［已打码］，过了'])
  })

  it('正式题的选项里碰巧有口令：窗口看到的是打码的，员工收到的是原来那个选项；分不清的拦下', async () => {
    const s = await asked('蓝鲸')
    const q = { 标题: '船名', 问题: '用哪个船名？', 可自填: true }
    const one = s.card('k2', [{ id: 'q', ...q, 选项: ['蓝鲸号', '白鹭号'] }])
    const seen = s.live.flatMap((e) => e.t === 'entry' && e.entry.类 === '确认' ? [e.entry.内容 as AskDetail] : []).at(-1)!
    expect(seen.问题![0]!.选项).toEqual(['［已打码］号', '白鹭号'])
    s.relay.answer('甲', one, { 回答: { q: { 选: [0], 写: '要大的' } } })
    expect(s.answers.at(-1)).toEqual({ 回答: { q: '蓝鲸号\n补充：要大的' } })
    s.relay.answer('甲', s.card('k3', [{ id: 'q', ...q, 选项: ['一', '二', '三'], 多选: true }]), { 回答: { q: { 选: [0, 2], 写: '' } } })
    expect(s.answers.at(-1)).toEqual({ 回答: { q: '一、三' } })
    const same = s.card('k4', [{ id: 'q', ...q, 选项: ['蓝鲸', '［已打码］'] }])
    expect(() => s.relay.answer('甲', same, { 回答: { q: { 选: [0], 写: '' } } })).toThrow('分不清')
    for (const 选 of [[2], [-1], [0, 1], ['蓝鲸'], [0.5]]) expect(() => s.relay.answer('甲', same, { 回答: { q: { 选, 写: '' } } })).toThrow('选项不对')
    expect(s.answers).toHaveLength(3) // 拦下的没发出去，卡还能再答
    s.relay.answer('甲', same, { 回答: { q: { 选: [], 写: '第一个' } } })
    expect(s.answers.at(-1)).toEqual({ 回答: { q: '第一个' } })
  })

  it('口令碰巧等于题的序号：答过的记号不打码，同一题不会收第二遍', async () => {
    const s = await asked('12', (dir) => { for (let i = 0; i < 7; i++) appendEntry(dir, '标记', '开始') })
    while (readLog(s.dir).entries.at(-1)!.序号 < 11) s.on({ t: 'step-end', itemId: 'x', 种类: '命令', 标题: '走一步', 结果: '做完了' })
    s.on({ t: 'say', itemId: 'm1', text: '选一个', 选择: [{ 标题: '选哪个？', 选项: ['猫', '狗'] }] })
    expect(readLog(s.dir).entries.at(-1)).toMatchObject({ 序号: 12, 类: '员工' })
    await s.relay.pickChoice('甲', 12, [{ 选: ['猫'], 写: '', 件: 0 }])
    expect(choiceState(readLog(s.dir).entries).answered.has(12)).toBe(true)
    await expect(s.relay.pickChoice('甲', 12, [{ 选: ['猫'], 写: '', 件: 0 }])).rejects.toThrow('已经答过')
    expect(s.sent.filter((t) => t === '猫')).toHaveLength(1)
  })

  it('送达记号只认 Crewdeck 自己记的：员工说同样的话照样遮；口令撞上停下那句，记号也不变', async () => {
    const s = await asked('大脑')
    s.on({ t: 'say', itemId: 'm1', text: '答了题 #21', 选择: [{ 标题: '大脑 对吗？', 选项: ['大脑', '不对'] }] })
    expect(JSON.stringify(readLog(s.dir).entries.at(-1))).not.toContain('大脑')
    ;(s.relay as unknown as { log(id: string, kind: string, text: string): void }).log('甲', '标记', '你停下了（还没发给大脑）')
    expect(readLog(s.dir).entries.at(-1)!.内容).toBe('你停下了（还没发给大脑）')
  })
})
