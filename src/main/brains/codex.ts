import { hasProtectedKeys, safeStream } from '../api-keys/mask'
import { officialDraft, type HandoffRequest } from '../handoff/official'
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { readProtocolLines } from '../lines'
import { version as crewdeckVersion } from '../../../package.json'
import { freshHandoff, SendRejected, type AskAnswer, type AskDetail, type Brain, type BrainEvent, type BrainInfo, type StartOptions, type StepKind } from './types'
import { redactOutput } from '../conversation/redact'
import { brainEnv } from './locate'
import type { WatchProcess } from '../tasks/processes'
import { composeText, isRealImage, type AttachFile } from './attach'
import type { BrainSetting } from '../employees/brain-settings'
import type { MessageChoice } from '../../shared/types'
import { cachedLogin, loginTicket, rememberLogin } from './wait'

// Codex 接头：起你电脑上的 `codex app-server`（官方给外面的壳留的正门），一行一条 JSON-RPC。
// 不中转、不碰登录令牌；确认原样转出去，等你答了才回。

type Json = Record<string, unknown>
type CodexSettings = { model?: string; effort?: string }
type ThreadOpened = { thread: { id: string }; model?: unknown; reasoningEffort?: unknown }
const asString = (value: unknown) => typeof value === 'string' ? value : undefined
/** 打开面板那次重读最多等这么久（列表和配置共用）；超时就用旧缓存，发话不被挂住。 */
const REFRESH_TIMEOUT_MS = 4000

function missingThread(error: unknown): boolean {
  return error instanceof Error && /^(?:no rollout found for thread id |no such thread\b|thread not found\b)/i.test(error.message)
}

let instanceSeq = 0

export class CodexBrain implements Brain {
  readonly id = 'codex' as const
  private proc?: ChildProcessWithoutNullStreams
  private seq = 0
  private calls = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void; rejected: new (message: string) => Error; timer?: ReturnType<typeof setTimeout> }>()
  private listeners: Array<(e: BrainEvent) => void> = []
  private asks = new Map<string, { id: number | string; method: string; questions?: string[] }>()
  private fileChanges = new Map<string, Array<{ 路径: string; 改法: string; 差异?: string; 差异截断?: boolean }>>()
  private steps = new Map<string, { 种类: StepKind; 标题: string; 输出: string }>()
  private threadId?: string
  private pick: BrainSetting = {}
  private cwd?: string
  private defaults: CodexSettings = {}
  private applied: CodexSettings = {}
  /** 打开面板时正在重读列表和默认；发话前等它读完，不拿刷新前的旧默认。 */
  private refreshing?: Promise<void>
  private defaultEfforts = new Map<string, string>()
  private infoRevision = 0
  private turnId?: string
  private inst = ++instanceSeq
  private closed = false
  private infoCache?: BrainInfo
  /** 它自己说了只收文字的模型。 */
  private textOnly = new Set<string>()
  /** 列表里没报档位的模型（不知道，不判等级下架）。 */
  private effortsUnknown = new Set<string>()

  constructor(
    private program: string,
    private env: NodeJS.ProcessEnv = process.env,
    private watchProcess?: WatchProcess
  ) {}

  get pid(): number | undefined {
    return this.proc?.pid
  }

  onEvent(cb: (e: BrainEvent) => void): void {
    this.listeners.push(cb)
  }

  private emit(e: BrainEvent): void {
    for (const l of this.listeners) l(e)
  }

  private write(o: Json): void {
    if (!this.proc || this.closed) throw new Error('Codex 没在运行')
    this.proc.stdin.write(JSON.stringify(o) + '\n')
  }

  private call<T = Json>(method: string, params: unknown, timeout = 0, onOk?: () => void): Promise<T> {
    const id = ++this.seq
    return new Promise<T>((ok, fail) => {
      const timer = timeout ? setTimeout(() => {
        this.calls.delete(id)
        fail(new Error('Codex 等太久了，这次先不等'))
      }, timeout) : undefined
      this.calls.set(id, {
        ok: (v) => { onOk?.(); ok(v as T) },
        fail,
        rejected: method === 'turn/start' ? SendRejected : Error,
        ...(timer ? { timer } : {})
      })
      try {
        this.write({ id, method, params })
      } catch (err) {
        this.calls.delete(id)
        if (timer) clearTimeout(timer)
        fail(err as Error)
      }
    })
  }

  private version(): Promise<string> {
    return new Promise((resolve) => {
      const p = execFile(this.program, ['--version'], { env: brainEnv(this.env), timeout: 10000 }, (err, out) => resolve(err ? '不知道' : String(out).trim()))
      this.watchProcess?.(p.pid, false)
    })
  }

  async open(): Promise<BrainInfo> {
    if (this.infoCache && this.proc) return this.infoCache
    const env = brainEnv(this.env)
    this.proc = spawn(this.program, ['app-server'], { env, detached: !!this.watchProcess, stdio: ['pipe', 'pipe', 'pipe'] })
    this.watchProcess?.(this.proc.pid, true)
    this.proc.stderr.on('data', () => undefined) // 它的诊断输出不当对话
    // 管道先断、进程还没退出时写入会异步报错：当成断线处理，不让它变成主进程的未捕获异常
    const proc = this.proc
    const disconnect = (err: Error) => {
      this.onExit(null, err)
      try {
        proc.kill()
      } catch {
        // 已经退出了
      }
    }
    proc.stdin.on('error', disconnect)
    proc.on('exit', (code) => this.onExit(code))
    proc.on('error', (err) => this.onExit(null, err))
    readProtocolLines(proc.stdout, line => this.onLine(line), err => {
      if (!this.closed && this.turnId) this.emit({ t: 'error', message: err.message })
      disconnect(err)
    })
    await this.call('initialize', { clientInfo: { name: 'crewdeck', title: 'Crewdeck', version: crewdeckVersion }, capabilities: null })
    this.write({ method: 'initialized', params: {} })
    // R6：10 分钟内查到过已登录，仍做 initialize，只跳过查版本和 account/read；查之前先领号，中途被清掉就不写回
    const ticket = loginTicket('codex', this.program)
    this.emit({ t: 'wake', 步: 'wake', 好: true })
    const known = cachedLogin('codex', this.program)
    let 登录 = known?.登录 ?? '不知道'
    let 计费: BrainInfo['计费'] = known?.计费 ?? '不知道'
    if (!known) try {
      const r = await this.call<{ account?: { type?: string; planType?: string } | null; requiresOpenaiAuth?: boolean }>('account/read', {})
      if (r.account?.type === 'chatgpt') {
        登录 = `ChatGPT 订阅${r.account.planType ? `（${r.account.planType}）` : ''}`
        计费 = '订阅'
      } else if (r.account?.type === 'apiKey') {
        登录 = '钥匙'
        计费 = '按量扣钱'
      } else if (!r.account) 登录 = '没登录'
    } catch {
      // 查不到就写不知道
    }
    this.emit({ t: 'wake', 步: 'login', 好: true }) // R1a：account/read 回来就勾「检查登录」，列模型、查版本不算
    // 能选的模型和各自的思考等级（藏起来的不列）；列不出来就不给选（照它自己的设置）
    const models = await this.listModels()
    if (models) this.commitModels(models)
    this.infoCache = { 脑: 'codex', 程序: this.program, 版本: known?.版本 ?? await this.version(), 登录, 计费, ...(models ? { 可选模型: models.可选模型 } : {}) }
    if (!known && 计费 !== '不知道' && this.infoCache.版本 !== '不知道') rememberLogin('codex', this.program, this.infoCache, ticket)
    return this.infoCache
  }

  /** 问 Codex 能选哪些模型（一页页收齐；哪一页没问到就当这次没问到，不拿半份当完整的）。
   *  timeout 是这次收列表的总时限（毫秒，0 是不限）；超时返回 undefined，这次刷新按没问到处理。
   *  模型列表和它带的「哪些模型只收文字 / 没报档位」先放这一份结果里，整次刷新成功后才一起发布。 */
  private async listModels(timeout = 0): Promise<{ 可选模型: NonNullable<BrainInfo['可选模型']>; textOnly: Set<string>; defaultEfforts: Map<string, string>; effortsUnknown: Set<string> } | undefined> {
    type M = { id: string; displayName?: string; hidden?: boolean; isDefault?: boolean; inputModalities?: unknown; defaultReasoningEffort?: string; supportedReasoningEfforts?: Array<{ reasoningEffort?: string }> }
    const all: M[] = []
    const deadline = timeout ? Date.now() + timeout : 0
    const left = () => deadline ? Math.max(1, deadline - Date.now()) : 0
    try {
      let cursor: string | undefined
      for (let page = 0; page < 20; page++) {
        if (deadline && Date.now() >= deadline) return undefined
        const list = await this.call<{ data?: M[]; nextCursor?: string | null }>('model/list', cursor ? { cursor } : {}, left())
        all.push(...(list.data ?? []))
        cursor = typeof list.nextCursor === 'string' && list.nextCursor ? list.nextCursor : undefined
        if (!cursor) break
      }
      if (cursor) return undefined
    } catch {
      return undefined
    }
    // 只收文字的模型不给图（它自己说了输入只有文字才算；没说的照能看图）
    const textOnly = new Set(all.filter((m) => Array.isArray(m.inputModalities) && !m.inputModalities.includes('image')).map((m) => m.id))
    const defaultEfforts = new Map<string, string>()
    const effortsUnknown = new Set<string>()
    for (const m of all) {
      if (typeof m.id === 'string' && typeof m.defaultReasoningEffort === 'string') defaultEfforts.set(m.id, m.defaultReasoningEffort)
      // 没报档位这一项（和「报了一个都没有」不同）：不知道，不拿它判等级下架
      if (typeof m.id === 'string' && !Array.isArray(m.supportedReasoningEfforts)) effortsUnknown.add(m.id)
    }
    const 可选模型 = all
      .filter((m) => !m.hidden && typeof m.id === 'string')
      .map((m) => ({ id: m.id, 名字: m.displayName || m.id, 思考: (m.supportedReasoningEfforts ?? []).map((e) => e.reasoningEffort).filter((e): e is string => typeof e === 'string'), ...(m.isDefault ? { 默认: true } : {}) }))
    return { 可选模型, textOnly, defaultEfforts, effortsUnknown }
  }

  /** 收下这一份完整的模型列表（打开时和整次刷新成功时用）。 */
  private commitModels(models: { 可选模型: NonNullable<BrainInfo['可选模型']>; textOnly: Set<string>; defaultEfforts: Map<string, string>; effortsUnknown: Set<string> }): void {
    this.textOnly = models.textOnly
    this.defaultEfforts = models.defaultEfforts
    this.effortsUnknown = models.effortsUnknown
  }

  /** 打开大脑面板时重新问一次列表；开着会话的顺带重读这个工作目录的默认模型（它换了默认，没手选的员工下一句就跟上）。
   *  这次刷新有总时限；发话前（setTurnSettings）会等它结束，超时就按没问到、用旧缓存。 */
  refreshModels(): Promise<void> {
    if (!this.proc || !this.infoCache) return Promise.resolve()
    if (this.refreshing) return this.refreshing
    const running = this.reloadModels().catch(() => undefined)
    this.refreshing = running
    return running.finally(() => { if (this.refreshing === running) this.refreshing = undefined })
  }

  private async reloadModels(): Promise<void> {
    if (!this.proc || !this.infoCache || this.closed) return
    const deadline = Date.now() + REFRESH_TIMEOUT_MS
    const models = await this.listModels(REFRESH_TIMEOUT_MS)
    const info = this.infoCache
    if (!models || this.closed || !info) return
    if (this.cwd) {
      const left = deadline - Date.now()
      if (left <= 0) return
      const r = await this.call<{ config: { model?: unknown; model_reasoning_effort?: unknown } }>('config/read', { cwd: this.cwd, includeLayers: false }, left).catch(() => undefined)
      // 列表读到了、默认没读到：这次刷新整份不发布，继续用旧列表和旧默认（不混着用）
      if (!r?.config) return
      const model = asString(r.config.model) ?? models.可选模型.find((m) => m.默认)?.id
      if (!model) return
      this.commitModels(models)
      this.defaults = { model, effort: asString(r.config.model_reasoning_effort) }
    } else {
      this.commitModels(models)
    }
    const before = JSON.stringify([info.可选模型, info.默认模型])
    this.infoCache = { ...info, 可选模型: models.可选模型, ...(this.threadId ? { 默认模型: this.defaults.model } : {}) }
    if (JSON.stringify([this.infoCache.可选模型, this.infoCache.默认模型]) !== before) this.emit({ t: 'info', info: this.infoCache })
  }

  async start(o: StartOptions): Promise<{ sessionId: string; resumed: boolean }> {
    if (!this.proc) await this.open()
    // 权限全开：审批「从不问」、沙箱不限（和你在终端里全开一样）；什么事要停下问你，由员工自己的说明和插件定。
    // 万一它还是要确认（你的策略钉死了），一律问你本人，不交给 Codex 自己的自动审核。
    const common = {
      cwd: o.cwd,
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
      approvalsReviewer: 'user',
      // 还没交到的交接（换大脑时写的）接上旧会话也带：说明是每次开会话时重新给的
      developerInstructions: o.handoffPending ? `${o.instructions}\n\n${o.handoffPending}` : o.instructions
    }
    let r: ThreadOpened | undefined
    let resumed = false
    if (o.resume) {
      try {
        // 只用会话号、模型和思考等级。让 Codex 接着原上下文运行，避免把所有历史作为一行回传。
        r = await this.call<ThreadOpened>('thread/resume', { threadId: o.resume, excludeTurns: true, ...common })
        resumed = true
      } catch (e) {
        // 配置错误或临时故障保留会话号。只有 Codex 确认原会话找不到时才新开。
        if (!missingThread(e)) throw e
      }
    }
    if (!r && o.requireResume) throw new Error('原来的会话接不上了')
    if (!r) {
      const handoff = await freshHandoff(o)
      r = await this.call<ThreadOpened>('thread/start', {
        ...common,
        ...(handoff ? { developerInstructions: `${o.instructions}\n\n${handoff}` } : {}),
        ephemeral: false
      })
    }
    this.threadId = r.thread.id
    this.emit({ t: 'wake', 步: 'session', 好: true }) // R1a：thread/start、thread/resume 回来就进「在想」（读默认设置算在在想里）
    this.cwd = o.cwd
    this.pick = o
    this.applied = { model: asString(r.model), effort: asString(r.reasoningEffort) }
    this.defaults = await this.readDefaults(o.cwd, resumed ? undefined : this.applied)
    this.publishModel(this.applied.model)
    return { sessionId: r.thread.id, resumed }
  }

  private async readDefaults(cwd: string, initial?: CodexSettings): Promise<CodexSettings> {
    const r = await this.call<{ config: { model?: unknown; model_reasoning_effort?: unknown } }>('config/read', { cwd, includeLayers: false }, REFRESH_TIMEOUT_MS).catch(() => undefined)
    const model = initial?.model ?? asString(r?.config?.model) ?? (r?.config ? this.infoCache?.可选模型?.find((m) => m.默认)?.id : undefined)
    if (model) return { model, effort: r?.config ? asString(r.config.model_reasoning_effort) : initial?.effort }
    // 接回的会话可能还保留旧覆盖。只在无法直接确定默认时，问一段不落盘的会话实际会用哪一档。
    const defaults = await this.call<ThreadOpened>('thread/start', { cwd, ephemeral: true }, REFRESH_TIMEOUT_MS).catch(() => undefined)
    return { model: asString(defaults?.model), effort: asString(defaults?.reasoningEffort) }
  }

  private publishModel(model?: string): void {
    if (!this.infoCache) return
    this.infoCache = { ...this.infoCache, 模型: model, 默认模型: this.defaults.model }
    this.emit({ t: 'info', info: this.infoCache })
  }

  /** 这一句的设置。选之前先等打开面板那次刷新读完（最多等总时限），免得拿刷新前的旧列表判下架、
   *  也免得等刷新时点停下之后又把这一句发出去。 */
  async setTurnSettings(pick: BrainSetting, stopped?: () => boolean): Promise<void> {
    if (this.refreshing) await this.refreshing
    if (stopped?.()) return
    const list = this.infoCache?.可选模型
    const next: BrainSetting = { ...pick }
    const gone: { 模型?: string; 思考?: string } = {}
    if (list && next.模型 && !list.some((m) => m.id === next.模型)) {
      gone.模型 = next.模型
      delete next.模型
    }
    const model = next.模型 ?? this.defaults.model
    const item = model ? list?.find((m) => m.id === model) : undefined
    if (item && next.思考 && !this.effortsUnknown.has(item.id) && !item.思考.includes(next.思考)) {
      gone.思考 = next.思考
      delete next.思考
    }
    this.pick = next
    if (gone.模型 || gone.思考) this.emit({ t: 'delisted', ...gone })
  }

  get appliedSetting(): BrainSetting {
    return { 模型: this.applied.model, 思考: this.applied.effort }
  }

  private turnSettings(): CodexSettings {
    const model = this.pick.模型 ?? this.defaults.model
    if (!model && this.applied.model) throw new Error('Codex 未返回这个工作目录的默认模型，请重新选择模型后再发')
    const configured = this.defaults.effort
    const choices = this.infoCache?.可选模型?.find((m) => m.id === model)?.思考
    const listedDefault = model ? this.defaultEfforts.get(model) : undefined
    let effort = this.pick.思考
    if (!effort && configured && (!choices || choices.includes(configured))) effort = configured
    if (!effort && listedDefault && choices?.includes(listedDefault)) effort = listedDefault
    return {
      ...(this.pick.模型 || (model && model !== this.applied.model) ? { model } : {}),
      ...(this.pick.思考 || (effort && effort !== this.applied.effort) ? { effort } : {})
    }
  }

  draftHandoff(prompt: string, request: HandoffRequest): Promise<string | undefined> {
    return officialDraft('codex', this.program, this.env, prompt, request)
  }

  async send(text: string, files?: AttachFile[]): Promise<{ turnId: string }> {
    const threadId = this.threadId
    if (!threadId) throw new Error('还没开会话')
    const settings = this.turnSettings()
    const revision = ++this.infoRevision
    const r = await this.call<{ turn: { id: string } }>('turn/start', { threadId, input: this.inputOf(text, files, settings.model), ...settings })
    this.turnId = r.turn.id
    this.applied = { ...this.applied, ...settings }
    if (this.applied.model && this.applied.model !== this.infoCache?.模型) {
      // 消息已接收。显示用的查询失败或迟到，都不会让调用者重发消息。
      this.publishModel()
      void this.call<{ thread: { model?: unknown } }>('thread/read', { threadId, includeTurns: false }).then((info) => {
        if (!this.closed && this.infoRevision === revision) this.publishModel(asString(info.thread.model))
      }, () => undefined)
    }
    return { turnId: r.turn.id }
  }

  private inputOf(text: string, files?: AttachFile[], model = this.applied.model): Json[] {
    const blind = !!model && this.textOnly.has(model)
    const images = blind ? [] : (files ?? []).filter((f) => f.种类 === '图片' && isRealImage(f.路径)).map((f) => ({ type: 'localImage', path: f.路径 }))
    return [{ type: 'text', text: composeText(text, files) }, ...images]
  }

  /** 这一轮还在跑时把一句话插进去（异步提问的答案）。轮号对不上就让主进程转成普通的一句。 */
  async steer(text: string, files?: AttachFile[], onTaken?: () => void): Promise<void> {
    if (!this.threadId || !this.turnId) throw new Error('这一轮已经结束了')
    await this.call('turn/steer', { threadId: this.threadId, expectedTurnId: this.turnId, input: this.inputOf(text, files) }, 0, onTaken)
  }

  async interrupt(): Promise<void> {
    if (!this.threadId || !this.turnId) return
    await this.call('turn/interrupt', { threadId: this.threadId, turnId: this.turnId }).catch(() => undefined)
  }

  /** 把你的回答回给 Codex。看不清的卡只能拒绝：点了允许也按拒绝回。 */
  answer(key: string, a: AskAnswer): void {
    const req = this.asks.get(key)
    if (!req) throw new Error('这张卡已经作废了')
    this.asks.delete(key)
    const allow = '允许' in a && a.允许
    let result: unknown
    switch (req.method) {
      case 'item/commandExecution/requestApproval':
      case 'item/fileChange/requestApproval':
        result = { decision: allow ? 'accept' : 'decline' }
        break
      case 'execCommandApproval':
      case 'applyPatchApproval':
        result = { decision: allow ? 'approved' : { denied: { rejection: '老板没同意' } } }
        break
      case 'item/tool/requestUserInput': {
        const answers: Record<string, { answers: string[] }> = {}
        // 跳过的题也要回一份空的，照它自己终端里的做法
        if ('回答' in a) for (const k of new Set([...(req.questions ?? []), ...Object.keys(a.回答)])) answers[k] = { answers: a.回答[k] ? [a.回答[k]!] : [] }
        result = { answers }
        break
      }
      case 'item/permissions/requestApproval':
        result = { permissions: {}, scope: 'turn' }
        break
      case 'mcpServer/elicitation/request':
        result = { action: 'decline', content: null, _meta: null }
        break
      default:
        result = { decision: 'decline' }
    }
    this.write({ id: req.id, result })
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    try {
      this.proc?.stdin.end()
      this.proc?.kill()
    } catch {
      // 已经退出了
    }
  }

  private exited = false

  private onExit(code: number | null, err?: Error): void {
    if (this.exited) return
    this.exited = true
    const wasClosed = this.closed
    this.closed = true
    for (const c of this.calls.values()) {
      if (c.timer) clearTimeout(c.timer)
      c.fail(err ?? new Error('Codex 退出了'))
    }
    this.calls.clear()
    for (const key of this.asks.keys()) this.emit({ t: 'ask-gone', key, 原因: 'Codex 退出了' })
    this.asks.clear()
    if (!wasClosed) this.emit({ t: 'exit', code })
  }

  private onLine(line: string): void {
    if (!line.trim()) return
    let m: Json
    try {
      m = JSON.parse(line) as Json
    } catch {
      return
    }
    const id = m.id as number | string | undefined
    const method = m.method as string | undefined
    if (id !== undefined && method === undefined) {
      const c = this.calls.get(id as number)
      if (!c) return
      this.calls.delete(id as number)
      if (c.timer) clearTimeout(c.timer)
      if (m.error) c.fail(new c.rejected(String((m.error as Json).message ?? 'Codex 报错')))
      else c.ok(m.result)
      return
    }
    if (id !== undefined && method) return this.onRequest(id, method, (m.params ?? {}) as Json)
    if (method) this.onNote(method, (m.params ?? {}) as Json)
  }

  private onRequest(id: number | string, method: string, p: Json): void {
    const key = `${this.inst}:${id}`
    const turnId = typeof p.turnId === 'string' ? p.turnId : undefined
    const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
    let ask: AskDetail | undefined
    switch (method) {
      case 'item/commandExecution/requestApproval':
      case 'execCommandApproval': {
        // 老格式的命令是参数数组：保留每个参数的边界，原样列出
        const cmd = str(p.command) ?? (Array.isArray(p.command) ? JSON.stringify(p.command) : undefined)
        const net = p.networkApprovalContext as Json | null | undefined
        const extra = p.additionalPermissions ?? p.permissions
        const decisions = Array.isArray(p.availableDecisions) ? (p.availableDecisions as unknown[]) : undefined
        const canAllow = method === 'execCommandApproval' || !decisions || decisions.includes('accept')
        const kind = str(p.kind)
        ask = cmd && (!kind || kind === 'command' || kind === 'humanCommand')
          ? {
              种类: '命令',
              命令: cmd,
              ...(str(p.cwd) ? { 目录: str(p.cwd)! } : {}),
              ...(str(p.reason) ? { 理由: str(p.reason)! } : {}),
              ...(net ? { 网络: net.host ? `${String(net.protocol ?? '')}${net.protocol ? ' ' : ''}${String(net.host)}` : JSON.stringify(net) } : {}),
              ...(extra ? { 额外权限: JSON.stringify(extra) } : {}),
              可允许: canAllow
            }
          : { 种类: '看不清', ...(str(p.reason) ? { 理由: str(p.reason)! } : {}), ...(net ? { 网络: net.host ? `${String(net.protocol ?? '')}${net.protocol ? ' ' : ''}${String(net.host)}` : JSON.stringify(net) } : {}) }
        break
      }
      case 'item/fileChange/requestApproval':
      case 'applyPatchApproval': {
        // 老格式自带改动（fileChanges）；新格式从先报的那条改动里对上
        const legacy = p.fileChanges && typeof p.fileChanges === 'object' ? legacyChanges(p.fileChanges as Json) : undefined
        const files = legacy ?? this.fileChanges.get(String(p.itemId ?? p.callId ?? ''))
        const cut = files?.some((f) => f.差异截断)
        ask = files?.length && files.every((f) => f.改法 !== '看不清怎么改')
          ? {
              种类: '改文件',
              文件: files,
              ...(str(p.reason) || cut ? { 理由: [str(p.reason), cut ? '改动太长，卡上没法看全，为安全起见这张卡只能拒绝' : undefined].filter(Boolean).join('；') } : {}),
              ...(str(p.grantRoot) ? { 额外权限: `以后都能写 ${str(p.grantRoot)}` } : {}),
              可允许: !cut
            }
          : { 种类: '看不清', ...(str(p.reason) ? { 理由: str(p.reason)! } : {}) }
        break
      }
      case 'item/tool/requestUserInput': {
        const qs = Array.isArray(p.questions) ? (p.questions as Json[]) : []
        ask = {
          种类: '选择题',
          问题: qs.map((q) => ({
            id: String(q.id ?? ''),
            标题: String(q.header ?? ''),
            问题: String(q.question ?? ''),
            选项: Array.isArray(q.options) ? (q.options as Json[]).map((o) => String(o.label ?? '')) : [],
            说明: Array.isArray(q.options) ? (q.options as Json[]).map((o) => String(o.description ?? '')) : [],
            可自填: q.isOther !== false,
            保密: q.isSecret === true
          }))
        }
        break
      }
      case 'item/permissions/requestApproval':
      case 'mcpServer/elicitation/request':
        ask = { 种类: '看不清', ...(str(p.reason) ?? str(p.message) ? { 理由: (str(p.reason) ?? str(p.message))! } : {}) }
        break
      default:
        // 要刷新令牌、要壳替它调工具、要证明……壳不做，直接说不支持
        this.write({ id, error: { code: -32601, message: 'Crewdeck 不支持这个请求' } })
        return
    }
    this.asks.set(key, { id, method, ...(ask.问题 ? { questions: ask.问题.map((q) => q.id) } : {}) })
    this.emit({ t: 'ask', key, ...(turnId ? { turnId } : {}), ask })
  }

  private onNote(method: string, p: Json): void {
    const item = p.item as Json | undefined
    switch (method) {
      case 'turn/started':
        this.turnId = String((p.turn as Json)?.id ?? this.turnId ?? '')
        this.emit({ t: 'turn-start', turnId: this.turnId })
        return
      case 'model/rerouted':
        if (p.threadId === this.threadId && p.turnId === this.turnId && typeof p.toModel === 'string') {
          this.infoRevision++
          this.publishModel(p.toModel)
        }
        return
      case 'turn/completed': {
        const turn = (p.turn ?? {}) as Json
        const s = turn.status
        const 状态 = s === 'interrupted' ? '被打断' : s === 'failed' ? '失败' : '完成'
        const err = (turn.error as Json | null)?.message
        this.emit({ t: 'turn-end', turnId: String(turn.id ?? ''), 状态, ...(typeof err === 'string' ? { 错误: err } : {}) })
        this.turnId = undefined
        return
      }
      case 'item/agentMessage/delta':
        this.emit({ t: 'delta', itemId: String(p.itemId), text: String(p.delta ?? '') })
        return
      case 'item/commandExecution/outputDelta':
        {
          const s = this.steps.get(String(p.itemId))
          const chunk = String(p.delta ?? '')
          if (s) s.输出 = (s.输出 + chunk).slice(-1_000_000)
          // 窗口只用最后一行。用拼好的输出判断跨分片的密钥、保密回答，不把半截发出去。
          const all = (hasProtectedKeys() ? safeStream(s?.输出 ?? '') : s?.输出 ?? chunk).trimEnd()
          const text = all.slice(all.lastIndexOf('\n') + 1).slice(0, 4000)
          if (text) this.emit({ t: 'step-output', itemId: String(p.itemId), text })
        }
        return
      case 'serverRequest/resolved': {
        // 它那边不等了（超时、被别处处理）：卡作废
        const key = `${this.inst}:${String(p.requestId)}`
        if (this.asks.delete(key)) this.emit({ t: 'ask-gone', key, 原因: 'Codex 那边已经不等了' })
        return
      }
      case 'error': {
        const e = (p.error ?? {}) as Json
        if (!p.willRetry) this.emit({ t: 'error', message: String(e.message ?? 'Codex 报错') })
        return
      }
      case 'item/started':
      case 'item/completed':
        if (item) this.onItem(method === 'item/started', item)
        return
      default:
        return
    }
  }

  private onItem(started: boolean, item: Json): void {
    const id = String(item.id ?? '')
    switch (item.type) {
      case 'agentMessage': {
        if (started) return
        // 边干边问（request_user_input_async）：题面和选项在回话上，正文里也常带一份选项行
        const 选择 = choicesOf(item.questions)
        const text = String(item.text ?? '')
        const shown = text.trim() ? text : 选择.map((q) => q.标题).join('\n')
        if (shown.trim()) this.emit({ t: 'say', itemId: id, text: shown, ...(选择.length ? { 选择 } : {}) })
        return
      }
      case 'commandExecution': {
        const 标题 = String(item.command ?? '')
        if (started) {
          this.steps.set(id, { 种类: '命令', 标题, 输出: '' })
          this.emit({ t: 'step-start', itemId: id, 种类: '命令', 标题 })
        } else {
          const out = typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : (this.steps.get(id)?.输出 ?? '')
          const code = typeof item.exitCode === 'number' ? `，退出码 ${item.exitCode}` : ''
          this.steps.delete(id)
          this.emit({ t: 'step-end', itemId: id, 种类: '命令', 标题, 结果: `${statusText(item.status)}${code}`, 输出: redactOutput(out) })
        }
        return
      }
      case 'fileChange': {
        const changes = Array.isArray(item.changes) ? (item.changes as Json[]) : []
        const files = changes.map((c) => fileOf(String(c.path ?? ''), c.kind, c.diff))
        const 标题 = files.map((f) => f.路径).join('、')
        if (started) {
          this.fileChanges.set(id, files)
          this.emit({ t: 'step-start', itemId: id, 种类: '改文件', 标题 })
        } else {
          this.fileChanges.delete(id)
          this.emit({ t: 'step-end', itemId: id, 种类: '改文件', 标题, 结果: statusText(item.status), 文件: files.map((f) => f.路径) })
        }
        return
      }
      default:
        return
    }
  }
}

/** Codex 在回话里带的选择题（边干边问）：题面加选项；没有题面或没有选项的不出按钮。 */
function choicesOf(raw: unknown): MessageChoice[] {
  if (!Array.isArray(raw)) return []
  const out: MessageChoice[] = []
  for (const q of raw) {
    const o = (q ?? {}) as Json
    const 标题 = typeof o.title === 'string' ? o.title.trim() : ''
    const opts = (Array.isArray(o.options) ? o.options : [])
      .map((x) => typeof x === 'string' ? { 名: x.trim(), 注: '' } : { 名: String((x as Json)?.label ?? '').trim(), 注: String((x as Json)?.description ?? '').trim() })
      .filter((x) => x.名)
    if (标题 && opts.length) out.push({ 标题, 选项: opts.map((x) => x.名), ...(opts.some((x) => x.注) ? { 说明: opts.map((x) => x.注) } : {}) })
  }
  return out
}

function statusText(s: unknown): string {
  switch (s) {
    case 'completed':
      return '做完了'
    case 'declined':
      return '没做（你拒绝了或作废了）'
    case 'failed':
      return '失败了'
    case 'inProgress':
      return '还在做'
    default:
      return String(s ?? '')
  }
}

const DIFF_LIMIT = 8000

/** 一个文件的改动：改名的写出从哪到哪；差异太长截断并标明。 */
function fileOf(p: string, kind: unknown, diff: unknown): { 路径: string; 改法: string; 差异?: string; 差异截断?: boolean } {
  const k = (kind ?? {}) as Json
  const t = k.type
  const move = typeof k.move_path === 'string' && k.move_path ? k.move_path : undefined
  const 改法 = t === 'add' ? '新建' : t === 'delete' ? '删除' : t === 'update' ? (move ? `改名到 ${move}` : '修改') : '看不清怎么改'
  if (typeof diff !== 'string') return { 路径: p, 改法 }
  return { 路径: p, 改法, 差异: diff.slice(0, DIFF_LIMIT), ...(diff.length > DIFF_LIMIT ? { 差异截断: true } : {}) }
}

/** 老格式 applyPatchApproval 自带的改动：{ 路径: { add | delete | update } }。 */
function legacyChanges(fc: Json): Array<{ 路径: string; 改法: string; 差异?: string; 差异截断?: boolean }> {
  return Object.entries(fc).map(([p, c]) => {
    const o = (c ?? {}) as Json
    if (o.type === 'add') return fileOf(p, { type: 'add' }, o.content)
    if (o.type === 'delete') return fileOf(p, { type: 'delete' }, o.content)
    if (o.type === 'update') return fileOf(p, { type: 'update', move_path: o.move_path ?? null }, o.unified_diff)
    return fileOf(p, { type: '看不清' }, undefined)
  })
}

const under = (parent: string, child: string) => {
  const rel = path.relative(parent, child)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}
const real = (p: string) => {
  try {
    return fs.realpathSync(p)
  } catch {
    return path.resolve(p)
  }
}
