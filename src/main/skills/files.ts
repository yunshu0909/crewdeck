import fs from 'node:fs/promises'
import path from 'node:path'
import type { BrainId } from '../../shared/types'
import { redact } from '../conversation/redact'

export interface Entry {
  brain: BrainId
  name: string
  folder: string
  description: string
  text: string
  target: string
  group?: string
  groupDescription?: string
  broken?: boolean
  collision?: boolean
}

export const stat = (file: string) => fs.stat(file).catch(() => undefined)
export const children = (dir: string) => fs.readdir(dir, { withFileTypes: true }).catch(() => [])

/** 配置和员工说明不跟随文件链接。技能文件单独解析链接后，也必须通过普通文件和大小检查。 */
export async function read(file: string) {
  try {
    const info = await fs.lstat(file)
    if (!info.isFile() || info.size > 4 * 1024 * 1024) return ''
    const text = await fs.readFile(file, 'utf8')
    return text.includes('\0') || text.includes('\uFFFD') ? '' : text
  } catch {
    return ''
  }
}

export function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export async function json(file: string) {
  try {
    return object(JSON.parse(await read(file)))
  } catch {
    return {}
  }
}

export function field(value: unknown) {
  return typeof value === 'string' ? redact(value.trim()) : ''
}

function metadata(body: string, brain: BrainId, folder: string) {
  const header = body.match(/^\uFEFF?---[ \t]*\r?\n(?:(.*?)\r?\n)?---[ \t]*(?:\r?\n|$)/s)
  const lines = (header?.[1] ?? '').split(/\r?\n/)
  function value(key: string) {
    const index = lines.findIndex(line => line.startsWith(key + ':'))
    if (index < 0) return ''
    let v = lines[index]!.slice(key.length + 1).trim().replace(/\s+#.*$/, '')
    if (/^[|>][+-]?$/.test(v) || !v) {
      const block = []
      for (const line of lines.slice(index + 1)) {
        if (/^\S/.test(line)) break
        block.push(line.trim())
      }
      v = block.join(' ').trim()
    }
    if (/^(null|~|true|false)$|^[\[{]/i.test(v)) return ''
    if (/^["']/.test(v) && (v.length < 2 || v.at(-1) !== v[0])) return ''
    return v.replace(/^["'](.*)["']$/, '$1').trim()
  }
  const name = value('name')
  const description = value('description')
  if (brain === 'claude') {
    // 允许省略字段或直接写正文，但缺结束符或写坏了的字段不能当成省略。
    const invalid = !body.trim() || (/^\uFEFF?---[ \t]*(?:\r?\n|$)/.test(body) && !header)
      || lines.some(line => /^[^\s#-]/.test(line) && !line.includes(':'))
      || (!name && lines.some(line => line.startsWith('name:')))
      || (!description && lines.some(line => line.startsWith('description:')))
    const content = header ? body.slice(header[0].length) : body
    const first = content.trim().split(/\r?\n\s*\r?\n/, 1)[0]?.replace(/\s+/g, ' ')
    return { name: name || folder, description: invalid ? '' : description || first || name || folder, broken: invalid }
  }
  const broken = !name || !description || (brain === 'dsh' && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name))
  return { name: name || folder, description, broken }
}

/** Codex 会递归发现技能，DSH 只读一层目录及平铺的 .md。Claude 还支持插件包里的 skills。 */
export async function skillEntries(brain: BrainId, root: string) {
  const entries: Entry[] = []
  const seen = new Set<string>()
  const base = await fs.realpath(root).catch(() => '')
  if (!base) return entries
  async function walk(dir: string, depth: number, group?: string, groupDescription?: string) {
    const real = await fs.realpath(dir).catch(() => '')
    if (!real || seen.has(real) || depth > 8) return
    // 指向上级的目录链接不能让扫描爬出技能目录、重扫整个家目录。
    if (depth && (real === path.parse(real).root || base.startsWith(real + path.sep))) return
    seen.add(real)
    for (const child of await children(dir)) {
      const target = path.join(dir, child.name)
      const info = child.isSymbolicLink() ? await stat(target) : child
      const flat = brain === 'dsh' && info?.isFile() && child.name.endsWith('.md')
      if (!flat && !info?.isDirectory()) continue
      if (brain === 'claude' && depth === 0) {
        if (child.name === 'synced') {
          for (const account of await children(target)) {
            if (account.isDirectory()) await walk(path.join(target, account.name), depth + 1)
          }
          continue
        }
        const manifest = path.join(target, '.claude-plugin')
        if ((await stat(manifest))?.isDirectory() && (await stat(path.join(target, 'skills')))?.isDirectory()) {
          const meta = await json(path.join(manifest, 'plugin.json'))
          await walk(path.join(target, 'skills'), depth + 1, field(meta.name) || child.name, field(meta.description))
          continue
        }
      }
      const file = flat ? target : path.join(target, 'SKILL.md')
      const exists = await stat(file)
      const count = entries.length
      if (brain === 'codex' && child.name !== 'SKILL.md') await walk(target, depth + 1)
      if (!exists) {
        if ((depth > 0 && brain === 'codex') || entries.length > count || child.name.startsWith('.')) continue
        // 空文件夹和运行时缓存没有技能证据。有说明却缺入口的仍列为读不出。
        if (!(await children(target)).some(e => e.isFile() && /\.md$/i.test(e.name))) continue
      }
      const source = exists?.isFile() && !flat ? await fs.realpath(file).catch(() => '') : file
      const text = source && exists?.isFile() ? redact(await read(source)) : ''
      const folder = flat ? path.basename(target, '.md') : child.name
      entries.push({ brain, ...metadata(text, brain, folder), folder, text, target, group, groupDescription })
    }
  }
  await walk(root, 0)
  if (brain === 'claude') {
    const aliases = new Map<string, Entry>()
    for (const item of entries) {
      if (item.broken) continue
      const key = [item.group, item.folder].join(':').replace(/[^a-zA-Z0-9_:-]/g, '-').toLowerCase()
      const other = aliases.get(key)
      if (other) {
        other.collision = true
        item.collision = true
      }
      aliases.set(key, item)
    }
  }
  return entries
}
