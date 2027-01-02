import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { employeeIdentity, folderMark } from '../../src/main/brains/current'
import { Departments } from '../../src/main/employees/departments'
import { rootKey, type Place } from '../../src/main/paths'
import { StaffCounter } from '../../src/main/usage/staff'
import { 上次文案, 加天, 备注, 挪月, 最早, 柱高, 看这个月, 细账, 轴, type 员工情况, type 员工账 } from '../../src/shared/staff'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// 设置里「员工」页（#165）：数得对不对、分到哪一段、每句话怎么写。

const NOW = new Date('2026-12-30T22:10:00+08:00')
let seq = 0
const said = (day: string, more: Record<string, unknown> = {}, at = '12:00:00') =>
  ({ 序号: ++seq, 时间: new Date(`${day}T${at}+08:00`).toISOString(), 类: '你', 内容: '不该出现在页面上的原话', ...more })
const reply = (day: string) => ({ ...said(day), 类: '员工' })

function person(place: Place, id: string, lines: unknown[] = [], name = id): string {
  const dir = writeEmployee(place.root, id, goodConfig({ 名字: name }))
  if (lines.length) talk(dir, lines)
  return dir
}
function talk(dir: string, lines: unknown[], file = '0001.jsonl'): void {
  fs.mkdirSync(path.join(dir, '对话'), { recursive: true })
  fs.writeFileSync(path.join(dir, '对话', file), lines.map((x) => JSON.stringify(x)).join('\n') + '\n')
}
const clone = (dir: string, n: number) => path.join(dir, '分身', `00000000-0000-4000-8000-00000000000${n}`)
/** 文件夹建立的日子往回拨（系统认更早的修改时间当建立时间）。 */
const born = (dir: string, day: string) => fs.utimesSync(dir, new Date(`${day}T10:00:00+08:00`), new Date(`${day}T10:00:00+08:00`))
const hire = (place: Place, rows: Array<[string, string]>) =>
  fs.writeFileSync(path.join(place.state, '入职记录.json'), JSON.stringify({ [rootKey(place)]: rows.map(([id, day]) => ({ id, 名字: id, 头衔: '', 时间: `${day}T04:00:00.000Z` })) }))
const tokens = (place: Place, day: string, rows: Record<string, number>, start = '2026-12-03') => {
  fs.mkdirSync(path.join(place.state, '用量', '日'), { recursive: true })
  fs.writeFileSync(path.join(place.state, '用量', '设置.json'), JSON.stringify({ 起算时刻: `${start}T00:00:00+08:00` }))
  // 过去的日子每天都有一份，没用也有
  for (let d = start; d < '2026-12-30'; d = 加天(d, 1)) {
    const file = path.join(place.state, '用量', '日', `${d}.json`)
    if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify({ 日期: d, 状态: '当天没有用量', 员工: {} }))
  }
  fs.writeFileSync(path.join(place.state, '用量', '日', `${day}.json`), JSON.stringify({ 日期: day, 状态: '完整', 员工: Object.fromEntries(Object.entries(rows).map(([k, n]) =>
    [k, { 名字: k, 大脑: {}, 合计: { 输入: n, 缓存读: 0, 缓存写: 0, 输出: 0 } }])) }))
}
const tasks = (dir: string, days: string[]) => {
  fs.mkdirSync(path.join(dir, '活'), { recursive: true })
  fs.writeFileSync(path.join(dir, '活', '台账.json'), JSON.stringify({ 版本: 1, 内部已接: 0, 已纠正: false, 活: days.map((d, i) => ({
    编号: i + 1, UUID: `00000000-0000-4000-8000-0000000000${10 + i}`, 标题: '一件', 交代: '做', 方式: '只读', 状态: '做完', 子轮: 0, 已交给: 0, 顺序: i,
    经过: [{ 时间: `${d}T04:00:00.000Z`, 状态: '排队' }, { 时间: '2026-12-30T04:00:00.000Z', 状态: '做完' }]
  })) }))
  days.forEach((d, i) => started(dir, i, `${d}T04:00:01.000Z`))
}
const jobDir = (dir: string, i: number) => path.join(dir, '活', `00000000-0000-4000-8000-0000000000${10 + i}`)
const started = (dir: string, i: number, time: string) => talk(jobDir(dir, i), [{ ...said('2026-12-01'), 时间: time }])
const count = (place: Place, now = NOW) => new StaffCounter(place).read(now)
const one = (x: 员工情况, id: string) => x.名单.find((e) => e.id === id)!

describe('数每位员工', () => {
  it('只数老板亲自发的话，按北京时间算哪一天；例行任务另计，员工回话和内部轮不算；开头像内部轮的也是老板的话', () => {
    const place = tempPlace()
    person(place, '研究员', [
      said('2026-12-10'), said('2026-12-10'), reply('2026-12-10'),
      said('2026-12-11', {}, '00:30:00'), said('2026-12-11', {}, '23:59:00'),
      said('2026-12-12', { 例行任务: { 事: '看一眼' } }),
      said('2026-12-13', { 内容: '【Crewdeck 员工页】请核对本周进度' }),
      said('2026-12-14', { 答题: 3 }), said('2026-12-14', { 内容: '老板转来的：【Crewdeck 内部轮】是什么意思' }),
      said('2026-11-30')
    ])
    const dir = path.join(place.root, '员工', '研究员')
    fs.appendFileSync(path.join(dir, '对话', '0001.jsonl'), JSON.stringify(said('2026-12-15')).replace('"类":"你"', '"类": "你"') + '\n')
    // 内部轮的原话只进这里
    fs.mkdirSync(path.join(dir, '活'))
    fs.writeFileSync(path.join(dir, '活', '内部轮.jsonl'), JSON.stringify(said('2026-12-16', { 内容: '【Crewdeck 内部轮】以下是后台资料' })) + '\n')
    const e = one(count(place), '研究员')
    expect(e.天).toEqual({ '2026-12-10': 2, '2026-12-11': 2, '2026-12-13': 1, '2026-12-14': 2, '2026-12-15': 1, '2026-11-30': 1 })
    expect(e.定时).toEqual({ '2026-12': 1 })
    expect(JSON.stringify(e)).not.toContain('原话')
  })

  it('分身的话、派活、Token 都算在本人头上；分身只数那个月说过话的', () => {
    const place = tempPlace()
    const dir = person(place, '研发', [said('2026-12-20')])
    talk(clone(dir, 1), [said('2026-12-20'), said('2026-11-29')])
    talk(clone(dir, 2), [said('2026-12-21')])
    talk(clone(dir, 3), [{ ...said('2026-12-22'), 类: '标记', 内容: '从「研发」开出来的分身' }])
    tasks(dir, ['2026-12-01', '2026-11-30'])
    tasks(clone(dir, 1), ['2026-12-05'])
    const other = person(place, '别人', [said('2026-12-20')])
    tokens(place, '2026-12-20', { [employeeIdentity(dir)]: 60, [employeeIdentity(clone(dir, 1))]: 20, [employeeIdentity(other)]: 20, '1:2:3': 900 })
    const x = count(place)
    const e = one(x, '研发')
    expect(e.天).toEqual({ '2026-12-20': 2, '2026-12-21': 1, '2026-11-29': 1 })
    expect(e.分身).toEqual({ '2026-12': 2, '2026-11': 1 })
    expect(e.派活).toEqual({ '2026-12': 2, '2026-11': 1 })
    expect(e.量).toEqual({ '2026-12': 80 })
    const view = 看这个月(x, '2026-12')
    expect(细账(view.按找[0]!.行[0]!, '2026-12', view, x.起算日)).toEqual([
      ['3 句', '12 月你说的，占 75%'], ['80%', 'Token 占比，12-3 起'], ['2 件', '派到后台'], ['2 个', '开过分身'], ['0 次', '自己定时跑']
    ])
  })

  it('电脑重启后卷号变了，旧的 Token 还认得回来；开始统计以前和坏掉的日子不算', () => {
    const place = tempPlace()
    const dir = person(place, '研发', [said('2026-12-20')])
    tokens(place, '2026-12-20', { [`99999:${folderMark(dir)}`]: 7 })
    tokens(place, '2026-12-01', { [employeeIdentity(dir)]: 500 })
    fs.writeFileSync(path.join(place.state, '用量', '日', '2026-12-21.json'), '{坏了')
    expect(one(count(place), '研发').量).toEqual({ '2026-12': 7 })
  })

  it('哪天来的：先看入职记录，没有看文件夹；搬来的文件夹比对话还新，照最早那句话算', () => {
    const place = tempPlace()
    born(person(place, '入职的'), '2026-12-09')
    person(place, '搬来的', [said('2026-11-29')])
    const now = new Date()
    person(place, '刚建的')
    hire(place, [['入职的', '2026-12-10'], ['入职的', '2026-12-12']])
    const x = count(place, now)
    expect(one(x, '入职的').日期).toBe('2026-12-12')
    expect(one(x, '搬来的').日期).toBe('2026-11-29')
    expect(one(x, '刚建的').日期).toBe(x.今天)
  })

  it('同名的旧人留下的入职记录不算新人的：搬进来的照文件夹，重新招的照新那条', () => {
    const place = tempPlace()
    hire(place, [['搬进来', '2026-11-10'], ['重新招', '2026-11-10'], ['重新招', '2026-12-28'], ['带着旧对话', '2026-11-10']])
    born(person(place, '搬进来'), '2026-12-28')
    born(person(place, '重新招'), '2026-12-27')
    person(place, '带着旧对话', [said('2026-11-20')])
    person(place, '老员工', [said('2026-11-05')])
    const x = count(place)
    expect(['搬进来', '重新招', '带着旧对话'].map((id) => one(x, id).日期)).toEqual(['2026-12-28', '2026-12-28', '2026-11-20'])
    const names = (month: string) => Object.fromEntries(看这个月(x, month).按找.map((g) => [g.名, g.行.map((r) => r.账.名字).sort()]))
    expect(names('2026-11')).toEqual({ '11 月找过': ['带着旧对话', '老员工'].sort() })
    expect(names('2026-12')['刚来，还没找过']).toEqual(['搬进来', '重新招'].sort())
  })

  it('对话里有读不全的行就写没读到，不给偏小的数；修好就回来，再坏还认得出；空文件是真的没有', () => {
    const place = tempPlace()
    const line = (x: unknown) => JSON.stringify(x)
    const good = line(said('2026-12-29'))
    const broken: Record<string, string> = {
      整行截断: good.slice(0, 40),
      好坏混着: `${good}\n${good.slice(0, -9)}\n${good}\n`,
      时间不对: `${line({ ...said('2026-12-29'), 时间: '昨天' })}\n`,
      回话后面粘着: `${line(reply('2026-12-29')).slice(0, 80)}${good}\n`
    }
    for (const name of Object.keys(broken)) {
      talk(person(place, `本人${name}`), [said('2026-12-29')])
      talk(clone(person(place, `分身${name}`, [said('2026-12-29')]), 1), [said('2026-12-29')])
    }
    fs.mkdirSync(path.join(person(place, '空的'), '对话'), { recursive: true })
    fs.writeFileSync(path.join(place.root, '员工', '空的', '对话', '0001.jsonl'), '')
    talk(person(place, '只坏了回话'), [said('2026-12-29')])
    fs.appendFileSync(path.join(place.root, '员工', '只坏了回话', '对话', '0001.jsonl'), line(reply('2026-12-29')).slice(0, -9) + '\n')
    const files = Object.keys(broken).flatMap((name) => [
      [name, path.join(place.root, '员工', `本人${name}`, '对话', '0001.jsonl')], [name, path.join(clone(path.join(place.root, '员工', `分身${name}`), 1), '对话', '0001.jsonl')]
    ] as const)
    const counter = new StaffCounter(place)
    const lost = () => counter.read(NOW).名单.filter((e) => e.没读到).map((e) => e.id).sort()
    const all = Object.keys(broken).flatMap((n) => [`本人${n}`, `分身${n}`]).sort()
    expect(lost()).toEqual([])
    for (const round of [1, 2]) {
      for (const [name, file] of files) fs.writeFileSync(file, broken[name]!)
      expect(lost(), `第 ${round} 次坏`).toEqual(all)
      const view = 看这个月(counter.read(NOW), '2026-12')
      expect(view.按找.find((g) => g.名 === '没读到')!.行).toHaveLength(all.length)
      expect([view.总句, view.说明]).toEqual([1, `12 月你说的话里，100% 是跟只坏了回话说的。另有 ${all.length} 位没读到，没算进来。`])
      for (const [, file] of files) fs.writeFileSync(file, `${good}\n`)
      expect(lost(), `第 ${round} 次修好`).toEqual([])
    }
  })

  it('有一天的 Token 坏了，那个月不给百分比；别的月照常，修好就回来', () => {
    const place = tempPlace()
    const 甲 = person(place, '甲', [said('2026-11-20'), said('2026-12-20')])
    const 乙 = person(place, '乙', [said('2026-12-20')])
    const start = '2026-11-01'
    tokens(place, '2026-11-20', { [employeeIdentity(甲)]: 5 }, start)
    tokens(place, '2026-12-20', { [employeeIdentity(甲)]: 90 }, start)
    tokens(place, '2026-12-21', { [employeeIdentity(乙)]: 10 }, start)
    const counter = new StaffCounter(place)
    const share = (month: string) => {
      const x = counter.read(NOW)
      const view = 看这个月(x, month)
      return 细账(view.按找[0]!.行.find((r) => r.账.id === '甲')!, month, view, x.起算日, x.缺量)[1]!
    }
    const [day, settings] = [path.join(place.state, '用量', '日', '2026-12-20.json'), path.join(place.state, '用量', '设置.json')]
    const [dayText, settingsText] = [fs.readFileSync(day, 'utf8'), fs.readFileSync(settings, 'utf8')]
    expect(share('2026-12')).toEqual(['90%', 'Token 占比'])
    const lost = ['—', 'Token 占比，没读全']
    for (const text of ['{坏了', 'null', '{"员工":{"a":{}}}', '{"员工":{"a":{"合计":{}}}}', '{"状态":"没统计到","员工":{}}']) {
      fs.writeFileSync(day, text)
      expect([share('2026-12'), share('2026-11')]).toEqual([lost, ['100%', 'Token 占比']])
    }
    fs.rmSync(day)
    expect([share('2026-12'), share('2026-11')]).toEqual([lost, ['100%', 'Token 占比']])
    fs.writeFileSync(day, dayText)
    expect(share('2026-12')[0]).toBe('90%')
    fs.renameSync(path.dirname(day), `${path.dirname(day)}挪走`)
    expect([share('2026-12'), share('2026-11')]).toEqual([lost, lost])
    fs.renameSync(`${path.dirname(day)}挪走`, path.dirname(day))
    fs.writeFileSync(day, '{"状态":"当天没有用量","员工":{}}')
    expect(share('2026-12')).toEqual(['0%', 'Token 占比'])
    fs.writeFileSync(day, dayText)
    fs.chmodSync(path.dirname(day), 0)
    try {
      expect([share('2026-12'), share('2026-11')]).toEqual([lost, lost])
    } finally {
      fs.chmodSync(path.dirname(day), 0o700)
    }
    fs.writeFileSync(settings, '{')
    expect(share('2026-12')).toEqual(lost)
    fs.writeFileSync(settings, settingsText)
    expect(share('2026-12')[0]).toBe('90%')
    fs.rmSync(settings)
    expect(share('2026-12')).toEqual(['—', 'Token 还没开始统计'])
  })

  it('台账没权限打开写没读到，不当成 0 件；本人和分身都一样', () => {
    const place = tempPlace()
    const counter = new StaffCounter(place)
    for (const [id, at] of [['本人', (d: string) => d], ['分身', (d: string) => clone(d, 1)]] as const) {
      const dir = person(place, id, [said('2026-12-29')])
      tasks(at(dir), ['2026-12-20'])
      expect(one(counter.read(NOW), id).派活).toEqual({ '2026-12': 1 })
      const jobs = path.join(at(dir), '活')
      fs.chmodSync(jobs, 0)
      try {
        const e = one(counter.read(NOW), id)
        expect([e.派活, e.没读到, e.天]).toEqual([undefined, undefined, { '2026-12-29': 1 }])
      } finally {
        fs.chmodSync(jobs, 0o700)
      }
      expect(one(counter.read(NOW), id).派活).toEqual({ '2026-12': 1 })
    }
  })

  it('后台活算在头一次开工那个月：续做满 40 条、当天搬过家、重开都不挪；没开工就撤的不算；不改台账', () => {
    const place = tempPlace()
    const long = Array.from({ length: 40 }, (_, i) => ({ 时间: `2026-12-${String(10 + (i >> 2)).padStart(2, '0')}T04:00:00.000Z`, 状态: ['排队', '在做', '等员工回答', '老板回答'][i % 4] }))
    for (const [name, at] of [['本人', (d: string) => d], ['分身', (d: string) => clone(d, 1)]] as const) {
      const dir = person(place, name, [said('2026-11-20')])
      const home = at(dir)
      // 11 月开工的一件；11 月最后一刻派出、12 月才开工的一件；没开工就撤的一件
      tasks(home, ['2026-11-12', '2026-12-01', '2026-12-02'])
      started(home, 1, '2026-11-30T16:00:01.000Z')
      fs.rmSync(jobDir(home, 2), { recursive: true })
      const book = path.join(home, '活', '台账.json')
      const save = (change: (rows: Array<Record<string, unknown>>) => void) => {
        const o = JSON.parse(fs.readFileSync(book, 'utf8'))
        change(o.活)
        fs.writeFileSync(book, JSON.stringify(o))
      }
      save((rows) => {
        rows[1]!.经过 = [{ 时间: '2026-11-30T15:59:59.999Z', 状态: '排队' }, { 时间: '2026-11-30T16:00:01.000Z', 状态: '在做' }]
        rows[2]!.状态 = '不做了'
      })
      const want = [{ '2026-11': 1, '2026-12': 1 }, undefined]
      const jobs = () => { const e = one(count(place), name); return [e.派活, e.派活待查] }
      expect(jobs()).toEqual(want)
      save((rows) => { rows[0]!.经过 = long; rows[1]!.经过 = long })
      expect(jobs()).toEqual(want)
      born(path.join(home, '活'), '2026-12-01')
      const text = fs.readFileSync(book, 'utf8')
      expect(jobs()).toEqual(want)
      save((rows) => { for (const row of rows) delete row.经过 })
      expect(jobs()).toEqual(want)
      expect(text).toContain('老板回答')
    }
  })

  it('11 月派出 12 月开工的活，开工对话没了或头一条坏了：每个月都写明日期不明；只补回对话，同一页重数就对', () => {
    const place = tempPlace()
    const homes = (['本人', '分身'] as const).map((name) => {
      const dir = person(place, name, [said('2026-11-20')])
      const home = name === '本人' ? dir : clone(dir, 1)
      tasks(home, ['2026-11-30'])
      started(home, 0, '2026-11-30T16:00:01.000Z')
      const book = path.join(home, '活', '台账.json')
      const o = JSON.parse(fs.readFileSync(book, 'utf8'))
      o.活[0].经过 = [{ 时间: '2026-11-30T15:59:59.999Z', 状态: '排队' }, { 时间: '2026-11-30T16:00:01.000Z', 状态: '在做' }, { 时间: '2026-12-01T04:00:00.000Z', 状态: '做完' }]
      o.活[0].结束 = '2026-12-01T04:00:00.000Z'
      fs.writeFileSync(book, JSON.stringify(o))
      return { name, book, text: fs.readFileSync(book, 'utf8'), file: path.join(jobDir(home, 0), '对话', '0001.jsonl') }
    })
    const jobs = (x: 员工情况, name: string) => ['2026-11', '2026-12'].map((m) => {
      const view = 看这个月(x, m)
      return 细账(view.按找.flatMap((g) => g.行).find((r) => r.账.id === name)!, m, view)[2]
    })
    const right = [['0 件', '派到后台'], ['1 件', '派到后台']]
    const lost = [['0 件', '派到后台，1 件日期不明'], ['0 件', '派到后台，1 件日期不明']]
    for (const { name, book, text, file } of homes) {
      const good = fs.readFileSync(file, 'utf8')
      expect(jobs(count(place), name)).toEqual(right)
      for (const spoil of [() => fs.rmSync(file), () => fs.writeFileSync(file, good.slice(0, 5))]) {
        spoil()
        const counter = new StaffCounter(place)
        expect(jobs(counter.read(NOW), name)).toEqual(lost)
        expect(jobs(counter.read(NOW), name)).toEqual(lost)
        fs.writeFileSync(file, good)
        expect(jobs(counter.read(NOW), name)).toEqual(right)
      }
      expect(fs.readFileSync(book, 'utf8')).toBe(text)
    }
  })

  it('对话坏了，他最早哪天还记得：翻着的那个月留得住，写没读到；从头打开的也认得出坏行上的日期', () => {
    const place = tempPlace()
    const at = [person(place, '本人', [said('2026-11-20')]), clone(person(place, '分身', [said('2026-12-29')]), 1)]
    talk(at[1]!, [said('2026-11-21')])
    person(place, '别人', [said('2026-12-29')])
    const counter = new StaffCounter(place)
    counter.read(NOW)
    const files = at.map((d) => path.join(d, '对话', '0001.jsonl'))
    const good = files.map((f) => fs.readFileSync(f, 'utf8'))
    const nov = (x: 员工情况) => [最早(x).slice(0, 7), 看这个月(x, '2026-11').标题, 看这个月(x, '2026-11').说明]
    const lost = ['2026-11', '2 位员工，都没读到', '对话记录打不开或不完整，这个月找没找过说不准。']
    files.forEach((f, i) => fs.writeFileSync(f, good[i]!.slice(0, 10)))
    expect(nov(counter.read(NOW))).toEqual(lost)
    files.forEach((f, i) => fs.writeFileSync(f, good[i]!.slice(0, 60)))
    const fresh = new StaffCounter(place)
    expect(nov(fresh.read(NOW))).toEqual(lost)
    // 两种看法说的是同一件事
    expect(看这个月(fresh.read(NOW), '2026-11').按部门.map((g) => g.右)).toEqual(['2 位，都没读到'])
    // 接着连文件夹都打不开：还记得上次认出来的
    for (const f of files) fs.chmodSync(path.dirname(f), 0)
    try {
      expect(nov(fresh.read(NOW))).toEqual(lost)
      expect(nov(fresh.read(NOW))).toEqual(lost)
    } finally {
      for (const f of files) fs.chmodSync(path.dirname(f), 0o700)
    }
    files.forEach((f, i) => fs.writeFileSync(f, good[i]!))
    expect(nov(counter.read(NOW)).slice(0, 2)).toEqual(['2026-11', '2 位员工，11 月你找过 2 位'])
  })

  it('只有定时在跑的月份也翻得到，搬来的员工照那条记录算哪天来，但不算找过', () => {
    const place = tempPlace()
    person(place, '甲', [said('2026-11-12', { 例行任务: { 事: '看一眼' } }), said('2026-12-30')])
    person(place, '只跑定时', [said('2026-11-15', { 例行任务: { 事: '看一眼' } })])
    const x = count(place)
    expect([最早(x), one(x, '甲').日期, one(x, '只跑定时').日期]).toEqual(['2026-11-12', '2026-11-12', '2026-11-15'])
    const view = 看这个月(x, '2026-11')
    expect([view.标题, view.按找.map((g) => g.名)]).toEqual(['2 位员工，11 月你找过 0 位', ['11 月没找过']])
    expect(细账(view.按找[0]!.行[0]!, '2026-11', view).at(-1)).toEqual(['1 次', '自己定时跑'])
  })

  it('一位的对话读不出只空它自己，不写 0；台账坏了只少派活那一样；修好再数就回来', () => {
    const place = tempPlace()
    person(place, '好的', [said('2026-12-29')])
    const bad = person(place, '坏的', [said('2026-12-29')])
    const book = person(place, '台账坏', [said('2026-12-29')])
    fs.mkdirSync(path.join(book, '活'))
    fs.writeFileSync(path.join(book, '活', '台账.json'), '{')
    fs.renameSync(path.join(bad, '对话', '0001.jsonl'), path.join(bad, '挪走.jsonl'))
    fs.symlinkSync(path.join(bad, '挪走.jsonl'), path.join(bad, '对话', '0001.jsonl'))
    const counter = new StaffCounter(place)
    const x = counter.read(NOW)
    expect(x.读不出).toBeUndefined()
    expect(one(x, '坏的')).toMatchObject({ 没读到: true, 天: {} })
    expect(one(x, '台账坏')).toMatchObject({ 天: { '2026-12-29': 1 } })
    const view = 看这个月(x, '2026-12')
    expect(细账(view.按找[0]!.行.find((r) => r.账.id === '台账坏')!, '2026-12', view)[2]).toEqual(['—', '派到后台，没读到'])
    fs.rmSync(path.join(bad, '对话', '0001.jsonl'))
    fs.renameSync(path.join(bad, '挪走.jsonl'), path.join(bad, '对话', '0001.jsonl'))
    expect(one(counter.read(NOW), '坏的').天).toEqual({ '2026-12-29': 1 })
  })

  it('员工文件夹打不开、或者一位都没读到，整页算读不出', () => {
    const place = tempPlace()
    expect(count(place)).toMatchObject({ 读不出: '文件夹', 名单: [] })
    const dir = person(place, '独苗')
    fs.rmSync(path.join(dir, '对话'), { recursive: true })
    fs.writeFileSync(path.join(dir, '对话'), '不是文件夹')
    expect(count(place)).toMatchObject({ 读不出: '记录', 名单: [{ id: '独苗' }] })
  })

  it('员工的回话只看开头，不整行拆开；认不准的行照旧细看，数出来一样', () => {
    const place = tempPlace()
    const dir = person(place, '甲')
    const long = { ...reply('2026-12-20'), 内容: '这段回话很长'.repeat(500) }
    const nested = { ...reply('2026-12-21'), 内容: { 序号: 9, 字: '里面也有序号' } }
    const mine = said('2026-12-29', { 内容: '我说的话'.repeat(200) })
    const swapped = { 类: '你', ...(({ 类: _, ...rest }) => rest)(said('2026-12-28')) }
    const lines = [long, nested, mine, swapped].map((x) => JSON.stringify(x))
    fs.mkdirSync(path.join(dir, '对话'), { recursive: true })
    // 空行、回车换行、最后一行没有换行都要认
    fs.writeFileSync(path.join(dir, '对话', '0001.jsonl'), lines.join('\r\n\r\n'))
    const parse = vi.spyOn(JSON, 'parse')
    const e = one(count(place), '甲')
    const parsed = parse.mock.calls.map(([x]) => String(x).trim())
    parse.mockRestore()
    expect(e.没读到).toBeUndefined()
    expect(e.天).toEqual({ '2026-12-28': 1, '2026-12-29': 1 })
    expect(parsed).not.toContain(lines[0])
    expect(parsed).toContain(lines[2])
  })

  it('「你」写成转义的也认得：本人、分身、例行任务数出来都和直接写一样', () => {
    const place = tempPlace()
    for (const id of ['直写', '转义']) {
      const dir = person(place, id)
      for (const who of [dir, clone(dir, 1)]) {
        talk(who, [said('2026-12-29'), said('2026-12-29', { 例行任务: { 事: '看' } }), reply('2026-12-29')])
        const file = path.join(who, '对话', '0001.jsonl')
        if (id === '转义') fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replaceAll('"类":"你"', '"类":"\\u4f60"'))
      }
    }
    const all = count(place)
    const [a, b] = [one(all, '直写'), one(all, '转义')]
    expect(a).toMatchObject({ 天: { '2026-12-29': 2 }, 定时: { '2026-12': 2 }, 分身: { '2026-12': 1 } })
    for (const k of ['天', '定时', '分身'] as const) expect(b[k]).toEqual(a[k])
  })

  it('回话后面粘上了你说的半句：还是写没读到，不跳过去', () => {
    const place = tempPlace()
    const dir = person(place, '甲', [said('2026-12-29')])
    const glued = JSON.stringify(reply('2026-12-29')) + JSON.stringify(said('2026-12-29'))
    fs.appendFileSync(path.join(dir, '对话', '0001.jsonl'), glued)
    person(place, '乙', [said('2026-12-29')])
    expect(one(count(place), '甲').没读到).toBe(true)
  })

  it('重数时没变过的文件不重读，又说了一句就跟上；一个文件都不写', () => {
    const place = tempPlace()
    const dir = person(place, '甲', [said('2026-12-29')])
    const all = () => fs.readdirSync(place.root, { recursive: true }).concat(fs.readdirSync(place.state, { recursive: true })).sort()
    const before = all()
    const counter = new StaffCounter(place)
    expect(one(counter.read(NOW), '甲').天).toEqual({ '2026-12-29': 1 })
    fs.appendFileSync(path.join(dir, '对话', '0001.jsonl'), JSON.stringify(said('2026-12-30')) + '\n')
    expect(one(counter.read(NOW), '甲').天).toEqual({ '2026-12-29': 1, '2026-12-30': 1 })
    expect(all()).toEqual(before)
  })

  it('部门照侧栏的归法和先后；总管不进部门', () => {
    const place = tempPlace()
    for (const id of ['甲', '乙', '总管']) person(place, id, [said('2026-12-29')])
    fs.writeFileSync(path.join(place.state, '总管.json'), JSON.stringify({ [rootKey(place)]: '总管' }))
    const desk = new Departments(place, () => '总管')
    const who = (id: string) => ({ ...desk.people().find((p) => p.员工 === id)!, 从: null })
    desk.act({ 做: '建', 名字: '写作', 加: [who('乙')] })
    desk.act({ 做: '建', 名字: '空的', 加: [] })
    const x = count(place)
    expect(x.部门).toContain('写作')
    expect(one(x, '乙').部门).toBe('写作')
    expect(one(x, '总管')).toMatchObject({ 总管: true })
    expect(看这个月(x, '2026-12').按部门.map((g) => [g.名, g.右])).toEqual([['写作', '1 位，这 7 天找过 1 位'], ['没分部门', '2 位，这 7 天找过 2 位']])
    expect(x.部门没读到).toBeUndefined()
    const saved = path.join(place.state, '部门', fs.readdirSync(path.join(place.state, '部门'))[0]!)
    const text = fs.readFileSync(saved, 'utf8')
    fs.writeFileSync(saved, '{')
    expect(count(place)).toMatchObject({ 部门没读到: true, 部门: [] })
    fs.writeFileSync(saved, text)
    expect([one(count(place), '乙').部门, count(place).部门没读到]).toEqual(['写作', undefined])
  })
})

const who = (名字: string, 天: Record<string, number> = {}, more: Partial<员工账> = {}): 员工账 =>
  ({ id: 名字, 身份: 名字, 名字, 日期: '2026-11-01', 天, 定时: {}, 派活: {}, 分身: {}, 量: {}, ...more })
const office = (名单: 员工账[], more: Partial<员工情况> = {}): 员工情况 => ({ 今天: '2026-12-30', 更新时间: NOW.toISOString(), 部门: [], 名单, ...more })
const groups = (x: 员工情况, month = '2026-12') => 看这个月(x, month).按找.map((g) => [g.名, g.行.map((r) => r.账.名字)])

describe('分段和文案', () => {
  const x = office([
    who('没找过', { '2026-11-05': 3 }),
    who('边上', { '2026-12-24': 1 }),
    who('刚过', { '2026-12-23': 9 }),
    who('刚来', {}, { 日期: '2026-12-24' }),
    who('来久了', {}, { 日期: '2026-12-23' }),
    who('坏的', {}, { 没读到: true }),
    who('常找', { '2026-12-01': 40, '2026-12-30': 59 })
  ])

  it('这个月五段；7 天含今天往前数，第 7 天算、第 8 天不算；没人的段不出', () => {
    expect(groups(x)).toEqual([
      ['这 7 天找过', ['常找', '边上']], ['这 7 天没找', ['刚过']], ['这个月没找过', ['没找过', '来久了']], ['刚来，还没找过', ['刚来']], ['没读到', ['坏的']]
    ])
    expect(看这个月(x, '2026-12').标题).toBe('7 位员工，这 7 天你找过 2 位')
    expect(看这个月(x, '2026-12').说明).toBe('12 月你说的话里，91% 是跟常找说的。这个月没找过的：没找过、来久了。另有 1 位没读到，没算进来。')
  })

  it('过去的月份只分找过、没找过；那时还没来的不列', () => {
    expect(groups(x, '2026-11')).toEqual([['11 月找过', ['没找过']], ['11 月没找过', ['边上', '刚过', '常找']], ['没读到', ['坏的']]])
    expect(看这个月(x, '2026-11').标题).toBe('5 位员工，11 月你找过 1 位')
  })

  it('月初：上个月底找过的还在「这 7 天找过」，天数 0 天；1～7 号不点名没找过的', () => {
    const jan = office([who('甲', { '2026-12-30': 2 }), who('乙', { '2027-01-01': 1 }), who('丙', { '2026-12-01': 1 }), who('丁', { '2026-12-02': 1 })], { 今天: '2027-01-02' })
    const view = 看这个月(jan, '2027-01')
    expect(view.按找.map((g) => [g.名, g.行.map((r) => r.账.名字)])).toEqual([['这 7 天找过', ['乙', '甲']], ['这个月没找过', ['丁', '丙']]])
    const 甲 = view.按找[0]!.行[1]!
    expect([甲.天数, 上次文案(甲, '2027-01-02')]).toEqual([0, '12-30'])
    expect(view.说明).toBe('1 月你说的话里，100% 是跟乙说的。')
    expect(看这个月({ ...jan, 今天: '2027-01-08' }, '2027-01').说明).toContain('没找过的：')
  })

  it('段里先比天数，再比上次谁更近，再比句数；点名最多两位', () => {
    const y = office([
      who('句少', { '2026-12-29': 1 }), who('句多', { '2026-12-29': 5 }), who('更近', { '2026-12-30': 1 }), who('天多', { '2026-12-28': 1, '2026-12-27': 1 }),
      ...['一', '二', '三'].map((n) => who(n))
    ])
    expect(groups(y)[0]![1]).toEqual(['天多', '更近', '句多', '句少'])
    expect(看这个月(y, '2026-12').说明).toContain('这个月没找过的：一、二 等 3 位。')
  })

  it('一句话都没说过、只有一位员工时的写法', () => {
    expect(看这个月(office([who('总管')]), '2026-12').说明).toBe('这个月还没跟员工说过话。说过，这里就有数了。')
    expect(看这个月(office([who('甲', { '2026-12-01': 1 }), who('乙')]), '2026-11').说明).toBe('这个月没跟员工说过话。')
    expect(看这个月(office([who('总管', { '2026-12-01': 1 })]), '2026-12').说明).toBe('')
    expect(看这个月(office([who('甲', { '2026-12-29': 1 }), who('坏的', {}, { 没读到: true })]), '2026-12').说明).toBe('另有 1 位没读到，没算进来。')
    expect(看这个月(office([who('Figma 员', { '2026-12-29': 1 }), who('乙')]), '2026-12').说明).toContain('是跟 Figma 员说的')
  })

  it('选中的月份一位都没读到，不说没找过；有的读到有的没有，只说读到的', () => {
    const bad = who('坏的', {}, { 没读到: true })
    const y = office([bad, who('新', { '2026-12-29': 1 }, { 日期: '2026-12-20' })])
    expect([看这个月(y, '2026-11').标题, 看这个月(y, '2026-11').说明]).toEqual(['1 位员工，没读到', '对话记录打不开或不完整，这个月找没找过说不准。'])
    expect(看这个月(office([bad, who('甲'), who('乙')]), '2026-11').说明).toBe('读到的 2 位，这个月没说过话。另有 1 位没读到，没算进来。')
  })

  it('格子：还没到、还没来、还没有记录的空着；最早到有记录的那个月', () => {
    const y = office([who('老', { '2026-11-29': 1 }), who('新', { '2026-12-22': 1 }, { 日期: '2026-12-20' })])
    expect([最早(y), 挪月('2026-12', 1), 挪月('2027-01', -1)]).toEqual(['2026-11-29', '2027-01', '2026-12'])
    const empty = (month: string, name: string) => 看这个月(y, month).按找.flatMap((g) => g.行).find((r) => r.账.名字 === name)!.格.filter((d) => d.空).map((d) => Number(d.日期.slice(8)))
    expect(empty('2026-12', '新')).toEqual([...Array.from({ length: 19 }, (_, i) => i + 1), 31])
    expect(empty('2026-11', '老')).toEqual(Array.from({ length: 28 }, (_, i) => i + 1))
  })

  it('备注、上次、占比、柱高、日期轴', () => {
    const y = office([who('甲', { '2026-12-29': 1 }, { 日期: '2026-12-22', 定时: { '2026-12': 3 }, 量: { '2026-12': 1 } }), who('乙', { '2026-12-30': 399 }, { 量: { '2026-12': 999 } })], { 起算日: '2026-12-03' })
    const view = 看这个月(y, '2026-12')
    const 甲 = view.按找[0]!.行.find((r) => r.账.名字 === '甲')!
    expect(备注(甲.账, '2026-12', y.今天)).toBe('12-22 来 · 定时跑 3 次')
    expect(备注({ ...甲.账, 日期: y.今天, 定时: {} }, '2026-12', y.今天)).toBe('今天来')
    expect(备注(甲.账, '2026-11', y.今天)).toBe('')
    expect(上次文案(甲, y.今天)).toBe('昨天')
    expect(细账(甲, '2026-12', view, y.起算日).slice(0, 2)).toEqual([['1 句', '12 月你说的，占 <1%'], ['<1%', 'Token 占比，12-3 起']])
    expect(细账(甲, '2026-11', view, y.起算日)[1]).toEqual(['—', 'Token 还没开始统计'])
    expect(细账(甲, '2027-01', { 总句: 0, 总量: 0 }, y.起算日).slice(0, 2)).toEqual([['1 句', '1 月你说的，占 0%'], ['0%', 'Token 占比']])
    expect([柱高(100), 柱高(999), 柱高(25)]).toEqual([1, 1, 0.64])
    expect(轴('2026-12', '2026-12-30').map((t) => t.字)).toEqual(['12-1', '12-10', '12-20', '今天'])
    expect(轴('2026-11', '2026-12-30').map((t) => t.字)).toEqual(['11-1', '11-10', '11-20', '11-30'])
  })
})
