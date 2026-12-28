import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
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

it('盯盘出事：有题没答也能叫醒，说完那道题还在；它在忙就不行', async () => {
  const { r, brain, dir } = setup()
  appendEntry(dir, '你', '帮我选')
  appendEntry(dir, '标记', '开始')
  appendEntry(dir, '员工', '用 A 还是 B？')
  appendEntry(dir, '标记', '结束')
  expect([r.routineWaiting('甲'), r.routineWaiting('甲', true)]).toEqual([true, false])
  await r.send('甲', '【盯到了】金价跌满 2%', undefined, { 事: '金价今天跌了 2.5%', 时刻: '2026-11-20T00:00:00.000Z', 盯: '07:35 金价跌满 2%' })
  expect(r.status('甲')).not.toBe('空闲')
  brain.say('金价跌到 3,594。')
  brain.finish()
  expect(r.queueState('甲').等你回答).toBe(true)
  await r.submit('甲', '用 A')
  brain.finish()
  expect(r.routineWaiting('甲')).toBe(false)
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
  const unknown = saved.get(saved.snapshot()[1]!.id)
  saved.begin(unknown)
  saved.enqueue('队首撤回后自动发', paste, 1)

  await r.startup()
  await new Promise(resolve => setImmediate(resolve))
  expect(queue().map((m) => [m.文字, m.状态, m.可发, m.原因])).toEqual([
    ['不知是否送到', '还没发', false, '送达未确认'], ['队首撤回后自动发', '排队中', false, undefined]
  ])
  expect(brain.messages).toEqual([])
  await expect(r.queueAction('甲', unknown.id, 'send')).rejects.toThrow('不能手动发出')
  await r.queueAction('甲', unknown.id, 'withdraw')
  const folder = fs.realpathSync(path.join(place.state, '待发消息'))
  const savedDir = path.join(folder, fs.readdirSync(folder)[0]!)
  expect(fs.existsSync(path.join(savedDir, unknown.id))).toBe(false)

  await until(() => brain.messages.length === 1 && queue().length === 0)
  const deliveredPaste = brain.messages[0]!.files![0]!
  expect(fs.readFileSync(deliveredPaste.路径).toString('base64')).toBe('iVBORw0KGgo=')
  expect(readLog(dir).entries.find((e) => e.内容 === '队首撤回后自动发')?.附件?.[0]).toMatchObject({ 在文件夹里: true })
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

it('边干边问的回答：它收下后马上接着说，记录里也是你的回答在前、紧跟着那道题', async () => {
  const { r, brain, dir } = setup()
  await r.submit('甲', '本轮')
  brain.choice('选猫还是狗？')
  brain.steer = async (_text?: string, _files?: AttachFile[], onTaken?: () => void) => {
    onTaken?.()
    brain.say('你选了：同意')
    brain.finish()
  }
  const q = readLog(dir).entries.find((e) => e.选择)!
  const sent = await r.pickChoice('甲', q.序号, ['同意'])
  const after = readLog(dir).entries.filter((e) => e.序号 > q.序号 && (e.类 === '你' || e.类 === '员工'))
  expect(after.map((e) => e.内容)).toEqual(['同意', '你选了：同意'])
  expect(after[0]!.序号).toBe(sent.序号)
  await expect(r.pickChoice('甲', q.序号, ['同意'])).rejects.toThrow('已经答过')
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

it.each(['上一句没发成', '被你停下', '有新问题等你回答'])('重开保留队首原因「%s」，后面不抢发', async reason => {
  const { r, place, dir, brain, queue } = setup()
  const q = new SendQueue(place.state, dir, employeeIdentity(dir))
  q.enqueue('受阻', [], 0)
  q.freeze(Infinity, reason)
  q.enqueue('后一句', [], 1)
  expect(new SendQueue(place.state, dir, employeeIdentity(dir)).next()).toBeUndefined()
  await r.startup()
  await new Promise(resolve => setImmediate(resolve))
  expect(brain.messages).toHaveLength(0)
  expect(queue()).toMatchObject([{ 原因: reason, 可发: true }, { 状态: '排队中' }])
  await r.queueAction('甲', queue()[0]!.id, 'send')
  brain.finish()
  await until(() => brain.messages.length === 2)
  expect(brain.messages.map(x => x.text)).toEqual(['受阻', '后一句'])
})

it('点停下不等大脑回执，立即退出也不会自动发', async () => {
  const { r, place, brain, queue } = setup()
  await r.submit('甲', '当前轮')
  await r.submit('甲', '先等我确认')
  await r.submit('甲', '也等我确认')
  vi.spyOn(brain, 'interrupt').mockResolvedValue()
  await r.stop('甲')
  await r.shutdown()
  const next = relay = new Relay(place, () => brain, () => {})
  await next.startup()
  await new Promise(resolve => setImmediate(resolve))
  expect(queue()).toMatchObject([{ 原因: '被你停下', 可发: true }, { 原因: '被你停下', 可发: false }])
  await expect(next.queueAction('甲', queue()[1]!.id, 'send')).rejects.toThrow('不能手动发出')
  expect(brain.messages.map(x => x.text)).toEqual(['当前轮'])
})

it.each(['被你停下', '有新问题等你回答', '上一句没发成', '送达未确认'])('重开后只剩「%s」的旧话，新话直发，旧话原样保留', async reason => {
  const { r, place, dir, brain, queue } = setup()
  const saved = new SendQueue(place.state, dir, employeeIdentity(dir))
  saved.enqueue('旧话', [], 0)
  if (reason === '送达未确认') saved.begin(saved.next()!)
  else if (reason === '有新问题等你回答') saved.questionEnded(1)
  else saved.freeze(Infinity, reason)
  await r.startup()
  const before = queue()
  expect(before).toMatchObject([{ 文字: '旧话', 原因: reason, 可发: reason !== '送达未确认' }])
  expect(await r.submit('甲', '新打的话')).toHaveProperty('已送')
  brain.finish()
  await new Promise(resolve => setImmediate(resolve))
  expect(brain.messages.map(m => m.text)).toEqual(['新打的话'])
  expect(queue()).toEqual(before)
})

it('撤回最后一句待自动发的话后，只剩停着的旧话，新话直发', async () => {
  const { r, place, dir, brain, queue } = setup()
  const saved = new SendQueue(place.state, dir, employeeIdentity(dir))
  saved.enqueue('第一句', [], 0)
  saved.enqueue('第二句', [], 0)
  saved.freeze(Infinity, '被你停下')
  saved.enqueue('待自动发', [], 1)
  await r.startup()
  await r.queueAction('甲', queue()[2]!.id, 'withdraw')
  expect(await r.submit('甲', '另做这件')).toHaveProperty('已送')
  expect(brain.messages.map(m => m.text)).toEqual(['另做这件'])
  expect(queue().map(m => [m.文字, m.原因])).toEqual([['第一句', '被你停下'], ['第二句', '被你停下']])
})

it('重开后员工空闲但队首受阻，新话排到第二句之后，处理队首再按序发', async () => {
  const { r, place, dir, brain, queue } = setup()
  const saved = new SendQueue(place.state, dir, employeeIdentity(dir))
  saved.enqueue('第一句受阻', [], 0)
  saved.freeze(Infinity, '被你停下')
  saved.enqueue('第二句排队中', [], 1)
  await r.startup()
  expect(r.status('甲')).toBe('空闲')
  expect(await r.submit('甲', '第三句新话')).toEqual({ 已入队: true })
  expect(brain.messages).toEqual([])
  const order = ['第一句受阻', '第二句排队中', '第三句新话']
  expect(queue().map(m => m.文字)).toEqual(order)
  await r.queueAction('甲', queue()[0]!.id, 'send')
  brain.finish()
  await until(() => queue().length === 1)
  brain.finish()
  await until(() => queue().length === 0)
  expect(brain.messages.map(m => m.text)).toEqual(order)
})

it('重开撤回第一句后，新队首仍受阻就不跳到后一句', async () => {
  const { r, place, dir, brain, queue } = setup()
  const saved = new SendQueue(place.state, dir, employeeIdentity(dir))
  saved.enqueue('撤回我', [], 0)
  saved.enqueue('仍要等', [], 0)
  saved.freeze(Infinity, '被你停下')
  saved.enqueue('最后一句', [], 1)
  await r.startup()
  await r.queueAction('甲', queue()[0]!.id, 'withdraw')
  await new Promise(resolve => setImmediate(resolve))
  expect(brain.messages).toEqual([])
  expect(queue()).toMatchObject([{ 文字: '仍要等', 原因: '被你停下' }, { 文字: '最后一句', 状态: '排队中' }])
  await r.queueAction('甲', queue()[0]!.id, 'withdraw')
  await until(() => queue().length === 0)
  expect(brain.messages.map(m => m.text)).toEqual(['最后一句'])
})

it('本次打开撤回后新队首仍受阻，重新联网也不能跳过', async () => {
  const { connectivity } = await import('../../src/main/connectivity')
  const { r, brain, queue } = setup()
  await r.submit('甲', '当前轮')
  await r.submit('甲', '撤回我')
  await r.submit('甲', '仍要等')
  await r.stop('甲')
  const blocked = vi.spyOn(connectivity, 'blocked', 'get').mockReturnValue(true)
  try {
    await r.submit('甲', '联网后再发')
    await r.queueAction('甲', queue()[0]!.id, 'withdraw')
  } finally { blocked.mockRestore() }
  r.networkChanged()
  await new Promise(resolve => setImmediate(resolve))
  expect(brain.messages.map(m => m.text)).toEqual(['当前轮'])
  await r.queueAction('甲', queue()[0]!.id, 'withdraw')
  await until(() => queue().length === 0)
  expect(brain.messages.map(m => m.text)).toEqual(['当前轮', '联网后再发'])
})

it('重开后自动送出第一句，员工这时才提问，本次打的回答照发', async () => {
  const { r, place, dir, brain, queue } = setup()
  const saved = new SendQueue(place.state, dir, employeeIdentity(dir))
  saved.enqueue('帮我选', [], 0)
  saved.enqueue('还有一件', [], 0)
  await r.startup()
  await until(() => queue().length === 1)
  brain.say('用 A 还是 B？')
  brain.finish()
  expect(await r.submit('甲', '用 B')).toHaveProperty('已送')
  expect(brain.messages.map(m => m.text)).toEqual(['帮我选', '用 B'])
  expect(queue()).toMatchObject([{ 文字: '还有一件', 原因: '有新问题等你回答' }])
})

it.each(['收轮前', '收轮后'])('本次打开看到提问，%s打的回答照发，先排的话仍等确认', async when => {
  const { r, brain, queue } = setup()
  await r.submit('甲', '帮我选')
  await r.submit('甲', '还有一件')
  brain.say('用 A 还是 B？')
  if (when === '收轮前') {
    expect(await r.submit('甲', '用 A')).toEqual({ 已入队: true })
    brain.finish()
  } else {
    brain.finish()
    expect(await r.submit('甲', '用 A')).toHaveProperty('已送')
  }
  await new Promise(resolve => setImmediate(resolve))
  expect(brain.messages.map(m => m.text)).toEqual(['帮我选', '用 A'])
  expect(queue()).toMatchObject([{ 文字: '还有一件', 原因: '有新问题等你回答' }])
})

it('本次打开停下公开轮后新话直发，停下前排的话仍等确认', async () => {
  const { r, brain, queue } = setup()
  await r.submit('甲', '当前轮')
  await r.submit('甲', '先等我确认')
  await r.stop('甲')
  expect(await r.submit('甲', '改做这件')).toHaveProperty('已送')
  expect(brain.messages.map(m => m.text)).toEqual(['当前轮', '改做这件'])
  expect(queue()).toMatchObject([{ 文字: '先等我确认', 原因: '被你停下' }])
})
