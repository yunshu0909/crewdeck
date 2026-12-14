import os from 'node:os'
import path from 'node:path'
import type { BrainId } from '../../shared/types'
import { children, field, json, object, read, type Entry } from './files'

// MCP 配置通常没有用途。优先用本机说明，缺省时认定稿中已有的常见名称。
const purposes = new Map([
  ['playwright', '本地无头浏览器渲染、真实点击走查与高清页面截图'],
  ['github', '读取仓库 Issue / PR / Release 状态与代码提交记录'],
  ['feishu', '连接飞书文档、多维表格与知识库接口']
])

/** 只投影启用项的名字、用途和说明，绝不把参数、环境、地址或配置原文放进清单。 */
export async function pluginEntries(roots: Record<BrainId, string>) {
  const entries: Entry[] = []
  function add(brain: BrainId, key: string, file: string, description = '', mcp = true) {
    const name = field(key.split('@')[0])
    if (!name || /[\r\n]/.test(name)) return
    const common = purposes.get(name.toLowerCase().replace(/-mcp$/, ''))
    const usage = description || common || (mcp ? '通过 MCP 使用 ' : '使用插件 ') + name
    entries.push({ brain, name, folder: name, target: file, description, text: usage })
  }
  async function servers(brain: BrainId, file: string) {
    const data = await json(file)
    for (const [key, raw] of Object.entries(object(data.mcpServers ?? data.mcp_servers))) {
      const value = object(raw)
      if (!raw || value.disabled === true || value.enabled === false) continue
      add(brain, key, file, field(value.description))
    }
  }

  const { claude, codex, dsh, agy } = roots
  await servers('claude', path.join(os.homedir(), '.claude.json'))
  await servers('claude', path.join(claude, '.claude.json'))
  await servers('claude', path.join(claude, 'settings.json'))
  const settings = path.join(claude, 'settings.json')
  const enabled = object((await json(settings)).enabledPlugins)
  const installed = path.join(claude, 'plugins', 'installed_plugins.json')
  const plugins = object((await json(installed)).plugins)
  for (const key of new Set([...Object.keys(enabled), ...Object.keys(plugins)])) {
    if (enabled[key] === false) continue
    const raw = plugins[key]
    const item = Array.isArray(raw) ? raw.find(v => !object(v).scope || object(v).scope === 'user') : raw
    if (!item && enabled[key] !== true) continue
    const dir = field(object(item).installPath)
    const manifest = path.join(dir, '.claude-plugin', 'plugin.json')
    const info = path.isAbsolute(dir) ? await json(manifest) : {}
    add('claude', key, info.name ? manifest : item ? installed : settings, field(info.description), false)
  }

  const toml = path.join(codex, 'config.toml')
  for (const section of (await read(toml)).split(/(?=^\s*\[)/m)) {
    const header = section.match(/^\s*\[\s*(plugins|mcp_servers)\.(?:"([^"]+)"|'([^']+)'|([\w-]+))\s*\]/)
    if (!header || /^\s*enabled\s*=\s*false\b/m.test(section)) continue
    const key = header[2] || header[3] || header[4]!
    if (header[1] === 'mcp_servers') {
      add('codex', key, toml, field(section.match(/^\s*description\s*=\s*["'](.*?)["']/m)?.[1]))
      continue
    }
    const [name, market] = key.split('@')
    let manifest = ''
    let desc = ''
    if (name && market && [name, market].every(s => /^[\w-][\w.-]*$/.test(s))) {
      const base = path.join(codex, 'plugins', 'cache', market, name)
      for (const version of (await children(base)).reverse()) {
        const file = path.join(base, version.name, '.codex-plugin', 'plugin.json')
        const info = await json(file)
        if (!info.name) continue
        manifest = file
        desc = field(info.description) || field(object(info.interface).shortDescription)
        break
      }
    }
    add('codex', key, manifest || toml, desc, false)
  }
  await servers('agy', path.join(agy, 'mcp_config.json'))
  await servers('dsh', path.join(dsh, 'mcp.json'))
  // DSH 的桌面覆盖层由 Crewdeck 原样传给 acp。只读 mcp-manager.config.servers 下一级键名。
  const patch = path.join(dsh, 'profiles', 'desktop', 'cordis.patch.yml')
  const lines = (await read(patch)).split(/\r?\n/)
  let manager = -1
  let serversIndent = -1
  let current = ''
  const addCurrent = () => {
    if (current) add('dsh', current, patch)
    current = ''
  }
  for (const line of lines) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    const indent = line.length - line.trimStart().length
    if (indent <= serversIndent) {
      addCurrent()
      serversIndent = -1
    }
    if (indent <= manager) manager = -1
    if (/^- id:\s*['"]?mcp(?:-manager)?['"]?$/.test(line.trim())) manager = indent
    if (manager < 0) continue
    if (indent === manager + 4 && line.trim() === 'servers:') serversIndent = indent
    if (serversIndent < 0) continue
    if (indent === serversIndent + 2) {
      addCurrent()
      current = line.trim().match(/^['"]?([\w.-]+)['"]?:/)?.[1] ?? ''
    }
    if (indent === serversIndent + 4 && /^(enabled: false|disabled: true)/.test(line.trim())) current = ''
  }
  addCurrent()
  return entries
}
