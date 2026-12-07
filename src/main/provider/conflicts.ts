// 第三方接入 · Claude settings 冲突检查（只在第三方交互启动前做）。
// 扫用户配置目录的 settings.json，以及当前目录到 git 根（没有 git 就到家目录）的
// .claude/settings.json、.claude/settings.local.json；只找会让请求绕过注入或换认证的字段路径，绝不读值。
// 被注入覆盖的 ANTHROPIC_* 不算冲突。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const CONFLICT_ENV = new Set([
  'ANTHROPIC_CUSTOM_HEADERS',
  'HTTP_USER_AGENT',
  'MAX_THINKING_TOKENS',
  'CLAUDE_CODE_DISABLE_THINKING',
  'CLAUDE_CODE_DISABLE_1M_CONTEXT'
])

const OVERRIDDEN_ENV = new Set([
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_FABLE_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL'
])

const CONFLICT_TOP = ['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport']

function readJson(file: string): Record<string, unknown> | null | 'bad' {
  if (!fs.existsSync(file)) return null
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
  } catch {
    return 'bad'
  }
}

/** 从 cwd 往上到 git 根（含）或家目录（不含）的项目 settings 文件。 */
function projectSettingsFiles(cwd: string): string[] {
  const files: string[] = []
  const home = os.homedir()
  let dir = path.resolve(cwd)
  for (;;) {
    if (dir === home) break
    files.push(path.join(dir, '.claude', 'settings.json'), path.join(dir, '.claude', 'settings.local.json'))
    if (fs.existsSync(path.join(dir, '.git'))) break
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return files
}

/** 找冲突字段，返回字段路径（如 env.HTTP_USER_AGENT、apiKeyHelper）；不读值。 */
export function findSettingsConflicts(input: { cwd: string; configDir: string }): string[] {
  const found: string[] = []
  const add = (k: string) => {
    if (!found.includes(k)) found.push(k)
  }
  for (const file of [path.join(input.configDir, 'settings.json'), '/Library/Application Support/ClaudeCode/managed-settings.json', ...projectSettingsFiles(input.cwd)]) {
    const s = readJson(file)
    if (s === 'bad') {
      add(`settings.json 读不出（${path.basename(path.dirname(file)) || '用户'}）`)
      continue
    }
    if (!s || typeof s !== 'object') continue
    const env = s.env && typeof s.env === 'object' ? (s.env as Record<string, unknown>) : {}
    for (const k of Object.keys(env)) {
      if (CONFLICT_ENV.has(k) || (k.startsWith('ANTHROPIC_') && !OVERRIDDEN_ENV.has(k))) add(`env.${k}`)
    }
    for (const k of CONFLICT_TOP) if (k in s) add(k)
  }
  return found
}
