import fs from 'node:fs'
import path from 'node:path'
import type { HelperRow } from '../../shared/types'
import { KEY_MASK } from '../api-keys/mask'
import { MASK, redact } from '../conversation/redact'
import { isBrain } from '../employees/format'
import { markdownListLines } from '../routines/parse'
import { pickName } from '../tasks/pick-name'

export const HELPER_FILE = '帮手名单.md'
const limit = 64 * 1024
export interface Roster {
  text: string
  modified?: number
  error?: string
}

export function readRoster(dir: string, scrub?: (s: string) => string): Roster {
  try {
    if (!fs.lstatSync(dir).isDirectory()) throw new Error()
    const fd = fs.openSync(path.join(dir, HELPER_FILE), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    try {
      const st = fs.fstatSync(fd)
      if (!st.isFile() || st.nlink !== 1 || st.size > limit) throw new Error()
      const buf = Buffer.alloc(st.size + 1)
      const n = fs.readSync(fd, buf)
      if (n !== st.size || buf.subarray(0, n).includes(0)) throw new Error()
      const raw = new TextDecoder('utf8', { fatal: true }).decode(buf.subarray(0, n))
      return { text: redact(scrub ? scrub(raw) : raw), modified: Math.trunc(st.mtimeMs) }
    } finally {
      fs.closeSync(fd)
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { text: '' }
    return { text: '', error: '帮手名单.md 读不出，请用普通 UTF-8 文件（不用链接，最多 64 KB）' }
  }
}

function parseRow(body: string): HelperRow {
  const parts = body.split('·').map(x => x.trim())
  const [名字 = '', brain, model] = parts
  const bad = (问题: string) => ({ 名字, 负责: body, 问题 })
  if (!名字) return bad('缺名字')
  if (body.includes(MASK) || body.includes(KEY_MASK)) return bad('这行有保密值')
  if (名字 === '自己') return parts.length === 2 && brain ? { 名字, 负责: brain } : bad('自己只写「自己 · 负责什么」')
  const 默认 = parts.length >= 5 && parts.at(-1) === '默认'
  if (默认) parts.pop()
  if (parts.length !== 4 && parts.length !== 5) return bad('应写名字、大脑、模型、可选的思考和负责什么')
  if (!isBrain(brain)) return bad('大脑不认识，只认 claude、codex、dsh、agy')
  const 负责 = parts.at(-1)!
  if (!负责) return bad('缺负责什么')
  try {
    const 模型 = pickName(model, '模型')
    const 思考 = parts.length === 5 && parts[3] ? pickName(parts[3], '思考') : undefined
    return { 名字, 大脑: brain, 模型, 思考, 负责, 默认 }
  } catch (err) {
    return bad((err as Error).message)
  }
}

export function parseRoster(text: string) {
  const lines = text.split(/\r?\n/)
  const entries: { row: HelperRow; line: number }[] = []
  const counts = new Map<string, number>()
  for (const { body, index } of markdownListLines(lines)) {
    if (!lines[index]!.startsWith('- ')) continue
    const row = parseRow(body)
    counts.set(row.名字, (counts.get(row.名字) ?? 0) + 1)
    entries.push({ row, line: index + 1 })
  }
  const defaults = entries.filter(({ row }) => row.默认).length
  // 行号只用于当轮提示，不参与资料面板的行指纹。
  const issues: string[] = []
  for (const { row, line } of entries) {
    if (row.名字 && counts.get(row.名字)! > 1) row.问题 = '名字重复'
    else if (row.默认 && defaults > 1) row.问题 = '只能有一个默认帮手'
    if (row.问题) issues.push(`第 ${line} 行读不懂：${row.问题}`)
  }
  return { rows: entries.map(e => e.row), issues }
}

/** 只给派出稿补缺失字段。显式的空值和错值仍由原协议退回。 */
export function resolveHelper(dir: string, draft: Record<string, unknown>, scrub?: (s: string) => string) {
  const roster = readRoster(dir, scrub)
  if (draft.帮手 === undefined && (draft.大脑 !== undefined || draft.模型 !== undefined)) return draft
  if (roster.error && draft.帮手 === undefined) throw new Error(roster.error)
  const { rows } = parseRoster(roster.text)
  const available = rows.filter(r => r.大脑 && !r.问题)
  const name = typeof draft.帮手 === 'string' ? draft.帮手.trim() : ''
  const helper = draft.帮手 === undefined ? available.find(r => r.默认) : rows.find(r => r.名字 === name)
  if (draft.帮手 !== undefined && (!helper?.大脑 || helper.问题)) {
    const why = name === '自己' ? '「自己」的活自己干，不能派' : roster.error ??
      (helper?.问题 ? '这行读不懂：' + helper.问题 : '名单里没有这个帮手')
    throw new Error(why + '。能用的帮手：' + (available.map(r => r.名字).join('、') || '还没有'))
  }
  if (!helper) return draft
  return { 大脑: helper.大脑, 模型: helper.模型, 思考: helper.思考, ...draft }
}
