import fs from 'node:fs'
import path from 'node:path'
import { expect, it, vi, afterEach } from 'vitest'
import { BRAIN_IDS } from '../../src/shared/types'
import { scanCatalog } from '../../src/main/skills/catalog'
import { tempPlace, tempRoot } from './helpers'

afterEach(() => vi.unstubAllEnvs())

function sandbox() {
  const place = tempPlace()
  const home = tempRoot()
  vi.stubEnv('HOME', home)
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(home, '.claude'))
  vi.stubEnv('CODEX_HOME', path.join(home, '.codex'))
  vi.stubEnv('CREWDECK_TEST', '1')
  vi.stubEnv('CREWDECK_DSH_HOME', path.join(home, '.dsh'))
  function put(name: string, text: string) {
    const file = path.resolve(home, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
  }
  const scan = async () => (await scanCatalog(place, new Set(BRAIN_IDS))).catalog
  return { home, place, put, scan }
}

it('四家插件只认启用项，配置中的命令、环境、地址均不交给页面', async () => {
  const { put, scan } = sandbox()
  put('.claude/settings.json', JSON.stringify({ enabledPlugins: { 'demo@market': true, 'off@market': false } }))
  put('.claude.json', JSON.stringify({ mcpServers: { docs: { url: 'private-url' } } }))
  put('.codex/config.toml', '[plugins."demo@market"]\nenabled = true\n[mcp_servers.off]\nenabled=false\n[mcp_servers.docs]\ncommand="private-command"\n[mcp_servers.docs.env]\nNAME="private-env"')
  put('.codex/plugins/cache/market/demo/1/.codex-plugin/plugin.json', '{"name":"demo","description":"整理项目资料"}')
  put('.dsh/profiles/desktop/cordis.patch.yml', '- id: mcp-manager\n  config:\n    servers:\n      docs:\n        command: private-command\n      off:\n        enabled: false\n')
  put('.gemini/config/mcp_config.json', '{"mcpServers":{"docs":{"url":"private-url"},"off":{"disabled":true}}}')
  const data = await scan()
  expect(data.items.map(i => i.name).sort()).toEqual(['demo', 'docs'])
  expect(data.items.find(i => i.name === 'docs')?.states).toEqual({ claude: '装好了', codex: '装好了', dsh: '装好了', agy: '装好了' })
  expect(data.items.find(i => i.name === 'demo')?.description).toBe('整理项目资料')
  expect(JSON.stringify(data)).not.toMatch(/private-|market|\.toml/)
})

it('多模块按各家读到的并集判断，坏的和部分安装的都不报齐全；重新读取能恢复', async () => {
  const { put, scan, home, place } = sandbox()
  put('.claude/skills/kit/.claude-plugin/plugin.json', '{"name":"kit"}')
  const source = (n: string) => '---\nname: kit-' + n + '\ndescription: 测试\n---\n原文'
  put('.claude/skills/kit/skills/start/SKILL.md', source('start'))
  put('.claude/skills/kit/skills/read/SKILL.md', source('read'))
  put('.codex/skills/kit-start/SKILL.md', source('start'))
  put('.gemini/config/skills/kit-read/SKILL.md', '没有文件头')
  put(path.join(place.root, '员工', '甲', '方法', '指南.md'), '调用 kit:read。技能：ghost、unknown。')
  put(path.join(place.root, '员工', '乙', '我是谁.md'), '使用 kitchen。')
  fs.symlinkSync(home, path.join(home, '.codex/skills/kit-start/cycle'))
  const data = await scan()
  const kit = data.items.find(i => i.name === 'kit')!
  expect(kit.states).toEqual({ claude: '装好了', codex: '没装全', dsh: '没装', agy: '装了但读不出' })
  expect(kit.users.map(user => user.id)).toEqual(['甲'])
  expect(data.absent.map(item => item.name)).toEqual(['ghost', 'unknown'])
  put('.codex/skills/kit-read/SKILL.md', source('read'))
  expect((await scan()).items.find(i => i.name === 'kit')?.states.codex).toBe('装好了')
})

it('空目录、运行时目录不进清单，有说明却缺 SKILL.md 的仍提示读不出', async () => {
  const { home, put, scan } = sandbox()
  for (const root of ['.claude', '.codex', '.agents', '.dsh', '.gemini/config']) {
    fs.mkdirSync(path.join(home, root, 'skills/codex-primary-runtime'), { recursive: true })
    put(root + '/skills/runtime/cache.json', '{}')
  }
  put('.dsh/skills/海报/说明.md', '未完成的技能')
  const { items } = await scan()
  expect(items.map(item => item.name)).toEqual(['海报'])
  expect(items[0]?.states.dsh).toBe('装了但读不出')
})

it('整包链接和单模块链接归为同一项，包名及包名前缀都能匹配', async () => {
  const { place, home, put, scan } = sandbox()
  put('bundle/.claude-plugin/plugin.json', '{"name":"github-steward"}')
  for (const mod of ['publish', 'steward']) {
    put('bundle/skills/' + mod + '/SKILL.md', '---\nname: ' + mod + '\ndescription: 项目协作\n---\n正文')
  }
  for (const [folder, target] of [
    ['.claude/skills/github-steward', 'bundle'],
    ['.codex/skills/github-steward', 'bundle/skills/steward'],
    ['.gemini/config/skills/github-steward-publish', 'bundle/skills/publish']
  ] as const) {
    fs.mkdirSync(path.dirname(path.join(home, folder)), { recursive: true })
    fs.symlinkSync(path.join(home, target), path.join(home, folder))
  }
  put(path.join(place.root, '员工/甲/我是谁.md'), '技能：github-steward。')
  const { items, absent } = await scan()
  expect(items.map(i => i.name)).toEqual(['github-steward'])
  expect(items[0]?.modules.map(m => m.name).sort()).toEqual(['publish', 'steward'])
  expect(items[0]?.states).toEqual({ claude: '装好了', codex: '没装全', dsh: '没装', agy: '没装全' })
  expect(items[0]).toMatchObject({ installed: { codex: ['steward'], agy: ['publish'] }, users: [{ id: '甲' }] })
  expect(absent).toEqual([])
})

it('只对 Claude 放宽可选字段和纯正文，损坏的文件头仍不算装好', async () => {
  const { put, scan } = sandbox()
  for (const root of ['.claude', '.codex', '.dsh', '.gemini/config']) {
    put(root + '/skills/noname/SKILL.md', '---\ndescription: 整理\n---\n正文')
    put(root + '/skills/nodesc/SKILL.md', '---\nname: nodesc\n---\n首段用途\n\n其余说明')
    put(root + '/skills/nofm/SKILL.md', '只有正文')
    put(root + '/skills/invalid/SKILL.md', '---\nname: invalid\n缺结束符')
  }
  const { items } = await scan()
  for (const item of items) {
    expect(item.states.claude).toBe(item.name === 'invalid' ? '装了但读不出' : '装好了')
    for (const b of ['codex', 'dsh', 'agy'] as const) expect(item.states[b]).toBe('装了但读不出')
  }
  expect(items.find(i => i.name === 'nodesc')?.description).toBe('首段用途')
  expect(items.find(i => i.name === 'nofm')?.description).toBe('只有正文')
})

it('SKILL.md 文件链接只跟到大小合规的普通文件，配置和员工文件仍跳过链接', async () => {
  const { put, home, place, scan } = sandbox()
  put('source.md', '---\nname: linked\ndescription: 工具\n---\n正文')
  put('large.md', '---\nname: large\ndescription: 大文件\n---\n' + 'a'.repeat(4 * 1024 * 1024))
  for (const root of ['.claude', '.codex', '.dsh', '.gemini/config']) {
    for (const [name, source] of [['linked', 'source.md'], ['large', 'large.md'], ['directory', '.claude']] as const) {
      const dir = path.join(home, root, 'skills', name)
      fs.mkdirSync(dir, { recursive: true })
      fs.symlinkSync(path.join(home, source), path.join(dir, 'SKILL.md'))
    }
  }
  const employee = path.join(place.root, '员工/甲')
  fs.mkdirSync(employee, { recursive: true })
  fs.symlinkSync(path.join(home, 'source.md'), path.join(employee, '我是谁.md'))
  put('settings.json', '{"enabledPlugins":{"private":true}}')
  fs.symlinkSync(path.join(home, 'settings.json'), path.join(home, '.claude/settings.json'))
  const { items } = await scan()
  expect(items.map(i => i.name).sort()).toEqual(['directory', 'large', 'linked'])
  for (const item of items) {
    expect(item.users).toEqual([])
    for (const b of BRAIN_IDS) expect(item.states[b]).toBe(item.name === 'linked' ? '装好了' : '装了但读不出')
  }
})

it('中文说明和空值不生成缺失标签，只收明确的名字', async () => {
  const { put, place, scan } = sandbox()
  put(path.join(place.root, '员工/甲/我是谁.md'), [
    '用到的技能：写代码按 Shipwright 走。插件：没有。技能：先读说明再动手。插件：无。',
    '技能：draft-review、《排版助手》、`写作`。插件：《没有》、`无`、web-tools。',
    '技能：中文句子，先想清楚。插件：Run tests before release。'
  ].join('\n'))
  const { absent } = await scan()
  expect(absent.map(i => i.name).sort()).toEqual(['draft-review', '排版助手', '写作', 'web-tools'].sort())
})
