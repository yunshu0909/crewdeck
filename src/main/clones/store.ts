import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { BRAIN_IDS, type BrainId } from '../../shared/types'
import { currentBrain, employeeIdentity, setCurrentBrain } from '../brains/current'
import { appendEntry, forEachLogEntry } from '../conversation/log'
import { SETTINGS_FILE, readBrainSettings } from '../employees/brain-settings'
import { noticeEmployee } from '../employees/moved'
import type { EmployeeRecord } from '../employees/store'
import { createInside, readInside, safePath } from '../employees/writer'
import { listMemory } from '../memory/store'
import { employeeDirOf, isSafeId, rootDirs, rootKey, type Place } from '../paths'

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const PREFIX = '.clone-'

export function isClone(id: string): boolean {
  return id.startsWith(PREFIX)
}

interface Clone {
  uuid: string
  number: number
  opened: string
  identity: string
}

interface Group {
  identity: string
  firstMemory?: string
  clones: Clone[]
  deleting?: { ownerPath: string; instancePaths: string[] }
}

interface Roster {
  version: 1
  owners: Record<string, Group>
}

export interface CloneTarget {
  id: string
  dir: string
  ownerId: string
  ownerDir: string
  number: number
  identity: string
}

/** 一个分身永久记下的归属：分身身份、主人、界面显示号、开出时间、用过的会话。
 *  每个分身按身份单独存一个文件：开新分身和扫老分身同时落盘也不会互相盖掉；关掉、删文件夹都不删。 */
/** 一个分身永久记下的归属：分身身份、主人、界面显示号、开出时间。每个分身按身份单独存一个文件。 */
export interface CloneOwnerRecord {
  分身: string
  分身身份: string
  主人: string
  主人身份: string
  编号?: number
  名字?: string
  开于?: string
  /** 旧版写在归属文件里的会话；新会话证据单独存，见 CloneSessionEvidence。 */
  会话?: Array<{ 大脑?: BrainId; 会话号: string; 来路?: UsageRoute; 时间?: string; 子代理?: boolean }>
}

/** 一条会话证据：这个分身用过的「大脑＋会话号」。一个会话一个文件，幂等、互不覆盖。 */
export interface CloneSessionEvidence {
  大脑?: BrainId
  会话号: string
  来路?: UsageRoute
  时间?: string
  子代理?: boolean
}

type UsageRoute = '主对话' | '后台帮手' | '另起命令行'

const ROUTES: UsageRoute[] = ['主对话', '后台帮手', '另起命令行']

const isBrainId = (v: unknown): v is BrainId => typeof v === 'string' && (BRAIN_IDS as readonly string[]).includes(v)
const isRoute = (v: unknown): v is UsageRoute => typeof v === 'string' && (ROUTES as string[]).includes(v)

function attributionDir(place: Place): string {
  return path.join(place.state, '分身', '归属')
}

function attributionFile(place: Place, identity: string): string {
  const hash = crypto.createHash('sha256').update(identity).digest('hex').slice(0, 32)
  return path.join(attributionDir(place), hash + '.json')
}

function evidenceRoot(place: Place): string {
  return path.join(place.state, '分身', '会话')
}

function evidenceDir(place: Place, identity: string): string {
  const hash = crypto.createHash('sha256').update(identity).digest('hex').slice(0, 32)
  return path.join(evidenceRoot(place), hash)
}

const dirCache = new Map<string, { mtimeMs: number; files: string[] }>()
const fileCache = new Map<string, { mtimeMs: number; size: number; key: string; entry: CloneSessionEvidence }>()

function evidenceFile(place: Place, identity: string, brain: BrainId | undefined, session: string): string {
  const hash = crypto.createHash('sha256').update(`${brain ?? 'archive'}:${session}`).digest('hex').slice(0, 32)
  return path.join(evidenceDir(place, identity), hash + '.json')
}

function archiveMarkerFile(place: Place, identity: string): string {
  const hash = crypto.createHash('sha256').update(identity).digest('hex').slice(0, 32)
  return path.join(place.state, '分身', '归档', hash + '.json')
}

/** 旧的对话归档只补读一次：读完留个记号，之后每轮扫库和关停都不再整份重读。 */
function archiveRead(place: Place, identity: string): boolean {
  try {
    const st = fs.lstatSync(archiveMarkerFile(place, identity))
    return st.isFile() && !st.isSymbolicLink()
  } catch {
    return false
  }
}

function archiveLockDir(place: Place, identity: string): string {
  const hash = crypto.createHash('sha256').update(identity).digest('hex').slice(0, 32)
  return path.join(place.state, '分身', '归档', hash + '.lock')
}

/** 拿「读这份归档」的锁：两个进程同时遇到同一份归档，只有一个整读。 */
function claimArchive(place: Place, identity: string): boolean {
  if (archiveRead(place, identity)) return false
  const dir = archiveLockDir(place, identity)
  fs.mkdirSync(path.dirname(dir), { recursive: true })
  const take = (): boolean => {
    try {
      fs.mkdirSync(dir)
      try { fs.writeFileSync(path.join(dir, '进程号'), String(process.pid), { mode: 0o600 }) } catch { /* 进程号写不下也能靠时间兜底 */ }
      return true
    } catch (err) {
      return (err as NodeJS.ErrnoException).code !== 'EEXIST' ? false : false
    }
  }
  if (take()) return true
  // 拿不到：先看锁的主人还在不在。扫库子进程被超时杀掉会留下锁，不能让人等满十分钟。
  try {
    const pid = Number(fs.readFileSync(path.join(dir, '进程号'), 'utf8'))
    if (Number.isSafeInteger(pid) && pid > 1) {
      let alive = true
      try { process.kill(pid, 0) } catch { alive = false }
      if (!alive) {
        fs.rmSync(dir, { recursive: true, force: true })
        return take()
      }
      return false
    }
    // 还没写进程号的新锁：给几秒，别误删正常在读的。
    if (Date.now() - fs.statSync(dir).mtimeMs < 5_000) return false
    fs.rmSync(dir, { recursive: true, force: true })
    return take()
  } catch {
    // 锁刚好没了：再试一次拿
    return take()
  }
}

function markArchiveRead(place: Place, identity: string): void {
  const file = archiveMarkerFile(place, identity)
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify({ 读完: true }) + '\n', { mode: 0o600, flag: 'wx' })
    fs.renameSync(tmp, file)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

function finishArchive(place: Place, identity: string, ok: boolean): void {
  if (ok) {
    try { markArchiveRead(place, identity) } catch { /* 标记没写下，下轮再读一次，不丢证据 */ }
  }
  fs.rmSync(archiveLockDir(place, identity), { recursive: true, force: true })
}

/** 只补读一次一份旧归档：拿锁、逐行流过、归属逐条存成功才标完成；失败撤锁下轮重试。
 *  同一份归档被关停和扫库同时遇到时，没拿到锁的一方等对方读完，不重复整读。 */
export async function rememberCloneArchive(place: Place, clone: Pick<CloneTarget, 'dir' | 'identity'>): Promise<boolean> {
  if (archiveRead(place, clone.identity)) return true
  const deadline = Date.now() + 150_000
  for (;;) {
    if (archiveRead(place, clone.identity)) return true
    if (claimArchive(place, clone.identity)) {
      // 拿锁前可能刚好被另一个进程读完、写好完成记号：不再整读一遍。
      if (archiveRead(place, clone.identity)) {
        fs.rmSync(archiveLockDir(place, clone.identity), { recursive: true, force: true })
        return true
      }
      let ok = false
      try {
        const read = await forEachLogEntry(clone.dir, (entry) => {
          if (typeof entry.会话 !== 'string' || !entry.会话) return
          rememberCloneSessionByIdentity(place, clone.identity, undefined, entry.会话, '主对话')
        })
        ok = read.ok
      } catch {
        ok = false
      }
      finishArchive(place, clone.identity, ok)
      return ok
    }
    if (Date.now() >= deadline) return false
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

/** 扫库/关停前的补读：只补读还没标完成的旧归档；逐个流过，不把所有归档同时拿在手里。 */
export async function syncCloneArchives(place: Place, onlyOwner?: string): Promise<void> {
  const base = rootDirs(place.root).employees
  let entries: fs.Dirent[]
  try {
    const st = fs.lstatSync(base)
    if (!st.isDirectory() || st.isSymbolicLink()) return
    entries = fs.readdirSync(base, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || !entry.isDirectory() || entry.isSymbolicLink()) continue
    if (onlyOwner && entry.name !== onlyOwner) continue
    const clonesDir = path.join(base, entry.name, '分身')
    let items: fs.Dirent[]
    try {
      const st = fs.lstatSync(clonesDir)
      if (!st.isDirectory() || st.isSymbolicLink()) continue
      items = fs.readdirSync(clonesDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const item of items) {
      if (item.name.startsWith('.') || !item.isDirectory() || item.isSymbolicLink() || !UUID.test(item.name)) continue
      const dir = path.join(clonesDir, item.name)
      let identity: string
      try { identity = employeeIdentity(dir) } catch { continue }
      await rememberCloneArchive(place, { dir, identity })
    }
  }
}

function validOwnerRecord(o: unknown): o is CloneOwnerRecord {
  if (!o || typeof o !== 'object') return false
  const x = o as Record<string, unknown>
  const uuid = typeof x.分身 === 'string' && x.分身.startsWith(PREFIX) ? x.分身.slice(PREFIX.length) : ''
  if (!UUID.test(uuid) || typeof x.分身身份 !== 'string' || !x.分身身份 || !isSafeId(x.主人) || typeof x.主人身份 !== 'string' || !x.主人身份) return false
  if (x.编号 !== undefined && (typeof x.编号 !== 'number' || !Number.isSafeInteger(x.编号) || x.编号 < 2)) return false
  if (x.名字 !== undefined && typeof x.名字 !== 'string') return false
  if (x.开于 !== undefined && (typeof x.开于 !== 'string' || !Number.isFinite(Date.parse(x.开于)))) return false
  if (x.会话 !== undefined) {
    if (!Array.isArray(x.会话)) return false
    if (x.会话.some((item) => {
      const y = item as Record<string, unknown>
      return !y || typeof y !== 'object' || (y.大脑 !== undefined && !isBrainId(y.大脑)) || typeof y.会话号 !== 'string' || !y.会话号
    })) return false
  }
  return true
}

function validEvidence(o: unknown): o is { 分身身份: string; 大脑?: BrainId; 会话号: string; 来路?: UsageRoute; 时间?: string; 子代理?: boolean } {
  if (!o || typeof o !== 'object') return false
  const x = o as Record<string, unknown>
  return typeof x.分身身份 === 'string' && !!x.分身身份 && (x.大脑 === undefined || isBrainId(x.大脑)) &&
    typeof x.会话号 === 'string' && !!x.会话号 && (x.来路 === undefined || isRoute(x.来路)) &&
    (x.时间 === undefined || (typeof x.时间 === 'string' && Number.isFinite(Date.parse(x.时间)))) &&
    (x.子代理 === undefined || typeof x.子代理 === 'boolean')
}

function sameRecord(a: CloneOwnerRecord, b: CloneOwnerRecord): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

function normalizeRecord(o: CloneOwnerRecord): CloneOwnerRecord {
  return {
    分身: o.分身,
    分身身份: o.分身身份,
    主人: o.主人,
    主人身份: o.主人身份,
    ...(o.编号 !== undefined ? { 编号: o.编号 } : {}),
    ...(o.名字 ? { 名字: o.名字 } : {}),
    ...(o.开于 ? { 开于: o.开于 } : {}),
    ...(o.会话?.length ? { 会话: o.会话 } : {})
  }
}

function readOwnerFile(place: Place, identity: string): CloneOwnerRecord | undefined {
  try {
    const file = attributionFile(place, identity)
    const st = fs.lstatSync(file)
    if (!st.isFile() || st.isSymbolicLink()) return undefined
    const o = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
    return validOwnerRecord(o) ? normalizeRecord(o) : undefined
  } catch {
    return undefined
  }
}

/** 读全部归属；坏文件跳过。读的时候不补、不写。 */
export function readCloneOwners(place: Place): CloneOwnerRecord[] {
  let names: string[]
  try {
    const dir = attributionDir(place)
    const st = fs.lstatSync(dir)
    if (!st.isDirectory() || st.isSymbolicLink()) return []
    names = fs.readdirSync(dir)
  } catch {
    return []
  }
  const byIdentity = new Map<string, CloneOwnerRecord>()
  for (const name of names.sort()) {
    if (name.startsWith('.') || !name.endsWith('.json')) continue
    const file = path.join(attributionDir(place), name)
    try {
      const st = fs.lstatSync(file)
      if (!st.isFile() || st.isSymbolicLink()) continue
      const o = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
      if (validOwnerRecord(o)) byIdentity.set(o.分身身份, normalizeRecord(o))
    } catch {
      // 一个坏了不影响别的
    }
  }
  return [...byIdentity.values()]
}

function writeOwnerFile(place: Place, record: CloneOwnerRecord): void {
  const dir = attributionDir(place)
  fs.mkdirSync(dir, { recursive: true })
  try { fs.chmodSync(dir, 0o700) } catch { /* 权限改不了不影响内容 */ }
  const file = attributionFile(place, record.分身身份)
  const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(record) + '\n', { mode: 0o600, flag: 'wx' })
    fs.renameSync(tmp, file)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

/** 归属信息按分身身份合并；只动主人/显示号/开出时间，不碰会话证据（那个一个会话一个文件）。 */
function mergeOwnerRecord(place: Place, record: CloneOwnerRecord): CloneOwnerRecord {
  const before = readOwnerFile(place, record.分身身份)
  const next = normalizeRecord({
    分身: record.分身,
    分身身份: record.分身身份,
    主人: record.主人,
    主人身份: record.主人身份,
    编号: record.编号 ?? before?.编号,
    名字: record.名字 ?? before?.名字,
    开于: record.开于 ?? before?.开于,
    ...(before?.会话?.length ? { 会话: before.会话 } : {})
  })
  if (!before || !sameRecord(before, next)) writeOwnerFile(place, next)
  return next
}

function employeeNameOf(dir: string): string | undefined {
  try {
    const text = readInside(dir, '员工.json')
    if (text === undefined) return undefined
    const o = JSON.parse(text) as { 名字?: unknown }
    return typeof o?.名字 === 'string' && o.名字.trim() ? o.名字.trim() : undefined
  } catch {
    return undefined
  }
}

function cloneSessionState(place: Place, dir: string, identity: string): { 大脑: BrainId; 会话号: string } | undefined {
  let real: string
  try {
    real = fs.realpathSync(dir)
  } catch {
    return undefined
  }
  const file = path.join(place.state, '会话', `${crypto.createHash('sha256').update(real).digest('hex').slice(0, 32)}.json`)
  try {
    const st = fs.lstatSync(file)
    if (!st.isFile() || st.isSymbolicLink()) return undefined
    const o = JSON.parse(fs.readFileSync(file, 'utf8')) as { 脑?: unknown; 会话?: unknown; 身份?: unknown }
    if (o?.身份 !== identity || !isBrainId(o.脑) || typeof o.会话 !== 'string' || !o.会话) return undefined
    return { 大脑: o.脑, 会话号: o.会话 }
  } catch {
    return undefined
  }
}

/** 这个分身文件夹后台活台账里记过的会话。 */
function cloneTaskSessions(dir: string): Array<{ 大脑: BrainId; 会话号: string }> {
  try {
    const file = path.join(dir, '活', '台账.json')
    const st = fs.lstatSync(file)
    if (!st.isFile() || st.isSymbolicLink()) return []
    const book = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      活?: Array<{ 会话?: { brain?: unknown; id?: unknown } }>
    }
    const out: Array<{ 大脑: BrainId; 会话号: string }> = []
    for (const task of Array.isArray(book?.活) ? book.活 : []) {
      const brain = task?.会话?.brain
      const id = task?.会话?.id
      if (isBrainId(brain) && typeof id === 'string' && id) out.push({ 大脑: brain, 会话号: id })
    }
    return out
  } catch {
    return []
  }
}

function cloneMarkdown(dir: string): { 编号?: number; 开于?: string } {
  try {
    const file = path.join(dir, '分身.md')
    const st = fs.lstatSync(file)
    if (!st.isFile() || st.isSymbolicLink()) return {}
    const text = fs.readFileSync(file, 'utf8')
    const lines = text.split('\n')
    const head = /^#\s*.+?\s*·\s*(\d+)\s*$/.exec(lines[0] ?? '')
    const opened = /开出时间[:：]\s*(\S+)/.exec(text) ?? /开于时间[:：]\s*(\S+)/.exec(text)
    const ms = opened ? Date.parse(opened[1]!) : NaN
    const number = head ? Number(head[1]) : undefined
    return {
      ...(number !== undefined && Number.isSafeInteger(number) && number >= 2 ? { 编号: number } : {}),
      ...(Number.isFinite(ms) ? { 开于: new Date(ms).toISOString() } : {})
    }
  } catch {
    return {}
  }
}

/** 一条会话证据一个文件；已存在就不覆盖；原来没记时间的，后来拿到原时间可以补上。
 *  两个写入者同时记同一会话，落盘内容相同。 */
function writeEvidence(place: Place, identity: string, brain: BrainId | undefined, session: string, route: UsageRoute, at?: Date, 子代理?: boolean): void {
  const dir = evidenceDir(place, identity)
  const file = evidenceFile(place, identity, brain, session)
  try {
    const st = fs.lstatSync(file)
    if (st.isFile() && !st.isSymbolicLink()) {
      const before = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
      if (validEvidence(before) && (before.时间 || !at) && (before.子代理 || !子代理)) return
    }
  } catch {
    // 还没记过
  }
  fs.mkdirSync(dir, { recursive: true })
  try { fs.chmodSync(dir, 0o700) } catch { /* 权限改不了不影响内容 */ }
  const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify({ 分身身份: identity, ...(brain ? { 大脑: brain } : {}), 会话号: session, 来路: route, ...(at ? { 时间: at.toISOString() } : {}), ...(子代理 ? { 子代理: true } : {}) }) + '\n', { mode: 0o600, flag: 'wx' })
    fs.renameSync(tmp, file)
    try {
      // 让这个身份目录的缓存失效；下一次查询只解析新增/变化的文件。
      const dir = evidenceDir(place, identity)
      fs.utimesSync(dir, new Date(), new Date())
      dirCache.delete(dir)
      fileCache.delete(file)
      try {
        fs.mkdirSync(evidenceRoot(place), { recursive: true })
        fs.appendFileSync(path.join(evidenceRoot(place), '.version'), `${process.pid}:${Date.now()}:${crypto.randomUUID()}\n`, { mode: 0o600 })
      } catch {
        // 版本没写下：主进程下一次按文件元数据增量判断
      }
    } catch {
      // 目录时间改不了：下一次查询按文件时间/大小自己判断
    }
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

/** 真正逐份读证据；同步调用方（扫描器）当次拿到完整结果。 */
export function readCloneSessionEvidence(place: Place): Map<string, CloneSessionEvidence[]> {
  return collectCloneSessionEvidence(place)
}

/** 证据文件总份数；主进程只用来决定要不要交给独立进程读。 */
export function evidenceCount(place: Place): number {
  let count = 0
  try {
    for (const dir of fs.readdirSync(evidenceRoot(place), { withFileTypes: true })) {
      if (dir.name.startsWith('.') || !dir.isDirectory() || dir.isSymbolicLink()) continue
      try { count += fs.readdirSync(path.join(evidenceRoot(place), dir.name)).length } catch { /* 读不了按 0 份 */ }
      if (count > 200) break
    }
  } catch {
    return 0
  }
  return count
}

/** 主进程和扫库子进程共享的版本戳；子进程写证据后变化，主进程据此作废旧页。 */
export function evidenceVersion(place: Place): string {
  try {
    const st = fs.statSync(path.join(evidenceRoot(place), '.version'))
    return `${st.size}:${st.mtimeMs}`
  } catch {
    return 'none'
  }
}

/** 独立证据进程用：返回可结构化克隆的数组。 */
export function cloneEvidenceArray(place: Place): Array<{ 身份: string; 证据: CloneSessionEvidence[] }> {
  return [...collectCloneSessionEvidence(place)].map(([身份, 证据]) => ({ 身份, 证据 }))
}
/** 当前所有证据文件路径；主进程用来只读新增的那几份。 */
export function evidenceFileList(place: Place): string[] {
  const out: string[] = []
  try {
    for (const dir of fs.readdirSync(evidenceRoot(place), { withFileTypes: true })) {
      if (dir.name.startsWith('.') || !dir.isDirectory() || dir.isSymbolicLink()) continue
      const sub = path.join(evidenceRoot(place), dir.name)
      let files: string[]
      try { files = fs.readdirSync(sub) } catch { continue }
      for (const name of files) {
        if (name.startsWith('.') || !name.endsWith('.json')) continue
        out.push(path.join(sub, name))
      }
    }
  } catch {
    // 没有证据目录就空
  }
  return out
}

/** 只读新增的证据文件，已有的按路径跳过；用于主进程增量合并，不重读全库。 */
export function readNewCloneSessionEvidence(place: Place, known: Set<string>): { 证据: Map<string, CloneSessionEvidence[]>; 文件: string[] } {
  const out = new Map<string, CloneSessionEvidence[]>()
  const files: string[] = []
  for (const file of evidenceFileList(place)) {
    if (known.has(file)) continue
    try {
      const st = fs.lstatSync(file)
      if (!st.isFile() || st.isSymbolicLink()) continue
      const o = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
      if (!validEvidence(o)) continue
      const list = out.get(o.分身身份) ?? []
      list.push({ ...(o.大脑 ? { 大脑: o.大脑 } : {}), 会话号: o.会话号, ...(o.来路 ? { 来路: o.来路 } : {}), ...(o.时间 ? { 时间: o.时间 } : {}), ...(o.子代理 ? { 子代理: true } : {}) })
      out.set(o.分身身份, list)
      files.push(file)
    } catch {
      // 这次没读成功的文件不登记为已读，留给下次重试
    }
  }
  return { 证据: out, 文件: files }
}


function collectCloneSessionEvidence(place: Place): Map<string, CloneSessionEvidence[]> {
  const root = evidenceRoot(place)
  const out = new Map<string, CloneSessionEvidence[]>()
  let dirs: fs.Dirent[]
  try {
    const st = fs.lstatSync(root)
    if (!st.isDirectory() || st.isSymbolicLink()) return out
    dirs = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return out
  }
  for (const dir of dirs) {
    if (dir.name.startsWith('.') || !dir.isDirectory() || dir.isSymbolicLink()) continue
    const sub = path.join(root, dir.name)
    let files: string[]
    let dirMtime = 0
    try {
      dirMtime = fs.statSync(sub).mtimeMs
      const cachedDir = dirCache.get(sub)
      if (cachedDir && cachedDir.mtimeMs === dirMtime) {
        files = cachedDir.files
      } else {
        files = fs.readdirSync(sub).sort()
        dirCache.set(sub, { mtimeMs: dirMtime, files })
      }
    } catch {
      continue
    }
    for (const name of files) {
      if (name.startsWith('.') || !name.endsWith('.json')) continue
      const file = path.join(sub, name)
      try {
        const st = fs.lstatSync(file)
        if (!st.isFile() || st.isSymbolicLink()) continue
        const cached = fileCache.get(file)
        let entry: CloneSessionEvidence
        let key: string
        if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
          entry = cached.entry
          key = cached.key
        } else {
          const o = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
          if (!validEvidence(o)) continue
          key = o.分身身份
          entry = { ...(o.大脑 ? { 大脑: o.大脑 } : {}), 会话号: o.会话号, ...(o.来路 ? { 来路: o.来路 } : {}), ...(o.时间 ? { 时间: o.时间 } : {}), ...(o.子代理 ? { 子代理: true } : {}) }
          fileCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, key, entry })
        }
        const list = out.get(key) ?? []
        list.push(entry)
        out.set(key, list)
      } catch {
        // 一条坏了不影响别的
      }
    }
  }
  return out
}

/** 开分身时记一笔归属；失败由调用方决定要不要中止。 */
export function rememberCloneOwner(place: Place, clone: CloneTarget, opts: { 名字?: string; 开于?: string } = {}): void {
  mergeOwnerRecord(place, {
    分身: clone.id,
    分身身份: clone.identity,
    主人: clone.ownerId,
    主人身份: employeeIdentity(clone.ownerDir),
    编号: clone.number,
    ...(opts.名字 ? { 名字: opts.名字 } : {}),
    ...(opts.开于 ? { 开于: opts.开于 } : {})
  })
}

/** 记下这个分身用过的会话号；关掉、删文件夹后旧主对话也能认回来。 */
export function rememberCloneSessionByIdentity(place: Place, identity: string, brain: BrainId | undefined, session: string, route: UsageRoute = '主对话', at?: Date, 子代理?: boolean): void {
  writeEvidence(place, identity, brain, session, route, at, 子代理)
}

export function rememberCloneSession(place: Place, clone: CloneTarget, brain: BrainId | undefined, session: string, route: UsageRoute = '主对话', at?: Date, 子代理?: boolean): void {
  rememberCloneSessionByIdentity(place, clone.identity, brain, session, route, at, 子代理)
}

/** 这个分身文件夹里还留着的会话证据：上次用的主对话 + 后台活台账里的会话。 */
export function rememberCloneSessionsFromDir(place: Place, clone: Pick<CloneTarget, 'dir' | 'identity'>): void {
  try {
    const session = cloneSessionState(place, clone.dir, clone.identity)
    if (session) rememberCloneSessionByIdentity(place, clone.identity, session.大脑, session.会话号, '主对话')
  } catch {
    // 记不下下一轮再试
  }
  try {
    for (const task of cloneTaskSessions(clone.dir)) {
      rememberCloneSessionByIdentity(place, clone.identity, task.大脑, task.会话号, '后台帮手')
    }
  } catch {
    // 同上
  }
}

export interface CloneAttribution {
  名单: CloneOwnerRecord[]
  按身份: Map<string, CloneOwnerRecord>
  /** 大脑+会话号 → 分身；用来把升级前记在本人名下的旧主对话、子代理认回分身。 */
  按会话: Map<string, CloneOwnerRecord>
  /** 只知道会话号、不知道大脑的旧归档证据（例：旧版答题时记下的会话号）。 */
  按会话号: Map<string, CloneOwnerRecord>
}

function attachEvidence(records: CloneOwnerRecord[], evidence: Map<string, CloneSessionEvidence[]>): CloneOwnerRecord[] {
  return records.map((record) => {
    const list = evidence.get(record.分身身份) ?? []
    if (!list.length && !record.会话?.length) return record
    const seen = new Set<string>()
    const sessions: Array<{ 大脑?: BrainId; 会话号: string; 来路?: UsageRoute; 时间?: string; 子代理?: boolean }> = []
    for (const item of [...(record.会话 ?? []), ...list]) {
      const key = `${item.大脑}:${item.会话号}`
      if (seen.has(key)) continue
      seen.add(key)
      sessions.push({ ...(item.大脑 ? { 大脑: item.大脑 } : {}), 会话号: item.会话号, ...(item.来路 ? { 来路: item.来路 } : {}), ...(item.时间 ? { 时间: item.时间 } : {}), ...(item.子代理 ? { 子代理: true } : {}) })
    }
    return normalizeRecord({ ...record, ...(sessions.length ? { 会话: sessions } : {}) })
  })
}

/** 只读：归属文件 + 会话证据 + 当前分身名单。当前名单里有的，即使归属文件还没写出来也能认。 */
export function cloneAttribution(place: Place, 证据?: Map<string, CloneSessionEvidence[]>): CloneAttribution {
  const byIdentity = new Map<string, CloneOwnerRecord>()
  for (const record of readCloneOwners(place)) byIdentity.set(record.分身身份, record)
  try {
    const roster = read(place)
    for (const [ownerId, group] of Object.entries(roster.owners)) {
      let ownerDir = ''
      try {
        ownerDir = employeeDirOf(place, ownerId)
        if (employeeIdentity(ownerDir) !== group.identity) continue
      } catch {
        continue
      }
      const name = employeeNameOf(ownerDir)
      for (const clone of group.clones) {
        const before = byIdentity.get(clone.identity)
        byIdentity.set(clone.identity, normalizeRecord({
          分身: PREFIX + clone.uuid,
          分身身份: clone.identity,
          主人: ownerId,
          主人身份: group.identity,
          编号: clone.number,
          名字: before?.名字 ?? name,
          开于: clone.opened,
          ...(before?.会话?.length ? { 会话: before.会话 } : {})
        }))
      }
    }
  } catch {
    // 名单读不出：照归属文件
  }
  const records = attachEvidence([...byIdentity.values()], 证据 ?? readCloneSessionEvidence(place))
  const list = records.sort((a, b) =>
    a.主人.localeCompare(b.主人, 'zh') ||
    (a.编号 ?? Number.MAX_SAFE_INTEGER) - (b.编号 ?? Number.MAX_SAFE_INTEGER) ||
    (a.开于 ?? '').localeCompare(b.开于 ?? '') ||
    a.分身身份.localeCompare(b.分身身份)
  )
  const bySession = new Map<string, CloneOwnerRecord>()
  const bySessionNoBrain = new Map<string, CloneOwnerRecord>()
  for (const record of list) {
    for (const item of record.会话 ?? []) {
      if (item.大脑) {
        const key = `${item.大脑}\0${item.会话号}`
        if (!bySession.has(key)) bySession.set(key, record)
      } else if (!bySessionNoBrain.has(item.会话号)) {
        bySessionNoBrain.set(item.会话号, record)
      }
    }
  }
  return { 名单: list, 按身份: new Map(list.map((x) => [x.分身身份, x])), 按会话: bySession, 按会话号: bySessionNoBrain }
}

/** 扫库补归属：当前名单 + 员工/分身 下每个真实目录 + 分身.md 的显示号和开出时间 + 会话证据。
 *  归属一个分身一份文件、会话一条一个文件，幂等；同时开新分身和补老分身不会互相覆盖。 */
export function syncCloneAttributions(place: Place, onlyOwner?: string): void {
  let roster: Roster = { version: 1, owners: {} }
  try { roster = read(place) } catch { /* 名单坏了：照目录补 */ }
  const base = rootDirs(place.root).employees
  let entries: fs.Dirent[]
  try {
    const st = fs.lstatSync(base)
    if (!st.isDirectory() || st.isSymbolicLink()) return
    entries = fs.readdirSync(base, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || !entry.isDirectory() || entry.isSymbolicLink()) continue
    const ownerId = entry.name
    if (!isSafeId(ownerId)) continue
    if (onlyOwner && ownerId !== onlyOwner) continue
    const ownerDir = path.join(base, ownerId)
    let ownerIdentity: string
    try { ownerIdentity = employeeIdentity(ownerDir) } catch { continue }
    const group = roster.owners[ownerId] && roster.owners[ownerId].identity === ownerIdentity ? roster.owners[ownerId] : undefined
    const ownerName = employeeNameOf(ownerDir)
    for (const clone of group?.clones ?? []) {
      try {
        mergeOwnerRecord(place, {
          分身: PREFIX + clone.uuid,
          分身身份: clone.identity,
          主人: ownerId,
          主人身份: ownerIdentity,
          编号: clone.number,
          ...(ownerName ? { 名字: ownerName } : {}),
          开于: clone.opened
        })
        const dir = path.join(ownerDir, '分身', clone.uuid)
        rememberCloneSessionsFromDir(place, { dir, identity: clone.identity })
      } catch {
        // 这一笔补不上不影响别的
      }
    }
    const clonesDir = path.join(ownerDir, '分身')
    let items: fs.Dirent[]
    try {
      const st = fs.lstatSync(clonesDir)
      if (!st.isDirectory() || st.isSymbolicLink()) continue
      items = fs.readdirSync(clonesDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const item of items) {
      if (item.name.startsWith('.') || !item.isDirectory() || item.isSymbolicLink() || !UUID.test(item.name)) continue
      const dir = path.join(clonesDir, item.name)
      let identity: string
      try { identity = employeeIdentity(dir) } catch { continue }
      const active = group?.clones.find((clone) => clone.uuid === item.name && clone.identity === identity)
      const before = readOwnerFile(place, identity)
      const md = cloneMarkdown(dir)
      try {
        mergeOwnerRecord(place, {
          分身: PREFIX + item.name,
          分身身份: identity,
          主人: ownerId,
          主人身份: ownerIdentity,
          编号: active?.number ?? before?.编号 ?? md.编号,
          ...(ownerName ? { 名字: ownerName } : before?.名字 ? { 名字: before.名字 } : {}),
          开于: active?.opened ?? before?.开于 ?? md.开于
        })
        rememberCloneSessionsFromDir(place, { dir, identity })
      } catch {
        // 同上
      }
    }
  }
}

function fileOf(place: Place): string {
  const key = crypto.createHash('sha256').update(rootKey(place)).digest('hex')
  return path.join(place.state, '分身', key + '.json')
}

function read(place: Place): Roster {
  try {
    const value = JSON.parse(fs.readFileSync(fileOf(place), 'utf8')) as Roster
    if (value?.version !== 1 || !value.owners || typeof value.owners !== 'object' || Array.isArray(value.owners)) {
      throw new Error('分身名单格式不对')
    }
    for (const [id, group] of Object.entries(value.owners)) {
      if (!isSafeId(id) || typeof group?.identity !== 'string' || !Array.isArray(group.clones) ||
          group.clones.some((c) => !UUID.test(c?.uuid) || !Number.isSafeInteger(c.number) || c.number < 2 ||
            typeof c.opened !== 'string' || typeof c.identity !== 'string')) throw new Error('分身名单有一条读不出')
    }
    return value
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, owners: {} }
    throw err
  }
}

function save(place: Place, roster: Roster): void {
  const file = fileOf(place)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = file + '.' + crypto.randomUUID() + '.tmp'
  try {
    fs.writeFileSync(temp, JSON.stringify(roster) + '\n', { flag: 'wx' })
    fs.renameSync(temp, file)
  } finally {
    fs.rmSync(temp, { force: true })
  }
}

function groupOf(roster: Roster, ownerId: string, ownerDir: string): Group | undefined {
  const group = Object.hasOwn(roster.owners, ownerId) ? roster.owners[ownerId] : undefined
  return group?.identity === employeeIdentity(ownerDir) ? group : undefined
}

function target(ownerId: string, ownerDir: string, clone: Clone): CloneTarget {
  const dir = safePath(ownerDir, path.join('分身', clone.uuid))
  if (!fs.lstatSync(dir).isDirectory() || clone.identity !== employeeIdentity(dir)) throw new Error('这个分身的文件夹已换')
  return { id: PREFIX + clone.uuid, dir, ownerId, ownerDir, number: clone.number, identity: clone.identity }
}

export function listClones(place: Place, ownerId: string, ownerDir: string): CloneTarget[] {
  try {
    return (groupOf(read(place), ownerId, ownerDir)?.clones ?? [])
      .toSorted((a, b) => a.number - b.number)
      .flatMap((clone) => {
        try { return [target(ownerId, ownerDir, clone)] } catch { return [] }
      })
  } catch {
    return []
  }
}

export function findClone(place: Place, id: string): CloneTarget {
  const uuid = id.slice(PREFIX.length)
  if (!isClone(id) || !UUID.test(uuid)) throw new Error('分身编号不对')
  for (const [ownerId, group] of Object.entries(read(place).owners)) {
    const clone = group.clones.find((c) => c.uuid === uuid)
    if (!clone) continue
    const ownerDir = employeeDirOf(place, ownerId)
    if (group.identity === employeeIdentity(ownerDir)) return target(ownerId, ownerDir, clone)
  }
  throw new Error('这个分身已经关掉了')
}

/** 本人已经在跑的会话从第一次开分身时的位置接着读共享记忆。 */
export function memoryBaseline(place: Place, id: string, dir: string): string | undefined {
  try {
    return groupOf(read(place), id, dir)?.firstMemory
  } catch {
    return undefined
  }
}

export function openClone(place: Place, owner: EmployeeRecord): CloneTarget {
  if (!owner.config || isClone(owner.id)) throw new Error('只能从本人开分身')
  const roster = read(place)
  const group = groupOf(roster, owner.id, owner.dir) ?? {
    identity: employeeIdentity(owner.dir),
    firstMemory: listMemory(owner.dir, 1).at(-1)?.文件 ?? '',
    clones: []
  }
  const used = new Set(group.clones.map((clone) => clone.number))
  let number = 2
  while (used.has(number)) number++
  const uuid = crypto.randomUUID()
  const opened = new Date()
  const dir = safePath(owner.dir, path.join('分身', uuid), { makeParents: true })
  fs.mkdirSync(dir)
  try {
    const identity = employeeIdentity(dir)
    const brain = currentBrain(place.state, owner.dir, owner.config)
    createInside(dir, SETTINGS_FILE, JSON.stringify(readBrainSettings(owner.dir), null, 2) + '\n')
    setCurrentBrain(place.state, dir, brain, undefined, identity)
    noticeEmployee(place.state, dir, false)
    createInside(dir, '分身.md', `# ${owner.config.名字} · ${number}\n\n开出时间：${opened.toISOString()}\n`)
    appendEntry(dir, '标记', `从「${owner.config.名字}」开出来的分身 · 记忆、做事方法和本人是同一份`, opened, { 分身开场: true })
    const clone = { uuid, number, opened: opened.toISOString(), identity }
    rememberCloneOwner(
      place,
      { id: PREFIX + uuid, dir, ownerId: owner.id, ownerDir: owner.dir, number, identity },
      { ...(owner.config?.名字 ? { 名字: owner.config.名字 } : {}), 开于: opened.toISOString() }
    )
    roster.owners = { ...roster.owners, [owner.id]: { ...group, clones: [...group.clones, clone] } }
    save(place, roster)
    return { id: PREFIX + uuid, dir, ownerId: owner.id, ownerDir: owner.dir, number, identity }
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true })
    throw err
  }
}

/** 提交关停只释放名单中的显示号，实例目录是对话档案。 */
export function closeClone(place: Place, clone: CloneTarget): void {
  // 关掉前把这一段的归属和会话号留下：接着扫库/被删文件夹后，旧用量仍认得回主人和这个分身。
  try {
    rememberCloneOwner(place, clone, { ...(safeOwnerName(clone.ownerDir) ? { 名字: safeOwnerName(clone.ownerDir)! } : {}) })
    rememberCloneSessionsFromDir(place, clone)
  } catch {
    // 归属记不下也不挡关闭；下一轮扫库照目录还能补
  }
  const roster = read(place)
  const group = groupOf(roster, clone.ownerId, clone.ownerDir)
  if (!group) throw new Error('分身所属的员工已换')
  group.clones = group.clones.filter((c) => PREFIX + c.uuid !== clone.id)
  save(place, roster)
}

function safeOwnerName(dir: string): string | undefined {
  return employeeNameOf(dir)
}

/** 删除本人前核对实例目录。目录暂时读不出时保留原名单。 */
export function clonesForRemoval(place: Place, id: string, dir: string): CloneTarget[] {
  return (groupOf(read(place), id, dir)?.clones ?? []).map((clone) => target(id, dir, clone))
}

export function markOwnerRemoval(place: Place, id: string, dir: string): string | undefined {
  const roster = read(place)
  const group = groupOf(roster, id, dir)
  if (!group) return undefined
  group.deleting = {
    ownerPath: fs.realpathSync(dir),
    instancePaths: group.clones.map((clone) => target(id, dir, clone).dir)
  }
  save(place, roster)
  return group.identity
}

/** 清掉删除意图；只处理同一个员工文件夹，不能误清同名后来者。 */
export function settleOwnerRemoval(place: Place, id: string, identity: string, removed: boolean): void {
  const roster = read(place)
  const group = roster.owners[id]
  if (group?.identity !== identity || !group.deleting) return
  if (removed) delete roster.owners[id]
  else delete group.deleting
  save(place, roster)
}

export function interruptedRemovals(place: Place): Array<{ id: string; identity: string; clones: CloneTarget[] }> {
  const roster = read(place)
  const base = path.join(place.root, '员工')
  const realBase = fs.realpathSync(base)
  const visible = new Set(fs.readdirSync(base))
  return Object.entries(roster.owners).flatMap(([id, group]) => {
    const intent = group.deleting
    if (!intent || visible.has(id) || intent.ownerPath !== path.join(realBase, id)) return []
    try {
      fs.lstatSync(path.join(base, id))
      return []
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return []
    }
    const clones = group.clones.map((item) => ({
      id: PREFIX + item.uuid, dir: path.join(intent.ownerPath, '分身', item.uuid),
      ownerId: id, ownerDir: intent.ownerPath, number: item.number, identity: item.identity
    }))
    if (!Array.isArray(intent.instancePaths) || clones.some((clone) => !intent.instancePaths.includes(clone.dir))) return []
    return [{ id, identity: group.identity, clones }]
  })
}
