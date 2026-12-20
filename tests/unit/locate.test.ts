import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { brainEnv, cleanEnv, locateProgram } from '../../src/main/brains/locate'
import { buildInstructions } from '../../src/main/brains/instructions'
import { clearSession, loadSession, saveSession } from '../../src/main/brains/sessions'
import { MASK, redact, redactDeep } from '../../src/main/conversation/redact'
import { until } from './brain-helpers'
import { tempRoot } from './helpers'

describe('找程序、干净环境、说明、会话号', () => {
  it('L1 去掉改地址和钥匙的变量，代理和别的照留', () => {
    const out = cleanEnv({ PATH: '/bin', HOME: '/h', HTTPS_PROXY: 'p', OPENAI_API_KEY: 'k', OPENAI_BASE_URL: 'u', ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'u', ANTHROPIC_AUTH_TOKEN: 't', CODEX_API_KEY: 'c', DEEPSEEK_API_KEY: 'd', CLAUDE_CODE_USE_BEDROCK: '1', CREWDECK_HOME: '/x', CODEX_HOME: '/c' })
    expect(Object.keys(out).sort()).toEqual(['CODEX_HOME', 'HOME', 'HTTPS_PROXY', 'PATH'])
  })

  it('L2 在 PATH 里找；测试用的替身只在测试模式认', () => {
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
    for (const want of ['演练员工', '我是演练员工。', '/r/演练项目', '进度：', '/r/员工/演练员工/对话', '方法/做事方法.md', '老板是船长']) expect(s).toContain(want)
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
    const p = brainEnv({ PATH: '/usr/bin:/bin' }).PATH!.split(':')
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

describe('R12 从程序坞启动', () => {
  it('没有任何编码设置时补 UTF-8，已有任一项时保留原值', () => {
    expect(brainEnv({ PATH: '/usr/bin:/bin', LANG: '' }).LANG).toBe('en_US.UTF-8')
    for (const name of ['LANG', 'LC_ALL', 'LC_CTYPE']) {
      const env = brainEnv({ [name]: 'zh_CN.UTF-8' })
      expect(env[name]).toBe('zh_CN.UTF-8')
      if (name !== 'LANG') expect(env.LANG).toBeUndefined()
    }
  })
  // 每次重载相当于重开 Crewdeck。只跑临时脚本，绝不加载本机的登录配置。
  async function boot(profile: string) {
    vi.resetModules()
    const locate = await import('../../src/main/brains/locate')
    const HOME = tempRoot()
    const SHELL = path.join(HOME, 'login')
    const env = { HOME, SHELL, PATH: '/usr/bin:/bin', PRIVATE_PARENT: 'local' }
    fs.writeFileSync(SHELL, `#!/bin/sh
echo called >> "$HOME/calls"
[ "$1" = -ilc ] && [ -z "$PRIVATE_PARENT" ] || exit 1
if read -r line; then exit 1; fi
echo "欢迎登录"
${profile}
exec /bin/sh -c "$2"
`, { mode: 0o755 })
    const start = performance.now()
    await Promise.all([locate.initBrainEnv(env), locate.initBrainEnv(env)])
    return { ...locate, env, home: HOME, elapsed: performance.now() - start }
  }

  afterEach(() => { vi.unstubAllEnvs() })

  it('登录路径优先且去重，只取路径和编码，重复查找和启动也只读一次', async () => {
    const app = await boot('export PATH="$HOME/带 空格:$HOME:/bin:$HOME::." LANG=zh_CN.UTF-8 HTTPS_PROXY=ignore EXTRA=ignore')
    const { home, env } = app
    const tool = path.join(home, 'only-in-login')
    fs.writeFileSync(tool, '#!/bin/sh\n', { mode: 0o755 })
    expect(app.locateProgram('only-in-login', env)).toBe(tool)
    const child = app.brainEnv({ ...env, HTTPS_PROXY: 'original' })
    expect(child.PATH!.split(':').slice(0, 5)).toEqual([home + '/带 空格', home, '/bin', '/usr/bin', '/opt/homebrew/bin'])
    expect(child).toMatchObject({ LANG: 'zh_CN.UTF-8', HTTPS_PROXY: 'original' })
    expect(child.EXTRA).toBeUndefined()
    expect(app.brainEnv(child)).toEqual(child)
    expect(env.PATH).toBe('/usr/bin:/bin')
    await app.initBrainEnv(env)
    expect(fs.readFileSync(home + '/calls', 'utf8')).toBe('called\n')
  })

  it('只设了 LC_CTYPE 时不覆盖，登录路径为空仍可找程序', async () => {
    const app = await boot('export PATH="" LC_CTYPE=zh_CN.UTF-8')
    const env = app.brainEnv(app.env)
    expect(env.LC_CTYPE).toBe('zh_CN.UTF-8')
    expect(env.LANG).toBeUndefined()
    expect(env.PATH).toMatch(/^\/usr\/bin:\/bin:/)
  })

  it.each(['exit 1', 'echo PATH=/wrong; exit 0', 'printf "%70000s" x; export PATH=/wrong'])('登录失败、输出无效或过多时静默兜底 %s', async profile => {
    const app = await boot(profile)
    expect(app.brainEnv(app.env)).toMatchObject({ LANG: 'en_US.UTF-8', PATH: expect.stringMatching(/^\/usr\/bin:\/bin:\/opt\/homebrew\/bin:/) })
  })

  it('登录程序不存在时仍保留原路径和编码', async () => {
    vi.resetModules()
    const app = await import('../../src/main/brains/locate')
    const env = { SHELL: tempRoot() + '/missing', PATH: '/bin', LC_ALL: 'zh_CN.UTF-8' }
    await app.initBrainEnv(env)
    expect(app.brainEnv(env)).toMatchObject({ PATH: expect.stringMatching(/^\/bin:/), LC_ALL: 'zh_CN.UTF-8' })
  })

  it.each(['/bin/sleep 5 &', '/bin/sleep 5 >/dev/null 2>&1 &'])('收到完整登录环境就返回并清理后台进程：%s', async command => {
    const app = await boot(`export PATH="$HOME:$PATH" LANG=zh_CN.UTF-8
${command}
echo $! > "$HOME/sleep.pid"`)
    const pid = Number(fs.readFileSync(app.home + '/sleep.pid', 'utf8'))
    expect(pid).toBeGreaterThan(1)
    try {
      expect.soft(app.elapsed).toBeLessThan(2000)
      const env = app.brainEnv(app.env)
      expect.soft(env.PATH!.split(':')[0]).toBe(app.home)
      expect.soft(env.LANG).toBe('zh_CN.UTF-8')
      await vi.waitFor(() => {
        expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }))
      }, { timeout: 1000 })
    } catch (error) {
      // 即使回归测试失败，也不留下测试启动的 sleep。
      try { process.kill(pid, 'SIGKILL') } catch { /* 已被收掉 */ }
      throw error
    }
  })

  it('登录脚本卡住时限时收掉，后续可直接运行假程序', async () => {
    const app = await boot('echo $$ > "$HOME/pid"; trap "" TERM; /bin/sleep 10')
    expect(app.elapsed).toBeLessThanOrEqual(2500)
    const pid = Number(fs.readFileSync(app.home + '/pid', 'utf8'))
    await until(() => {
      try { process.kill(-pid, 0); return false } catch { return true }
    }, 1000)
    const { execFileSync } = await import('node:child_process')
    const tool = app.home + '/tool'
    fs.writeFileSync(tool, '#!/bin/sh\necho "$LANG:$PATH"\n', { mode: 0o755 })
    expect(execFileSync(tool, { env: app.brainEnv(app.env), encoding: 'utf8' })).toMatch(/^en_US.UTF-8:\/usr\/bin:\/bin:/)
  })

  it('四家接头启动假会话、拉模型、写交接和查额度时都传入登录环境', async () => {
    const { home, env } = await boot('export PATH="$HOME:$PATH" LANG=zh_CN.UTF-8')
    const { ClaudeBrain } = await import('../../src/main/brains/claude')
    const { CodexBrain } = await import('../../src/main/brains/codex')
    const { AgyBrain } = await import('../../src/main/brains/agy')
    const { DshBrain } = await import('../../src/main/brains/dsh')
    const { askClaudeModels } = await import('../../src/main/brains/claude-models')
    const { officialDraft } = await import('../../src/main/handoff/official')
    const { queryAgy } = await import('../../src/main/quota/agy')
    const { queryCodex } = await import('../../src/main/quota/codex')
    const args = { ...env, FAKE_CLAUDE_LIST: '1', FAKE_MARK_DIR: home, CODEX_HOME: home, FAKE_AGY_SESSIONS: home + '/sessions' }
    fs.symlinkSync(process.execPath, home + '/node')
    for (const id of ['claude', 'codex', 'agy', 'dsh']) {
      fs.symlinkSync(path.resolve('tests/fakes/fake-' + id + '.mjs'), home + '/' + id + '.mjs')
      fs.writeFileSync(home + '/' + id, `#!/bin/sh
case "$PATH:$LANG" in "$HOME:/usr/bin:/bin:"*:zh_CN.UTF-8) ;; *) exit 1 ;; esac
if [ "${id}" = claude ]; then [ "$CLAUDE_CODE_DISABLE_BACKGROUND_TASKS" = 1 ] || exit 1; fi
echo "${id} $1" >> "$HOME/started"
case "$*" in
  *--safe-mode*) echo '{"result":"交接正常"}'; exit 0 ;;
  'exec --json '*) echo '{"type":"item.completed","item":{"type":"agent_message","text":"交接正常"}}'
    echo '{"type":"turn.completed"}'; exit 0 ;;
esac
exec "$HOME/node" "$HOME/${id}.mjs" "$@"
`, { mode: 0o755 })
    }
    const claude = home + '/claude'
    const brains = [
      new ClaudeBrain(claude, args), new CodexBrain(home + '/codex', args),
      new AgyBrain(home + '/agy', args, { usage: home + '/usage' }),
      new DshBrain(home + '/dsh', args, { home: home + '/dsh-home', patch: home + '/patch', credentials: home + '/fake' })
    ]
    for (const brain of brains) {
      try {
        await brain.open()
        await brain.start({ cwd: home, instructions: '演练' })
        // Claude 起新会话后立即返回，等假程序确认环境再关闭。
        if (brain instanceof ClaudeBrain) await until(() => fs.readFileSync(home + '/started', 'utf8').includes('claude -p'))
      } finally {
        brain.close()
      }
    }
    expect(await askClaudeModels(claude, args, home)).toBeInstanceOf(Array)
    for (const id of ['claude', 'codex'] as const) {
      expect(await officialDraft(id, home + '/' + id, args, '写交接', { cwd: home, setting: {} })).toBe('交接正常')
    }
    const opts = { timeoutMs: 5000, now: Date.now }
    expect((await queryAgy(home + '/agy', args, opts)).状态).toBe('有数')
    expect((await queryCodex(home + '/codex', args, opts)).状态).toBe('有数')
    expect(fs.readFileSync(home + '/calls', 'utf8')).toBe('called\n')
  })

  it('设置页检测、升级、刷新版本都传入登录环境', async () => {
    const { home } = await boot('export PATH="$HOME:$PATH" LANG=zh_CN.UTF-8')
    const cli = home + '/claude'
    fs.writeFileSync(cli, `#!/bin/sh
case "$PATH:$LANG" in "$HOME:"*:zh_CN.UTF-8) ;; *) exit 1 ;; esac
case "$1" in
  auth) echo '{"loggedIn":true}' ;;
  --version) if [ -e "$HOME/new" ]; then echo 2.0.0; else echo 1.0.0; fi ;;
  update) : > "$HOME/new" ;;
esac
`, { mode: 0o755 })
    fs.writeFileSync(home + '/latest', '{"claude":"2.0.0"}')
    vi.stubEnv('HOME', home).stubEnv('CREWDECK_TEST', '1').stubEnv('CREWDECK_BRAIN_CLAUDE', cli)
    vi.stubEnv('CREWDECK_TEST_RELEASES', home + '/latest')
    const { BrainAccess } = await import('../../src/main/brains/access')
    const { BrainRefresh } = await import('../../src/main/brains/refresh')
    const refresh = new BrainRefresh()
    refresh.check('claude')
    expect(await refresh.available('claude')).toBe('1.0.0')
    const access = new BrainAccess(refresh, () => false)
    const row = () => access.snapshot().find(r => r.id === 'claude')!
    access.snapshot('check', 'claude')
    await until(() => !row().checking)
    expect(row()).toMatchObject({ connection: '已连接', current: '1.0.0', latest: '2.0.0' })
    access.snapshot('upgrade', 'claude')
    await until(() => !row().upgrading)
    expect(row().current).toBe('2.0.0')
  })

  it('主进程先初始化环境，第三方版本检查、手动测试和重测也沿用它', () => {
    const main = fs.readFileSync('src/main/index.ts', 'utf8')
    expect(main.match(/Promise\.all\(\[.*initBrainEnv\(\).*\]\)\.then\(\(\) => start\(keys\)\)/)).toBeTruthy()
    expect(main.match(/execFile\(program, \['--version'\], \{ env: brainEnv\(process\.env, 'claude'\)/)).toBeTruthy()
    for (const call of ['testModel', 'retestProvider']) {
      expect(main.split('await ' + call + '({')[1]?.split('})')[0]).toContain('baseEnv: brainEnv()')
    }
  })
})
