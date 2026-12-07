import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { redact } from '../conversation/redact'
import { safePath } from '../employees/writer'
import type { TaskSession } from './runner'
import { LEDGER, type Draft, type TaskMode } from './protocol'

export type TaskStatus = '排队' | '在做' | '等员工回答' | '做完' | '卡住' | '不做了'
export interface TaskRecord {
  编号: number
  UUID: string
  标题: string
  交代: string
  方式: TaskMode
  /** 这件活在哪个项目文件夹做；没写就在员工的工作目录。 */
  目录?: string
  /** 交给哪个大脑做；没写就是员工本人的大脑。 */
  大脑?: TaskSession['brain']
  状态: TaskStatus
  子轮: number
  已交给: number
  顺序: number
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
}

/** 台账里认得的大脑：旧台账里还可能有已下线的 zcode，照读不误，免得一本旧台账整本读不出把员工卡死。 */
const KNOWN_BRAINS = ['claude', 'codex', 'dsh', 'agy', 'zcode']
const wasZCode = (task: TaskRecord) => (task.大脑 as string | undefined) === 'zcode' || (task.会话?.brain as string | undefined) === 'zcode'

export const isOpen = (task: TaskRecord) => ['排队', '在做', '等员工回答'].includes(task.状态)
export const needsEmployee = (task: TaskRecord) => !['排队', '在做'].includes(task.状态)
export const isTerminal = (task: TaskRecord) => task.状态 !== '等员工回答' && needsEmployee(task)

function valid(x: TaskRecord): boolean {
  return Number.isSafeInteger(x?.编号) && x.编号 > 0 &&
    typeof x.UUID === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x.UUID) &&
    typeof x.标题 === 'string' && typeof x.交代 === 'string' && (x.方式 === '只读' || x.方式 === '会改') &&
    ['排队', '在做', '等员工回答', '做完', '卡住', '不做了'].includes(x.状态) &&
    Number.isSafeInteger(x.子轮) && Number.isSafeInteger(x.已交给) && Number.isFinite(x.顺序) &&
    (x.目录 === undefined || typeof x.目录 === 'string') &&
    (x.大脑 === undefined || KNOWN_BRAINS.includes(x.大脑)) &&
    (x.内容 === undefined || typeof x.内容 === 'string') && (x.待续 === undefined || typeof x.待续 === 'string') &&
    (!x.重启前 || ((x.重启前.题面 === undefined || typeof x.重启前.题面 === 'string') &&
      (x.重启前.待续 === undefined || typeof x.重启前.待续 === 'string'))) &&
    (!x.会话 || (typeof x.会话.id === 'string' && KNOWN_BRAINS.includes(x.会话.brain)))
}

/** 台账缺失是空白，读坏不能以空白覆盖。 */
export function readBook(dir: string): TaskBook {
  const empty: TaskBook = { 版本: 1, 内部已接: 0, 已纠正: false, 活: [] }
  try {
    const file = safePath(dir, LEDGER)
    const info = fs.lstatSync(file)
    if (!info.isFile() || info.nlink !== 1) throw new Error('台账不是普通文件')
    const x = JSON.parse(fs.readFileSync(file, 'utf8')) as TaskBook
    if (x?.版本 !== 1 || !Array.isArray(x.活) || !x.活.every(valid) ||
        !Number.isSafeInteger(x.内部已接) || typeof x.已纠正 !== 'boolean') throw new Error('台账格式不对')
    return x
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || !fs.existsSync(path.join(dir, '活'))) return empty
    throw error
  }
}

export function writeBook(dir: string, book: TaskBook): void {
  const target = safePath(dir, LEDGER, { makeParents: true })
  const tmp = safePath(dir, `活/.台账-${crypto.randomUUID()}.tmp`)
  try {
    fs.writeFileSync(tmp, JSON.stringify(book, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    fs.renameSync(tmp, target)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

export function finishRecord(task: TaskRecord, status: TaskStatus, text: string, inferred = false): void {
  task.状态 = status
  task.内容 = redact(text).slice(0, 4000)
  task.推断 = inferred || undefined
  task.未交代 = isTerminal(task) || undefined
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

export function interruptForRestart(book: TaskBook): boolean {
  const interrupted = book.活.filter(isOpen)
  for (const task of interrupted) {
    const 题面 = task.状态 === '等员工回答' ? task.内容 : undefined
    const 待续 = task.待续
    const 可能已送达 = task.状态 === '在做'
    task.子轮++
    finishRecord(task, '卡住', '重启过')
    if (题面 || 待续) task.重启前 = { 题面, 待续, 可能已送达 }
  }
  return !!interrupted.length
}

/** 在内存中应用一个操作，调用方落盘成功后才交给接头。 */
export function applyDraft(book: TaskBook, draft: Draft, order: number, capped: boolean): TaskRecord {
  if (capped && draft.操作 !== '撤掉' && book.内部已接 >= 6) throw new Error('先向老板汇报，等老板发话再接新活')
  let task: TaskRecord
  if (draft.操作 === '派出') {
    task = {
      编号: (book.活.at(-1)?.编号 ?? 0) + 1, UUID: crypto.randomUUID(),
      标题: redact(draft.标题), 交代: redact(draft.交代), 方式: draft.方式,
      ...(draft.目录 ? { 目录: draft.目录 } : {}),
      ...(draft.大脑 ? { 大脑: draft.大脑 } : {}),
      状态: '排队', 子轮: 1, 已交给: 0, 顺序: order
    }
    book.活.push(task)
  } else {
    const found = book.活.find((row) => row.编号 === draft.编号)
    if (!found) throw new Error('找不到这件活')
    task = found
    if (draft.操作 === '撤掉') {
      if (task.状态 === '不做了' || task.停止) return task
      if (task.状态 === '做完') throw new Error('这件活已经做完')
      if (task.状态 === '在做') task.停止 = true
      else {
        task.子轮++
        finishRecord(task, '不做了', '已撤掉，已产生的改动保留')
      }
    } else {
      if (!['等员工回答', '做完', '卡住'].includes(task.状态)) throw new Error('这件活现在不能接着说')
      const question = task.状态 === '等员工回答' ? task.内容 : task.重启前?.题面
      const prior = task.重启前?.待续
      // 原活是 ZCode 做的：清掉旧大脑和旧会话，这一句改用员工自己的大脑重新开工，不悄悄改派。
      const legacyZCode = wasZCode(task)
      if (legacyZCode) {
        delete task.大脑
        delete task.会话
      }
      task.待续 = [
        legacyZCode && '原活是 ZCode 做的，这次改用员工自己的大脑',
        // 没有原会话可接时新开一段，先把原交代带上，还算同一件事
        !task.会话 && `原交代：${task.交代}`,
        `员工接着说：${redact(draft.内容)}`,
        question && `原题：${question}`,
        prior && `${restartReplyLabel(task.重启前!)}：${prior}`
      ].filter(Boolean).join('\n')
      task.状态 = '排队'
      task.子轮++
      task.顺序 = order
      delete task.内容
      delete task.未交代
      delete task.可能给过
      delete task.推断
      delete task.重启前
    }
  }
  if (capped && draft.操作 !== '撤掉') book.内部已接++
  return task
}

export function restartReplyLabel(prior: NonNullable<TaskRecord['重启前']>): string {
  return prior.可能已送达 ? '重启前的续话（可能已经送达，先核对）' : '重启前排队的续话（还没送达）'
}
