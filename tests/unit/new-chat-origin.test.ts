import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appendEntry, lastSeq, readLog } from '../../src/main/conversation/log'
import { acceptGuard } from '../../src/main/employees/guard'
import { TaskScheduler } from '../../src/main/tasks/scheduler'
import * as taskCapability from '../../src/main/tasks/enabled'
import { readBook, writeBook, type TaskRecord } from '../../src/main/tasks/ledger'
import type { Brain } from '../../src/main/brains/types'
import type { BrainId } from '../../src/shared/types'
import { closeOffices, FakeBrain, office } from './new-chat-helpers'

// 会话、交接、交付过的文件各属于哪一段对话：不是现在这段的，不接、不带。查的都是大脑实际收到的整句话、开场和会话号。

afterEach(() => { closeOffices(); vi.restoreAllMocks(); FakeBrain.mail = [] })
type Office = ReturnType<typeof office>
const heard = () => JSON.stringify(FakeBrain.mail)

describe('新开以后，之前交付过的文件不自动带进来', () => {
  /** 工作目录是个项目，员工刚交付过一份方案。 */
  async function delivered(name = '蓝鲸部署方案.md', brain: BrainId = 'codex') {
    FakeBrain.mail = []
    const o = office(brain)
    const project = path.join(o.place.root, '项目')
    if (!fs.existsSync(path.join(project, 'package.json'))) fs.writeFileSync(path.join(project, 'package.json'), '{}')
    await o.say('你好')
    await give(o, name)
    return o
  }
  async function give(o: Office, name: string) {
    const file = path.join(o.place.root, '项目', name)
    fs.writeFileSync(file, '方案')
    o.last().hold = true
    await o.relay.send('研发', '写一份方案')
    o.last().finish(`方案写好了：[${name}](${file})`)
    await o.idle()
    o.last().hold = false
  }

  it('第一句、第二句、重开、换大脑都不带；点名去查还查得到', async () => {
    const o = await delivered()
    await o.relay.newChat('研发')
    FakeBrain.mail = []
    await o.say('刚才那个方案接着做')
    await o.say('第二句')
    expect(heard()).not.toContain('蓝鲸')
    closeOffices()
    const again = office('codex', o.place)
    await again.say('重开再说')
    await again.relay.switchBrain('研发', 'claude')
    await again.say('换了大脑再说')
    expect(heard()).not.toContain('蓝鲸')
    await again.say('查工作记录')
    expect(FakeBrain.mail.at(-1)!.话).toContain('蓝鲸部署方案.md')
  })

  it('新的这段里交付的，换大脑照样带；撤回后换大脑，前面那份也照样带', async () => {
    const o = await delivered()
    await o.relay.newChat('研发')
    await o.relay.undoNewChat('研发')
    await o.relay.switchBrain('研发', 'claude')
    FakeBrain.mail = []
    await o.say('接着聊')
    expect(heard()).toContain('蓝鲸部署方案.md')
    await o.relay.newChat('研发')
    await give(o, '红茶方案.md')
    await o.relay.switchBrain('研发', 'codex')
    FakeBrain.mail = []
    await o.say('接着改')
    expect(heard()).toContain('红茶方案.md')
    expect(heard()).not.toContain('蓝鲸')
  })
})

describe('在另一个文件夹名下新开，再改回原来的名字', () => {
  const at = (o: Office, name: string) => path.join(path.dirname(o.dir), name)
  /** 改名、确认是同一位，再重开软件（live：不重开，进程还开着）。 */
  function rename(o: Office, from: string, to: string, live: boolean): Office {
    fs.renameSync(at(o, from), at(o, to))
    acceptGuard(o.place, to)
    if (live) return o
    closeOffices()
    return office('codex', o.place)
  }
  async function tell(o: Office, id: string, text: string) {
    await o.relay.send(id, text)
    const t0 = Date.now()
    while (o.relay.status(id) !== '空闲') {
      if (Date.now() - t0 > 8000) throw new Error('等不到')
      await new Promise((r) => setTimeout(r, 1))
    }
  }
  const got = (text: string) => FakeBrain.mail.findLast((m) => m.话.startsWith(text))!

  it.each([['每次重开软件', false], ['软件一直开着', true]] as const)('%s：新话不进更早那段会话，也不带旧话', async (_how, live) => {
    for (const first of ['改回来才发第一句', '发了第一句再改回来']) {
      let o = office()
      await tell(o, '研发', '旧项目蓝鲸')
      const old = got('旧项目蓝鲸').会话
      o = rename(o, '研发', '新称呼', live)
      await tell(o, '新称呼', '旧项目红茶')
      await o.relay.newChat('新称呼')
      if (first === '发了第一句再改回来') await tell(o, '新称呼', '新项目首句')
      o = rename(o, '新称呼', '研发', live)
      await tell(o, '研发', '新项目第二句')
      await tell(o, '研发', '新项目第三句')
      for (const text of ['新项目第二句', '新项目第三句']) {
        expect(got(text).会话, `${first}：「${text}」`).not.toBe(old)
        expect(got(text).开场, `${first}：「${text}」的开场`).not.toMatch(/蓝鲸|红茶/)
      }
      closeOffices()
    }
  })

  it('原名字下换过大脑、交接还没送出：改回来以后也不带那份', async () => {
    let o = office()
    await tell(o, '研发', '旧项目蓝鲸')
    await o.relay.switchBrain('研发', 'claude')
    o = rename(o, '研发', '新称呼', false)
    await o.relay.newChat('新称呼')
    o = rename(o, '新称呼', '研发', false)
    await tell(o, '研发', '新项目首句')
    expect(got('新项目首句').开场).not.toContain('蓝鲸')
  })
})

describe('对话文件夹里多了个无关文件，又读错一次', () => {
  const color = [{ 标题: '什么颜色？', 选项: ['红色', '蓝色'] }]
  /** 从现在起：放进一个 .DS_Store，下一次读最新那份对话（或列目录）坏一下。 */
  function litter(dir: string, how: 'readFileSync' | 'readdirSync') {
    fs.writeFileSync(path.join(dir, '对话', '.DS_Store'), '')
    const real = fs[how] as (...a: unknown[]) => unknown
    let hit = false
    const spy = vi.spyOn(fs, how).mockImplementation(((...a: unknown[]) => {
      if (!hit && /[/\\]对话([/\\]\d+\.jsonl)?$/.test(String(a[0]))) { hit = true; throw Object.assign(new Error('EIO'), { code: 'EIO' }) }
      return real(...a)
    }) as never)
    return () => { spy.mockRestore(); expect(hit).toBe(true) }
  }

  it.each(['readFileSync', 'readdirSync'] as const)('%s 坏一下：照样接着写，编号不重', (how) => {
    const o = office()
    appendEntry(o.dir, '你', '一')
    const off = litter(o.dir, how)
    appendEntry(o.dir, '你', '二')
    off()
    appendEntry(o.dir, '你', '三')
    expect(readLog(o.dir).entries.map((e) => [e.序号, e.内容])).toEqual([[1, '一'], [2, '二'], [3, '三']])
    expect(lastSeq(o.dir)).toBe(3)
  })

  it.each(['readFileSync', 'readdirSync'] as const)('%s 坏一下：员工出的题还在、答过的收起、再点不会发第二遍', async (how) => {
    const o = office()
    await o.say('起头')
    o.last().hold = true
    await o.relay.send('研发', '问我')
    let off = litter(o.dir, how)
    o.last().finish('选一个\n- 红色\n- 蓝色', undefined, color)
    await o.idle()
    off()
    const q = o.log().find((e) => e.选择)!.序号
    o.last().hold = false
    FakeBrain.mail = []
    let armed = false
    FakeBrain.delivered = () => { if (!armed) { armed = true; fs.rmSync(path.join(o.dir, '对话', '.DS_Store')); off = litter(o.dir, how) } }
    const red = [{ 选: ['红色'], 写: '' }]
    await o.relay.pickChoice('研发', q, red).catch(() => undefined)
    await o.idle()
    FakeBrain.delivered = undefined
    off()
    await o.relay.pickChoice('研发', q, red).catch(() => undefined)
    await o.idle()
    expect(FakeBrain.mail.filter((m) => m.话.includes('红色'))).toHaveLength(1)
  })
})

it('新开以后，手上还在做的活照样告诉它', async () => {
  vi.spyOn(taskCapability, 'tasksEnabled').mockReturnValue(true)
  const tasks = new TaskScheduler({ ready: () => false, run: vi.fn(), stop: vi.fn() }, { wake: vi.fn(), mark: vi.fn(), commandEnv: () => ({}) })
  const o = office('codex', undefined, { tasks })
  await o.say('起头')
  const box = path.join(o.dir, '活', '投稿')
  o.last().hold = true
  await o.relay.send('研发', '派一件')
  fs.mkdirSync(box, { recursive: true })
  fs.writeFileSync(path.join(box, 'a.json'), JSON.stringify({ 版本: 1, 操作: '派出', 标题: '修导出少一页', 交代: '修好', 方式: '只读' }))
  o.last().finish('派出去了')
  await o.idle()
  await o.relay.newChat('研发')
  FakeBrain.mail = []
  await o.say('新的任务')
  expect(FakeBrain.mail[0]!.话).toContain('修导出少一页')
})

describe('新开以后换大脑，让大脑代写交接', () => {
  const at = (ms: number) => new Date(Date.now() + ms).toISOString()
  const task = (n: number, 标题: string, 状态: TaskRecord['状态'], 结束?: string, more: Partial<TaskRecord> = {}): TaskRecord => ({
    编号: n, UUID: `00000000-0000-4000-8000-00000000000${n}`, 标题, 交代: `交代${标题}`, 方式: '只读', 状态, 子轮: 1, 已交给: 1, 顺序: n,
    ...(结束 ? { 结束, 结果: `结论${标题}` } : {}), ...more
  })
  /** 新开前后各有几件活，返回代写时大脑收到的全部要求。 */
  async function draft(talk: (o: Office) => Promise<void>, oldFails = false) {
    const asked: string[] = []
    ;(FakeBrain.prototype as Brain).draftHandoff = async (prompt) => { asked.push(prompt); return oldFails && asked.length === 1 ? undefined : '不合格的稿' }
    try {
      const o = office()
      await o.say('旧话')
      const before = at(-60_000)
      const old = [
        task(1, '蓝鲸已做完', '做完', before, { 交代于: before }), task(2, '蓝鲸已撤掉', '不做了', before, { 交代于: before }),
        task(3, '蓝鲸卡住说过了', '卡住', before, { 交代于: before }), task(4, '蓝鲸旧台账没记时间', '做完'),
        task(5, '青松等老板定', '做完', before, { 等老板定: '选哪个' }), task(6, '青松卡住没说', '卡住', before, { 未交代: true }),
        task(7, '青松被打断', '被打断', before)
      ]
      writeBook(o.dir, { ...readBook(o.dir), 活: old })
      await o.relay.newChat('研发')
      writeBook(o.dir, { ...readBook(o.dir), 活: [...old, task(8, '红茶新做完', '做完', at(1000), { 交代于: at(1000) })] })
      await talk(o)
      FakeBrain.mail = []
      await o.relay.switchBrain('研发', 'claude')
      await o.say('换了大脑再说')
      return asked
    } finally {
      delete (FakeBrain.prototype as Brain).draftHandoff
    }
  }
  const four = async (o: Office) => { for (const t of ['一', '二', '三', '四']) await o.say(t) }

  it.each([
    ['聊了四句', four, false], ['一句很长的', (o: Office) => o.say('很长的话'.repeat(600)), false], ['原来的大脑没写成，接手的来写', four, true]
  ] as const)('%s：新开之前了结的活不给它，还在手上的、之后做完的照给', async (_how, talk, oldFails) => {
    const asked = await draft(talk, oldFails)
    expect(asked.length).toBeGreaterThan(oldFails ? 1 : 0)
    for (const prompt of asked) {
      expect(prompt).not.toMatch(/蓝鲸|旧话/)
      for (const keep of ['青松等老板定', '青松卡住没说', '青松被打断', '红茶新做完']) expect(prompt).toContain(keep)
    }
    expect(heard()).not.toContain('蓝鲸')
  })

  it('没新开过对话的：照旧给最近做完的', async () => {
    const asked: string[] = []
    ;(FakeBrain.prototype as Brain).draftHandoff = async (prompt) => { asked.push(prompt); return undefined }
    try {
      const o = office()
      writeBook(o.dir, { ...readBook(o.dir), 活: [task(1, '蓝鲸已做完', '做完', at(-60_000), { 交代于: at(-60_000) })] })
      await four(o)
      await o.relay.switchBrain('研发', 'claude')
      expect(asked[0]).toContain('蓝鲸已做完')
    } finally {
      delete (FakeBrain.prototype as Brain).draftHandoff
    }
  })
})

it.each(['分段', '方法'])('以前答过一道编号叫「%s」的题：新开、重开、撤回再新开，第一句都发得出去', async (题号) => {
  const o = office()
  await o.say('起头')
  o.last().hold = true
  await o.relay.send('研发', '问我')
  o.last().event({ t: 'ask', key: 'k', ask: { 种类: '选择题', 问题: [{ id: 题号, 标题: '要分几段', 问题: '要分几段', 选项: ['二段', '三段'] }] } } as never)
  o.relay.answer('研发', o.relay.pendingCards('研发')[0]!, { 回答: { [题号]: '三段' } })
  o.last().finish('好')
  await o.idle()
  o.last().hold = false
  expect(o.log().some((e) => (e.内容 as { 回答?: Record<string, string> })?.回答?.[题号] === '三段')).toBe(true)
  await o.relay.newChat('研发')
  closeOffices()
  const again = office('codex', o.place)
  await again.relay.undoNewChat('研发')
  await again.relay.newChat('研发')
  FakeBrain.mail = []
  await again.say('从头聊')
  expect(FakeBrain.mail.map((m) => m.话)).toEqual(['从头聊'])
})
