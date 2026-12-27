import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrainEvent } from '../../src/main/brains/types'
import { clearSession, loadSession, saveSession } from '../../src/main/brains/sessions'
import { protect } from '../../src/main/api-keys/mask'
import { connectivity } from '../../src/main/connectivity'
import { chatSession } from '../../src/main/conversation/new-chat'
import { readLog } from '../../src/main/conversation/log'
import { writeBrainSetting } from '../../src/main/employees/brain-settings'
import { buildHandoff } from '../../src/main/handoff/build'
import { prepareSwitchHandoff } from '../../src/main/handoff/switch'
import * as taskCapability from '../../src/main/tasks/enabled'
import { TaskScheduler } from '../../src/main/tasks/scheduler'
import { choiceState } from '../../src/shared/choice'
import { chatStart } from '../../src/shared/new-chat'
import type { LogEntry } from '../../src/shared/types'
import { until } from './brain-helpers'
import { tempPlace } from './helpers'
import { closeOffices, FakeBrain, office } from './new-chat-helpers'

// 同一个员工原地新开一段对话（需求 动-02、规-03～规-06、留-02、留-04）

afterEach(() => { closeOffices(); vi.restoreAllMocks() })
const texts = (list: LogEntry[]) => list.filter((e) => e.类 === '标记').map((e) => e.内容)

/** 去掉对话里最后一条，装作那条还没写进去软件就没了。 */
function dropLast(dir: string) {
  const file = path.join(dir, '对话', fs.readdirSync(path.join(dir, '对话')).filter((f) => f.endsWith('.jsonl')).sort().at(-1)!)
  fs.writeFileSync(file, `${fs.readFileSync(file, 'utf8').trimEnd().split('\n').slice(0, -1).join('\n')}\n`)
}
/** 让员工出一道选择题，返回题的序号。 */
async function ask(o: ReturnType<typeof office>, meta?: { 事: string }) {
  if (!o.brains.length) await o.say('你好')
  const send = vi.spyOn(FakeBrain.prototype, 'send').mockImplementationOnce(async function (this: FakeBrain, text) {
    this.sent.push(text)
    setTimeout(() => this.finish('选哪个？', '9', [{ 标题: '选哪个', 选项: ['甲', '乙'] }]), 0)
    return { turnId: '9' }
  })
  await o.relay.send('研发', '出道题', undefined, meta)
  await o.idle()
  send.mockRestore()
  return o.log().findLast((e) => e.选择)!.序号
}

describe('新开对话', () => {
  it('点了先不生效；发第一句才开全新的会话，不带前面聊的，也不带交接', async () => {
    const o = office()
    await o.say('暗号是蓝鲸')
    const old = loadSession(o.place.state, o.dir)!.会话
    await o.relay.newChat('研发')
    expect(texts(o.log()).at(-1)).toBe('新对话')
    expect(o.relay.pendingChat('研发')).toBe(o.log().at(-1)!.序号)
    await o.say('从头聊')
    const start = o.starts().at(-1)!
    expect(start.resume).toBeUndefined()
    expect(start.handoffIfNew).toBeUndefined()
    expect(start.handoffPending).toBeUndefined()
    expect(start.prepareHandoffIfNew).toBeUndefined()
    expect(JSON.stringify([start, o.last().sent])).not.toContain('蓝鲸')
    expect(start.instructions).toContain('我是测试员工')
    expect(loadSession(o.place.state, o.dir)!.会话).not.toBe(old)
    expect(fs.existsSync(path.join(o.dir, '交接'))).toBe(false)
    expect(o.relay.pendingChat('研发')).toBeUndefined()
    await expect(o.relay.undoNewChat('研发')).rejects.toThrow('撤不回')
    expect(o.log().some((e) => e.内容 === '暗号是蓝鲸')).toBe(true)
  })

  it('发第一句前撤回：接回原来那一段', async () => {
    const o = office()
    await o.say('暗号是蓝鲸')
    const before = loadSession(o.place.state, o.dir)
    await o.relay.newChat('研发')
    await o.relay.undoNewChat('研发')
    expect(o.relay.pendingChat('研发')).toBeUndefined()
    expect(loadSession(o.place.state, o.dir)).toEqual(before)
    await o.say('接着聊')
    expect(o.starts().at(-1)!.resume).toBe(before!.会话)
  })

  it('关掉软件再开：还能撤回；不撤回就发，也是全新的', async () => {
    const o = office()
    await o.say('暗号是蓝鲸')
    const before = loadSession(o.place.state, o.dir)
    await o.relay.newChat('研发')
    o.relay.shutdown()
    const again = office('codex', o.place)
    expect(again.relay.pendingChat('研发')).toBeDefined()
    await again.relay.prepare('研发')
    await again.relay.undoNewChat('研发')
    expect(loadSession(o.place.state, o.dir)).toEqual(before)
    await again.relay.newChat('研发')
    again.relay.shutdown()
    const third = office('codex', o.place)
    await third.say('从头聊')
    expect(third.starts().at(-1)!.resume).toBeUndefined()
    expect(JSON.stringify([third.starts(), third.last().sent])).not.toContain('蓝鲸')
  })

  it('发过第一句以后重开软件：接着新的这段', async () => {
    const o = office()
    await o.say('第一段')
    await o.relay.newChat('研发')
    await o.say('第二段')
    const now = loadSession(o.place.state, o.dir)!.会话
    o.relay.shutdown()
    const again = office('codex', o.place)
    await again.say('接着第二段')
    expect(again.starts().at(-1)!.resume).toBe(now)
  })

  it('第一句没发成：还是新对话，也还能撤回；重试照样从头聊', async () => {
    const o = office()
    await o.say('暗号是蓝鲸')
    const before = loadSession(o.place.state, o.dir)
    await o.relay.newChat('研发')
    const make = vi.spyOn(FakeBrain.prototype, 'send').mockRejectedValueOnce(new Error('连不上'))
    await expect(o.relay.send('研发', '从头聊')).rejects.toThrow()
    make.mockRestore()
    await o.idle()
    expect(o.relay.pendingChat('研发')).toBeDefined()
    await o.relay.retryLast('研发')
    await o.idle()
    expect(JSON.stringify([o.starts().slice(1), o.last().sent])).not.toContain('蓝鲸')
    expect(o.starts().slice(1).every((s) => s.resume !== before!.会话)).toBe(true)
    expect(o.relay.pendingChat('研发')).toBeUndefined()
  })

  it('第一句没发成以后撤回：接回原来那段', async () => {
    const o = office()
    await o.say('暗号是蓝鲸')
    const before = loadSession(o.place.state, o.dir)
    await o.relay.newChat('研发')
    const make = vi.spyOn(FakeBrain.prototype, 'send').mockRejectedValueOnce(new Error('连不上'))
    await expect(o.relay.send('研发', '从头聊')).rejects.toThrow()
    make.mockRestore()
    await o.idle()
    await o.relay.undoNewChat('研发')
    await o.say('接着聊')
    expect(o.starts().at(-1)!.resume).toBe(before!.会话)
  })

  it('在干活、没聊过、已经是新对话：都不能新开', async () => {
    const o = office()
    await expect(o.relay.newChat('研发')).rejects.toThrow('还没聊过')
    await o.say('你好')
    o.brains.at(-1)!.hold = true
    await o.relay.send('研发', '慢慢做')
    await expect(o.relay.newChat('研发')).rejects.toThrow('这一轮结束后')
    o.brains.at(-1)!.finish('好了')
    await o.idle()
    await o.relay.newChat('研发')
    await expect(o.relay.newChat('研发')).rejects.toThrow('已经是新对话')
    expect(texts(o.log()).filter((x) => x === '新对话')).toHaveLength(1)
  })

  it('没答的题：新开后不再等，撤回就恢复', async () => {
    const o = office()
    await o.say('你好')
    o.brains.at(-1)!.hold = true
    await o.relay.send('研发', '做个选择')
    o.brains.at(-1)!.finish('选哪个？', undefined, [{ 标题: '选哪个', 选项: ['甲', '乙'] }])
    await o.idle()
    const seq = o.log().findLast((e) => e.选择)!.序号
    expect(o.relay.questionSeq('研发')).toBe(seq)
    await o.relay.newChat('研发')
    expect(choiceState(o.log()).unanswered).toEqual([])
    expect(o.relay.questionSeq('研发')).toBeUndefined()
    await expect(o.relay.pickChoice('研发', seq, [{ 选: ['甲'], 写: '' }])).rejects.toThrow('已经过去')
    await o.relay.undoNewChat('研发')
    expect(choiceState(o.log()).unanswered).toEqual([seq])
    expect(o.relay.questionSeq('研发')).toBe(seq)
    o.brains.at(-1)!.hold = false
    await o.relay.pickChoice('研发', seq, [{ 选: ['甲'], 写: '' }])
    await o.idle()
    expect(choiceState(o.log()).unanswered).toEqual([])
  })

  it('会话记录写不进去：什么都不变，原来那段照旧接着聊', async () => {
    const o = office()
    await o.say('暗号是蓝鲸')
    const before = loadSession(o.place.state, o.dir)
    const lines = o.log().length
    fs.writeFileSync(path.join(o.place.state, '待新开'), '占着')
    await expect(o.relay.newChat('研发')).rejects.toThrow()
    expect(loadSession(o.place.state, o.dir)).toEqual(before)
    expect(o.log()).toHaveLength(lines)
    await o.say('接着聊')
    expect(new Set(o.starts().map((s) => s.resume ?? before!.会话))).toEqual(new Set([before!.会话]))
  })

  it('点到一半软件被强关：分隔线没画上就当没点过，画上了就算新开', async () => {
    const o = office()
    await o.say('暗号是蓝鲸')
    const before = loadSession(o.place.state, o.dir)!
    await o.relay.newChat('研发')
    o.relay.shutdown()
    // 分隔线画上了、旧会话还没离开：补完，还能撤回
    saveSession(o.place.state, o.dir, before)
    const drawn = office('codex', o.place)
    expect(drawn.relay.pendingChat('研发')).toBeDefined()
    // 旧会话留着也不接：它不是现在这段的
    expect(chatSession(o.place.state, o.dir)).toBeUndefined()
    drawn.relay.shutdown()
    // 分隔线没画上：回到原来那段
    dropLast(o.dir)
    const lost = office('codex', o.place)
    expect(lost.relay.pendingChat('研发')).toBeUndefined()
    expect(loadSession(o.place.state, o.dir)).toEqual(before)
    await lost.say('接着聊')
    expect(lost.starts().at(-1)!.resume).toBe(before.会话)
  })

  it('撤回到一半写不进去：说没撤成；下一句先把它补完，接回原来那段', async () => {
    const o = office()
    await o.say('暗号是蓝鲸')
    const before = loadSession(o.place.state, o.dir)!
    await o.relay.newChat('研发')
    clearSession(o.place.state, o.dir) // 第一句开过又没送到的话，旧会话号已经不在原处
    const rename = fs.renameSync
    const full = vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => {
      if (String(b).includes(`${path.sep}会话${path.sep}`)) throw new Error('ENOSPC')
      return rename(a, b)
    })
    await expect(o.relay.undoNewChat('研发')).rejects.toThrow()
    await expect(o.relay.send('研发', '接着聊')).rejects.toThrow()
    full.mockRestore()
    await o.say('接着聊')
    expect(o.starts().at(-1)!.resume).toBe(before.会话)
    expect(o.relay.pendingChat('研发')).toBeUndefined()
  })

  it('存着的撤回信息一时读不出：这句先不发，不把旧交接带进新对话', async () => {
    const o = office()
    await o.say('暗号是蓝鲸')
    await o.relay.switchBrain('研发', 'claude')
    await o.relay.newChat('研发')
    const read = fs.readFileSync
    const busy = vi.spyOn(fs, 'readFileSync').mockImplementation(((f: fs.PathOrFileDescriptor, opts: never) => {
      if (String(f).includes('待新开')) throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      return read(f, opts)
    }) as typeof fs.readFileSync)
    await expect(o.relay.send('研发', '从头聊')).rejects.toThrow('读不出')
    busy.mockRestore()
    expect(o.relay.pendingChat('研发')).toBeDefined()
    await o.say('从头聊')
    expect(JSON.stringify([o.last().starts, o.last().sent])).not.toContain('蓝鲸')
  })

  it('上一段没发成的那句：新开后不能重试，新的一段自己没发成的能重试', async () => {
    const o = office()
    await o.say('旧方案是蓝鲸')
    const fail = vi.spyOn(FakeBrain.prototype, 'send').mockRejectedValueOnce(new Error('连不上'))
    await expect(o.relay.send('研发', '旧话')).rejects.toThrow()
    fail.mockRestore()
    await o.idle()
    await o.relay.newChat('研发')
    const lines = o.log().length
    await expect(o.relay.retryLast('研发')).rejects.toThrow('另一段对话')
    expect(o.log()).toHaveLength(lines)
    await o.say('从头聊')
    expect(JSON.stringify([o.starts().slice(1), o.last().sent])).not.toContain('蓝鲸')
  })

  it('断网时排着的话：新开和撤回都先停住，不自动发进另一段；点「发出去」才发', async () => {
    const o = office()
    await o.say('你好')
    const old = loadSession(o.place.state, o.dir)!.会话
    let off = true
    const net = vi.spyOn(connectivity, 'blocked', 'get').mockImplementation(() => off)
    const queue = () => o.relay.queueState('研发').队列
    const settle = async () => { o.relay.networkChanged(); await new Promise((r) => setTimeout(r, 30)); await o.idle() }
    await o.relay.submit('研发', '接着旧方案改')
    await o.relay.newChat('研发')
    off = false
    await settle()
    expect(queue()).toMatchObject([{ 文字: '接着旧方案改', 状态: '还没发', 原因: expect.stringContaining('新开了对话') }])
    expect(o.relay.pendingChat('研发')).toBeDefined()
    await o.relay.queueAction('研发', queue()[0]!.id, 'withdraw')
    off = true
    await o.relay.submit('研发', '乙项目任务')
    await o.relay.undoNewChat('研发')
    off = false
    await settle()
    expect(queue()).toMatchObject([{ 文字: '乙项目任务', 状态: '还没发', 原因: expect.stringContaining('撤回了新对话') }])
    expect(o.brains.flatMap((b) => b.sent).join()).not.toContain('乙项目')
    o.relay.shutdown()
    const again = office('codex', o.place)
    again.relay.networkChanged()
    await new Promise((r) => setTimeout(r, 30))
    expect(again.brains.flatMap((b) => b.sent)).toEqual([])
    await again.relay.queueAction('研发', again.relay.queueState('研发').队列[0]!.id, 'send')
    await again.idle()
    expect(again.starts().at(-1)!.resume).toBe(old)
    net.mockRestore()
  })

  it('保密题的回答碰巧和分隔线的字一样：分隔线照样认得出', async () => {
    const o = office()
    await o.say('暗号是蓝鲸')
    const secrets = (o.relay as unknown as { rt: Map<string, { secrets: { learn(v: string, o: string[]): void } }> }).rt.get('研发')!.secrets
    secrets.learn('对话', [])
    await o.relay.newChat('研发')
    const at = chatStart(o.log())
    expect(at).toBe(o.log().at(-1)!.序号)
    secrets.learn(String(at), [])
    await o.relay.undoNewChat('研发')
    expect(chatStart(o.log())).toBe(0)
  })

  it('第一句送到了，只是撤回信息删不掉：不报没发出去，也不能再撤回', async () => {
    const o = office()
    await o.say('你好')
    await o.relay.newChat('研发')
    const rm = fs.rmSync
    const stuck = vi.spyOn(fs, 'rmSync').mockImplementation((f, opts) => {
      if (String(f).includes('待新开')) throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      rm(f, opts)
    })
    const rename = fs.renameSync
    const full = vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => {
      if (String(b).includes('待新开')) throw new Error('ENOSPC')
      return rename(a, b)
    })
    await o.say('从头聊')
    expect(texts(o.log()).join()).not.toContain('大脑没接上')
    expect(o.relay.pendingChat('研发')).toBeUndefined()
    await expect(o.relay.undoNewChat('研发')).rejects.toThrow('撤不回')
    stuck.mockRestore()
    full.mockRestore()
    o.relay.shutdown()
    const again = office('codex', o.place)
    expect(again.relay.pendingChat('研发')).toBeUndefined()
  })

  it('新对话里例行任务边做边问，你答了：算聊过了，不能再撤回', async () => {
    const o = office()
    await o.say('暗号是蓝鲸')
    await o.relay.switchBrain('研发', 'claude')
    await o.relay.switchBrain('研发', 'codex') // 有一份还没送出去的交接
    await o.relay.newChat('研发')
    vi.spyOn(FakeBrain.prototype, 'send').mockImplementation(async function (this: FakeBrain, text) { this.sent.push(text); return { turnId: '1' } })
    ;(FakeBrain.prototype as unknown as { steer: unknown }).steer = async function (this: FakeBrain, text: string) { this.sent.push(text) }
    await o.relay.send('研发', '整理日报', undefined, { 事: '日报' })
    o.last().event({ t: 'say', itemId: 'q', text: '选哪个？', 选择: [{ 标题: '选哪个', 选项: ['甲', '乙'] }] })
    const q = o.log().findLast((e) => e.选择)!.序号
    expect(o.relay.pendingChat('研发')).toBeDefined()
    await o.relay.pickChoice('研发', q, [{ 选: ['甲'], 写: '' }])
    delete (FakeBrain.prototype as unknown as { steer?: unknown }).steer
    o.last().event({ t: 'turn-end', turnId: '1', 状态: '完成' })
    await o.idle()
    expect(o.relay.pendingChat('研发')).toBeUndefined()
    await expect(o.relay.undoNewChat('研发')).rejects.toThrow('撤不回')
    // 之后会话丢了要重开：上一段没送出去的交接也不会跟进来
    vi.restoreAllMocks()
    o.relay.shutdown()
    clearSession(o.place.state, o.dir)
    const again = office('codex', o.place)
    await again.say('接着聊')
    expect(JSON.stringify([again.starts(), again.last().sent])).not.toContain('蓝鲸')
  })

  it('撤回时换过大脑：旧题答不回去了，不再催', async () => {
    const o = office()
    await ask(o)
    await o.relay.newChat('研发')
    await o.relay.switchBrain('研发', 'claude')
    await o.relay.undoNewChat('研发')
    expect(choiceState(o.log()).unanswered).toEqual([])
    expect(o.relay.questionSeq('研发')).toBeUndefined()
  })

  it('新对话里例行任务问的题，撤回后不再等；撤回前那道照旧能答', async () => {
    const o = office()
    const old = await ask(o)
    await o.relay.newChat('研发')
    const again = await ask(o, { 事: '日报' })
    expect(o.relay.questionSeq('研发')).toBe(again)
    await o.relay.undoNewChat('研发')
    expect(choiceState(o.log()).unanswered).toEqual([old])
    expect(o.relay.questionSeq('研发')).toBe(old)
  })

  it('新对话里说的话碰巧和旧题选项一样：不算答了旧题', async () => {
    const o = office()
    const old = await ask(o)
    await o.relay.newChat('研发')
    await o.say('甲')
    expect(choiceState(o.log()).answered.has(old)).toBe(false)
    expect(choiceState(o.log()).stale.has(old)).toBe(true)
  })

  it('被换过模型再点错新开：撤回后还写着实际用的那个；中途改选了别的就不写', async () => {
    const o = office('claude')
    writeBrainSetting(o.dir, 'claude', { 模型: 'opus' })
    await o.say('你好')
    const 换过 = { 从: 'claude-opus-5-6', 到: 'claude-opus-5-5' }
    const degrade = () => o.last().event({ t: 'info', info: { 脑: 'claude', 程序: 'fake', 版本: 'test', 登录: '已登录', 计费: '不知道', 模型: 换过.到, 换过 } })
    degrade()
    await o.relay.newChat('研发')
    expect(o.relay.info('研发')?.换过).toBeUndefined()
    o.relay.shutdown()
    const again = office('claude', o.place)
    const back = async () => { await again.relay.undoNewChat('研发'); return again.relay.prepare('研发') }
    expect(await back()).toMatchObject({ 模型: 换过.到, 换过 })
    // 预热报的是你选的那个，还没真聊，不算换回来了
    again.brains.at(-1)!.event({ t: 'info', info: { 脑: 'claude', 程序: 'fake', 版本: 'test', 登录: '已登录', 计费: '不知道', 模型: 换过.从 } })
    expect(again.relay.info('研发')).toMatchObject({ 模型: 换过.到, 换过 })
    await again.relay.newChat('研发')
    expect((await again.relay.prepare('研发'))?.换过).toBeUndefined()
    writeBrainSetting(o.dir, 'claude', { 模型: 'sonnet' })
    expect((await back())?.换过).toBeUndefined()
    writeBrainSetting(o.dir, 'claude', { 模型: 'opus' })
    await again.relay.newChat('研发')
    expect((await back())?.换过).toEqual(换过)
    await again.say('接着聊')
    expect(again.relay.info('研发')?.换过).toBeUndefined()
  })

  it('新对话里的会话丢了、或者换大脑：只交接新的这段', async () => {
    const o = office()
    await o.say('暗号是蓝鲸')
    await o.relay.newChat('研发')
    await o.say('新话题是红茶')
    const opts = { dir: o.dir, 名字: '演练员工', 到: 'claude' as const }
    for (const body of [buildHandoff({ ...opts, 原因: '新开会话' }), prepareSwitchHandoff({ ...opts, 从: 'codex', 原因: '换大脑' }).fallback(true)]) {
      expect(body).toContain('红茶')
      expect(body).not.toContain('蓝鲸')
    }
  })

  it('点了新开又换大脑，再撤回：前面聊的交接给新大脑', async () => {
    const o = office()
    await o.say('暗号是蓝鲸')
    await o.relay.newChat('研发')
    await o.relay.switchBrain('研发', 'claude')
    await o.relay.undoNewChat('研发')
    await o.say('接着聊')
    expect(JSON.stringify([o.last().starts, o.last().sent])).toContain('蓝鲸')
  })

  it('换大脑后交接还没送出就新开：那份交接也不带；撤回后照样带', async () => {
    const o = office()
    await o.say('暗号是蓝鲸')
    await o.relay.switchBrain('研发', 'claude')
    await o.relay.newChat('研发')
    await o.relay.undoNewChat('研发')
    await o.relay.newChat('研发')
    await o.say('从头聊')
    expect(JSON.stringify([o.last().starts, o.last().sent])).not.toContain('蓝鲸')
    o.relay.shutdown()
    const again = office('codex', o.place)
    await again.say('接着聊')
    expect(JSON.stringify(again.starts())).not.toContain('蓝鲸')
  })

  it('第三方 Claude（会话不存盘）：撤回后还是原来那个进程', async () => {
    const o = office('claude')
    writeBrainSetting(o.dir, 'claude', { 模型: 'zhipu-coding/glm-5' })
    await o.relay.send('研发', '你好')
    await o.idle()
    const live = o.last()
    await o.relay.newChat('研发')
    expect(live.closed).toBe(false)
    await o.relay.undoNewChat('研发')
    await o.say('接着聊')
    expect(live.sent.some((x) => x.includes('接着聊'))).toBe(true)
    await o.relay.newChat('研发')
    await o.say('从头聊')
    expect(live.closed).toBe(true)
    expect(live.sent.some((x) => x.includes('从头聊'))).toBe(false)
    expect(JSON.stringify([o.last().starts, o.last().sent])).not.toContain('接着聊')
  })

  it('后台活交回时还没发第一句：在新对话里汇报，仍然能撤回', async () => {
    vi.spyOn(taskCapability, 'tasksEnabled').mockReturnValue(true)
    const place = tempPlace()
    const tasks = new TaskScheduler({ ready: () => false, run: vi.fn(), stop: vi.fn() }, { wake: vi.fn(), mark: vi.fn(), commandEnv: () => ({}) })
    const o = office('codex', place, { tasks })
    await o.say('暗号是蓝鲸')
    const old = loadSession(place.state, o.dir)!.会话
    await o.relay.newChat('研发')
    o.relay.notifyTask('研发', '【Crewdeck 内部轮】后台活做完了')
    await until(() => (o.last().starts.at(-1)?.resume ?? '') !== old && o.last().sent.length > 0 && o.brains.length > 1)
    await o.idle()
    expect(o.starts().at(-1)!.resume).toBeUndefined()
    expect(o.relay.pendingChat('研发')).toBeDefined()
    // 后台汇报那一轮被换了模型：员工一个字没说，老板也要看得到
    const lines = o.log().length
    o.last().hold = true
    o.relay.notifyTask('研发', '【Crewdeck 内部轮】又做完一件')
    await until(() => o.relay.status('研发') !== '空闲' && o.last().sent.length > 1)
    o.last().event({ t: 'model-swap', 从: 'claude-opus-5-6', 到: 'claude-opus-5-5' })
    expect(texts(o.log().slice(lines))).toEqual(['Opus 5.6 被安全检查拦下，从这里起换成 Opus 5.5 回答'])
    o.last().finish('无需打扰')
    await o.idle()
    await o.relay.undoNewChat('研发')
    expect(loadSession(place.state, o.dir)!.会话).toBe(old)
  })

  it('被换模型的提示记进对话，在它的回答之前', async () => {
    const o = office('claude')
    await o.say('你好')
    const b = o.last()
    b.hold = true
    await o.relay.send('研发', '接着聊')
    b.event({ t: 'model-swap', 从: 'claude-opus-5-6', 到: 'claude-opus-5-5' })
    b.finish('好的')
    await o.idle()
    const list = o.log().map((e) => e.内容)
    const mark = 'Opus 5.6 被安全检查拦下，从这里起换成 Opus 5.5 回答'
    expect(list).toContain(mark)
    expect(list.indexOf(mark)).toBeLessThan(list.lastIndexOf('好的'))
  })

  it('新段第一句没发成又撤回：那句不能重试进原来那段；再说一句照常', async () => {
    const o = office()
    await o.say('暗号是蓝鲸')
    await o.relay.newChat('研发')
    const fail = vi.spyOn(FakeBrain.prototype, 'send').mockRejectedValueOnce(new Error('连不上'))
    await expect(o.relay.send('研发', '乙项目方案')).rejects.toThrow()
    fail.mockRestore()
    await o.idle()
    await o.relay.undoNewChat('研发')
    await expect(o.relay.retryLast('研发')).rejects.toThrow('另一段对话')
    await o.say('接着聊')
    expect(o.brains.flatMap((b) => b.sent).join()).not.toContain('乙项目')
  })

  it('连开三段：第二段里碰巧同名的话，始终不算答了第一段的题', async () => {
    const o = office()
    const old = await ask(o)
    await o.relay.newChat('研发')
    await o.say('甲')
    await o.relay.newChat('研发')
    expect(choiceState(o.log()).answered.has(old)).toBe(false)
    expect(choiceState(o.log()).stale.has(old)).toBe(true)
    await o.relay.undoNewChat('研发')
    expect(choiceState(o.log()).answered.has(old)).toBe(false)
  })

  it('在新对话里换过大脑再撤回：以后再换大脑，前面聊的照样交接', async () => {
    const o = office()
    await o.say('暗号是蓝鲸')
    await o.relay.newChat('研发')
    await o.relay.switchBrain('研发', 'claude')
    await o.relay.undoNewChat('研发')
    const body = prepareSwitchHandoff({ dir: o.dir, 名字: '演练员工', 从: 'claude', 到: 'dsh', 原因: '换大脑' }).fallback(true)
    expect(body).toContain('蓝鲸')
  })

  it('对话文件夹一时读不到：不当成没新开过，恢复后还能撤回', async () => {
    const o = office()
    await o.say('暗号是蓝鲸')
    const before = loadSession(o.place.state, o.dir)
    await o.relay.newChat('研发')
    const list = fs.readdirSync
    const busy = vi.spyOn(fs, 'readdirSync').mockImplementation(((d: fs.PathLike, opts: never) => {
      if (String(d).endsWith('对话')) throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      return list(d, opts)
    }) as typeof fs.readdirSync)
    expect(o.relay.pendingChat('研发')).toBeUndefined()
    busy.mockRestore()
    expect(o.relay.pendingChat('研发')).toBeDefined()
    expect(chatSession(o.place.state, o.dir)).toBeUndefined()
    await o.relay.undoNewChat('研发')
    expect(loadSession(o.place.state, o.dir)).toEqual(before)
  })

  it('旧会话号删不掉：不碍事，旧进程放下，下一句开新的', async () => {
    const o = office()
    await o.say('暗号是蓝鲸')
    const live = o.last(), before = loadSession(o.place.state, o.dir)!.会话
    const rm = fs.rmSync
    const stuck = vi.spyOn(fs, 'rmSync').mockImplementation((f, opts) => {
      if (String(f).includes(`${path.sep}会话${path.sep}`)) throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      rm(f, opts)
    })
    await o.relay.newChat('研发')
    await o.say('新项目')
    stuck.mockRestore()
    expect(live.sent.join()).not.toContain('新项目')
    expect(o.starts().at(-1)!.resume).not.toBe(before)
  })

  it('原来的会话号一时读不出：不新开，什么都不变', async () => {
    const o = office()
    await o.say('暗号是蓝鲸')
    const before = loadSession(o.place.state, o.dir), lines = o.log().length
    const read = fs.readFileSync
    const busy = vi.spyOn(fs, 'readFileSync').mockImplementation(((f: fs.PathOrFileDescriptor, opts: never) => {
      if (String(f).includes(`${path.sep}会话${path.sep}`)) throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      return read(f, opts)
    }) as typeof fs.readFileSync)
    await expect(o.relay.newChat('研发')).rejects.toThrow('读不出')
    busy.mockRestore()
    expect(o.log()).toHaveLength(lines)
    expect(o.relay.pendingChat('研发')).toBeUndefined()
    expect(loadSession(o.place.state, o.dir)).toEqual(before)
  })

  it('补记上一段的回答：不影响还能撤回；新段里答了题但没记下：不能再撤回', async () => {
    const o = office('claude')
    await o.say('你好')
    const { appendEntry } = await import('../../src/main/conversation/log')
    appendEntry(o.dir, '确认', { 卡: '旧卡', 状态: '等你', 种类: '选择题' })
    await o.relay.newChat('研发')
    appendEntry(o.dir, '确认', { 卡: '旧卡', 状态: '你回答了', 补记: true })
    expect(o.relay.pendingChat('研发')).toBeDefined()
    vi.spyOn(FakeBrain.prototype, 'send').mockImplementation(async function (this: FakeBrain, text) { this.sent.push(text); return { turnId: '1' } })
    await o.relay.send('研发', '整理日报', undefined, { 事: '日报' })
    o.last().event({ t: 'ask', key: 'k', ask: { 种类: '选择题', 问题: [{ id: 'q', 标题: '选哪个', 问题: '选哪个', 选项: ['甲', '乙'] }] } } as unknown as BrainEvent)
    const card = o.relay.pendingCards('研发')[0]!
    const full = vi.spyOn(fs, 'appendFileSync').mockImplementation(() => { throw new Error('ENOSPC') })
    o.relay.answer('研发', card, { 回答: { q: '甲' } })
    full.mockRestore()
    expect(o.relay.unloggedAnswers('研发')).toEqual({ [card]: '你回答了' })
    o.last().event({ t: 'turn-end', turnId: '1', 状态: '完成' })
    await o.idle()
    expect(o.relay.pendingChat('研发')).toBeUndefined()
  })

  it('撤回时待答题没存进去：下次重开照样对得上', async () => {
    const o = office()
    const old = await ask(o)
    await o.relay.newChat('研发')
    const rename = fs.renameSync
    let once = true
    const full = vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => {
      if (once && String(b).includes('待发消息')) { once = false; throw new Error('ENOSPC') }
      return rename(a, b)
    })
    await o.relay.undoNewChat('研发').catch(() => undefined)
    full.mockRestore()
    o.relay.pendingChat('研发') // 窗口随后来问状态，不能就此当补完了
    o.relay.shutdown()
    const again = office('codex', o.place)
    expect(choiceState(again.log()).unanswered).toEqual([old])
    expect(again.relay.questionSeq('研发')).toBe(old)
  })

  it('第一句送到时旧交接没清掉：重开后第二句也不带它', async () => {
    const o = office()
    await o.say('暗号是蓝鲸')
    await o.relay.switchBrain('研发', 'claude')
    await o.relay.newChat('研发')
    const rename = fs.renameSync
    const full = vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => {
      if (String(b).includes('当前大脑')) throw new Error('ENOSPC')
      return rename(a, b)
    })
    await o.say('从头聊')
    expect(o.relay.pendingChat('研发')).toBeUndefined()
    full.mockRestore()
    o.relay.shutdown()
    const again = office('codex', o.place)
    await again.say('第二句')
    expect(JSON.stringify([again.starts(), again.last().sent])).not.toContain('蓝鲸')
  })

  // 放最后：这里登记的保密值在整个文件里都算数
  it('存着的密钥碰巧和分隔线的字、序号一样：照样认得出', async () => {
    const o = office()
    await o.say('暗号是蓝鲸')
    protect('新对话')
    await o.relay.newChat('研发')
    const at = o.relay.pendingChat('研发')!
    expect(at).toBe(chatStart(o.log()))
    protect(String(at))
    await o.relay.undoNewChat('研发')
    expect(chatStart(o.log())).toBe(0)
    await o.say('接着聊')
    expect(o.relay.pendingChat('研发')).toBeUndefined()
  })
})
