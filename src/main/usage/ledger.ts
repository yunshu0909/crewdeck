import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { BRAIN_IDS, type BrainId } from '../../shared/types'
import { employeeIdentity } from '../brains/current'
import { cloneAttribution, findClone, isClone, listClones, rememberCloneSession, rememberCloneSessionByIdentity, syncCloneAttributions, type CloneOwnerRecord, type CloneTarget } from '../clones/store'
import { listEmployees, readEmployee } from '../employees/store'
import type { Place } from '../paths'
import { atomicWrite, brainProcessFile, ensureUsageDir, ledgerFile } from './day'
import { ingestReceipts, receiptsDir } from './receipts'
import type { BrainProcessEntry, BrainProcessNote, LedgerEntry, SessionBucket, SessionNote, UsageRoute, UsageState } from './types'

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

function ledgerEntries(text: string): LedgerEntry[] {
  const out: LedgerEntry[] = []
  const seen = new Set<string>()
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

/** 读会话账；重复写的按「大脑+会话号」只留第一行。坏行跳过。 */
export function readLedger(place: Place): LedgerEntry[] {
  try {
    return ledgerEntries(fs.readFileSync(ledgerFile(place), 'utf8'))
  } catch {
    return []
  }
}

/** 在两个进程间串行去重并追加一批已准备好的会话行。 */
export function appendSessionEntries(place: Place, entries: LedgerEntry[]): void {
  if (!entries.length) return
  ensureUsageDir(place)
  // Crewdeck 在 macOS 运行。Node 没导出 Darwin 的 O_EXLOCK；内核在 open 时取锁，close 或进程退出时自动释放。
  const O_EXLOCK = 0x20
  const flags = fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_APPEND | O_EXLOCK
  const fd = fs.openSync(ledgerFile(place), flags, 0o600)
  try {
    const text = fs.readFileSync(fd, 'utf8')
    const known = new Set(ledgerEntries(text).map((entry) => keyOf(entry.大脑, entry.会话号)))
    const lines: string[] = []
    for (const entry of entries) {
      const key = keyOf(entry.大脑, entry.会话号)
      if (known.has(key)) continue
      lines.push(JSON.stringify(entry))
      known.add(key)
    }
    if (lines.length) {
      // 崩溃留下的半行不能和重试的第一条粘在一起。旧账字节原样保留。
      const boundary = text && !text.endsWith('\n') ? '\n' : ''
      fs.appendFileSync(fd, boundary + lines.join('\n') + '\n')
    }
  } finally {
    fs.closeSync(fd)
  }
}

/** 同一大脑同一会话只记第一笔。写失败会抛给调用方。 */
export function noteSession(place: Place, note: SessionNote, at: Date = new Date()): void {
  appendSessionEntries(place, [sessionEntry(place, note, at)])
}

/** 准备一行会话账，并先把分身归属写下来以便失败后重收。 */
export function sessionEntry(place: Place, note: SessionNote, at: Date): LedgerEntry {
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
  // 先把会话证据落到分身的归属里，再写会话账：会话账同一会话只收第一笔，
  // 先记给本人、后来才认到分身时，这条证据不能跟着被丢掉；写账失败时证据也还在，下一轮能重试。
  if (isClone(note.员工)) {
    let written = false
    if (folder) {
      try {
        const clone = findClone(place, note.员工)
        rememberCloneSession(place, clone, note.大脑, note.会话号, note.来路, at, note.子代理)
        written = true
      } catch {
        // 分身已退出名单：下面按身份证据记
      }
    }
    if (!written && typeof note.员工身份 === 'string' && note.员工身份) {
      rememberCloneSessionByIdentity(place, note.员工身份, note.大脑, note.会话号, note.来路, at, note.子代理)
    }
  }
  return {
    时间: at.toISOString(),
    员工: note.员工,
    员工身份: identity,
    名字: name,
    大脑: note.大脑,
    会话号: note.会话号,
    来路: note.来路,
    ...(note.记录根目录 ? { 记录根目录: note.记录根目录 } : {}),
    ...(note.活编号 ? { 活编号: note.活编号 } : {}),
    ...(note.子代理 ? { 子代理: true } : {})
  }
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

/** 扫库前补漏：状态里的会话文件 + 各员工和分身后台活台账 + 回执。 */
export function backfillSessions(place: Place, opts: BackfillOptions = {}): LedgerEntry[] {
  const at = opts.now ?? new Date()
  // 先把分身归属补齐（当前名单 + 老文件夹 + 分身.md 的显示号/开出时间 + 会话状态）。
  try {
    syncCloneAttributions(place)
  } catch {
    // 归属补不齐不挡扫库；下一轮再补
  }
  const activeIdentities = new Set<string>()
  const existing = new Set(readLedger(place).map((entry) => `${entry.大脑}:${entry.会话号}`))
  for (const rec of listEmployees(place)) {
    if (rec.problems.length) continue
    const name = rec.config?.名字 ?? rec.id
    let identity = rec.id
    try {
      identity = employeeIdentity(rec.dir)
    } catch {
      continue
    }
    activeIdentities.add(identity)
    interface Conversation {
      dir: string
      identity: string
      员工: string
      名字: string
      clone?: CloneTarget
    }
    const conversations: Conversation[] = [
      { dir: rec.dir, identity, 员工: rec.id, 名字: name },
      ...listClones(place, rec.id, rec.dir).map((clone) => ({
        dir: clone.dir,
        identity: clone.identity,
        员工: clone.id,
        名字: `${name} · ${clone.number}`,
        clone
      }))
    ]
    for (const conversation of conversations) {
      activeIdentities.add(conversation.identity)
      // 1) 本人与分身各自上次用的会话，都记到各自的用量账（读的时候再并回本人）。
      try {
        const saved = JSON.parse(fs.readFileSync(sessionStateFile(place.state, conversation.dir), 'utf8')) as {
          脑?: unknown
          会话?: unknown
          身份?: unknown
        }
        if (isBrain(saved.脑) && typeof saved.会话 === 'string' && saved.会话 &&
            (saved.身份 === undefined || saved.身份 === conversation.identity)) {
          noteSession(place, {
            员工: conversation.员工,
            名字: conversation.名字,
            文件夹: conversation.dir,
            大脑: saved.脑,
            会话号: saved.会话,
            来路: '主对话'
          }, at)
        }
      } catch {
        // 找不到会话或补记失败均不影响其他会话。
      }
      // 2) 这个文件夹后台活台账里的会话（含晚到 turn-start 没来得及写账的）
      try {
        const book = JSON.parse(fs.readFileSync(path.join(conversation.dir, '活', '台账.json'), 'utf8')) as {
          活?: Array<{ UUID?: unknown; 会话?: { brain?: unknown; id?: unknown } }>
        }
        for (const task of Array.isArray(book?.活) ? book.活 : []) {
          const brain = task?.会话?.brain
          const id = task?.会话?.id
          if (!isBrain(brain) || typeof id !== 'string' || !id) continue
          try {
            noteSession(place, {
              员工: conversation.员工,
              名字: conversation.名字,
              文件夹: conversation.dir,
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
      // 3) 包装脚本另起审核员时留下的回执（#54）：本人和每个分身各自的回执目录。
      try {
        ingestReceipts(place, {
          员工: conversation.员工,
          名字: conversation.名字,
          员工身份: conversation.identity
        }, at)
      } catch {
        // 回执收不下不影响扫库；下一轮再收
      }
    }
  }
  // 4) 已经退出名单的分身：归属和会话证据还在。
  //    先按证据把还没入账的会话重试记一遍（关停/删除时会话账暂时写不进的，这里补）；回执目录还在的继续收。
  try {
    const attribution = cloneAttribution(place)
    for (const record of attribution.名单) {
      if (activeIdentities.has(record.分身身份)) continue
      // 回执带原来的时间：先收，跨日补记的命令行次数才落在原来那天。
      const dir = receiptsDir(place, record.分身身份)
      try {
        const st = fs.lstatSync(dir)
        if (st.isDirectory() && !st.isSymbolicLink()) {
          ingestReceipts(place, {
            员工: record.分身,
            名字: receiptNameOf(record),
            员工身份: record.分身身份
          }, at)
        }
      } catch {
        // 回执收不下不影响会话证据重试
      }
      for (const item of record.会话 ?? []) {
        // 旧归档只留了会话号、没有大脑：只用来认回显示，不重记会话账。
        if (!item.大脑) continue
        const key = `${item.大脑}:${item.会话号}`
        if (existing.has(key)) continue
        try {
          noteSession(place, {
            员工: record.分身,
            员工身份: record.分身身份,
            名字: receiptNameOf(record),
            大脑: item.大脑,
            会话号: item.会话号,
            来路: item.来路 ?? '主对话',
            ...(item.子代理 ? { 子代理: true } : {})
          }, item.时间 ? new Date(item.时间) : at)
          existing.add(key)
        } catch {
          // 还是写不进：证据留着，下一轮再试
        }
      }
    }
  } catch {
    // 归属读不出：这轮不收孤儿回执
  }
  return readLedger(place)
}

/** 扫库后把「父会话 → 分身」的关系继续传下去：子代理的会话号单独存证据，
 *  以后父会话当天已经没有用量、甚至跨日，下一层也能沿证据认回分身。 */
export function rememberCloneChains(place: Place, state: UsageState): void {
  const attribution = cloneAttribution(place)
  if (!attribution.名单.length) return
  const buckets = Object.values(state.会话桶)
  const byKey = new Map<string, SessionBucket>()
  for (const bucket of buckets) {
    const key = `${bucket.大脑}\0${bucket.会话号}`
    if (!byKey.has(key)) byKey.set(key, bucket)
  }
  const edges: Record<string, string> = { ...(state.父子 ?? {}) }
  // 旧版状态里 Codex/DSH 已扫过的中间会话只有会话自己的「上一层」，没有新父子表：升级后先照它们补。
  for (const [key, session] of Object.entries(state.codex ?? {})) {
    if (session?.上一层) edges[key] ??= session.上一层
  }
  for (const [key, session] of Object.entries(state.dsh ?? {})) {
    if (session?.上一层) edges[key] ??= session.上一层
  }
  const memo = new Map<string, string | undefined>()
  const visiting = new Set<string>()
  const resolveKey = (key: string, depth = 0): string | undefined => {
    if (memo.has(key)) return memo.get(key)
    if (depth > 50 || visiting.has(key)) return undefined
    visiting.add(key)
    const bucket = byKey.get(key)
    if (bucket) {
      const byIdentity = attribution.按身份.get(bucket.员工身份)
      if (byIdentity) {
        visiting.delete(key)
        memo.set(key, byIdentity.分身身份)
        return byIdentity.分身身份
      }
    }
    const at = key.indexOf('\0')
    const brain = at >= 0 ? key.slice(0, at) : ''
    const session = at >= 0 ? key.slice(at + 1) : key
    const bySession = attribution.按会话.get(key) ?? attribution.按会话号.get(session)
    if (bySession) {
      visiting.delete(key)
      memo.set(key, bySession.分身身份)
      return bySession.分身身份
    }
    const parent = (brain ? edges[`${brain}:${session}`] : undefined) ?? bucket?.上一层
    let found: string | undefined
    if (parent) found = resolveKey(`${brain}\0${parent}`, depth + 1)
    visiting.delete(key)
    memo.set(key, found)
    return found
  }
  for (const bucket of buckets) {
    const key = `${bucket.大脑}\0${bucket.会话号}`
    const member = resolveKey(key)
    if (!member || member === bucket.员工身份) continue
    try {
      rememberCloneSessionByIdentity(place, member, undefined, bucket.会话号, bucket.来路, undefined, bucket.层级 >= 2)
    } catch {
      // 证据写不下不影响扫库；下一轮再补
    }
  }
}

/** 关掉/删除分身之前，把还没入账的主对话和后台活会话号先记下；之后它退出名单，扫库也能接着用。 */
export function preserveCloneSessions(place: Place, clone: CloneTarget, name: string, at: Date = new Date()): void {
  // 已入账的会话先跳过：关停时不再为每条历史任务重读整本会话账。
  const known = new Set(readLedger(place).map((entry) => `${entry.大脑}:${entry.会话号}`))
  try {
    const saved = JSON.parse(fs.readFileSync(sessionStateFile(place.state, clone.dir), 'utf8')) as {
      脑?: unknown
      会话?: unknown
      身份?: unknown
    }
    if (isBrain(saved.脑) && typeof saved.会话 === 'string' && saved.会话 &&
        !known.has(`${saved.脑}:${saved.会话}`) &&
        (saved.身份 === undefined || saved.身份 === clone.identity)) {
      noteSession(place, {
        员工: clone.id,
        名字: name,
        文件夹: clone.dir,
        大脑: saved.脑,
        会话号: saved.会话,
        来路: '主对话'
      }, at)
    }
  } catch {
    // 没有会话状态或记不下：下一轮扫库照归属/回执还能补
  }
  try {
    const book = JSON.parse(fs.readFileSync(path.join(clone.dir, '活', '台账.json'), 'utf8')) as {
      活?: Array<{ UUID?: unknown; 会话?: { brain?: unknown; id?: unknown } }>
    }
    for (const task of Array.isArray(book?.活) ? book.活 : []) {
      const brain = task?.会话?.brain
      const id = task?.会话?.id
      if (!isBrain(brain) || typeof id !== 'string' || !id) continue
      if (known.has(`${brain}:${id}`)) continue
      try {
        noteSession(place, {
          员工: clone.id,
          名字: name,
          文件夹: clone.dir,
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
    // 没有台账：跳过
  }
}

function receiptNameOf(record: CloneOwnerRecord): string {
  const owner = record.名字 ?? record.主人
  return record.编号 === undefined ? `${owner}（历史分身）` : `${owner} · ${record.编号}`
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