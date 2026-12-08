import fs from 'node:fs'
import type { Place } from '../paths'
import { BRAIN_NAMES, type BrainId } from '../../shared/types'
import { cloneAttribution, type CloneAttribution, type CloneSessionEvidence } from '../clones/store'
import type { 名册结果, 大脑总量, 展开信息, 日点, 日详情, 用量查询, 用量页, 自检概要 } from '../../shared/usage'
import { beijingDay, readDayFile, settingsFile } from './day'
import { loadSelfCheck } from './selfcheck'
import { familyIdentities, familyOf, memberRows, mergeEmployees, usageOfFamily, dayTotalOf } from './family'
import { fourTotal, normalizeFour, type DayBrain, type DayEmployee, type DayFile } from './types'

// 用量页只读聚合：只读 用量/日/*.json、用量/设置.json、用量/自检.json，以及分身归属和当前分身名单。
// 这里一个文件都不写：不建目录、不改写、不补扫。
//
// 一次请求里每个日文件只读一次（DayCache）：后台扫库会定期整份替换日文件，
// 分开重读会把同一天的旧总量和新员工排行拼在一起（比如占比超过 100%）。
// 柱子、选中天、员工展开都从这份缓存派生，保证是一份快照。

const DAY_MS = 24 * 60 * 60 * 1000
type DayCache = Map<string, DayFile | undefined>

function dayMs(day: string): number {
  return Date.parse(`${day}T00:00:00+08:00`)
}

function isDay(x: unknown): x is string {
  return typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x) && Number.isFinite(dayMs(x))
}

function addDays(day: string, n: number): string {
  return beijingDay(dayMs(day) + n * DAY_MS)
}

/** 传给未来的按今天算；不传或读不懂也按今天算。 */
function clampEnd(end: unknown, today: string): string {
  return isDay(end) && end < today ? end : today
}

export function readStart(place: Place): { 起算时刻: string; 起算日: string } | undefined {
  try {
    const o = JSON.parse(fs.readFileSync(settingsFile(place), 'utf8')) as { 起算时刻?: unknown }
    if (typeof o?.起算时刻 === 'string') {
      const ms = Date.parse(o.起算时刻)
      if (Number.isFinite(ms)) {
        const 起算日 = beijingDay(ms)
        if (起算日) return { 起算时刻: o.起算时刻, 起算日 }
      }
    }
  } catch {
    // 没有、坏了：不标起算前
  }
  return undefined
}

function fileOf(place: Place, day: string, cache: DayCache): DayFile | undefined {
  if (cache.has(day)) return cache.get(day)
  const file = readDayFile(place, day)
  cache.set(day, file)
  return file
}

function totalOf(day: DayFile | undefined): number {
  return day ? fourTotal(normalizeFour(day.总计)) : 0
}

/** 一天在界面上算哪一种（和状态表一一对应）。 */
function pointOf(place: Place, day: string, today: string, start: { 起算日: string } | undefined, cache: DayCache): 日点 {
  const base = { 日期: day }
  if (start ? day < start.起算日 : day < today) return { ...base, 种类: '起算前', 总量: null }
  const file = fileOf(place, day, cache)
  if (!file) return { ...base, 种类: day === today ? '还没统计' : '没统计到', 总量: null }
  const 状态 = typeof file.状态 === 'string' ? file.状态 : undefined
  const 更新时间 = typeof file.更新时间 === 'string' ? file.更新时间 : undefined
  const extra = { ...(状态 ? { 状态 } : {}), ...(更新时间 ? { 更新时间 } : {}) }
  if (file.状态 === '没统计到') return { ...base, 种类: '没统计到', 总量: null, ...extra }
  const total = totalOf(file)
  if (file.状态 === '当天没有用量' || total <= 0) return { ...base, 种类: '没用量', 总量: 0, ...extra }
  return { ...base, 种类: '有量', 总量: total, ...extra }
}

function brainName(id: string): string {
  return BRAIN_NAMES[id as BrainId] ?? id
}

function detailFrom(place: Place, day: string, p: 日点, file: DayFile | undefined, attr: CloneAttribution, roster?: 名册结果): 日详情 {
  const base: 日详情 = {
    日期: day,
    种类: p.种类,
    总量: p.总量,
    大脑: [],
    员工: [],
    ...(p.状态 ? { 状态: p.状态 } : {}),
    ...(p.更新时间 ? { 更新时间: p.更新时间 } : {})
  }
  if (!file) return base
  if (p.种类 === '起算前' || p.种类 === '没统计到' || p.种类 === '还没统计') return base
  const 定稿时刻 = typeof file.定稿时刻 === 'string' ? file.定稿时刻 : undefined
  const 从时刻 = typeof file.从时刻 === 'string' ? file.从时刻 : undefined
  const byBrain = new Map<string, number>()
  for (const e of Object.values(file.员工 ?? {})) {
    const emp = e as DayEmployee
    for (const [brain, b] of Object.entries(emp?.大脑 ?? {})) {
      const n = fourTotal(normalizeFour((b as DayBrain)?.合计))
      if (n > 0) byBrain.set(brain, (byBrain.get(brain) ?? 0) + n)
    }
  }
  const 大脑: 大脑总量[] = [...byBrain.entries()]
    .map(([brain, total]) => ({ 大脑: brain as BrainId, 名字: brainName(brain), 总量: total }))
    .sort((a, b) => b.总量 - a.总量 || a.名字.localeCompare(b.名字, 'zh'))
  const 员工 = mergeEmployees(file, attr, roster)
  return { ...base, 大脑, 员工, ...(定稿时刻 ? { 定稿时刻 } : {}), ...(从时刻 ? { 从时刻 } : {}) }
}

function rangeFrom(place: Place, end: string, today: string, start: { 起算日: string } | undefined, cache: DayCache): 日点[] {
  const out: 日点[] = []
  for (let i = 29; i >= 0; i--) out.push(pointOf(place, addDays(end, -i), today, start, cache))
  return out
}

function dayFrom(place: Place, day: string, today: string, start: { 起算日: string } | undefined, cache: DayCache, attr: CloneAttribution, roster?: 名册结果): 日详情 {
  const p = pointOf(place, day, today, start, cache)
  const file = start && day < start.起算日 ? undefined : fileOf(place, day, cache)
  return detailFrom(place, day, p, file, attr, roster)
}

function employeeFrom(
  place: Place,
  identity: string,
  end: string,
  today: string,
  start: { 起算日: string } | undefined,
  day: string,
  cache: DayCache,
  attr: CloneAttribution,
  roster?: 名册结果
): 展开信息 {
  const owner = attr.按身份.get(identity)?.主人身份 ?? identity
  const identities = familyIdentities(owner, attr)
  const family = familyOf(owner, fileOf(place, day, cache), attr, roster)
  const 三十天: number[] = []
  for (let i = 29; i >= 0; i--) {
    const d = addDays(end, -i)
    if (start ? d < start.起算日 : d < today) {
      三十天.push(0)
      continue
    }
    三十天.push(dayTotalOf(fileOf(place, d, cache), identities))
  }
  const usable = start ? day >= start.起算日 : day >= today
  const { 来路, 大脑模型 } = usable ? usageOfFamily(fileOf(place, day, cache), identities) : { 来路: [], 大脑模型: [] }
  const 分身 = memberRows(family)
  return { 身份: owner, 来路, 大脑模型, 三十天, ...(分身 ? { 分身 } : {}) }
}

function selfCheckSummary(place: Place, now: Date): 自检概要 {
  const self = loadSelfCheck(place)
  const warnings = Array.isArray(self.警告) ? self.警告 : []
  const nowMs = now.getTime()
  const recent = warnings.filter((w) => {
    const t = Date.parse(String(w?.时间 ?? ''))
    return Number.isFinite(t) && t <= nowMs && t >= nowMs - DAY_MS
  })
  let last: string | undefined
  let lastMs = -Infinity
  for (const w of warnings) {
    const t = Date.parse(String(w?.时间 ?? ''))
    if (Number.isFinite(t) && t > lastMs) {
      lastMs = t
      last = String(w.时间)
    }
  }
  return {
    扫过吗: (self.扫库?.累计次数 ?? 0) > 0,
    最近一次毫秒: self.扫库?.最近毫秒 ?? 0,
    最近一次峰值字节: self.扫库?.最近峰值字节 ?? 0,
    最近24小时警告数: recent.length,
    ...(last ? { 最近一条警告时间: last } : {})
  }
}

/** 单跑一个函数时（测试、以后别的调用）也每个日文件只读一次。 */
export function readRange(place: Place, end: string, now: Date): 日点[] {
  const today = beijingDay(now)
  return rangeFrom(place, clampEnd(end, today), today, readStart(place), new Map())
}

export function readDay(place: Place, day: string, now: Date): 日详情 {
  const today = beijingDay(now)
  return dayFrom(place, day, today, readStart(place), new Map(), cloneAttribution(place))
}

export function readEmployee(place: Place, identity: string, end: string, now: Date, day = end): 展开信息 {
  const today = beijingDay(now)
  const 最后 = clampEnd(end, today)
  return employeeFrom(place, identity, 最后, today, readStart(place), day, new Map(), cloneAttribution(place))
}

export function readUsagePage(place: Place, 查询: 用量查询, opts: { now: Date; 名册?: 名册结果; 证据?: Map<string, CloneSessionEvidence[]> }): 用量页 {
  const today = beijingDay(opts.now)
  const start = readStart(place)
  const end = clampEnd(查询?.范围末, today)
  // 一次请求共用一份日文件缓存和一份分身归属：柱子、选中天、员工展开出自同一份快照
  const cache: DayCache = new Map()
  const attr = cloneAttribution(place, opts.证据)
  const 范围 = rangeFrom(place, end, today, start, cache)
  const 选中日 = 范围.find((p) => p.日期 === 查询?.选中日)?.日期 ?? 范围.at(-1)?.日期 ?? end
  const 选中天 = dayFrom(place, 选中日, today, start, cache, attr, opts.名册)
  const open = typeof 查询?.展开员工 === 'string' && 选中天.员工.some((e) => e.身份 === 查询.展开员工) ? 查询.展开员工 : undefined
  return {
    今天: today,
    ...(start ? { 起算时刻: start.起算时刻, 起算日: start.起算日 } : {}),
    范围,
    选中天,
    ...(open ? { 展开: employeeFrom(place, open, end, today, start, 选中日, cache, attr, opts.名册) } : {}),
    名册: opts.名册 ?? { 读不出: true, 名单: [] },
    自检: selfCheckSummary(place, opts.now)
  }
}