import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { tempPlace, tempRoot, writeEmployee } from './helpers'
import type { Place } from '../../src/main/paths'
import { employeeIdentity } from '../../src/main/brains/current'
import { beijingDay, buildDayFile, settingsFile, selfCheckFile } from '../../src/main/usage/day'
import { emptyState } from '../../src/main/usage/day'
import { contribute } from '../../src/main/usage/day'
import type { DayBrain, DayEmployee, DayFile, DaySession, Four, Leaf } from '../../src/main/usage/types'
import { 员工区文案, 右文案, 收短分身, 整月右文案, 时刻, 占比, 占比文案, 还能往前, 格式化用量 } from '../../src/shared/usage'
import { readDay, readEmployee, readRange, readStart, readUsagePage } from '../../src/main/usage/view'
import { rosterOf } from '../../src/main/usage/roster'

// #42 用量页：主进程只读日文件，窗口只照这份数据画。数字口径照 cd-usage-stats 统计逻辑第 3 节（四项相加，含缓存读）。

const DAY = 24 * 60 * 60 * 1000
const NOW = new Date('2026-12-02T08:00:00+08:00')
const END = '2026-12-02'

const four = (n: number): Four => ({ 输入: n, 缓存读: 0, 缓存写: 0, 输出: 0 })
const spread = (输入: number, 缓存读: number): Four => ({ 输入, 缓存读, 缓存写: 0, 输出: 0 })
const zero = (): Four => four(0)

function dayAdd(day: string, n: number): string {
  return beijingDay(Date.parse(`${day}T00:00:00+08:00`) + n * DAY)
}

function writeDay(place: Place, day: string, over: Partial<DayFile> = {}): DayFile {
  const dir = path.join(place.state, '用量', '日')
  fs.mkdirSync(dir, { recursive: true })
  const file: DayFile = {
    日期: day,
    时区: 'Asia/Shanghai',
    算法版本: 1,
    状态: '完整',
    更新时间: '2026-12-02T07:00:00.000Z',
    员工: {},
    总计: zero(),
    会话小计: [],
    另起命令行: { 认下: 0, 没认出: 0 },
    迟到记录: [],
    ...over
  }
  fs.writeFileSync(path.join(dir, `${day}.json`), JSON.stringify(file))
  return file
}

function writeStart(place: Place, iso: string): void {
  fs.mkdirSync(path.join(place.state, '用量'), { recursive: true })
  fs.writeFileSync(settingsFile(place), JSON.stringify({ 起算时刻: iso, 时区: 'Asia/Shanghai', 算法版本: 1 }))
}

function empOf(名字: string, 合计: Four, 大脑: Record<string, DayBrain> = {}): DayEmployee {
  return { 名字, 大脑, 合计 }
}

function brainOf(合计: Four, 模型: Record<string, Record<string, Leaf>> = {}): DayBrain {
  return { 模型, 合计 }
}

function sess(会话号: string, 来路: DaySession['来路'], 层级: number, 总量: number): DaySession {
  return {
    会话号,
    员工: '甲',
    员工身份: 'id-甲',
    名字: '甲',
    大脑: 'claude',
    来路,
    层级,
    ...four(总量),
    总量,
    不含缓存读: 总量,
    最后看到: '2026-12-02T07:00:00.000Z'
  }
}

function snapshot(root: string): Map<string, { text: string; mtimeMs: number }> {
  const out = new Map<string, { text: string; mtimeMs: number }>()
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.isFile()) out.set(p, { text: fs.readFileSync(p, 'utf8'), mtimeMs: fs.statSync(p).mtimeMs })
    }
  }
  walk(root)
  return out
}

function sameSnapshot(a: Map<string, { text: string; mtimeMs: number }>, b: Map<string, { text: string; mtimeMs: number }>): void {
  expect([...b.keys()].sort()).toEqual([...a.keys()].sort())
  for (const [k, v] of a) expect(b.get(k), k).toEqual(v)
}

describe('用量页读数据', () => {
  it('U1 范围：起算日前的日文件不显示也不算进合计；30 个点、日期顺序、没统计到/没用量/未定稿都给对', () => {
    const place = tempPlace()
    const start = dayAdd(END, -20) // 2026-11-12
    writeStart(place, '2026-11-12T14:30:00+08:00')
    for (let i = 0; i < 20; i++) {
      const day = dayAdd(start, i)
      const n = (i + 1) * 1_000_000
      if (i === 3) writeDay(place, day, { 状态: '没统计到', 总计: zero(), 员工: { 甲: empOf('甲', zero()) } })
      else if (i === 5) writeDay(place, day, { 状态: '当天没有用量', 总计: zero(), 员工: {} })
      else writeDay(place, day, { 总计: four(n), 员工: { 甲: empOf('甲', four(n)) } })
    }
    // 起算日前一天手写的 22.7M：界面不显示，也不算进合计
    writeDay(place, dayAdd(start, -1), { 总计: four(22_700_000), 员工: { 甲: empOf('甲', four(22_700_000)) } })
    // 今天：未定稿，缓存读算进总量
    writeDay(place, END, { 状态: '未定稿', 更新时间: '2026-12-02T07:05:00.000Z', 总计: spread(1_000_000, 21_700_000), 员工: { 甲: empOf('甲', spread(1_000_000, 21_700_000)) } })

    const startInfo = readStart(place)
    expect(startInfo).toEqual({ 起算时刻: '2026-11-12T14:30:00+08:00', 起算日: start })

    const points = readRange(place, END, NOW)
    expect(points).toHaveLength(30)
    expect(points[0]!.日期).toBe('2026-11-03')
    expect(points[29]!.日期).toBe(END)
    expect(points.slice(0, 9).every((p) => p.种类 === '起算前' && p.总量 === null)).toBe(true)
    expect(points[9]!.日期).toBe(start)
    expect(points[9]!.种类).toBe('有量')
    expect(points[12]!.日期).toBe(dayAdd(start, 3))
    expect(points[12]!.种类).toBe('没统计到')
    expect(points[12]!.总量).toBeNull()
    expect(points[14]!.日期).toBe(dayAdd(start, 5))
    expect(points[14]!.种类).toBe('没用量')
    expect(points[14]!.总量).toBe(0)
    expect(points[29]!.种类).toBe('有量')
    expect(points[29]!.状态).toBe('未定稿')
    expect(points[29]!.总量).toBe(22_700_000)

    // 合计只算起算后真有数字的天，缓存读算在里面
    expect(points.reduce((a, p) => a + (p.总量 ?? 0), 0)).toBe(222_700_000)
    expect(points[8]!.总量).toBeNull()
  })

  it('U2 某天：员工按量降序、大脑合计算对、占比文案对；总计 0 时不出行', () => {
    const place = tempPlace()
    writeStart(place, `${dayAdd(END, -30)}T00:00:00+08:00`)
    writeDay(place, END, {
      总计: four(100_000_000),
      员工: {
        'id-a': empOf('甲', four(45_000_000), { claude: brainOf(four(45_000_000), { fable: { 主对话: four(45_000_000) } }) }),
        'id-b': empOf('乙', four(9_000_000), { codex: brainOf(four(9_000_000), { gpt: { 主对话: four(9_000_000) } }) }),
        'id-c': empOf('丙', four(500_000), { dsh: brainOf(four(500_000), { flash: { 主对话: four(500_000) } }) }),
        'id-d': empOf('丁', four(45_500_000), { claude: brainOf(four(45_500_000), { opus: { 主对话: four(45_500_000) } }) })
      }
    })
    const day = readDay(place, END, NOW)
    expect(day.种类).toBe('有量')
    expect(day.总量).toBe(100_000_000)
    expect(day.员工.map((x) => x.身份)).toEqual(['id-d', 'id-a', 'id-b', 'id-c'])
    expect(day.员工.map((x) => x.总量)).toEqual([45_500_000, 45_000_000, 9_000_000, 500_000])
    expect(day.大脑.map((x) => x.大脑)).toEqual(['claude', 'codex', 'dsh'])
    expect(day.大脑.map((x) => x.总量)).toEqual([90_500_000, 9_000_000, 500_000])

    expect(占比(45_000_000, 100_000_000)).toBe(45)
    expect(占比文案(45_000_000, 100_000_000)).toBe('45%')
    expect(占比文案(9_000_000, 100_000_000)).toBe('9%')
    expect(占比文案(500_000, 100_000_000)).toBe('<1%')
    expect(占比(1, 0)).toBeNull()

    writeDay(place, dayAdd(END, -1), { 状态: '当天没有用量', 总计: zero(), 员工: {} })
    const none = readDay(place, dayAdd(END, -1), NOW)
    expect(none.种类).toBe('没用量')
    expect(none.总量).toBe(0)
    expect(none.员工).toEqual([])
    expect(none.大脑).toEqual([])
  })

  it('U3 某员工 30 天：同名不同身份不混；没量的日子补 0', () => {
    const place = tempPlace()
    writeStart(place, `${dayAdd(END, -29)}T00:00:00+08:00`)
    for (let i = 0; i < 30; i++) {
      const day = dayAdd(END, i - 29)
      const a = (i + 1) * 1_000_000
      const 员工: Record<string, DayEmployee> = {
        'id-乙': empOf('同名', four(3_000_000)),
        ...(i === 10 ? {} : { 'id-甲': empOf('同名', four(a)) })
      }
      writeDay(place, day, { 总计: four(i === 10 ? 3_000_000 : a + 3_000_000), 员工 })
    }
    const one = readEmployee(place, 'id-甲', END, NOW)
    expect(one.每天).toHaveLength(30)
    expect(one.每天[0]).toBe(1_000_000)
    expect(one.每天[10]).toBe(0)
    expect(one.每天[29]).toBe(30_000_000)
    const two = readEmployee(place, 'id-乙', END, NOW)
    expect(two.每天.every((n) => n === 3_000_000)).toBe(true)
    expect(one.身份).toBe('id-甲')
    expect(two.身份).toBe('id-乙')
  })

  it('U4 来路：子代理靠层级 >= 2 认；四项会话数和总量对，相加等于员工当天总量', () => {
    const place = tempPlace()
    const total = 15_000_000
    writeDay(place, END, {
      总计: four(total),
      员工: { 'id-甲': empOf('甲', four(total)) },
      会话小计: [
        sess('s1', '主对话', 1, 1_000_000),
        sess('s2', '后台帮手', 1, 2_000_000),
        sess('s3', '主对话', 2, 3_000_000),
        sess('s4', '后台帮手', 2, 4_000_000),
        sess('s5', '另起命令行', 1, 5_000_000)
      ]
    })
    const one = readEmployee(place, 'id-甲', END, NOW, END)
    expect(one.来路.map((x) => x.名)).toEqual(['主对话', '后台帮手', '子代理', '另起命令行'])
    expect(one.来路.map((x) => x.会话数)).toEqual([1, 1, 2, 1])
    expect(one.来路.map((x) => x.总量)).toEqual([1_000_000, 2_000_000, 7_000_000, 5_000_000])
    expect(one.来路.reduce((a, x) => a + x.总量, 0)).toBe(total)
  })

  it('U5 大脑·模型：同一模型跨来路合并、不同脑分开、排序对，相加等于员工合计', () => {
    const place = tempPlace()
    const claude = four(7_000_000)
    const codex = four(5_000_000)
    writeDay(place, END, {
      总计: four(12_000_000),
      员工: {
        'id-甲': empOf('甲', four(12_000_000), {
          claude: brainOf(claude, { fable: { 主对话: four(4_000_000), 后台帮手: four(2_000_000) }, opus: { 主对话: four(1_000_000) } }),
          codex: brainOf(codex, { gpt: { 主对话: four(3_000_000), 子代理: four(2_000_000) } })
        })
      }
    })
    const one = readEmployee(place, 'id-甲', END, NOW, END)
    expect(one.大脑模型.map((x) => [x.名字, x.模型, x.总量])).toEqual([
      ['Claude Code', 'fable', 6_000_000],
      ['Codex', 'gpt', 5_000_000],
      ['Claude Code', 'opus', 1_000_000]
    ])
    expect(one.大脑模型.reduce((a, x) => a + x.总量, 0)).toBe(12_000_000)
  })

  it('U6 状态：六种情况的种类、总量、右文案、员工区文案；‹ 的禁用条件；时刻换北京时间', () => {
    const place = tempPlace()
    const start = dayAdd(END, -7) // 2026-11-25
    writeStart(place, `${start}T00:00:00+08:00`)
    writeDay(place, dayAdd(END, -8), { 总计: four(5_000_000) }) // 起算前，文件在也不显示数字
    writeDay(place, dayAdd(END, -6), { 状态: '当天没有用量', 总计: zero() })
    writeDay(place, dayAdd(END, -5), { 状态: '完整', 总计: four(3_000_000) })
    writeDay(place, dayAdd(END, -4), { 状态: '未定稿', 更新时间: '2026-11-28T07:05:00.000Z', 总计: four(5_000_000) })

    const points = readRange(place, END, NOW)
    const byDay = new Map(points.map((p) => [p.日期, p]))
    expect(byDay.get(dayAdd(END, -8))!.种类).toBe('起算前')
    expect(byDay.get(dayAdd(END, -8))!.总量).toBeNull()
    expect(byDay.get(dayAdd(END, -7))!.种类).toBe('没统计到')
    expect(byDay.get(dayAdd(END, -7))!.总量).toBeNull()
    expect(byDay.get(dayAdd(END, -6))!.种类).toBe('没用量')
    expect(byDay.get(dayAdd(END, -6))!.总量).toBe(0)
    expect(byDay.get(dayAdd(END, -5))!.种类).toBe('有量')
    expect(byDay.get(dayAdd(END, -4))!.种类).toBe('有量')
    expect(byDay.get(END)!.种类).toBe('还没统计')
    expect(byDay.get(END)!.总量).toBeNull()

    expect(右文案('起算前')).toBe('还没开始统计')
    expect(右文案('没统计到')).toBe('没统计到')
    expect(右文案('没用量', '完整')).toBe('已存档')
    expect(右文案('有量', '完整')).toBe('已存档')
    expect(右文案('有量', '未定稿', '2026-11-28T07:05:00.000Z')).toBe('15:05 更新')
    expect(右文案('还没统计')).toBe('还没统计')
    expect(时刻('2026-11-28T07:05:00.000Z')).toBe('15:05')
    expect(时刻('坏时间')).toBe('')

    expect(员工区文案('起算前')).toBe('起算之前没统计')
    expect(员工区文案('没统计到')).toBe('这天没统计到')
    expect(员工区文案('没用量')).toBe('这天员工没干活')
    expect(员工区文案('还没统计')).toBe('今天还没统计到')
    expect(员工区文案('有量')).toBe('')

    expect(还能往前(dayAdd(END, -8), start)).toBe(false)
    expect(还能往前(start, start)).toBe(false)
    expect(还能往前(dayAdd(start, 1), start)).toBe(true)
    expect(还能往前(dayAdd(start, 1), undefined)).toBe(false)
  })

  it('U7 坏数据：日文件/设置/自检坏了都不抛错；读之前读之后一个字节不变（含名册）', () => {
    const place = tempPlace()
    const root = tempRoot()
    place.root = root
    fs.mkdirSync(path.join(place.state, '用量', '日'), { recursive: true })
    fs.writeFileSync(settingsFile(place), '{ 坏了')
    fs.writeFileSync(path.join(place.state, '用量', '日', `${END}.json`), '{ 也坏了')
    const dir = writeEmployee(root, '甲', { 格式: 1, 名字: '甲', 头衔: '试试', 主脑: 'codex', 能换成: ['dsh'], 工作目录: '{根}/项目' }, '我是甲。')
    fs.mkdirSync(place.state, { recursive: true })
    fs.writeFileSync(path.join(place.state, '头像.json'), JSON.stringify({ [fs.realpathSync(root)]: { 甲: { 色: 2, 形: 3 } } }))
    fs.writeFileSync(path.join(place.state, '员工顺序.json'), JSON.stringify({ [fs.realpathSync(root)]: ['甲'] }))
    const before = snapshot(root)
    const beforeState = snapshot(place.state)

    expect(() => readStart(place)).not.toThrow()
    expect(readStart(place)).toBeUndefined()
    const points = readRange(place, END, NOW)
    expect(points[29]!.种类).toBe('还没统计')
    expect(() => readDay(place, END, NOW)).not.toThrow()
    expect(readDay(place, END, NOW).种类).toBe('还没统计')
    expect(() => readEmployee(place, 'id-甲', END, NOW)).not.toThrow()
    expect(readEmployee(place, 'id-甲', END, NOW).每天.every((n) => n === 0)).toBe(true)

    const roster = rosterOf(place)
    expect(roster.读不出).toBe(false)
    expect(roster.名单).toEqual([{ 身份: employeeIdentity(dir), 名字: '甲', 外形: { 色: 2, 形: 3 } }])
    const page = readUsagePage(place, {}, { now: NOW, 名册: roster })
    expect(page.自检.扫过吗).toBe(false)
    expect(page.名册).toEqual(roster)
    expect(() => readUsagePage(place, { 展开员工: 'id-甲' }, { now: NOW, 名册: roster })).not.toThrow()

    sameSnapshot(before, snapshot(root))
    sameSnapshot(beforeState, snapshot(place.state))
  })

  it('U8 边界：30 天跨月、跨年；北京时间 00:00 前后归哪天；格式化用量；未来按今天算', () => {
    const place = tempPlace()
    const points = readRange(place, END, NOW)
    expect(points[0]!.日期).toBe('2026-11-03')
    expect(points[29]!.日期).toBe('2026-12-02')

    const newYear = readRange(place, '2026-01-03', new Date('2026-01-03T08:00:00+08:00'))
    expect(newYear[0]!.日期).toBe('2025-12-05')
    expect(newYear[29]!.日期).toBe('2026-01-03')

    expect(readRange(place, '2027-01-01', NOW)[29]!.日期).toBe(END)
    expect(beijingDay('2025-12-31T16:00:00Z')).toBe('2026-01-01')
    expect(beijingDay('2025-12-31T15:59:59Z')).toBe('2025-12-31')

    expect(格式化用量(0)).toBe('0')
    expect(格式化用量(99_999)).toBe('<0.1M')
    expect(格式化用量(100_000)).toBe('0.1M')
    expect(格式化用量(999_999)).toBe('1.0M')
    expect(格式化用量(22_700_000)).toBe('22.7M')
    expect(格式化用量(1_000_000_000)).toBe('1.00B')
  })

  it('U9 混：起算日前就算有日文件也不显示；今天文件不在时范围末照样是今天', () => {
    const place = tempPlace()
    const start = dayAdd(END, -12)
    writeStart(place, `${start}T00:00:00+08:00`)
    writeDay(place, dayAdd(start, -1), { 总计: four(22_700_000), 员工: { 甲: empOf('甲', four(22_700_000)) } })
    // 今天没有日文件
    const page = readUsagePage(place, {}, { now: NOW, 名册: { 读不出: true, 名单: [] } })
    expect(page.范围).toHaveLength(30)
    expect(page.范围[29]!.日期).toBe(END)
    expect(page.选中天.日期).toBe(END)
    expect(page.选中天.种类).toBe('还没统计')
    expect(page.选中天.总量).toBeNull()
    const pre = page.范围.find((p) => p.日期 === dayAdd(start, -1))!
    expect(pre.种类).toBe('起算前')
    expect(pre.总量).toBeNull()
    expect(page.范围.reduce((a, p) => a + (p.总量 ?? 0), 0)).toBe(0)
  })

  it('U1 附带：用 buildDayFile() 造一份，和统计代码写出来的格式对得上', () => {
    const place = tempPlace()
    const state = emptyState()
    contribute(state, { 员工: '甲', 员工身份: 'id-甲', 名字: '甲', 大脑: 'codex', 会话号: 's1', 来路: '主对话' }, END, 'gpt', spread(1_000_000, 21_700_000))
    const file = buildDayFile(state, END, '2026-12-02T07:00:00.000Z')
    const dir = path.join(place.state, '用量', '日')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, `${END}.json`), JSON.stringify(file))
    const day = readDay(place, END, NOW)
    expect(day.种类).toBe('有量')
    expect(day.总量).toBe(22_700_000)
    expect(day.员工).toEqual([{ 身份: 'id-甲', 名字: '甲', 总量: 22_700_000 }])
  })

  it('U7 附带：自检读不到给空；有警告时只数最近 24 小时', () => {
    const place = tempPlace()
    const now = new Date('2026-12-02T12:00:00+08:00')
    fs.mkdirSync(path.join(place.state, '用量'), { recursive: true })
    fs.writeFileSync(
      selfCheckFile(place),
      JSON.stringify({
        版本: 1,
        更新时间: '2026-12-02T04:00:00.000Z',
        看进程: { 最近毫秒: 12, 累计次数: 3, 超时次数: 0 },
        扫库: { 最近毫秒: 800, 最近峰值字节: 42 * 1024 * 1024, 累计次数: 5, 超峰值次数: 0 },
        警告: [
          { 时间: '2026-11-29T07:00:00.000Z', 事: '老警告' },
          { 时间: '2026-12-02T03:00:00.000Z', 事: '新警告一' },
          { 时间: '2026-12-02T03:30:00.000Z', 事: '新警告二' }
        ]
      })
    )
    const page = readUsagePage(place, {}, { now, 名册: { 读不出: true, 名单: [] } })
    expect(page.自检.扫过吗).toBe(true)
    expect(page.自检.最近一次毫秒).toBe(800)
    expect(page.自检.最近一次峰值字节).toBe(42 * 1024 * 1024)
    expect(page.自检.最近24小时警告数).toBe(2)
    expect(page.自检.最近一条警告时间).toBe('2026-12-02T03:30:00.000Z')
  })
})

describe('用量页按月看', () => {
  const page = (place: Place, q: Parameters<typeof readUsagePage>[1], now = NOW) => readUsagePage(place, q, { now })

  it('整月：从 1 号排到月底，没到的日子空着；合计、大脑、谁用的都是每天加起来，没统计到的不算', () => {
    const place = tempPlace()
    writeStart(place, '2026-11-03T14:30:00+08:00')
    const person = (n: number, brain: string, model: string) => empOf(brain, four(n), { [brain]: brainOf(four(n), { [model]: { 主对话: four(n) } }) })
    writeDay(place, '2026-11-02', { 总计: four(99_000_000), 员工: { a: person(99_000_000, 'claude', 'opus') } })
    writeDay(place, '2026-11-03', { 总计: four(3_000_000), 员工: { a: person(3_000_000, 'claude', 'opus') } })
    writeDay(place, '2026-11-10', { 总计: four(9_000_000), 员工: { a: person(2_000_000, 'codex', 'gpt'), b: person(7_000_000, 'codex', 'gpt') } })
    writeDay(place, '2026-11-11', { 状态: '没统计到', 总计: four(50_000_000), 员工: { a: person(50_000_000, 'claude', 'opus') } })
    writeDay(place, '2026-12-01', { 总计: four(1_000_000), 员工: { b: person(1_000_000, 'codex', 'gpt') } })
    writeDay(place, END, { 状态: '未定稿', 总计: four(4_000_000), 员工: { a: person(4_000_000, 'claude', 'opus') } })

    const now = page(place, { 按月: true })
    expect(now.月份).toBe('2026-12')
    expect(now.整月).toBe(true)
    expect(now.范围).toHaveLength(31)
    expect([now.范围[0]!.日期, now.范围[30]!.日期]).toEqual(['2026-12-01', '2026-12-31'])
    expect(now.范围.slice(2).every((p) => p.种类 === '还没到' && p.总量 === null)).toBe(true)
    expect(now.选中天.总量).toBe(5_000_000)
    expect(now.选中天.员工.map((e) => [e.身份, e.总量])).toEqual([['a', 4_000_000], ['b', 1_000_000]])

    const last = page(place, { 按月: true, 月份: '2026-11' })
    expect(last.范围).toHaveLength(30)
    expect(last.范围[1]!.种类).toBe('起算前')
    expect(last.选中天.总量).toBe(12_000_000)
    expect(last.选中天.总量).toBe(last.范围.reduce((n, p) => n + (p.总量 ?? 0), 0))
    expect(last.选中天.大脑.map((b) => [b.大脑, b.总量])).toEqual([['codex', 9_000_000], ['claude', 3_000_000]])
    expect(last.选中天.员工.map((e) => [e.身份, e.总量])).toEqual([['b', 7_000_000], ['a', 5_000_000]])
    // 点开也一样：起算前、没统计到的那天小柱子是 0，每天加起来就是他那一行
    const bars = page(place, { 按月: true, 月份: '2026-11', 展开员工: 'a' }).展开!.每天
    expect([bars[1], bars[2], bars[9], bars[10]]).toEqual([0, 3_000_000, 2_000_000, 0])
    expect(bars.reduce((n, x) => n + x, 0)).toBe(5_000_000)

    // 点了某一天：图还是整个月，下面只算那天；点还没到的日子照旧看整月
    const day = page(place, { 按月: true, 月份: '2026-11', 选中日: '2026-11-10' })
    expect(day.整月).toBeUndefined()
    expect(day.范围).toHaveLength(30)
    expect(day.选中天.日期).toBe('2026-11-10')
    expect(day.选中天.总量).toBe(9_000_000)
    expect(page(place, { 按月: true, 选中日: '2026-12-20' }).整月).toBe(true)
  })

  it('月份只在开始统计那个月到这个月之间；看不懂的、没有起算日的按这个月算；闰年、跨年、北京时间零点', () => {
    const place = tempPlace()
    expect(page(place, { 按月: true, 月份: '2026-10' }).月份).toBe('2026-12')
    writeStart(place, '2026-11-03T14:30:00+08:00')
    expect(page(place, { 按月: true, 月份: '2026-08' }).月份).toBe('2026-11')
    expect(page(place, { 按月: true, 月份: '2027-03' }).月份).toBe('2026-12')
    expect(page(place, { 按月: true, 月份: '2026-13' }).月份).toBe('2026-12')
    expect(page(place, { 按月: true }, new Date('2026-12-31T15:59:59Z')).月份).toBe('2026-12')
    expect(page(place, { 按月: true }, new Date('2026-12-31T16:00:00Z')).月份).toBe('2027-01')
    expect(page(place, { 按月: true, 月份: '2028-02' }, new Date('2028-03-05T08:00:00+08:00')).范围).toHaveLength(29)
    // 不按月时照旧是 30 天
    const plain = page(place, {})
    expect(plain.月份).toBeUndefined()
    expect(plain.整月).toBeUndefined()
    expect(plain.范围).toHaveLength(30)
  })

  it('点开员工：小柱子是这个月每天；整月的同一段对话跨几天只算一段，来路和模型都是整月相加', () => {
    const place = tempPlace()
    writeStart(place, '2026-11-01T00:00:00+08:00')
    const jia = (n: number, models: Record<string, number>) =>
      empOf('甲', four(n), { claude: brainOf(four(n), Object.fromEntries(Object.entries(models).map(([m, v]) => [m, { 主对话: four(v) }]))) })
    writeDay(place, '2026-11-12', { 总计: four(5_000_000), 员工: { 'id-甲': jia(5_000_000, { opus: 5_000_000 }) }, 会话小计: [sess('s1', '主对话', 1, 3_000_000), sess('s2', '后台帮手', 1, 2_000_000)] })
    writeDay(place, '2026-11-14', { 总计: four(7_000_000), 员工: { 'id-甲': jia(7_000_000, { opus: 1_000_000, fable: 6_000_000 }) }, 会话小计: [sess('s1', '主对话', 1, 6_000_000), sess('s3', '后台帮手', 2, 1_000_000)] })

    const open = page(place, { 按月: true, 月份: '2026-11', 展开员工: 'id-甲' }).展开!
    expect(open.每天).toHaveLength(30)
    expect([open.每天[10], open.每天[11], open.每天[13]]).toEqual([0, 5_000_000, 7_000_000])
    expect(open.来路.map((r) => [r.名, r.会话数, r.总量])).toEqual([['主对话', 1, 9_000_000], ['后台帮手', 1, 2_000_000], ['子代理', 1, 1_000_000]])
    expect(open.大脑模型.map((m) => [m.模型, m.总量])).toEqual([['fable', 6_000_000], ['opus', 6_000_000]])

    const day = page(place, { 按月: true, 月份: '2026-11', 选中日: '2026-11-12', 展开员工: 'id-甲' }).展开!
    expect(day.每天).toEqual(open.每天)
    expect(day.来路.map((r) => [r.名, r.总量])).toEqual([['主对话', 3_000_000], ['后台帮手', 2_000_000]])
  })

  it('整月那句话：过去的月写已存档；这个月写今天几点更新；有几天没统计到先说', () => {
    const place = tempPlace()
    writeStart(place, '2026-11-29T00:00:00+08:00')
    writeDay(place, '2026-11-29', { 总计: four(1_000_000) })
    writeDay(place, '2026-12-01', { 状态: '当天没有用量' })
    const say = (q: Parameters<typeof readUsagePage>[1]) => { const p = page(place, q); return 整月右文案(p.范围, p.今天) }
    expect(say({ 按月: true, 月份: '2026-11' })).toBe('有 1 天没统计到 · 已存档')
    expect(say({ 按月: true })).toBe('今天还没统计')
    expect(page(place, { 按月: true }).选中天.种类).toBe('没用量')
    writeDay(place, END, { 状态: '未定稿', 更新时间: '2026-12-02T07:05:00.000Z', 总计: four(1_000_000) })
    expect(say({ 按月: true })).toBe('15:05 更新')
    writeDay(place, END, { 状态: '没统计到' })
    expect(say({ 按月: true })).toBe('有 1 天没统计到')
    expect(员工区文案('没用量', true)).toBe('这个月员工没干活')
    expect(员工区文案('没统计到', true)).toBe('这个月没统计到')
  })

  it('整月的分身太多时：本人照列，分身只列前 5 个，剩下的合成一行，加起来不变', () => {
    const clones = (n: number) => Array.from({ length: n }, (_, i) => ({ 身份: `c${i}`, 名字: `甲 · ${i + 2}`, 总量: (i + 1) * 10 }))
    const sum = (list: Array<{ 总量: number }>) => list.reduce((n, m) => n + m.总量, 0)
    for (const own of [0, 999]) {
      const me = { 身份: 'me', 名字: '本人', 本人: true, 总量: own }
      const six = [me, ...clones(6)]
      expect(收短分身(six)).toEqual(six)
      const seven = [me, ...clones(7)]
      const short = 收短分身(seven)
      expect(short.map((m) => m.名字)).toEqual(['本人', '甲 · 8', '甲 · 7', '甲 · 6', '甲 · 5', '甲 · 4', '其余 2 个'])
      expect(short.at(-1)!.总量).toBe(30)
      expect(sum(short)).toBe(sum(seven))
    }
  })

  it('1 号还没统计时写还没统计，不写 0', () => {
    const place = tempPlace()
    writeStart(place, '2026-11-29T00:00:00+08:00')
    const p = page(place, { 按月: true }, new Date('2026-12-01T00:05:00+08:00'))
    expect([p.整月, p.选中天.种类, p.选中天.总量]).toEqual([true, '还没统计', null])
  })
})
