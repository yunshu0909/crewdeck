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

// 只放本机判断出的固定文案，不把系统错误、文件路径或程序输出当成可直接显示的理由。
export class LocalDraftError extends Error {}

export interface HandoffRequest {
  cwd: string
  session?: string
  setting: BrainSetting
  signal?: AbortSignal
  useNativeDefault?: boolean
  firstPage?: { timeout: number; record: (pid: number) => void }
  daily?: { record: (pid: number) => void; current: () => boolean }
}

const TIME_LIMIT = 85000
export function draftLimit(request: HandoffRequest) {
  return request.firstPage?.timeout ?? (request.daily ? DAILY_TIMEOUT : TIME_LIMIT)
}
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
    let stderr = ''
    let failed = false
    let launchFailed = false
    const output = await new Promise<string | undefined>((resolve) => {
      const group = request.daily ?? request.firstPage
      const child = spawn(program, args, { cwd: dir ?? request.cwd, env: safeEnv, detached: !!group,
        stdio: 'pipe' })
      if (group && child.pid) {
        reapDraft(child, signal)
        group.record(child.pid)
      }
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        if (request.firstPage && stderr.length < 16384) stderr += chunk
      })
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
        child.stderr.destroy()
        resolve(undefined)
      }
      const timer = setTimeout(stop, draftLimit(request))
      signal?.addEventListener('abort', stop, { once: true })
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        result += chunk
        if (result.length > OUTPUT_LIMIT) stop()
      })
      child.stdin.on('error', () => undefined)
      child.on('error', () => { launchFailed = true; stop() })
      child.on('close', (code) => {
        cleanup()
        failed = code !== 0
        resolve((!failed || request.firstPage) && result.length <= OUTPUT_LIMIT ? result : undefined)
      })
      child.stdin.end(prompt, 'utf8')
    })
    if (request.firstPage && launchFailed) throw new LocalDraftError('没能启动大脑程序，请检查安装后重试。')
    if (!output) {
      if (request.firstPage && stderr.trim()) throw new Error(stderr.trim())
      return undefined
    }
    if (kind === 'claude') {
      const result = JSON.parse(output) as { is_error?: boolean; result?: string }
      if (request.firstPage && (failed || result.is_error)) throw new Error(result.result || stderr)
      return result.is_error ? undefined : result.result
    }
    const events = output.trim().split('\n').map((line) => JSON.parse(line) as { type: string; message?: string; error?: { message?: string }; item?: { type: string; text?: string } })
    if (request.firstPage && (failed || events.some(e => e.type === 'turn.failed') || !events.some(e => e.type === 'turn.completed'))) {
      const failure = events.findLast(e => e.type === 'turn.failed' || e.type === 'error')
      throw new Error(failure?.error?.message || failure?.message || stderr)
    }
    if (!events.some((event) => event.type === 'turn.completed') || events.some((event) => event.type === 'turn.failed')) return undefined
    return events.filter((e) => e.type === 'item.completed' && e.item?.type === 'agent_message').map((e) => e.item?.text).join('\n\n')
  } catch (error) {
    if (request.firstPage) {
      if (error instanceof SyntaxError) throw new LocalDraftError('没有返回可读取的整理结果。')
      throw error
    }
    return undefined
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
}
