import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DraftWatch,
  bossText,
  deskHasWriter,
  draftIdentity,
  draftSignature,
  readDraftWatch,
  reminderText,
  type DraftWatchDeps
} from '../../src/main/employees/draft-watch'
import { hire, listDrafts, plainProblems, scanDrafts } from '../../src/main/employees/drafts'
import { REPO, tempPlace } from './helpers'

// 0.9.18：#57 草稿没过检查不出「入职」卡；先让总管自己改，连改 3 次还不过才用大白话告诉老板。

const BLANK = path.join(REPO, 'templates', '空白员工')

function draft(place: { root: string }, folder: string, over: Record<string, unknown> = {}) {
  const dir = path.join(place.root, '总管的桌面', '草稿', folder)
  fs.cpSync(BLANK, dir, { recursive: true })
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, '员工.json'), 'utf8'))
  fs.writeFileSync(
    path.join(dir, '员工.json'),
    JSON.stringify({ ...cfg, 名字: folder, 头衔: '每周整理笔记', 主脑: 'codex', 工作目录: '{根}/笔记员的桌面', ...over }, null, 2)
  )
  fs.writeFileSync(path.join(dir, '我是谁.md'), '我是笔记员，每周帮老板整理笔记。')
  return dir
}

interface WatchOpts {
  chief?: string
  status?: string
  waiting?: boolean
  deskBusy?: boolean
  turn?: { started: boolean; ended: boolean; stopped: boolean; error?: string }
  scan?: () => { 草稿: ReturnType<typeof scanDrafts>['草稿']; 读不出?: string }
}

function setup(over: WatchOpts = {}, place = tempPlace()) {
  const calls = { remind: [] as string[], remindNotes: [] as string[], note: [] as string[] }
  let now = new Date('2026-12-07T10:00:00Z')
  const deps: DraftWatchDeps = {
    place,
    chiefId: () => ('chief' in over ? over.chief : '总管'),
    status: () => over.status ?? '空闲',
    waiting: () => over.waiting ?? false,
    deskBusy: () => over.deskBusy ?? false,
    scan: over.scan ?? (() => scanDrafts(place, BLANK)),
    remind: async (_id, text, note) => {
      calls.remind.push(text)
      if (note) calls.remindNotes.push(note)
    },
    note: (_id, text) => {
      calls.note.push(text)
    },
    turnSince: () => over.turn ?? { started: true, ended: true, stopped: false },
    now: () => now,
    pid: 111
  }
  const watch = new DraftWatch(deps)
  return {
    place,
    calls,
    watch,
    deps,
    make: (change: Partial<DraftWatchDeps> = {}) => new DraftWatch({ ...deps, ...change }),
    setNow: (at: Date) => {
      now = at
    }
  }
}

describe('0.9.18 草稿没过检查：大白话和桌面守卫', () => {
  it('把常见检查问题翻成一句大白话；同类只留一句；没见过的原样截短', () => {
    expect(plainProblems(['「要装的软件」要写成 [{"名字": "Shipwright", "在哪": "~/.claude/skills/shipwright"}]（位置要以 / 或 ~/ 开头）'])).toBe(
      '要装的软件清单没写对（每项要有名字和安装路径）'
    )
    expect(plainProblems(['工作目录「/no/such」不存在：先建好这个文件夹，或者写成 {根}/… 让 Crewdeck 自动建'])).toBe('干活用的文件夹还没建')
    expect(plainProblems(['已经有一个文件夹叫「甲」的员工了（大小写不同也算）：换个文件夹名', '名字「甲」和已有的员工重了：换个名字'])).toBe('名字和已有的员工重了')
    expect(plainProblems(['草稿里有链接（方法/x.md），为安全起见不收：换成真的文件'])).toBe('草稿里有链接')
    expect(plainProblems(['记忆里有东西（记忆/20261128-老板喜欢短句.md）：新员工的记忆要是空的'])).toBe('新员工的旧记忆没清空')
    const long = '这是一条检查员没见过的很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长的检查问题'
    const got = plainProblems([long])
    expect(got.endsWith('…')).toBe(true)
    expect(got.length).toBeLessThan(long.length)
  })

  it('总管桌面上有后台活在写（没写目录、在桌面/草稿里、交代提到草稿）就不出卡不返修；别的项目不挡', () => {
    const root = '/数据'
    const desk = path.join(root, '总管的桌面')
    expect(deskHasWriter([], desk, root)).toBe(false)
    expect(deskHasWriter([{ 标题: '起草员工', 交代: '建一份草稿' }], desk, root)).toBe(true)
    expect(deskHasWriter([{ 标题: '写字', 交代: '写点东西', 目录: '{根}/总管的桌面/别的活' }], desk, root)).toBe(true)
    expect(deskHasWriter([{ 标题: '修 bug', 交代: '改代码', 目录: '{根}/projects/x' }], desk, root)).toBe(false)
    expect(deskHasWriter([{ 标题: '修 bug', 交代: '修的时候顺手把草稿改了', 目录: '{根}/projects/x' }], desk, root)).toBe(true)
    expect(deskHasWriter([{ 标题: '全盘活', 交代: '整理', 目录: '{根}' }], desk, root)).toBe(true)
    expect(deskHasWriter([{ 标题: '写字', 交代: '写点东西' }], undefined, root)).toBe(false)
    // 只读的活不挡；别的项目的「发布公告草稿」也不挡；接着说里点了总管桌面/草稿的才挡
    expect(deskHasWriter([{ 标题: '查看', 交代: '看文件', 方式: '只读' }], desk, root)).toBe(false)
    expect(deskHasWriter([{ 标题: '公告', 交代: '输出项目发布公告草稿', 目录: '{根}/projects/x' }], desk, root)).toBe(false)
    expect(deskHasWriter([{ 标题: '补一段', 交代: '整理资料', 待续: '把总管的桌面/草稿里的培训员工补一段方法', 目录: '{根}/projects/x' }], desk, root)).toBe(true)
    // 资料项目里的帮手被明确指回来「给笔记员的入职草稿补上使用说明」：带上草稿名字才算桌面在写
    expect(deskHasWriter([{ 标题: '补说明', 交代: '给笔记员的入职草稿补上使用说明', 目录: '{根}/projects/x' }], desk, root, ['笔记员'])).toBe(true)
    expect(deskHasWriter([{ 标题: '补说明', 交代: '给笔记员的入职草稿补上使用说明', 目录: '{根}/projects/x' }], desk, root)).toBe(false)
    // 只是给同一位员工写邮件草稿：不挡入职卡
    expect(deskHasWriter([{ 标题: '欢迎邮件', 交代: '给笔记员的欢迎邮件草稿', 目录: '{根}/projects/x' }], desk, root, ['笔记员'])).toBe(false)
    // 指向同一张桌子的目录别名也认
    const place = tempPlace()
    const real = path.join(place.root, '总管的桌面')
    fs.mkdirSync(real, { recursive: true })
    const alias = path.join(place.root, '桌面别名')
    fs.symlinkSync(real, alias)
    expect(deskHasWriter([{ 标题: '写字', 交代: '写点东西', 目录: alias }], real, place.root)).toBe(true)
  })

  it('提醒和告诉老板的话都带草稿名和大白话；不露原始 JSON 细节', () => {
    const place = tempPlace()
    draft(place, '笔记员', { 工作目录: path.join(place.root, '不在') })
    const d = listDrafts(place, BLANK)[0]!
    expect(reminderText([d])).toContain('【Crewdeck 自动检查】')
    expect(reminderText([d])).toContain('工作目录')
    expect(bossText(d, 'attempts')).toContain('总管改了 3 次')
    expect(bossText(d, 'attempts')).toContain('干活用的文件夹还没建')
    expect(bossText(d, 'unsafe')).toContain('不敢自动让总管改')
    expect(bossText(d, 'thirdparty')).toContain('第三方模型')
  })
})

describe('0.9.18 草稿没过检查：半截模板', () => {
  it('后台刚拷来、还没改过的空白模板算问题：不出卡、不能入职', () => {
    const place = tempPlace()
    const dir = path.join(place.root, '总管的桌面', '草稿', '新员工')
    fs.cpSync(BLANK, dir, { recursive: true })
    const d = listDrafts(place, BLANK)[0]!
    expect(d.问题.join('；')).toContain('还是空白模板')
    expect(() => hire(place, '新员工', d.凭据, BLANK)).toThrow(/空白模板/)
  })
})

describe('0.9.18 草稿没过检查：返修状态', () => {
  it('总管空闲、草稿没过：交回总管改一次，提醒里带原文问题，记成返修中', async () => {
    const { place, calls, watch } = setup()
    draft(place, '笔记员', { 工作目录: path.join(place.root, '不在') })
    await watch.check()
    expect(calls.remind).toHaveLength(1)
    expect(calls.remind[0]).toContain('工作目录')
    expect(calls.remind[0]).toContain('只改草稿文件夹里的副本')
    expect(calls.remindNotes.join('')).toContain('Crewdeck 检查草稿')
    const st = readDraftWatch(place)
    const rec = Object.values(st)[0]!
    expect(rec).toMatchObject({ 阶段: '返修中', 改了: 0, 停: false, 进程: 111 })
  })

  it('总管在干活、等你回答、有排队消息、没有总管、桌面有人在写：都不提醒', async () => {
    const cases: WatchOpts[] = [
      { status: '在干活' },
      { status: '等你确认' },
      { waiting: true },
      { deskBusy: true },
      { chief: undefined }
    ]
    for (const over of cases) {
      const { place, calls, watch } = setup(over)
      draft(place, '笔记员', { 工作目录: path.join(place.root, '不在') })
      await watch.check()
      expect(calls.remind, JSON.stringify(over)).toHaveLength(0)
      expect(calls.note, JSON.stringify(over)).toHaveLength(0)
    }
  })

  it('总管真改一次但还没过：算一次，接着提醒；连改 3 次还不过：落一句大白话后停手', async () => {
    const { place, calls, watch } = setup()
    const dir = draft(place, '笔记员', { 工作目录: path.join(place.root, '不在') })
    await watch.check()
    expect(calls.remind).toHaveLength(1)
    for (let i = 1; i <= 3; i++) {
      fs.appendFileSync(path.join(dir, '我是谁.md'), `\n第 ${i} 次改`)
      await watch.check()
      const rec = Object.values(readDraftWatch(place))[0]!
      expect(rec.改了, `第 ${i} 次`).toBe(i)
      if (i < 3) expect(calls.remind).toHaveLength(i + 1)
    }
    expect(calls.remind).toHaveLength(3) // 第三次改完不再发第四次提醒
    expect(calls.note.join('\n')).toContain('总管改了 3 次')
    expect(calls.note.join('\n')).toContain('干活用的文件夹还没建')
    await watch.check()
    expect(calls.remind).toHaveLength(3)
    expect(calls.note.filter((n) => n.includes('总管改了 3 次'))).toHaveLength(1)
  })

  it('总管一轮结束没改动：不马上再叫，落一句「没改成功」；老板自己停下的不追着说', async () => {
    const a = setup()
    draft(a.place, '笔记员', { 工作目录: path.join(a.place.root, '不在') })
    await a.watch.check()
    await a.watch.check()
    expect(a.calls.remind).toHaveLength(1)
    expect(a.calls.note.join('\n')).toContain('这一轮没改成功')
    expect(readDraftWatch(a.place)).toMatchObject({})
    // 停手后不再提醒
    await a.watch.check()
    expect(a.calls.remind).toHaveLength(1)

    const b = setup({ turn: { started: true, ended: true, stopped: true } })
    draft(b.place, '笔记员', { 工作目录: path.join(b.place.root, '不在') })
    await b.watch.check()
    await b.watch.check()
    expect(b.calls.remind).toHaveLength(1)
    expect(b.calls.note.join('\n')).not.toContain('没改成功')
    await b.watch.check()
    expect(b.calls.note.join('\n')).not.toContain('没改成功')
  })

  it('总管改过草稿后被老板按停：不再自动叫，也不把这一下算成一次改动', async () => {
    const { place, calls, watch, make } = setup()
    const dir = draft(place, '笔记员', { 工作目录: path.join(place.root, '不在') })
    await watch.check()
    expect(calls.remind).toHaveLength(1)
    fs.appendFileSync(path.join(dir, '我是谁.md'), '\n停之前改了一句\n')
    const next = make({ turnSince: () => ({ started: true, ended: true, stopped: true }) })
    await next.check()
    expect(calls.remind).toHaveLength(1) // 不再自动叫
    expect(Object.values(readDraftWatch(place))[0]).toMatchObject({ 改了: 0, 停: true })
    expect(calls.note.filter((n) => n.includes('没改成功'))).toHaveLength(0)
    await next.check()
    expect(calls.remind).toHaveLength(1)
  })

  it('提醒送不出去：退避 60 秒再试，连 3 次送不出去才说实际原因；第三方模型本地拦住', async () => {
    const place = tempPlace()
    draft(place, '笔记员', { 工作目录: path.join(place.root, '不在') })
    const calls = { remind: 0, note: [] as string[], errors: [] as string[] }
    let now = new Date('2026-12-07T10:00:00Z')
    let fail = '大脑没登录'
    const watch = new DraftWatch({
      place,
      chiefId: () => '总管',
      status: () => '空闲',
      waiting: () => false,
      deskBusy: () => false,
      scan: () => scanDrafts(place, BLANK),
      remind: async () => {
        calls.remind++
        throw new Error(fail)
      },
      note: (_id, text) => {
        calls.note.push(text)
      },
      turnSince: () => ({ started: true, ended: true, stopped: false }),
      now: () => now,
      pid: 111
    })
    await watch.check()
    expect(calls.remind).toBe(1)
    let rec = Object.values(readDraftWatch(place))[0]!
    expect(rec).toMatchObject({ 阶段: '空闲', 发不出: 1 })
    expect(rec.下次).toBeDefined()
    await watch.check() // 还在退避里
    expect(calls.remind).toBe(1)
    now = new Date('2026-12-07T10:01:01Z')
    await watch.check()
    expect(calls.remind).toBe(2)
    now = new Date('2026-12-07T10:02:02Z')
    await watch.check()
    expect(calls.remind).toBe(3)
    now = new Date('2026-12-07T10:03:03Z')
    await watch.check()
    expect(calls.remind).toBe(3)
    expect(calls.note.join('\n')).toContain('3 次都没送到')
    expect(calls.note.join('\n')).toContain('大脑没登录')

    // 第三方模型：第一次就本地停下，只落一句原因
    const p2 = tempPlace()
    draft(p2, '笔记员', { 工作目录: path.join(p2.root, '不在') })
    const c2 = { remind: 0, note: [] as string[] }
    fail = '总管现在用的是第三方模型，草稿内容不自动发过去'
    const w2 = new DraftWatch({
      place: p2,
      chiefId: () => '总管',
      status: () => '空闲',
      waiting: () => false,
      deskBusy: () => false,
      scan: () => scanDrafts(p2, BLANK),
      remind: async () => {
        c2.remind++
        throw new Error(fail)
      },
      note: (_id, text) => {
        c2.note.push(text)
      },
      turnSince: () => ({ started: true, ended: true, stopped: false }),
      now: () => now,
      pid: 111
    })
    await w2.check()
    expect(c2.remind).toBe(1)
    await w2.check()
    expect(c2.remind).toBe(1)
    expect(c2.note.join('\n')).toContain('第三方模型')
    expect(Object.values(readDraftWatch(p2))[0]).toMatchObject({ 停: true, 原因: 'thirdparty' })

    // DeepSeek Harness 可能接了第三方供应商：同样本地拦住
    const p3 = tempPlace()
    draft(p3, '笔记员', { 工作目录: path.join(p3.root, '不在') })
    const c3 = { remind: 0, note: [] as string[] }
    const w3 = new DraftWatch({
      place: p3,
      chiefId: () => '总管',
      status: () => '空闲',
      waiting: () => false,
      deskBusy: () => false,
      scan: () => scanDrafts(p3, BLANK),
      remind: async () => {
        c3.remind++
        throw new Error('总管现在用的是 DeepSeek Harness（可能接了第三方供应商），草稿内容不自动发过去')
      },
      note: (_id, text) => {
        c3.note.push(text)
      },
      turnSince: () => ({ started: true, ended: true, stopped: false }),
      now: () => now,
      pid: 111
    })
    await w3.check()
    await w3.check()
    expect(c3.remind).toBe(1)
    expect(c3.note.join('\n')).toContain('DeepSeek Harness')
    expect(Object.values(readDraftWatch(p3))[0]).toMatchObject({ 停: true, 原因: 'thirdparty' })
  })

  it('草稿有链接/硬链接/读不出来：不自动返修，直接让老板重做一份干净的', async () => {
    const { place, calls, watch } = setup()
    const dir = draft(place, '笔记员')
    fs.symlinkSync('/etc/hosts', path.join(dir, '方法', '别处.md'))
    await watch.check()
    expect(calls.remind).toHaveLength(0)
    expect(calls.note.join('\n')).toContain('有链接或读不出来的东西')
    expect(calls.note.join('\n')).toContain('重做一份干净的')
    expect(Object.values(readDraftWatch(place))[0]).toMatchObject({ 停: true, 原因: 'unsafe' })
  })

  it('员工.json 只是写坏了（少个引号/多个逗号）：能自动返修，不当链接那类停手', async () => {
    const place = tempPlace()
    const dir = draft(place, '笔记员')
    fs.writeFileSync(path.join(dir, '员工.json'), '{"格式": 1,}')
    const { calls, watch } = setup({}, place)
    await watch.check()
    expect(calls.remind).toHaveLength(1)
    expect(calls.remind[0]).toContain('员工.json 读不出来')
    expect(Object.values(readDraftWatch(place))[0]).toMatchObject({ 停: false, 阶段: '返修中' })
    expect(calls.note.join('\n')).not.toContain('重做一份干净的')
  })

  it('发出去后大脑报断网/登录失败：退避 60 秒再试，不算改了草稿', async () => {
    const { place, calls, watch, make, setNow } = setup()
    draft(place, '笔记员', { 工作目录: path.join(place.root, '不在') })
    await watch.check()
    expect(calls.remind).toHaveLength(1)
    const next = make({ turnSince: () => ({ started: true, ended: true, stopped: false, error: 'API connection error' }), remind: async (_id, text) => { calls.remind.push(text) } })
    await next.check()
    const rec = Object.values(readDraftWatch(place))[0]!
    expect(rec).toMatchObject({ 阶段: '空闲', 发不出: 1, 改了: 0, 停: false })
    expect(rec.下次).toBeDefined()
    expect(calls.remind).toHaveLength(1) // 退避里不再立刻叫
    // 退避到了：再试一次；连续 3 次送不出去就告诉老板实际原因
    setNow(new Date('2026-12-07T10:01:01Z'))
    await next.check() // 退避到了：再叫一次
    expect(calls.remind).toHaveLength(2)
    await next.check() // 这一轮又断网：发不出 2
    setNow(new Date('2026-12-07T10:02:02Z'))
    await next.check() // 再叫一次
    expect(calls.remind).toHaveLength(3)
    await next.check() // 第三次也断网：停手
    expect(calls.remind).toHaveLength(3)
    setNow(new Date('2026-12-07T10:03:03Z'))
    await next.check()
    expect(calls.note.join('\n')).toContain('3 次都没送到')
    expect(calls.note.join('\n')).toContain('API connection error')
  })

  it('第三次修改写完才断网：这次修改照算，不算成发送失败再叫第四轮', async () => {
    const { place, calls, watch, make, setNow } = setup()
    const dir = draft(place, '笔记员', { 工作目录: path.join(place.root, '不在') })
    const base = new Date('2026-12-07T10:00:00Z')
    await watch.check() // 第 1 轮提醒
    const errTurn = () => ({ started: true, ended: true, stopped: false, error: 'API connection error' })
    for (let i = 1; i <= 3; i++) {
      if (i > 1) {
        // 上一轮写完才断，退避 60 秒后才叫下一轮
        setNow(new Date(base.getTime() + (i - 1) * 61 * 1000))
        await make({ turnSince: () => ({ started: false, ended: false, stopped: false }) }).check()
        expect(calls.remind).toHaveLength(i)
      }
      fs.appendFileSync(path.join(dir, '我是谁.md'), `\n第 ${i} 次写\n`)
      await make({ turnSince: errTurn }).check()
      expect(Object.values(readDraftWatch(place))[0]!.改了, `第 ${i} 次`).toBe(i)
    }
    expect(calls.remind).toHaveLength(3) // 没有第四轮
    expect(calls.note.join('\n')).toContain('总管改了 3 次')
  })

  it('Codex 写完文件后自己退出（带着「退出了」）：照算这次改动，不跳过去重来', async () => {
    const { place, calls, watch, make } = setup()
    const dir = draft(place, '笔记员', { 工作目录: path.join(place.root, '不在') })
    await watch.check()
    fs.appendFileSync(path.join(dir, '我是谁.md'), '\n走后已经写进去的一句\n')
    const next = make({ turnSince: () => ({ started: true, ended: true, stopped: false, error: 'Codex退出了，这一轮被打断了，没有自动接着做' }), remind: async (_id, text) => { calls.remind.push(text) } })
    await next.check()
    expect(Object.values(readDraftWatch(place))[0]).toMatchObject({ 改了: 1 })
    expect(calls.remind).toHaveLength(2) // 接着叫下一轮（还没到 3 次）
  })

  it('重启时那一轮是启动流程补的「被打断」：不当成跑完停手，重新提醒', async () => {
    const { place, calls, watch, make } = setup()
    draft(place, '笔记员', { 工作目录: path.join(place.root, '不在') })
    await watch.check()
    expect(calls.remind).toHaveLength(1)
    const more: string[] = []
    const next = make({ pid: 222, turnSince: () => ({ started: true, ended: true, stopped: false, error: '这一轮被打断了，没有自动接着做' }), remind: async (_id, text) => { more.push(text) } })
    await next.check()
    expect(more).toHaveLength(1) // 重新提醒，不是停手
    expect(calls.note.join('\n')).not.toContain('没改成功')
    expect(Object.values(readDraftWatch(place))[0]).toMatchObject({ 改了: 0, 停: false, 进程: 222 })
  })

  it('草稿改好、入职、删掉：记录清掉；同名新建从零算；扫描读不出时记录保留', async () => {
    const { place, calls, watch, make } = setup()
    const dir = draft(place, '笔记员', { 工作目录: path.join(place.root, '不在') })
    await watch.check()
    expect(Object.keys(readDraftWatch(place))).toHaveLength(1)
    fs.appendFileSync(path.join(dir, '我是谁.md'), '\n改一次\n')
    await watch.check()
    expect(Object.values(readDraftWatch(place))[0]!.改了).toBe(1)
    // 改好：工作目录换成 {根}/…（Crewdeck 会自动建）
    const cfg = JSON.parse(fs.readFileSync(path.join(dir, '员工.json'), 'utf8'))
    fs.writeFileSync(path.join(dir, '员工.json'), JSON.stringify({ ...cfg, 工作目录: '{根}/笔记员的桌面' }, null, 2))
    await watch.check()
    expect(readDraftWatch(place)).toEqual({})

    // 读不出来时保留记录
    await watch.check()
    draft(place, '笔记员', { 工作目录: path.join(place.root, '不在') })
    await watch.check()
    const before = readDraftWatch(place)
    expect(Object.keys(before)).toHaveLength(1)
    await make({ scan: () => ({ 草稿: [], 读不出: 'EACCES' }) }).check()
    expect(readDraftWatch(place)).toEqual(before)
  })

  it('文件夹改名（同一块盘）：次数接着算；同名删掉重建：从零算', async () => {
    const { place, calls, watch } = setup()
    const dir = draft(place, '笔记员', { 工作目录: path.join(place.root, '不在') })
    await watch.check()
    fs.appendFileSync(path.join(dir, '我是谁.md'), '\n第 1 次\n')
    await watch.check()
    fs.appendFileSync(path.join(dir, '我是谁.md'), '\n第 2 次\n')
    await watch.check()
    expect(Object.values(readDraftWatch(place))[0]!.改了).toBe(2)
    const oldId = draftIdentity(place, listDrafts(place, BLANK)[0]!)
    const next = path.join(place.root, '总管的桌面', '草稿', '笔记员二号')
    fs.renameSync(dir, next)
    expect(draftIdentity(place, listDrafts(place, BLANK)[0]!)).toBe(oldId) // 改名身份不变
    await watch.check()
    expect(Object.values(readDraftWatch(place))[0]).toMatchObject({ 改了: 3, 停: true, 原因: 'attempts' })
    expect(calls.note.join('\n')).toContain('总管改了 3 次')

    // 同名删掉重建：新的文件夹身份，从零算
    fs.rmSync(next, { recursive: true })
    const fresh = draft(place, '笔记员二号', { 工作目录: path.join(place.root, '不在') })
    await watch.check()
    expect(Object.values(readDraftWatch(place))[0]).toMatchObject({ 改了: 0, 停: false, 阶段: '返修中' })
    expect(fresh).toBeTruthy()
  })

  it('重启时：提醒还没跑过就重新提醒；已经跑完一轮的先把结果结算掉，不跳过改动', async () => {
    const a = setup()
    draft(a.place, '笔记员', { 工作目录: path.join(a.place.root, '不在') })
    await a.watch.check()
    expect(a.calls.remind).toHaveLength(1)
    const more: string[] = []
    const next = a.make({ pid: 222, turnSince: () => ({ started: false, ended: false, stopped: false }), remind: async (_id, text) => { more.push(text) } })
    await next.check()
    expect(more).toHaveLength(1) // 没跑过：重新提醒
    expect(Object.values(readDraftWatch(a.place))[0]).toMatchObject({ 改了: 0, 阶段: '返修中', 进程: 222 })

    // 重启前那一轮已经跑完、草稿也真改了：结算成一次，不把它当没发过跳过（#57 复查意见 5）
    const b = setup()
    const dir = draft(b.place, '笔记员', { 工作目录: path.join(b.place.root, '不在') })
    await b.watch.check()
    fs.appendFileSync(path.join(dir, '我是谁.md'), '\n重启前改过\n')
    const moreB: string[] = []
    const again = b.make({ pid: 333, turnSince: () => ({ started: true, ended: true, stopped: false }), remind: async (_id, text) => { moreB.push(text) } })
    await again.check()
    expect(moreB).toHaveLength(1) // 改了一次还不过：接着提醒
    expect(Object.values(readDraftWatch(b.place))[0]).toMatchObject({ 改了: 1, 阶段: '返修中', 进程: 333 })
  })

  it('两份坏草稿分别提醒、分别封顶', async () => {
    const { place, calls, watch } = setup()
    draft(place, '笔记员甲', { 工作目录: path.join(place.root, '不在甲') })
    draft(place, '笔记员乙', { 工作目录: path.join(place.root, '不在乙') })
    await watch.check()
    expect(calls.remind).toHaveLength(1)
    expect(calls.remind[0]).toContain('笔记员甲')
    expect(calls.remind[0]).toContain('笔记员乙')
    expect(Object.keys(readDraftWatch(place))).toHaveLength(2)
    // 只改好甲
    const dirA = path.join(place.root, '总管的桌面', '草稿', '笔记员甲')
    const cfg = JSON.parse(fs.readFileSync(path.join(dirA, '员工.json'), 'utf8'))
    fs.writeFileSync(path.join(dirA, '员工.json'), JSON.stringify({ ...cfg, 工作目录: '{根}/甲' }, null, 2))
    const dirB = path.join(place.root, '总管的桌面', '草稿', '笔记员乙')
    fs.appendFileSync(path.join(dirB, '我是谁.md'), '\n第 1 次\n')
    await watch.check()
    const st = readDraftWatch(place)
    expect(Object.keys(st)).toHaveLength(1)
    expect(Object.values(st)[0]!.改了).toBe(1)
    expect(calls.remind.at(-1)).not.toContain('笔记员甲')
  })
})
