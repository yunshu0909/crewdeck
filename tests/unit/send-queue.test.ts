import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { AttachFile } from '../../src/main/brains/attach'
import { SendRejected, type Brain, type BrainEvent, type BrainInfo, type SendReceipt } from '../../src/main/brains/types'
import { choiceState } from '../../src/shared/choice'
import { buildHandoff } from '../../src/main/handoff/build'
import { Relay } from '../../src/main/relay'
import { SendQueue } from '../../src/main/send-queue'
import { acceptGuard } from '../../src/main/employees/guard'
import { employeeIdentity } from '../../src/main/brains/current'
import { appendEntry, readLog } from '../../src/main/conversation/log'
import { checkAttachments } from '../../src/main/attachments'
import { tempPlace, goodConfig, writeEmployee } from './helpers'
import { until } from './brain-helpers'

class TestBrain implements Brain {
  readonly id = 'codex'
  private emit?: (e: BrainEvent) => void
  readonly messages: Array<{ text: string; files?: AttachFile[] }> = []
  receipt?: () => Promise<SendReceipt>
  async open(): Promise<BrainInfo> {
    return { 脑: this.id, 程序: 'fake', 版本: 'test', 登录: '已登录', 计费: '不知道' }
  }
  async start() { return { sessionId: 'test', resumed: false } }
  async send(text: string, files?: AttachFile[]) {
    this.messages.push({ text, files })
    return this.receipt?.() ?? { turnId: String(this.messages.length) }
  }
  choice(text: string) {
    this.emit?.({ t: 'say', itemId: text, text, 选择: [{ 标题: text, 选项: ['同意', '拒绝'] }] })
  }
  pendingSteers: Array<() => void> = []
  steer() { return new Promise<void>((resolve) => this.pendingSteers.push(resolve)) }
  async interrupt() { this.finish('被打断') }
  answer() {}
  close() {}
  onEvent(cb: (e: BrainEvent) => void) { this.emit = cb }
  say(text: string) { this.emit?.({ t: 'say', itemId: String(this.messages.length), text }) }
  finish(状态: '完成' | '被打断' = '完成') {
    this.emit?.({ t: 'turn-end', turnId: String(this.messages.length), 状态 })
  }
}

let relay: Relay | undefined
afterEach(() => {
  relay?.shutdown()
  relay = undefined
})

function setup() {
  const place = tempPlace()
  const brain = new TestBrain()
  const dir = writeEmployee(place.root, '甲', goodConfig({ 工作目录: '{根}/项目' }))
  acceptGuard(place, '甲')
  relay = new Relay(place, () => brain, () => undefined)
  return { place, brain, dir, r: relay, queue: () => relay!.queueState('甲').队列 }
}

it('等当前轮和回执都结束才逐条发送，提前到的事件写在对应用户话之后', async () => {
  const { r, brain, dir, queue } = setup()
  await r.submit('甲', '当前轮')
  await r.submit('甲', '第二条')
  await r.submit('甲', '第三条')
  let accept!: (receipt: SendReceipt) => void
  brain.receipt = () => new Promise((resolve) => { accept = resolve })
  brain.say('第一轮结束了。')
  brain.finish()
  await until(() => brain.messages.length === 2)
  brain.say('第二轮结束了。')
  brain.finish()
  expect(queue().map((m) => m.文字)).toEqual(['第二条', '第三条'])
  expect(readLog(dir).entries.map((e) => e.内容)).not.toContain('第二条')
  expect(brain.messages).toHaveLength(2)
  brain.receipt = undefined
  accept({ turnId: '2' })
  await until(() => brain.messages.length === 3 && queue().length === 0)
  expect(brain.messages.map((m) => m.text)).toEqual(['当前轮', '第二条', '第三条'])
  const contents = readLog(dir).entries.map((e) => e.内容)
  expect(contents.slice(contents.indexOf('第二条'), contents.indexOf('第三条') + 1)).toEqual([
    '第二条', '开始', '第二轮结束了。', '结束', '第三条'
  ])
})

it('失败和附件单发都不会清除已有文字待答，确实发送的文字才会清除', async () => {
  const { r, brain, dir, place, queue } = setup()
  appendEntry(dir, '你', '帮我选')
  appendEntry(dir, '标记', '开始')
  appendEntry(dir, '员工', '用 A 还是 B？')
  appendEntry(dir, '标记', '结束')
  expect(r.routineWaiting('甲')).toBe(true)
  brain.receipt = async () => { throw new SendRejected('这句没接上') }
  await expect(r.submit('甲', '用 A')).resolves.toMatchObject({ 已记下: { 内容: '用 A' }, 失败: '这句没接上' })
  expect(r.queueState('甲').等你回答).toBe(true)
  brain.receipt = undefined
  const file = path.join(place.root, '说明.txt')
  fs.writeFileSync(file, '附件')
  await r.submit('甲', '', [{ 路径: file }])
  brain.say('附件收到了。')
  brain.finish()
  expect(r.routineWaiting('甲')).toBe(true)
  await r.submit('甲', '用 A')
  brain.finish()
  expect(r.routineWaiting('甲')).toBe(false)
  expect(queue()).toEqual([])
})

it('用文字回答选项，重试成功后题目收起，交接只带一份原话', async () => {
  const { r, brain, dir, place } = setup()
  const rebuild = (state: string) => new SendQueue(path.join(place.state, state), dir, employeeIdentity(dir))
  await r.submit('甲', '帮我选')
  brain.choice('确认吗？')
  brain.finish()
  const waiting = () => choiceState(readLog(dir).entries).unanswered
  const handoff = () => buildHandoff({ dir, 名字: '甲', 从: 'codex', 到: 'claude', 原因: '换大脑' })
  brain.receipt = async () => { throw new SendRejected('这句没接上') }
  await r.submit('甲', '同意')
  expect(waiting()).toHaveLength(1)
  expect(rebuild('失败后').waiting).toBe(true)
  expect(handoff()).not.toContain('老板：同意')
  brain.receipt = undefined
  await r.retryLast('甲')
  brain.say('已经办好了。')
  brain.finish()
  expect.soft(rebuild('重试后').waiting).toBe(false)
  expect.soft(waiting()).toEqual([])
  expect.soft(handoff().match(/老板：同意/g)).toHaveLength(1)
  expect(readLog(dir).entries.filter(e => e.类 === '你' && e.内容 === '同意')).toHaveLength(1)
})

it('重开按消息编号对账，未确认只可撤回，同名新员工拿不到旧队列', async () => {
  const { place, dir, r, brain, queue } = setup()
  const saved = new SendQueue(place.state, dir, employeeIdentity(dir))
  const paste = checkAttachments([{ 名字: '截图.png', 数据: 'iVBORw0KGgo=' }])
  saved.enqueue('已经送到', [], 0)
  const delivered = saved.next()!
  saved.begin(delivered)
  appendEntry(dir, '你', '已经送到', undefined, { 消息ID: delivered.id })
  saved.enqueue('不知是否送到', paste, 1)
  const unknown = saved.next()!
  saved.begin(unknown)
  saved.enqueue('重开手动发', paste, 1)

  expect(queue().map((m) => [m.文字, m.状态, m.可发])).toEqual([
    ['不知是否送到', '还没发', false], ['重开手动发', '还没发', true]
  ])
  expect(brain.messages).toEqual([])
  await expect(r.queueAction('甲', unknown.id, 'send')).rejects.toThrow('不能手动发出')
  await r.queueAction('甲', unknown.id, 'withdraw')
  const folder = fs.realpathSync(path.join(place.state, '待发消息'))
  const savedDir = path.join(folder, fs.readdirSync(folder)[0]!)
  expect(fs.existsSync(path.join(savedDir, unknown.id))).toBe(false)

  await r.queueAction('甲', queue()[0]!.id, 'send')
  const deliveredPaste = brain.messages[0]!.files![0]!
  expect(fs.readFileSync(deliveredPaste.路径).toString('base64')).toBe('iVBORw0KGgo=')
  expect(readLog(dir).entries.find((e) => e.内容 === '重开手动发')?.附件?.[0]).toMatchObject({ 在文件夹里: true })
  await r.submit('甲', '旧员工的话')
  fs.renameSync(dir, path.join(place.root, '旧员工'))
  writeEmployee(place.root, '甲', goodConfig({ 工作目录: '{根}/项目' }))
  expect(queue()).toEqual([])
  brain.finish()
  expect(queue()).toEqual([])
})

it('原文件移走只留下待人工处理的那条，不交给大脑', async () => {
  const { r, brain, place, queue } = setup()
  const file = path.join(place.root, '移走.txt')
  fs.writeFileSync(file, '原文件')
  await r.submit('甲', '开始')
  await r.submit('甲', '', [{ 路径: file }])
  fs.unlinkSync(file)
  brain.finish()
  await until(() => queue()[0]?.状态 === '还没发')
  expect(queue()[0]?.原因).toContain('找不到了')
  expect(brain.messages.map((m) => m.text)).toEqual(['开始'])
  expect(r.routineWaiting('甲')).toBe(true)
  await r.queueAction('甲', queue()[0]!.id, 'withdraw')
  expect(r.routineWaiting('甲')).toBe(false)
})

it('同轮两个选项提交都结算后才放行下一条用户消息', async () => {
  const { r, brain, dir } = setup()
  await r.submit('甲', '本轮')
  brain.choice('第一条选择？')
  brain.choice('第二条选择？')
  await r.submit('甲', '还有一件')
  const qs = readLog(dir).entries.filter((e) => e.选择)
  const first = r.pickChoice('甲', qs[0]!.序号, ['同意'])
  const second = r.pickChoice('甲', qs[1]!.序号, ['同意'])
  brain.finish()
  brain.pendingSteers[0]!()
  await first
  await new Promise((resolve) => setImmediate(resolve))
  expect(brain.messages.map((m) => m.text)).toEqual(['本轮'])
  brain.pendingSteers[1]!()
  await second
  await until(() => brain.messages.length === 2)
})

it('#106 排队的话记下当时发给谁：重开读回还在；换了接收方就停在「还没发」，点发出才照现在的发', async () => {
  const { place, dir, r, brain, queue } = setup()
  await r.submit('甲', '当前轮')
  await r.submit('甲', '排着的一句')
  const id = queue()[0]!.id
  const reread = new SendQueue(place.state, dir, employeeIdentity(dir))
  expect(reread.get(id).接收方).toBe('official')
  // 当时排给第三方、现在是官方：不发，停住
  const stale = { ...reread.get(id), 接收方: 'deepseek/deepseek-flash', reason: undefined, intent: undefined }
  const before = brain.messages.length
  brain.finish()
  await until(() => !r.queueState('甲').队列.length)
  brain.finish()
  await until(() => r.status('甲') === '空闲')
  await expect(r.send('甲', stale.text, undefined, undefined, undefined, undefined, stale)).rejects.toThrow('这句排队时的模型和现在不一样')
  // 排的时候是官方、发的时候也是官方：正常送到
  expect(brain.messages.slice(before).map((m) => m.text)).toEqual(['排着的一句'])
})

it('离线消息重开后按序接续，发送过但没回执的那条仍要确认', async () => {
  const { connectivity } = await import('../../src/main/connectivity')
  const { vi } = await import('vitest')
  const { r, place, dir, brain } = setup()
  const blocked = vi.spyOn(connectivity, 'blocked', 'get').mockReturnValue(true)
  try {
    await r.submit('甲', '撤回这一条')
    await r.submit('甲', '重开后发出')
    await r.queueAction('甲', r.queueState('甲').队列[0]!.id, 'withdraw')
    expect(brain.messages).toHaveLength(0)
    r.shutdown()
    const next = relay = new Relay(place, () => brain, () => undefined)
    next.startup()
    expect(next.queueState('甲').队列.map(x => x.文字)).toEqual(['重开后发出'])
    blocked.mockReturnValue(false)
    next.networkChanged()
    next.networkChanged()
    await until(() => brain.messages.length === 1 && next.queueState('甲').队列.length === 0)
    brain.finish()
    expect(readLog(dir).entries.filter(x => x.类 === '你').map(x => x.内容)).toEqual(['重开后发出'])
    blocked.mockReturnValue(true)
    const q = new SendQueue(place.state, dir, employeeIdentity(dir))
    q.enqueue('送过了', [], 1)
    q.begin(q.next()!)
    expect(new SendQueue(place.state, dir, employeeIdentity(dir)).next()).toBeUndefined()
  } finally { blocked.mockRestore() }
})
