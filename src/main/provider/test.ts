// 第三方接入 · 测一下。
// 起本机 claude 的一个不发话测试：环境走和正式会话同一套 launch.ts，结果按 cliVersion/Key 版本/模型 UID 绑定写回。
// 固定提示词只读、不加载 MCP、不开浏览器；60 秒超时，重试 1 次（Key 错了不磨十几分钟）。

import crypto from 'node:crypto'
import { spawnProgram } from '../brains/locate'
import { classifyResult } from './classify'
import { settingsOverlay, thirdPartyEnv } from './launch'
import { PRESETS, modelDefaults, type ProviderId } from './presets'
import type { ProviderStore, TestStatus } from './store'

const TEST_PROMPT = 'Reply with exactly: CREWDECK_OK'
const TEST_TIMEOUT_MS = 60000
const TEST_RETRIES = 1

function runOnce(input: {
  program: string
  env: NodeJS.ProcessEnv
  args: string[]
  stdinText: string
  timeoutMs: number
}): Promise<{ exitCode: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawnProgram(input.program, input.args, { env: input.env, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      try {
        child.kill('SIGTERM')
      } catch {
        // 已经退了
      }
      setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          // 已经退了
        }
      }, 2000)
    }, input.timeoutMs)
    child.stdout.on('data', (c) => {
      stdout = (stdout + String(c)).slice(-5 * 1024 * 1024)
    })
    child.stderr.on('data', (c) => {
      stderr = (stderr + String(c)).slice(-2000)
    })
    child.on('error', (e) => {
      clearTimeout(timer)
      resolve({ exitCode: 127, stdout, stderr: `${stderr}\n${e.message}`, timedOut })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ exitCode: code, stdout, stderr, timedOut })
    })
    child.stdin.on('error', () => undefined)
    child.stdin.end(input.stdinText)
  })
}

/** 测一个模型。结果写回 store；返回这次的结果。 */
export async function testModel(input: {
  program: string
  store: ProviderStore
  baseEnv: NodeJS.ProcessEnv
  configDir: string
  cwd: string
  providerId: ProviderId
  modelName: string
  cliVersion: string
  timeoutMs?: number
}): Promise<TestStatus> {
  const preset = PRESETS[input.providerId]
  const model = input.store.modelOf(input.providerId, input.modelName)
  const key = input.store.readKey(input.providerId)
  const snapshot = input.store.snapshot(input.providerId, model, input.cliVersion)
  const runId = crypto.randomUUID()
  if (!key) throw new Error(`${preset.name} 的 Key 读不出，没法测`)
  const env = thirdPartyEnv(input.baseEnv, preset, model, key, { modelName: model.name, configDir: input.configDir })
  const args = [
    '--print',
    '--output-format',
    'json',
    '--tools',
    'Read',
    '--permission-mode',
    'dontAsk',
    '--strict-mcp-config',
    '--mcp-config',
    '{"mcpServers":{}}',
    '--no-chrome',
    '--settings',
    settingsOverlay(preset, model),
    '--setting-sources='
  ]

  let last = classifyResult({ exitCode: null, stdout: '', stderr: '', timedOut: false })
  for (let attempt = 0; attempt <= TEST_RETRIES; attempt++) {
    // 第一次没通过、准备重试前 Key/模型已经换了：不再用旧环境发第二次。
    if (attempt > 0 && !input.store.stillCurrent(input.providerId, model, snapshot)) break
    last = classifyResult(await runOnce({
      program: input.program,
      env,
      args,
      stdinText: TEST_PROMPT,
      timeoutMs: input.timeoutMs ?? TEST_TIMEOUT_MS
    }))
    if (last.ok || last.reason === 'key' || last.reason === 'balance' || last.reason === 'model') break
  }
  // 这中间 Key 换过、模型删了或重加了、CLI 换了：这次结果不写，交给新一轮。
  if (!input.store.stillCurrent(input.providerId, model, snapshot)) throw new Error('测的中间 Key 或模型换了，这次结果不写')
  return input.store.writeStatus(input.providerId, model, { ...last, runId }, input.cliVersion)
}

/** 这家全部模型逐个测；当前选中优先。失败也继续测完。 */
export async function retestProvider(input: {
  program: string
  store: ProviderStore
  baseEnv: NodeJS.ProcessEnv
  configDir: string
  cwd: string
  providerId: ProviderId
  cliVersion: string
  priorityModel?: string
  onResult?: (modelName: string, status: TestStatus) => void
}): Promise<TestStatus[]> {
  const view = input.store.providerView(input.providerId)
  const list = [...view.models].sort((a, b) => (a.name === input.priorityModel ? -1 : 0) - (b.name === input.priorityModel ? -1 : 0))
  const out: TestStatus[] = []
  for (const model of list) {
    try {
      const status = await testModel({ ...input, modelName: model.name })
      out.push(status)
      input.onResult?.(model.name, status)
    } catch {
      // 单个模型起不来：留待测，继续测这家别的
    }
  }
  return out
}
