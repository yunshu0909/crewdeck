import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { BRAIN_IDS, type BrainId } from '../../shared/types'
import { employeeIdentity } from '../brains/current'
import { listClones } from '../clones/store'
import { listEmployees, readEmployee } from '../employees/store'
import type { Place } from '../paths'
import { atomicWrite, brainProcessFile, ensureUsageDir, ledgerFile } from './day'
import { ingestReceipts } from './receipts'
import type { BrainProcessEntry, BrainProcessNote, LedgerEntry, SessionNote, UsageRoute } from './types'

const ROUTES: UsageRoute[] = ['主对话', '后台帮手', '另起命令行']

const isBrain = (v: unknown): v is BrainId => typeof v === 'string' && (BRAIN_IDS as readonly string[]).includes(v)
const isRoute = (v: unknown): v is UsageRoute => typeof v === 'string' && (ROUTES as string[]).includes(v)

const keyOf = (brain: string, session: string): string => `${brain}:${session}`

function validLine(o: unknown): o is LedgerEntry {
  if (!o || typeof o !== 'object') return false
  const x = o as Record<string, unknown>
  return typeof x.时间 === 'string' && typeof x.会话号 === 'string' && x.会话号.length > 0 &&
    isBrain(x.大脑) && isRoute(x.来路) && typeof x.员工 === 'string' &&
    typeof x.员工身份 === 'string' && typeof x.名字 === 'string'
}

/** 读会话账；重复写的按「大脑+会话号」只留第一行。坏行跳过，不让一行坏掉整本账。 */
export function readLedger(place: Place): LedgerEntry[] {
  const out: LedgerEntry[] = []
  const seen = new Set<string>()
  let text = ''
  try {
    text = fs.readFileSync(ledgerFile(place), 'utf8')
  } catch {
    return out
  }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      continue
    }
    if (!validLine(parsed)) continue
    const k = keyOf(parsed.大脑, parsed.会话号)
    if (seen.has(k)) continue
    seen.add(k)
    out.push(parsed)
  }
  return out
}

function appendEntry(place: Place, entry: LedgerEntry): boolean {
  const exists = readLedger(place).some((x) => x.大脑 === entry.大脑 && x.会话号 === entry.会话号)
  if (exists) return false
  ensureUsageDir(place)
  fs.appendFileSync(ledgerFile(place), JSON.stringify(entry) + '\n', { mode: 0o600 })
  return true
}

/** 记一个员工的会话；同一大脑同一会话号只写一次。写失败会把错误抛给调用方，由调用方包 try/catch。 */
export function noteSession(place: Place, note: SessionNote, at: Date = new Date()): void {
  const folder = note.文件夹
  let identity = note.员工身份 ?? note.员工
  let name = note.名字 ?? note.员工
  if (folder) {
    try {
      identity = employeeIdentity(folder)
      if (note.名字 === undefined) {
        const rec = readEmployee(note.员工, folder)
        name = rec.config?.名字 ?? note.员工
      }
    } catch {
      // 文件夹刚被挪走：用传进来的员工编号当身份，至少会话号不丢
    }
  }
  appendEntry(place, {
    时间: at.toISOString(),
    员工: note.员工,
    员工身份: identity,
    名字: name,
    大脑: note.大脑,
    会话号: note.会话号,
    来路: note.来路,
    ...(note.记录根目录 ? { 记录根目录: note.记录根目录 } : {}),
    ...(note.活编号 ? { 活编号: note.活编号 } : {})
  })
}

function sessionStateFile(state: string, dir: string): string {
  let real = dir
  try {
    real = fs.realpathSync(dir)
  } catch {
    // 用原路径
  }
  return path.join(state, '会话', `${crypto.createHash('sha256').update(real).digest('hex').slice(0, 32)}.json`)
}

interface BackfillOptions {
  now?: Date
}

/** 扫库前补漏：状态里的会话文件 + 各员工后台活台账。 */
export function backfillSessions(place: Place, opts: BackfillOptions = {}): LedgerEntry[] {
  const at = opts.now ?? new Date()
  for (const rec of listEmployees(place)) {
    if (rec.problems.length) continue
    const name = rec.config?.名字 ?? rec.id
    let identity = rec.id
    try {
      identity = employeeIdentity(rec.dir)
    } catch {
      continue
    }
    // 1) 本人与分身各自上次用的会话，都记到本人的用量账。
    const conversations = [{ dir: rec.dir, identity }, ...listClones(place, rec.id, rec.dir)]
    for (const conversation of conversations) {
      try {
        const saved = JSON.parse(fs.readFileSync(sessionStateFile(place.state, conversation.dir), 'utf8')) as {
          脑?: unknown
          会话?: unknown
          身份?: unknown
        }
        if (isBrain(saved.脑) && typeof saved.会话 === 'string' && saved.会话 &&
            (saved.身份 === undefined || saved.身份 === conversation.identity)) {
          noteSession(place, { 员工: rec.id, 名字: name, 文件夹: rec.dir, 大脑: saved.脑, 会话号: saved.会话, 来路: '主对话' }, at)
        }
      } catch {
        // 找不到会话或补记失败均不影响其他会话。
      }
    }
    // 2) 后台活台账里的会话（含晚到 turn-start 没来得及写账的）
    try {
      const book = JSON.parse(fs.readFileSync(path.join(rec.dir, '活', '台账.json'), 'utf8')) as {
        活?: Array<{ UUID?: unknown; 会话?: { brain?: unknown; id?: unknown } }>
      }
      for (const task of Array.isArray(book?.活) ? book.活 : []) {
        const brain = task?.会话?.brain
        const id = task?.会话?.id
        if (!isBrain(brain) || typeof id !== 'string' || !id) continue
        try {
          noteSession(place, {
            员工: rec.id,
            名字: name,
            文件夹: rec.dir,
            大脑: brain,
            会话号: id,
            来路: '后台帮手',
            ...(typeof task.UUID === 'string' ? { 活编号: task.UUID } : {})
          }, at)
        } catch {
          // 同上
        }
      }
    } catch {
      // 没有台账或读不了：跳过
    }
    // 3) 包装脚本另起审核员时留下的回执（#54）
    ingestReceipts(place, { 员工: rec.id, 名字: name, 员工身份: identity }, at)
  }
  return readLedger(place)
}

/** 记员工大脑进程；同一员工同一进程号只留一条最新的。 */
export function rememberBrainProcess(place: Place, note: BrainProcessNote, at: Date = new Date()): void {
  let identity = note.员工身份 ?? note.员工
  if (note.文件夹) {
    try {
      identity = employeeIdentity(note.文件夹)
    } catch {
      // 用员工编号
    }
  }
  const saved = readBrainProcesses(place)
  const entry: BrainProcessEntry = {
    员工: note.员工,
    员工身份: identity,
    名字: note.名字 ?? note.员工,
    ...(note.文件夹 ? { 文件夹: note.文件夹 } : {}),
    大脑: note.大脑,
    进程号: note.进程号,
    ...(note.启动 ? { 启动: note.启动 } : {}),
    最后看到: at.toISOString()
  }
  const rest = saved.进程.filter((x) => !(x.员工 === entry.员工 && x.进程号 === entry.进程号 && x.大脑 === entry.大脑))
  rest.push(entry)
  atomicWrite(brainProcessFile(place), JSON.stringify({ 版本: 1, 进程: rest.slice(-200) }))
}

export function readBrainProcesses(place: Place): { 版本: 1; 进程: BrainProcessEntry[] } {
  try {
    const o = JSON.parse(fs.readFileSync(brainProcessFile(place), 'utf8')) as { 进程?: unknown }
    const list = Array.isArray(o?.进程) ? o.进程 : []
    const processes: BrainProcessEntry[] = []
    for (const x of list) {
      if (!x || typeof x !== 'object') continue
      const y = x as Record<string, unknown>
      if (typeof y.员工 !== 'string' || typeof y.进程号 !== 'number' || !Number.isInteger(y.进程号) || !isBrain(y.大脑)) continue
      processes.push({
        员工: y.员工,
        员工身份: typeof y.员工身份 === 'string' ? y.员工身份 : y.员工,
        名字: typeof y.名字 === 'string' ? y.名字 : y.员工,
        ...(typeof y.文件夹 === 'string' ? { 文件夹: y.文件夹 } : {}),
        大脑: y.大脑,
        进程号: y.进程号,
        ...(typeof y.启动 === 'string' ? { 启动: y.启动 } : {}),
        最后看到: typeof y.最后看到 === 'string' ? y.最后看到 : ''
      })
    }
    return { 版本: 1, 进程: processes }
  } catch {
    return { 版本: 1, 进程: [] }
  }
}

export function processLedgerLine(place: Place, line: Record<string, unknown>): void {
  ensureUsageDir(place)
  fs.appendFileSync(path.join(place.state, '用量', '进程账.jsonl'), JSON.stringify(line) + '\n', { mode: 0o600 })
}