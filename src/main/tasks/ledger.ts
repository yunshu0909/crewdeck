import { validCommand, type CommandRecord } from './command-record'
import { maskFields } from '../api-keys/mask'
import { restricted, restrictedTask } from '../continuity/sharing'
import { projectAt } from '../continuity/project'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { redact, redactReference } from '../conversation/redact'
import { safePath } from '../employees/writer'
import type { PeerAccess } from '../../shared/types'
import type { TaskSession } from './runner'
import { LEDGER, type Draft, type TaskMode } from './protocol'

export type TaskStatus = '排队' | '在做' | '等员工回答' | '做完' | '被打断' | '卡住' | '不做了'
export interface TaskRecord {
  编号: number
  UUID: string
  标题: string
  交代: string
  方式: TaskMode
  /** 派出或接着说时本人的协作设置，等联网、自动重试沿用同一份。 */
  协作?: PeerAccess
  /** 这件活在哪个项目文件夹做；没写就在员工的工作目录。 */
  目录?: string
  /** 派出时的项目证据。没有证据不能用今天的员工设置补猜。 */
  接续项目?: string
  接续共享?: true
  /** 来自明确限用的回合。内部转达时不一定能从结果文字看出原来的限制。 */
  接续限用?: true
  /** 交给哪个大脑做；没写就是员工本人的大脑。 */
  大脑?: TaskSession['brain']
  /** 派活点名的模型、思考等级；没写就跟员工在大脑面板给那家大脑选的。 */
  模型?: string
  思考?: string
  状态: TaskStatus
  /** 最近一次开工实际用的大脑（没写「大脑」时就是员工当时的大脑）；旧台账没有。 */
  实际大脑?: TaskSession['brain']
  /** 最近一次开工的记录，只供显示，续做时不当成派活点名。 */
  实际模型?: string
  实际思考?: string
  /** 做完、卡住、不做了的时间（ISO）；接着说重新排队时清掉。旧台账没有。 */
  结束?: string
  /** 没有可靠卡住时间的旧卡，从第一次观察它卡住起计算提醒期限。 */
  卡住初见于?: string
  /** 每次卡住的补叫次数和发起状态，避免重启后重复送出。 */
  卡住复查?: { 尝试于: string; 次数: number; 已发起?: boolean }
  /** 员工明确指定的新卡接替关系，按原卡当时的子轮识别。 */
  接替?: { 编号: number; 子轮: number }
  /** 员工替这件活向老板提了问，等老板回话；值是员工实际问老板的那句话。老板回话后自动清掉。 */
  等老板定?: string
  /** 这件活已经向老板汇报过的时间（ISO）；老板在这之后发话，做完的才收起。 */
  交代于?: string
  /** 状态变化：几点排着、在做、等员工定、等你回答、老板回话、做完、卡住；太多了只留最近 40 条。 */
  经过?: Array<{ 时间: string; 状态: TaskStatus | '等老板定' | '老板回答'; 文本?: string }>
  /** 帮手结案里明写的一句话结果；托盘「做完」那行直接显示它。旧台账没有。 */
  结果?: string
  /** 帮手结案里明写的验收页（本机 HTML 的绝对路径）；托盘按钮直接打开它。旧台账没有。 */
  验收页?: string
  /** 帮手报过的「进度：」句和员工投的「进度」稿；只留最近 40 条，长任务里命令输出再多也不会把进度挤掉。 */
  进度记录?: Array<{ 时间: string; 一句: string }>
  子轮: number
  已交给: number
  顺序: number
  等联网?: '开工' | '续接'
  续接模型?: string
  自动续接?: number
  内容?: string
  待续?: string
  会话?: TaskSession
  停止?: boolean
  推断?: boolean
  未交代?: boolean
  可能给过?: boolean
  重启前?: { 题面?: string; 待续?: string; 可能已送达?: boolean }
}

export interface TaskBook {
  版本: 1
  内部已接: number
  已纠正: boolean
  活: TaskRecord[]
  /** 老版严格校验「活」的每一行，只在同一本账的可选字段里放新类型。 */
  命令?: CommandRecord[]
  /** 老板最后一句送到这位员工的时间（ISO）；旧台账没有。 */
  老板上次发话?: string
}

/** 台账里认得的大脑：旧台账里还可能有已下线的 zcode，照读不误，免得一本旧台账整本读不出把员工卡死。 */
const KNOWN_BRAINS = ['claude', 'codex', 'dsh', 'agy', 'zcode']
const wasZCode = (task: TaskRecord) => (task.大脑 as string | undefined) === 'zcode' || (task.会话?.brain as string | undefined) === 'zcode'

export const isOpen = (task: TaskRecord) => ['排队', '在做', '等员工回答'].includes(task.状态)
export const needsEmployee = (task: TaskRecord) => !['排队', '在做'].includes(task.状态)
export const isTerminal = (task: TaskRecord) => task.状态 !== '等员工回答' && needsEmployee(task)

/** 了结的活是什么时候了结的（没记时间是空字）；还在手上的（在做、等老板定、被打断、卡住还没说）是 undefined。新开对话后，之前了结的不主动带。 */
export function settledAt(task: TaskRecord): string | undefined {
  if (isOpen(task) || task.等老板定 || task.状态 === '被打断' || (task.状态 === '卡住' && task.未交代)) return undefined
  return task.结束 ?? task.经过?.at(-1)?.时间 ?? ''
}

/** 旧账没有结束时间时，只从明确的卡住记录还原，不拿开工或最后发话时间代替。 */
export function stuckSince(task: TaskRecord): string | undefined {
  if (task.状态 !== '卡住') return undefined
  if (task.结束 && Number.isFinite(Date.parse(task.结束))) return task.结束
  const lastState = task.经过?.findLast((row) => row.状态 !== '等老板定' && row.状态 !== '老板回答')
  if (lastState?.状态 === '卡住' && Number.isFinite(Date.parse(lastState.时间))) return lastState.时间
  return undefined
}

function valid(x: TaskRecord): boolean {
  return Number.isSafeInteger(x?.编号) && x.编号 > 0 &&
    typeof x.UUID === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x.UUID) &&
    typeof x.标题 === 'string' && typeof x.交代 === 'string' && (x.方式 === '只读' || x.方式 === '会改') &&
    ['排队', '在做', '等员工回答', '做完', '被打断', '卡住', '不做了'].includes(x.状态) &&
    Number.isSafeInteger(x.子轮) && Number.isSafeInteger(x.已交给) && Number.isFinite(x.顺序) &&
    (x.协作 === undefined || (typeof x.协作?.能看 === 'boolean' && typeof x.协作.能改 === 'boolean')) &&
    (x.续接模型 === undefined || typeof x.续接模型 === 'string') &&
    (x.等联网 === undefined || x.等联网 === '开工' || x.等联网 === '续接') &&
    (x.自动续接 === undefined || [1, 2].includes(x.自动续接)) &&
    (x.目录 === undefined || typeof x.目录 === 'string') &&
    (x.大脑 === undefined || KNOWN_BRAINS.includes(x.大脑)) &&
    (x.模型 === undefined || typeof x.模型 === 'string') && (x.思考 === undefined || typeof x.思考 === 'string') &&
    (x.内容 === undefined || typeof x.内容 === 'string') && (x.待续 === undefined || typeof x.待续 === 'string') &&
    (x.实际模型 === undefined || typeof x.实际模型 === 'string') && (x.实际思考 === undefined || typeof x.实际思考 === 'string') &&
    (x.实际大脑 === undefined || KNOWN_BRAINS.includes(x.实际大脑)) &&
    (x.结束 === undefined || typeof x.结束 === 'string') &&
    (x.卡住初见于 === undefined || typeof x.卡住初见于 === 'string') &&
    (x.卡住复查 === undefined || (x.卡住复查 && typeof x.卡住复查.尝试于 === 'string' &&
      Number.isSafeInteger(x.卡住复查.次数) && x.卡住复查.次数 > 0 &&
      (x.卡住复查.已发起 === undefined || typeof x.卡住复查.已发起 === 'boolean'))) &&
    (x.接替 === undefined || (x.接替 && Number.isSafeInteger(x.接替.编号) && Number.isSafeInteger(x.接替.子轮))) &&
    (x.等老板定 === undefined || (typeof x.等老板定 === 'string' && x.等老板定.trim().length > 0)) &&
    (x.交代于 === undefined || typeof x.交代于 === 'string') &&
    (x.结果 === undefined || typeof x.结果 === 'string') &&
    (x.验收页 === undefined || typeof x.验收页 === 'string') &&
    (!x.经过 || (Array.isArray(x.经过) && x.经过.every((row) =>
      row && typeof row.时间 === 'string' && typeof row.状态 === 'string' &&
      (row.文本 === undefined || typeof row.文本 === 'string') &&
      ['排队', '在做', '等员工回答', '做完', '被打断', '卡住', '不做了', '等老板定', '老板回答'].includes(row.状态)))) &&
    (!x.进度记录 || (Array.isArray(x.进度记录) && x.进度记录.every((row) =>
      row && typeof row.时间 === 'string' && typeof row.一句 === 'string' && !!row.一句.trim()))) &&
    (!x.重启前 || ((x.重启前.题面 === undefined || typeof x.重启前.题面 === 'string') &&
      (x.重启前.待续 === undefined || typeof x.重启前.待续 === 'string'))) &&
    (!x.会话 || (typeof x.会话.id === 'string' && KNOWN_BRAINS.includes(x.会话.brain)))
}

function parseBook(text: string): TaskBook {
  const x = JSON.parse(text) as TaskBook
  if (x?.版本 !== 1 || !Array.isArray(x.活) || !x.活.every(valid) ||
      (x.命令 !== undefined && (!Array.isArray(x.命令) || !x.命令.every(validCommand))) ||
      !Number.isSafeInteger(x.内部已接) || typeof x.已纠正 !== 'boolean' ||
      (x.老板上次发话 !== undefined && typeof x.老板上次发话 !== 'string')) throw new Error('台账格式不对')
  return x
}

/** 台账缺失是空白，读坏不能以空白覆盖。 */
export function readBook(dir: string): TaskBook {
  const empty: TaskBook = { 版本: 1, 内部已接: 0, 已纠正: false, 活: [] }
  try {
    const file = safePath(dir, LEDGER)
    const info = fs.lstatSync(file)
    if (!info.isFile() || info.nlink !== 1) throw new Error('台账不是普通文件')
    return parseBook(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || !fs.existsSync(path.join(dir, '活'))) return empty
    throw error
  }
}

export function writeBook(dir: string, book: TaskBook, previous?: TaskBook): void {
  // 调度器已有修改前的账本，恢复或直接保存时才需核对磁盘上的版本。
  const old = book.活.some(t => t.接续共享) ? previous ?? readBook(dir) : undefined
  const byId = new Map(old?.活.map(task => [task.UUID, task]))
  for (const task of book.活) {
    if (task.接续共享 && restrictedTask(task, byId.get(task.UUID))) {
      task.接续限用 = true
      delete task.接续共享
      delete task.接续项目
    }
  }
  const text = JSON.stringify(maskFields(book, 'ledger'), null, 2) + '\n'
  parseBook(text) // 与 readBook 共用同一条读回路径，验证实际序列化结果。
  const target = safePath(dir, LEDGER, { makeParents: true })
  const tmp = safePath(dir, `活/.台账-${crypto.randomUUID()}.tmp`)
  try {
    fs.writeFileSync(tmp, text, { flag: 'wx', mode: 0o600 })
    if (fs.readFileSync(tmp, 'utf8') !== text) throw new Error('台账写入不完整，没覆盖原台账')
    fs.renameSync(tmp, target)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

/** 记一条状态变化；连着同一个状态只留一条（托盘展开时按时间排）。 */
export function noteStage(task: TaskRecord, status: NonNullable<TaskRecord['经过']>[number]['状态'], at = new Date().toISOString(), 文本?: string): void {
  const 经过 = task.经过 ??= []
  if (经过.at(-1)?.状态 === status) return
  经过.push({ 时间: at, 状态: status, ...(文本 ? { 文本 } : {}) })
  if (经过.length > 40) 经过.splice(0, 经过.length - 40)
}

/** 记帮手报的进度句；时间加句子去重，只留最近 40 条。 */
export function noteProgress(task: TaskRecord, rows: Array<{ 时间: string; 一句: string }>): void {
  const list = task.进度记录 ??= []
  for (const row of rows) {
    if (!row.一句.trim()) continue
    if (list.some((old) => old.时间 === row.时间 && old.一句 === row.一句)) continue
    list.push({ 时间: row.时间, 一句: row.一句.trim() })
  }
  if (list.length > 40) list.splice(0, list.length - 40)
}

export function finishRecord(
  task: TaskRecord, status: TaskStatus, text: string, inferred = false, at = new Date().toISOString(),
  /** 帮手结案里明写的结果和验收页；没有就清掉（旧台账那两笔本来就没有）。 */
  extra: { 结果?: string; 验收页?: string } = {}
): void {
  task.状态 = status
  delete task.等联网
  delete task.卡住初见于
  delete task.卡住复查
  if (status === '做完' || status === '被打断' || status === '卡住' || status === '不做了') task.结束 = at
  task.内容 = redact(text).slice(0, 4000)
  if (extra.结果) task.结果 = redact(extra.结果).slice(0, 400)
  else delete task.结果
  if (extra.验收页 && redactReference(extra.验收页) === extra.验收页) task.验收页 = extra.验收页
  else delete task.验收页
  noteStage(task, status, at, task.内容)
  task.推断 = inferred || undefined
  // 被打断不是卡住，也不是要向老板交代的结果：只提醒员工接着安排
  task.未交代 = (isTerminal(task) && status !== '被打断') || undefined
  delete task.停止
  delete task.待续
  delete task.可能给过
  delete task.重启前
}

/**
 * ZCode 下线收尾：没结束又记着 ZCode 的活标成「卡住」、清掉接头；等员工回答的先收起原题面。「大脑」先留着让总管看得见。
 */
export function retireZCode(book: TaskBook): boolean {
  let changed = false
  for (const task of book.活) {
    if (!isOpen(task) || !wasZCode(task)) continue
    // 撤单先按撤单结案：ZCode 收尾不能把已经叫停的活又标回卡住、叫回来做
    if (task.停止) {
      finishRecord(task, '不做了', '已撤掉，已产生的改动保留')
      if (task.交代于) {
        delete task.未交代
        task.已交给 = task.子轮
      }
      delete task.会话
      changed = true
      continue
    }
    const 题面 = task.状态 === '等员工回答' ? task.内容 : undefined
    const 待续 = task.待续
    const 可能已送达 = task.状态 === '在做'
    finishRecord(task, '卡住', 'ZCode 不再支持，这件活停在这里；要接着做就跟我说，我会用自己的大脑重新开工')
    delete task.会话
    if (题面 || 待续) task.重启前 = { 题面, 待续, 可能已送达 }
    changed = true
  }
  return changed
}

export function interruptForRestart(book: TaskBook, offline = false): boolean {
  const interrupted = book.活.filter(isOpen)
  for (const task of interrupted) {
    // 已经投过「撤掉」、还没等到替身确认退出的：重启后替身已经不在了，照撤掉收尾；
    // 撤单已经向老板汇报过的（有交代时间）不再叫他汇报一遍
    if (task.停止) {
      finishRecord(task, '不做了', '已撤掉，已产生的改动保留')
      if (task.交代于) {
        delete task.未交代
        task.已交给 = task.子轮
      }
      continue
    }
    const 题面 = task.状态 === '等员工回答' ? task.内容 : undefined
    const 待续 = task.待续
    const 可能已送达 = task.状态 === '在做'
    const pending = task.等联网 ?? (offline && task.状态 === '排队' ? '开工'
      : offline && 可能已送达 && task.会话 && (task.自动续接 ?? 0) < 2 ? '续接' : undefined)
    task.子轮++
    finishRecord(task, '被打断', '被重启打断：接着说，或核对后投「做完」稿自己收尾')
    if (pending) task.等联网 = pending
    if (题面 || 待续) task.重启前 = { 题面, 待续, 可能已送达 }
  }
  return !!interrupted.length
}

export function nextNumber(book: TaskBook): number {
  return Math.max(book.活.at(-1)?.编号 ?? 0, book.命令?.at(-1)?.编号 ?? 0) + 1
}

/** 在内存中应用一个操作，调用方落盘成功后才交给接头。 */
export function applyDraft(book: TaskBook, draft: Exclude<Draft, { 操作: '跑命令' }>, order: number, capped: boolean, at = new Date().toISOString(), work?: string): TaskRecord {
  // 「等老板定」「进度」「已交代」「做完」只是给已有的活挂个记号，不算派新活，不占内部轮那六件额度。
  // 从「被打断」接着说也不是新接活，是这次重启前已经获准的活，照样不占。
  const 被打断续做 = draft.操作 === '接着说' && book.活.some((row) => row.编号 === draft.编号 && row.状态 === '被打断')
  const 占额度 = draft.操作 === '派出' || (draft.操作 === '接着说' && !被打断续做)
  if (capped && 占额度 && book.内部已接 >= 6) throw new Error('先向老板汇报，等老板发话再接新活')
  let task: TaskRecord
  if (draft.操作 === '进度') {
    const found = book.活.find((row) => row.编号 === draft.编号)
    if (!found) throw new Error('找不到这件活')
    if (found.状态 === '不做了' || found.停止) throw new Error('这件活已经撤掉了')
    noteProgress(found, [{ 时间: at, 一句: redact(draft.内容) }])
    return found
  }
  if (draft.操作 === '做完') {
    const found = book.活.find((row) => row.编号 === draft.编号)
    if (!found) throw new Error('找不到这件活')
    if (!['被打断', '卡住', '等员工回答'].includes(found.状态) || found.停止) {
      throw new Error('这件活现在不能自己收成做完')
    }
    // 员工自己核对过、收尾了：之前挂着的问题和汇报时间都不再算
    delete found.等老板定
    delete found.交代于
    finishRecord(found, '做完', draft.结果, false, at, { 结果: draft.结果, 验收页: draft.验收页 })
    return found
  }
  if (draft.操作 === '已交代') {
    const found = book.活.find((row) => row.编号 === draft.编号)
    if (!found) throw new Error('找不到这件活')
    // 正在停的（撤掉了还没停下）：先记下撤单已经交代，帮手确认停下时不再叫员工汇报
    if (found.停止) {
      found.交代于 = at
      return found
    }
    if (!isTerminal(found)) throw new Error('这件活还没结束，不用标已交代')
    // 已经交代过的（重投、升级前就收起的旧活）什么都不动：不然收起了的又冒回托盘
    if (!found.未交代) return found
    delete found.未交代
    delete found.可能给过
    found.已交给 = found.子轮
    if (found.状态 === '做完') found.交代于 = at
    return found
  }
  if (draft.操作 === '等老板定') {
    const found = book.活.find((row) => row.编号 === draft.编号)
    if (!found) throw new Error('找不到这件活')
    if (found.状态 === '不做了') throw new Error('这件活已经撤掉了')
    found.等老板定 = (draft.内容 ? redact(draft.内容) : found.内容) ?? '在等老板回答'
    noteStage(found, '等老板定', at, found.等老板定)
    return found
  }
  if (draft.操作 === '派出') {
    const original = draft.接替编号 === undefined ? undefined : book.活.find((row) =>
      row.编号 === draft.接替编号 && row.状态 === '卡住' && !row.停止)
    const project = projectAt(draft.目录 ?? work)
    task = {
      ...(project && !capped && !restricted(draft.标题) && !restricted(draft.交代) ? { 接续项目: project.key, 接续共享: true as const } : {}),
      编号: nextNumber(book), UUID: crypto.randomUUID(),
      标题: redact(draft.标题), 交代: redact(draft.交代), 方式: draft.方式,
      ...(draft.目录 ? { 目录: draft.目录 } : {}),
      ...(original ? { 接替: { 编号: original.编号, 子轮: original.子轮 } } : {}),
      ...(draft.大脑 ? { 大脑: draft.大脑 } : {}),
      ...(draft.模型 ? { 模型: draft.模型 } : {}),
      ...(draft.思考 ? { 思考: draft.思考 } : {}),
      状态: '排队', 子轮: 1, 已交给: 0, 顺序: order
    }
    book.活.push(task)
    noteStage(task, '排队', at)
  } else {
    const found = book.活.find((row) => row.编号 === draft.编号)
    if (!found) throw new Error('找不到这件活')
    task = found
    if (draft.操作 === '撤掉') {
      if (task.状态 === '不做了' || task.停止) return task
      if (task.状态 === '做完') throw new Error('这件活已经做完')
      delete task.等老板定
      if (task.状态 === '在做') task.停止 = true
      else {
        task.子轮++
        finishRecord(task, '不做了', '已撤掉，已产生的改动保留')
      }
    } else {
      if (!['等员工回答', '做完', '被打断', '卡住'].includes(task.状态)) throw new Error('这件活现在不能接着说')
      const question = task.状态 === '等员工回答' ? task.内容 : task.重启前?.题面
      const prior = task.重启前?.待续
      // 原活是 ZCode 做的：清掉旧大脑和旧会话，这一句改用员工自己的大脑重新开工，不悄悄改派。
      const legacyZCode = wasZCode(task)
      if (legacyZCode) {
        delete task.大脑
        delete task.会话
        delete task.模型
        delete task.思考
      }
      task.待续 = [
        legacyZCode && '原活是 ZCode 做的，这次改用员工自己的大脑',
        // 没有原会话可接时新开一段，先把原交代带上，还算同一件事
        !task.会话 && `原交代：${task.交代}`,
        task.状态 === '卡住' && task.待续 && `上次还没送达的续话：\n${task.待续}`,
        `员工接着说：${redact(draft.内容)}`,
        question && `原题：${question}`,
        prior && `${restartReplyLabel(task.重启前!)}：${prior}`
      ].filter(Boolean).join('\n')
      delete task.等联网
      task.状态 = '排队'
      task.子轮++
      task.顺序 = order
      delete task.内容
      delete task.结果
      delete task.验收页
      delete task.结束
      delete task.卡住初见于
      delete task.卡住复查
      delete task.交代于
      delete task.等老板定
      noteStage(task, '排队')
      delete task.未交代
      delete task.可能给过
      delete task.推断
      delete task.重启前
    }
  }
  if (capped && 占额度) book.内部已接++
  return task
}

export function restartReplyLabel(prior: NonNullable<TaskRecord['重启前']>): string {
  return prior.可能已送达 ? '重启前的续话（可能已经送达，先核对）' : '重启前排队的续话（还没送达）'
}
