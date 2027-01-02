import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { buildInstructions } from '../../src/main/brains/instructions'
import { listRoutines, Routines, type RoutineDeps } from '../../src/main/routines/scheduler'
import { latestSlot, parseRoutines } from '../../src/main/routines/parse'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// 0.8.2 第 3 件：例行任务。写法、最近一次该跑的时刻、到点发话、补跑、排队、停用、被打断。时钟、员工、大脑全是假的。

const at = (s: string) => new Date(s) // 本地时间（不带 Z）

describe('读例行任务.md', () => {
  it('R1 每天、每周几、每月几号，各种时间写法；标题、说明、普通句子跳过', () => {
    const rs = parseRoutines(
      [
        '# 例行任务',
        '这是说明，不是任务。',
        '- 每天 11:05 把 GitHub 日报发给我',
        '* 每周一 9:00 整理本周记忆',
        '- 每周日 9点30分 看看有没有新 PR',
        '- 每月 1 号 10:00 汇总上月',
        '- 每天 9点 早报',
        '- 每天 11：05 全角冒号',
        ''
      ].join('\n')
    )
    expect(rs.map((r) => r.问题)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined])
    expect(rs[0]).toMatchObject({ 时间: '每天 11:05', 事: '把 GitHub 日报发给我' })
    expect(rs[1]).toMatchObject({ 时间: '每周一 9:00', 事: '整理本周记忆' })
    expect(rs[2]).toMatchObject({ 时间: '每周日 9:30' })
    expect(rs[3]).toMatchObject({ 时间: '每月 1 号 10:00' })
    expect(rs[4]).toMatchObject({ 时间: '每天 9:00', 事: '早报' })
    expect(rs[5]).toMatchObject({ 时间: '每天 11:05' })
    expect(new Set(rs.map((r) => r.id)).size).toBe(6) // 每条的身份各不相同
  })

  it('R2 读不懂的：时间写错、没写要干什么、不认的说法；都带原因，不排程', () => {
    const rs = parseRoutines(['- 每天 25:00 做点事', '- 每天 9:00', '- 隔天 9:00 做点事', '- 每月 32 号 9:00 做点事'].join('\n'))
    expect(rs).toHaveLength(4)
    expect(rs.every((r) => r.问题 && !r.排程)).toBe(true)
    expect(rs[0]!.问题).toMatch(/时间/)
    expect(rs[1]!.问题).toMatch(/要干什么/)
    expect(rs[2]!.问题).toMatch(/每天|每周|每月/)
    expect(rs[3]!.问题).toMatch(/号/)
  })

  it('R3 同样的字指纹一样，改一个字就是新的一条', () => {
    const a = parseRoutines('- 每天 9:00 早报')[0]!
    const b = parseRoutines('-   每天 9:00 早报  ')[0]!
    const c = parseRoutines('- 每天 9:00 早报！')[0]!
    expect(a.id).toBe(b.id)
    expect(a.id).not.toBe(c.id)
  })

  it('R4 最近一次该跑的时刻：每天、每周、每月（31 号遇到小月跳过）', () => {
    const daily = parseRoutines('- 每天 11:05 x')[0]!
    expect(latestSlot(daily, at('2026-11-29T11:04:00'))).toEqual(at('2026-11-28T11:05:00'))
    expect(latestSlot(daily, at('2026-11-29T11:05:00'))).toEqual(at('2026-11-29T11:05:00'))
    const mon = parseRoutines('- 每周一 9:00 x')[0]!
    expect(latestSlot(mon, at('2026-11-29T12:00:00'))).toEqual(at('2026-11-23T09:00:00')) // 11-29 是周日
    const m31 = parseRoutines('- 每月 31 号 10:00 x')[0]!
    expect(latestSlot(m31, at('2026-12-01T08:00:00'))).toEqual(at('2026-10-31T10:00:00')) // 11 月没有 31 号
  })
})

// ── 调度 ─────────────────────────────────────────────────────────
function mk(opts: { text?: string; status?: () => string; waiting?: () => boolean; finished?: 'none' | 'done' | 'cut'; sendError?: string } = {}) {
  const place = tempPlace()
  const dir = writeEmployee(place.root, '甲', goodConfig())
  const file = path.join(dir, '例行任务.md')
  fs.writeFileSync(file, opts.text ?? '- 每天 11:05 把 GitHub 日报发给我\n')
  let clock = at('2026-11-28T10:00:00')
  const sent: Array<{ id: string; text: string; meta: { 事: string; 补跑?: boolean; 时刻: string } }> = []
  const marks: string[] = []
  const status = { v: '空闲' }
  const make = (): Routines => {
    const deps: RoutineDeps = {
      place,
      now: () => clock,
      employees: () => [{ id: '甲', dir }],
      status: () => (opts.status ? opts.status() : status.v),
      waiting: () => opts.waiting?.() ?? false,
      send: async (id, text, meta) => {
        if (opts.sendError) throw new Error(opts.sendError)
        sent.push({ id, text, meta })
      },
      mark: (_id, text) => marks.push(text),
      finished: () => opts.finished ?? 'done'
    }
    return new Routines(deps)
  }
  return { place, dir, file, sent, marks, status, make, setNow: (s: string) => (clock = at(s)) }
}

describe('到点发话', () => {
  it('S1 到点发一次，话是约定的那一句；再看一遍不重复；没到点不发', async () => {
    const t = mk()
    const r = t.make()
    r.start()
    await r.tick()
    t.setNow('2026-11-28T11:04:50')
    await r.tick()
    expect(t.sent).toHaveLength(0)
    t.setNow('2026-11-28T11:05:20')
    await r.tick()
    expect(t.sent).toMatchObject([{ id: '甲', text: '到点了：把 GitHub 日报发给我。这是例行任务，做完直接告诉老板结果', meta: { 事: '把 GitHub 日报发给我', 补跑: false } }])
    await r.tick()
    expect(t.sent).toHaveLength(1)
  })

  it('S2 Crewdeck 没开着错过好几次：下次打开只补一次，标补跑', async () => {
    const t = mk()
    let r = t.make()
    r.start()
    await r.tick() // 第一次看到
    t.setNow('2026-11-30T11:30:00') // 错过 11-28、11-29、11-30 三次
    r = t.make() // 重新打开
    r.start()
    await r.tick()
    expect(t.sent).toHaveLength(1)
    expect(t.sent[0]!.meta.补跑).toBe(true)
  })

  it('S3 第一次看到的条目不倒补以前的时刻（刚写进去的，今天 11:05 已经过了）', async () => {
    const t = mk()
    t.setNow('2026-11-28T14:00:00')
    const r = t.make()
    r.start()
    await r.tick()
    expect(t.sent).toHaveLength(0)
    t.setNow('2026-11-29T11:05:10')
    await r.tick()
    expect(t.sent).toHaveLength(1)
  })

  it('S4 停用的不跑也不倒补；重新打开后从现在算起', async () => {
    const t = mk()
    const r = t.make()
    r.start()
    await r.tick()
    const id = listRoutines(t.place, '甲', t.dir)[0]!.id
    r.setEnabled('甲', id, false)
    expect(listRoutines(t.place, '甲', t.dir)[0]!.开着).toBe(false)
    t.setNow('2026-11-28T11:05:30')
    await r.tick()
    expect(t.sent).toHaveLength(0)
    t.setNow('2026-11-28T12:00:00')
    r.setEnabled('甲', id, true)
    await r.tick()
    expect(t.sent).toHaveLength(0) // 不补 11:05
    t.setNow('2026-11-29T11:05:30')
    await r.tick()
    expect(t.sent).toHaveLength(1)
  })

  it('S5 到点它忙：排队，空了再发；同一条错过又到点不重复排；重启后队还在', async () => {
    const t = mk()
    let r = t.make()
    r.start()
    await r.tick()
    t.status.v = '在干活'
    t.setNow('2026-11-28T11:05:30')
    await r.tick()
    t.setNow('2026-11-29T11:05:30') // 它一直忙到第二天，同一条又到点
    await r.tick()
    expect(t.sent).toHaveLength(0)
    r = t.make() // 重启
    r.start()
    t.status.v = '空闲'
    await r.tick()
    expect(t.sent).toHaveLength(1) // 只发一次
  })

  it('S6 排着队时被停用、或从文件里删掉：撤出队列', async () => {
    const t = mk()
    const r = t.make()
    r.start()
    await r.tick()
    t.status.v = '等你确认'
    t.setNow('2026-11-28T11:05:30')
    await r.tick()
    fs.writeFileSync(t.file, '# 没有了\n')
    t.status.v = '空闲'
    await r.tick()
    expect(t.sent).toHaveLength(0)
  })

  it('S7 一票否决：员工上一句问了你、你还没回答：不发下一条例行任务，等你答了再发', async () => {
    let waiting = true
    const t = mk({ waiting: () => waiting })
    const r = t.make()
    r.start()
    await r.tick()
    t.setNow('2026-11-28T11:05:30')
    await r.tick()
    expect(t.sent).toHaveLength(0)
    waiting = false
    await r.tick()
    expect(t.sent).toHaveLength(1)
  })

  it('S8 一个员工几条同时到点：按文件里的先后，一条发出去、它忙起来后下一条等', async () => {
    const t = mk({ text: '- 每天 11:05 甲事\n- 每天 11:05 乙事\n' })
    const busyAfter = { n: 0 }
    const r = t.make()
    r.start()
    await r.tick()
    t.setNow('2026-11-28T11:05:30')
    await r.tick()
    expect(t.sent.map((s) => s.meta.事)).toEqual(['甲事']) // 发完它就忙了（真实里 send 会占住这一轮）
    void busyAfter
    t.status.v = '空闲'
    await r.tick()
    expect(t.sent.map((s) => s.meta.事)).toEqual(['甲事', '乙事'])
  })

  it('S9 发不出去：对话里记一笔没跑成和原因，这一次不重试', async () => {
    const t = mk({ sendError: '这个员工的设置有问题' })
    const r = t.make()
    r.start()
    await r.tick()
    t.setNow('2026-11-28T11:05:30')
    await r.tick()
    await r.tick()
    expect(t.marks.filter((m) => m.includes('没跑成'))).toHaveLength(1)
    expect(t.marks[0]).toContain('这个员工的设置有问题')
  })

  it('S10 Crewdeck 在它跑的当中被关掉：下次打开记一笔被打断、不自动重跑；跑完了才关的不记', async () => {
    for (const finished of ['cut', 'done'] as const) {
      const t = mk({ finished })
      let r = t.make()
      r.start()
      await r.tick()
      t.setNow('2026-11-28T11:05:30')
      await r.tick()
      expect(t.sent).toHaveLength(1)
      t.status.v = '空闲'
      r = t.make() // 关掉再打开
      t.setNow('2026-11-28T11:07:00')
      r.start()
      await r.tick()
      expect(t.sent).toHaveLength(1) // 不重跑
      expect(t.marks.some((m) => m.includes('没有自动重跑'))).toBe(finished === 'cut')
    }
  })

  it('S11 员工正在被删除时不发', async () => {
    const t = mk({ status: () => '删除中' })
    const r = t.make()
    r.start()
    await r.tick()
    t.setNow('2026-11-28T11:05:30')
    await r.tick()
    expect(t.sent).toHaveLength(0)
  })

  it('S12 资料要的清单：每条什么时候、干什么、开关、读不懂的原因', () => {
    const t = mk({ text: '- 每天 11:05 日报\n- 每天 99:00 坏的\n' })
    const l = listRoutines(t.place, '甲', t.dir)
    expect(l).toHaveLength(2)
    expect(l[0]).toMatchObject({ 时间: '每天 11:05', 事: '日报', 开着: true })
    expect(l[1]!.问题).toMatch(/时间/)
    expect(listRoutines(t.place, '甲', path.join(t.dir, '不存在'))).toEqual([])
  })
})

describe('员工说明里写了怎么记例行任务', () => {
  it('S13 说明里有例行任务一段，写明记在哪、怎么写、只准写这一份；新旧员工都一样（每次开会话都给）', () => {
    const text = buildInstructions({ 名字: '甲', 头衔: '', 我是谁: '我是甲', 文件夹: '/x/员工/甲', 工作目录: '/w', 方法: [], 记忆: [] })
    expect(text).toContain('例行任务.md')
    expect(text).toContain('每天 11:05')
    expect(text).toMatch(/只准.*例行任务\.md/)
    expect(text).toContain('先问')
  })
})

describe('审计划后补的', () => {
  it('U1 到点前几秒才写的任务、Crewdeck 刚好没扫到：照样算错过的，补跑一次', async () => {
    const t = mk()
    t.setNow('2026-11-28T11:05:40') // 第一次看到时已经过了 11:05
    // 文件是 11:04 写的（早于 11:05 这个时刻）
    fs.utimesSync(t.file, at('2026-11-28T11:04:00'), at('2026-11-28T11:04:00'))
    const r = t.make()
    r.start()
    await r.tick()
    expect(t.sent).toHaveLength(1)
  })

  it('U2 代码块里的示例行不算任务；读不出文件（是个文件夹）时不动队列', async () => {
    const rs = parseRoutines(['```', '- 每天 9:00 示例', '```', '- 每天 10:00 真的'].join('\n'))
    expect(rs.map((r) => r.事)).toEqual(['真的'])
    const t = mk()
    const r = t.make()
    r.start()
    await r.tick()
    t.status.v = '等你确认'
    t.setNow('2026-11-28T11:05:30')
    await r.tick() // 排进队
    fs.rmSync(t.file)
    fs.mkdirSync(t.file) // 暂时读不出
    t.status.v = '空闲'
    await r.tick()
    expect(t.sent).toHaveLength(0)
    fs.rmdirSync(t.file)
    fs.writeFileSync(t.file, '- 每天 11:05 把 GitHub 日报发给我\n')
    await r.tick()
    expect(t.sent).toHaveLength(1) // 队列还在
  })

  it('U3 一次发现几个时刻不同的：先到点的先发', async () => {
    const t = mk({ text: '- 每天 11:30 晚的\n- 每天 11:05 早的\n' })
    const r = t.make()
    r.start()
    await r.tick()
    t.setNow('2026-11-28T12:00:00')
    await r.tick()
    t.status.v = '空闲'
    await r.tick()
    expect(t.sent.map((s) => s.meta.事)).toEqual(['早的', '晚的'])
  })
})

describe('首审后补的', () => {
  it('V1 Crewdeck 关着的这段时间到点的，哪怕重开时只晚了几十秒也标补跑；一直开着的不标', async () => {
    const t = mk()
    let r = t.make()
    r.start()
    await r.tick()
    t.setNow('2026-11-28T11:04:00')
    await r.tick() // 一直开着
    r = t.make() // 关掉再打开
    t.setNow('2026-11-28T11:05:30') // 关着的时候过了 11:05，重开时只晚 30 秒
    r.start()
    await r.tick()
    expect(t.sent).toHaveLength(1)
    expect(t.sent[0]!.meta.补跑).toBe(true)
    const t2 = mk()
    const r2 = t2.make()
    r2.start()
    await r2.tick()
    t2.setNow('2026-11-28T11:04:40')
    await r2.tick()
    t2.setNow('2026-11-28T11:05:10')
    await r2.tick()
    expect(t2.sent[0]!.meta.补跑).toBe(false)
  })

  it('V2 发的时候你点了停用：停用的那条不会因为发完又被改回来；队里别的不丢', async () => {
    const t = mk({ text: '- 每天 11:05 甲事\n- 每天 11:05 乙事\n' })
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const deps = (t.make() as unknown as { d: RoutineDeps }).d
    deps.send = async (id, text, meta) => {
      await gate
      t.sent.push({ id, text, meta })
    }
    const r = new Routines(deps)
    r.start()
    await r.tick()
    t.setNow('2026-11-28T11:05:30')
    const p = r.tick() // 甲事在发（卡在登录检查）
    await new Promise((x) => setTimeout(x, 30))
    const list = listRoutines(t.place, '甲', t.dir)
    r.setEnabled('甲', list[1]!.id, false) // 你把乙事停用
    release()
    await p
    expect(listRoutines(t.place, '甲', t.dir).map((x) => x.开着)).toEqual([true, false])
    t.status.v = '空闲'
    await r.tick()
    expect(t.sent.map((s) => s.meta.事)).toEqual(['甲事']) // 停用的乙事没有发
  })

  it('V3 取出队头、话还没发出去时就被关掉：重开后放回队里再发；已发出去跑了一半的只记中断', async () => {
    const t = mk({ finished: 'none' })
    let r = t.make()
    r.start()
    await r.tick()
    t.setNow('2026-11-28T11:05:30')
    await r.tick()
    expect(t.sent).toHaveLength(1)
    r = t.make()
    t.setNow('2026-11-28T11:06:30')
    r.start() // finished 说对话里根本没有这一句：放回队里
    await r.tick()
    expect(t.sent).toHaveLength(2)
  })

  it.each([[1, 'none', 2], [2, 'none', 2], [1, 'done', 1], [2, 'done', 1]] as const)('V3 重开时第 %i 次读记录出错、上次那条是 %s：下一遍接着核对，没发的只补一次，发过的不重发', async (nth, finished, times) => {
    const t = mk({ finished })
    let r = t.make()
    r.start()
    await r.tick()
    t.setNow('2026-11-28T11:05:30')
    await r.tick()
    expect(t.sent).toHaveLength(1)
    const file = path.join(t.place.state, '例行任务状态.json')
    const real = fs.readFileSync
    let seen = 0
    const spy = vi.spyOn(fs, 'readFileSync').mockImplementation(((p: never, o: never) => {
      if (p === file && ++seen === nth) throw Object.assign(new Error('EIO'), { code: 'EIO' })
      return real(p, o)
    }) as never)
    r = t.make()
    t.setNow('2026-11-28T11:06:30')
    r.start()
    spy.mockRestore()
    t.status.v = '在干活' // 这会儿在忙：等空下来再核对，不当成跑完了
    await r.tick()
    t.status.v = '空闲'
    for (let i = 0; i < 3; i++) await r.tick()
    expect(t.sent).toHaveLength(times)
  })

  it('V4 状态文件里只有打过码的一份；资料里列的也打码', () => {
    const t = mk({ text: '- 每天 11:05 用 sk-abcdefghijklmnopqrstuvwxyz123456 去查\n' })
    expect(listRoutines(t.place, '甲', t.dir)[0]!.事).not.toContain('sk-abcdefghijklmnopqrstuvwxyz123456')
  })

  it('V5 正文以数字开头不被吃掉；注释、围栏（字符和长度对上才算结束）里的示例行不算', () => {
    const rs = parseRoutines(['- 每天 9点 30个文件整理一下', '<!--', '- 每天 8:00 注释里', '-->', '````', '```', '- 每天 7:00 围栏里', '```', '- 每天 6:00 还在围栏里', '````', '  - 每天 5:00 缩进的不算', '- 每天 9:00 真的'].join('\n'))
    expect(rs.map((r) => [r.时间, r.事])).toEqual([['每天 9:00', '30个文件整理一下'], ['每天 9:00', '真的']])
  })
})

describe('复查后补的', () => {
  it('W1 编号列表不算任务；「9点30」紧挨着写是 9:30，「9点 30个文件」里的 30 是正文', () => {
    const rs = parseRoutines(['1. 每天 10:00 示例列表', '- 每天 9点30 早报', '- 每天 9点 30个文件整理'].join('\n'))
    expect(rs.map((r) => [r.时间, r.事])).toEqual([['每天 9:30', '早报'], ['每天 9:00', '30个文件整理']])
  })

  it('W2 刚退出又马上打开（只隔十几秒）跨过到点：也标补跑；睡眠醒来（强制）同样', async () => {
    const t = mk()
    let r = t.make()
    r.start()
    t.setNow('2026-11-28T11:04:50')
    await r.tick()
    r = t.make()
    t.setNow('2026-11-28T11:05:10')
    r.start()
    await r.tick()
    expect(t.sent[0]!.meta.补跑).toBe(true)
    const t2 = mk()
    const r2 = t2.make()
    r2.start()
    t2.setNow('2026-11-28T11:04:50')
    await r2.tick()
    t2.setNow('2026-11-28T11:05:10')
    await r2.tick(true) // 睡眠刚醒来
    expect(t2.sent[0]!.meta.补跑).toBe(true)
  })

  it('W3 交接里例行任务自动发的话不算「老板早先说的」，署 Crewdeck 例行任务', async () => {
    const { appendEntry } = await import('../../src/main/conversation/log')
    const { buildHandoff } = await import('../../src/main/handoff/build')
    const t = mk()
    appendEntry(t.dir, '你', '老板亲口说的第一句')
    appendEntry(t.dir, '你', '到点了：日报。这是例行任务', undefined, { 例行任务: { 事: '日报' } })
    appendEntry(t.dir, '员工', '好')
    const text = buildHandoff({ dir: t.dir, 名字: '甲', 到: 'dsh', 原因: '换大脑' })
    expect(text).not.toContain('老板早先说的')
    expect(text).toContain('老板：老板亲口说的第一句')
    expect(text).not.toContain('老板：到点了：日报')
    expect(text).toContain('Crewdeck 例行任务（到点自动发的，不是老板说的）：到点了：日报')
  })
})

describe('体检后补的', () => {
  it('X1 「11点 05分」「9点30」「9点半」都认；点后面隔了空格没写分的数字是正文', () => {
    const rs = parseRoutines(['- 每天 11点 05分 发日报', '- 每天 9点30 早报', '- 每天 9点半 喝水', '- 每天 9点 30个文件'].join('\n'))
    expect(rs.map((r) => [r.时间, r.事])).toEqual([['每天 11:05', '发日报'], ['每天 9:30', '早报'], ['每天 9:30', '喝水'], ['每天 9:00', '30个文件']])
  })

  it('X2 侧栏那一句：自动发的例行任务不署「你：」', async () => {
    const { appendEntry } = await import('../../src/main/conversation/log')
    const { list } = await import('../../src/main/service')
    const t = mk()
    appendEntry(t.dir, '你', '到点了：日报。这是例行任务', undefined, { 例行任务: { 事: '日报' } })
    expect(list(t.place)[0]!.最后?.一句).toBe('例行任务：到点了：日报。这是例行任务')
  })
})

it('离线时例行任务到点只入队，复网后按时刻各发一次', async () => {
  const { connectivity } = await import('../../src/main/connectivity')
  const { vi } = await import('vitest')
  const t = mk({ text: '- 每天 11:06 乙事\n- 每天 11:05 甲事\n' })
  const r = t.make()
  r.start()
  await r.tick()
  const blocked = vi.spyOn(connectivity, 'blocked', 'get').mockReturnValue(true)
  try {
    t.setNow('2026-11-28T11:06:10')
    await r.tick()
    expect(t.sent).toHaveLength(0)
    expect(r.pending('甲')).toBe(true)
    blocked.mockReturnValue(false)
    await r.tick()
    await r.tick()
    await r.tick()
    expect(t.sent.map(x => x.meta.事)).toEqual(['甲事', '乙事'])
  } finally { blocked.mockRestore() }
})

describe('资料删除例行任务', () => {
  it('D9 不认识日期时给出定稿里的短原因，不连写两次读不懂', () => {
    expect(parseRoutines('- 周末找时间整理一下笔记')[0]!.问题).toBe('看不出是每天、每周还是每月')
  })

  it('D7 同指纹只去掉第一条，跳过注释、代码块，混合换行、尾空白和末行不变', () => {
    const line = '- 每天 9:00 早报'
    const head = '# 标题  \r\n<!--\n' + line + '\n-->\r\n~~~\n' + line + '\n~~~\r\n'
    const tail = '\n说明  \r\n* 每天  9:00 早报  '
    const t = mk({ text: head + line + '\r\n' + tail })
    const id = parseRoutines(line)[0]!.id
    const r = t.make()
    r.setEnabled('甲', id, false)
    expect(r.remove('甲', id)).toMatchObject({ deleted: true, list: [{ id, 开着: false }] })
    expect(fs.readFileSync(t.file, 'utf8')).toBe(head + tail)
    expect(r.remove('甲', id)).toEqual({ deleted: true, list: [] })
    expect(fs.readFileSync(t.file, 'utf8')).toBe(head + '\n说明  \r\n')
    expect(fs.readFileSync(path.join(t.place.state, '例行任务状态.json'), 'utf8')).not.toContain(id)
  })

  it('D6 员工改了原行或删了文件，返回新列表，不能删同位置的新任务', () => {
    const t = mk()
    const id = listRoutines(t.place, '甲', t.dir)[0]!.id
    const r = t.make()
    fs.writeFileSync(t.file, '- 每天 8:00 新任务')
    expect(r.remove('甲', id)).toMatchObject({ deleted: false, list: [{ 事: '新任务' }] })
    expect(fs.readFileSync(t.file, 'utf8')).toBe('- 每天 8:00 新任务')
    fs.unlinkSync(t.file)
    expect(r.remove('甲', id)).toEqual({ deleted: false, list: [] })
    expect(fs.existsSync(t.file)).toBe(false)
  })

  it('D5 文件只读、链接均不改原件，状态不丢', () => {
    const t = mk()
    const id = listRoutines(t.place, '甲', t.dir)[0]!.id
    const r = t.make()
    r.setEnabled('甲', id, false)
    const original = fs.readFileSync(t.file)
    fs.chmodSync(t.file, 0o444)
    expect(() => r.remove('甲', id)).toThrow(/只读/)
    expect(fs.readFileSync(t.file)).toEqual(original)
    expect(listRoutines(t.place, '甲', t.dir)[0]!.开着).toBe(false)
    fs.renameSync(t.file, t.file + '.old')
    fs.symlinkSync(t.file + '.old', t.file)
    expect(() => r.remove('甲', id)).toThrow(/链接/)
    expect(fs.lstatSync(t.file).isSymbolicLink()).toBe(true)
    expect(fs.readFileSync(t.file)).toEqual(original)
  })

  it('D5 例行任务.md 改名中断，原件、停用状态不变，不留临时文件', () => {
    const t = mk()
    const id = listRoutines(t.place, '甲', t.dir)[0]!.id
    const r = t.make()
    r.setEnabled('甲', id, false)
    const original = fs.readFileSync(t.file)
    const rename = fs.renameSync
    const mock = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (path.basename(String(to)) === '例行任务.md') throw new Error('无法改名')
      rename(from, to)
    })
    try {
      expect(() => r.remove('甲', id)).toThrow('无法改名')
    } finally {
      mock.mockRestore()
    }
    expect(fs.readFileSync(t.file)).toEqual(original)
    expect(listRoutines(t.place, '甲', t.dir)[0]!.开着).toBe(false)
    expect([t.dir, t.place.state].flatMap(dir => fs.readdirSync(dir)).filter(f => f.endsWith('.tmp'))).toEqual([])
  })

  it('D7 删除停用任务时两次改名之间中断，重开后不再列出也不补跑', async () => {
    const t = mk({ text: '- 每天 11:05 发日报\n' })
    const id = listRoutines(t.place, '甲', t.dir)[0]!.id
    const r = t.make()
    r.setEnabled('甲', id, false)
    await r.tick()
    const written = at('2026-11-28T10:00:00')
    fs.utimesSync(t.file, written, written) // 旧行若还在，重开时已错过发日报的时刻
    const state = path.join(t.place.state, '例行任务状态.json')
    const before = fs.readFileSync(state, 'utf8')
    const interrupted = new Error('模拟进程中断')
    const rename = fs.renameSync
    let committed = false
    const mock = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (committed) throw interrupted // 第二次改名和任何回退都来不及写盘
      rename(from, to)
      committed = true
    })
    try {
      r.remove('甲', id)
    } catch (err) {
      if (err !== interrupted) throw err
    } finally {
      mock.mockRestore()
    }
    const restarted = t.make()
    restarted.start()
    expect.soft(listRoutines(t.place, '甲', t.dir)).toEqual([])
    expect.soft(fs.readFileSync(state, 'utf8')).toBe(before)
    t.setNow('2026-11-29T15:00:00')
    await restarted.tick()
    expect(t.sent).toEqual([])
  })

  it('D7 例行任务状态.json 改名失败只记日志，删除成功且列表保留其他任务', () => {
    const keep = '- 每天 12:00 整理\n'
    const t = mk({ text: '- 每天 11:05 发日报\n' + keep })
    const [item, other] = listRoutines(t.place, '甲', t.dir)
    const r = t.make()
    r.setEnabled('甲', item!.id, false)
    const state = path.join(t.place.state, '例行任务状态.json')
    const rename = fs.renameSync
    const mock = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (path.basename(String(to)) === '例行任务状态.json') throw new Error('状态无法改名')
      rename(from, to)
    })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(r.remove('甲', item!.id)).toEqual({ deleted: true, list: [other] })
      expect(log).toHaveBeenCalledWith(expect.stringContaining('状态无法改名'))
    } finally {
      mock.mockRestore()
      log.mockRestore()
    }
    expect(fs.readFileSync(t.file, 'utf8')).toBe(keep)
    expect(fs.readFileSync(state, 'utf8')).toContain(item!.id)
    expect([t.dir, t.place.state].flatMap(dir => fs.readdirSync(dir)).filter(f => f.endsWith('.tmp'))).toEqual([])
  })

  it('D7 删除排队、发送中的任务，旧发送返回不能写回残留，重启后不补跑', async () => {
    const t = mk({ text: '- 每天 11:05 早报\n- 每天 11:05 整理\n- 每天 11:05 保留\n' })
    const [a, b, c] = listRoutines(t.place, '甲', t.dir)
    const r = t.make()
    r.setEnabled('甲', c!.id, false)
    await r.tick()
    t.setNow('2026-11-28T11:05:01')
    const sending = r.tick()
    expect(t.sent).toHaveLength(1)
    expect(r.pending('甲')).toBe(true)
    r.remove('甲', b!.id)
    expect(r.pending('甲')).toBe(false)
    r.remove('甲', a!.id)
    await sending
    const state = fs.readFileSync(path.join(t.place.state, '例行任务状态.json'), 'utf8')
    expect(state).not.toContain(a!.id)
    expect(state).not.toContain(b!.id)
    expect(state).toContain(c!.id)
    const restarted = t.make()
    restarted.start()
    t.setNow('2026-11-29T11:06:00')
    await restarted.tick()
    expect(t.sent).toHaveLength(1)
  })
})
