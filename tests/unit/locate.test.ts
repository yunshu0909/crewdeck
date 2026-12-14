import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { brainEnv, cleanEnv, execFileProgram, launchOf, locateProgram, searchDirs } from '../../src/main/brains/locate'
import { buildInstructions } from '../../src/main/brains/instructions'
import { clearSession, loadSession, saveSession } from '../../src/main/brains/sessions'
import { MASK, redact, redactDeep } from '../../src/main/conversation/redact'
import { tempRoot } from './helpers'

describe('找程序、干净环境、说明、会话号', () => {
  it('L1 去掉改地址和钥匙的变量，代理和别的照留', () => {
    const out = cleanEnv({ PATH: '/bin', HOME: '/h', HTTPS_PROXY: 'p', OPENAI_API_KEY: 'k', OPENAI_BASE_URL: 'u', ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'u', ANTHROPIC_AUTH_TOKEN: 't', CODEX_API_KEY: 'c', DEEPSEEK_API_KEY: 'd', CLAUDE_CODE_USE_BEDROCK: '1', CREWDECK_HOME: '/x', CODEX_HOME: '/c' })
    expect(Object.keys(out).sort()).toEqual(['CODEX_HOME', 'HOME', 'HTTPS_PROXY', 'PATH'])
  })

  it.skipIf(process.platform === 'win32')('L2 在 PATH 里找；测试用的替身只在测试模式认', () => {
    const dir = tempRoot()
    const prog = path.join(dir, 'codex')
    fs.writeFileSync(prog, '#!/bin/sh\n')
    fs.chmodSync(prog, 0o755)
    expect(locateProgram('codex', { PATH: dir })).toBe(prog)
    expect(locateProgram('codex', { PATH: '/nonexistent', CREWDECK_BRAIN_CODEX: prog })).not.toBe(prog)
    expect(locateProgram('codex', { PATH: '/nonexistent', CREWDECK_BRAIN_CODEX: prog, CREWDECK_TEST: '1' })).toBe(prog)
  })

  it('L3 员工说明带上我是谁、工作目录、记住的规矩、对话在哪', () => {
    const s = buildInstructions({ 名字: '演练员工', 头衔: '试做小事', 我是谁: '我是演练员工。', 文件夹: '/r/员工/演练员工', 工作目录: '/r/演练项目', 方法: ['方法/做事方法.md'], 记忆: ['老板是船长'] })
    for (const want of ['演练员工', '我是演练员工。', '/r/演练项目', '记住：', '进度：', '/r/员工/演练员工/对话', '方法/做事方法.md', '老板是船长']) expect(s).toContain(want)
  })

  it('L4 会话号存在状态目录、按员工文件夹记', () => {
    const state = tempRoot()
    const dir = tempRoot()
    expect(loadSession(state, dir)).toBeUndefined()
    saveSession(state, dir, { 脑: 'codex', 会话: 't-1' })
    expect(loadSession(state, dir)).toEqual({ 脑: 'codex', 会话: 't-1' })
    expect(fs.readdirSync(dir)).toEqual([])
  })

  it('L5 上一件留下的：冒号下一行的引号钥匙打掉；用量数字不打；单纯的 token 照打', () => {
    const out = redact('{\n  "token":\n    "SyntheticNextLine99"\n}')
    expect(out).not.toContain('SyntheticNextLine99')
    expect(out).toContain(MASK)
    const usage = redactDeep({ tokenUsage: { inputTokens: 12345, outputTokens: 6789, totalTokens: 19134 }, token: 'SyntheticPlain99' }) as Record<string, unknown>
    expect(usage.tokenUsage).toEqual({ inputTokens: 12345, outputTokens: 6789, totalTokens: 19134 })
    expect(usage.token).toBe(MASK)
    expect(redact('token:\n下一步点击')).toBe('token:\n下一步点击')
  })
})

describe('审核后补的（找程序、打码、会话）', () => {
  it('L6 从桌面打开时 PATH 很短，给大脑的 PATH 补上常见安装位置', () => {
    const p = brainEnv({ PATH: '/usr/bin:/bin' }, 'darwin').PATH!.split(':')
    expect(p).toContain('/opt/homebrew/bin')
    expect(p).toContain('/usr/local/bin')
  })

  it('L7 用量类字段只放行纯数字；apiTokens、refresh_tokens 的字照打', () => {
    const out = redactDeep({ apiTokens: 'SyntheticApi99', refresh_tokens: ['SyntheticRef99'], inputTokens: 'SyntheticStr99', usage: { totalTokens: 42 } }) as Record<string, unknown>
    expect(JSON.stringify(out)).not.toMatch(/Synthetic/)
    expect(out.usage).toEqual({ totalTokens: 42 })
  })

  it('L8 同名员工删了重建，旧会话号清掉', () => {
    const state = tempRoot()
    const dir = tempRoot()
    saveSession(state, dir, { 脑: 'codex', 会话: 'old' })
    clearSession(state, dir)
    expect(loadSession(state, dir)).toBeUndefined()
  })
})

describe('首审后补的打码', () => {
  it('L9 文字里的用量数字照留；passwordAccount 不当计数；冒号下一行带标点的钥匙打掉', () => {
    expect(redact('这次 tokenUsage: 12345，inputTokens=6789')).toBe('这次 tokenUsage: 12345，inputTokens=6789')
    expect(redact('passwordAccount: SyntheticPwd99')).not.toContain('SyntheticPwd99')
    expect(redactDeep({ passwordAccount: 'SyntheticPwd99' })).toEqual({ passwordAccount: MASK })
    expect(redact('{\n  "token":\n    "abc!def#ghi$99"\n}')).not.toContain('abc!def#ghi$99')
  })
})

describe('复查后补的打码', () => {
  it('L10 冒号下一行带空格的引号值打掉；用量数字后跟句号照留', () => {
    expect(redact('password:\n  "Synthetic Multi Word99"')).not.toContain('Synthetic Multi Word99')
    expect(redact('tokenUsage: 12345.')).toBe('tokenUsage: 12345.')
  })
})

describe('0.1 留下的：命令输出打码', () => {
  it('O1 私钥开头和超长日志挤在同一行：正文照样打掉', async () => {
    const { redactOutput } = await import('../../src/main/conversation/redact')
    const out = ['正常一行', 'x'.repeat(2500) + '-----BEGIN RSA PRIVATE KEY-----', 'SyntheticKeyBody0123456789', '-----END RSA PRIVATE KEY-----', '最后一行'].join('\n')
    const r = redactOutput(out)
    expect(r).not.toContain('SyntheticKeyBody0123456789')
    expect(r).toContain('最后一行')
  })

  it('O2 很宽的日志（500 行、每行 1900 字）打码结果对、不卡死', async () => {
    const { redactOutput } = await import('../../src/main/conversation/redact')
    const line = 'aB3'.repeat(633)
    const lines = Array.from({ length: 500 }, () => line)
    // 埋一个要打掉的值、一行该留的正常字，验打码结果本身
    lines[480] = `${'aB3'.repeat(600)} password: "SyntheticWide99"`
    lines[499] = '最后一行照留'
    const out = lines.join('\n')
    // 量这段打码自己用掉的处理器时间，不量钟表：几套测试一起跑、机器忙时钟表会被别的进程拉长（#52 那次 3.23 秒），
    // 处理器时间不会。防的是打码卡死（那会是几秒到几分钟的处理器时间）；单跑约 0.3～0.5 秒。
    const cpu0 = process.cpuUsage()
    const r = redactOutput(out)
    const cpu = process.cpuUsage(cpu0)
    expect(r).not.toContain('SyntheticWide99')
    expect(r.split('\n')).toHaveLength(40)
    expect(r.split('\n').at(-1)).toBe('最后一行照留')
    expect(r.split('\n').at(-2)).toBe(line)
    expect((cpu.user + cpu.system) / 1000).toBeLessThan(3000)
  })
})

describe('Windows 上找程序', () => {
  const win = process.platform === 'win32'

  it('W1 PATH 用分号拆、键名不分大小写、带引号的目录照认，再补 npm 全局目录', () => {
    const dirs = searchDirs({ Path: 'C:\\Tools;"C:\\Program Files\\Git\\cmd";;', APPDATA: 'C:\\Users\\u\\AppData\\Roaming' }, 'C:\\Users\\u', 'win32')
    expect(dirs.slice(0, 2)).toEqual(['C:\\Tools', 'C:\\Program Files\\Git\\cmd'])
    expect(dirs).toContain('C:\\Users\\u\\AppData\\Roaming\\npm')
    expect(dirs).toContain('C:\\Users\\u\\.local\\bin')
  })

  it('W2 给大脑的环境只留一个 PATH、用分号连；Git Bash 的位置照留，换服务商的开关照去', () => {
    const env = brainEnv({ Path: 'C:\\Tools', CLAUDE_CODE_GIT_BASH_PATH: 'C:\\Git\\bin\\bash.exe', CLAUDE_CODE_USE_BEDROCK: '1' }, 'win32')
    expect(Object.keys(env).filter((k) => k.toUpperCase() === 'PATH')).toEqual(['PATH'])
    expect(env.PATH!.split(';')[0]).toBe('C:\\Tools')
    expect(env.CLAUDE_CODE_GIT_BASH_PATH).toBe('C:\\Git\\bin\\bash.exe')
    expect(env.CLAUDE_CODE_USE_BEDROCK).toBeUndefined()
  })

  it('W2b Windows 上变量名不分大小写：小写写的钥匙变量也去掉', () => {
    const env = cleanEnv({ anthropic_api_key: 'k', Openai_Base_Url: 'u', claude_code_git_bash_path: 'C:\\b.exe', Path: 'C:\\x' }, 'win32')
    expect(Object.keys(env).sort()).toEqual(['Path', 'claude_code_git_bash_path'])
    // 别的平台变量名分大小写，原样
    expect(Object.keys(cleanEnv({ anthropic_api_key: 'k' }, 'darwin'))).toEqual(['anthropic_api_key'])
  })

  it.runIf(win)('W3 按 PATHEXT 找 .exe/.cmd；npm 留给 Git Bash 的无扩展名脚本不认', () => {
    const a = tempRoot()
    const b = tempRoot()
    // 用一个本机不会装的名字：常见安装位置里不会碰巧有它
    const name = 'crewdeck-fake-brain'
    const ext = '.COM;.EXE;.BAT;.CMD'
    fs.writeFileSync(path.join(a, name), '#!/bin/sh\n')
    expect(locateProgram(name, { Path: a, PATHEXT: ext })).toBeUndefined()
    fs.writeFileSync(path.join(a, `${name}.cmd`), '@echo off\n')
    fs.writeFileSync(path.join(b, `${name}.exe`), '')
    expect(locateProgram(name, { Path: `${a};${b}`, PATHEXT: ext })).toBe(path.join(a, `${name}.cmd`))
    fs.writeFileSync(path.join(a, `${name}.exe`), '')
    expect(locateProgram(name, { Path: a, PATHEXT: ext })).toBe(path.join(a, `${name}.exe`))
  })

  const npmShim = (script: string) => [
    '@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', '',
    'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"', '  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', '',
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${script}" %*`
  ].join('\r\n')

  it.runIf(win)('W4 npm 的 .cmd 换成 node 加入口脚本；旁边有 node.exe 用它，没有用 PATH 里的', () => {
    const bin = tempRoot()
    const nodeDir = tempRoot()
    const shim = path.join(bin, 'codex.cmd')
    fs.writeFileSync(shim, npmShim('node_modules\\@openai\\codex\\bin\\codex.js'))
    fs.writeFileSync(path.join(nodeDir, 'node.exe'), '')
    const script = path.join(bin, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
    expect(launchOf(shim, ['app-server'], { Path: nodeDir })).toEqual({ file: path.join(nodeDir, 'node.exe'), args: [script, 'app-server'], env: {} })
    fs.writeFileSync(path.join(bin, 'node.exe'), '')
    fs.appendFileSync(shim, '\r\n') // 改了脚本：缓存按修改时间重读
    expect(launchOf(shim, ['--version'], { Path: nodeDir }).file).toBe(path.join(bin, 'node.exe'))
  })

  it.runIf(win)('W5 「set 变量，再起 .exe 跑脚本」的包装（DeepSeek Harness 桌面版的 dsh.cmd）', () => {
    const root = tempRoot()
    const bin = path.join(root, 'resources', 'runtime', 'cli', 'bin')
    fs.mkdirSync(bin, { recursive: true })
    fs.writeFileSync(path.join(root, 'DeepSeek Harness.exe'), '')
    const shim = path.join(bin, 'dsh.cmd')
    fs.writeFileSync(shim, [
      '@echo off', 'setlocal DisableDelayedExpansion', 'set "ELECTRON_RUN_AS_NODE=1"',
      '"%~dp0..\\..\\..\\..\\DeepSeek Harness.exe" --expose-internals "%~dp0..\\..\\..\\app.asar\\dsh\\cli.js" %*',
      'exit /b %errorlevel%'
    ].join('\r\n'))
    expect(launchOf(shim, ['--profile', 'acp'], {})).toEqual({
      file: path.join(root, 'DeepSeek Harness.exe'),
      args: ['--expose-internals', path.join(root, 'resources', 'app.asar', 'dsh', 'cli.js'), '--profile', 'acp'],
      env: { ELECTRON_RUN_AS_NODE: '1' }
    })
  })

  it.runIf(win)('W6 认不出的包装脚本：说清是哪个，不走 cmd.exe；execFile 那条路经回调报错', async () => {
    const bin = tempRoot()
    const shim = path.join(bin, 'agy.cmd')
    fs.writeFileSync(shim, '@echo off\r\ncall "%LOCALAPPDATA%\\agy\\agy.exe" %*\r\n')
    expect(() => launchOf(shim, [], {})).toThrow(/agy\.cmd.*批处理包装脚本/)
    const error = await new Promise<Error | null>((resolve) => execFileProgram(shim, ['--version'], {}, (e) => resolve(e)))
    expect(error?.message).toMatch(/认不出它实际要跑的程序/)
  })

  it.runIf(win)('W6b 引号里带 & 的路径、注释行、行首 @ 和 call、%环境变量% 都照 cmd 的意思读', () => {
    const base = tempRoot()
    const root = path.join(base, 'R&D Tools')
    const bin = path.join(root, 'bin')
    fs.mkdirSync(bin, { recursive: true })
    fs.writeFileSync(path.join(root, 'agy.exe'), '')
    const shim = path.join(bin, 'agy.cmd')
    fs.writeFileSync(shim, [
      '@echo off',
      'rem 旧写法："%~dp0old.exe" %*',
      ':: 也是注释 %*',
      '@call "%TOOLS_HOME%\\agy.exe" --quiet %*'
    ].join('\r\n'))
    expect(launchOf(shim, ['acp'], { TOOLS_HOME: root })).toEqual({ file: path.join(root, 'agy.exe'), args: ['--quiet', 'acp'], env: {} })
    const npmLike = path.join(bin, 'tool.cmd')
    fs.writeFileSync(npmLike, `@ECHO off\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%~dp0..\\agy.exe"  "%~dp0..\\x&y.js" %*\r\n`)
    expect(launchOf(npmLike, [], {})).toEqual({ file: path.join(root, 'agy.exe'), args: [path.join(root, 'x&y.js')], env: {} })
  })

  it('W7 别的平台、.exe 原样起', () => {
    expect(launchOf('/usr/local/bin/codex', ['x'], {}, 'darwin')).toEqual({ file: '/usr/local/bin/codex', args: ['x'], env: {} })
    expect(launchOf('C:\\bin\\claude.exe', ['x'], {}, 'win32')).toEqual({ file: 'C:\\bin\\claude.exe', args: ['x'], env: {} })
  })
})
