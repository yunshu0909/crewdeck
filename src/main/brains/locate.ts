import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { BrainId } from '../../shared/types'

// 找程序、给它一个干净的环境。不反代：只起你电脑上已经装好的那一份，不中转、不改地址、不碰钥匙。

/** 会把请求指到别处、或者替工具带钥匙的变量，一律不带给大脑；你的代理设置是你的网络，照留。 */
const DROP = [
  /^ANTHROPIC_/,
  /^OPENAI_(API_KEY|BASE_URL|API_BASE|ORG|ORGANIZATION|PROJECT)/,
  /^CODEX_(?!HOME$)/, // 令牌、服务地址这类（CODEX_ACCESS_TOKEN、CODEX_*_BASE_URL、CODEX_EXEC_SERVER_URL……），只留 CODEX_HOME
  /^DEEPSEEK_/,
  /^DSH_/, // 它的数据目录、地址、权限这类，由 Crewdeck 自己设（只设 DSH_HOME）
  /^AZURE_OPENAI_/,
  /^CLAUDE_CODE_/, // 换服务商的开关（CLAUDE_CODE_USE_*）和它自己会话里的变量（Crewdeck 在 Claude Code 里跑时会带）；你设置里的环境变量它自己读
  /^CLAUDECODE$/,
  /^CLAUDE_(PID|EFFORT)$/,
  /^AWS_BEARER_TOKEN_BEDROCK$/,
  /^(GOOGLE|GEMINI)_API_KEY$/,
  /^CREWDECK_(?!(TASK_TOKEN|USAGE_RECEIPTS)$)/ // 后台活的清理记号、用量回执目录要带给它起的后代，别的 Crewdeck 变量不带
]

export function cleanEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(env)) if (!DROP.some((re) => re.test(k))) out[k] = v
  return out
}

const locales = ['LANG', 'LC_ALL', 'LC_CTYPE'] as const
let loginDirs: string[] = []
const loginLocale: NodeJS.ProcessEnv = {}
let initialized: Promise<void> | undefined

/** 主进程启动时读一次。只向登录 shell 要四个字段，不把它的其他变量带回来，也不改 process.env。 */
export function initBrainEnv(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  return initialized ??= readLoginEnv(env).catch(() => undefined)
}

function readLoginEnv(env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise(resolve => {
    // 给定时器调度和清理留 50 ms，整个等待预算为 2500 ms。
    const deadline = performance.now() + 2500 - 50
    const shell = env.SHELL || os.userInfo().shell || '/bin/zsh'
    if (!path.isAbsolute(shell)) return resolve()
    const base: NodeJS.ProcessEnv = { SHELL: shell }
    for (const key of ['HOME', 'USER', 'LOGNAME', 'TMPDIR', 'ZDOTDIR', 'PATH', ...locales]) base[key] = env[key]
    // -i 同时加载 .zshrc。用 NUL 分隔，忽略启动脚本打印的欢迎语，路径可以有空格或换行。
    const command = String.raw`exec /usr/bin/printf '\000%s\000%s\000%s\000%s\000' "$PATH" "$LANG" "$LC_ALL" "$LC_CTYPE"`
    const child = spawn(shell, ['-ilc', command], {
      cwd: env.HOME, env: base, detached: true, stdio: ['ignore', 'pipe', 'ignore']
    })
    let output = ''
    let done = false
    // 登录脚本起的后台命令可能继续运行，成功和失败时都收掉整个进程组。
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      process.off('exit', finish)
      if (child.pid) {
        try { process.kill(-child.pid, 'SIGKILL') } catch { /* 已退出 */ }
      }
      child.stdout.destroy()
      resolve()
    }
    const timer = setTimeout(finish, deadline - performance.now())
    process.once('exit', finish)
    child.once('error', finish)
    child.once('close', finish)
    child.stdout.once('error', finish)
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      if (done) return
      output += chunk
      if (output.length > 65536 || performance.now() > deadline) return finish()
      // 后台命令可能一直占着输出管道。四个字段收齐就用，不等 close。
      const parts = output.split('\0')
      if (parts.length !== 6 || parts[5] !== '') return
      // 不引入相对目录，避免切到员工工作目录后执行同名文件。
      loginDirs = parts[1]!.split(':').filter(dir => path.isAbsolute(dir))
      locales.forEach((key, i) => {
        const value = parts[i + 2]
        if (value) loginLocale[key] = value
      })
      finish()
    })
  })
}

/** 登录环境优先，再沿用应用环境，最后补常见安装位置。 */
export function searchDirs(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string[] {
  const fromPath = (env.PATH ?? '').split(':').filter(Boolean)
  const common = ['/opt/homebrew/bin', '/usr/local/bin', path.join(home, '.local/bin'), path.join(home, '.npm-global/bin'), path.join(home, '.bun/bin'), path.join(home, '.volta/bin'), path.join(home, 'bin'), '/usr/bin', '/bin']
  return [...new Set([...loginDirs, ...fromPath, ...common])]
}

function isExecutable(p: string): boolean {
  try {
    fs.accessSync(p, fs.constants.X_OK)
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}

/**
 * 找 `name` 这个程序。测试时可以用 CREWDECK_BRAIN_<名字> 指一个替身，只在测试模式认，
 * 平时不认（免得被人指到一个包装脚本上）。
 */
export function locateProgram(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const override = env[`CREWDECK_BRAIN_${name.toUpperCase()}`]
  // 测试模式下指定了替身，它就是唯一候选：失效就报错，绝不回落去找你真的程序
  if (env.CREWDECK_TEST === '1' && override) {
    if (isExecutable(override)) return override
    throw new Error(`测试指定的大脑程序不能用：${override}`)
  }
  for (const dir of searchDirs(env)) {
    const p = path.join(dir, name)
    if (isExecutable(p)) return p
  }
  return undefined
}

/** 给大脑的环境：干净的，再把常见安装位置补进 PATH（它自己也要找 node、git 这些）。 */
export function brainEnv(env: NodeJS.ProcessEnv = process.env, brain?: BrainId): NodeJS.ProcessEnv {
  const out = cleanEnv(env)
  if (brain === 'claude') out.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '1'
  out.PATH = searchDirs(env).join(':')
  Object.assign(out, loginLocale)
  if (!locales.some(key => out[key])) out.LANG = 'en_US.UTF-8'
  return out
}
