import fs from 'node:fs'
import path from 'node:path'
import type { Place } from '../paths'
import {
  ALGORITHM_VERSION,
  TIMEZONE,
  addFour,
  emptyFour,
  fourTotal,
  normalizeFour,
  sameFour,
  sessionKey,
  subFour,
  withoutCacheRead,
  type DayBrain,
  type DayFile,
  type DaySession,
  type DayStatus,
  type Four,
  type LateRecord,
  type Leaf,
  type RawFields,
  type SessionBucket,
  type UsageRoute,
  type UsageState
} from './types'
import type { BrainId } from '../../shared/types'

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

// 整个进程共用一个：每次新建都在 ICU 里攒几十 KB 原生内存、回收很晚，
// 进程账几千行时扫库峰值被顶到近 300 MB（#48）。
const BEIJING = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  hourCycle: 'h23'
})

function parts(date: Date): { y: string; m: string; d: string; h: number } {
  const p = BEIJING.formatToParts(date)
  const get = (type: string) => p.find((x) => x.type === type)?.value ?? '00'
  return { y: get('year'), m: get('month'), d: get('day'), h: Number(get('hour')) }
}

/** 北京时间那一天（YYYY-MM-DD）。 */
export function beijingDay(input: Date | number | string = Date.now()): string {
  const date = input instanceof Date ? input : new Date(input)
  if (Number.isNaN(date.getTime())) return ''
  const x = parts(date)
  return `${x.y}-${x.m}-${x.d}`
}

/** 北京时间几点（0–23），定稿看这个。 */
export function beijingHour(input: Date | number = Date.now()): number {
  const date = input instanceof Date ? input : new Date(input)
  if (Number.isNaN(date.getTime())) return 0
  return parts(date).h
}

export const usageDir = (place: Place): string => path.join(place.state, '用量')
export const ledgerFile = (place: Place): string => path.join(usageDir(place), '会话账.jsonl')
export const processLedgerFile = (place: Place): string => path.join(usageDir(place), '进程账.jsonl')
export const stateFile = (place: Place): string => path.join(usageDir(place), '状态.json')
export const settingsFile = (place: Place): string => path.join(usageDir(place), '设置.json')
export const selfCheckFile = (place: Place): string => path.join(usageDir(place), '自检.json')
export const brainProcessFile = (place: Place): string => path.join(usageDir(place), '大脑进程.json')
export const dayFile = (place: Place, day: string): string => path.join(usageDir(place), '日', `${day}.json`)

export function ensureUsageDir(place: Place): void {
  const dir = usageDir(place)
  fs.mkdirSync(path.join(dir, '日'), { recursive: true, mode: 0o700 })
  try {
    fs.chmodSync(dir, 0o700)
    fs.chmodSync(path.join(dir, '日'), 0o700)
  } catch {
    // 权限改不了不影响读
  }
}

/** 先写临时文件再改名，宁可丢这一轮，也不留半份。 */
export function atomicWrite(file: string, text: string, mode = 0o600): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  try {
    fs.writeFileSync(tmp, text, { mode })
    fs.renameSync(tmp, file)
    try {
      fs.chmodSync(file, mode)
    } catch {
      // 权限改不了不影响内容
    }
  } finally {
    try {
      fs.rmSync(tmp, { force: true })
    } catch {
      // 临时文件清不掉不要紧
    }
  }
}

export function emptyState(): UsageState {
  return {
    版本: 1,
    文件: {},
    会话桶: {},
    父子: {},
    claude: {},
    codex: {},
    dsh: {},
    agy: {},
    覆盖: {},
    迟到: {},
    定稿: {},
    命令行: {},
    codexMeta: {}
  }
}

export function loadState(place: Place): UsageState {
  try {
    const text = fs.readFileSync(stateFile(place), 'utf8')
    const raw = JSON.parse(text) as Partial<UsageState>
    if (raw?.版本 !== 1) throw new Error('状态版本不对')
    const s = emptyState()
    // 旧版缺的块按空的算，不因为少一块就把整份状态丢掉。
    if (raw.文件 && typeof raw.文件 === 'object') s.文件 = raw.文件
    if (raw.会话桶 && typeof raw.会话桶 === 'object') s.会话桶 = raw.会话桶
    if (raw.父子 && typeof raw.父子 === 'object') s.父子 = raw.父子
    if (raw.claude && typeof raw.claude === 'object') s.claude = raw.claude
    if (raw.codex && typeof raw.codex === 'object') s.codex = raw.codex
    if (raw.dsh && typeof raw.dsh === 'object') s.dsh = raw.dsh
    if (raw.agy && typeof raw.agy === 'object') s.agy = raw.agy
    if (raw.覆盖 && typeof raw.覆盖 === 'object') s.覆盖 = raw.覆盖
    if (raw.迟到 && typeof raw.迟到 === 'object') s.迟到 = raw.迟到
    if (raw.定稿 && typeof raw.定稿 === 'object') s.定稿 = raw.定稿
    if (raw.命令行 && typeof raw.命令行 === 'object') s.命令行 = raw.命令行
    if (raw.codexMeta && typeof raw.codexMeta === 'object') s.codexMeta = raw.codexMeta
    return s
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyState()
    throw error
  }
}

export function saveState(place: Place, state: UsageState): void {
  atomicWrite(stateFile(place), JSON.stringify(state))
}

export interface ContributionMeta {
  员工: string
  员工身份: string
  名字: string
  大脑: BrainId
  会话号: string
  来路: UsageRoute
  层级?: number
  上一层?: string
  记录根目录?: string
  文件?: string
}

export interface LateInfo {
  时间?: string
  模型?: string
  原因?: string
}

function bucketOf(state: UsageState, meta: ContributionMeta): SessionBucket {
  const key = sessionKey(meta.大脑, meta.会话号)
  let bucket = state.会话桶[key]
  if (!bucket) {
    bucket = {
      员工: meta.员工,
      员工身份: meta.员工身份,
      名字: meta.名字,
      大脑: meta.大脑,
      会话号: meta.会话号,
      来路: meta.来路,
      层级: meta.层级 ?? 1,
      ...(meta.上一层 ? { 上一层: meta.上一层 } : {}),
      ...(meta.记录根目录 ? { 记录根目录: meta.记录根目录 } : {}),
      ...(meta.文件 ? { 文件: meta.文件 } : {}),
      天: {}
    }
    state.会话桶[key] = bucket
  } else {
    // 改名、换路之后用新的可读信息；会话号还是同一个。
    bucket.名字 = meta.名字 || bucket.名字
    bucket.员工 = meta.员工 || bucket.员工
    bucket.来路 = bucket.来路 ?? meta.来路
    bucket.层级 = Math.min(bucket.层级, meta.层级 ?? 1)
    if (meta.上一层) bucket.上一层 = meta.上一层
    if (meta.记录根目录) bucket.记录根目录 = meta.记录根目录
    if (meta.文件) bucket.文件 = meta.文件
  }
  return bucket
}

/**
 * 加一笔用量。已定稿的日子不改数字，只记迟到记录。
 * @returns 是否真的加进了当天数字
 */
export function contribute(
  state: UsageState,
  meta: ContributionMeta,
  day: string,
  model: string,
  usage: Four,
  raw?: RawFields,
  late?: LateInfo
): boolean {
  if (fourTotal(usage) <= 0) return false
  const fixed = state.定稿[day]
  if (fixed) {
    pushLate(state, meta, day, model || '未知模型', usage, late)
    return false
  }
  const bucket = bucketOf(state, meta)
  const byModel = bucket.天[day] ?? (bucket.天[day] = {})
  const key = model || '未知模型'
  const leaf = byModel[key]
  if (leaf) {
    const next = addFour(leaf, usage)
    leaf.输入 = next.输入
    leaf.缓存读 = next.缓存读
    leaf.缓存写 = next.缓存写
    leaf.输出 = next.输出
    if (raw) {
      const merged = mergeRaw(leaf.原始, raw)
      if (merged) leaf.原始 = merged
    }
  } else {
    byModel[key] = { ...usage, ...(raw ? { 原始: raw } : {}) }
  }
  return true
}

/** 更正/撤回一笔（同一 message 更快照、同一 step 更大快照时用）。定稿日不动。 */
export function removeContribution(
  state: UsageState,
  meta: ContributionMeta,
  day: string,
  model: string,
  usage: Four,
  raw?: RawFields
): boolean {
  if (state.定稿[day] || fourTotal(usage) <= 0) return false
  const bucket = state.会话桶[sessionKey(meta.大脑, meta.会话号)]
  const byModel = bucket?.天[day]
  if (!byModel) return false
  const leaf = byModel[model || '未知模型']
  if (!leaf) return false
  const next = subFour(leaf, usage)
  if (sameFour(next, emptyFour())) delete byModel[model || '未知模型']
  else {
    leaf.输入 = next.输入
    leaf.缓存读 = next.缓存读
    leaf.缓存写 = next.缓存写
    leaf.输出 = next.输出
    if (raw && leaf.原始) {
      for (const [key, value] of Object.entries(raw)) {
        const before = leaf.原始[key]
        if (typeof before === 'number' && typeof value === 'number') {
          const left = before - value
          if (left > 0) leaf.原始[key] = left
          else delete leaf.原始[key]
        }
      }
    }
  }
  return true
}

function pushLate(state: UsageState, meta: ContributionMeta, day: string, model: string, usage: Four, late?: LateInfo): void {
  const list = state.迟到[day] ?? (state.迟到[day] = [])
  list.push({
    时间: late?.时间 ?? new Date().toISOString(),
    会话号: meta.会话号,
    员工: meta.员工,
    员工身份: meta.员工身份,
    名字: meta.名字,
    大脑: meta.大脑,
    来路: meta.来路,
    模型: model,
    天: day,
    四项: { ...usage },
    原因: late?.原因 ?? '定稿后又收到更晚的记录'
  })
}

export function lateRecord(
  state: UsageState,
  day: string,
  record: {
    员工: string
    员工身份: string
    名字: string
    大脑: BrainId
    会话号?: string
    来路: UsageRoute
    模型: string
    时间: string
    四项: Four
    原因: string
  }
): void {
  const list = state.迟到[day] ?? (state.迟到[day] = [])
  list.push({ ...record, 天: day })
}

export function bucketDayUsage(bucket: SessionBucket, day: string): Four {
  const out = emptyFour()
  for (const leaf of Object.values(bucket.天[day] ?? {})) {
    out.输入 += leaf.输入
    out.缓存读 += leaf.缓存读
    out.缓存写 += leaf.缓存写
    out.输出 += leaf.输出
  }
  return out
}

export function dayHasUsage(state: UsageState, day: string): boolean {
  return Object.values(state.会话桶).some((b) => fourTotal(bucketDayUsage(b, day)) > 0)
}

export function dayStatusFor(state: UsageState, day: string): Exclude<DayStatus['状态'], '未定稿'> {
  const fixed = state.定稿[day]
  if (fixed) return fixed.状态
  if (dayHasUsage(state, day)) {
    const used = Object.values(state.会话桶).filter((b) => fourTotal(bucketDayUsage(b, day)) > 0)
    if (used.length && used.every((b) => b.源已不在)) return '按最后一次快照存档'
    if (used.some((b) => b.源已不在)) return '部分源已不在'
    return '完整'
  }
  return state.覆盖[day] ? '当天没有用量' : '没统计到'
}

/** 原始字段按数字相加，别让后一笔同名字段覆盖整日的数。 */
export function mergeRaw(target: RawFields | undefined, raw: RawFields | undefined): RawFields | undefined {
  if (!raw) return target
  const out: RawFields = { ...(target ?? {}) }
  for (const [key, value] of Object.entries(raw)) {
    const before = out[key]
    if (typeof before === 'number' && typeof value === 'number') out[key] = before + value
    else out[key] = value
  }
  return out
}

function leafPlus(target: Leaf, add: Four, raw?: RawFields): void {
  target.输入 += add.输入
  target.缓存读 += add.缓存读
  target.缓存写 += add.缓存写
  target.输出 += add.输出
  const merged = mergeRaw(target.原始, raw)
  if (merged) target.原始 = merged
}

export function buildDayFile(state: UsageState, day: string, at: string, from?: string): DayFile {
  const status: DayStatus['状态'] = state.定稿[day]?.状态 ?? '未定稿'
  const employees: DayFile['员工'] = {}
  const total = emptyFour()
  const sessions: DaySession[] = []

  for (const bucket of Object.values(state.会话桶)) {
    const byModel = bucket.天[day]
    if (!byModel) continue
    const subtotal = emptyFour()
    let employee = employees[bucket.员工身份]
    if (!employee) {
      employee = { 名字: bucket.名字, 大脑: {}, 合计: emptyFour() }
      employees[bucket.员工身份] = employee
    }
    employee.名字 = bucket.名字 || employee.名字
    const brain: DayBrain = employee.大脑[bucket.大脑] ?? (employee.大脑[bucket.大脑] = { 模型: {}, 合计: emptyFour() })
    for (const [model, leaf] of Object.entries(byModel)) {
      const four = normalizeFour(leaf)
      if (fourTotal(four) <= 0) continue
      const byRoute: Record<string, Leaf> = brain.模型[model] ?? (brain.模型[model] = {})
      const target = byRoute[bucket.来路] ?? (byRoute[bucket.来路] = emptyFour())
      leafPlus(target, four, leaf.原始)
      leafPlus(brain.合计, four, leaf.原始)
      leafPlus(employee.合计, four, leaf.原始)
      leafPlus(total, four, leaf.原始)
      subtotal.输入 += four.输入
      subtotal.缓存读 += four.缓存读
      subtotal.缓存写 += four.缓存写
      subtotal.输出 += four.输出
    }
    if (fourTotal(subtotal) <= 0) continue
    const sum = fourTotal(subtotal)
    sessions.push({
      会话号: bucket.会话号,
      员工: bucket.员工,
      员工身份: bucket.员工身份,
      名字: bucket.名字,
      大脑: bucket.大脑,
      来路: bucket.来路,
      层级: bucket.层级,
      ...(bucket.上一层 ? { 上一层: bucket.上一层 } : {}),
      输入: subtotal.输入,
      缓存读: subtotal.缓存读,
      缓存写: subtotal.缓存写,
      输出: subtotal.输出,
      总量: sum,
      不含缓存读: withoutCacheRead(subtotal),
      最后看到: state.覆盖[day]?.最后 ?? at
    })
  }

  const 认下 = state.命令行[day]?.认下 ?? 0
  const 没认出 = state.命令行[day]?.没认出 ?? 0
  return {
    日期: day,
    时区: TIMEZONE,
    算法版本: ALGORITHM_VERSION,
    状态: status,
    ...(state.定稿[day]?.定稿时刻 ? { 定稿时刻: state.定稿[day]!.定稿时刻 } : {}),
    ...(from ? { 从时刻: from } : {}),
    更新时间: at,
    员工: employees,
    总计: total,
    会话小计: sessions.sort((a, b) => (a.员工身份 + a.会话号).localeCompare(b.员工身份 + b.会话号)),
    另起命令行: { 认下, 没认出 },
    迟到记录: state.迟到[day] ?? []
  }
}

export function writeDayFile(place: Place, day: string, at: string, state: UsageState, from?: string): DayFile {
  ensureUsageDir(place)
  const file = buildDayFile(state, day, at, from)
  atomicWrite(dayFile(place, day), JSON.stringify(file))
  return file
}

export function readDayFile(place: Place, day: string): DayFile | undefined {
  try {
    return JSON.parse(fs.readFileSync(dayFile(place, day), 'utf8')) as DayFile
  } catch {
    return undefined
  }
}

export function finalizeDay(state: UsageState, day: string, at: string): Exclude<DayStatus['状态'], '未定稿'> | undefined {
  if (state.定稿[day]) return state.定稿[day]!.状态
  const status = dayStatusFor(state, day)
  state.定稿[day] = { 定稿时刻: at, 状态: status }
  return status
}
