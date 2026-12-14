import { ChildProcess, execFile, spawn, type ChildProcessWithoutNullStreams, type ExecFileException, type ExecFileOptions, type SpawnOptions } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// 找程序、给它一个干净的环境。不反代：只起你电脑上已经装好的那一份，不中转、不改地址、不碰钥匙。

/** 会把请求指到别处、或者替工具带钥匙的变量，一律不带给大脑；你的代理设置是你的网络，照留。 */
const DROP = [
  /^ANTHROPIC_/,
  /^OPENAI_(API_KEY|BASE_URL|API_BASE|ORG|ORGANIZATION|PROJECT)/,
  /^CODEX_(?!HOME$)/, // 令牌、服务地址这类（CODEX_ACCESS_TOKEN、CODEX_*_BASE_URL、CODEX_EXEC_SERVER_URL……），只留 CODEX_HOME
  /^DEEPSEEK_/,
  /^DSH_/, // 它的数据目录、地址、权限这类，由 Crewdeck 自己设（只设 DSH_HOME）
  /^AZURE_OPENAI_/,
  // 换服务商的开关（CLAUDE_CODE_USE_*）和它自己会话里的变量（Crewdeck 在 Claude Code 里跑时会带）；你设置里的环境变量它自己读。
  // Windows 上 Claude Code 靠 CLAUDE_CODE_GIT_BASH_PATH 找 Git Bash：它只是本机程序位置，不改地址、不带钥匙，照留。
  /^CLAUDE_CODE_(?!GIT_BASH_PATH$)/,
  /^CLAUDECODE$/,
  /^CLAUDE_(PID|EFFORT)$/,
  /^AWS_BEARER_TOKEN_BEDROCK$/,
  /^(GOOGLE|GEMINI)_API_KEY$/,
  /^CREWDECK_(?!(TASK_TOKEN|USAGE_RECEIPTS)$)/ // 后台活的清理记号、用量回执目录要带给它起的后代，别的 Crewdeck 变量不带
]

const isWin = (platform: NodeJS.Platform) => platform === 'win32'

/** 按名字判断要不要去掉的变量名：Windows 上不分大小写（anthropic_api_key 子进程照样读得到），统一按大写比。 */
export const envKeyName = (key: string, platform: NodeJS.Platform = process.platform) => (isWin(platform) ? key.toUpperCase() : key)

export function cleanEnv(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(env)) if (!DROP.some((re) => re.test(envKeyName(k, platform)))) out[k] = v
  return out
}
const delimiterOf = (platform: NodeJS.Platform) => (isWin(platform) ? ';' : ':')
const pathOf = (platform: NodeJS.Platform) => (isWin(platform) ? path.win32 : path.posix)

/** Windows 的环境变量名不分大小写（常见的是 Path）：普通对象里要自己找。 */
function envValue(env: NodeJS.ProcessEnv, name: string, platform: NodeJS.Platform): string | undefined {
  if (!isWin(platform)) return env[name]
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase())
  return key === undefined ? undefined : env[key]
}

/** 常见的安装位置：从桌面打开的应用拿到的 PATH 可能很短（macOS 尤其如此）。 */
function commonDirs(env: NodeJS.ProcessEnv, home: string, platform: NodeJS.Platform): string[] {
  if (!isWin(platform)) {
    return ['/opt/homebrew/bin', '/usr/local/bin', path.posix.join(home, '.local/bin'), path.posix.join(home, '.npm-global/bin'), path.posix.join(home, '.bun/bin'), path.posix.join(home, '.volta/bin'), path.posix.join(home, 'bin'), '/usr/bin', '/bin']
  }
  const appData = envValue(env, 'APPDATA', platform) || path.win32.join(home, 'AppData', 'Roaming')
  const localAppData = envValue(env, 'LOCALAPPDATA', platform) || path.win32.join(home, 'AppData', 'Local')
  const programFiles = envValue(env, 'ProgramFiles', platform) || 'C:\\Program Files'
  return [
    path.win32.join(home, '.local', 'bin'), // Claude Code 原生安装
    path.win32.join(appData, 'npm'), // npm i -g
    path.win32.join(localAppData, 'pnpm'), // pnpm 全局
    path.win32.join(home, '.bun', 'bin'),
    path.win32.join(localAppData, 'Volta', 'bin'),
    path.win32.join(programFiles, 'nodejs')
  ]
}

/** 找程序的目录：先照 PATH，再补常见安装位置。 */
export function searchDirs(env: NodeJS.ProcessEnv = process.env, home = os.homedir(), platform: NodeJS.Platform = process.platform): string[] {
  const fromPath = (envValue(env, 'PATH', platform) ?? '').split(delimiterOf(platform))
    .map((d) => (isWin(platform) ? d.trim().replace(/^"(.*)"$/, '$1') : d))
    .filter(Boolean)
  return [...new Set([...fromPath, ...commonDirs(env, home, platform)])]
}

/** Windows 上能直接起的只有 .exe/.com；.cmd/.bat 是包装脚本，起之前要换算成它实际跑的程序。 */
const DIRECT = ['.exe', '.com']
const SCRIPTS = ['.cmd', '.bat']

/** 按 PATHEXT 的先后试扩展名；只认能起的这几种（.js、.vbs 这些不是 spawn 能直接起的）。 */
function windowsExtensions(env: NodeJS.ProcessEnv): string[] {
  const listed = (envValue(env, 'PATHEXT', 'win32') || '.COM;.EXE;.BAT;.CMD').split(';').map((e) => e.trim().toLowerCase())
  const usable = listed.filter((e) => DIRECT.includes(e) || SCRIPTS.includes(e))
  return usable.length ? [...new Set(usable)] : ['.com', '.exe', '.bat', '.cmd']
}

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}

function isExecutable(p: string, platform: NodeJS.Platform): boolean {
  if (isWin(platform)) return isFile(p) // Windows 没有执行位，靠扩展名
  try {
    fs.accessSync(p, fs.constants.X_OK)
    return isFile(p)
  } catch {
    return false
  }
}

/**
 * 找 `name` 这个程序。测试时可以用 CREWDECK_BRAIN_<名字> 指一个替身，只在测试模式认，
 * 平时不认（免得被人指到一个包装脚本上）。
 * Windows 上按 PATHEXT 试 .exe/.cmd 这些；没扩展名的同名文件（npm 给 Git Bash 留的 sh 脚本）不认。
 */
export function locateProgram(name: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | undefined {
  const override = env[`CREWDECK_BRAIN_${name.toUpperCase()}`]
  // 测试模式下指定了替身，它就是唯一候选：失效就报错，绝不回落去找你真的程序
  if (env.CREWDECK_TEST === '1' && override) {
    if (isExecutable(override, platform)) return override
    throw new Error(`测试指定的大脑程序不能用：${override}`)
  }
  const p = pathOf(platform)
  const exts = isWin(platform) ? windowsExtensions(env) : ['']
  const own = isWin(platform) ? p.extname(name).toLowerCase() : ''
  for (const dir of searchDirs(env, os.homedir(), platform)) {
    // 已经带了能起的扩展名（node.exe）就只试它本身
    for (const ext of own && exts.includes(own) ? [''] : exts) {
      const file = p.join(dir, name + ext)
      if (isExecutable(file, platform)) return file
    }
  }
  return undefined
}

/** 给大脑的环境：干净的，再把常见安装位置补进 PATH（它自己也要找 node、git 这些）。 */
export function brainEnv(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const out = cleanEnv(env, platform)
  const joined = searchDirs(env, os.homedir(), platform).join(delimiterOf(platform))
  // Windows 上原来的键多半叫 Path：只留一个，免得子进程拿到两份不一样的 PATH
  if (isWin(platform)) for (const key of Object.keys(out)) if (key.toUpperCase() === 'PATH') delete out[key]
  out.PATH = joined
  return out
}

/** 实际要起的：程序、它前面要垫的参数、它要的环境变量。 */
export interface Launch {
  file: string
  args: string[]
  env: Record<string, string>
}

/** 包装脚本换算的结果按文件和修改时间记一份；脚本改了（升级）就重读。 */
const shimCache = new Map<string, { stamp: string; launch: Omit<Launch, 'args'> & { prefix: string[] } }>()

function cmdTokens(line: string): string[] {
  const out: string[] = []
  const re = /"([^"]*)"|(\S+)/g
  for (let m = re.exec(line); m; m = re.exec(line)) out.push(m[1] ?? m[2]!)
  return out
}

/** 一行里最后一条命令：按引号外的 & 和 | 切（引号里的路径可以带 &），去掉行首的 @ 和 call。 */
function lastCommand(line: string): string {
  let quoted = false
  let start = 0
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (c === '"') quoted = !quoted
    else if (!quoted && (c === '&' || c === '|')) start = i + 1
  }
  return line.slice(start).trim().replace(/^@/, '').replace(/^call\s+/i, '')
}

/**
 * 读懂一份 Windows 包装脚本：npm 生成的那种（"%_prog%" "%dp0%\…\cli.js" %*），
 * 和「set 变量，再 "程序.exe" 参数 "脚本.js" %*」那种（DeepSeek Harness 桌面版带的 dsh.cmd）。
 * 也认行首的 @、call 和 %名字% 变量；再认不出就报错说清，不走 cmd.exe（多行参数、引号到 cmd 手里会变样）。
 */
function readShim(script: string, env: NodeJS.ProcessEnv): Omit<Launch, 'args'> & { prefix: string[] } {
  const text = fs.readFileSync(script, 'utf8')
  const dir = path.win32.dirname(script) + '\\'
  const cannot = (why: string) => new Error(`找到了 ${script}，但它是批处理包装脚本，Crewdeck 认不出它实际要跑的程序（${why}）`)
  const lines = text.split(/\r?\n/)
  // 注释行（rem、::）里的 %* 不算
  const run = lines.filter((l) => l.includes('%*') && !/^\s*@?(rem\b|::)/i.test(l)).at(-1)
  if (!run) throw cannot('没有转交参数的那一行')
  // 「a & b || "程序" "脚本" %*」只看最后一条命令；%* 之后的不管
  const command = lastCommand(run.slice(0, run.lastIndexOf('%*')))
  const vars: Record<string, string> = {}
  for (const line of lines) {
    const m = /^\s*@?set\s+"?([A-Za-z_][\w]*)=([^"]*)"?\s*$/i.exec(line)
    if (m && !m[2]!.includes('%') && !['dp0', '_prog', 'PATHEXT'].includes(m[1]!)) vars[m[1]!] = m[2]!
  }
  const expand = (token: string) => {
    let value = token.replace(/%~dp0%?|%dp0%/gi, dir)
    if (/^%_prog%$/i.test(value)) {
      // npm 的写法：脚本旁边有 node.exe 就用它，没有就用 PATH 里的 node
      const local = path.win32.join(dir, 'node.exe')
      value = isFile(local) ? local : locateProgram('node', env, 'win32') ?? 'node'
    }
    // 别的 %名字%：脚本自己 set 的，或者环境里有的（%LOCALAPPDATA% 这类），照 cmd 的样子换掉
    value = value.replace(/%([A-Za-z_][\w]*)%/g, (whole, name: string) => vars[name] ?? envValue(env, name, 'win32') ?? whole)
    if (value.includes('%')) throw cannot(`没认出的变量：${token}`)
    return value.startsWith(dir) ? path.win32.normalize(value) : value
  }
  const tokens = cmdTokens(command).map(expand)
  if (!tokens.length) throw cannot('转交参数的那一行是空的')
  let file = tokens[0]!
  if (!path.win32.isAbsolute(file)) file = locateProgram(file, env, 'win32') ?? file
  if (!DIRECT.includes(path.win32.extname(file).toLowerCase()) || !isFile(file)) throw cannot(`它要跑的 ${tokens[0]} 找不到或不是 .exe`)
  return { file, prefix: tokens.slice(1), env: vars }
}

/**
 * 起程序前换算一次：Windows 上的 .cmd/.bat 包装脚本换成它实际跑的程序（Node 不经 cmd.exe 起不了它们），
 * 别的原样。
 */
export function launchOf(program: string, args: readonly string[] = [], env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Launch {
  if (!isWin(platform) || !SCRIPTS.includes(path.win32.extname(program).toLowerCase())) return { file: program, args: [...args], env: {} }
  const st = fs.statSync(program)
  const stamp = `${st.size}:${st.mtimeMs}`
  let hit = shimCache.get(program)
  if (hit?.stamp !== stamp) {
    hit = { stamp, launch: readShim(program, env) }
    shimCache.set(program, hit)
  }
  return { file: hit.launch.file, args: [...hit.launch.prefix, ...args], env: { ...hit.launch.env } }
}

function prepared<T extends { env?: NodeJS.ProcessEnv; windowsHide?: boolean }>(program: string, args: readonly string[], options: T): { launch: Launch; options: T } {
  const launch = launchOf(program, args, options.env ?? process.env)
  const env = Object.keys(launch.env).length ? { ...(options.env ?? process.env), ...launch.env } : options.env
  // Windows 上别给每个大脑弹一个黑框
  return { launch, options: { ...options, ...(env ? { env } : {}), windowsHide: options.windowsHide ?? true } }
}

/**
 * 起一个大脑（或它的子命令）：和 spawn 一样，只是先把 Windows 包装脚本换算掉。
 * 包装脚本认不出时当场抛错（和 spawn 起不了 .cmd 时一样是同步的），错误里写清是哪个脚本。
 */
export function spawnProgram(program: string, args: readonly string[], options: SpawnOptions = {}): ChildProcessWithoutNullStreams {
  const { launch, options: opts } = prepared(program, args, options)
  return spawn(launch.file, launch.args, opts) as ChildProcessWithoutNullStreams
}

/** 和 execFile 一样，只是先把 Windows 包装脚本换算掉；认不出的包装脚本和起不来一样，经回调报错。 */
export function execFileProgram(
  program: string, args: readonly string[], options: ExecFileOptions,
  callback: (error: ExecFileException | null, stdout: string, stderr: string) => void
): ChildProcess {
  let ready: ReturnType<typeof prepared<ExecFileOptions>>
  try {
    ready = prepared(program, args, options)
  } catch (error) {
    process.nextTick(() => callback(error as ExecFileException, '', ''))
    return new ChildProcess() // 没起成：没有进程号，kill 什么也不做
  }
  return execFile(ready.launch.file, ready.launch.args, { ...ready.options, encoding: 'utf8' }, (error, stdout, stderr) => callback(error, String(stdout), String(stderr)))
}
