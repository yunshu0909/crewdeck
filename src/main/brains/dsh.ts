import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { version as crewdeckVersion } from '../../../package.json'
import { redactOutput } from '../conversation/redact'
import { brainEnv } from './locate'
import { DSH_DEFAULT_MODEL, DSH_EFFORTS, DSH_MODELS, type BrainSetting } from '../employees/brain-settings'
import { composeText, inlineImages, type AttachFile } from './attach'
import type { AskAnswer, AskDetail, Brain, BrainEvent, BrainInfo, StartOptions, StepKind } from './types'
import type { WatchProcess } from '../tasks/processes'

// DeepSeek Harness 接头：起你电脑上的 `dsh --profile acp`（它官方的自动化入口，通用 ACP 协议）。
// 它的会话数据放 Crewdeck 自己的目录（不和你平时用的混）；钥匙它自己从它的凭据文件读，Crewdeck 只告诉它文件在哪、不打开。

type Json = Record<string, unknown>
type ConfigValue = { value?: string; name?: string; options?: ConfigValue[] }
type ConfigGroup = { group?: string; name?: string; options?: ConfigValue[] }
type ConfigOption = { id?: string; currentValue?: string; options?: Array<ConfigValue | ConfigGroup> }
type ConfigState = { configOptions?: ConfigOption[] }
const DSH_PROVIDER = 'deepseek-official'
const QIANFAN_PROVIDER = 'baiduqianfan'
const OFFICIAL_EFFORTS = ['off', 'low', 'high', 'max']
const IMAGE_PROVIDERS = new Set([DSH_PROVIDER, QIANFAN_PROVIDER])
const CONFIG_TIMEOUT_MS = 6000
/** 回「结束」后等输出安静多久再收这一轮（新版最后一段话可能随后才到）。 */
const QUIET_MS = 150
const SETTLE_MAX_MS = 2000

type Route = { provider: string; model: string }
type ModelChoice = {
  key: string
  value: string
  provider: string
  providerName: string
  model: string
  name: string
}

/** DSH 的 tool_call 把工具名放在 title（kind 固定报 other）；别的 ACP 客户端可能给 kind。
 *  先按种类认读 / 改 / 跑命令，认不出再照参数兜底。 */
export function stepKindOf(u: Json): StepKind {
  const title = typeof u.title === 'string' ? u.title.trim().toLowerCase() : ''
  const kind = typeof u.kind === 'string' ? u.kind.trim().toLowerCase() : ''
  const input = (u.rawInput ?? {}) as Json
  if (kind === 'read' || /^read($|_)/.test(title)) return '读文件'
  // str_replace_editor 用同一个工具名报四种操作：只有 view 是读，create/str_replace/insert 是改
  if (title === 'str_replace_editor') return input.command === 'view' ? '读文件' : '改文件'
  if (kind === 'edit' || /^(write|edit|apply_patch)($|_)/.test(title)) return '改文件'
  if (kind === 'execute' || /^(bash|pwsh|shell|execute)($|_)/.test(title)) return '命令'
  if (typeof input.command === 'string') return '命令'
  if (typeof input.file_path === 'string') return '改文件'
  return '其他'
}

/** 步骤标题：str_replace_editor 的 command 只是子命令，标题要写目标 path；别的照命令、文件、工具名。 */
function stepTitleOf(u: Json, input: Json): string {
  const title = typeof u.title === 'string' ? u.title.trim().toLowerCase() : ''
  if (title === 'str_replace_editor') return String(input.path ?? input.file_path ?? u.title ?? '')
  return String(input.command ?? input.file_path ?? u.title ?? '')
}

function routeOf(value?: string): Route | undefined {
  if (!value) return undefined
  try {
    const route: unknown = JSON.parse(value)
    if (Array.isArray(route) && route.length === 2 && typeof route[0] === 'string' && route[0] && typeof route[1] === 'string' && route[1]) return { provider: route[0], model: route[1] }
  } catch {
    // 不是 ACP 的 [供应商, 模型] 路线值。
  }
}

/** 内部模型键：官方已知模型沿用裸 id（旧设置不用迁），别家把两段各自编码再用 / 隔开，含 / 或 : 也不会撞。 */
function modelKey(provider: string, model: string): string {
  return provider === DSH_PROVIDER && DSH_MODELS.some((m) => m.id === model) ? model : `${encodeURIComponent(provider)}/${encodeURIComponent(model)}`
}

function friendlyName(provider: string, model: string): string | undefined {
  return provider === DSH_PROVIDER ? DSH_MODELS.find((m) => m.id === model)?.名字 : undefined
}

function billingOf(provider?: string): BrainInfo['计费'] {
  if (!provider || provider === DSH_PROVIDER) return '按量扣钱'
  if (provider === QIANFAN_PROVIDER) return '订阅'
  return '不知道'
}

export interface DshPaths {
  /** 给它的数据目录（DSH_HOME），在 Crewdeck 状态里。 */
  home: string
  /** 配置覆盖层文件。 */
  patch: string
  /** 它自己的凭据文件位置（只看在不在，不读）。 */
  credentials: string
  /** 桌面版那层配置（只读底座，整层最后叠在它后面的是 Crewdeck 自己的覆盖层）。 */
  desktopPatch?: string
}

/** 覆盖层：凭据文件在哪、模型用 flash、权限全开。不写钥匙。 */
export function dshPatch(credentials: string): string {
  return [
    '# Crewdeck 生成：告诉 DeepSeek Harness 它自己的凭据文件在哪（Crewdeck 不读这个文件），模型用 flash',
    '- id: credentials',
    '  config:',
    `    path: ${JSON.stringify(credentials)}`,
    '    watch: false',
    '- id: acp',
    '  config:',
    `    provider: ${DSH_PROVIDER}`,
    `    model: ${DSH_DEFAULT_MODEL}`,
    '# 权限全开（和你在终端里全开一样）；什么事要停下问你，由员工自己的说明和插件定',
    '- id: permission',
    '  config:',
    '    defaultPreset: danger-full-access',
    ''
  ].join('\n')
}

let instanceSeq = 0

export class DshBrain implements Brain {
  /** 这一句它回过东西没有。 */
  private heard = false
  /** 最后一次收到 session/update 的时间 */
  private lastUpdate = 0
  /** 握手时它声明了支持图片：附的图才直接发给它。 */
  private canImage = false
  readonly id = 'dsh' as const
  /** 你按了停下：这一轮里工具随后报的失败其实是没跑完，不是做错了。 */
  private stopping = false
  private proc?: ChildProcessWithoutNullStreams
  private seq = 0
  private calls = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void }>()
  private listeners: Array<(e: BrainEvent) => void> = []
  private asks = new Map<string, { id: number | string; options: Json[] }>()
  private tools = new Map<string, Json>() // 先报的工具调用：toolCallId → 它的样子（命令、文件、理由）
  private msgs = new Map<string, string>() // 这一轮还没说完的话：messageId → 字
  private sessionId?: string
  private prefix?: string // 新会话第一句前面要带的员工说明
  private turnId?: string
  private turnSeq = 0
  private inst = ++instanceSeq
  private closed = false
  private exited = false
  private infoCache?: BrainInfo
  private cwd = ''
  private resuming = false
  private modelChoices?: Map<string, ModelChoice>
  private actualModel?: string
  private actualKey?: string
  private actualProvider?: string
  private actualProviderName?: string
  private actualEffort?: string
  private efforts: string[] = []
  private lastPick?: BrainSetting
  private probeSessionId?: string
  private probeCwd?: string
  private probePromise?: Promise<void>
  private probeResume?: string
  /** 问过的第三方模型档位（空数组＝它说没有）；没这个键＝还没问。 */
  private effortCache = new Map<string, string[]>()
  /** 问失败的模型：记住，不再反复起会话。 */
  private effortFailed = new Set<string>()
  /** 正问着的模型：同一个只问一次。 */
  private effortPending = new Map<string, Promise<string[] | undefined>>()
  /** 问档位用的临时会话：不碰正在聊的那一条。 */
  private effortSessionId?: string
  /** 上一次设值超时/没回完整：下一句不许凭旧缓存跳过设置。 */
  private settingsUncertain = false

  constructor(
    private program: string,
    private env: NodeJS.ProcessEnv,
    private paths: DshPaths,
    /** 后台活：登记进程，强退重开后能回收 */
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
    if (!this.proc || this.closed) throw new Error('DeepSeek Harness 没在运行')
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n')
  }

  private call<T = Json>(method: string, params: unknown, timeout = 0): Promise<T> {
    const id = ++this.seq
    return new Promise<T>((ok, fail) => {
      const timer = timeout ? setTimeout(() => {
        this.calls.delete(id)
        fail(new Error('DeepSeek Harness 设置等待超时，请重试'))
      }, timeout) : undefined
      this.calls.set(id, {
        ok: (v) => { clearTimeout(timer); ok(v as T) },
        fail: (e) => { clearTimeout(timer); fail(e) }
      })
      try {
        this.write({ id, method, params })
      } catch (err) {
        this.calls.delete(id)
        clearTimeout(timer)
        fail(err as Error)
      }
    })
  }

  private version(): Promise<string> {
    return new Promise((resolve) => {
      execFile(this.program, ['--version'], { env: brainEnv(this.env), timeout: 10000 }, (err, out) => resolve(err ? '不知道' : String(out).trim()))
    })
  }

  async open(): Promise<BrainInfo> {
    if (this.infoCache && this.proc) return this.infoCache
    fs.mkdirSync(this.paths.home, { recursive: true })
    const env = { ...brainEnv(this.env), DSH_HOME: this.paths.home }
    const args = ['--profile', 'acp', ...(this.paths.desktopPatch ? ['--patch', this.paths.desktopPatch] : []), '--patch', this.paths.patch]
    this.proc = spawn(this.program, args, { env, detached: !!this.watchProcess, stdio: ['pipe', 'pipe', 'pipe'] })
    this.watchProcess?.(this.proc.pid, true)
    this.proc.stderr.on('data', () => undefined)
    this.proc.stdin.on('error', (err) => {
      this.onExit(null, err)
      try {
        this.proc?.kill()
      } catch {
        // 已经不在了
      }
    })
    this.proc.on('exit', (code) => this.onExit(code))
    this.proc.on('error', (err) => this.onExit(null, err))
    readline.createInterface({ input: this.proc.stdout }).on('line', (line) => this.onLine(line))
    const init = await this.call<{ agentCapabilities?: { promptCapabilities?: { image?: unknown } } }>('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'crewdeck', title: 'Crewdeck', version: crewdeckVersion }
    })
    this.canImage = init?.agentCapabilities?.promptCapabilities?.image === true
    // 钥匙：只看它自己的凭据文件在不在，不打开
    const 登录 = fs.existsSync(this.paths.credentials) ? 'DeepSeek 钥匙（它自己存的）' : '没登录'
    this.modelChoices = new Map(DSH_MODELS.map((m) => [m.id, {
      key: m.id,
      value: JSON.stringify([DSH_PROVIDER, m.id]),
      provider: DSH_PROVIDER,
      providerName: 'DeepSeek',
      model: m.id,
      name: m.名字
    }]))
    this.infoCache = {
      脑: 'dsh',
      程序: this.program,
      版本: await this.version(),
      登录,
      目录已加载: false,
      计费: '按量扣钱',
      ...(登录 === '没登录' ? {} : { 可选模型: DSH_MODELS.map((m) => ({ ...m, 组: 'DeepSeek', 组id: DSH_PROVIDER, 思考: OFFICIAL_EFFORTS, 档位: '有' as const, 确认: true })) })
    }
    return this.infoCache
  }

  /** 不发话，先问一次供应商目录：有旧会话就接它，没有才开空会话。面板打开时就能选千帆。 */
  probe(cwd: string, resume?: string): Promise<void> {
    if (this.sessionId || this.probeSessionId === cwd || (resume !== undefined && this.probeResume === resume)) return Promise.resolve()
    if (this.probePromise) return this.probePromise
    this.probePromise = (async () => {
      try {
        if (!this.proc) await this.open()
        let r: ConfigState
        if (resume) {
          try {
            r = await this.call<ConfigState>('session/resume', { sessionId: resume, cwd, mcpServers: [] })
            // 探测期间真实会话已经起来/接上了：这份回执是另一条会话的，不能覆盖当前状态
            if (this.sessionId) return
            this.probeResume = resume
            this.applyConfigState(r)
            return
          } catch {
            // 接不上就开空会话拿目录，真正发送时照旧会新开
          }
        }
        const created = await this.call<ConfigState & { sessionId: string }>('session/new', { cwd, mcpServers: [] })
        if (this.sessionId) return
        this.probeSessionId = created.sessionId
        this.probeCwd = cwd
        this.applyConfigState(created)
      } finally {
        this.probePromise = undefined
      }
    })()
    return this.probePromise
  }

  /** 问这个第三方模型支持哪些思考档位：用一条单独的临时会话把模型切过去，只读它回执里的 reasoning_effort。
   *  不碰 this.sessionId、this.actual*、this.efforts——正在聊的会话不被切走。同一个模型只问一次，失败也记住。 */
  async effortsFor(model: string, cwd?: string): Promise<string[] | undefined> {
    const choice = this.modelChoices?.get(model)
    if (!choice) return undefined
    // 官方沿用它自己的四个，不多问一次
    if (choice.provider === DSH_PROVIDER) return OFFICIAL_EFFORTS
    if (this.effortCache.has(model)) {
      const list = this.effortCache.get(model)!
      this.publishEfforts(model, list, list.length ? '有' : '无')
      return list
    }
    if (this.effortFailed.has(model)) {
      this.publishEfforts(model, [], '没问到')
      return undefined
    }
    const running = this.effortPending.get(model)
    if (running) return running
    const p = this.probeEffort(choice, cwd).finally(() => this.effortPending.delete(model))
    this.effortPending.set(model, p)
    return p
  }

  private async probeEffort(choice: ModelChoice, cwd?: string): Promise<string[] | undefined> {
    let list: string[] = []
    let failed = false
    try {
      if (!this.proc) await this.open()
      if (!this.effortSessionId) {
        const dir = cwd ?? this.cwd ?? this.probeCwd
        if (!dir) return undefined
        const created = await this.call<ConfigState & { sessionId: string }>('session/new', { cwd: dir, mcpServers: [] })
        this.effortSessionId = created.sessionId
      }
      const state = await this.call<ConfigState>('session/set_config_option', { sessionId: this.effortSessionId, configId: 'model', value: choice.value }, CONFIG_TIMEOUT_MS)
      const opts = Array.isArray(state.configOptions) ? state.configOptions : []
      // 回执确认切到了目标模型，才敢把「没有 reasoning_effort 这一项」当成它确实没有档位；
      // 回执对不上（或根本没回模型）说明这次没问成，不能报「暂不支持」
      if (opts.find((o) => o.id === 'model')?.currentValue !== choice.value) failed = true
      else {
        const reasoning = opts.find((o) => o.id === 'reasoning_effort')
        list = (reasoning?.options ?? []).flatMap((x) => {
          const v = (x as ConfigValue).value
          return v && DSH_EFFORTS.includes(v) ? [v] : []
        })
      }
    } catch {
      failed = true
    }
    if (failed) {
      this.effortFailed.add(choice.key)
      this.publishEfforts(choice.key, [], '没问到')
      return undefined
    }
    this.effortCache.set(choice.key, list)
    this.publishEfforts(choice.key, list, list.length ? '有' : '无')
    return list
  }

  /** 把问到的档位写回面板的模型项，并推一次 info 让它当场刷新；没变化就不推。 */
  private publishEfforts(key: string, list: string[], 档位: '有' | '无' | '没问到'): void {
    // 正在聊的那条会话报的才作准：临时会话晚到的结果不许盖掉它
    if (key === this.actualKey) return
    const models = this.infoCache?.可选模型
    if (!models?.length) return
    let changed = false
    const 可选模型 = models.map((m) => {
      if (m.id !== key) return m
      if (m.档位 === 档位 && m.思考.length === list.length && m.思考.every((x, i) => x === list[i])) return m
      changed = true
      return { ...m, 思考: list, 档位 }
    })
    if (!changed) return
    this.infoCache = { ...this.infoCache!, 可选模型 }
    this.emit({ t: 'info', info: this.infoCache })
  }

  async start(o: StartOptions): Promise<{ sessionId: string; resumed: boolean }> {
    // 先把还在路上的探测会话等完：不然它晚到的回执会盖掉真正这一句的模型
    if (this.probePromise) await this.probePromise.catch(() => undefined)
    if (!this.proc) await this.open()
    this.cwd = o.cwd
    if (o.resume && this.probeResume === o.resume) {
      // 选中员工时已经接回旧会话拿过目录：这一句直接用，不再接一次
      this.sessionId = o.resume
      this.prefix = o.handoffPending ? `${o.instructions}\n\n${o.handoffPending}` : o.instructions
      this.lastPick = undefined
      this.probeResume = undefined
      return { sessionId: o.resume, resumed: true }
    }
    if (o.resume) {
      this.resuming = true // 接会话期间它要是重放旧话、旧步骤，一律不翻译、不记
      try {
        const state = await this.call<ConfigState>('session/resume', { sessionId: o.resume, cwd: o.cwd, mcpServers: [] })
        this.sessionId = o.resume
        // 接上的也带一遍最新的说明：你过目改过的身份、新记的记忆才到得了它；还没交到的交接也带上
        this.prefix = o.handoffPending ? `${o.instructions}\n\n${o.handoffPending}` : o.instructions
        this.lastPick = undefined
        this.applyConfigState(state)
        return { sessionId: o.resume, resumed: true }
      } catch (err) {
        if (o.confirmResume) {
          const message = (err as Error).message.replace(/^Invalid params: /, '')
          // Crewdeck 的存档号只来自本地的 ACP 主会话，子代理不会写进这里。
          if (!/^session not found$/i.test(message) && message !== `session is not resumable: ${o.resume}`) throw err
        }
      } finally {
        this.resuming = false
      }
    }
    const handoff = o.handoffPending ?? o.handoffIfNew
    const prefix = handoff ? `${o.instructions}\n\n${handoff}` : o.instructions // 它没有会话级说明参数：放在第一句前面
    // 选中员工时已经开过空会话：第一句直接用它，不另开
    if (this.probeSessionId && this.probeCwd === o.cwd) {
      this.sessionId = this.probeSessionId
      this.probeSessionId = undefined
      this.probeCwd = undefined
      this.prefix = prefix
      this.lastPick = {}
      return { sessionId: this.sessionId, resumed: false }
    }
    const r = await this.call<ConfigState & { sessionId: string }>('session/new', { cwd: o.cwd, mcpServers: [] })
    this.sessionId = r.sessionId
    this.prefix = prefix
    this.lastPick = {}
    this.applyConfigState(r)
    return { sessionId: r.sessionId, resumed: false }
  }

  /** 收下 DSH 报的模型目录；返回这次回执里有没有完整、可用的 model。 */
  private applyConfigState(state: ConfigState): boolean {
    if (!Array.isArray(state.configOptions)) return false
    const model = state.configOptions.find((o) => o.id === 'model')
    if (!model) return false
    const reasoning = state.configOptions.find((o) => o.id === 'reasoning_effort')
    const choices = new Map<string, ModelChoice>()
    for (const entry of model.options ?? []) {
      const group = entry as ConfigGroup
      const groupName = (group.name ?? '').trim() || group.group || ''
      const values = Array.isArray(group.options) ? group.options : [entry as ConfigValue]
      for (const option of values) {
        const route = routeOf(option.value)
        if (!route || !option.value) continue
        const key = modelKey(route.provider, route.model)
        const name = friendlyName(route.provider, route.model) ?? ((option.name ?? '').trim() || route.model)
        choices.set(key, {
          key,
          value: option.value,
          provider: route.provider,
          providerName: groupName || route.provider,
          model: route.model,
          name
        })
      }
    }
    if (!choices.size) return false
    this.modelChoices = choices
    const currentRoute = routeOf(model.currentValue)
    const current = currentRoute ? choices.get(modelKey(currentRoute.provider, currentRoute.model)) : undefined
    this.actualKey = current?.key
    this.actualModel = current?.model ?? currentRoute?.model
    this.actualProvider = current?.provider ?? currentRoute?.provider
    this.actualProviderName = current?.providerName
    this.actualEffort = reasoning?.currentValue
    this.efforts = (reasoning?.options ?? []).flatMap((x) => (x as ConfigValue).value && DSH_EFFORTS.includes((x as ConfigValue).value!) ? [(x as ConfigValue).value!] : [])
    if (!this.infoCache) return true
    const 可选模型 = [...choices.values()].map((choice) => {
      // 不是当前模型时 DSH 没报它的等级：官方两个照旧列已知的；别家用之前专门问过的结果，没问过就先空着
      const asked = this.effortCache.get(choice.key)
      const list = choice.key === this.actualKey ? this.efforts : choice.provider === DSH_PROVIDER ? OFFICIAL_EFFORTS : asked ?? []
      const 档位: '有' | '无' | '没问到' | undefined = choice.key === this.actualKey
        ? list.length ? '有' : '无'
        : choice.provider === DSH_PROVIDER
          ? '有'
          : asked
            ? asked.length ? '有' : '无'
            : this.effortFailed.has(choice.key) ? '没问到' : undefined
      return {
        id: choice.key,
        名字: choice.name,
        组: choice.providerName,
        组id: choice.provider,
        ...(choice.key === DSH_DEFAULT_MODEL ? { 默认: true } : {}),
        思考: list,
        档位,
        确认: choice.key === this.actualKey
      }
    })
    const provider = this.actualProvider
    this.infoCache = {
      脑: 'dsh',
      程序: this.infoCache.程序,
      版本: this.infoCache.版本,
      登录: this.infoCache.登录,
      目录已加载: true,
      计费: billingOf(provider),
      ...(this.actualModel ? { 模型: this.actualModel } : {}),
      // 实际在用这一档（还没开会话时不知道）；显式写 undefined 让 relay 合并时清掉旧的
      思考: this.actualEffort,
      // 显式写 undefined：relay 会把上一次的 info 和这次合并，不写就留着上一家的供应商
      供应商: provider && provider !== DSH_PROVIDER && this.actualProviderName ? this.actualProviderName : undefined,
      可选模型
    }
    this.emit({ t: 'info', info: this.infoCache })
    return true
  }

  async setTurnSettings(pick: BrainSetting, stopped: () => boolean): Promise<void> {
    if (!this.modelChoices?.size) {
      if (pick.模型 || pick.思考) throw new Error('DeepSeek 没有返回可用的模型，请在大脑面板清空选择后重试')
      return
    }
    const model = pick.模型 ?? DSH_DEFAULT_MODEL
    const choice = this.modelChoices.get(model)
    if (!choice) throw new Error(`这段 DeepSeek 对话用不了 ${model}，请在大脑面板改选`)
    const update = async (configId: string, value: string) => {
      try {
        const state = await this.call<ConfigState>('session/set_config_option', { sessionId: this.sessionId, configId, value }, CONFIG_TIMEOUT_MS)
        if (!this.applyConfigState(state)) throw new Error('DeepSeek 没有返回当前的模型设置，请重试')
      } catch (e) {
        // 超时后 DSH 可能已经照做：别拿旧缓存跳过下一句的设置
        this.settingsUncertain = true
        throw e
      }
    }
    try {
      // 原生操作即使选回同一个型号，也会清掉之前的等级覆盖。
      if (this.settingsUncertain || this.actualKey !== model || (!pick.思考 && (!this.lastPick || this.lastPick.思考))) await update('model', choice.value)
      if (stopped()) return
      if (this.actualKey !== model) throw new Error('DeepSeek 未确认已切换模型，请重试')
      if (pick.思考 && !this.efforts.includes(pick.思考)) throw new Error(`这个 DeepSeek 模型用不了「${pick.思考}」，请在大脑面板改选`)
      if (pick.思考 && (this.settingsUncertain || this.actualEffort !== pick.思考)) {
        await update('reasoning_effort', pick.思考)
        if (!stopped() && this.actualEffort !== pick.思考) throw new Error('DeepSeek 未确认已切换思考等级，请重试')
      }
      this.settingsUncertain = false
      this.lastPick = pick
    } catch (e) {
      this.lastPick = undefined
      if (!stopped()) throw e
    }
  }

  async send(text: string, files?: AttachFile[]): Promise<{ turnId: string }> {
    if (!this.sessionId) throw new Error('还没开会话')
    const turnId = `dsh-${this.inst}-${++this.turnSeq}`
    this.turnId = turnId
    this.stopping = false
    const prefix = this.prefix
    const said = composeText(text, files)
    const body = prefix ? `${prefix}\n\n---\n\n${said}` : said
    // 它握手时声明支持图片才直接发图；但那个声明是按官方 Flash 握手的。
    // 官方和千帆这两条已知路线照发；别的供应商能力不知道，只交文件位置，免得整句被拒
    const pics = this.canImage && IMAGE_PROVIDERS.has(this.actualProvider ?? '') && !(this.actualProvider === DSH_PROVIDER && this.actualModel === 'deepseek-v4-pro') ? inlineImages(files) : []
    this.prefix = undefined
    this.heard = false
    this.emit({ t: 'turn-start', turnId })
    // ACP 的这一句要等整轮做完才回：不等它，回来时收这一轮
    this.call<{ stopReason?: string }>('session/prompt', { sessionId: this.sessionId, prompt: [{ type: 'text', text: body }, ...pics.map((p) => ({ type: 'image', data: p.data, mimeType: p.mime }))] }).then(
      (r) => {
        // 新版有时先回「结束」、最后一段话随后才到：等输出安静一小会儿再收这一轮
        void this.settled().then(() => {
          // 不管怎么结束（停下、到上限、拒绝……），它一个字正文、一个步骤都没回：说明（含交接）没到它手里，下一句重新带上
          // （等晚到的话收齐了再判断，免得首段只在「结束」之后到时把说明重复带一遍）
          if (!this.heard && prefix && this.prefix === undefined) this.prefix = prefix
          this.endTurn(turnId, r.stopReason === 'cancelled' ? '被打断' : r.stopReason === 'end_turn' || !r.stopReason ? '完成' : '失败', r.stopReason)
        })
      },
      (err: Error) => {
        // 一个字都没回就报错（比如钥匙失效）：说明（含交接）没到它手里，下一句重新带上
        if (!this.heard && prefix && this.prefix === undefined) this.prefix = prefix
        this.endTurn(turnId, '失败', err.message)
      }
    )
    return { turnId }
  }

  /** 最后一条 session/update 之后安静 QUIET_MS 再算这一轮真结束（最多等 SETTLE_MAX_MS）。 */
  private settled(): Promise<void> {
    const start = Date.now()
    return new Promise((resolve) => {
      // 从收到「结束」起至少等 QUIET_MS；之后每来一段话再顺延，最多 SETTLE_MAX_MS
      const check = () => {
        const now = Date.now()
        const quiet = now - Math.max(start, this.lastUpdate)
        if (this.closed || quiet >= QUIET_MS || now - start >= SETTLE_MAX_MS) resolve()
        else setTimeout(check, Math.max(10, QUIET_MS - quiet))
      }
      setTimeout(check, QUIET_MS)
    })
  }

  private flushSay(): void {
    for (const [itemId, text] of this.msgs) this.emit({ t: 'say', itemId, text })
    this.msgs.clear()
  }

  private endTurn(turnId: string, 状态: '完成' | '被打断' | '失败', why?: string): void {
    if (this.turnId !== turnId) return
    // 正常结束：缓冲里的话算说完了；取消或失败：不当说完（不提取记住、进度），由带话按「没说完」照实记下
    if (状态 === '完成') this.flushSay()
    else this.msgs.clear()
    for (const key of this.asks.keys()) this.emit({ t: 'ask-gone', key, 原因: '这一轮已经结束' })
    this.asks.clear()
    this.turnId = undefined
    this.emit({ t: 'turn-end', turnId, 状态, ...(状态 === '失败' && why ? { 错误: why } : {}) })
  }

  async interrupt(): Promise<void> {
    if (!this.sessionId || !this.turnId) return
    this.stopping = true
    for (const [key, req] of this.asks) {
      try {
        this.write({ id: req.id, result: { outcome: { outcome: 'cancelled' } } })
      } catch {
        // 已经断了
      }
      this.emit({ t: 'ask-gone', key, 原因: '你停下了' })
    }
    this.asks.clear()
    try {
      this.write({ method: 'session/cancel', params: { sessionId: this.sessionId } })
    } catch {
      // 已经断了
    }
  }

  /** 回答只用它给的「这一次允许 / 这一次拒绝」；看不清的、它没给「这一次允许」的，点了允许也按拒绝回。 */
  answer(key: string, a: AskAnswer): void {
    const req = this.asks.get(key)
    if (!req) throw new Error('这张卡已经作废了')
    this.asks.delete(key)
    const allowWanted = '允许' in a && a.允许
    const pick = (kind: string) => req.options.find((o) => o.kind === kind)
    const allow = allowWanted && req.options.length > 0 && (req as { see?: boolean }).see !== false ? pick('allow_once') : undefined
    const chosen = allow ?? pick('reject_once')
    this.write({ id: req.id, result: chosen ? { outcome: { outcome: 'selected', optionId: chosen.optionId } } : { outcome: { outcome: 'cancelled' } } })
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

  private onExit(code: number | null, err?: Error): void {
    if (this.exited) return
    this.exited = true
    const wasClosed = this.closed
    this.closed = true
    for (const c of this.calls.values()) c.fail(err ?? new Error('DeepSeek Harness 退出了'))
    this.calls.clear()
    for (const key of this.asks.keys()) this.emit({ t: 'ask-gone', key, 原因: 'DeepSeek Harness 退出了' })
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
      if (m.error) c.fail(new Error(String((m.error as Json).message ?? 'DeepSeek Harness 报错')))
      else c.ok(m.result ?? {})
      return
    }
    if (id !== undefined && method) return this.onRequest(id, method, (m.params ?? {}) as Json)
    // 它回过正文或步骤才算这一句到了它手里（只想了一下不算）
    if (method === 'session/update' && !this.resuming) {
      const kind = (((m.params ?? {}) as Json).update as Json | undefined)?.sessionUpdate
      const u = ((m.params ?? {}) as Json).update as Json | undefined
      if (kind === 'config_option_update' && (m.params as Json)?.sessionId === this.sessionId) this.applyConfigState(u as ConfigState)
      const text = ((u?.content as Json | undefined)?.text as string | undefined) ?? ''
      if ((kind === 'agent_message_chunk' && text.trim()) || kind === 'tool_call' || kind === 'tool_call_update') this.heard = true
    }
    if (method === 'session/update' && !this.resuming) this.onUpdate(((m.params ?? {}) as Json).update as Json | undefined)
  }

  private onRequest(id: number | string, method: string, p: Json): void {
    if (method !== 'session/request_permission') {
      this.write({ id, error: { code: -32601, message: 'Crewdeck 不支持这个请求' } })
      return
    }
    const key = `${this.inst}:${id}`
    const call = (p.toolCall ?? {}) as Json
    const known = this.tools.get(String(call.toolCallId ?? ''))
    const input = { ...((known?.rawInput as Json | undefined) ?? {}), ...((call.rawInput as Json | undefined) ?? {}) }
    const options = Array.isArray(p.options) ? (p.options as Json[]) : []
    const canAllow = options.some((o) => o.kind === 'allow_once')
    const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
    const reason = str(input.justification) ?? str(input.description)
    let ask: AskDetail
    let see = true
    const perm = str(input.sandbox_permissions)
    const extra = perm ? { 额外权限: perm } : {}
    const tool = String(known?.title ?? '')
    if (known && str(input.command)) {
      // 命令在哪跑：它的 bash 用 workdir 指定这一次的目录，相对路径以会话目录为准
      const wd = str(input.workdir)
      // shell 照实际文件夹走（经过软链接再 .. 会到链接指向那边的上一级），能找到就按真实位置显示
      let where = wd ? path.resolve(this.cwd, wd) : this.cwd
      try {
        // 不用 path.join（它会先按字面把 .. 消掉）：交给系统按实际文件夹一级级走
        where = fs.realpathSync.native(wd ? (path.isAbsolute(wd) ? wd : `${fs.realpathSync(this.cwd)}/${wd}`) : this.cwd)
      } catch {
        // 还不存在：按算出来的写
      }
      ask = { 种类: '命令', 命令: str(input.command)!, 目录: where, ...(reason ? { 理由: reason } : {}), ...extra, 可允许: canAllow }
    } else if (known && typeof input.file_path === 'string' && (typeof input.old_string === 'string' || typeof input.new_string === 'string')) {
      // 编辑：把旧的一段换成新的
      const all = input.replace_all === true
      const diff = `- ${String(input.old_string ?? '')}\n+ ${String(input.new_string ?? '')}`
      ask = { 种类: '改文件', 文件: [{ 路径: input.file_path, 改法: all ? '替换（所有出现的地方）' : '替换（一处）', 差异: diff.slice(0, 8000), ...(diff.length > 8000 ? { 差异截断: true } : {}) }], ...(reason ? { 理由: reason } : {}), ...extra, 可允许: canAllow }
    } else if (known && typeof input.file_path === 'string' && typeof input.content === 'string') {
      // 写文件：整个文件写成这些（原来的内容会被覆盖）
      const c = input.content
      ask = { 种类: '改文件', 文件: [{ 路径: input.file_path, 改法: '整个写成下面的内容（原来的会被覆盖）', 差异: c ? c.slice(0, 8000) : '（写成空文件）', ...(c.length > 8000 ? { 差异截断: true } : {}) }], ...(reason ? { 理由: reason } : {}), ...extra, 可允许: canAllow }
    } else if (known && /patch/i.test(tool) && typeof (input.patch ?? input.input) === 'string') {
      const patch = String(input.patch ?? input.input)
      ask = { 种类: '改文件', 文件: [{ 路径: '（一份补丁，涉及的文件见下面）', 改法: '按补丁改', 差异: patch.slice(0, 8000), ...(patch.length > 8000 ? { 差异截断: true } : {}) }], ...(reason ? { 理由: reason } : {}), ...extra, 可允许: canAllow }
    } else {
      see = false
      ask = { 种类: '看不清', ...(reason ? { 理由: reason } : {}), ...extra }
    }
    if (ask.文件?.some((f) => f.差异截断)) {
      // 改动太长、卡上看不全：为安全起见只能拒绝
      ask.可允许 = false
      ask.理由 = `${ask.理由 ? `${ask.理由}；` : ''}改动太长，卡上没法看全，为安全起见这张卡只能拒绝`
      see = false
    }
    this.asks.set(key, Object.assign({ id, options }, { see, toolCallId: String(call.toolCallId ?? '') }))
    this.emit({ t: 'ask', key, ...(this.turnId ? { turnId: this.turnId } : {}), ask })
  }

  private onUpdate(u: Json | undefined): void {
    if (!u) return
    this.lastUpdate = Date.now()
    switch (u.sessionUpdate) {
      case 'agent_message_chunk': {
        // 这一轮已经收尾后才到的字不再当流式字发出去（否则会留成半截，下次被补记成「没说完」）
        if (!this.turnId) return
        const itemId = String(u.messageId ?? 'msg')
        const text = String(((u.content ?? {}) as Json).text ?? '')
        // 换了一段话：前一段算说完了
        for (const k of [...this.msgs.keys()]) if (k !== itemId) {
          this.emit({ t: 'say', itemId: k, text: this.msgs.get(k)! })
          this.msgs.delete(k)
        }
        this.msgs.set(itemId, (this.msgs.get(itemId) ?? '') + text)
        this.emit({ t: 'delta', itemId, text })
        return
      }
      case 'tool_call': {
        this.flushSay()
        const id = String(u.toolCallId ?? '')
        this.tools.set(id, u)
        const input = (u.rawInput ?? {}) as Json
        const 种类: StepKind = stepKindOf(u)
        const 标题 = stepTitleOf(u, input)
        this.emit({ t: 'step-start', itemId: id, 种类, 标题 })
        return
      }
      case 'tool_call_update': {
        const id = String(u.toolCallId ?? '')
        const status = u.status
        if (u.rawInput && status !== 'completed' && status !== 'failed') {
          // 卡挂着时它把这条调用改了：卡上的已经不是它要做的了，作废
          for (const [key, req] of this.asks) {
            if ((req as { toolCallId?: string }).toolCallId === id) {
              try {
                this.write({ id: req.id, result: { outcome: { outcome: 'cancelled' } } })
              } catch {
                // 已经断了
              }
              this.asks.delete(key)
              this.emit({ t: 'ask-gone', key, 原因: '它改了要做的事，请看新的那张' })
            }
          }
          const known = this.tools.get(id)
          if (known) this.tools.set(id, { ...known, rawInput: u.rawInput })
        }
        if (status !== 'completed' && status !== 'failed') return
        const known = this.tools.get(id)
        const input = ((known?.rawInput ?? {}) as Json) ?? {}
        const 种类: StepKind = stepKindOf({ ...known, ...u, rawInput: input })
        const 标题 = stepTitleOf({ ...known, ...u, rawInput: input }, input)
        const parts = Array.isArray(u.content) ? (u.content as Json[]) : []
        const out = parts.map((c) => String(((c.content ?? {}) as Json).text ?? '')).join('\n')
        const result = status === 'completed' ? '做完了' : this.stopping ? '没跑完' : '没做成'
        this.emit({ t: 'step-end', itemId: id, 种类, 标题, 结果: result, 输出: redactOutput(out) })
        return
      }
      default:
        return
    }
  }
}
