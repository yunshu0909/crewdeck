import { RECENT_LIMIT, REPORT_LIMIT, shorten } from './daily-limits'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { employeeIdentity } from '../brains/current'
import { digest } from '../continuity/project'
import { redact } from '../conversation/redact'
import { createInside, safePath } from '../employees/writer'
import { rootKey, type Place } from '../paths'

const date = /^\d{4}-\d{2}-\d{2}$/
const folder = '记忆/日报'
const temporary = /^\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/
export type Retry = { day: string; failures: number; after: number }
export type Plan = { identity: string; from: string; pending?: string; retry?: Retry }

// 只记启用的员工。以当前资料根和文件夹身份隔离同名员工。
function settings(place: Place) {
  return path.join(place.state, '每日总结', digest(rootKey(place)) + '.json')
}

export function plans(place: Place): Map<string, Plan> {
  const file = settings(place)
  const st = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!st) return new Map()
  if (!st.isFile()) throw new Error('每日总结设置读不出来')
  const all = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, Plan>
  const entries = Object.entries(all)
  if (entries.some(([, v]) => typeof v?.identity !== 'string' || !date.test(v.from) || (v.pending !== undefined && !date.test(v.pending)) ||
    (v.retry !== undefined && (!date.test(v.retry?.day) || !Number.isSafeInteger(v.retry.failures) || v.retry.failures < 1 || !Number.isFinite(v.retry.after))))) {
    throw new Error('每日总结设置读不出来')
  }
  return new Map(entries)
}

export function savePlan(place: Place, id: string, plan?: Plan) {
  const all = plans(place)
  if (plan) all.set(id, plan)
  else if (!all.delete(id)) return
  const file = settings(place)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.' + randomUUID()
  try {
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(all)), { flag: 'wx', flush: true })
    fs.renameSync(tmp, file)
  } finally { fs.rmSync(tmp, { force: true }) }
}

export function reportDays(dir: string) {
  if (!fs.lstatSync(dir).isDirectory()) throw new Error('员工文件夹不可用')
  if (!fs.lstatSync(safePath(dir, '记忆'), { throwIfNoEntry: false })) return []
  const base = safePath(dir, folder)
  if (!fs.lstatSync(base, { throwIfNoEntry: false })) return []
  const days: string[] = []
  for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
    if (!entry.isFile()) continue
    const name = entry.name
    // publish 同步完成，不会与本进程的扫描交错。中断前若已发布，去掉临时名后正式文件仍在。
    if (temporary.test(name)) {
      try { fs.unlinkSync(safePath(dir, folder + '/' + name)) }
      catch { console.error('[crewdeck] 日报临时文件未能清理，下次再试') }
    } else if (name.endsWith('.md') && date.test(name.slice(0, -3))) days.push(name.slice(0, -3))
  }
  return days.sort().reverse()
}

export function readReport(dir: string, day: string) {
  if (!date.test(day)) throw new Error('日报日期不对')
  const file = safePath(dir, folder + '/' + day + '.md')
  let st = fs.lstatSync(file)
  if (st.isFile() && st.nlink === 2) {
    // 直接点开全文时未必刚扫描过列表。清理后仍须拒绝其他硬链接。
    reportDays(dir)
    st = fs.lstatSync(file)
  }
  if (!st.isFile() || st.nlink !== 1) throw new Error('日报不是普通文件')
  return redact(fs.readFileSync(file, 'utf8'))
}

export function recent(dir: string, days = reportDays(dir)) {
  const perReport = Math.floor((RECENT_LIMIT - 4) / 3) // 给两处分隔符留位
  return days.slice(0, 3).map(day => shorten(readReport(dir, day), perReport)).reverse().join('\n\n')
}

/** 资料面板只读：开了才带最近 3 份；读不出就抛给调用方显示读不到（不刷报错）。 */
export function peekReports(place: Place, dir: string) {
  return plans(place).get(path.basename(dir))?.identity === employeeIdentity(dir) ? recent(dir) : ''
}

export function openingReports(place: Place, dir: string) {
  try {
    if (plans(place).get(path.basename(dir))?.identity === employeeIdentity(dir)) return recent(dir)
  } catch { console.error('[crewdeck] 日报读不出来，开场先跳过') }
  return ''
}

// 先把整份写完，再原子地创建正式文件。同名文件即使在写作期间才出现也不会被替换。
export function publish(dir: string, day: string, body: string) {
  if (!date.test(day) || !body.trim() || !fs.lstatSync(dir).isDirectory()) throw new Error('日报不能写入')
  const draft = folder + '/.' + randomUUID() + '.tmp'
  const file = safePath(dir, draft, { makeParents: true })
  try {
    createInside(dir, draft, shorten(redact(body.trim()), REPORT_LIMIT - 1).trimEnd() + '\n', { flush: true })
    fs.linkSync(file, safePath(dir, folder + '/' + day + '.md'))
  } finally { fs.rmSync(file, { force: true }) }
}
