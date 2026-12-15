import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CodexBrain } from '../../src/main/brains/codex'
import { loadSession } from '../../src/main/brains/sessions'
import { appendEntry, readLog } from '../../src/main/conversation/log'
import { acceptGuard } from '../../src/main/employees/guard'
import { Relay } from '../../src/main/relay'
import { choiceState } from '../../src/shared/choice'
import * as outcomeApi from '../../src/shared/outcome'
import type { LogEntry } from '../../src/shared/types'
import { FAKE_CODEX, fakeEnv, until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// 0.8.12 第 31 件：Codex 写锁被占时，对话里用人话说清，并给「重试 / 换大脑」。

const ZH = '这个对话正被另一个 Codex 程序（比如 ChatGPT App）占着，退出它或换个大脑'
type LockHelpers = {
  codexWriterLock?: (text: string) => boolean
  friendlyBrainError?: (text: string) => string
}

let relay: Relay | undefined
afterEach(() => {
  relay?.shutdown()
  relay = undefined
})

function setup() {
  const place = tempPlace()
  const f = fakeEnv()
  const dir = writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 工作目录: '{根}/项目' }), '我是甲')
  acceptGuard(place, '甲')
  fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
  relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, f.env), () => undefined)
  return { place, f, dir }
}

const kinds = (dir: string) =>
  readLog(dir).entries.map((e) => `${e.类}:${typeof e.内容 === 'string' ? e.内容 : ''}`)

const ended = (dir: string) => kinds(dir).includes('标记:结束')

const e = (序号: number, 类: LogEntry['类'], 内容: unknown): LogEntry => ({
  序号,
  时间: new Date(2026, 10, 30, 21, 0, 序号).toISOString(),
  类,
  内容
})

describe('Codex 写锁：中文说明', () => {
  it('假 Codex 回 active writer：记录和这一轮的一句都是中文，不再只有英文', async () => {
    const { place, dir } = setup()
    await relay!.send('甲', '第一句')
    await until(() => ended(dir))

    relay!.shutdown()
    const locked = fakeEnv({ FAKE_CODEX_ACTIVE_WRITER: 'always' })
    relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, locked.env), () => undefined)
    await expect(relay.send('甲', '第二句')).rejects.toThrow(ZH)

    const entries = readLog(dir).entries
    expect(kinds(dir)).toContain(`标记:大脑没接上：${ZH}`)
    const turn = outcomeApi.turnOutcome(entries)
    expect(turn).toMatchObject({ 结果: '出错停住' })
    expect(turn!.一句).toBe(ZH)
    expect(turn!.一句).not.toContain('already has an active writer')
  })

  it('认得英文原文和中文译句；别的 Codex 报错不误认', async () => {
    const h = outcomeApi as unknown as LockHelpers
    expect(h.codexWriterLock!('thread-abc already has an active writer')).toBe(true)
    expect(h.codexWriterLock!(`thread x: ${ZH}`)).toBe(true)
    for (const other of ['no such thread', '没登录', 'unauthorized']) {
      expect(h.codexWriterLock!(other)).toBe(false)
    }
    expect(h.friendlyBrainError!('thread-abc already has an active writer')).toBe(ZH)
    expect(h.friendlyBrainError!('no such thread')).toBe('no such thread')
  })

  it('旧记录里的英文原句，重开页面也按中文显示（这一轮没做成、大脑报错两条路）', async () => {
    const failed = [
      e(1, '你', '跑一下'),
      e(2, '标记', '开始'),
      e(3, '标记', '这一轮没做成：thread abc already has an active writer'),
      e(4, '标记', '结束')
    ]
    expect(outcomeApi.turnOutcome(failed)).toMatchObject({ 结果: '出错停住', 一句: ZH })

    const broken = [
      e(1, '你', '跑一下'),
      e(2, '标记', '开始'),
      e(3, '标记', '大脑报错：thread abc already has an active writer'),
      e(4, '标记', '被打断'),
      e(5, '标记', '结束')
    ]
    const turn = outcomeApi.turnOutcome(broken)!
    expect(turn.结果).toBe('出错停住')
    expect(turn.一句).toContain(ZH)
    expect(turn.一句).not.toContain('already has an active writer')
  })
})

describe('Codex 写锁：重试', () => {
  it('失败后重试：原话和附件再发一次，仍只有一条「你」；假 Codex 只收到一次这一轮', async () => {
    const { place, f, dir } = setup()
    await relay!.send('甲', '第一句')
    await until(() => ended(dir))

    relay!.shutdown()
    const once = fakeEnv({ FAKE_CODEX_ACTIVE_WRITER: 'once' })
    relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, once.env), () => undefined)

    const file = path.join(place.root, '原文件.txt')
    fs.writeFileSync(file, '原始附件')
    await expect(relay.send('甲', '第二句', [{ 路径: file }])).rejects.toThrow(ZH)
    expect(kinds(dir)).toContain(`标记:大脑没接上：${ZH}`)
    expect(readLog(dir).entries.filter((x) => x.类 === '你' && x.内容 === '第二句')).toHaveLength(1)

    await relay.retryLast('甲')
    await until(() => readLog(dir).entries.some((x) => x.类 === '员工' && String(x.内容).includes('收到：第二句')))

    const mine = readLog(dir).entries.filter((x) => x.类 === '你' && x.内容 === '第二句')
    expect(mine).toHaveLength(1)
    expect(mine.at(-1)!.附件).toHaveLength(1)
    expect(mine.at(-1)!.附件![0]!.名字).toBe('原文件.txt')
    expect(fs.existsSync(path.join(place.root, '原文件.txt'))).toBe(true)

    const turns = once.read().filter((l) => l.类 === '一轮' && String(l.内容).includes('第二句'))
    expect(turns).toHaveLength(1)
    expect(String(turns[0]!.内容)).toContain('原文件.txt')
  })

  it('没有「你」可重试：报一句中文，什么都不记、不起大脑', async () => {
    const { f, dir } = setup()
    await expect(relay!.retryLast('甲')).rejects.toThrow('没有可以重试的话')
    expect(readLog(dir).entries).toEqual([])
    expect(f.read()).toEqual([])
  })

  it('点选项撞写锁再重试：失败不补确认，成功后带回题号、回到原会话', async () => {
    const { place, dir } = setup()
    await relay!.send('甲', '先建会话')
    await until(() => ended(dir))
    const session = loadSession(place.state, dir)!.会话
    const q = appendEntry(dir, '员工', '船帆用什么颜色？', undefined, {
      选择: [{ 标题: '颜色', 选项: ['红色'] }],
      会话: session
    })

    // 真的从点选项这个入口撞写锁：这句没发出去，不能补「答了题」、不能当已经答过
    relay!.shutdown()
    const locked = fakeEnv({ FAKE_CODEX_ACTIVE_WRITER: 'always' })
    relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, locked.env), () => undefined)
    await expect(relay.pickChoice('甲', q.序号, ['红色'])).rejects.toThrow(ZH)
    expect(kinds(dir).filter((x) => x.startsWith('标记:答了题'))).toHaveLength(0)
    expect(choiceState(readLog(dir).entries).answered.has(q.序号)).toBe(false)

    // 锁没了再点红块重试：重发的那条仍带着题号，回到原来那段会话，真发出去后才补一次确认
    relay.shutdown()
    const ok = fakeEnv()
    relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, ok.env), () => undefined)
    await relay.retryLast('甲')
    await until(() => ok.read().some((x) => x.类 === '一轮'))

    const latest = readLog(dir).entries.filter((x) => x.类 === '你').at(-1)!
    expect(String(latest.内容)).toContain('红色')
    expect(latest.答题).toBe(q.序号)
    expect(kinds(dir).filter((x) => x === `标记:答了题 #${q.序号}`)).toHaveLength(1)
    expect(choiceState(readLog(dir).entries).answered.has(q.序号)).toBe(true)
    const turns = ok.read().filter((x) => x.类 === '一轮')
    expect(turns).toHaveLength(1)
    expect(turns[0]!.线程).toBe(session)
    expect(String(turns[0]!.内容)).toContain('红色')
    await expect(relay.pickChoice('甲', q.序号, ['红色'])).rejects.toThrow(/已经答过|过去了/)
  })

  it('重试的例行任务保留来源，调度器还知道这一条在等答案', async () => {
    const { dir } = setup()
    await relay!.send('甲', '先建会话')
    await until(() => ended(dir))
    const at = '2026-11-30T13:00:00.000Z'
    appendEntry(dir, '你', '写日报', undefined, { 例行任务: { 事: '日报', 时刻: at } })

    await relay!.retryLast('甲')
    const latest = readLog(dir).entries.filter((x) => x.类 === '你' && x.内容 === '写日报').at(-1)!
    expect(latest.例行任务).toMatchObject({ 事: '日报', 时刻: at })
  })

  it('重试带在文件夹里的附件：记录仍保留相对路径，搬家后还找得到', async () => {
    const { dir } = setup()
    await relay!.send('甲', '先建会话')
    await until(() => ended(dir))
    const rel = '附件/2026-11-30/粘贴-1.txt'
    fs.mkdirSync(path.join(dir, '附件', '2026-11-30'), { recursive: true })
    fs.writeFileSync(path.join(dir, rel), '截图内容')
    appendEntry(dir, '你', '带附件', undefined, {
      附件: [{ 名字: '粘贴-1.txt', 路径: rel, 种类: '文件', 大小: 4, 在文件夹里: true }]
    })

    await relay!.retryLast('甲')
    const mine = readLog(dir).entries.filter((x) => x.类 === '你' && x.内容 === '带附件')
    expect(mine).toHaveLength(1)
    expect(mine.at(-1)!.附件![0]).toMatchObject({ 名字: '粘贴-1.txt', 路径: rel, 种类: '文件', 在文件夹里: true })
  })
})