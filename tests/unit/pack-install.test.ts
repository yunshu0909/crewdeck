import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

// 只让装机脚本在内存文件系统里演练。打包、签名、查进程、退出和打开全部用替身。
const target = '/Applications/Crewdeck.app'
const output = '/fixture/dist/Crewdeck.app'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.resetModules()
})

async function install(statuses: number[], options: { out?: string; restart?: boolean; ancestor?: boolean; bundle?: number[] } = {}) {
  const actions: string[] = []
  const lines: string[] = []
  const note = (line: string) => { lines.push(line) }
  vi.spyOn(console, 'log').mockImplementation(note)
  vi.spyOn(console, 'warn').mockImplementation(note)
  vi.spyOn(console, 'error').mockImplementation(note)
  const argv = ['node', 'pack-app.mjs', '--install', '--out', options.out ?? path.dirname(output)]
  if (options.restart) argv.push('--restart')
  vi.stubGlobal('process', { ...process, argv, on: vi.fn(), exit: () => { throw new Error('停止安装') } })
  vi.doMock('node:fs', () => ({ default: {
    readFileSync: (file: string) => file.endsWith('VERSION') ? '1.0.0' : '{"bundleId":"local.crewdeck.app","signingFingerprint":"test"}',
    existsSync: () => true, realpathSync: Object.assign((s: string) => s, { native: (s: string) => s }),
    mkdtempSync: (s: string) => s + 'tmp', mkdirSync: vi.fn(), cpSync: vi.fn(), writeFileSync: vi.fn(), rmSync: vi.fn(),
    renameSync: (from: string, to: string) => {
      if (from === target) actions.push('移走旧版')
      if (to === target) actions.push('换上')
      if (to === output) actions.push('出包')
    }
  } }))
  vi.doMock('node:child_process', () => ({ spawnSync: (cmd: string, args: string[]) => {
    if (cmd === '/usr/bin/pgrep') {
      // macOS 默认排除调用者的祖先进程，只有加 -a 才能找到起这条命令的 Crewdeck。
      if (options.ancestor && !args.includes('-a')) return { status: 1 }
      if (args.includes('-f')) {
        expect(args).toEqual(['-a', '-f', '^/Applications/Crewdeck\\.app/Contents/'])
        const status = options.bundle?.shift() ?? 1
        actions.push('包内检查' + status)
        return { status }
      }
      expect(args).toEqual(['-a', '-x', 'Crewdeck'])
      const status = statuses.shift() ?? 1
      actions.push('进程检查' + status)
      return { status }
    }
    if (cmd === '/usr/bin/osascript') actions.push('退出')
    if (cmd === '/usr/bin/open') actions.push('打开' + args[0])
    if (cmd === '/usr/bin/ditto' && args[1]?.startsWith('/Applications/.crewdeck-new-')) actions.push('同目录暂存')
    if (cmd === '/usr/bin/codesign' && args.includes('--verify')) actions.push('验签')
    return { status: cmd === '/usr/bin/xcode-select' ? 1 : 0, stdout: cmd === '/usr/bin/file' ? 'arm64' : '' }
  } }))
  try {
    const script = '../../scripts/pack-app.mjs'
    await import(script)
  } catch (err) {
    if ((err as Error).message !== '停止安装') throw err
  }
  return { actions, text: lines.join('\n') }
}

it('开着时保留 dist 包，不动旧版，告知退出及一条命令换上重开', async () => {
  const { actions, text } = await install([0])
  expect(actions).toContain('出包')
  expect(actions).not.toContain('移走旧版')
  expect(actions).not.toContain('退出')
  expect(text).toMatch(/Crewdeck.*开着.*没装.*退出.*npm run pack:install -- --restart/)
  expect(text).not.toContain('装进「应用程序」')
})

it('没开时先签好并在同目录暂存，最后复查进程再替换', async () => {
  const { actions } = await install([1, 1])
  expect(actions).toContain('出包')
  expect(actions.slice(-6)).toEqual(['同目录暂存', '验签', '进程检查1', '包内检查1', '移走旧版', '换上'])
})

it.each([[1, 0], [2, 2]])('暂存时启动或进程检查失败也不替换 %i/%i', async (before, after) => {
  const { actions } = await install([before, after])
  expect(actions).toContain('出包')
  expect(actions).not.toContain('移走旧版')
})

it('明确要求重启时，等待进程消失再换上并打开', async () => {
  const { actions } = await install([0, 0, 1, 1, 1], { restart: true, bundle: [0, 1, 1] })
  expect(actions.slice(actions.indexOf('退出'))).toEqual([
    '退出', '进程检查0', '进程检查1', '包内检查0', '进程检查1', '包内检查1',
    '同目录暂存', '验签', '进程检查1', '包内检查1', '移走旧版', '换上', '打开' + target
  ])
})

it('输出目录直接选应用程序也不绕过检查', async () => {
  const { actions } = await install([0], { out: '/Applications' })
  expect(actions).toEqual(['验签', '进程检查0'])
})

it('发出退出请求后无法确认进程已退出，保留旧版且不重开', async () => {
  const { actions } = await install([0, 2], { restart: true })
  expect(actions.slice(-2)).toEqual(['退出', '进程检查2'])
  expect(actions).not.toContain('移走旧版')
})

it('从员工或帮手运行安装命令时也要查到祖先 Crewdeck', async () => {
  const { actions, text } = await install([0], { ancestor: true })
  expect(actions).not.toContain('移走旧版')
  expect(text).toContain('没装进去')
})

it.each([0, 2])('最后复查仍有 Electron Helper 或包内检查失败时不换包（%i）', async status => {
  const { actions } = await install([1, 1], { bundle: [1, status] })
  expect(actions).toContain('同目录暂存')
  expect(actions).not.toContain('移走旧版')
  expect(actions.at(-1)).toBe('包内检查' + status)
})
