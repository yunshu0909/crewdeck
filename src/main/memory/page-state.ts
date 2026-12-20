import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { DraftStatus, PageCard } from '../../shared/long-page'
import { employeeIdentity } from '../brains/current'

type Proposal = PageCard & { base?: string; author?: string; edits?: string }
export type Reminder = { id: string; author: string; edits: string }
export interface Review {
  drafting?: boolean
  failure?: Extract<DraftStatus, { 状态: '没整理好' }>
  declined?: boolean
  unfiled?: string[]
  day?: number
  protected?: string[]
  card?: Proposal
  redo?: Reminder[] | string
  message?: string
  rebuilt?: number
  retryDraft?: boolean
}

// 核对记录和未收轮的原件分开存。核对记录损坏时，仍能拿到改之前的正文和限用标记。
export interface Pending {
  before: string
  author: string
  limited: boolean
  backup: string
  modified: number
}

export function reviewFile(state: string, dir: string) {
  const id = crypto.createHash('sha256').update(employeeIdentity(dir)).digest('hex')
  return path.join(state, '长期页', id + '.json')
}

export function syncParent(file: string) {
  try {
    const fd = fs.openSync(path.dirname(file), 'r')
    try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
  } catch { /* 部分文件系统不支持同步目录，文件本身已经同步。 */ }
}

export function saveRecord(file: string, value: Review | Pending) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = file + '.' + crypto.randomUUID() + '.tmp'
  try {
    const fd = fs.openSync(tmp, 'wx', 0o600)
    try {
      fs.writeFileSync(fd, JSON.stringify(value))
      fs.fsyncSync(fd)
    } finally { fs.closeSync(fd) }
    fs.renameSync(tmp, file)
    syncParent(file)
  } finally { fs.rmSync(tmp, { force: true }) }
}

export function clearPending(file: string) {
  fs.rmSync(file, { force: true })
  syncParent(file)
}

export function readPending(file: string): Pending | undefined {
  const st = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!st) return
  if (!st.isFile()) throw new Error('未收轮记录不可读')
  let row: Pending
  try { row = JSON.parse(fs.readFileSync(file, 'utf8')) }
  catch { throw new Error('未收轮记录不可读') }
  if (typeof row?.before !== 'string' || typeof row.author !== 'string' || typeof row.limited !== 'boolean' ||
      !Number.isFinite(row.modified) || typeof row.backup !== 'string' ||
      !/^[0-9T.a-f-]+\.md$/.test(row.backup)) throw new Error('未收轮记录不完整')
  return row
}

function valid(review: Review) {
  if (!review || typeof review !== 'object' || Array.isArray(review)) return false
  const { day, protected: names, drafting, card, redo } = review
  if (day === undefined && !drafting && card?.类型 !== '过目') return false
  if (day !== undefined || names !== undefined) {
    if (!Number.isFinite(day) || !Array.isArray(names) || !names.every(n => typeof n === 'string')) return false
  }
  if (drafting !== undefined && typeof drafting !== 'boolean') return false
  if (review.declined !== undefined && typeof review.declined !== 'boolean') return false
  if (review.unfiled !== undefined && (!Array.isArray(review.unfiled) ||
      !review.unfiled.every(note => typeof note === 'string' && note.trim()))) return false
  const failure = review.failure
  if (failure !== undefined && (!drafting || !failure || failure.状态 !== '没整理好' ||
      typeof failure.原因 !== 'string' || !Number.isFinite(failure.时间) ||
      (failure.超时 !== undefined && typeof failure.超时 !== 'boolean'))) return false
  if (review.rebuilt !== undefined && !Number.isFinite(review.rebuilt)) return false
  if (review.retryDraft !== undefined && typeof review.retryDraft !== 'boolean') return false
  if (card !== undefined && (!card || typeof card.id !== 'string' || typeof card.全文 !== 'string' ||
      !['过目', '改动'].includes(card.类型) || !Number.isFinite(card.时间) || !Array.isArray(card.变化) ||
      !card.变化.every(c => typeof c?.name === 'string' && typeof c.before === 'string' &&
        (c.after === undefined || typeof c.after === 'string')))) return false
  if (redo !== undefined && typeof redo !== 'string' && (!Array.isArray(redo) ||
      !redo.every(r => typeof r?.id === 'string' && typeof r.author === 'string' && typeof r.edits === 'string'))) return false
  return review.message === undefined || typeof review.message === 'string'
}

/** 只读：资料面板看一眼用，坏了就当没有，不留底、不重建。 */
export function peekReview(file: string): Review {
  try {
    const st = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!st?.isFile()) return {}
    const review: Review = JSON.parse(fs.readFileSync(file, 'utf8'))
    return valid(review) ? review : {}
  } catch { return {} }
}

export function readReview(file: string, rebuild: () => Review): Review {
  const st = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!st) return {}
  if (!st.isFile()) throw new Error('长期页核对记录不是普通文件')
  try {
    const review: Review = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (valid(review)) return review
  } catch { /* 留下原文件供排查。 */ }
  const review = rebuild()
  const bad = file + '.' + crypto.randomUUID() + '.bad'
  // 先给坏文件留下新名字，再原子替换原路径。中途强退也不会出现「从未核对过」的空档。
  fs.linkSync(file, bad)
  syncParent(bad)
  try { saveRecord(file, review) } catch (err) {
    fs.unlinkSync(bad)
    throw err
  }
  console.error('[crewdeck] 长期页核对记录损坏，已留底并重建')
  return review
}
