import os from 'node:os'
import path from 'node:path'
import { BRAIN_IDS, type BrainId } from '../../shared/types'
import type { Catalog, Kind, ToolItem } from '../../shared/skills'
import { redact } from '../conversation/redact'
import { locateProgram } from '../brains/locate'
import { rootDirs, type Place } from '../paths'
import { children, field, json, read, skillEntries, type Entry } from './files'
import { pluginEntries } from './plugins'

function programExists(brain: BrainId) {
  if (process.env.CREWDECK_TEST === '1' && !process.env['CREWDECK_BRAIN_' + brain.toUpperCase()]) return false
  try {
    return !!locateProgram(brain)
  } catch {
    return false
  }
}

async function instructions(dir: string): Promise<string> {
  const lines = []
  for (const child of await children(dir)) {
    const file = path.join(dir, child.name)
    if (child.isDirectory()) lines.push(await instructions(file))
    if (child.isFile() && child.name.endsWith('.md')) lines.push(await read(file))
  }
  return lines.join('\n')
}

async function employees(place: Place) {
  const base = rootDirs(place.root).employees
  const people = []
  for (const child of await children(base)) {
    if (!child.isDirectory() || child.name.startsWith('.')) continue
    const dir = path.join(base, child.name)
    const config = await json(path.join(dir, '员工.json'))
    let text = await read(path.join(dir, '我是谁.md'))
    if ((await children(dir)).some(e => e.name === '方法' && e.isDirectory())) {
      text += '\n' + await instructions(path.join(dir, '方法'))
    }
    people.push({ id: child.name, name: field(config.名字) || child.name, text: redact(text) })
  }
  return people
}

function mentions(text: string, name: string) {
  const literal = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp('(?<![a-z0-9_-])' + literal + '(?![a-z0-9_-])', 'i').test(text)
}

// 本机没有目录可对照时，只认带类型的明确点名，不把说明里的每个英文单词都当成技能。
function explicit(text: string) {
  const names = new Map<string, { kind: Kind; name: string }>()
  const add = (kind: string, raw: string) => {
    const token = raw.trim()
    const quoted = token.match(/^(?:《([^》]+)》|`([^`]+)`)$/)
    const name = quoted ? (quoted[1] ?? quoted[2])?.trim() : token
    if (!name || /^(?:没有|无|SKILL\.md|技能|插件|MCP)$/i.test(name)) return
    if (!quoted && !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/i.test(name)) return
    names.set(kind + name.toLowerCase(), { kind: kind === '插件' ? '插件' : '技能', name })
  }
  for (const m of text.matchAll(/(技能|插件)[ \t]*[：:][ \t]*([^。；;\n]+)/g)) {
    for (const part of m[2]!.split(/[、，,]/)) add(m[1]!, part)
  }
  for (const m of text.matchAll(/(技能|插件)\s*[：:]?\s*(《[^》\n]+》|`[^`\n]+`)/g)) {
    add(m[1]!, m[2]!)
  }
  for (const m of text.matchAll(/(?:使用|调用|用|加载|通过)\s*([\w.-]+)\s*(技能|插件)/g)) add(m[2]!, m[1]!)
  for (const m of text.matchAll(/(《[^》\n]+》|`[^`\n]+`)\s*(技能|插件)/g)) add(m[2]!, m[1]!)
  for (const m of text.matchAll(/(?:\/([\w.-]+))?\/skills\/([\w.-]+)\/SKILL\.md/gi)) {
    add('技能', m[1] === 'shipwright-mini' ? 'Shipwright' : m[2]!)
  }
  return [...names.values()]
}

const lower = (value: string) => value.normalize().toLowerCase()

/** 同一个包在 Claude 是目录，在其他大脑可能拆成包名-模块名。按模块并集核对是否装全。 */
function groupItems(kind: Kind, entries: Entry[], available: Set<BrainId>) {
  const bundles = new Set(entries.flatMap(e => e.group ? [lower(e.group)] : []))
  const prefixes = [...bundles, 'shipwright'].sort((a, b) => b.length - a.length)
  const groups = new Map<string, Entry[]>()
  for (const entry of entries) {
    const name = lower(entry.name)
    const folder = lower(entry.folder)
    // 单个模块可直接链接成包名，文件头里却只有短名。先看安装目录，再看声明名。
    const group = kind === '技能' && (entry.group
      || prefixes.find(prefix => folder === prefix || folder.startsWith(prefix + '-'))
      || prefixes.find(prefix => name.startsWith(prefix + '-')))
    const key = group ? lower(group) : name
    const list = groups.get(key) ?? []
    list.push(entry)
    groups.set(key, list)
  }
  return [...groups].map(([key, list]) => {
    const first = list.find(e => !e.broken && e.description) ?? list.find(e => !e.broken) ?? list[0]!
    const name = key === 'shipwright' ? 'Shipwright' : list.find(e => e.group)?.group ?? first.name
    const moduleOf = (e: Entry) => lower(e.name).startsWith(key + '-') ? e.name.slice(key.length + 1) : e.name
    const modules = new Map<string, string>()
    for (const e of kind === '插件' ? [first] : list) {
      const mod = moduleOf(e)
      if (!modules.has(mod) || !modules.get(mod)) modules.set(mod, e.broken ? '' : e.text)
    }
    const states = {} as ToolItem['states']
    const installed: ToolItem['installed'] = {}
    for (const brain of BRAIN_IDS) {
      const here = list.filter(e => e.brain === brain)
      if (!available.has(brain)) states[brain] = '这家没装'
      else if (here.some(e => e.collision)) states[brain] = '认不全（撞名）'
      else if (here.some(e => e.broken)) states[brain] = '装了但读不出'
      else if (!here.length) states[brain] = '没装'
      else {
        const present = [...new Set(here.map(moduleOf))]
        if (kind === '技能' && modules.size > 1) installed[brain] = present
        states[brain] = present.length < modules.size ? '没装全' : '装好了'
      }
    }
    const description = list.find(e => e.groupDescription)?.groupDescription || first.description || (kind === '插件' ? first.text : '装了但读不出')
    const item: ToolItem = {
      kind, id: kind + ':' + key, name, description, states, installed, users: [],
      modules: [...modules].map(([name, text]) => ({ name, text: text || '装了但读不出' }))
    }
    const aliases = new Set([name])
    if (kind === '插件' && /-mcp$/i.test(name)) aliases.add(name.slice(0, -4))
    for (const e of list) {
      if (e.group) {
        aliases.add(e.group + ':' + e.folder)
        aliases.add(e.group + '-' + e.folder)
      } else {
        aliases.add(e.name)
        aliases.add(e.folder)
      }
    }
    return { item, aliases, target: first.target }
  })
}

export async function scanCatalog(place: Place, available = new Set(BRAIN_IDS.filter(programExists))) {
  const home = os.homedir()
  const roots = {
    claude: process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(home, '.claude'),
    codex: process.env.CODEX_HOME?.trim() || path.join(home, '.codex'),
    dsh: (process.env.CREWDECK_TEST === '1' && process.env.CREWDECK_DSH_HOME) || path.join(home, '.dsh'),
    agy: path.join(home, '.gemini', 'config')
  }
  const shared = path.join(home, '.agents', 'skills')
  const [people, plugins, ...skills] = await Promise.all([
    employees(place), pluginEntries(roots),
    ...BRAIN_IDS.map(brain => skillEntries(brain, path.join(roots[brain], 'skills'))),
    skillEntries('codex', shared), skillEntries('dsh', shared),
    skillEntries('dsh', path.join(place.state, 'dsh', 'home', 'skills'))
  ])
  const rows = [...groupItems('技能', skills.flat(), available), ...groupItems('插件', plugins, available)]
  const absent: Catalog['absent'] = []
  for (const { id, name, text } of people) {
    for (const { aliases, item } of rows) {
      if ([...aliases].some(alias => alias && mentions(text, alias))) item.users.push({ id, name })
    }
    for (const entry of explicit(text)) {
      if (!rows.some(row => row.item.kind === entry.kind && [...row.aliases].some(a => lower(a) === lower(entry.name)))) {
        absent.push({ employee: id, ...entry })
      }
    }
  }
  const catalog: Catalog = { items: rows.map(row => row.item), absent }
  return { catalog, targets: new Map(rows.map(row => [row.item.id, row.target])) }
}
