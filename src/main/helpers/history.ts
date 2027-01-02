import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { employeeIdentity } from '../brains/current'
import { parseRoster, readRoster, type Roster } from './roster'

const hash = (text: string) => crypto.createHash('sha256').update(text).digest('hex')
interface Snapshot {
  rows: string[]
  changed: string[]
  changedAt?: number
  hadFile: boolean
}

/** 本人、分身共用。只记行指纹，不存名单副本。首次看到已有文件先当作基线。 */
export function observeRoster(state: string, dir: string, roster: Roster) {
  const { rows, issues } = parseRoster(roster.text)
  if (roster.error) return { rows, issues, hadFile: false }
  const file = path.join(state, '帮手名单', hash(employeeIdentity(dir)) + '.json')
  let before: Snapshot | undefined
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (Array.isArray(saved?.rows) && Array.isArray(saved.changed)) before = saved
  } catch { /* 初次读取或上次没存好 */ }
  const ids = rows.map(r => hash(JSON.stringify(r)))
  const hadFile = roster.modified !== undefined || !!before?.hadFile
  let changedAt = before?.changedAt
  let changed = before?.changed ?? []
  if (!before || before.hadFile !== hadFile || before.rows.length !== ids.length || ids.some((id, i) => id !== before!.rows[i])) {
    changedAt = roster.modified
    const old = new Set(before?.rows)
    changed = before ? ids.filter(id => !old.has(id)) : []
    const tmp = file + '.' + crypto.randomUUID()
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(tmp, JSON.stringify({ rows: ids, changed, changedAt, hadFile }), { flag: 'wx', mode: 0o600 })
      fs.renameSync(tmp, file)
    } catch {
      try { fs.rmSync(tmp, { force: true }) } catch { /* 标记存不下不影响读名单 */ }
    }
  }
  const recent = new Set(changed)
  rows.forEach((row, i) => { if (recent.has(ids[i]!)) row.刚改 = true })
  return { rows, issues, hadFile, changedAt }
}

/** 未建过文件时，常驻员工说明里的「还没有」直接适用。建过再删则每轮明说，避免沿用上轮。 */
export function rosterForTurn(state: string, dir: string, scrub: (text: string) => string) {
  const roster = readRoster(dir, scrub)
  const { hadFile, issues } = observeRoster(state, dir, roster)
  return rosterText(roster, hadFile, issues)
}

/**
 * 资料面板只读：算出这一轮会另附的那段，但不记指纹快照（不把「刚改」提前吃掉）。
 * 名单是标题上写的字数：一行帮手都没有就是 0（另附的那句「还没有」不算名单），读不出不给数。
 */
export function peekRosterForTurn(state: string, dir: string, scrub: (text: string) => string) {
  const roster = readRoster(dir, scrub)
  const { rows, issues } = parseRoster(roster.text)
  let hadFile = false
  if (!roster.error) {
    hadFile = roster.modified !== undefined
    try { hadFile ||= !!JSON.parse(fs.readFileSync(path.join(state, '帮手名单', hash(employeeIdentity(dir)) + '.json'), 'utf8'))?.hadFile } catch { /* 没记过 */ }
  }
  const 另附 = rosterText(roster, hadFile, issues).length
  return { 另附, 名单: roster.error ? undefined : rows.length ? 另附 : 0 }
}

function rosterText(roster: Roster, hadFile: boolean, issues: string[]) {
  if (!hadFile && !roster.error) return ''
  const text = roster.error || roster.text.trimEnd() || '还没有'
  const notes = issues.length ? '\n\n【以下行不生效】\n' + issues.join('\n') : ''
  return '\n\n【Crewdeck 本轮帮手名单，仅供分工，以此为准】\n' + text + notes
}
