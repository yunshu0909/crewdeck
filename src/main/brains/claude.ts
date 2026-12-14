import { officialDraft, type HandoffRequest } from '../handoff/official'
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readProtocolLines } from '../lines'
import { redactOutput } from '../conversation/redact'
import { brainEnv } from './locate'
import type { WatchProcess } from '../tasks/processes'
import type { BrainSetting } from '../employees/brain-settings'
import { composeText, inlineImages, type AttachFile } from './attach'
import { freshHandoff, MissingResume, SendRejected, type AskAnswer, type AskDetail, type Brain, type BrainEvent, type BrainInfo, type StartOptions, type StepKind } from './types'
import { noteClaudeRateLimit } from '../quota/claude'
import { PRESETS, type ProviderId } from '../provider/presets'
import type { ProviderStore, ProviderModelEntry } from '../provider/store'
import { PickBlocked, ProviderSwitch, checkPick, parsePick } from '../provider/guard'
import { settingsOverlay, thirdPartyEnv, markProviderManaged, resolveProviderLaunch } from '../provider/launch'
import { ProviderRefused, ProviderVerificationError, modelMatches } from '../provider/verify'

// Claude Code 接头：原样起你电脑上的 `claude`，用它官方的自动化入口（stream-json，开发工具包走的同一条路）。
// 权限全开（--permission-mode bypassPermissions，和你在终端里一样）：什么事要停下问你，由员工自己的说明和插件定。
// 它问你的选择题（还有万一要确认的事）经标准输入输出原样交给 Crewdeck，你答了才回给它。
// 不中转、不改地址、不碰令牌；你设置里的环境变量、钩子由它自己读。见 docs/research/claude-code-接法.md。

type Json = Record<string, unknown>
type NativeSettings = {
  effective?: { model?: string }
  applied?: { model?: string; effort?: string }
}
const SETTINGS_WAIT_MS = 6000
// 首次核对还包括 CLI 冷启动（本机约 7–11 秒），留出余量且早于升级流程的 30 秒上限。
const PROVIDER_START_WAIT_MS = 25000
class ControlTimeout extends Error {}
const missingSession = (message: string) => /No conversation found with session ID/i.test(message)

// 卡上最多给你看多少字（看不全的只能拒绝）：员工常要新建几百行的文件，放到 6 万字
const DIFF_LIMIT = 60000
const RESUME_WAIT_MS = 2000

let instanceSeq = 0

interface PendingAsk {
  requestId: string
  input: Json
  canAllow: boolean
  /** 选择题：题号 → 题目原文（回答时按原文回给它）。 */
  questions?: Map<string, string>
}

export class ClaudeBrain implements Brain {
  readonly id = 'claude' as const
  private proc?: ChildProcessWithoutNullStreams
  private listeners: Array<(e: BrainEvent) => void> = []
  private asks = new Map<string, PendingAsk>()
  private tools = new Map<string, { 种类: StepKind; 标题: string }>()
  private sessionId?: string
  private cwd = ''
  private turnId?: string
  private turnSeq = 0
  private inst = ++instanceSeq
  private closed = false
  private exited = false
  private interrupting = false
  private infoCache?: BrainInfo
  private msgId = 'msg'
  private refused?: string
  /** 它实际生效的权限模式核对过了没有（核对前来的确认一律回绝）。 */
  private verified = false
  private initialPick?: BrainSetting
  private resumed = false
  private nativeModel?: string
  private nativeEfforts = new Map<string, string | null>()
  private effortOverridden = false
  private applied?: { model: string; effort: string | null }
  private effectiveModel?: string
  private controls = new Map<string, (error?: Error, response?: Json) => void>()
  /** 这次是接上次的会话起的（两秒内没退出就当接上了）；起来后它还没认过这个会话。 */
  private resumedFrom?: string
  private seenInit = false
  private confirmingResume = false
  private resumeReply?: (error?: Error) => void
  private resumeZeroTurns = false
  private stderrTail = ''

  private verifyingProvider = false
  private providerId?: ProviderId
  private providerKeyVersion?: string
  private providerModelUid?: string
  /** 第三方会话这一轮实际用的思考档位（用户选的，没选就是那家预设默认）。 */
  private providerEffort?: string | null
  private providerModelName?: string
  private providerKey?: string
  private providerModelInfo?: ProviderModelEntry

  constructor(
    private program: string,
    private env: NodeJS.ProcessEnv,
    private watchProcess?: WatchProcess,
    private store?: ProviderStore
  ) {}

  get provider(): string | undefined {
    return this.providerId
  }

  get providerModel(): string | undefined {
    return this.providerModelName
  }

  get pid(): number | undefined {
    return this.proc?.pid
  }

  onEvent(cb: (e: BrainEvent) => void): void {
    this.listeners.push(cb)
  }

  private emit(e: BrainEvent): void {
    for (const l of this.listeners) l(e)
  }

  private run(args: string[]): Promise<string | undefined> {
    return new Promise((resolve) => {
      const p = execFile(this.program, args, { env: brainEnv(this.env), timeout: 15000 }, (err, out) => resolve(err ? undefined : String(out)))
      this.watchProcess?.(p.pid, false)
    })
  }

  /** 看程序、版本、登录方式（不起会话、不花额度）。登录状态只取登没登录、怎么登录的、订阅档次；邮箱、组织不读不存。 */
  async open(): Promise<BrainInfo> {
    if (this.infoCache) return this.infoCache
    const version = (await this.run(['--version']))?.trim() || '不知道'
    let 登录 = '没登录'
    let 计费: BrainInfo['计费'] = '订阅'
    const raw = await this.run(['auth', 'status', '--json'])
    try {
      const o = JSON.parse(raw ?? '') as { loggedIn?: unknown; authMethod?: unknown; subscriptionType?: unknown }
      if (o.loggedIn === true) {
        if (o.authMethod === 'claude.ai') {
          登录 = `claude.ai 订阅${typeof o.subscriptionType === 'string' && /^[\w-]{1,20}$/.test(o.subscriptionType) ? `（${o.subscriptionType}）` : ''}`
          计费 = '订阅'
        } else if (o.authMethod === 'apiKey' || o.authMethod === 'api_key') {
          登录 = 'API 钥匙（它自己存的）'
          计费 = '按量扣钱'
        } else {
          // 认不出的登录方式（别的服务商、你设置里配的地址……）：照实写不知道，不默认成订阅
          登录 = `不知道（它报的登录方式是 ${typeof o.authMethod === 'string' && /^[\w.-]{1,30}$/.test(o.authMethod) ? o.authMethod : '认不出的'}）`
          计费 = '不知道'
        }
      }
    } catch {
      登录 = '没登录'
    }
    this.infoCache = { 脑: 'claude', 程序: this.program, 版本: version, 登录, 计费 }
    return this.infoCache
  }

  private baseArgs(prompt: string): string[] {
    const args = [
      '-p',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--permission-mode',
      'bypassPermissions',
      '--permission-prompts',
      'host',
      '--permission-prompt-tool',
      'stdio',
      '--append-system-prompt',
      prompt
    ]
    if (this.providerId && this.providerModelInfo) {
      // 第三方会话不落转录；思考等级/上下文/输出上限只覆盖这一次，不改用户全局 settings。
      args.push('--no-session-persistence', '--settings', settingsOverlay(PRESETS[this.providerId], this.providerModelInfo, this.providerEffort))
    }
    return args
  }

  /** 第三方会话的启动环境：只由预设构造，官方会话仍是原来的 brainEnv。 */
  private spawnEnv(): NodeJS.ProcessEnv {
    if (!this.providerId) return brainEnv(this.env)
    const preset = PRESETS[this.providerId]
    if (!this.providerKey || !this.providerModelInfo) throw new ProviderRefused('这家的 Key 或模型读不出，没启动')
    return markProviderManaged(thirdPartyEnv(brainEnv(this.env), preset, this.providerModelInfo, this.providerKey, { modelName: this.providerModelName, configDir: path.join(this.store!.home, 'claude-home'), effort: this.providerEffort }))
  }

  private spawnWith(args: string[]): ChildProcessWithoutNullStreams {
    const p = spawn(this.program, args, { detached: !!this.watchProcess, cwd: this.cwd, env: this.spawnEnv(), stdio: ['pipe', 'pipe', 'pipe'] })
    this.watchProcess?.(p.pid, true)
    p.stderr.on('data', (d) => {
      this.stderrTail = (this.stderrTail + String(d)).slice(-2000)
    })
    p.stdin.on('error', () => undefined)
    p.on('error', () => undefined) // 程序起不来（被删了、目录不在了）：不能让 Crewdeck 跟着出错，由退出那条路收
    return p
  }

  private attach(p: ChildProcessWithoutNullStreams): void {
    this.proc = p
    this.exited = false
    p.on('close', (code) => this.onExit(p, code))
    p.on('error', () => this.onExit(p, null))
    readProtocolLines(p.stdout, line => {
      if (this.proc === p) this.onLine(line)
    }, err => {
      if (this.proc === p && !this.closed && this.turnId) this.emit({ t: 'error', message: err.message })
      this.onExit(p, null)
      p.kill()
    })
  }

  async start(o: StartOptions): Promise<{ sessionId: string; resumed: boolean }> {
    if (!this.infoCache) await this.open()
    this.cwd = o.cwd
    this.initialPick = o
    this.resumed = false
    this.providerId = undefined
    this.providerModelName = undefined
    this.providerKey = undefined
    this.providerModelInfo = undefined
    const target = parsePick(o.模型)
    if (target) {
      const launch = resolveProviderLaunch(this.store, this.infoCache?.版本, o.cwd, target, o.思考)
      this.providerId = target.providerId
      this.providerModelName = target.modelName
      this.providerKey = launch.key
      this.providerModelInfo = launch.model
      this.providerKeyVersion = launch.keyVersion
      this.providerModelUid = launch.model.uid
      this.providerEffort = launch.effort
    }
    this.nativeModel = undefined
    this.nativeEfforts.clear()
    this.effortOverridden = false
    this.applied = undefined
    this.effectiveModel = undefined
    this.stderrTail = ''
    const join = (h?: string) => (h ? `${o.instructions}\n\n${h}` : o.instructions)
    if (o.resume && !this.providerId) {
      // 带「接上次」起它：接不上的会马上报「No conversation found」并退出；两秒内没退出就是接上了
      const p = this.spawnWith([...this.baseArgs(join(o.handoffPending)), '--resume', o.resume])
      const gone = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), RESUME_WAIT_MS)
        p.once('close', () => {
          clearTimeout(timer)
          resolve(true)
        })
      })
      if (!gone) {
        this.attach(p)
        this.resumed = true
        this.resumedFrom = o.resume
        this.confirmingResume = !!o.confirmResume
        this.sessionId = o.resume
        return { sessionId: o.resume, resumed: true }
      }
      if (!missingSession(this.stderrTail)) throw new Error('Claude Code 暂时没接上原会话，原会话已保留，请重试')
    }
    if (o.requireResume) throw new MissingResume('原来的会话接不上了')
    const id = crypto.randomUUID()
    this.attach(this.spawnWith([...this.baseArgs(join(await freshHandoff(o))), '--session-id', id]))
    if (target) await this.verifyProviderSession(target.providerId, target.modelName, o.思考)
    this.sessionId = id
    return { sessionId: id, resumed: false }
  }

  private write(o: Json): void {
    if (!this.proc || this.closed || this.exited) throw new Error('Claude Code 没在运行')
    this.proc.stdin.write(JSON.stringify(o) + '\n')
  }

  private control(request: Json, waitMs = SETTINGS_WAIT_MS): Promise<Json> {
    const id = crypto.randomUUID()
    return new Promise((resolve, reject) => {
      const finish = (error?: Error, response?: Json) => {
        clearTimeout(timer)
        this.controls.delete(id)
        if (error) reject(error)
        else resolve(response ?? {})
      }
      const timer = setTimeout(() => finish(new ControlTimeout('Claude Code 设置等待超时，请重试')), waitMs)
      this.controls.set(id, finish)
      try {
        this.write({ type: 'control_request', request_id: id, request })
      } catch (e) {
        finish(e as Error)
      }
    })
  }

  get appliedSetting(): BrainSetting {
    const 模型 = this.effectiveModel
    return { 模型, 思考: this.applied?.effort ?? (模型 && this.nativeEfforts.get(模型)) ?? undefined }
  }

  private publishModel(model?: string): void {
    // 第三方会话报的是那家的原生模型名，不写进 Claude 官方的模型/版本面板。
    if (this.providerId) return
    if (!model) return
    this.effectiveModel = model
    if (!this.infoCache || this.infoCache.模型 === model) return
    this.infoCache = { ...this.infoCache, 模型: model }
    this.emit({ t: 'info', info: this.infoCache })
  }

  private async readNativeEffort(model: string, actualModel: string): Promise<string | null> {
    const known = this.nativeEfforts.get(actualModel)
    if (known !== undefined) return known
    // 原进程写过等级覆盖后，只能看到覆盖值。只查未见过的型号，不发话、不存会话。
    const p = spawn(this.program, [
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json',
      '--verbose', '--no-session-persistence', '--model', model
    ], { detached: !!this.watchProcess, cwd: this.cwd, env: brainEnv(this.env), timeout: SETTINGS_WAIT_MS, stdio: ['pipe', 'pipe', 'ignore'] })
    this.watchProcess?.(p.pid, true)
    let stop: (() => void) | undefined
    const id = crypto.randomUUID()
    const failure = () => new Error('Claude Code 暂时没返回这个模型的默认思考等级，请重试')
    try {
      const settings = await new Promise<NativeSettings>((resolve, reject) => {
        p.once('error', () => reject(failure()))
        p.once('close', () => reject(failure()))
        p.stdin.once('error', () => reject(failure()))
        stop = readProtocolLines(p.stdout, (line) => {
          let reply: { subtype?: string; request_id?: string; response?: NativeSettings } | undefined
          try {
            reply = JSON.parse(line).response
          } catch {
            return
          }
          if (reply?.request_id !== id) return
          if (reply.subtype === 'success' && reply.response) resolve(reply.response)
          else reject(failure())
        }, reject)
        p.stdin.write(JSON.stringify({ type: 'control_request', request_id: id, request: { subtype: 'get_settings' } }) + '\n')
      })
      if (settings.applied?.model !== actualModel) throw failure()
      const effort = settings.applied.effort ?? null
      this.nativeEfforts.set(actualModel, effort)
      return effort
    } finally {
      stop?.()
      p.kill()
    }
  }

  /** 第三方会话启动后核对：Claude 实际报的模型必须是这一家的原生模型。 */
  private async verifyProviderSession(provider: ProviderId, model: string, effort?: string): Promise<void> {
    const name = PRESETS[provider].name
    const failure = (reason: string, advice = '可以把思考档位调低一档，或稍后再试。') => new ProviderVerificationError(
      `${name} ${reason}，这句还没发。${advice}`, provider, `${provider}/${model}`, effort
    )
    this.verifyingProvider = true
    try {
      const settings = await this.control({ subtype: 'get_settings' }, PROVIDER_START_WAIT_MS) as NativeSettings
      if (!modelMatches(settings.applied?.model, model)) {
        throw failure(`模型核对不一致，Claude Code 未确认使用 ${model}`, '请检查所选模型，或换一个模型再试。')
      }
    } catch (err) {
      // 不接收失败进程的迟到回复，交给本次启动报告原因，避免退出事件再写一条「被打断」。
      const failed = this.proc
      this.proc = undefined
      this.sessionId = undefined
      this.initialPick = undefined
      this.verified = false
      this.seenInit = false
      this.providerKey = undefined
      this.providerId = undefined
      this.providerModelName = undefined
      if (failed?.kill()) {
        const force = setTimeout(() => failed.kill('SIGKILL'), 2000)
        force.unref()
        failed.once('exit', () => clearTimeout(force))
      }
      if (err instanceof SendRejected || err instanceof ProviderVerificationError) throw err
      if (err instanceof ControlTimeout) throw failure(`连接超时，Claude Code 在 ${PROVIDER_START_WAIT_MS / 1000} 秒内没有回报实际模型`)
      throw failure('连接失败，Claude Code 没有回报实际模型')
    } finally {
      this.verifyingProvider = false
    }
  }

  async setTurnSettings(pick: BrainSetting, stopped: () => boolean): Promise<void> {
    const target = parsePick(pick.模型)
    if (target || this.providerId) {
      if (!target || !this.providerId || target.providerId !== this.providerId) {
        this.close()
        throw new ProviderSwitch('换到第三方或从第三方换回来，要重开一组会话')
      }
      const check = checkPick(this.store!, target)
      if (!check.ok) throw new PickBlocked(check.reason)
      // 这组进程启动后 Key 换过、模型删了重加：不能拿旧进程继续发，重开一组。
      let current: { uid: string } | undefined
      try {
        current = this.store!.modelOf(target.providerId, target.modelName)
      } catch {
        current = undefined
      }
      if (this.providerKeyVersion !== this.store!.keyVersionOf(target.providerId) || !current || current.uid !== this.providerModelUid) {
        this.close()
        throw new ProviderSwitch('这组会话启动后 Key 或模型换过，重开一组再发')
      }
      // 同家换思考档位：走 Claude 的控制协议立即切；切不动才重开一组（新会话会带上新档位）。
      const nextEffort = typeof pick.思考 === 'string' && pick.思考 && PRESETS[target.providerId].efforts.includes(pick.思考) ? pick.思考 : (this.providerModelInfo?.effort ?? null)
      if (nextEffort && nextEffort !== this.providerEffort) {
        try {
          await this.control({ subtype: 'apply_flag_settings', settings: { effortLevel: nextEffort } })
          this.providerEffort = nextEffort
        } catch {
          this.close()
          throw new ProviderSwitch('这组会话的思考档位切不动，重开一组再发')
        }
      }
      this.initialPick = undefined
      return
    }
    this.initialPick = undefined
    if (!this.nativeModel && !this.resumed && !pick.模型 && !pick.思考) return
    try {
      if (!this.nativeModel) {
        const before = await this.control({ subtype: 'get_settings' }) as NativeSettings
        if (!before.effective || !before.applied?.model) throw new Error('Claude Code 没有返回当前工作目录的设置')
        this.nativeModel = (this.resumed ? before.effective.model : before.applied.model) ?? 'default'
        this.nativeEfforts.set(before.applied.model, before.applied.effort ?? null)
        this.publishModel(before.applied.model)
      }
      if (stopped()) return
      const model = pick.模型 ?? this.nativeModel
      const modelChanged = this.applied?.model !== model
      if (modelChanged) {
        // 即使用户在等待应答时停下，Claude 也可能已换过模型。
        this.applied = undefined
        await this.control({ subtype: 'set_model', model })
        if (stopped()) return
        const changed = await this.control({ subtype: 'get_settings' }) as NativeSettings
        if (!changed.applied?.model) throw new Error('Claude Code 没有确认已切换模型')
        if (!this.effortOverridden) this.nativeEfforts.set(changed.applied.model, changed.applied.effort ?? null)
        this.publishModel(changed.applied.model)
      }
      if (stopped()) return
      let effort: string | null = null
      if (pick.思考 || this.effortOverridden) {
        effort = pick.思考 ?? await this.readNativeEffort(model, this.effectiveModel ?? model)
        if (stopped()) return
      }
      if ((pick.思考 || this.effortOverridden) && (modelChanged || this.applied?.effort !== effort)) {
        this.effortOverridden = true
        await this.control({ subtype: 'apply_flag_settings', settings: { effortLevel: effort } })
      }
      this.applied = { model, effort }
    } catch (e) {
      this.applied = undefined
      if (stopped()) return
      if (this.confirmingResume && missingSession(this.stderrTail)) throw new MissingResume('Claude Code 找不到原会话')
      if (e instanceof Error && /unsupported control request/i.test(e.message)) throw new Error('这个版本的 Claude Code 不支持在原会话切换，请升级 Claude Code 后再试')
      throw e
    }
  }

  draftHandoff(prompt: string, request: HandoffRequest): Promise<string | undefined> {
    return officialDraft('claude', this.program, this.env, prompt, request, { store: this.store, version: this.infoCache?.版本 })
  }

  async send(text: string, files?: AttachFile[]): Promise<{ turnId: string }> {
    if (this.initialPick) await this.setTurnSettings(this.initialPick, () => false)
    if (this.refused) throw new Error(this.refused)
    if (!this.proc || !this.sessionId) throw new Error('还没开会话')
    const turnId = `claude-${this.inst}-${++this.turnSeq}`
    this.turnId = turnId
    this.interrupting = false
    this.emit({ t: 'turn-start', turnId })
    const pics = inlineImages(files)
    // 有能直接看的图：content 用数组（文字一块、每张图一块带类型）；没有就一整句字
    const content = pics.length
      ? [{ type: 'text', text: composeText(text, files) }, ...pics.map((p) => ({ type: 'image', source: { type: 'base64', media_type: p.mime, data: p.data } }))]
      : composeText(text, files)
    const message = { type: 'user', message: { role: 'user', content } }
    if (this.confirmingResume && !this.seenInit) {
      // system/init 可能要等首句才到。只有明确的会话缺失和零轮回执才允许原话再送。
      await new Promise<void>((resolve, reject) => {
        const finish = (error?: Error) => {
          clearTimeout(timer)
          this.resumeReply = undefined
          if (error) reject(error)
          else resolve()
        }
        const timer = setTimeout(() => finish(this.unconfirmedResume()), 30000)
        this.resumeReply = finish
        try {
          this.write(message)
        } catch (err) {
          finish(err as Error)
        }
      })
    } else this.write(message)
    return { turnId }
  }

  private endTurn(状态: '完成' | '被打断' | '失败', why?: string): void {
    const turnId = this.turnId
    if (!turnId) return
    this.turnId = undefined
    for (const key of this.asks.keys()) this.emit({ t: 'ask-gone', key, 原因: '这一轮已经结束' })
    this.asks.clear()
    this.emit({ t: 'turn-end', turnId, 状态, ...(状态 === '失败' && why ? { 错误: why } : {}) })
  }

  async interrupt(): Promise<void> {
    if (this.verifyingProvider) {
      for (const finish of this.controls.values()) finish(new SendRejected('你停下了，尚未向模型发送这句'))
      return
    }
    if (!this.turnId || !this.proc) return
    this.interrupting = true
    for (const key of this.asks.keys()) this.emit({ t: 'ask-gone', key, 原因: '你停下了' })
    // 挂着的卡回「拒绝」，它不会一直等
    for (const a of this.asks.values()) this.reply(a.requestId, { behavior: 'deny', message: '老板停下了' })
    this.asks.clear()
    try {
      this.write({ type: 'control_request', request_id: `interrupt-${crypto.randomUUID()}`, request: { subtype: 'interrupt' } })
    } catch {
      // 已经不在了
    }
  }

  private reply(requestId: string, response: Json): void {
    try {
      this.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } })
    } catch {
      // 它已经不等了
    }
  }

  answer(key: string, a: AskAnswer): void {
    const ask = this.asks.get(key)
    if (!ask) throw new Error('这张卡已经作废了')
    this.asks.delete(key)
    if ('回答' in a) {
      if (!ask.questions) return this.reply(ask.requestId, { behavior: 'deny', message: '老板拒绝了' })
      const answers: Record<string, string> = {}
      for (const [id, q] of ask.questions) if (a.回答[id] !== undefined) answers[q] = a.回答[id]!
      return this.reply(ask.requestId, { behavior: 'allow', updatedInput: { ...ask.input, answers } })
    }
    // 只回「这一次」：允许就原样放行这一次（它给的「以后都允许」不用）；看不全的只能拒绝
    if (a.允许 && ask.canAllow) this.reply(ask.requestId, { behavior: 'allow', updatedInput: ask.input })
    else this.reply(ask.requestId, { behavior: 'deny', message: '老板拒绝了' })
  }

  close(): void {
    this.closed = true
    this.resumeReply?.(this.unconfirmedResume())
    for (const finish of this.controls.values()) finish(new Error('Claude Code 关了'))
    for (const key of this.asks.keys()) this.emit({ t: 'ask-gone', key, 原因: 'Claude Code 关了' })
    this.asks.clear()
    try {
      this.proc?.kill()
    } catch {
      // 已经不在了
    }
  }

  private unconfirmedResume(): Error {
    return new Error('Claude Code 没有确认是否收到这句，请先核对原会话再重试')
  }

  private onExit(p: ChildProcessWithoutNullStreams, code: number | null): void {
    if (this.proc !== p || this.exited) return
    this.exited = true
    for (const finish of this.controls.values()) finish(new Error('Claude Code 退出了'))
    if (this.verifyingProvider) return
    const lost = !!this.resumedFrom && !this.seenInit && missingSession(this.stderrTail)
    if (this.confirmingResume) {
      this.resumeReply?.(lost && this.resumeZeroTurns ? new MissingResume('Claude Code 找不到原会话') : this.unconfirmedResume())
      return
    }
    for (const key of this.asks.keys()) this.emit({ t: 'ask-gone', key, 原因: 'Claude Code 退出了' })
    this.asks.clear()
    if (this.turnId) this.endTurn(this.interrupting ? '被打断' : '失败', lost ? '接不上上次的会话：下一句会新开一段，带上交接要点' : 'Claude Code 退出了')
    if (lost) {
      this.resumedFrom = undefined
      this.emit({ t: 'session-lost' })
    }
    if (!this.closed) this.emit({ t: 'exit', code })
  }

  private onLine(line: string): void {
    if (!line.trim() || this.refused || this.closed) return // 拒用、关掉之后它再吐的（已经在路上的）一律不收
    let m: Json
    try {
      m = JSON.parse(line) as Json
    } catch {
      return
    }
    const type = m.type as string | undefined
    if (type === 'control_response') {
      const response = m.response as Json | undefined
      const done = this.controls.get(String(response?.request_id ?? ''))
      if (response?.subtype === 'success') done?.(undefined, response.response as Json | undefined)
      else done?.(new Error(String(response?.error ?? 'Claude Code 拒绝设置')))
      return
    }
    if (type === 'system' && m.subtype === 'init') {
      this.seenInit = true
      this.confirmingResume = false
      this.resumeReply?.()
      // 起来了：之后它要问的（选择题、万一要确认的事）照常转给你。生效的权限模式照它报的，不拦（你的策略禁了全开，它就照策略问你）
      this.verified = true
      // 它报了实际在用的模型：记下、报给窗口
      this.publishModel(typeof m.model === 'string' ? m.model : undefined)
      return
    }
    if (type === 'rate_limit_event') {
      // 第三方会话的限流是那家的，不写进 Claude 订阅的额度卡。
      if (!this.providerId) noteClaudeRateLimit(m)
      return
    }
    if (m.parent_tool_use_id) return // 它派出去的小帮手的内部过程不单列
    if (type === 'stream_event') {
      const ev = (m.event ?? {}) as Json
      if (ev.type === 'message_start') this.msgId = String(((ev.message ?? {}) as Json).id ?? this.msgId)
      if (typeof m.message_id === 'string') this.msgId = m.message_id
      const d = (ev.delta ?? {}) as Json
      if (ev.type === 'content_block_delta' && d.type === 'text_delta' && typeof d.text === 'string') this.emit({ t: 'delta', itemId: this.msgId, text: d.text })
      return
    }
    if (type === 'assistant') {
      const msg = (m.message ?? {}) as Json
      if (msg.model === '<synthetic>') return // 它自己合成的报错（额度用完、登录失效）：不当员工说的话，结局里照实记
      if (typeof msg.model === 'string') this.publishModel(msg.model)
      const id = String(msg.id ?? this.msgId)
      const blocks = Array.isArray(msg.content) ? (msg.content as Json[]) : []
      const text = blocks
        .filter((b) => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text as string)
        .join('')
      if (text.trim()) this.emit({ t: 'say', itemId: id, text })
      for (const b of blocks) {
        if (b.type !== 'tool_use') continue
        const step = stepOf(String(b.name ?? ''), (b.input ?? {}) as Json)
        this.tools.set(String(b.id), step)
        this.emit({ t: 'step-start', itemId: String(b.id), ...step })
      }
      return
    }
    if (type === 'user') {
      const content = ((m.message ?? {}) as Json).content
      for (const b of Array.isArray(content) ? (content as Json[]) : []) {
        if (b.type !== 'tool_result') continue
        const tid = String(b.tool_use_id)
        const step = this.tools.get(tid) ?? { 种类: '其他' as StepKind, 标题: '一步' }
        this.tools.delete(tid)
        const raw = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? (b.content as Json[]).map((x) => String(x.text ?? '')).join('') : ''
        const out = raw ? redactOutput(raw) : ''
        this.emit({ t: 'step-end', itemId: tid, ...step, 结果: b.is_error ? '没做成' : '做完了', ...(out ? { 输出: out } : {}) })
      }
      return
    }
    if (type === 'control_cancel_request') {
      // 它自己撤回了一张卡：作废，点不了
      const rid = String(m.request_id)
      if (this.asks.delete(rid)) this.emit({ t: 'ask-gone', key: rid, 原因: 'Claude Code 撤回了' })
      return
    }
    if (type === 'control_request') {
      const rid = String(m.request_id)
      const req = (m.request ?? {}) as Json
      if (req.subtype !== 'can_use_tool') {
        // 别的控制请求（这一版用不到的）：照实说不支持，免得它一直等
        try {
          this.write({ type: 'control_response', response: { subtype: 'error', request_id: rid, error: 'Crewdeck 不支持这个请求' } })
        } catch {
          // 已经不在了
        }
        return
      }
      if (!this.turnId) return this.reply(rid, { behavior: 'deny', message: '这一轮已经结束了' })
      if (this.interrupting) return this.reply(rid, { behavior: 'deny', message: '老板停下了' })
      if (!this.verified) return this.reply(rid, { behavior: 'deny', message: '权限模式还没核对' })
      const input = (req.input ?? {}) as Json
      const { ask, questions } = askOf(String(req.tool_name ?? ''), input, this.cwd)
      this.asks.set(rid, { requestId: rid, input, canAllow: ask.可允许 !== false, ...(questions ? { questions } : {}) })
      this.emit({ t: 'ask', key: rid, turnId: this.turnId, ask })
      return
    }
    if (type === 'result') {
      const sub = String(m.subtype ?? '')
      // 接上次会话起来后它才报找不到（你的启动器起得慢时会这样）：这一轮收成没做成，再告诉带话丢掉旧会话
      if (this.resumedFrom && !this.seenInit && m.is_error === true) {
        const turn = this.turnId
        this.resumeZeroTurns = m.num_turns === 0
        // 结果帧可能先到。等 stderr 这一路的明确原因，零轮失败本身不能作废会话。
        const finish = () => {
          if (!turn || turn !== this.turnId) return
          const lost = missingSession(this.stderrTail)
          if (this.confirmingResume) {
            this.resumeReply?.(lost && this.resumeZeroTurns ? new MissingResume('Claude Code 找不到原会话') : this.unconfirmedResume())
            return
          }
          this.endTurn('失败', lost ? '接不上上次的会话：下一句会新开一段，带上交接要点' : String(m.result || sub || 'Claude Code 暂时没接上原会话'))
          if (lost) {
            this.resumedFrom = undefined
            this.emit({ t: 'session-lost' })
          }
        }
        if (missingSession(this.stderrTail)) finish()
        else setTimeout(finish, 150)
        return
      }
      // 以 is_error 为准：登录失效、额度用完时它会报 success 但带着 is_error
      if (this.interrupting) this.endTurn('被打断')
      else if (sub === 'success' && m.is_error !== true) this.endTurn('完成')
      else this.endTurn('失败', String(m.result || sub || 'Claude Code 报错').slice(0, 500))
    }
  }
}

const cut = (s: string) => ({ text: s.slice(0, DIFF_LIMIT), cut: s.length > DIFF_LIMIT })

function stepOf(tool: string, input: Json): { 种类: StepKind; 标题: string } {
  if (tool === 'Bash') return { 种类: '命令', 标题: String(input.command ?? '') }
  if (tool === 'Edit' || tool === 'Write' || tool === 'MultiEdit' || tool === 'NotebookEdit') return { 种类: '改文件', 标题: String(input.file_path ?? input.notebook_path ?? '') }
  return { 种类: '其他', 标题: `${tool}${input.description ? `：${String(input.description)}` : ''}` }
}

/** 把它要确认的事翻成卡片：写清要做什么、在哪、为什么；看不全、认不出的只能拒绝。 */
function askOf(tool: string, input: Json, cwd: string): { ask: AskDetail; questions?: Map<string, string> } {
  const reason = typeof input.description === 'string' && input.description ? { 理由: input.description } : {}
  // 目录只能拿到会话开始的目录：它中途 cd 过的，以命令里写的为准
  if (tool === 'Bash' && typeof input.command === 'string') {
    const extra = [input.dangerouslyDisableSandbox === true ? '要脱离沙箱跑（不受沙箱限制）' : '', input.run_in_background === true ? '在后台跑（跑完之前就回来接着干）' : ''].filter(Boolean).join('；')
    return { ask: { 种类: '命令', 命令: input.command, 目录: `${cwd}（会话开始的目录；命令里 cd 过的以命令为准）`, ...reason, ...(extra ? { 额外权限: extra } : {}), 可允许: true } }
  }
  // 读文件（不改）：写清读哪，可以允许这一次（员工读自己的做事方法、对话都在工作目录外面）
  if (tool === 'Read' && typeof input.file_path === 'string') return { ask: { 种类: '命令', 命令: `读文件 ${input.file_path}`, 理由: '只读，不改', 可允许: true } }
  if ((tool === 'Glob' || tool === 'Grep') && typeof input.pattern === 'string')
    return { ask: { 种类: '命令', 命令: `${tool === 'Glob' ? '找文件' : '搜文字'} ${input.pattern}${typeof input.path === 'string' ? ` 在 ${input.path}` : ''}`, 理由: '只读，不改', 可允许: true } }
  if (tool === 'LS' && typeof input.path === 'string') return { ask: { 种类: '命令', 命令: `看目录 ${input.path}`, 理由: '只读，不改', 可允许: true } }
  if ((tool === 'Edit' || tool === 'MultiEdit') && typeof input.file_path === 'string') {
    const edits = tool === 'Edit' ? [input] : Array.isArray(input.edits) ? (input.edits as Json[]) : []
    if (!edits.length || edits.some((e) => typeof e.old_string !== 'string' || typeof e.new_string !== 'string')) return { ask: unknownAsk(tool, input) }
    const diff = cut(
      edits.map((e, i) => `${edits.length > 1 ? `第 ${i + 1} 处（${e.replace_all === true ? '替换所有出现的地方' : '替换一处'}）\n` : ''}- ${String(e.old_string)}\n+ ${String(e.new_string)}`).join('\n\n')
    )
    const all = edits.length === 1 && edits[0]!.replace_all === true
    return {
      ask: {
        种类: '改文件',
        文件: [{ 路径: input.file_path, 改法: edits.length > 1 ? `改 ${edits.length} 处（每处替换一处还是所有，写在下面）` : all ? '替换（所有出现的地方）' : '替换（一处）', 差异: diff.text, ...(diff.cut ? { 差异截断: true } : {}) }],
        ...reason,
        可允许: !diff.cut
      }
    }
  }
  if (tool === 'Write' && typeof input.file_path === 'string' && typeof input.content === 'string') {
    const body = cut(input.content || '（写成空文件）')
    return { ask: { 种类: '改文件', 文件: [{ 路径: input.file_path, 改法: '整个写成下面的内容（原来的会被覆盖）', 差异: body.text, ...(body.cut ? { 差异截断: true } : {}) }], ...reason, 可允许: !body.cut } }
  }
  if (tool === 'WebFetch' && typeof input.url === 'string')
    return { ask: { 种类: '命令', 命令: `WebFetch ${input.url}`, 网络: input.url, ...(typeof input.prompt === 'string' ? { 理由: input.prompt } : {}), 可允许: true } }
  if (tool === 'WebSearch' && typeof input.query === 'string') return { ask: { 种类: '命令', 命令: `WebSearch ${input.query}`, 网络: `搜索：${input.query}`, 可允许: true } }
  if (tool === 'AskUserQuestion' && Array.isArray(input.questions)) {
    const questions = new Map<string, string>()
    const qs = (input.questions as Json[]).map((q, i) => {
      const id = `q${i + 1}`
      const question = String(q.question ?? '')
      questions.set(id, question)
      const opts = Array.isArray(q.options) ? (q.options as Json[]) : []
      const multi = q.multiSelect === true
      return {
        id,
        标题: String(q.header ?? ''),
        问题: `${question}${multi ? '（可以多选：在下面自己打字写，用逗号隔开；点选项只算一个）' : ''}`,
        选项: opts.map((o) => String(o.label ?? '')),
        说明: opts.map((o) => String(o.description ?? '')),
        可自填: true
      }
    })
    if (qs.some((q) => !q.问题 || !q.选项.length)) return { ask: unknownAsk(tool, input) }
    return { ask: { 种类: '选择题', 问题: qs }, questions }
  }
  return { ask: unknownAsk(tool, input) }
}

function unknownAsk(tool: string, input: Json): AskDetail {
  const shown = cut(`${tool} ${JSON.stringify(input)}`)
  return { 种类: '看不清', 命令: shown.text, 可允许: false }
}
