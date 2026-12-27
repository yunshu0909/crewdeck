import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Brain } from '../../src/main/brains/types'
import { appendEntry, lastSeq, readLog, startSegment } from '../../src/main/conversation/log'
import { choiceState } from '../../src/shared/choice'
import { chats } from '../../src/shared/new-chat'
import { closeOffices, FakeBrain, faultAt, office, type Kind } from './new-chat-helpers'
import { acceptGuard } from '../../src/main/employees/guard'
import { goodConfig, tempRoot, writeEmployee } from './helpers'

// 事情已经发生了（员工回完了、答案送到了）才轮到记一笔：这时读错一次，也要照实记上。

afterEach(() => { closeOffices(); vi.restoreAllMocks(); FakeBrain.delivered = undefined; FakeBrain.mail = [] })

const color = [{ 标题: '什么颜色？', 选项: ['红色', '蓝色'] }]
const red = [{ 选: ['红色'], 写: '' }]

describe('员工回完话，记的时候读写失败一次', () => {
  it.each(['读', '写'] as Kind[])('任何一次%s失败：旧回复不进新对话，也不重复记', async (kind) => {
    let n = 1
    for (; ; n++) {
      FakeBrain.mail = []
      const o = office()
      await o.say('起头')
      o.last().hold = true
      await o.relay.send('研发', '旧项目')
      const f = faultAt(kind, n)
      o.last().finish('旧项目信号蓝鲸')
      await o.idle()
      const where = f.off()
      await o.relay.newChat('研发')
      await o.say('新的任务')
      closeOffices()
      const again = office('codex', o.place)
      await again.say('重开再说')
      for (const m of FakeBrain.mail.slice(2)) expect(m.开场, `${where}：「${m.话}」的开场`).not.toContain('蓝鲸')
      expect(again.log().filter((e) => e.类 === '员工' && String(e.内容).includes('蓝鲸')).length, `${where}：旧回复记了几遍`).toBe(1)
      closeOffices()
      if (!where) break
    }
    expect(n).toBeGreaterThan(3)
  }, 60_000)

  it.each(['读', '写'] as Kind[])('说到一半停下，任何一次%s失败：半截话也不进新对话', async (kind) => {
    let n = 1
    for (; ; n++) {
      FakeBrain.mail = []
      const o = office()
      await o.say('起头')
      o.last().hold = true
      await o.relay.send('研发', '旧项目')
      o.last().event({ t: 'delta', itemId: '半', text: '旧项目信号蓝鲸' })
      const f = faultAt(kind, n)
      await o.relay.stop('研发')
      await o.idle()
      const where = f.off()
      await o.relay.newChat('研发')
      o.last().hold = false
      await o.say('新的任务')
      expect(FakeBrain.mail.at(-1)!.开场, `${where}：开场`).not.toContain('蓝鲸')
      const chat = chats(o.log())
      for (const e of o.log()) if (String(e.内容).includes('蓝鲸')) expect(chat.of(e.序号), `${where}：半截话记在哪段`).not.toBe(chat.now)
      closeOffices()
      if (!where) break
    }
    expect(n).toBeGreaterThan(2)
  }, 60_000)

  it('带选择题的回复：任何一次读失败，题还在、还能答', async () => {
    for (let n = 1; ; n++) {
      const o = office()
      await o.say('起头')
      o.last().hold = true
      await o.relay.send('研发', '问我')
      const f = faultAt('读', n)
      o.last().finish('选一个\n- 红色\n- 蓝色', undefined, color)
      await o.idle()
      const where = f.off()
      expect(choiceState(o.log()).unanswered.length, where).toBe(1)
      closeOffices()
      if (!where) break
    }
  }, 60_000)
})

describe('答案已经送到，记「答过」时读失败一次', () => {
  it.each(['空闲时答', '干活时插进去'])('%s：题收起，再点不会发第二遍', async (how) => {
    let n = 1
    for (; ; n++) {
      FakeBrain.mail = []
      const o = office()
      await o.say('起头')
      const b = o.last() as FakeBrain & Brain
      b.hold = true
      await o.relay.send('研发', '问我')
      if (how === '空闲时答') {
        b.finish('选一个\n- 红色\n- 蓝色', undefined, color)
        await o.idle()
        b.hold = false
      } else {
        b.event({ t: 'say', itemId: '题', text: '选一个\n- 红色\n- 蓝色', 选择: color })
        b.steer = async (text: string) => { FakeBrain.mail.push({ 会话: '', 开场: '', 话: text }); FakeBrain.delivered?.() }
      }
      const q = o.log().find((e) => e.选择)!.序号
      let f: ReturnType<typeof faultAt> | undefined
      FakeBrain.delivered = () => { f ??= faultAt('读', n) }
      await o.relay.pickChoice('研发', q, red).catch(() => undefined)
      if (how !== '空闲时答') b.finish('好的，红色')
      await o.idle()
      const where = f!.off()
      FakeBrain.delivered = undefined
      expect(choiceState(o.log()).unanswered, `${where}：题还挂着`).toEqual([])
      await o.relay.pickChoice('研发', q, red).catch(() => undefined)
      await o.idle()
      expect(FakeBrain.mail.filter((m) => m.话.includes('红色')).length, `${where}：答案送了几遍`).toBe(1)
      closeOffices()
      if (!where) break
    }
    expect(n).toBeGreaterThan(2)
  }, 60_000)
})

describe('记住写到第几条', () => {
  const start = () => {
    const dir = writeEmployee(tempRoot(), '演练员工', goodConfig())
    appendEntry(dir, '你', '一')
    startSegment(dir)
    appendEntry(dir, '你', '二')
    return dir
  }
  const broken = (name: 'readFileSync' | 'readdirSync', run: () => void) => {
    const spy = vi.spyOn(fs, name).mockImplementation((() => { throw Object.assign(new Error('EIO'), { code: 'EIO' }) }) as never)
    try { run() } finally { spy.mockRestore() }
  }

  it.each(['readFileSync', 'readdirSync'] as const)('%s 坏着也接着最新那份、最新的号写', (name) => {
    const dir = start()
    broken(name, () => { appendEntry(dir, '你', '三'); appendEntry(dir, '你', '四') })
    expect(readLog(dir).entries.map((e) => [e.序号, e.内容])).toEqual([[1, '一'], [2, '二'], [3, '三'], [4, '四']])
    expect(fs.readFileSync(path.join(dir, '对话', '0002.jsonl'), 'utf8')).toContain('四')
  })

  it('刚开了新的一份就读不出：写进新的那份', () => {
    const dir = start()
    startSegment(dir)
    broken('readdirSync', () => appendEntry(dir, '你', '三'))
    expect(fs.readFileSync(path.join(dir, '对话', '0003.jsonl'), 'utf8')).toContain('三')
    expect(lastSeq(dir)).toBe(3)
  })

  it('文件被别处改过、或者从没读成过：不猜，照旧报错', () => {
    const dir = start()
    fs.appendFileSync(path.join(dir, '对话', '0002.jsonl'), JSON.stringify({ 序号: 9, 时间: '', 类: '你', 内容: '别处写的' }) + '\n')
    broken('readFileSync', () => expect(() => appendEntry(dir, '你', '三')).toThrow('读不出'))
    const moved = `${dir}-挪走`
    fs.renameSync(dir, moved)
    broken('readFileSync', () => expect(() => appendEntry(moved, '你', '三')).toThrow('读不出'))
    expect(lastSeq(moved)).toBe(9)
  })
})

describe('员工文件夹被换过、改过名再改回来：记住的那份作废', () => {
  /** 换进来一份同名的：第一卷一样大，多一卷。 */
  async function swapped() {
    const other = office()
    await other.say('别的项目')
    await other.relay.switchBrain('研发', 'claude')
    await other.say('旧项目信号蓝鲸')
    const o = office()
    await o.say('别的项目')
    fs.renameSync(o.dir, `${o.place.root}-挪走的`)
    fs.cpSync(other.dir, o.dir, { recursive: true })
    // 会话编号位数不同，第一卷会差几个字节：补成一样大
    const first = path.join(o.dir, '对话', '0001.jsonl')
    const pad = fs.statSync(path.join(`${o.place.root}-挪走的`, '对话', '0001.jsonl')).size - fs.statSync(first).size
    if (pad) throw new Error(`两份第一卷差 ${pad} 个字节，这条测试不作数`)
    acceptGuard(o.place, '研发')
    return o
  }
  /** 改名、换大脑聊过、再改回来。 */
  async function renamed() {
    const o = office()
    await o.say('第一卷')
    const there = path.join(path.dirname(o.dir), '新称呼')
    fs.renameSync(o.dir, there)
    acceptGuard(o.place, '新称呼')
    await o.relay.switchBrain('新称呼', 'claude')
    await o.relay.send('新称呼', '第二卷旧项目红茶')
    while (o.relay.status('新称呼') !== '空闲') await new Promise((r) => setTimeout(r, 1))
    fs.renameSync(there, o.dir)
    acceptGuard(o.place, '研发')
    return o
  }

  it.each([['换进来一份同名的', swapped], ['改名又改回来', renamed]] as const)('%s，点新开时任何一次读失败：不写回旧的那卷', async (_how, build) => {
    let n = 1
    for (; ; n++) {
      FakeBrain.seq = 100
      const o = await build()
      const before = o.log()
      const ordered = () => o.log().every((e, i, all) => !i || e.序号 === all[i - 1]!.序号 + 1)
      const f = faultAt('读', n)
      await o.relay.newChat('研发').catch(() => undefined)
      const where = f.off()
      if (!chats(o.log()).now) await o.relay.newChat('研发')
      expect(ordered(), `${where}：编号重了`).toBe(true)
      expect(fs.readFileSync(path.join(o.dir, '对话', '0001.jsonl'), 'utf8'), `${where}：写回了旧的那卷`).not.toContain('分段')
      expect(o.relay.pendingChat('研发'), `${where}：撤不回`).toBeTruthy()
      await o.relay.undoNewChat('研发')
      expect(chats(o.log()).now, where).toBe(0)
      await o.relay.newChat('研发')
      FakeBrain.mail = []
      await o.say('新的任务')
      expect(FakeBrain.mail[0]!.开场, `${where}：开场`).not.toMatch(/蓝鲸|红茶/)
      expect(ordered(), `${where}：编号重了`).toBe(true)
      expect(o.log().slice(0, before.length)).toEqual(before)
      closeOffices()
      if (!where) break
    }
    expect(n).toBeGreaterThan(3)
  }, 60_000)
})
