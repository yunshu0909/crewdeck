import fs from 'node:fs'
import path from 'node:path'
import type { MemoryItem } from '../../shared/types'
import { redact } from '../conversation/redact'
import { appendInside, createInside, readInside } from '../employees/writer'

// 记忆：`记忆/` 下一条一个文件，`记忆/MEMORY.md` 是索引（一条一行）。工作记录：`工作记录/记录.md` 逐行追加。

const pad = (n: number) => String(n).padStart(2, '0')
const stamp = (d: Date) =>
  `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
const human = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`

/** 文件名里的短名：只留文字和数字，最多 16 个字。 */
export function slugOf(text: string): string {
  const s = Array.from(text.replace(/[^\p{L}\p{N}]+/gu, '')).slice(0, 16).join('')
  return s || '一条'
}

const INDEX_LINE = /^- (.*) · (\d{4}-\d{2}-\d{2} \d{2}:\d{2}) · (\S+\.md)(?: · (本人|\.clone-[a-f0-9-]+))?$/

export function addMemory(dir: string, text: string, now: Date = new Date(), source?: string): MemoryItem {
  const clean = redact(text.trim())
  if (!clean) throw new Error('要记的内容是空的')
  const one = clean.replace(/\s+/g, ' ').slice(0, 200)
  const base = `${stamp(now)}-${slugOf(clean)}`
  let name = `${base}.md`
  for (let i = 2; fs.existsSync(path.join(dir, '记忆', name)); i++) name = `${base}-${i}.md`
  createInside(dir, path.join('记忆', name), `${clean}\n`)
  if (readInside(dir, path.join('记忆', 'MEMORY.md')) === undefined) createInside(dir, path.join('记忆', 'MEMORY.md'), '# 记忆\n\n')
  appendInside(dir, path.join('记忆', 'MEMORY.md'), `- ${one} · ${human(now)} · ${name}${source ? ` · ${source}` : ''}\n`)
  return { 文件: name, 一句话: one, 时间: now.toISOString() }
}

type IndexedMemory = MemoryItem & { source?: string }

function memoryIndex(dir: string): IndexedMemory[] {
  let text: string | undefined
  try {
    text = readInside(dir, path.join('记忆', 'MEMORY.md'))
  } catch {
    return []
  }
  if (!text) return []
  const items: IndexedMemory[] = []
  for (const line of text.split('\n')) {
    const m = INDEX_LINE.exec(line.trim())
    if (m) items.push({ 一句话: m[1]!, 时间: m[2]!, 文件: m[3]!, ...(m[4] ? { source: m[4] } : {}) })
  }
  return items
}

/** 最近几条（按记下的先后）。 */
export function listMemory(dir: string, limit = 10): MemoryItem[] {
  return memoryIndex(dir).slice(-limit).map(({ 文件, 时间, 一句话 }) => ({ 文件, 时间, 一句话 }))
}

export function memorySince(dir: string, after: string, source: string): { cursor: string; lines: string[] } | undefined {
  const index = memoryIndex(dir)
  const newer = index.slice(index.findIndex((item) => item.文件 === after) + 1)
  const last = newer.at(-1)
  if (!last) return undefined
  const lines = newer.filter((item) => item.source !== source).slice(-20).map((item) => item.一句话)
  return { cursor: last.文件, lines }
}

export function addWorkNote(dir: string, text: string, now: Date = new Date()): void {
  const one = redact(text).trim().replace(/\s+/g, ' ')
  if (!one) return
  if (readInside(dir, path.join('工作记录', '记录.md')) === undefined) createInside(dir, path.join('工作记录', '记录.md'), '# 工作记录\n\n')
  appendInside(dir, path.join('工作记录', '记录.md'), `- ${human(now)} ${one}\n`)
}
