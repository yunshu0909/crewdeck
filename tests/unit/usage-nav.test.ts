import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import { tempPlace } from './helpers'
import { settingsFile } from '../../src/main/usage/day'
import { readUsagePage } from '../../src/main/usage/view'
import { usageNav, type UsageNav } from '../../src/renderer/settings/usageNav'
import type { 用量查询, 用量页 } from '../../src/shared/usage'

// 「用量」页点来点去时看的是哪一段：读得慢、读不成、先问的后回来，都不能看错月份。取数用真的那一份，只控制什么时候回来。

interface Call { q: 用量查询; done: () => Promise<void>; fail: () => Promise<void> }
let calls: Call[]
let nav: UsageNav
let now: Date
let page: 用量页
let err: string | undefined

const at = (s: string) => new Date(`${s}+08:00`)
const tick = () => new Promise<void>((r) => setTimeout(r, 0))
const last = () => calls.at(-1)!
/** 屏幕上是什么：范围头尾、下面看的是哪天还是整月。 */
const seen = () => [page.月份 ?? page.范围.at(-1)!.日期, page.整月 ? '整月' : page.选中天.日期]

beforeEach(async () => {
  const place = tempPlace()
  const dir = path.join(place.state, '用量', '日')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(settingsFile(place), JSON.stringify({ 起算时刻: '2026-10-05T00:00:00+08:00' }))
  for (const day of ['2026-11-12', '2026-12-12', '2026-12-31']) {
    const n = { 输入: 1_000_000, 缓存读: 0, 缓存写: 0, 输出: 0 }
    fs.writeFileSync(path.join(dir, `${day}.json`), JSON.stringify({ 日期: day, 状态: '完整', 总计: n, 会话小计: [], 员工: { a: { 名字: '甲', 大脑: {}, 合计: n } } }))
  }
  calls = []
  err = undefined
  now = at('2026-12-31T23:50:00')
  nav = usageNav((q) => new Promise((resolve, reject) => {
    const asked = now
    calls.push({
      q,
      done: () => { resolve(readUsagePage(place, q, { now: asked })); return tick() },
      fail: () => { reject(new Error('读取用量超时')); return tick() }
    })
  }), (r) => { if ('page' in r) page = r.page; err = 'err' in r ? r.err : undefined })
  void nav.refresh()
  await last().done()
})

const toMonth = async () => { void nav.setMode(true); await last().done() }

it('翻月没读成：还是原来那个月，红字写原因；接着点柱子看的就是那根，刷新也不跑掉', async () => {
  await toMonth()
  expect(seen()).toEqual(['2026-12', '整月'])
  void nav.flip(-1)
  await last().fail()
  expect(err).toBe('读取用量超时')
  void nav.pick('2026-12-12')
  await last().done()
  expect(seen()).toEqual(['2026-12', '2026-12-12'])
  expect(err).toBeUndefined()
  void nav.refresh()
  await last().done()
  expect(seen()).toEqual(['2026-12', '2026-12-12'])
})

it('翻月没读成：下次刷新接着读他点的那个月', async () => {
  await toMonth()
  void nav.flip(-1)
  await last().fail()
  expect(seen()).toEqual(['2026-12', '整月'])
  void nav.refresh()
  await last().done()
  expect(seen()).toEqual(['2026-11', '整月'])
  expect(err).toBeUndefined()
})

it('切到按月没读成：再点一次按月照样去读，点近 30 天就不去了', async () => {
  void nav.setMode(true)
  await last().fail()
  expect(seen()).toEqual(['2026-12-31', '2026-12-31'])
  const failed = last()
  void nav.setMode(true)
  expect(last()).not.toBe(failed)
  await last().fail()
  void nav.setMode(false)
  await last().done()
  void nav.refresh()
  await last().done()
  expect(seen()).toEqual(['2026-12-31', '2026-12-31'])
  await toMonth()
  expect(seen()).toEqual(['2026-12', '整月'])
})

it('翻月还没回来就点旧图上的一根：看的是那一天，晚回来的翻月不算', async () => {
  await toMonth()
  void nav.flip(-1)
  const flip = last()
  void nav.pick('2026-12-12')
  await last().done()
  await flip.done()
  expect(seen()).toEqual(['2026-12', '2026-12-12'])
})

it('切到近 30 天又马上切回来：最后停在按月；倒着回来也一样', async () => {
  await toMonth()
  void nav.setMode(false)
  const away = last()
  void nav.setMode(true)
  expect(last()).not.toBe(away)
  await last().done()
  await away.done()
  expect(seen()).toEqual(['2026-12', '整月'])
})

it('跨年那一刻：看着这个月的整月自动换到 1 月；刷新没回来就点了旧图，停在点的那天', async () => {
  await toMonth()
  now = at('2027-01-01T00:00:30')
  void nav.refresh()
  const roll = last()
  void nav.pick('2026-12-12')
  await last().done()
  await roll.done()
  expect(seen()).toEqual(['2026-12', '2026-12-12'])
  void nav.refresh()
  await last().done()
  expect(seen()).toEqual(['2026-12', '2026-12-12'])

  void nav.wholeMonth()
  await last().done()
  expect(seen()).toEqual(['2026-12', '整月'])
  void nav.setMode(false)
  await last().done()
  await toMonth()
  expect(seen()).toEqual(['2027-01', '整月'])
})

it('没点某一天、看着这个月：跨月刷新就到新的一个月；看着以前的月份不动', async () => {
  await toMonth()
  now = at('2027-01-01T00:00:30')
  void nav.refresh()
  await last().done()
  expect(seen()).toEqual(['2027-01', '整月'])
  void nav.flip(-1)
  await last().done()
  now = at('2027-02-01T00:00:30')
  void nav.refresh()
  await last().done()
  expect(seen()).toEqual(['2026-12', '整月'])
})

it('近 30 天：点以前的一天只换详情，跨日刷新范围照样跟今天；翻到以前再切按月去图上最后一天那个月', async () => {
  void nav.pick('2026-12-12')
  await last().done()
  now = at('2027-01-01T00:00:30')
  void nav.refresh()
  await last().done()
  expect(seen()).toEqual(['2027-01-01', '2026-12-12'])
  void nav.flip(-1)
  await last().done()
  expect(seen()).toEqual(['2026-12-02', '2026-12-02'])
  void nav.flip(-1)
  await last().done()
  await toMonth()
  expect(seen()).toEqual(['2026-11', '整月'])
  void nav.pick('2026-11-12')
  await last().done()
  void nav.openPerson('a')
  await last().done()
  expect(page.展开?.身份).toBe('a')
  void nav.pick('2026-11-12')
  await last().done()
  expect(seen()).toEqual(['2026-11', '整月'])
})
