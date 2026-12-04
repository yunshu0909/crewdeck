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

/** 从桌面打开的应用拿到的 PATH 很短，补上常见的安装位置。 */
export function searchDirs(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string[] {
  const fromPath = (env.PATH ?? '').split(':').filter(Boolean)
  const common = ['/opt/homebrew/bin', '/usr/local/bin', path.join(home, '.local/bin'), path.join(home, '.npm-global/bin'), path.join(home, '.bun/bin'), path.join(home, '.volta/bin'), path.join(home, 'bin'), '/usr/bin', '/bin']
  return [...new Set([...fromPath, ...common])]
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
export function brainEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out = cleanEnv(env)
  out.PATH = searchDirs(env).join(':')
  return out
}
