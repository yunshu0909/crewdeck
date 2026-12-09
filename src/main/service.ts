import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { EmployeeConfig, EmployeeDetail, EmployeeSummary, LogEntry, OutsideItem } from '../shared/types'
import { appendEntry, readLog, readTail } from './conversation/log'
import { cloneRecord, conversationDirOf, conversationRecord } from './conversation/target'
import { listClones, openClone as createClone } from './clones/store'
import { plainLine, turnOutcome } from '../shared/outcome'
import { forgetLook, inHireOrder, looksOf, rememberOrder } from './employees/look'
import { noteHired } from './employees/hired'
import { avatarColor } from './employees/format'
import { redact } from './conversation/redact'
import { acceptGuard, checkGuard, userOnlyFiles } from './employees/guard'
import { listEmployees, readEmployee, type EmployeeRecord } from './employees/store'
import { readInside } from './employees/writer'
import { forBrain, localEntry } from './handoff/build'
import { softwareStatus } from './employees/extras'
import { allowedBrains, currentBrain, employeeIdentity } from './brains/current'
import { noticeEmployee } from './employees/moved'
import { createFromTemplate } from './employees/template'
import { hire as hireDraft, listDrafts as draftList, scanDrafts as draftScan } from './employees/drafts'
import { listMemory } from './memory/store'
import { listRoutines, readRoutines, Routines } from './routines/scheduler'
import { employeeDirOf, isSafeId, resolveWorkDir, rootDirs, rootKey, type Place } from './paths'

// 页面能做的几件事，都在这里落到文件上。和窗口、通道无关，单元测试可以直接调。

export const MAX_MESSAGE = 20000
export const HISTORY_LIMIT = 200

/** 侧栏那一句和上一轮的结果：只读对话末尾。链接员工、读不出的不给。 */
function lastWords(rec: EmployeeRecord): Pick<EmployeeSummary, '最后' | '结果'> {
  if (rec.problems.length) return {} // 设置有问题的（含链接员工）不读对话
  let tail: LogEntry[]
  try {
    tail = readTail(rec.dir)
  } catch {
    return {}
  }
  const said = [...tail].reverse().find((e) => (e.类 === '你' || e.类 === '员工') && typeof e.内容 === 'string' && ((e.内容 as string).trim() || e.附件?.length))
  const outcome = turnOutcome(tail)
  return {
    ...(said ? { 最后: { 谁: said.类 as '你' | '员工', 一句: `${said.类 === '你' ? (said.例行任务 ? '例行任务：' : '你：') : ''}${plainLine(said.内容 as string) || (said.附件?.length ? `[附件] ${said.附件.map((a) => a.名字).join('、')}` : '')}` } } : {}),
    ...(outcome ? { 结果: outcome } : {})
  }
}

function summarize(place: Place, rec: EmployeeRecord): EmployeeSummary {
  let 核对: EmployeeSummary['核对'] = { 状态: '一致' }
  let 核对凭据: string | undefined
  const problems = [...rec.problems]
  if (!problems.length) {
    try {
      const g = checkGuard(place, rec.clone?.ownerId ?? rec.id)
      核对 = g.状态 === '新来的' ? { 状态: '新来的', 文件: g.文件 } : g.状态 === '改过' ? { 状态: '改过', 变化: g.变化 } : { 状态: '一致' }
      if (g.状态 !== '一致') 核对凭据 = g.凭据
    } catch (err) {
      problems.push(`它的设置文件读不出：${(err as Error).message}`)
    }
  }
  const ownerName = rec.config?.名字 ?? rec.clone?.ownerId ?? rec.id
  const name = rec.clone ? `${ownerName} · ${rec.clone.number}` : ownerName
  return {
    id: rec.id,
    ...(rec.clone ? { 分身: { 本人: rec.clone.ownerId, 编号: rec.clone.number } } : {}),
    名字: name,
    头衔: rec.config?.头衔 ?? '',
    颜色: avatarColor(ownerName, rec.config?.颜色),
    ...(rec.config ? { 主脑: rec.config.主脑, 当前大脑: currentBrain(place.state, rec.dir, rec.config) } : {}),
    问题: problems,
    核对,
    ...(核对凭据 ? { 核对凭据 } : {}),
    ...(chiefOf(place) === rec.id ? { 总管: true, 身份: employeeIdentity(rec.dir) } : {}),
    ...lastWords(rec)
  }
}

// ── 总管：Crewdeck 默认的全能助手（办琐事、帮你招员工）──────────────────────────
// 状态里记一笔「总管是哪个文件夹」：记过就不再自动建（你删了它，不会再冒出来）

const CHIEF_FILE = '总管.json'

/** 每个数据目录各记各的（换了数据目录，那边照样建一次总管）。 */
function chiefMarks(place: Place): Record<string, string> {
  try {
    const o = JSON.parse(fs.readFileSync(path.join(place.state, CHIEF_FILE), 'utf8')) as unknown
    if (o && typeof o === 'object') return Object.fromEntries(Object.entries(o as Record<string, unknown>).filter(([, v]) => typeof v === 'string')) as Record<string, string>
  } catch {
    // 没有或坏了
  }
  return {}
}

/** 状态里记的「总管是哪个文件夹」（不一定还在）。 */
function chiefMark(place: Place): string | undefined {
  const marks = chiefMarks(place)
  return marks[rootKey(place)] ?? marks[path.resolve(place.root)]
}

/** 名册里真正能用的总管：记录指到的那个位置得是员工文件夹（链接、普通文件都不算，门是给真文件夹开的）。 */
export function chiefOf(place: Place): string | undefined {
  const id = chiefMark(place)
  if (id === undefined) return undefined
  try {
    const st = fs.lstatSync(path.join(rootDirs(place.root).employees, id))
    if (!st.isDirectory() || st.isSymbolicLink()) return undefined
  } catch {
    return undefined
  }
  return id
}

/** 总管在哪个文件夹干活（草稿就在它桌面上）；读不到就没有。 */
export function chiefDesk(place: Place): string | undefined {
  const id = chiefOf(place)
  if (!id) return undefined
  try {
    const rec = readEmployee(id, employeeDirOf(place, id))
    return rec.config ? resolveWorkDir(rec.config.工作目录, place.root) : undefined
  } catch {
    return undefined
  }
}

/** 没建过总管就照模板建一个（在这台机器上新建的，不用过目）；本来就有叫「总管」的文件夹就认它。只建一次。
 *  restore：你点了「+ 总管」要把它叫回来——有记录也照样看位置，文件夹没了就照模板重建（平时启动不会这样）。 */
export function ensureChief(place: Place, templatesDir: string, opts: { restore?: boolean } = {}): boolean {
  // 这里有记录就说明建过了（哪怕文件夹被你删了、手改成链接了）：平时启动尊重删除，不再自动建
  if (!opts.restore && chiefMark(place) !== undefined) return false
  ensureRoot(place)
  const folder = '总管'
  const target = path.join(rootDirs(place.root).employees, folder)
  let st: fs.Stats | undefined
  try {
    st = fs.lstatSync(target)
  } catch {
    st = undefined
  }
  let created = false
  if (!st) {
    createFromTemplate(place, path.join(templatesDir, '总管'), folder)
    noticeEmployee(place.state, employeeDirOf(place, folder), false)
    created = true
  } else if (!st.isDirectory() || st.isSymbolicLink()) {
    // 同名的是普通文件或链接：不认、也不记，清掉以后下次再建（平时启动静默跳过；叫回来要说清怎么办）
    if (opts.restore) throw new Error('「总管」那个位置不是员工文件夹（是一个链接或普通文件）：先把它挪走再叫回来')
    return false
  }
  fs.mkdirSync(place.state, { recursive: true })
  const file = path.join(place.state, CHIEF_FILE)
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, JSON.stringify({ ...chiefMarks(place), [rootKey(place)]: folder }))
  fs.renameSync(tmp, file)
  return created
}

/** 能不能删这位员工：总管不能删。 */
export function assertRemovable(place: Place, id: string): void {
  employeeDirOf(place, id)
  if (chiefOf(place) === id) throw new Error('总管不能删')
}

/** 你在档案里给员工改名：只改员工.json 的「名字」；是你在窗口里改的，不用再过目。设置正等你过目时先过目。 */
export function rename(place: Place, id: string, 名字: unknown): EmployeeSummary[] {
  const name = typeof 名字 === 'string' ? 名字.trim() : ''
  if (!name || Array.from(name).length > 20 || /[\r\n]/.test(name)) throw new Error('名字要 1 到 20 个字、不能换行')
  const rec = record(place, id)
  if (rec.problems.length || !rec.config) throw new Error('它的设置有问题，先修好再改名')
  if (checkGuard(place, id).状态 !== '一致') throw new Error('它的设定等你看一眼：先在对话里点「用这些 / 用新的」再改名')
  const file = path.join(rec.dir, '员工.json')
  // 别的「只有你能改」的文件改名前后要一字不差：外面正好在改的，不能跟着改名一起算你过目了
  const others = () => userOnlyFiles(rec.dir).filter((f) => f !== '员工.json').map((f) => [f, readInside(rec.dir, f) ?? ''].join('\0')).join('\n')
  const before = others()
  const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
  raw.名字 = name
  const text = JSON.stringify(raw, null, 2) + '\n'
  const mode = fs.statSync(file).mode & 0o777 // 原来是什么读写权限，改完还是什么
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, text, { flag: 'wx', mode })
  fs.chmodSync(tmp, mode)
  fs.renameSync(tmp, file)
  if (fs.readFileSync(file, 'utf8') === text && others() === before) acceptGuard(place, id)
  else throw new Error('改名的同时别处也在改它的设定：名字写进去了，别的改动要你看一眼')
  return list(place)
}

/**
 * 过目用：每个「只有你能改」的文件原文（打码后），和这一次读取算出的凭据一起给出——
 * 你看到的正文和点「用这些」时核对的版本出自同一次读取。
 */
function reviewOf(
  place: Place,
  rec: EmployeeRecord
): { 要过目的文件: Array<{ 文件: string; 内容: string }>; 过目凭据?: string; 过目状态?: EmployeeDetail['过目状态'] } {
  if (rec.problems.length) return { 要过目的文件: [] }
  try {
    const g = checkGuard(place, rec.clone?.ownerId ?? rec.id)
    const dir = rec.clone?.ownerDir ?? rec.dir
    const files = userOnlyFiles(dir).map((f) => {
      const buf = fs.readFileSync(path.join(dir, f))
      const text = buf.toString('utf8')
      const ok = buf.length <= 256 * 1024 && !text.includes('\u0000')
      return { 文件: f, 内容: ok ? redact(text) : '（太大或不是文字，没法在这里显示，请在访达里打开看）' }
    })
    // 读正文前后各算一次，不一致说明读的过程中又被改了，不给凭据
    const again = checkGuard(place, rec.clone?.ownerId ?? rec.id)
    const same = g.凭据 === again.凭据 && g.状态 !== '一致'
    const 过目状态 = g.状态 === '新来的' ? { 状态: '新来的' as const, 文件: g.文件 } : g.状态 === '改过' ? { 状态: '改过' as const, 变化: g.变化 } : undefined
    return { 要过目的文件: files, ...(same ? { 过目凭据: g.凭据, ...(过目状态 ? { 过目状态 } : {}) } : {}) }
  } catch {
    return { 要过目的文件: [] }
  }
}

export function ensureRoot(place: Place): void {
  fs.mkdirSync(rootDirs(place.root).employees, { recursive: true })
  fs.mkdirSync(place.state, { recursive: true })
}

export function list(place: Place): EmployeeSummary[] {
  // 总管排在最前，别的照第一次出现在 Crewdeck 里的先后（入职先后；升级上来的老员工照文件夹名接上）
  const records = listEmployees(place)
  const byId = new Map(records.map((rec) => [rec.id, rec]))
  const all = records.map((rec) => summarize(place, rec))
  const order = inHireOrder(place, all.map((s) => s.id))
  const rank = new Map(order.map((id, i) => [id, i]))
  const looks = looksOf(place, order.filter((id) => !all.find((s) => s.id === id)?.总管))
  return all
    .map((s) => (looks.has(s.id) ? { ...s, 外形: looks.get(s.id)! } : s))
    .sort((a, b) => Number(!!b.总管) - Number(!!a.总管) || rank.get(a.id)! - rank.get(b.id)!)
    .flatMap((owner) => {
      const rec = byId.get(owner.id)!
      if (owner.总管 || rec.problems.length) return [owner]
      const clones = listClones(place, rec.id, rec.dir).map((clone) => ({
        ...summarize(place, cloneRecord(rec, clone)),
        ...(owner.外形 ? { 外形: owner.外形 } : {})
      }))
      return [owner, ...clones]
    })
}

/**
 * 侧栏拖出来的先后：只认名册里现在真有的员工，写进现有的 员工顺序.json，再照新顺序读一遍名册。
 * 名单里漏掉的（窗口名册旧了、刚入职的）由 inHireOrder 接到后面，不会因为一次拖动消失。
 */
export function reorder(place: Place, ids: string[]): EmployeeSummary[] {
  const here = new Set(listEmployees(place).map((r) => r.id))
  const wanted = ids.filter((id) => here.has(id))
  if (!wanted.length) throw new Error('名单里没有可以排的员工')
  rememberOrder(place, wanted)
  return list(place)
}

function record(place: Place, id: string): EmployeeRecord {
  return readEmployee(id, employeeDirOf(place, id))
}

/** 打开一段临时对话，身份和共享资料仍属于本人。 */
export function openClone(place: Place, id: string): string {
  if (chiefOf(place) === id || chiefMark(place) === id) throw new Error('总管不能开分身')
  return createClone(place, assertUsable(place, id)).id
}

export function detail(place: Place, id: string, anchor?: number): EmployeeDetail {
  let rec: EmployeeRecord
  try {
    rec = conversationRecord(place, id)
  } catch (err) {
    // 链接员工这类打不开的：照样给一份只有问题的档案，告诉你该修哪
    const listed = listEmployees(place).find((r) => r.id === id)
    if (!listed) throw err
    rec = listed
  }
  const ownerDir = rec.clone?.ownerDir ?? rec.dir
  const work = rec.config ? resolveWorkDir(rec.config.工作目录, place.root) : undefined
  const brains = rec.config ? allowedBrains(rec.config) : []
  const outside: OutsideItem[] = []
  if (work) outside.push({ 是什么: '干活的项目', 在哪: work })
  if (brains.includes('codex')) {
    const home = process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex')
    outside.push({ 是什么: 'Codex 自己存的会话记录（它接上次会话要用；完整对话以员工文件夹里的为准）', 在哪: path.join(home, 'sessions') })
    outside.push({ 是什么: 'Codex 归档后的会话记录', 在哪: path.join(home, 'archived_sessions') })
  }
  if (brains.includes('claude'))
    outside.push({ 是什么: 'Claude Code 自己存的会话记录（它接上次会话要用；完整对话以员工文件夹里的为准）', 在哪: path.join(process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(os.homedir(), '.claude'), 'projects') })
  if (brains.includes('dsh'))
    outside.push({ 是什么: 'DeepSeek Harness 自己存的会话记录（Crewdeck 给它单独的目录）', 在哪: path.join(place.state, 'dsh', 'home', 'sessions') })
  if (brains.includes('agy'))
    outside.push({ 是什么: 'Antigravity 自己存的会话记录（它接上次会话要用；完整对话以员工文件夹里的为准）', 在哪: path.join(os.homedir(), '.gemini', 'antigravity-cli', 'conversations') })
  const isLink = rec.problems.some((p) => p.includes('员工文件夹是一个链接'))
  let 交接: string[] = []
  if (!isLink) {
    try {
      const handoff = path.join(rec.dir, '交接')
      if (!fs.lstatSync(handoff).isSymbolicLink()) 交接 = fs.readdirSync(handoff).filter((f) => f.endsWith('.md')).sort()
    } catch {
      交接 = []
    }
  }
  let log: { entries: EmployeeDetail['对话']; bad: number; errors: string[] } = { entries: [], bad: 0, errors: [] }
  let 更早 = false
  if (!rec.problems.some((p) => p.includes('员工文件夹是一个链接'))) {
    try {
      log = readLog(rec.dir, { limit: HISTORY_LIMIT + 1 })
      let from = Math.max(0, log.entries.length - HISTORY_LIMIT)
      if (anchor !== undefined && anchor < (log.entries[from]?.序号 ?? 0)) {
        log = readLog(rec.dir)
        from = Math.max(0, log.entries.length - HISTORY_LIMIT)
        const hit = log.entries.findIndex((entry) => entry.序号 === anchor)
        if (hit >= 0) from = Math.min(from, Math.max(0, hit - 50))
      }
      更早 = from > 0
      log = { ...log, entries: log.entries.slice(from).map((e) => localEntry(e, rec.dir, place.root)) }
    } catch (err) {
      log.errors.push(`对话读不出：${(err as Error).message}`)
    }
  }
  return {
    概要: summarize(place, rec),
    对话出错: log.errors,
    我是谁: rec.whoami,
    ...(rec.config ? { 配置: rec.config } : {}),
    ...(work ? { 工作目录: work } : {}),
    文件夹: ownerDir,
    记忆: rec.problems.some((p) => p.includes('员工文件夹是一个链接')) ? [] : listMemory(ownerDir, 10),
    ...reviewOf(place, rec),
    交接,
    全局共用: rec.config ? sharedOf(rec.config) : [],
    ...(rec.config?.要装的软件 ? { 要装的软件: softwareStatus(rec.config.要装的软件)! } : {}),
    文件夹外: outside,
    对话: log.entries,
    例行任务: isLink || rec.clone ? [] : listRoutines(place, id, rec.dir),
    ...(更早 ? { 还有更早: true } : {}),
    读不出的行: log.bad
  }
}

/** 往上翻：序号在 before 之前的最后 200 条（照详情一样换回本机路径）；链接员工、设置有问题的不读。 */
export function older(place: Place, id: string, before: unknown): { 对话: LogEntry[]; 还有更早: boolean } {
  if (typeof before !== 'number' || !Number.isFinite(before)) throw new Error('位置不对')
  const rec = conversationRecord(place, id)
  if (rec.problems.some((p) => p.includes('员工文件夹是一个链接'))) return { 对话: [], 还有更早: false }
  const all = readLog(rec.dir).entries.filter((e) => e.序号 < before)
  const page = all.slice(-HISTORY_LIMIT)
  return { 对话: page.map((e) => localEntry(e, rec.dir, place.root)), 还有更早: all.length > page.length }
}

/** 能不能跟这个员工说话：格式要对、「只有你能改」的文件要和你确认过的一致。每次发消息前都重查。 */
export function assertUsable(place: Place, id: string): EmployeeRecord {
  const rec = conversationRecord(place, id)
  if (rec.problems.length) throw new Error(`这个员工的设置有问题，先修好：${rec.problems[0]}`)
  const g = checkGuard(place, rec.clone?.ownerId ?? id)
  if (g.状态 === '新来的') throw new Error('这个员工的设定你还没看过：先看一眼它的设定')
  if (g.状态 === '改过') throw new Error('它的设置在 Crewdeck 以外被改过，先看看改了什么')
  return rec
}

export function send(place: Place, id: string, text: unknown): LogEntry {
  if (typeof text !== 'string') throw new Error('消息不对')
  const clean = text.replace(/\s+$/u, '')
  if (!clean.trim()) throw new Error('消息是空的')
  if (clean.length > MAX_MESSAGE) throw new Error(`消息太长，最多 ${MAX_MESSAGE} 个字`)
  const rec = assertUsable(place, id)
  return appendEntry(rec.dir, '你', clean)
}

export function createDemo(place: Place, templatesDir: string): EmployeeSummary[] {
  ensureRoot(place)
  const folder = createFromTemplate(place, path.join(templatesDir, '演练员工'), '演练员工')
  forgetLook(place, folder) // 以前删掉过的演练员工：新建的这个排最后、重新分外形
  noticeEmployee(place.state, employeeDirOf(place, folder), false) // 在这台机器上新建的：不算搬来的（模板里自带的记忆不算过往）
  return list(place)
}

export function accept(place: Place, id: string, 凭据: unknown): EmployeeSummary[] {
  if (typeof 凭据 !== 'string') throw new Error('缺凭据，请重新看一遍')
  acceptGuard(place, id, 凭据)
  // 过目后的设置里已经没有换过去的那个大脑了：当场作废那次换脑（现在的大脑、待交接一起清）
  try {
    const rec = conversationRecord(place, id)
    if (rec.config) currentBrain(place.state, rec.dir, rec.config)
  } catch {
    // 打不开的员工：下次读的时候再清
  }
  return list(place)
}

/** 读一份交接要点：只认员工文件夹 `交接/` 下的 .md，名字不能带路径。 */
export function handoff(place: Place, id: string, file: unknown): string {
  if (typeof file !== 'string' || !/^\d{4}-[^/\\]+\.md$/.test(file) || file.startsWith('.')) throw new Error('交接文件名不对')
  const dir = conversationDirOf(place, id)
  const text = readInside(dir, path.join('交接', file))
  if (text === undefined) throw new Error('没有这份交接要点')
  return forBrain(text, dir, place.root)
}

/** 读一份技能文件开头的 name、description（去掉行尾注释和引号）；两样都有才算一个技能。 */
function skillMeta(file: string): string | undefined {
  let head = ''
  try {
    head = fs.readFileSync(file, 'utf8').slice(0, 8000)
  } catch {
    return undefined
  }
  const fm = head.match(/^---\s*\n([\s\S]*?)\n---/)?.[1]
  if (!fm) return undefined
  const field = (k: string) => {
    const m = fm.match(new RegExp(`^${k}:[ \\t]*(.*)$`, 'm'))
    if (!m) return undefined
    let v = (m[1] ?? '').replace(/\s+#.*$/, '').trim()
    if (/^[|>][+-]?$/.test(v)) {
      // 多行写法：取下面缩进的那几行
      const after = fm.slice((m.index ?? 0) + m[0].length).split('\n').slice(1)
      const block: string[] = []
      for (const line of after) {
        if (line.trim() && !/^\s/.test(line)) break
        block.push(line.trim())
      }
      v = block.join(' ').trim()
    }
    v = v.replace(/^["'](.*)["']$/, '$1').trim()
    return v && v !== 'null' && v !== '~' ? v : undefined
  }
  const name = field('name')
  return name && field('description') ? name : undefined
}

const isDirFollow = (full: string) => {
  try {
    return fs.statSync(full).isDirectory() // 坏链接会抛错，不算
  } catch {
    return false
  }
}

/** Codex 的一个技能目录下装的技能：找每个写了 name 和 description 的 SKILL.md（嵌套的也找，链接跟过去）。 */
export function skillsIn(dir: string): string[] {
  const found = new Set<string>()
  const walk = (d: string, depth: number) => {
    if (depth > 8) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(d, { withFileTypes: true })
    } catch {
      return
    }
    if (depth > 0) {
      const name = skillMeta(path.join(d, 'SKILL.md'))
      if (name) found.add(name) // 里面还可能再装着技能，接着往里找
    }
    for (const e of entries) if (e.isDirectory() || (e.isSymbolicLink() && isDirFollow(path.join(d, e.name)))) walk(path.join(d, e.name), depth + 1)
  }
  walk(dir, 0)
  return [...found].sort()
}

/** DeepSeek Harness 的规矩：技能目录下单个 .md 文件算一个，下一层文件夹里的 SKILL.md 算一个，更深的不算；名字只能是小写字母、数字、短横线。 */
export function dshSkillsIn(dir: string): string[] {
  const found = new Set<string>()
  const ok = (n: string | undefined): n is string => !!n && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(n)
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
  for (const e of entries) {
    const full = path.join(dir, e.name)
    if (e.name.endsWith('.md') && (e.isFile() || e.isSymbolicLink())) {
      const name = skillMeta(full)
      if (ok(name)) found.add(name)
    } else if (e.isDirectory() || (e.isSymbolicLink() && isDirFollow(full))) {
      const name = skillMeta(path.join(full, 'SKILL.md'))
      if (ok(name)) found.add(name)
    }
  }
  return [...found].sort()
}

/**
 * 各家大脑在你电脑上全局共用、Crewdeck 隔不开的东西：照实列给你看。
 * 只看在不在、列名字，不读设置文件的内容（里面可能有钥匙）。
 */
export function sharedOf(cfg: EmployeeConfig): OutsideItem[] {
  const brains = allowedBrains(cfg)
  const agentsSkills = path.join(os.homedir(), '.agents', 'skills')
  const out: OutsideItem[] = []
  const hasText = (f: string) => {
    try {
      return fs.readFileSync(f, 'utf8').trim().length > 0
    } catch {
      return false
    }
  }
  if (brains.includes('codex')) {
    const home = process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex')
    // 照 Codex 的规矩：有内容的 AGENTS.override.md 优先，没有才用 AGENTS.md；全是空白的不算
    const global = [path.join(home, 'AGENTS.override.md'), path.join(home, 'AGENTS.md')].find(hasText)
    if (global) out.push({ 是什么: 'Codex 的全局说明：每个用 Codex 的员工都会读到', 在哪: global })
    const config = path.join(home, 'config.toml')
    if (fs.existsSync(config)) out.push({ 是什么: '你的 Codex 设置：模型、插件都在这里开关，每个用 Codex 的员工都照它来（权限 Crewdeck 起它时全开；Crewdeck 不读里面的内容）', 在哪: config })
    for (const dir of [path.join(home, 'skills'), agentsSkills]) {
      const has = skillsIn(dir)
      if (has.length) out.push({ 是什么: 'Codex 的全局技能目录：装在这里的每个用 Codex 的员工都看得到（哪个停用了，以你的 Codex 设置为准）', 在哪: dir, 有: has })
    }
  }
  if (brains.includes('dsh')) {
    out.push({
      是什么: 'DeepSeek Harness 的凭据文件：每个用它的员工共用这把钥匙（它自己目录里的技能、会话 Crewdeck 单独隔开了）',
      // 和起它时用的是同一个（测试模式下是假的那份）
      在哪: path.join((process.env.CREWDECK_TEST === '1' && process.env.CREWDECK_DSH_HOME) || path.join(os.homedir(), '.dsh'), '.credentials.yaml')
    })
    // 它不管自己的目录在哪，都会去读家目录下的 ~/.agents/skills：隔不开，照实列
    const has = dshSkillsIn(agentsSkills)
    if (has.length) out.push({ 是什么: 'DeepSeek Harness 也会读的全局技能目录：装在这里的每个用它的员工都看得到', 在哪: agentsSkills, 有: has })
  }
  if (brains.includes('claude')) {
    const home = process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(os.homedir(), '.claude')
    const md = path.join(home, 'CLAUDE.md')
    if (hasText(md)) out.push({ 是什么: 'Claude Code 的全局说明：每个用 Claude Code 的员工都会读到', 在哪: md })
    const settings = path.join(home, 'settings.json')
    if (fs.existsSync(settings))
      out.push({ 是什么: '你的 Claude Code 设置：权限、钩子、环境变量、模型都在这里，每个用它的员工都照它来（Crewdeck 起它时权限全开）', 在哪: settings })
    const skills = skillsIn(path.join(home, 'skills'))
    if (skills.length) out.push({ 是什么: 'Claude Code 的全局技能目录：装在这里的每个用它的员工都看得到', 在哪: path.join(home, 'skills'), 有: skills })
    if (fs.existsSync(path.join(home, 'plugins'))) out.push({ 是什么: 'Claude Code 的插件：装了的每个用它的员工都能用（开关在它的设置里）', 在哪: path.join(home, 'plugins') })
  }
  return out
}

/** 总管桌面上的草稿（入职前查出的问题一起给）。 */
export function listDrafts(place: Place, template?: string) {
  return draftList(place, template)
}

/** 总管桌面上的草稿：读不出草稿文件夹时另说，不当成「草稿全没了」。 */
export function scanDrafts(place: Place, template?: string) {
  return draftScan(place, template)
}

/** 入职：你看的那一版没变、没问题，就挪进员工名册，照这版算过目。 */
export function hire(place: Place, id: string, 凭据: unknown, template?: string): EmployeeSummary[] {
  // 这次之前名册里没有这个文件夹、这次之后有了：是这次挪进来的（哪怕挪完又被改、要你重新看）。
  // 同名的旧员工（移走了）留下的位置和脸不接给它。名册里本来就有的（入职被拦下）、退回草稿的都不动
  const target = isSafeId(id) ? path.join(rootDirs(place.root).employees, id) : undefined
  const before = target ? fs.existsSync(target) : true
  try {
    hireDraft(place, id, 凭据, template)
  } finally {
    if (target && !before && fs.existsSync(target)) {
      forgetLook(place, id)
      // 记一笔入职：总管对话里那张卡写「已入职」（草稿挪走了，重开也认得出）
      const cfg = readEmployee(id, target).config
      noteHired(place, { id, 名字: cfg?.名字 ?? id, 头衔: cfg?.头衔 ?? '' })
    }
  }
  return list(place)
}

/** 资料里的例行任务开关：只记在 Crewdeck 自己的状态里。 */
export function setRoutine(place: Place, routines: Routines, id: string, 任务: unknown, 开着: unknown): ReturnType<typeof listRoutines> {
  if (typeof 任务 !== 'string' || typeof 开着 !== 'boolean') throw new Error('开关不对')
  const dir = employeeDirOf(place, id)
  if (!readRoutines(dir).some((r) => r.id === 任务 && r.排程)) throw new Error('它的例行任务里没有这一条（可能刚被改过），刷新一下再试')
  routines.setEnabled(id, 任务, 开着, dir)
  return listRoutines(place, id, dir)
}
