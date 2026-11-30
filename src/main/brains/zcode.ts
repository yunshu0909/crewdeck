import { execFile, execFileSync, spawn, type ChildProcessByStdio } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import type { Readable } from 'node:stream'
import { promisify } from 'node:util'
import { redact, redactOutput } from '../conversation/redact'
import { expandHome } from '../paths'
import { composeText, type AttachFile } from './attach'
import { brainEnv } from './locate'
import { versionOf } from './refresh'
import type { Brain, BrainEvent, BrainInfo, StartOptions, StepKind } from './types'

const runFile = promisify(execFile)
const CHECK_SETTINGS = '请在终端检查 ZCode 的模型设置和登录'
const BAD_TURN = `ZCode 没能完成这一轮，${CHECK_SETTINGS}`
const UNCONFIRMED = 'ZCode 没有确认是否收到这句，请先核对工作结果再重试'
const SANDBOX = `(version 1)
(allow default)
(deny file-write*
  (subpath (param "ZCODE_HOME")) (subpath (param "DSH_HOME"))
  (subpath (param "REAL_ZCODE_HOME")) (subpath (param "REAL_DSH_HOME"))
  (literal (param "PROVIDER")) (literal (param "CREDENTIALS")))`

type Json = Record<string, unknown>
type Step = { 种类: StepKind; 标题: string }
type Child = ChildProcessByStdio<null, Readable, Readable>

const object = (v: unknown): Json => v && typeof v === 'object' ? v as Json : {}
const str = (v: unknown): string => typeof v === 'string' ? v : ''
const displayId = (v: unknown): string | undefined => {
  const s = str(v)
  return /^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,159}$/.test(s) && redact(s) === s ? s : undefined
}

function realPath(p: string): string {
  try {
    return fs.realpathSync(p)
  } catch {
    return p
  }
}

/** CLI 正常收 SIGTERM 自己停工具。强制收尾时，Bash 可能在自己建的进程组里。 */
export function signalZCode(pid: number, signal: 'SIGTERM' | 'SIGKILL'): void {
  const groups = new Set([pid])
  if (signal === 'SIGKILL') {
    try {
      const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,pgid='], { encoding: 'utf8' }).trim().split('\n')
      const children = new Map<number, Array<{ child: number; group: number }>>()
      for (const row of rows) {
        const [child, parent, group] = row.trim().split(/\s+/).map(Number)
        if (!child || !parent || !group) continue
        const list = children.get(parent) ?? []
        list.push({ child, group })
        children.set(parent, list)
      }
      const pending = [pid]
      for (const parent of pending) {
        for (const { child, group } of children.get(parent) ?? []) {
          pending.push(child)
          groups.add(group)
        }
      }
    } catch {
      // 主进程组仍可清掉。
    }
  }
  for (const group of groups) {
    try {
      process.kill(-group, signal)
    } catch {
      // 这一组已经退出。
    }
  }
}

function stepOf(p: Json): Step {
  const tool = displayId(p.toolName) ?? '工具'
  const input = object(p.input)
  if (tool === 'Bash') return { 种类: '命令', 标题: redact(str(input.command)) || 'Bash' }
  const file = redact(str(input.file_path || input.filePath || input.path))
  if (tool === 'Edit' || tool === 'Write' || tool === 'MultiEdit') return { 种类: '改文件', 标题: file || tool }
  return { 种类: '其他', 标题: file ? `${tool} ${file}` : tool }
}

type Turn = {
  child: Child
  localId: string
  session?: string
  id?: string
  stopped: boolean
  result?: string
  failed?: boolean
  cancelled?: boolean
  mismatch?: boolean
  messages: Map<string, string>
  said: Set<string>
  tools: Map<string, Step>
  stderr: string
  resolve: (v: { turnId: string }) => void
  reject: (e: Error) => void
}

export class ZCodeBrain implements Brain {
  readonly id = 'zcode'
  private emit: (e: BrainEvent) => void = () => {}
  private info: BrainInfo
  private readonly env: NodeJS.ProcessEnv
  private readonly sandbox: string[]
  private opts?: StartOptions
  private turn?: Turn

  constructor(private readonly program: string, env: NodeJS.ProcessEnv, private readonly data: string) {
    const home = env.HOME || os.homedir()
    const actualHome = os.userInfo().homedir
    const provider = realPath(expandHome(env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE?.trim() || '~/.zcode/v2/provider_config.json', home))
    const credentials = realPath(expandHome(env.ZCODE_CREDENTIALS_FILE?.trim() || '~/.zcode/v2/credentials.json', home))
    this.env = brainEnv(env)
    for (const key of Object.keys(this.env)) if (key.startsWith('ZCODE_')) delete this.env[key]
    const database = path.join(data, '会话.sqlite')
    Object.assign(this.env, {
      ZCODE_DATA_BASE_DIR: data,
      // CLI 分开解析会话库和运行目录。两个同义参数都给定，工作目录的 .env 不会改掉库的位置。
      ZCODE_SESSION_DB_PATH: database,
      ZCODE_SESSION_DB: database,
      ZCODE_STORAGE_DIR: path.join(data, '运行'),
      ZCODE_LOG_DIR: path.join(data, '日志'),
      ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: provider,
      ZCODE_CREDENTIALS_FILE: credentials
    })
    this.sandbox = ['-p', SANDBOX,
      '-D', `ZCODE_HOME=${path.join(home, '.zcode')}`,
      '-D', `DSH_HOME=${path.join(home, '.dsh')}`,
      '-D', `REAL_ZCODE_HOME=${path.join(actualHome, '.zcode')}`,
      '-D', `REAL_DSH_HOME=${path.join(actualHome, '.dsh')}`,
      '-D', `PROVIDER=${provider}`, '-D', `CREDENTIALS=${credentials}`, program]
    this.info = { 脑: this.id, 程序: program, 版本: '', 登录: '不知道', 计费: '不知道' }
  }

  get pid(): number | undefined { return this.turn?.child.pid }

  onEvent(cb: (e: BrainEvent) => void): void { this.emit = cb }

  async open(): Promise<BrainInfo> {
    try {
      const { stdout } = await runFile('/usr/bin/sandbox-exec', [...this.sandbox, '--version'], { env: this.env, timeout: 10000, maxBuffer: 16384 })
      const version = versionOf(stdout)
      if (!version) throw new Error('缺版本')
      this.info = { ...this.info, 版本: version }
      return this.info
    } catch {
      throw new Error('ZCode 无法启动：请在终端检查 zcode --version')
    }
  }

  async start(opts: StartOptions): Promise<{ resumed: boolean }> {
    this.opts = opts
    return { resumed: !!opts.resume }
  }

  async send(text: string, files?: AttachFile[]): Promise<{ turnId: string }> {
    if (!this.opts || this.turn) throw new Error('ZCode 还没准备好发话')
    const { cwd, resume, instructions, handoffPending, handoffIfNew } = this.opts
    fs.mkdirSync(this.data, { recursive: true })
    const message = composeText(text, files)
    const prompt = [
      message.startsWith('/') ? `老板发来这句话：\n${message}` : message,
      resume ? '' : instructions,
      handoffPending ?? (resume ? '' : handoffIfNew)
    ].filter(Boolean).join('\n\n')
    const args = [`--prompt=${prompt}`, '--cwd', cwd, '--mode', 'yolo', '--output-format', 'stream-json']
    if (resume) args.push('--resume', resume)
    const child = spawn('/usr/bin/sandbox-exec', [...this.sandbox, ...args], { cwd, env: this.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    return new Promise((resolve, reject) => {
      const turn: Turn = {
        child, localId: randomUUID(), stopped: false, stderr: '',
        messages: new Map(), said: new Set(), tools: new Map(), resolve, reject
      }
      this.turn = turn
      this.emit({ t: 'process' })
      this.publishModel(undefined, undefined)
      createInterface({ input: child.stdout }).on('line', (line) => this.line(turn, line, resume))
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => { turn.stderr = (turn.stderr + chunk).slice(-8192) })
      child.once('error', () => this.finish(turn, null, resume, true))
      child.once('close', (code) => this.finish(turn, code, resume))
    })
  }

  private publishModel(模型: string | undefined, provider: string | undefined): void {
    const 供应商 = provider === 'baiduqianfan' ? '百度千帆' : provider
    if (this.info.模型 === 模型 && this.info.供应商 === 供应商) return
    this.info = { ...this.info, 模型, 供应商 }
    this.emit({ t: 'info', info: this.info })
  }

  private line(turn: Turn, line: string, resume?: string): void {
    if (this.turn !== turn || turn.mismatch) return
    let frame: Json
    try {
      frame = object(JSON.parse(line))
    } catch {
      return
    }
    const type = frame.type
    const p = object(frame.payload)
    if (type === 'turn.started' && !turn.session && displayId(frame.sessionId) && displayId(frame.turnId)) {
      if (resume && frame.sessionId !== resume) {
        turn.mismatch = true
        this.interrupt()
        return
      }
      turn.session = str(frame.sessionId)
      turn.id = str(frame.turnId)
      this.emit({ t: 'turn-start', turnId: turn.id, sessionId: turn.session })
      turn.resolve({ turnId: turn.id })
    }
    if (!turn.session || frame.sessionId !== turn.session) return
    switch (type) {
      case 'session.updated':
        if (p.type === 'model_request_started' || p.type === 'model_request_completed') this.publishModel(displayId(p.modelId), displayId(p.providerId))
        break
      case 'model.streaming':
        this.text(turn, p)
        break
      case 'tool.updated':
        this.tool(turn, p)
        break
      case 'turn.started':
        turn.failed = false
        turn.cancelled = false
        break
      case 'turn.failed':
        turn.failed = true
        break
      case 'turn.completed':
        turn.cancelled = p.resultType === 'cancelled'
        break
      case 'result':
        turn.result = str(frame.response)
        break
    }
  }

  private text(turn: Turn, p: Json): void {
    const messageId = displayId(p.assistantMessageId)
    if (!messageId) return
    const itemId = `${turn.localId}:${messageId}`
    if (p.kind === 'text_delta' && typeof p.delta === 'string' && !turn.said.has(itemId)) {
      const text = (turn.messages.get(itemId) ?? '') + p.delta
      turn.messages.set(itemId, text)
      // 当前文本整体打码，同一个值跨多帧也不会被窗口拼回去。
      this.emit({ t: 'delta', itemId, text: redact(text), replace: true })
    } else if (p.kind === 'text_end') this.say(turn, itemId)
  }

  private say(turn: Turn, itemId: string): void {
    const text = turn.messages.get(itemId)
    if (!text?.trim()) return
    turn.messages.delete(itemId)
    turn.said.add(itemId)
    this.emit({ t: 'say', itemId, text: redact(text) })
  }

  private tool(turn: Turn, p: Json): void {
    const toolId = p.toolCallId
    if (typeof toolId !== 'string' || !toolId) return
    const itemId = `${turn.localId}:tool:${toolId}`
    if ((p.kind === 'scheduled' || p.kind === 'started') && !turn.tools.has(itemId)) {
      const step = stepOf(p)
      turn.tools.set(itemId, step)
      this.emit({ t: 'step-start', itemId, ...step })
    }
    if (p.kind !== 'result' && p.kind !== 'error') return
    const step = turn.tools.get(itemId)
    if (!step) return
    turn.tools.delete(itemId)
    const cancelled = object(p.error).category === 'cancelled'
    const 结果 = cancelled ? '没跑完' : p.kind === 'error' ? '没做成' : '做完了'
    const 输出 = redactOutput(str(object(p.result).output))
    this.emit({ t: 'step-end', itemId, ...step, 结果, ...(输出 ? { 输出 } : {}) })
  }

  private finish(turn: Turn, code: number | null, resume?: string, spawnError = false): void {
    if (this.turn !== turn) return
    this.turn = undefined
    this.emit({ t: 'process', exitedPid: turn.child.pid })
    if (!turn.id && !turn.mismatch && !turn.stopped && code !== 0) {
      // 只信 CLI 已证实在提交前报的错误，诊断原文不出接头。
      const errors = turn.stderr.split(/\r?\n/).map((line) => line.replace(/^Error: /, '').split(' (traceId:')[0])
      if (resume && errors.includes(`Session not found: ${resume}`)) {
        this.emit({ t: 'session-lost' })
        turn.reject(new Error('接不上上次的会话：下一句会新开一段，带上交接要点'))
        return
      }
      if (errors.includes('Select a model before sending a message')) {
        turn.reject(new Error(`ZCode 还没选模型，${CHECK_SETTINGS}`))
        return
      }
    }
    if (!turn.id && (spawnError || (turn.stopped && !turn.mismatch))) {
      turn.reject(new Error(turn.stopped ? '你停下了（还没发给大脑）' : 'ZCode 没启动，这句没有发出去'))
      return
    }
    const turnId = turn.id ?? turn.localId
    if (!turn.id) turn.resolve({ turnId })
    if (turn.mismatch) this.emit({ t: 'turn-end', turnId, 状态: '失败', 错误: 'ZCode 返回了不同的会话，' + UNCONFIRMED })
    else if (turn.stopped || turn.cancelled) this.emit({ t: 'turn-end', turnId, 状态: '被打断' })
    else if (!turn.id || code !== 0 || turn.result === undefined || turn.failed) {
      this.emit({ t: 'turn-end', turnId, 状态: '失败', 错误: !turn.id ? UNCONFIRMED : BAD_TURN })
    } else {
      for (const itemId of turn.messages.keys()) this.say(turn, itemId)
      if (!turn.said.size && turn.result.trim()) this.emit({ t: 'say', itemId: turn.localId, text: redact(turn.result) })
      this.emit({ t: 'turn-end', turnId, 状态: '完成' })
    }
  }

  async interrupt(): Promise<void> {
    if (!this.turn) return
    this.turn.stopped = true
    if (this.pid) signalZCode(this.pid, 'SIGTERM')
  }

  close(): void {
    if (this.pid) signalZCode(this.pid, 'SIGKILL')
  }

  answer(): void { throw new Error('ZCode 的逐句模式不接确认卡') }
}
