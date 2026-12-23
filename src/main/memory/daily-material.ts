import { MATERIAL_LIMIT, shorten } from './daily-limits'
import fs from 'node:fs'
import path from 'node:path'
import { deliveryReceipt, NOT_SENT } from '../../shared/choice'
import { SharingScope } from '../continuity/sharing'
import { forEachLogEntry } from '../conversation/log'
import { redact } from '../conversation/redact'
import { safePath } from '../employees/writer'

// 按电脑的日历取前一天，不减固定毫秒数（夏令时）。
export function workDay(date: Date, offset = 0) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset - Number(date.getHours() < 3), 12)
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-')
}

type Line = { day: string; at: number; role: '老板' | '员工' | '例行任务' | '进度'; text: string }

// 分身关掉后仍有归档，显示编号还会被复用，按目录区分来源。
function sources(dir: string) {
  const clones = safePath(dir, '分身')
  if (!fs.lstatSync(clones, { throwIfNoEntry: false })) return [dir]
  return [dir, ...fs.readdirSync(clones, { withFileTypes: true })
    .filter(c => c.isDirectory() && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(c.name))
    .map(c => safePath(dir, path.join('分身', c.name)))]
}

export async function material(dir: string, from: string, through: string, signal: AbortSignal) {
  const days = new Map<string, Line[]>()
  let latest = ''
  for (const [index, source] of sources(dir).entries()) {
    if (signal.aborted) return
    safePath(source, '对话')
    const who = index ? '分身' + index : '本人'
    let scope = new SharingScope()
    let turn: Line[] = []
    let receipt: string | undefined
    const limited = new Set<string>()
    const routines = new Set<string>()
    const unsent = new Map<string, Line[]>() // 没发给大脑的原话：不算老板交代过，重试送达了再放回那一轮
    let routine = false
    function finish() {
      if (!scope.limited) for (const row of turn) {
        if (row.day < latest) continue
        if ((row.role === '老板' || (row.role === '员工' && !routine)) && row.day > latest) {
          latest = row.day
          for (const key of days.keys()) if (key < latest) days.delete(key)
        }
        if (!days.has(row.day)) days.set(row.day, [])
        days.get(row.day)!.push(row)
      }
      if (receipt && scope.limited) limited.add(receipt)
      routine = false
      receipt = undefined
      scope = new SharingScope()
      turn = []
    }
    const result = await forEachLogEntry(source, e => {
      if (signal.aborted) return
      if (e.类 === '标记') {
        // 重试不重复记原话，回执有可能晚于第一句进度。
        if (typeof e.内容 === 'string' && /^(?:重试已送达|答了题) #\d+$/.test(e.内容)) {
          receipt = e.内容
          if (limited.has(receipt)) scope.limited = true
          routine = routines.has(receipt)
          turn.unshift(...(unsent.get(receipt) ?? []))
          unsent.delete(receipt)
        }
        if (receipt && typeof e.内容 === 'string' && NOT_SENT.test(e.内容)) {
          const at = turn.findLastIndex(row => row.role === '老板' || row.role === '例行任务')
          if (at >= 0) unsent.set(receipt, turn.splice(at, 1))
        }
        if (e.内容 === '结束' || e.内容 === '被打断') finish()
        return
      }
      if (e.类 === '你') {
        receipt = deliveryReceipt(e)
        unsent.delete(receipt) // 同一道题重新答了：上次没发出的那句作废
        if (limited.has(receipt)) scope.limited = true
        routine = !!e.例行任务
        if (routine) routines.add(receipt)
      }
      const step = e.内容 as { 种类?: string; 标题?: string } | null
      const role = e.类 === '你' ? (e.例行任务 ? '例行任务' : '老板') : e.类 === '员工' ? '员工'
        : e.类 === '过程' && step?.种类 === '进度' ? '进度' : undefined
      const text = role === '进度' ? step?.标题 : e.内容
      if (!role || typeof text !== 'string' || !text.trim()) return
      // 先判整轮再截日期。跨 3 点的限用话也能挡住另一半，包含拆开的回复。
      if (scope.observe(text, e.类 !== '你')) return
      const time = new Date(e.时间)
      if (!Number.isFinite(time.getTime())) return
      const day = workDay(time)
      if (day < from || day > through || day < latest) return
      turn.push({ day, at: time.getTime(), role,
        text: `[${who} ${time.toTimeString().slice(0, 5)} ${role}] ${shorten(redact(text), MATERIAL_LIMIT, 32000)}` })
    })
    if (!result.ok) throw new Error('对话没读全')
    finish()
  }
  if (!latest) return
  const rows = days.get(latest)!.sort((a, b) => a.at - b.at)
  // 已按时间合并本人和分身。只拼装预算内的首尾，避免将一整天的长对话连成一个巨串。
  let text = ''
  for (const row of rows) {
    if (text) text += '\n'
    text += row.text
    if (text.length <= MATERIAL_LIMIT) continue
    let end = ''
    for (let i = rows.length - 1; i >= 0 && end.length < 32000; i--) {
      end = rows[i]!.text + (end ? '\n' + end : '')
    }
    text = shorten(text + end, MATERIAL_LIMIT, 32000)
    break
  }
  return { day: latest, text }
}
