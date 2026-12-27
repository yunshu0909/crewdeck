import fs from 'node:fs'
import path from 'node:path'
import { vi } from 'vitest'
import { freshHandoff, type AskAnswer, type Brain, type BrainEvent, type BrainInfo, type StartOptions } from '../../src/main/brains/types'
import { readLog } from '../../src/main/conversation/log'
import { acceptGuard } from '../../src/main/employees/guard'
import { parsePick } from '../../src/main/provider/guard'
import { Relay, type LiveEvent } from '../../src/main/relay'
import type { TaskScheduler } from '../../src/main/tasks/scheduler'
import type { BrainId } from '../../src/shared/types'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// 新开对话的两份单测共用：一位员工、一个假大脑

/** 认：查「还是不是这位员工」（看员工文件夹自己）那一下。回话途中认不出，主线就当员工不在，这里只在点按钮、发话时用。 */
export type Kind = '读' | '写' | '认'
const READS = ['readFileSync', 'readdirSync'] as const
const WRITES = ['writeFileSync', 'mkdirSync', 'appendFileSync', 'rmSync', 'renameSync'] as const
/** 从这会儿起，第 n 次读（或写）存下来的东西时失败一次；off() 收起来，返回坏在哪一下，没轮到就是空。 */
export function faultAt(kind: Kind, n: number) {
  let seen = 0
  let where = ''
  const spies = (kind === '读' ? READS : kind === '写' ? WRITES : (['statSync'] as const)).map((name) => {
    const real = fs[name] as (...a: unknown[]) => unknown
    return vi.spyOn(fs, name).mockImplementation(((...a: unknown[]) => {
      const file = String(a[name === 'renameSync' ? 1 : 0])
      const ours = name === 'statSync' ? /[/\\]员工[/\\]研发$/ : /[/\\](半截|会话|当前大脑|对话|交接|待新开|待发消息)([/\\]|$)/
      if (ours.test(file) && ++seen === n) {
        where = `第 ${n} 次${kind}（${name} ${file.split('/').slice(-2).join('/')}）`
        throw Object.assign(new Error('EIO'), { code: 'EIO' })
      }
      return real(...a)
    }) as never)
  })
  return { off: () => { spies.forEach((x) => x.mockRestore()); return where } }
}

export class FakeBrain implements Brain {
  static seq = 0
  /** 每一句真正进了哪段会话，那段会话开场带了什么交接（照真接头的取法）。 */
  static mail: Array<{ 会话: string; 开场: string; 话: string }> = []
  /** 这句真送到的那一刻。 */
  static delivered?: () => void
  private session = ''
  private 开场 = ''
  sent: string[] = []
  starts: StartOptions[] = []
  closed = false
  reply = true
  failNext?: Error
  hold = false
  provider?: string
  providerModel?: string
  event: (e: BrainEvent) => void = () => {}
  constructor(readonly id: BrainId) {}
  async open(): Promise<BrainInfo> { return { 脑: this.id, 程序: 'fake', 版本: 'test', 登录: '已登录', 计费: '不知道' } }
  async start(o: StartOptions) {
    this.starts.push(o)
    const target = parsePick(o.模型)
    this.provider = target?.providerId
    this.providerModel = target?.modelName
    this.开场 = (o.resume ? o.handoffPending : await freshHandoff(o)) ?? ''
    this.session = o.resume ?? `会话-${++FakeBrain.seq}`
    return { sessionId: this.session, resumed: !!o.resume }
  }
  async send(text: string) {
    if (this.failNext) { const e = this.failNext; this.failNext = undefined; throw e }
    this.sent.push(text)
    FakeBrain.mail.push({ 会话: this.session, 开场: this.开场, 话: text })
    FakeBrain.delivered?.()
    const turnId = String(this.sent.length)
    if (!this.hold) setTimeout(() => this.finish(`收到第 ${turnId} 句`, turnId), 0)
    return { turnId }
  }
  finish(text: string, turnId = String(this.sent.length), 选择?: Array<{ 标题: string; 选项: string[] }>) {
    this.event({ t: 'say', itemId: `${turnId}-${Math.random()}`, text, ...(选择 ? { 选择 } : {}) })
    this.event({ t: 'turn-end', turnId, 状态: '完成' })
  }
  async interrupt() { this.event({ t: 'turn-end', turnId: String(this.sent.length), 状态: '被打断' }) }
  answer(_k: string, _a: AskAnswer) {}
  close() { this.closed = true }
  onEvent(cb: (e: BrainEvent) => void) { this.event = cb }
}

const open: Relay[] = []
/** 每条测试后收掉开着的。 */
export const closeOffices = () => { for (const r of open.splice(0)) r.shutdown() }

export function office(主脑: BrainId = 'codex', place = tempPlace(), extra: { tasks?: TaskScheduler } = {}) {
  const dir = path.join(place.root, '员工', '研发')
  // 已经有员工就不建：有的测试会把文件夹改名
  if (!fs.existsSync(dir) && !fs.existsSync(path.dirname(dir))) {
    writeEmployee(place.root, '研发', goodConfig({ 主脑, 能换成: ['codex', 'claude', 'dsh'].filter((x) => x !== 主脑), 工作目录: '{根}/项目' }))
    fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
    acceptGuard(place, '研发')
  }
  const brains: FakeBrain[] = []
  const events: LiveEvent[] = []
  const relay = new Relay(place, (_id, kind) => { const b = new FakeBrain(kind); brains.push(b); return b }, (_id, e) => events.push(e), extra)
  open.push(relay)
  // 逐次故障测试要走几百遍，别用 25 毫秒一查的
  const idle = async () => {
    const t0 = Date.now()
    while (relay.status('研发') !== '空闲') {
      if (Date.now() - t0 > 8000) throw new Error('等不到')
      await new Promise((r) => setTimeout(r, 1))
    }
  }
  const say = async (text: string) => { await relay.send('研发', text); await idle() }
  const log = () => readLog(dir).entries
  return { place, dir, relay, brains, events, say, idle, log, starts: () => brains.flatMap((b) => b.starts), last: () => brains.findLast((b) => b.starts.length)! }
}
