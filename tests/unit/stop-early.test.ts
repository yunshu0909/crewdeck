import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it } from 'vitest'
import { ClaudeBrain } from '../../src/main/brains/claude'
import { DshBrain, dshPatch } from '../../src/main/brains/dsh'
import type { Brain, BrainEvent } from '../../src/main/brains/types'
import { readLog } from '../../src/main/conversation/log'
import { acceptGuard } from '../../src/main/employees/guard'
import { Relay } from '../../src/main/relay'
import { latestStatus } from '../../src/renderer/latestStatus'
import type { Runtime } from '../../src/shared/types'
import type { LiveEvent } from '../../src/main/relay'
import { fakeEnv, until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// #52（fixes F4 偶发挂）：DeepSeek 收到这句、还没开始这一轮时就点了停下，停下不能被吞掉，要回到空闲。
// 产品自己的「到点关掉大脑」调到 60 秒，排除兜底；假程序把「收到到开始」拉长到 400 毫秒，好稳稳落在这段里。

const FAKE_DSH = fileURLToPath(new URL('../fakes/fake-dsh.mjs', import.meta.url))
let relay: Relay | undefined
afterEach(() => relay?.shutdown())

it('DeepSeek 刚收到这句、还没开始就点停下：几秒内回到空闲，不等到点关掉大脑', async () => {
  const place = tempPlace()
  const f = fakeEnv({ FAKE_DSH_PROMPT_DELAY: '400' })
  const creds = path.join(f.mark, '..', 'creds.yaml')
  fs.writeFileSync(creds, 'x')
  const patch = path.join(f.mark, '..', 'p.yml')
  fs.writeFileSync(patch, dshPatch(creds))
  fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
  writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 主脑: 'dsh', 工作目录: '{根}/项目' }), '我是甲')
  acceptGuard(place, '甲')
  relay = new Relay(place, () => new DshBrain(FAKE_DSH, f.env, { home: path.join(f.mark, '..', 'h'), patch, credentials: creds }), () => undefined, { stopTimeoutMs: 60000 })
  await relay.send('甲', '沉默')
  await until(() => f.read().some((l) => l.类 === '一轮' && String(l.内容).endsWith('沉默')))
  await relay.stop('甲')
  await until(() => relay!.status('甲') === '空闲', 3000)
  expect(f.read().some((l) => l.类 === '停下')).toBe(true)
}, 20000)

// 还在接大脑（起程序、查登录、接回会话）时点停下：以前只记一笔，要等它自己接完或满 30 秒，员工一直显示「在干活」。
type Stuck = '起程序' | '接会话' | undefined
function stuckPlace(id: 'claude' | 'codex' | 'dsh' | 'agy' = 'claude') {
  const place = tempPlace()
  fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
  writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 主脑: id, 工作目录: '{根}/项目' }), '我是甲')
  acceptGuard(place, '甲')
  const s = { stuck: '起程序' as Stuck, closed: 0, sent: [] as string[], opened: [] as string[], made: 0, on: undefined as ((e: LiveEvent) => void) | undefined }
  const make = (): Brain => {
    s.made++
    let cb: (e: BrainEvent) => void = () => undefined
    return {
      id,
      open: () => s.stuck === '起程序' ? new Promise(() => undefined) : Promise.resolve({ 脑: id, 程序: '假的', 版本: '1', 登录: '已登录', 计费: '订阅' }),
      start: (o) => { s.opened.push(JSON.stringify(o)); return s.stuck === '接会话' ? new Promise(() => undefined) : Promise.resolve({ sessionId: 's1', resumed: false }) },
      send: async (text) => {
        s.sent.push(text)
        setTimeout(() => cb({ t: 'turn-end', turnId: 't1', 状态: '完成' }), 5)
        return { turnId: 't1' }
      },
      interrupt: async () => undefined,
      answer: () => undefined,
      close: () => { s.closed++; cb({ t: 'exit', code: 0 }) },
      onEvent: (f) => { cb = f }
    }
  }
  relay = new Relay(place, make, (_who, e) => s.on?.(e), { stopTimeoutMs: 60000 })
  const log = () => readLog(path.join(place.root, '员工', '甲')).entries.map((e) => `${e.类}:${String(e.内容)}`)
  return { s, relay, log }
}

it.each(['claude', 'codex', 'dsh', 'agy'] as const)('%s 还没起好就点停下：1 秒内停住，这句标没发出，下一句照常发', async (id) => {
  const { s, relay, log } = stuckPlace(id)
  const sending = relay.submit('甲', '别发这句')
  await until(() => s.made === 1)
  expect(relay.status('甲')).toBe('在干活')
  await relay.stop('甲')
  await until(() => relay.status('甲') === '空闲', 1000)
  expect(await sending).toMatchObject({ 已送: { 内容: '别发这句', 未发出: true } })
  expect(s.closed).toBeGreaterThan(0)
  expect(log()).toContain('标记:你停下了（还没发给大脑）')
  // 接着再发：不等上一次没接完的，也不会把停下那句带出去
  s.stuck = undefined
  await relay.submit('甲', '发这句')
  await until(() => relay.status('甲') === '空闲')
  expect(s.sent).toHaveLength(1)
  expect(s.sent[0]).toContain('发这句')
  expect(log().join('\n')).not.toContain('大脑没接上')
})

it.each(['claude', 'codex', 'dsh', 'agy'] as const)('%s 正在接会话时点停下：1 秒内停住，原话标没发出，下一句照常发', async (id) => {
  const { s, relay, log } = stuckPlace(id)
  s.stuck = '接会话'
  const sending = relay.submit('甲', '先别发')
  await until(() => log().includes('标记:开始'))
  await relay.stop('甲')
  await until(() => relay.status('甲') === '空闲', 1000)
  expect(await sending).toMatchObject({ 已送: { 内容: '先别发', 未发出: true } })
  expect(log()).toContain('标记:你停下了（还没发给大脑）')
  expect(log().join('\n')).not.toMatch(/大脑没接上|退出了|被打断/)
  s.stuck = undefined
  await relay.submit('甲', '发这句')
  await until(() => relay.status('甲') === '空闲')
  expect(s.sent).toHaveLength(1)
})

it('选中员工先预热、还没好就发话又停下，框里已经在写下一句：原话和附件记进对话标没发出，重试能带着附件发出去', async () => {
  const { s, relay, log } = stuckPlace()
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-stop-')), '稿子.txt')
  fs.writeFileSync(file, '稿子')
  void relay.prepare('甲')
  await until(() => s.made === 1)
  const sending = relay.submit('甲', '第一句', [{ 路径: file }])
  await until(() => relay.status('甲') === '在干活')
  await relay.stop('甲', true)
  await until(() => relay.status('甲') === '空闲', 1000)
  expect(await sending).toMatchObject({ 已送: { 内容: '第一句', 未发出: true, 附件: [{ 名字: '稿子.txt' }] } })
  expect(log()).toEqual(expect.arrayContaining(['你:第一句', '标记:你停下了（还没发给大脑）', '标记:结束']))
  s.stuck = undefined
  await relay.retryLast('甲')
  await until(() => relay.status('甲') === '空闲')
  expect(s.sent).toHaveLength(1)
  expect(s.sent[0]).toContain('第一句')
  expect(log().filter((l) => l === '你:第一句')).toHaveLength(1)
})

it.each([['另发一句', '第二句'], ['把原话再发一遍', '第一句'], ['点重试', undefined]] as const)('预热时停下的那句，之后%s：新会话的开场里没有它，大脑只收到该收的', async (_how, next) => {
  const { s, relay } = stuckPlace('codex')
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-stop-')), '稿子.txt')
  fs.writeFileSync(file, '稿子')
  void relay.prepare('甲')
  await until(() => s.made === 1)
  const sending = relay.submit('甲', '第一句', [{ 路径: file }])
  await until(() => relay.status('甲') === '在干活')
  await relay.stop('甲', true)
  await sending
  s.stuck = undefined
  await (next ? relay.submit('甲', next) : relay.retryLast('甲'))
  await until(() => relay.status('甲') === '空闲')
  expect(s.sent).toHaveLength(1)
  expect(s.sent[0]!.split('第一句')).toHaveLength(next === '第二句' ? 1 : 2)
  expect(s.opened.length).toBeGreaterThan(0)
  expect(s.opened.join('\n')).not.toMatch(/第一句|稿子|之前的会话接不上/)
})

it('选中员工先预热、还没好就发话又停下，框还空着：只退回框里，对话里不留一条像发过的', async () => {
  const { s, relay, log } = stuckPlace()
  void relay.prepare('甲')
  await until(() => s.made === 1)
  const sending = relay.submit('甲', '第一句').then(() => '发了', (e: Error) => e.message)
  await until(() => relay.status('甲') === '在干活')
  await relay.stop('甲')
  await until(() => relay.status('甲') === '空闲', 1000)
  expect(await sending).toBe('你停下了（还没发给大脑）')
  expect(log().join('\n')).not.toContain('第一句')
})

it('没接上后点重试、又点停下：马上停住，再重试还能发出去，停下连点两次也一样', async () => {
  const { s, relay, log } = stuckPlace()
  s.stuck = '接会话'
  const first = relay.submit('甲', '原来那句')
  await until(() => log().includes('标记:开始'))
  await relay.stop('甲')
  await first
  for (const stuck of ['起程序', '接会话', '起程序'] as const) {
    s.stuck = stuck
    const n = s.made
    const again = relay.retryLast('甲').catch((e: Error) => e.message)
    await until(() => s.made > n)
    await new Promise((r) => setTimeout(r, 30))
    await Promise.all([relay.stop('甲'), relay.stop('甲')])
    await until(() => relay.status('甲') === '空闲', 1000)
    await again
  }
  s.stuck = undefined
  await relay.retryLast('甲')
  await until(() => relay.status('甲') === '空闲')
  expect(s.sent).toHaveLength(1)
  expect(s.sent[0]).toContain('原来那句')
  expect(log().filter((l) => l === '你:原来那句')).toHaveLength(1)
})

it('Claude 查版本、查登录时关掉：正在跑的那个程序一起关，后面那个不再起', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-stop-'))
  const program = path.join(dir, 'claude')
  fs.writeFileSync(program, `#!/bin/sh\necho "$$ $1" >> "${dir}/起过"\nexec sleep 20\n`, { mode: 0o755 })
  const brain = new ClaudeBrain(program, { ...process.env })
  const open = brain.open()
  const ran = () => fs.existsSync(`${dir}/起过`) ? fs.readFileSync(`${dir}/起过`, 'utf8').trim().split('\n') : []
  await until(() => ran().length === 1)
  brain.close()
  await open
  expect(ran()).toHaveLength(1)
  await until(() => { try { process.kill(Number(ran()[0]!.split(' ')[0]), 0); return false } catch { return true } }, 1000)
})

it.each(['正在接回旧会话', '正在等交接'] as const)('Claude %s时关掉：不留程序，也不再另起一个', async (when) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-stop-'))
  const program = path.join(dir, 'claude')
  fs.writeFileSync(program, `#!/bin/sh\ncase "$1" in --version) echo '2.1.354 (Claude Code)'; exit;; auth) echo '{"loggedIn":true}'; exit;; esac\necho "$$" >> "${dir}/起过"\nexec sleep 20\n`, { mode: 0o755 })
  const brain = new ClaudeBrain(program, { ...process.env })
  await brain.open()
  const ran = () => fs.existsSync(`${dir}/起过`) ? fs.readFileSync(`${dir}/起过`, 'utf8').trim().split('\n').map(Number) : []
  const alive = () => ran().filter((pid) => { try { process.kill(pid, 0); return true } catch { return false } })
  let handed!: (h?: string) => void, asked = false
  const resuming = when === '正在接回旧会话'
  const start = brain.start({ cwd: dir, instructions: '我是甲', ...(resuming ? { resume: 'old' } : { prepareHandoffIfNew: () => { asked = true; return new Promise<string | undefined>((resolve) => { handed = resolve }) } }) })
    .then(() => '接上了', (e: Error) => e.message)
  try {
    await until(() => resuming ? ran().length === 1 : asked)
    brain.close()
    if (!resuming) handed('要点')
    expect(await start).toBe('Claude Code 关了')
    await until(() => alive().length === 0, 1000)
    expect(ran()).toHaveLength(resuming ? 1 : 0)
  } finally {
    for (const pid of alive()) process.kill(pid, 'SIGKILL')
  }
})

it('刚起好、还没去接会话的那一下点停下：也马上停，不再去接', async () => {
  const { s, relay } = stuckPlace()
  s.stuck = '接会话'
  let stopped: Promise<void> | undefined
  s.on = (e) => { if (e.t === 'entry' && e.entry.类 === '你') stopped ??= relay.stop('甲') }
  const sending = relay.submit('甲', '别发这句')
  await until(() => !!stopped)
  await until(() => relay.status('甲') === '空闲', 1000)
  expect(await sending).toMatchObject({ 已送: { 未发出: true } })
  expect(s.sent).toHaveLength(0)
})

it.each([
  ['停下以后才到的旧回答：照推来的「空闲」', '在干活', '空闲', '空闲'],
  ['回答里带着要你确认的卡：照回答', '等你确认', '在干活', '等你确认']
] as const)('%s', async (_name, answered, pushed, shown) => {
  let reply!: (r: Runtime) => void
  const s = latestStatus(() => new Promise<Runtime>((resolve) => { reply = resolve }))
  s.pushed('甲', '在干活')
  const late = s.runtime('甲')
  s.pushed('甲', pushed)
  reply({ 状态: answered, 待答: [] })
  expect((await late).状态).toBe(shown)
  const next = s.runtime('甲') // 推完以后才问的，照新回答
  reply({ 状态: '在干活', 待答: [] })
  expect((await next).状态).toBe('在干活')
})
