import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { AskAnswer, Brain, BrainEvent, BrainInfo } from '../../src/main/brains/types'
import type { BrainId } from '../../src/shared/types'
import { appendEntry, readLog } from '../../src/main/conversation/log'
import { routineEnded } from '../../src/main/routines/scheduler'
import { listMemory } from '../../src/main/memory/store'
import { acceptGuard } from '../../src/main/employees/guard'
import * as taskCapability from '../../src/main/tasks/enabled'
import { Relay, type LiveEvent } from '../../src/main/relay'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

class FakeBrain implements Brain {
  messages: string[] = []
  answers: AskAnswer[] = []
  /** 下一次 send 直接抛这个错（测内部轮失败时原文留档）。 */
  failNext?: Error
  event: (e: BrainEvent) => void = () => {}
  constructor(readonly id: BrainId) {}
  async open(): Promise<BrainInfo> {
    return { 脑: this.id, 程序: 'fake', 版本: 'test', 登录: '已登录', 计费: '不知道' }
  }
  async start(opts: Parameters<Brain['start']>[0]) {
    return { sessionId: opts.resume ?? 'main-session', resumed: !!opts.resume }
  }
  async send(text: string) {
    if (this.failNext) {
      const err = this.failNext
      this.failNext = undefined
      throw err
    }
    this.messages.push(text)
    return { turnId: String(this.messages.length) }
  }
  async interrupt() { this.finish('被打断') }
  answer(_key: string, a: AskAnswer) { this.answers.push(a) }
  close() {}
  onEvent(cb: (e: BrainEvent) => void) { this.event = cb }
  say(text: string, choice = false) {
    this.event({ t: 'say', itemId: text, text, ...(choice ? { 选择: [{ 标题: text, 选项: ['甲', '乙'] }] } : {}) })
  }
  finish(状态: '完成' | '被打断' | '失败' = '完成') {
    this.event({ t: 'turn-end', turnId: String(this.messages.length), 状态 })
  }
}

let relay: Relay | undefined
afterEach(() => {
  relay?.shutdown()
  relay = undefined
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

function setup(on = true, kind: BrainId = 'claude') {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubEnv('CREWDECK_TASKS', on ? '1' : '0')
  const place = tempPlace()
  const dir = writeEmployee(place.root, '甲', goodConfig({ 工作目录: '{根}/项目', 主脑: kind }))
  acceptGuard(place, '甲')
  const brain = new FakeBrain(kind)
  const events: LiveEvent[] = []
  const r = relay = new Relay(place, () => brain, (_, event) => events.push(event))
  // 可选调用使旧版跑到用户可见的断言，而非在红灯时因接口尚未实现而退出。
  const notify = (text: string) => (r as Relay & { notifyTask?: (id: string, text: string) => void }).notifyTask?.('甲', text)
  const inbox = path.join(dir, '活', '内部轮.jsonl')
  const log = () => readLog(dir).entries
  const tick = (ms = 2500) => vi.advanceTimersByTimeAsync(ms)
  const oldQuestion = () => {
    appendEntry(dir, '标记', '开始')
    appendEntry(dir, '员工', '用 A 还是 B？')
    appendEntry(dir, '标记', '结束')
  }
  return { r, dir, place, brain, events, inbox, log, tick, notify, oldQuestion }
}

it('空闲时合送通知，静默不打未看点，内部半截与过程只留脱敏档案', async () => {
  const { r, brain, log, events, notify, inbox, place, tick } = setup()
  const before = log()
  notify('第一件完成，password=DemoOnly473')
  expect(r.routineWaiting('甲')).toBe(true)
  await expect(r.send('甲', '例行', undefined, { 事: '例行' })).rejects.toThrow('后台资料')
  await tick(2000)
  expect(brain.messages).toEqual([])
  notify('第二件完成')
  await tick(500)
  expect(brain.messages).toHaveLength(1)
  expect(brain.messages[0]).toMatch(/Crewdeck 内部轮[\s\S]*第一件完成[\s\S]*第二件完成/)
  expect(r.status('甲')).toBe('在看后台的活')
  brain.event({ t: 'delta', itemId: '1', text: '内部半截' })
  brain.event({ t: 'step-start', itemId: '2', 种类: '命令', 标题: '只给员工看' })
  brain.say('  无需打扰\n')
  brain.finish()
  expect(log()).toEqual(before)
  expect(events.filter((e) => ['entry', 'turn', 'step-start', 'delta'].includes(e.t))).toEqual([])
  expect(r.routineWaiting('甲')).toBe(false)
  expect(fs.existsSync(path.join(place.state, '半截'))).toBe(false)
  const archive = fs.readFileSync(inbox, 'utf8')
  expect(archive).toContain('内部半截')
  expect(archive).toContain('只给员工看')
  expect(archive).toContain('［已打码］')
  expect(archive).not.toContain('DemoOnly473')
})

it('内部轮失败：档案里中文摘要和英文原文都留（额度用完照样能排查）', async () => {
  const { r, brain, notify, tick, inbox } = setup()
  brain.failNext = new Error("You've hit your 5-hour limit · resets 2:10am (Asia/Shanghai)")
  notify('后台结果')
  await tick(3000)
  const archive = fs.readFileSync(inbox, 'utf8')
  expect(archive).toContain('额度用完了，约 2:10 恢复')
  expect(archive).toContain('原文')
  expect(archive).toContain("You've hit your 5-hour limit")
  expect(r.routineWaiting('甲')).toBe(false)
})

it('用户排在忙轮后先发，合并窗中直接提交也优先，公开日志只留原话', async () => {
  const { r, brain, log, notify, tick } = setup()
  await r.submit('甲', '当前轮')
  notify('忙时的通知')
  expect(await r.submit('甲', '已排队')).toEqual({ 已入队: true })
  await tick()
  expect(brain.messages).toEqual(['当前轮'])
  brain.say('做完了。')
  brain.finish()
  await tick()
  expect(brain.messages[1]).toMatch(/^已排队[\s\S]*忙时的通知/)
  brain.finish()
  notify('空闲时的通知')
  await tick(1000)
  await r.submit('甲', '我先问')
  expect(brain.messages[2]).toMatch(/^我先问[\s\S]*空闲时的通知/)
  expect(log().filter((e) => e.类 === '你').map((e) => e.内容)).toEqual(['当前轮', '已排队', '我先问'])
})

it('空内部轮后放行旧问题的文字回答，公开汇报时保留旧题，新问句才冻结', async () => {
  const { r, brain, log, oldQuestion, notify, tick, events } = setup()
  oldQuestion()
  notify('要汇报')
  await tick()
  brain.say('第一件已经做好。')
  brain.finish()
  expect(r.queueState('甲').等你回答).toBe(true)
  expect(log().slice(-3).map((e) => e.内容)).toEqual(['开始', '第一件已经做好。', '结束'])
  expect(events).toContainEqual({ t: 'turn', 结果: { 结果: '做完了' } })
  notify('空回复')
  await tick()
  expect(await r.submit('甲', '用 A')).toEqual({ 已入队: true })
  brain.finish()
  await tick()
  expect(brain.messages.at(-1)).toBe('用 A')
  expect(r.queueState('甲').等你回答).toBe(false)
  brain.finish()
  notify('有新题')
  await tick()
  await r.submit('甲', '还有一件')
  brain.say('要留哪份？')
  brain.finish()
  expect(r.queueState('甲')).toMatchObject({ 等你回答: true, 队列: [{ 文字: '还有一件', 状态: '还没发' }] })
})

it.each(['原生卡', '选择题'])('%s 在前文之后发布，仍能亲答', async (kind) => {
  const { r, brain, log, notify, tick } = setup(true, kind === '选择题' ? 'codex' : 'claude')
  if (kind === '选择题') {
    // 用 fake 验会发结构化题面的接头，真实 Codex 仍由试用门控。
    vi.spyOn(taskCapability, 'tasksEnabled').mockReturnValue(true)
  }
  notify('要拍板')
  await tick()
  brain.say('无需打扰')
  brain.say('这是前情。')
  expect(log()).toEqual([])
  if (kind === '原生卡') {
    brain.event({ t: 'ask', key: 'q', ask: { 种类: '命令', 命令: 'echo test' } })
    expect(log().map((e) => e.内容)).toEqual(['开始', '这是前情。', expect.objectContaining({ 状态: '等你' })])
    expect(r.status('甲')).toBe('等你确认')
    await r.answer('甲', r.pendingCards('甲')[0]!, { 允许: true })
    expect(brain.answers).toEqual([{ 允许: true }])
  } else {
    brain.say('留甲还是乙？', true)
    expect(log().map((e) => e.内容)).toEqual(['开始', '这是前情。', '留甲还是乙？'])
    const q = log().at(-1)!
    brain.finish()
    await r.pickChoice('甲', q.序号, ['甲'])
    expect(brain.messages.at(-1)).toContain('甲')
  }
})

it('停下只留内部半截，失败的通知等用户发话时重带，期间不自己再跑', async () => {
  const { r, brain, dir, log, notify, tick, inbox } = setup()
  notify('第一件卡住')
  await tick()
  brain.say('记住：第一件已核对')
  brain.say('进度：已找到卡点')
  brain.event({ t: 'delta', itemId: 'cut', text: '停前半截' })
  await r.stop('甲')
  await tick(8000)
  expect(brain.messages).toHaveLength(1)
  expect(log()).toEqual([])
  expect(fs.readFileSync(inbox, 'utf8')).toContain('停前半截')
  expect(listMemory(dir).map((item) => item.一句话)).toEqual(['第一件已核对'])
  expect(fs.readFileSync(path.join(dir, '工作记录', '记录.md'), 'utf8')).toContain('已找到卡点')
  expect(r.routineWaiting('甲')).toBe(false)
  await r.send('甲', '例行', undefined, { 事: '例行' })
  expect(brain.messages.at(-1)).toBe('例行')
  brain.finish()
  await r.submit('甲', '查一下')
  expect(brain.messages.at(-1)).toMatch(/^查一下[\s\S]*第一件卡住/)
  expect(log().slice(-2).map((e) => e.内容)).toEqual(['查一下', '开始'])
})

it.each([[false, 'claude'], [false, 'codex'], [false, 'dsh']] as const)('关掉开关 %s/%s 沿用主聊天', async (on, kind) => {
  const { r, brain, log, notify, tick, inbox, events } = setup(on, kind)
  notify('这里的通知不应送出')
  await tick()
  expect(r.routineWaiting('甲')).toBe(false)
  await r.submit('甲', '原话')
  brain.say('照常完成。')
  brain.finish()
  expect(brain.messages).toEqual(['原话'])
  expect(log().map((e) => e.内容)).toEqual(['原话', '开始', '照常完成。', '结束'])
  expect(events).toContainEqual({ t: 'turn', 结果: { 结果: '做完了' } })
  expect(fs.existsSync(inbox)).toBe(false)
})

it('例行轮没有结束时，后来的后台汇报不能算它做完', () => {
  const { dir, log } = setup()
  appendEntry(dir, '你', '例行', undefined, { 例行任务: { 事: '例行' } })
  appendEntry(dir, '标记', '开始')
  appendEntry(dir, '标记', '被打断')
  appendEntry(dir, '标记', '开始')
  appendEntry(dir, '员工', '第一件做完了。')
  appendEntry(dir, '标记', '结束')
  expect(routineEnded(log(), 0)).toBe(false)
})

it('关应用后不把内部半截恢复到对话', async () => {
  const { r, brain, log, notify, tick, inbox, place } = setup()
  notify('后台还在做')
  await tick()
  brain.event({ t: 'delta', itemId: 'cut', text: '未完成的内部文字' })
  r.shutdown()
  const next = relay = new Relay(place, () => new FakeBrain('claude'), () => {})
  await next.submit('甲', '重开后说话')
  expect(log().map((e) => e.内容)).toEqual(['重开后说话', '开始'])
  expect(fs.readFileSync(inbox, 'utf8')).toContain('未完成的内部文字')
})

it('静默轮保存员工自己的记忆与进度，公开轮的记事照常可见', async () => {
  const { brain, dir, events, log, notify, tick } = setup()
  notify('有资料')
  await tick()
  brain.say('记住：甲项目周五交付')
  brain.say('进度：核对了第一件')
  brain.say('无需打扰')
  brain.finish()
  expect(log()).toEqual([])
  expect(events.filter((event) => event.t === 'entry' || event.t === 'turn')).toEqual([])
  expect(listMemory(dir)).toContainEqual(expect.objectContaining({ 一句话: '甲项目周五交付' }))
  expect(fs.readFileSync(path.join(dir, '工作记录', '记录.md'), 'utf8')).toContain('核对了第一件')
  notify('有结果')
  await tick()
  brain.say('乙项目做完了。\n记住：乙项目周六交付')
  brain.finish()
  expect(log().map((entry) => entry.类)).toEqual(['标记', '员工', '记住', '标记'])
  expect(listMemory(dir).map((item) => item.一句话)).toEqual(['甲项目周五交付', '乙项目周六交付'])
})

it('内部轮公开时带标点的静默词和进度行不进主对话，员工分几条说就分几条', async () => {
  const { r, brain, log, notify, tick } = setup()
  const before = log().length
  notify('导出那件交回来了')
  await tick(3000)
  expect(r.status('甲')).toBe('在看后台的活')
  brain.say('导出修好了：101 笔对得上。')
  brain.event({ t: 'step-start', itemId: 's1', 种类: '命令', 标题: '看一眼产物' })
  brain.event({ t: 'step-end', itemId: 's1', 种类: '命令', 标题: '看一眼产物', 结果: '成功' })
  brain.say('无需打扰。\n搜索也修好了：17 笔。\n进度：核对完')
  brain.finish()
  const added = log().slice(before).filter((e) => e.类 === '员工').map((e) => e.内容)
  expect(added).toEqual(['导出修好了：101 笔对得上。', '搜索也修好了：17 笔。'])
})

it('内部轮先报一件、动手核验后再报一件，两件都给老板看；只写成「进度：」的汇报也放出来', async () => {
  const { r, brain, log, notify, tick } = setup()
  const before = log().length
  notify('两件都交回来了')
  await tick(3000)
  brain.say('导出做完，101 笔对得上。')
  brain.event({ t: 'step-start', itemId: 's1', 种类: '命令', 标题: '核验搜索' })
  brain.event({ t: 'step-end', itemId: 's1', 种类: '命令', 标题: '核验搜索', 结果: '成功' })
  brain.say('搜索做完，找到 17 笔。')
  brain.finish()
  const said = log().slice(before).filter((e) => e.类 === '员工').map((e) => String(e.内容)).join('\n')
  expect(said).toContain('导出做完')
  expect(said).toContain('搜索做完')
  const mid = log().length
  notify('颜色那件交回来了')
  await tick(3000)
  brain.say('进度：查颜色做完了，是海蓝')
  brain.finish()
  expect(log().slice(mid).filter((e) => e.类 === '员工').map((e) => e.内容)).toEqual(['查颜色做完了，是海蓝'])
})

it('内部轮有正式汇报时，顺手写的「进度：」不给老板看', async () => {
  const { brain, log, notify, tick } = setup()
  const before = log().length
  notify('导出交回来了')
  await tick(3000)
  brain.say('进度：已对完文件，正在核对记录条数')
  brain.say('导出做完了：101 笔，逐笔对过。')
  brain.finish()
  expect(log().slice(before).filter((e) => e.类 === '员工').map((e) => e.内容)).toEqual(['导出做完了：101 笔，逐笔对过。'])
})

it('正常结束时还没正式说完的话照常记下，不标「没说完」，下次发话也不重复补记', async () => {
  const { r, brain, log } = setup()
  await r.submit('甲', '问一句')
  brain.event({ t: 'delta', itemId: 'last', text: '最后这句只来了流式字。' })
  brain.finish()
  const said = () => log().filter((e) => e.类 === '员工').map((e) => String(e.内容))
  expect(said()).toEqual(['最后这句只来了流式字。'])
  await r.submit('甲', '下一句')
  expect(said().filter((t) => t.includes('没说完'))).toEqual([])
  expect(said().filter((t) => t.includes('最后这句'))).toHaveLength(1)
})

it('限用通知和末尾的限制都不能通过内部轮记到共用目录，下一轮公开记忆仍可用', async () => {
  const { dir, notify, tick, brain } = setup()
  for (const text of ['本条别跟其他分身说', '第二次核实']) {
    notify(text)
    await tick()
    brain.say('记住：演练星桥\n进度：核实星桥')
    if (text === '第二次核实') {
      brain.say('不要跟其他')
      brain.say('分身讲。')
    }
    brain.finish()
    expect.soft(listMemory(dir)).toHaveLength(0)
    expect.soft(fs.existsSync(path.join(dir, '工作记录', '记录.md'))).toBe(false)
  }
  notify('公开进度')
  await tick()
  brain.say('记住：公开星图')
  brain.finish()
  expect(listMemory(dir).map(row => row.一句话)).toEqual(['公开星图'])
})
