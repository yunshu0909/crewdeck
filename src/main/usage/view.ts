import fs from 'node:fs'
import type { Place } from '../paths'
import { BRAIN_NAMES, type BrainId } from '../../shared/types'
import type { 名册结果, 大脑模型项, 大脑总量, 展开信息, 员工总量, 日点, 日详情, 来路名, 来路项, 用量查询, 用量页, 自检概要 } from '../../shared/usage'
import { beijingDay, readDayFile, settingsFile } from './day'
import { loadSelfCheck } from './selfcheck'
import { fourTotal, normalizeFour, type DayBrain, type DayEmployee, type DayFile } from './types'

// 用量页只读聚合：只读 用量/日/*.json、用量/设置.json、用量/自检.json。
// 这里一个文件都不写：不建目录、不改写、不补扫。
//
// 一次请求里每个日文件只读一次（DayCache）：后台扫库会定期整份替换日文件，
// 分开重读会把同一天的旧总量和新员工排行拼在一起（比如占比超过 100%）。
// 柱子、选中天、员工展开都从这份缓存派生，保证是一份快照。

const DAY_MS = 24 * 60 * 60 * 1000
const ROUTE_ORDER: 来路名[] = ['主对话', '后台帮手', '子代理', '另起命令行']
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

function detailFrom(place: Place, day: string, p: 日点, file: DayFile | undefined): 日详情 {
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
  const 员工: 员工总量[] = []
  for (const [身份, e] of Object.entries(file.员工 ?? {})) {
    const emp = e as DayEmployee
    const total = fourTotal(normalizeFour(emp?.合计))
    if (total > 0) 员工.push({ 身份, 名字: typeof emp?.名字 === 'string' ? emp.名字 : 身份, 总量: total })
    for (const [brain, b] of Object.entries(emp?.大脑 ?? {})) {
      const n = fourTotal(normalizeFour((b as DayBrain)?.合计))
      if (n > 0) byBrain.set(brain, (byBrain.get(brain) ?? 0) + n)
    }
  }
  const 大脑: 大脑总量[] = [...byBrain.entries()]
    .map(([brain, total]) => ({ 大脑: brain as BrainId, 名字: brainName(brain), 总量: total }))
    .sort((a, b) => b.总量 - a.总量 || a.名字.localeCompare(b.名字, 'zh'))
  员工.sort((a, b) => b.总量 - a.总量 || a.名字.localeCompare(b.名字, 'zh'))
  return { ...base, 大脑, 员工, ...(定稿时刻 ? { 定稿时刻 } : {}), ...(从时刻 ? { 从时刻 } : {}) }
}

function rangeFrom(place: Place, end: string, today: string, start: { 起算日: string } | undefined, cache: DayCache): 日点[] {
  const out: 日点[] = []
  for (let i = 29; i >= 0; i--) out.push(pointOf(place, addDays(end, -i), today, start, cache))
  return out
}

function dayFrom(place: Place, day: string, today: string, start: { 起算日: string } | undefined, cache: DayCache): 日详情 {
  const p = pointOf(place, day, today, start, cache)
  const file = start && day < start.起算日 ? undefined : fileOf(place, day, cache)
  return detailFrom(place, day, p, file)
}

/** 某天某员工用在哪：来路按会话小计分组，大脑·模型按员工明细跨来路合并。 */
function usageOf(place: Place, identity: string, day: string, cache: DayCache): { 来路: 来路项[]; 大脑模型: 大脑模型项[] } {
  const file = fileOf(place, day, cache)
  if (!file) return { 来路: [], 大脑模型: [] }
  const sessions = Array.isArray(file.会话小计) ? file.会话小计 : []
  const byRoute = new Map<来路名, { 会话数: number; 总量: number }>()
  for (const s of sessions) {
    if (s?.员工身份 !== identity) continue
    const n = typeof s.总量 === 'number' && Number.isFinite(s.总量) ? s.总量 : fourTotal(normalizeFour(s))
    if (n <= 0) continue
    const route: 来路名 = typeof s.层级 === 'number' && s.层级 >= 2 ? '子代理' : (s.来路 as 来路名)
    if (!ROUTE_ORDER.includes(route)) continue
    const cur = byRoute.get(route) ?? { 会话数: 0, 总量: 0 }
    cur.会话数 += 1
    cur.总量 += n
    byRoute.set(route, cur)
  }
  const 来路: 来路项[] = ROUTE_ORDER.filter((r) => (byRoute.get(r)?.会话数 ?? 0) > 0).map((名) => ({ 名, ...byRoute.get(名)! }))
  const emp = file.员工?.[identity]
  const byModel = new Map<string, 大脑模型项>()
  for (const [brain, b] of Object.entries(emp?.大脑 ?? {})) {
    for (const [模型, routes] of Object.entries((b as DayBrain)?.模型 ?? {})) {
      let n = 0
      for (const leaf of Object.values(routes ?? {})) n += fourTotal(normalizeFour(leaf))
      if (n <= 0) continue
      const key = `${brain}\0${模型}`
      const cur = byModel.get(key)
      if (cur) cur.总量 += n
      else byModel.set(key, { 大脑: brain as BrainId, 名字: brainName(brain), 模型, 总量: n })
    }
  }
  const 大脑模型 = [...byModel.values()].sort((a, b) => b.总量 - a.总量 || a.名字.localeCompare(b.名字, 'zh') || a.模型.localeCompare(b.模型, 'zh'))
  return { 来路, 大脑模型 }
}

function employeeFrom(
  place: Place,
  identity: string,
  end: string,
  today: string,
  start: { 起算日: string } | undefined,
  day: string,
  cache: DayCache
): 展开信息 {
  const 三十天: number[] = []
  for (let i = 29; i >= 0; i--) {
    const d = addDays(end, -i)
    if (start ? d < start.起算日 : d < today) {
      三十天.push(0)
      continue
    }
    const emp = fileOf(place, d, cache)?.员工?.[identity]
    三十天.push(emp ? fourTotal(normalizeFour(emp.合计)) : 0)
  }
  const usable = start ? day >= start.起算日 : day >= today
  const { 来路, 大脑模型 } = usable ? usageOf(place, identity, day, cache) : { 来路: [], 大脑模型: [] }
  return { 身份: identity, 来路, 大脑模型, 三十天 }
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
  return dayFrom(place, day, today, readStart(place), new Map())
}

export function readEmployee(place: Place, identity: string, end: string, now: Date, day = end): 展开信息 {
  const today = beijingDay(now)
  const 最后 = clampEnd(end, today)
  return employeeFrom(place, identity, 最后, today, readStart(place), day, new Map())
}

export function readUsagePage(place: Place, 查询: 用量查询, opts: { now: Date; 名册?: 名册结果 }): 用量页 {
  const today = beijingDay(opts.now)
  const start = readStart(place)
  const end = clampEnd(查询?.范围末, today)
  // 一次请求共用一份日文件缓存：柱子、选中天、员工展开出自同一份快照
  const cache: DayCache = new Map()
  const 范围 = rangeFrom(place, end, today, start, cache)
  const 选中日 = 范围.find((p) => p.日期 === 查询?.选中日)?.日期 ?? 范围.at(-1)?.日期 ?? end
  const 选中天 = dayFrom(place, 选中日, today, start, cache)
  const open = typeof 查询?.展开员工 === 'string' && 选中天.员工.some((e) => e.身份 === 查询.展开员工) ? 查询.展开员工 : undefined
  return {
    今天: today,
    ...(start ? { 起算时刻: start.起算时刻, 起算日: start.起算日 } : {}),
    范围,
    选中天,
    ...(open ? { 展开: employeeFrom(place, open, end, today, start, 选中日, cache) } : {}),
    名册: opts.名册 ?? { 读不出: true, 名单: [] },
    自检: selfCheckSummary(place, opts.now)
  }
}