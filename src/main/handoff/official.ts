import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { draftProbe, reapDraft } from '../brains/lifecycle'
import { DAILY_TIMEOUT } from '../memory/daily-limits'
import { brainEnv } from '../brains/locate'
import { parsePick } from '../provider/guard'
import { markProviderManaged, resolveProviderLaunch, settingsOverlay, thirdPartyEnv } from '../provider/launch'
import type { ProviderStore } from '../provider/store'
import type { BrainSetting } from '../employees/brain-settings'

export interface HandoffRequest {
  cwd: string
  session?: string
  setting: BrainSetting
  signal?: AbortSignal
  useNativeDefault?: boolean
  daily?: { record: (pid: number) => void; current: () => boolean }
}

const TIME_LIMIT = 85000
export const OUTPUT_LIMIT = 256000

/** 独立的只读调用，不使用主对话接头的工具、回调或权限。 */
export async function officialDraft(
  kind: 'claude' | 'codex', program: string, env: NodeJS.ProcessEnv, prompt: string, request: HandoffRequest,
  claude?: { store?: ProviderStore; version?: string }
): Promise<string | undefined> {
  const { session, setting, signal } = request
  if (signal?.aborted) return undefined
  if (session && !/^[0-9a-f-]{36}$/i.test(session)) return undefined
  const target = parsePick(setting.模型)
  if (setting.模型?.includes('/') && (!target || kind !== 'claude' || session)) return undefined
  const dir = session ? undefined : fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-交接-'))
  let safeEnv = brainEnv(env, kind)
  try {
    let settings: string | undefined
    if (target) {
      let version = claude?.version
      if (request.daily) {
        // 第三方日报只需要当前版本做接入检查，不另起登录查询。
        const daily = request.daily
        version = await new Promise<string | undefined>(resolve => {
          const child = draftProbe(program, ['--version'], { env: safeEnv, timeout: 15000, maxBuffer: 1024 * 1024, signal },
            (err, out) => resolve(err ? undefined : out.trim()))
          if (child.pid) daily.record(child.pid)
        })
        if (!version || signal?.aborted || !daily.current()) return
      }
      const { preset, model, key, configDir, effort } = resolveProviderLaunch(claude?.store, version, request.cwd, target, setting.思考)
      safeEnv = markProviderManaged(thirdPartyEnv(safeEnv, preset, model, key, { modelName: target.modelName, configDir, effort }))
      settings = settingsOverlay(preset, model, effort)
    }
    const args = kind === 'claude'
      ? [
          '-p', '--output-format', 'json',
          ...(request.useNativeDefault && !setting.模型 ? [] : ['--model', target?.modelName ?? setting.模型 ?? 'sonnet']),
          ...(settings ? ['--settings', settings] : setting.思考 ? ['--effort', setting.思考] : []),
          '--safe-mode', '--setting-sources', '', '--disable-slash-commands', '--tools', '',
          '--strict-mcp-config', '--no-session-persistence', '--max-turns', '1',
          ...(session ? ['--resume', session] : [])
        ]
      : [
          'exec', '--json', '--ephemeral', '--sandbox', 'read-only', '--skip-git-repo-check',
          '-c', 'model_provider="openai"', '-c', 'mcp_servers={}', '-c', 'features.memories=false',
          '-c', 'features.shell_tool=false', '-c', 'features.web_search=false', '-c', 'web_search="disabled"',
          ...(setting.模型 ? ['--model', setting.模型] : []),
          ...(setting.思考 ? ['-c', `model_reasoning_effort=${JSON.stringify(setting.思考)}`] : []),
          ...(session ? ['resume', session] : []), '-'
        ]
    if (kind === 'claude') {
      safeEnv.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'
      safeEnv.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1'
      safeEnv.CLAUDE_CODE_DISABLE_PROJECT_MEMORY = '1'
    }
    const output = await new Promise<string | undefined>((resolve) => {
      const child = spawn(program, args, { cwd: dir ?? request.cwd, env: safeEnv, detached: !!request.daily, stdio: ['pipe', 'pipe', 'ignore'] })
      if (request.daily && child.pid) {
        reapDraft(child, signal)
        request.daily.record(child.pid)
      }
      let result = ''
      const cleanup = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', stop)
      }
      const stop = () => {
        cleanup()
        child.kill('SIGKILL')
        child.stdin.destroy()
        child.stdout.destroy()
        resolve(undefined)
      }
      const timer = setTimeout(stop, request.daily ? DAILY_TIMEOUT : TIME_LIMIT)
      signal?.addEventListener('abort', stop, { once: true })
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        result += chunk
        if (result.length > OUTPUT_LIMIT) stop()
      })
      child.stdin.on('error', () => undefined)
      child.on('error', stop)
      child.on('close', (code) => {
        cleanup()
        resolve(code === 0 && result.length <= OUTPUT_LIMIT ? result : undefined)
      })
      child.stdin.end(prompt, 'utf8')
    })
    if (!output) return undefined
    if (kind === 'claude') {
      const result = JSON.parse(output) as { is_error?: boolean; result?: string }
      return result.is_error ? undefined : result.result
    }
    const events = output.trim().split('\n').map((line) => JSON.parse(line) as { type: string; item?: { type: string; text?: string } })
    if (!events.some((event) => event.type === 'turn.completed') || events.some((event) => event.type === 'turn.failed')) return undefined
    return events.filter((e) => e.type === 'item.completed' && e.item?.type === 'agent_message').map((e) => e.item?.text).join('\n\n')
  } catch {
    return undefined
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
}
