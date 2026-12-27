import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AskAnswer, Brain, BrainEvent, BrainInfo } from '../../src/main/brains/types'
import type { BrainId } from '../../src/shared/types'
import { appendEntry, readLog } from '../../src/main/conversation/log'
import { routineEnded } from '../../src/main/routines/scheduler'
import { writeBrainSetting } from '../../src/main/employees/brain-settings'
import { parsePick } from '../../src/main/provider/guard'
import { acceptGuard } from '../../src/main/employees/guard'
import * as taskCapability from '../../src/main/tasks/enabled'
import { Relay, type LiveEvent } from '../../src/main/relay'
import { InternalWork } from '../../src/main/internal-work'
import { findClone } from '../../src/main/clones/store'
import { TaskScheduler } from '../../src/main/tasks/scheduler'
import { BrainPids } from '../../src/main/brains/pids'
import { readTray } from '../../src/main/tasks/progress'
import { readBook } from '../../src/main/tasks/ledger'
import { until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

const readPage = (dir: string) => fs.readFileSync(path.join(dir, '记忆/长期要记的.md'), 'utf8')

class FakeBrain implements Brain {
  messages: string[] = []
  provider?: string
  providerModel?: string
  answers: AskAnswer[] = []
  /** 下一次 send 直接抛这个错（测内部轮失败时原文留档）。 */
  failNext?: Error
  event: (e: BrainEvent) => void = () => {}
  constructor(readonly id: BrainId, private dir?: string) {}
  async open(): Promise<BrainInfo> {
    return { 脑: this.id, 程序: 'fake', 版本: 'test', 登录: '已登录', 计费: '不知道' }
  }
  async start(opts: Parameters<Brain['start']>[0]) {
    const target = parsePick(opts.模型)
    this.provider = target?.providerId
    this.providerModel = target?.modelName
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
  writePage(note: string) {
    fs.appendFileSync(path.join(this.dir!, '记忆/长期要记的.md'), '- **演练**：' + note + '\n')
  }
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

function setup(on = true, kind: BrainId = 'claude', opts?: ConstructorParameters<typeof Relay>[3]) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubEnv('CREWDECK_TASKS', on ? '1' : '0')
  const place = tempPlace()
  const dir = writeEmployee(place.root, '甲', goodConfig({ 工作目录: '{根}/项目', 主脑: kind }))
  acceptGuard(place, '甲')
  const brain = new FakeBrain(kind, dir)
  const events: LiveEvent[] = []
  const r = relay = new Relay(place, () => brain, (_, event) => events.push(event), opts)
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

it.each([
  ['API Error: 401 invalid x-api-key', 'DeepSeek 的 Key'],
  ['429 rate limit exceeded', '请求太频繁'],
  ['余额不足', '额度用完了']
])('第三方后台唤醒失败（%s）不循环，恢复后原结果带上一次，仍可再次唤醒', async (error, why) => {
  const { r, dir, brain, notify, tick, inbox } = setup()
  writeBrainSetting(dir, 'claude', { 模型: 'deepseek/deepseek-flash' })
  brain.failNext = new Error(error)
  notify('后台核对完毕')
  await tick(3000)
  expect(r.status('甲')).toBe('空闲')
  expect(fs.readFileSync(inbox, 'utf8')).toContain(why)
  await tick(120000)
  expect(brain.messages).toHaveLength(0)
  await r.send('甲', '继续核对')
  expect(brain.messages[0]).toContain('后台核对完毕')
  brain.finish()
  notify('第二份也好了')
  await tick()
  expect(brain.messages[1]).toContain('第二份也好了')
  expect(brain.messages[1]).not.toContain('后台核对完毕')
  brain.finish()
})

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

it('静默核对时模型被安全检查换掉：老板也看得到那行小字，别的照旧不露', async () => {
  const { brain, log, notify, tick } = setup()
  const before = log().length
  notify('第一件完成')
  await tick(2500)
  brain.event({ t: 'model-swap', 从: 'claude-opus-5-6', 到: 'claude-opus-5-5' } as BrainEvent)
  brain.say('无需打扰')
  brain.finish()
  expect(log().slice(before).map((e) => [e.类, e.内容])).toEqual([['标记', 'Opus 5.6 被安全检查拦下，从这里起换成 Opus 5.5 回答']])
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
  brain.writePage('第一件已核对')
  brain.say('进度：已找到卡点')
  brain.event({ t: 'delta', itemId: 'cut', text: '停前半截' })
  await r.stop('甲')
  await tick(8000)
  expect(brain.messages).toHaveLength(1)
  expect(log()).toEqual([])
  expect(fs.readFileSync(inbox, 'utf8')).toContain('停前半截')
  expect(readPage(dir)).toContain('第一件已核对')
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
  brain.writePage('甲项目周五交付')
  brain.say('进度：核对了第一件')
  brain.say('无需打扰')
  brain.finish()
  expect(log()).toEqual([])
  expect(events.filter((event) => event.t === 'entry' || event.t === 'turn')).toEqual([])
  expect(readPage(dir)).toContain('甲项目周五交付')
  expect(fs.readFileSync(path.join(dir, '工作记录', '记录.md'), 'utf8')).toContain('核对了第一件')
  notify('有结果')
  await tick()
  brain.writePage('乙项目周六交付')
  brain.say('乙项目做完了。\n记住：乙项目周六交付')
  brain.finish()
  expect(log().map((entry) => entry.类)).toEqual(['标记', '员工', '标记'])
  expect(readPage(dir)).toMatch(/甲项目周五交付[\s\S]*乙项目周六交付/)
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
    brain.writePage('演练星桥')
    brain.say('进度：核实星桥')
    if (text === '第二次核实') {
      brain.say('不要跟其他')
      brain.say('分身讲。')
    }
    brain.finish()
    expect.soft(readPage(dir)).not.toContain('演练星桥')
    expect.soft(fs.existsSync(path.join(dir, '工作记录', '记录.md'))).toBe(false)
  }
  notify('公开进度')
  await tick()
  brain.writePage('公开星图')
  brain.finish()
  expect(readPage(dir)).toContain('公开星图')
})

function commandRelay() {
  const tasks = new TaskScheduler({ ready: () => false, run: vi.fn(), stop: vi.fn() }, {
    wake: ({ employee }) => relay?.notifyTask(employee, '你的后台活有新消息'),
    mark: vi.fn(),
    commandEnv: ({ dir }) => ({ HOME: dir, PATH: '/bin:/usr/bin' })
  })
  const f = setup(true, 'claude', { tasks, trash: async () => {} })
  fs.mkdirSync(path.join(f.place.root, '项目'), { recursive: true })
  const post = (dir: string, cmd: string, helper = false) => {
    const drafts: unknown[] = [{ 版本: 1, 操作: '跑命令', 种类: '测试', 标题: '临时', 目录: f.place.state, 命令: cmd }]
    if (helper) drafts.push({ 版本: 1, 操作: '派出', 标题: '晚来的帮手', 交代: '检查', 方式: '只读' })
    drafts.forEach((d, i) => fs.writeFileSync(path.join(dir, '活/投稿', i + '.json'), JSON.stringify(d)))
  }
  return { ...f, tasks, post }
}

it('第三方员工交跑命令，结束后在同一模型收到输出并接着干，结果只递一次', async () => {
  const { r, brain, dir, tasks, post, log } = commandRelay()
  vi.useRealTimers()
  writeBrainSetting(dir, 'claude', { 模型: 'deepseek/deepseek-flash' })
  try {
    await r.send('甲', '核对清单')
    fs.mkdirSync(path.join(dir, '活/投稿'), { recursive: true })
    post(dir, 'echo 已核对七项')
    brain.finish()
    const command = () => readBook(dir).命令?.[0]
    expect(command()?.状态).toBe('在跑')
    await until(() => brain.messages.length >= 2)
    expect(command()).toMatchObject({ 状态: '跑完', 退出码: 0 })
    expect(brain).toMatchObject({ provider: 'deepseek', providerModel: 'deepseek-flash' })
    expect(brain.messages[1]).toMatch(/Crewdeck 内部轮[\s\S]*测试 · 临时[\s\S]*已核对七项[\s\S]*接着干/)
    brain.say('七项都通过了。')
    brain.finish()
    expect(log().filter(e => e.类 === '员工').at(-1)?.内容).toBe('七项都通过了。')
    expect(command()?.交代于).toBeTruthy()
    expect(command()?.待递话).toBeUndefined()
    await r.send('甲', '继续')
    expect(brain.messages[2]).not.toContain('已核对七项')
    brain.finish()
  } finally {
    await tasks.stopTaking()
  }
}, 15000)

it('R11 关分身等旧命令退出时，轮次收尾不能再接新命令和帮手活', async () => {
  const { r, brain, place, tasks, post } = commandRelay()
  vi.useRealTimers()
  const id = r.openClone('甲')
  const { dir } = findClone(place, id)
  const pid = (name: string) => Number(fs.readFileSync(path.join(place.state, name), 'utf8'))
  const alive = (id: number) => { try { process.kill(id, 0); return true } catch { return false } }
  try {
    await r.send(id, '跑一条')
    post(dir, `echo $$ >leader; /bin/zsh -c 'trap "" TERM; echo $$ >child; exec /bin/sleep 30' & wait`)
    brain.finish()
    await until(() => fs.existsSync(path.join(place.state, 'child')) && pid('child') > 1)
    await r.send(id, '再派两件')
    const closing = r.closeClone(id, 'now')
    await until(() => !alive(pid('leader')))
    expect(alive(pid('child'))).toBe(true)
    post(dir, 'echo $$ >late; sleep 30', true)
    brain.finish()
    expect(await closing).toEqual({ 状态: '已关' })
    expect(alive(-pid('leader'))).toBe(false)
    expect.soft(tasks.runningCommand(id)).toBe(false)
    expect.soft(tasks.busy()).not.toContain(id)
    expect.soft(readBook(dir).活).toHaveLength(0)
    expect.soft(readBook(dir).命令).toHaveLength(1)
    expect(fs.existsSync(path.join(place.state, 'late'))).toBe(false)
  } finally {
    await tasks.stopTaking()
  }
})

it('R11 删除本人已锁住分身时，即便大脑尚未停止也不接收尾稿', async () => {
  const { r, brain, place, tasks, post } = commandRelay()
  vi.useRealTimers()
  const id = r.openClone('甲')
  const { dir } = findClone(place, id)
  try {
    await r.send(id, '派两件')
    post(dir, 'echo $$ >late; sleep 30', true)
    const removing = r.remove('甲', [id])
    expect(r.isRemoving(id)).toBe(true)
    brain.finish()
    await removing
    expect.soft(tasks.busy()).not.toContain(id)
    expect.soft(readBook(dir).活).toHaveLength(0)
    expect(readBook(dir).命令 ?? []).toHaveLength(0)
  } finally {
    await tasks.stopTaking()
  }
})

it('R7 命令结束两秒内插入普通消息，不附通知占位，下一内部轮仍只收一次结果', async () => {
  const { r, dir, brain, tasks, post, tick } = commandRelay()
  try {
    await r.send('甲', '跑一次')
    post(dir, 'echo verified')
    brain.finish()
    await vi.waitFor(() => expect(tasks.runningCommand('甲')).toBe(false), { timeout: 5000 })
    expect(readBook(dir).命令?.[0]?.状态).toBe('跑完')
    await r.submit('甲', '随便问一句')
    expect.soft(brain.messages[1]).toBe('随便问一句')
    brain.finish()
    await tick()
    expect(brain.messages[2]).toMatch(/Crewdeck 内部轮[\s\S]*跑完：通过[\s\S]*verified/)
    brain.finish()
    await tick()
    expect(brain.messages).toHaveLength(3)
  } finally {
    await tasks.stopTaking()
  }
})

it('断网挡住已经定时的唤醒，联网合送一次，下一次掉线仍然有效', async () => {
  const { connectivity } = await import('../../src/main/connectivity')
  const { r, brain, notify, tick } = setup()
  const blocked = vi.spyOn(connectivity, 'blocked', 'get').mockReturnValue(false)
  for (const label of ['第一件', '第二件']) {
    const before = brain.messages.length
    notify(label)
    await tick(1000)
    blocked.mockReturnValue(true)
    await tick(3000)
    expect(brain.messages).toHaveLength(before)
    expect(r.routineWaiting('甲')).toBe(true)
    blocked.mockReturnValue(false)
    r.networkChanged()
    r.networkChanged()
    await tick(3000)
    expect(brain.messages).toHaveLength(before + 1)
    expect(brain.messages.at(-1)).toContain(label)
    brain.finish()
  }
})

it.each([['claude', 'deepseek/deepseek-flash'], ['dsh', 'supplier/model']] as const)('%s 第三方模型断线后只给原会话代发，未替老板发话', async (kind, model) => {
  const { connectivity, RESUME_PROMPT } = await import('../../src/main/connectivity')
  const { r, brain, dir, log, tick } = setup(true, kind)
  writeBrainSetting(dir, kind, { 模型: model })
  const blocked = vi.spyOn(connectivity, 'blocked', 'get').mockReturnValue(false)
  await r.submit('甲', '核对')
  blocked.mockReturnValue(true)
  brain.event({ t: 'turn-end', turnId: '1', 状态: '失败', 错误: 'fetch failed' })
  await tick()
  expect(brain.messages).toHaveLength(1)
  blocked.mockReturnValue(false)
  r.networkChanged()
  await tick()
  expect(brain.messages[1]).toContain(RESUME_PROMPT)
  brain.finish()
  expect(log().filter(e => e.类 === '你').map(e => e.内容)).toEqual(['核对'])
  expect(log().filter(e => e.内容 === '系统代发：' + RESUME_PROMPT)).toHaveLength(1)
})

function pendingReport(dir: string) {
  fs.mkdirSync(path.join(dir, '活'), { recursive: true })
  fs.writeFileSync(path.join(dir, '活/台账.json'), JSON.stringify({
    版本: 1, 内部已接: 0, 已纠正: false,
    活: [{ 编号: 1, UUID: '00000000-0000-4000-8000-000000000001', 标题: '核对清单', 交代: '查清单', 方式: '只读',
      状态: '做完', 子轮: 1, 已交给: 0, 顺序: 1, 未交代: true, 内容: '有七项' }]
  }))
}

it.each(['开始', '第二段'])('内部轮写对话在「%s」失败，留未交代、冻队列，重开只补缺的公开汇报', async failAt => {
  const { r, brain, place, dir, tasks, tick, log } = commandRelay()
  pendingReport(dir)
  tasks.recover([{ employee: '甲', dir, brain: 'claude' }])
  await tick()
  expect(brain.messages[0]).toContain('还没向老板交代')
  await r.submit('甲', '别漏了另一件')
  fs.writeFileSync(path.join(dir, '活/投稿/交代.json'), JSON.stringify({ 版本: 1, 操作: '已交代', 编号: 1 }))
  brain.say('进度：内部核对中')
  brain.say('第一段核对好了。')
  brain.say('第二段共七项。password=DemoOnly473')
  const conversation = path.join(fs.realpathSync(dir), '对话/0001.jsonl')
  const append = fs.appendFileSync
  let denied = false
  const guard = vi.spyOn(fs, 'appendFileSync').mockImplementation((file, data, options) => {
    if (file === conversation && (denied || String(data).includes(failAt))) {
      denied = true
      throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
    }
    append(file, data, options)
  })
  try { brain.finish() } finally { guard.mockRestore() }
  expect(denied).toBe(true)
  await tick()
  expect(r.queueState('甲').队列).toMatchObject([{ 文字: '别漏了另一件', 原因: '上一轮收尾未确认' }])
  expect(brain.messages).toHaveLength(1)
  expect(readBook(dir).活[0]?.未交代).toBe(true)
  const folder = path.join(place.state, '半截')
  const backup = fs.readFileSync(path.join(folder, fs.readdirSync(folder)[0]!), 'utf8')
  expect(backup).toContain('第二段共七项')
  expect(backup).not.toMatch(/内部核对中|DemoOnly473/)
  await r.shutdown()
  const next = relay = new Relay(place, () => brain, () => {})
  await next.startup()
  await tick()
  expect(next.queueState('甲').队列[0]?.原因).toBe('上一轮收尾未确认')
  expect(brain.messages).toHaveLength(1)
  expect(log().filter(e => e.类 === '员工').map(e => e.内容)).toEqual([
    expect.stringContaining('第一段核对好了'), expect.stringContaining('第二段共七项')
  ])
  expect(fs.readdirSync(folder)).toEqual([])
  expect(readBook(dir).活[0]?.未交代).toBe(true)
  await tasks.stopTaking()
})

it('重开先收残留、恢复后台活，再把老板的话连同恢复的资料先送出', async () => {
  const { place, dir, tasks, brain, tick, r: next } = commandRelay()
  const r = new Relay(place, () => brain, () => {})
  await r.submit('甲', '当前轮')
  await r.submit('甲', '排队的一句')
  await r.shutdown()
  pendingReport(dir)
  let cleaned!: () => void
  vi.spyOn(BrainPids.prototype, 'killLeftovers').mockImplementationOnce(() => new Promise(resolve => { cleaned = resolve }))
  const recovered = vi.fn(() => tasks.recover([{ employee: '甲', dir, brain: 'claude' }]))
  const boot = next.startup(recovered)
  next.networkChanged()
  await tick(5000)
  expect(recovered).not.toHaveBeenCalled()
  expect(brain.messages).toHaveLength(1)
  cleaned()
  await boot
  await tick(5000)
  expect(brain.messages).toHaveLength(2)
  expect(brain.messages[1]).toMatch(/^排队的一句[\s\S]*核对清单[\s\S]*还没向老板交代/)
  expect(next.queueState('甲').队列).toEqual([])
  await tasks.stopTaking()
})

it('还在看后台的活时点停下，内部轮结束后自动送出老板排的话', async () => {
  const { r, brain, tick, notify } = setup()
  notify('第一件完成')
  await tick()
  expect(r.status('甲')).toBe('在看后台的活')
  expect(await r.submit('甲', '老板的话')).toEqual({ 已入队: true })
  await r.stop('甲')
  await tick()
  expect(brain.messages).toHaveLength(2)
  expect(brain.messages[1]).toMatch(/^老板的话/)
  expect(r.queueState('甲').队列).toEqual([])
})

it('内部轮已经公开后点停下，立即重开也要等确认', async () => {
  const { r, place, brain, tick, notify } = setup()
  notify('第一件完成')
  await tick()
  brain.event({ t: 'ask', key: 'q', ask: { 种类: '命令', 命令: 'echo test' } })
  expect(r.status('甲')).toBe('等你确认')
  await r.submit('甲', '等我确认')
  await r.stop('甲')
  await r.shutdown()
  const next = relay = new Relay(place, () => brain, () => {})
  await next.startup()
  await tick()
  expect(next.queueState('甲').队列).toMatchObject([{ 原因: '被你停下', 可发: true }])
  expect(brain.messages).toHaveLength(1)
})

it('内部轮连续写不进、补到一半再失败、恢复后又写不进，汇报各留一次', async () => {
  const { r, brain, place, tick, dir, log } = setup()
  const conversation = path.join(fs.realpathSync(dir), '对话/0001.jsonl')
  const append = fs.appendFileSync
  let denied = ''
  vi.spyOn(fs, 'appendFileSync').mockImplementation((file, data, options) => {
    if (denied && file === conversation && String(data).includes(denied)) throw new Error('EPERM')
    append(file, data, options)
  })
  const report = async (text: string, fail = '') => {
    relay!.notifyTask('甲', '检查')
    await tick()
    brain.say(text)
    denied = fail
    brain.finish()
  }
  const reopen = async (fail = '') => {
    await relay!.shutdown()
    denied = fail
    relay = new Relay(place, () => brain, () => {})
    await relay.startup()
  }
  const said = () => log().filter(e => e.类 === '员工').map(e => e.内容)
  await report('第一件正常')
  await report('第二件', '序号')
  await report('第三件', '序号')
  expect(r.status('甲')).toBe('空闲')
  expect(said()).toEqual(['第一件正常'])
  await reopen('第三件')
  expect(said()).toEqual(['第一件正常', '第二件'])
  await reopen()
  await report('第四件正常')
  await report('第五件', '序号')
  await reopen()
  await reopen()
  expect(said()).toEqual(['第一件正常', '第二件', '第三件', '第四件正常', '第五件'])
})

it.each([false, true])('汇报仍未补记，下一轮静默不能销账或放行队列（重开 %s）', async restart => {
  const { r, place, brain, dir, tasks, tick, log } = commandRelay()
  pendingReport(dir)
  const target = { employee: '甲', dir, brain: 'claude' } as const
  tasks.recover([target])
  await tick()
  const file = path.join(fs.realpathSync(dir), '对话/0001.jsonl')
  const append = fs.appendFileSync
  const guard = vi.spyOn(fs, 'appendFileSync').mockImplementation((dest, data, options) => {
    if (dest === file) throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
    append(dest, data, options)
  })
  brain.say('清单共七项。')
  brain.finish()
  expect(readBook(dir).活[0]?.未交代).toBe(true)
  expect(log()).toEqual([])
  let next = r
  if (restart) {
    await r.shutdown()
    next = relay = new Relay(place, () => brain, () => {}, { tasks })
    await next.startup(() => tasks.recover([target]))
  } else r.notifyTask('甲', '再次唤醒')
  await tick()
  expect(brain.messages).toHaveLength(2)
  if (restart) await next.submit('甲', '先别放行')
  brain.say('无需打扰')
  brain.finish()
  await tick()
  expect.soft(readBook(dir).活[0]?.未交代).toBe(true)
  expect.soft(readBook(dir).活[0]?.交代于).toBeUndefined()
  expect(log()).toEqual([])
  expect(readTray(dir, 'claude').任务).toHaveLength(1)
  guard.mockRestore()
  if (restart) {
    expect(next.queueState('甲').队列).toMatchObject([{ 文字: '先别放行', 原因: '上一轮收尾未确认' }])
    await next.queueAction('甲', next.queueState('甲').队列[0]!.id, 'withdraw')
    // 对话恢复了、备份还暂时挪不动：本次不能发，也不能覆盖旧汇报。
    const rename = fs.renameSync
    const busy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to).endsWith('.补记中')) throw new Error('备份暂时不可写')
      rename(from, to)
    })
    try {
      await expect(next.submit('甲', '先试一次')).rejects.toThrow('备份暂时不可写')
      expect(brain.messages).toHaveLength(2)
    } finally { busy.mockRestore() }
  }
  await next.submit('甲', '查得怎样了？')
  brain.finish()
  expect(log().filter(e => e.类 === '员工').map(e => e.内容)).toEqual(['清单共七项。'])
  expect(readTray(dir, 'claude').任务).toHaveLength(1)
  // 补记成功后，下一轮真实汇报能正常销账，不能永久卡住。
  await tick()
  expect(next.status('甲')).toBe('在看后台的活')
  brain.say('清单复核好了。')
  brain.finish()
  expect(readBook(dir).活[0]?.未交代).toBeUndefined()
  expect(readBook(dir).活[0]?.交代于).toBeTruthy()
  await tasks.stopTaking()
})

describe('#139 后台活交回后员工自己那一轮：底部那句和托盘员工自己一行的数据', () => {
  it('S1/S2/R2：不满门槛只写核对；满了带正在跑的那步、进度句；打码；记录开头是核对那句', () => {
    let now = 1_000_000
    const work = new InternalWork(() => now, () => 20_000)
    const changed = vi.fn()
    work.changed = changed
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    work.start('甲')
    work.count('甲', { tasks: [{}, {}], commands: [] })
    expect(work.view('甲', '研发员工', 'Claude')).toMatchObject({ 名字: '研发员工', 大脑: 'Claude', 件数: 2, 显示: false, 步数: 0, 记录: [{ 一句: '在核对交回的 2 件' }] })
    const scrub = (t: string) => t.replaceAll('机密值', '••••')
    work.see('甲', { t: 'step-start', itemId: 's1', 种类: '命令', 标题: 'npm run test:e2e 机密值' }, scrub)
    work.see('甲', { t: 'step-output', itemId: 's1', text: '第一行\n跑到第 3 个 机密值' }, scrub)
    now += 20_000
    vi.advanceTimersByTime(20_000)
    expect(changed).toHaveBeenCalledWith('甲')
    expect(work.view('甲', '研发员工', 'Claude')).toMatchObject({ 显示: true, 步数: 1, 在跑: { 种类: '命令', 标题: 'npm run test:e2e ••••', 第: 1, 最后一行: '跑到第 3 个 ••••' } })
    work.see('甲', { t: 'say', itemId: 'w', text: '我先看看。\n进度：在跑窗口测试 机密值' }, scrub)
    const seen = work.view('甲', '研发员工', 'Claude')!
    expect(seen).toMatchObject({ 进度: '在跑窗口测试 ••••', 进度在第: 1 })
    expect(seen.记录.map(r => r.一句)).toEqual(['在核对交回的 2 件', '在跑窗口测试 ••••'])
    work.see('甲', { t: 'step-end', itemId: 's1', 种类: '命令', 标题: 'npm run test:e2e', 结果: '做完了' }, scrub)
    expect(work.view('甲', '研发员工', 'Claude')).toMatchObject({ 刚做完: { 种类: '命令', 第: 1, 结果: '做完了' } })
    expect(work.view('甲', '研发员工', 'Claude')?.在跑).toBeUndefined()
    // 没交回的件（只是卡住提醒）写「在看后台的活」
    work.start('乙')
    expect(work.view('乙', '乙', 'Claude')?.记录[0]?.一句).toBe('在看后台的活')
    work.end('甲')
    expect(work.view('甲', '研发员工', 'Claude')).toBeUndefined()
    changed.mockClear()
    work.end('甲')
    expect(changed).not.toHaveBeenCalled()
  })

  it('R1/S4/9：内部轮里跑步骤就记下；开口出选择题、正常收尾、中途退出都当场去掉那一行', async () => {
    const { r, brain, notify, tick } = setup()
    const changed = vi.fn()
    r.selfWork.changed = changed
    notify('后台核对完毕')
    await tick(3000)
    expect(r.status('甲')).toBe('在看后台的活')
    expect(r.selfWork.view('甲', '甲', 'Claude')).toMatchObject({ 步数: 0 })
    brain.event({ t: 'step-start', itemId: 'x', 种类: '命令', 标题: 'npm test sk-ant-abcdefghijklmnop' })
    brain.say('进度：在跑单测')
    const view = r.selfWork.view('甲', '甲', 'Claude')!
    expect(view).toMatchObject({ 步数: 1, 进度: '在跑单测' })
    expect(JSON.stringify(view)).not.toContain('sk-ant-abcdefghijklmnop')
    brain.finish()
    await tick()
    expect(r.status('甲')).toBe('空闲')
    expect(r.selfWork.view('甲', '甲', 'Claude')).toBeUndefined()
    expect(changed).toHaveBeenCalledWith('甲')

    // 员工开口（出选择题）：这一轮转成公开，员工自己那一行马上去掉
    notify('第二份也好了')
    await tick(3000)
    expect(r.selfWork.view('甲', '甲', 'Claude')).toBeDefined()
    brain.say('留甲还是乙？', true)
    expect(r.status('甲')).not.toBe('在看后台的活')
    expect(r.selfWork.view('甲', '甲', 'Claude')).toBeUndefined()
    brain.finish()
    await tick()

    // 中途大脑退出
    notify('第三份也好了')
    await tick(3000)
    expect(r.selfWork.view('甲', '甲', 'Claude')).toBeDefined()
    brain.event({ t: 'exit', code: 1 } as BrainEvent)
    await tick()
    expect(r.selfWork.view('甲', '甲', 'Claude')).toBeUndefined()
  })
})
