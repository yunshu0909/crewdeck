import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { killDraft, reapDraft } from './lifecycle'
import { readProtocolLines } from '../lines'
import { version as crewdeckVersion } from '../../../package.json'
import { redactOutput } from '../conversation/redact'
import { appendAgyUsage } from '../usage/agy'
import { brainEnv } from './locate'
import type { BrainSetting } from '../employees/brain-settings'
import { composeText, inlineImages, type AttachFile } from './attach'
import { freshHandoff } from './types'
import type { AskAnswer, AskDetail, Brain, BrainEvent, BrainInfo, StartOptions, StepKind } from './types'
import type { WatchProcess } from '../tasks/processes'

// Antigravity 接头：起你电脑上官方的 `agy acp`（它自己的 ACP 入口），原样起、不中转、不改地址。
// 登录、额度都是 agy 自己管的：Crewdeck 不读它的登录文件，只看它在协议里报的（开会话报不报「要登录」、回执里的用量、`agy usage`）。
// 形状照 2026-12-06 真机 agy 1.5.25 的往来记录：确认请求号是字符串、话不带段落编号、改文件的卡用它给的 diff、每句回执带用量。

type Json = Record<string, unknown>
type Choice = { value?: string; name?: string }
type ConfigOption = { id?: string; currentValue?: string; options?: Choice[] }
type SessionState = { sessionId?: string; configOptions?: ConfigOption[]; _meta?: Json }

const CONFIG_TIMEOUT_MS = 10000
/** 回「结束」后等输出安静多久再收这一轮（最后一段话可能随后才到）。 */
const QUIET_MS = 150
const SETTLE_MAX_MS = 2000
const DIFF_MAX = 8000

/** 会让 agy 换认证方式、换计费项目或换服务地址的变量：只对 agy 去掉，另外三家的环境不动。 */
const AGY_DROP = [/^AGY_/, /^GOOGLE_GEMINI_/, /^GOOGLE_GENAI_/, /^GOOGLE_APPLICATION_CREDENTIALS$/, /^GOOGLE_CLOUD_PROJECT/, /^GOOGLE_CLOUD_LOCATION$/]

export function agyEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = brainEnv(env)
  for (const key of Object.keys(out)) if (AGY_DROP.some((re) => re.test(key))) delete out[key]
  return out
}

const text = (e: unknown) => String((e as Error)?.message ?? e)
/** 它说要登录（真机没登录时开会话报 Authentication required）。 */
const isAuthError = (e: unknown) => /authentication required|not logged in|login required|unauthenticated/i.test(text(e))
/** 它明确说这段会话不在了（真机原话）；别的错（断线、超时）不算，不能新开一段顶掉原会话。 */
const isLostSession = (e: unknown) => /failed to read session|session not found/i.test(text(e))
/** 像是额度、限流：去问一次 `agy usage` 拿刷新时间。 */
const looksLikeQuota = (e: unknown) => /resource[_ ]exhausted|quota|rate[ _-]?limit|too many requests|\b429\b/i.test(text(e))

const BEIJING = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

/** `agy usage` 一行里的 ISO 时间（带时区）换成「YYYY-MM-DD HH:MM 北京时间」；没有就原样。 */
export function beijingReset(line: string): string {
  return line.replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})/, (iso) => {
    const ms = Date.parse(iso)
    if (!Number.isFinite(ms)) return iso
    const p = Object.fromEntries(BEIJING.formatToParts(new Date(ms)).map((x) => [x.type, x.value]))
    return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute} 北京时间`
  })
}

export interface AgyOptions {
  /** Crewdeck 给 agy 逐句记用量的目录（在 Crewdeck 自己的状态目录里）。 */
  usage: string
  /** 员工自己的文件夹（说明、方法、记忆、派活稿都在这里）：用官方的 --add-dir 加进它的工作区，读这些不用每次弹卡。 */
  dirs?: string[]
  draftOnly?: boolean
  /** agy 新会话自带的模型、等级记在这里（Crewdeck 状态目录）：重开后只接旧会话、没开新会话时，「照它自己的设置」也设得回去。 */
  defaultsFile?: string
  /** 开会话、接会话最多等多久（毫秒，测试用；不写是 60 秒）。 */
  sessionWaitMs?: number
}

/** 开会话、接会话最多等多久：它卡着不回，就照实报错，不让换大脑、发话一直挂着。 */
const SESSION_TIMEOUT_MS = 60000

let instanceSeq = 0

export class AgyBrain implements Brain {
  readonly id = 'agy' as const
  private proc?: ChildProcessWithoutNullStreams
  private seq = 0
  private calls = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void }>()
  private listeners: Array<(e: BrainEvent) => void> = []
  private asks = new Map<string, { id: number | string; options: Json[]; see: boolean; toolCallId: string; input: string }>()
  private tools = new Map<string, Json>() // 先报的工具调用：toolCallId → 它的样子
  /** 卡被你拒绝、或停下时作废的那几步：它随后报失败，其实是没做（和 Codex 的说法一样）。 */
  private refused = new Set<string>()
  private msgs = new Map<string, string>() // 这一轮还没说完的话：段落 → 字
  /** 它的话不带段落编号：每遇到一个步骤算新的一段。 */
  private seg = 0
  private sessionId?: string
  private prefix?: string // 新会话第一句前面要带的员工说明（和交接）
  private turnId?: string
  private turnSeq = 0
  private inst = ++instanceSeq
  private closed = false
  private exited = false
  private infoCache?: BrainInfo
  private cwd = ''
  private resuming = false
  /** 这一句它回过东西没有。 */
  private heard = false
  private lastUpdate = 0
  /** 你按了停下：这一轮里工具随后报的失败其实是没跑完。 */
  private stopping = false
  private canImage = false
  private models: Choice[] = []
  private efforts: Choice[] = []
  private actualModel?: string
  private actualEffort?: string
  /** agy 新会话自带的模型、等级：面板选「照它自己的设置」时设回这一对。 */
  private defaults?: { model?: string; effort?: string }
  private tier?: string
  private probeSessionId?: string
  private probeCwd?: string
  private probeResume?: string
  private probePromise?: Promise<void>
  /** 这个进程开过新会话（或专门问过），记着的默认是它现在的。 */
  private defaultsFresh = false
  /** 打开面板时正在重新问列表：这一句的设置等它问完再设。 */
  private refreshing?: Promise<void>
  /** 上一次设值超时或没回完整：下一句不许凭旧值跳过设置。 */
  private settingsUncertain = false

  constructor(
    private program: string,
    private env: NodeJS.ProcessEnv,
    private opts: AgyOptions,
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
    if (!this.proc || this.closed) throw new Error('Antigravity 没在运行')
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n')
  }

  private call<T = Json>(method: string, params: unknown, timeout = 0, late = 'Antigravity 设置等待超时，请重试'): Promise<T> {
    const id = ++this.seq
    return new Promise<T>((ok, fail) => {
      const timer = timeout ? setTimeout(() => {
        this.calls.delete(id)
        fail(new Error(late))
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

  async open(): Promise<BrainInfo> {
    if (this.infoCache && this.proc) return this.infoCache
    // 和另外三家一样权限全开：主对话、后台帮手都带官方的全开参数，要不要停下问由员工按说明自己判断
    const args = this.opts.draftOnly ? ['acp'] : ['acp', ...(this.opts.dirs ?? []).flatMap((d) => ['--add-dir', d]), '--dangerously-skip-permissions']
    this.proc = spawn(this.program, args, { env: agyEnv(this.env), detached: !!this.watchProcess || this.opts.draftOnly, stdio: ['pipe', 'pipe', 'pipe'] })
    if (this.opts.draftOnly) {
      reapDraft(this.proc)
      this.emit({ t: 'process' })
    }
    this.watchProcess?.(this.proc.pid, true)
    this.proc.stderr.on('data', () => undefined)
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
    let version = '不知道'
    let 登录 = '还没查（开会话时就知道）'
    try {
      const init = await this.call<Json>('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'crewdeck', title: 'Crewdeck', version: crewdeckVersion }
      })
      const caps = (init.agentCapabilities ?? {}) as Json
      this.canImage = ((caps.promptCapabilities ?? {}) as Json).image === true
      const agent = (init.agentInfo ?? {}) as Json
      if (typeof agent.version === 'string' && agent.version) version = agent.version
    } catch (err) {
      if (!isAuthError(err)) throw err
      登录 = '没登录'
    }
    // 登录不另开会话来查（agy 连没说过话的空会话也存一份）：选中员工时探的那条会话、或第一句开的会话会认出来
    this.infoCache = { 脑: 'agy', 程序: this.program, 版本: version, 登录, 计费: '账号额度', 目录已加载: false }
    return this.infoCache
  }

  /** 开会话成功＝登录着：记下这次报的额度档名（没报就不写）。 */
  private loggedIn(state: SessionState): void {
    const tier = (((state._meta?.antigravity ?? {}) as Json).tier ?? {}) as Json
    this.tier = typeof tier.name === 'string' && tier.name.trim() ? tier.name.trim() : undefined
    if (!this.infoCache) return
    this.infoCache = { ...this.infoCache, 登录: this.tier ? `Google 账号（${this.tier}）` : 'Google 账号', 额度档: this.tier }
  }

  private notLoggedIn(): void {
    if (!this.infoCache) return
    this.infoCache = { ...this.infoCache, 登录: '没登录', 额度档: undefined }
    this.emit({ t: 'info', info: this.infoCache })
  }

  /** 不发话先开（或接回）这一段会话：认出登录没有、拿到模型和思考等级列表。这条会话就是第一句用的那条。 */
  probe(cwd: string, resume?: string): Promise<void> {
    if (this.sessionId || (this.probeSessionId && this.probeCwd === cwd) || (resume !== undefined && this.probeResume === resume)) return Promise.resolve()
    if (this.probePromise) return this.probePromise
    this.probePromise = (async () => {
      try {
        if (!this.proc) await this.open()
        if (resume) {
          try {
            const r = await this.call<SessionState>('session/resume', { sessionId: resume, cwd, mcpServers: [] }, this.opts.sessionWaitMs ?? SESSION_TIMEOUT_MS, 'Antigravity 接会话一直没回话，请稍后再试')
            // 探的时候真正的会话已经起来了：这份回执不能盖掉它
            if (this.sessionId) return
            this.probeResume = resume
            this.loggedIn(r)
            this.applyConfig(r.configOptions)
            return
          } catch (err) {
            if (isAuthError(err)) return this.notLoggedIn()
            // 只有它明确说这段会话不在了才开新的拿列表；断线、超时这类不新开（不留下用不上的空会话），发话时再接
            if (!isLostSession(err)) throw err
          }
        }
        const created = await this.call<SessionState>('session/new', { cwd, mcpServers: [] }, this.opts.sessionWaitMs ?? SESSION_TIMEOUT_MS, 'Antigravity 开会话一直没回话，请稍后再试')
        if (this.sessionId) return
        this.probeSessionId = created.sessionId
        this.probeCwd = cwd
        this.loggedIn(created)
        this.noteDefaults(created.configOptions)
        this.applyConfig(created.configOptions)
      } catch (err) {
        if (isAuthError(err)) this.notLoggedIn()
        else throw err
      } finally {
        this.probePromise = undefined
      }
    })()
    return this.probePromise
  }

  async start(o: StartOptions): Promise<{ sessionId: string; resumed: boolean }> {
    if (this.probePromise) await this.probePromise.catch(() => undefined)
    if (!this.proc) await this.open()
    this.cwd = o.cwd
    const withNote = (note?: string) => (note ? `${o.instructions}\n\n${note}` : o.instructions)
    if (o.resume && this.probeResume === o.resume) {
      // 选中员工时已经接回来过：直接用；接上的也带一遍最新说明和还没交到的交接
      this.sessionId = o.resume
      this.prefix = withNote(o.handoffPending)
      this.probeResume = undefined
      return { sessionId: o.resume, resumed: true }
    }
    if (o.resume) {
      this.resuming = true
      try {
        const state = await this.call<SessionState>('session/resume', { sessionId: o.resume, cwd: o.cwd, mcpServers: [] }, this.opts.sessionWaitMs ?? SESSION_TIMEOUT_MS, 'Antigravity 接会话一直没回话，请稍后再试')
        this.sessionId = o.resume
        this.prefix = withNote(o.handoffPending)
        this.loggedIn(state)
        this.applyConfig(state.configOptions)
        return { sessionId: o.resume, resumed: true }
      } catch (err) {
        if (isAuthError(err)) this.notLoggedIn()
        // 只有它明确说这段会话不在了才新开；断线、超时这类照实报错，原会话号留着下次再接
        if (!isLostSession(err)) throw err
      } finally {
        this.resuming = false
      }
    }
    if (o.requireResume) throw new Error('原来的会话接不上了')
    const prefix = withNote(await freshHandoff(o)) // 它没有会话级说明参数：放在第一句前面
    if (this.probeSessionId && this.probeCwd === o.cwd) {
      this.sessionId = this.probeSessionId
      this.probeSessionId = undefined
      this.probeCwd = undefined
      this.prefix = prefix
      return { sessionId: this.sessionId, resumed: false }
    }
    let r: SessionState
    try {
      r = await this.call<SessionState>('session/new', { cwd: o.cwd, mcpServers: [] }, this.opts.sessionWaitMs ?? SESSION_TIMEOUT_MS, 'Antigravity 开会话一直没回话，请稍后再试')
    } catch (err) {
      if (isAuthError(err)) this.notLoggedIn()
      throw err
    }
    this.sessionId = String(r.sessionId)
    this.prefix = prefix
    this.loggedIn(r)
    this.noteDefaults(r.configOptions)
    this.applyConfig(r.configOptions)
    return { sessionId: this.sessionId, resumed: false }
  }

  /** 新会话自带的模型和等级：之后「照它自己的设置」就设回这一对。记进状态目录，重开后只接旧会话也知道。
   *  临时会话问默认时它可能报回一份更新的目录：同一份回执里的模型列表也收下，后面才能用它确认新默认、在原会话里切过去。 */
  private noteDefaults(options?: ConfigOption[]): void {
    if (!Array.isArray(options)) return
    const clean = (list?: Choice[]) => (Array.isArray(list) ? list : []).filter((x) => typeof x?.value === 'string' && x.value)
    const models = clean(options.find((x) => x.id === 'model')?.options)
    if (models.length) this.models = models
    const efforts = clean(options.find((x) => x.id === 'thought_level')?.options)
    if (efforts.length) this.efforts = efforts
    const model = options.find((x) => x.id === 'model')?.currentValue
    const effort = options.find((x) => x.id === 'thought_level')?.currentValue
    if (!model && !effort) return
    this.defaults = { model, effort }
    this.defaultsFresh = true
    if (!this.opts.defaultsFile) return
    try {
      fs.mkdirSync(path.dirname(this.opts.defaultsFile), { recursive: true })
      const tmp = `${this.opts.defaultsFile}.${process.pid}.${Date.now()}.tmp`
      fs.writeFileSync(tmp, JSON.stringify({ 模型: model, 思考: effort }) + '\n', { flag: 'wx' })
      fs.renameSync(tmp, this.opts.defaultsFile)
    } catch {
      // 记不下只是重开后清空选择时设不回默认
    }
  }

  /** 这个进程还没开过新会话：读上次记下的 agy 默认值（坏文件、链接都当没有）。 */
  private savedDefaults(): { model?: string; effort?: string } | undefined {
    if (this.defaults || !this.opts.defaultsFile) return this.defaults
    try {
      if (!fs.lstatSync(this.opts.defaultsFile).isFile()) return undefined
      const o = JSON.parse(fs.readFileSync(this.opts.defaultsFile, 'utf8')) as Record<string, unknown>
      const ok = (v: unknown) => (typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(v) ? v : undefined)
      const saved = { model: ok(o.模型), effort: ok(o.思考) }
      if (saved.model || saved.effort) this.defaults = saved
    } catch {
      // 没记过
    }
    return this.defaults
  }

  /** 能用的默认值：记下的默认模型 agy 还列着才算数；它已经不列了（下架了），就当不知道默认——面板照它这会儿实际在用的显示，清空选择时不去动模型和等级。 */
  private knownDefaults(): { model?: string; effort?: string } | undefined {
    const d = this.defaults
    if (!d) return undefined
    if (d.model && !this.models.some((m) => m.value === d.model)) return undefined
    return d
  }

  /** 收下它报的设置（模型、思考等级），推给面板；返回这次回执里有没有可用的模型这一项。 */
  private applyConfig(options?: ConfigOption[]): boolean {
    if (!Array.isArray(options)) return false
    const model = options.find((x) => x.id === 'model')
    if (!model) return false
    const clean = (list?: Choice[]) => (Array.isArray(list) ? list : []).filter((x) => typeof x?.value === 'string' && x.value)
    const thought = options.find((x) => x.id === 'thought_level')
    this.models = clean(model.options)
    this.efforts = clean(thought?.options)
    this.actualModel = model.currentValue
    this.actualEffort = thought?.currentValue
    if (!this.infoCache) return true
    const efforts = this.efforts.map((x) => x.value!)
    const known = this.knownDefaults()
    this.infoCache = {
      ...this.infoCache,
      目录已加载: true,
      模型: this.actualModel,
      思考: this.actualEffort,
      默认模型: known?.model,
      // 列表全是 agy 报的（不写死）：它出了新模型这里就跟着有；等级只知道当前这个模型的
      可选模型: this.models.map((m) => ({
        id: m.value!,
        名字: (m.name ?? '').trim() || m.value!,
        思考: efforts,
        确认: m.value === this.actualModel,
        ...(m.value === known?.model ? { 默认: true } : {})
      }))
    }
    this.emit({ t: 'info', info: this.infoCache })
    return true
  }

  async setTurnSettings(pick: BrainSetting, stopped: () => boolean): Promise<void> {
    if (this.refreshing) await this.refreshing
    if (!this.sessionId) return
    const update = async (configId: string, value: string) => {
      try {
        const state = await this.call<SessionState>('session/set_config_option', { sessionId: this.sessionId, configId, value }, CONFIG_TIMEOUT_MS)
        if (!this.applyConfig(state.configOptions)) throw new Error('Antigravity 没有返回当前的设置，请重试')
      } catch (e) {
        this.settingsUncertain = true
        throw e
      }
    }
    this.savedDefaults()
    try {
      // 权限由起程序时的官方全开参数给足；模式不再强制成 default（先问再做），agy 自己报什么就留什么
      if (!this.models.length) {
        if (pick.模型 || pick.思考) throw new Error('Antigravity 没有报可用的模型，请在大脑面板清空选择后重试')
        return
      }
      const gone: { 模型?: string; 思考?: string } = {}
      // 选的模型不在它这次报的列表里（下架了）：这一句用它自己的默认，说一声
      const picked = pick.模型 && this.models.some((m) => m.value === pick.模型) ? pick.模型 : undefined
      if (pick.模型 && !picked) gone.模型 = pick.模型
      // 要用它的默认（没选、或选的下架了）：这个进程还没开过新会话、或记着的默认已经不在这次报的目录里，
      // 先开一段临时会话问它现在的默认（问完关掉）——它换了默认、或记着的默认下架了都跟得上；
      // 不拿记着的旧默认、也不接着用这段对话上一句的模型
      if (!picked && (!this.defaultsFresh || !this.knownDefaults())) {
        await this.learnDefault()
        if (stopped()) return
      }
      const known = this.knownDefaults()
      const actualListed = !!this.actualModel && this.models.some((m) => m.value === this.actualModel)
      // 问不到它的默认：选的下架了时用这段对话正在用的（还在列表里的话），不然用列表第一个
      const current = actualListed ? this.actualModel : this.models[0]?.value
      const model = picked ?? known?.model ?? (gone.模型 ? current : undefined)
      if (model && (this.settingsUncertain || this.actualModel !== model)) await update('model', model)
      if (stopped()) return
      if (model && this.actualModel !== model) throw new Error('Antigravity 未确认已切换模型，请重试')
      // 这个模型的等级里没有选的那一档：照它的默认等级，说一声
      if (pick.思考 && !this.efforts.some((x) => x.value === pick.思考)) gone.思考 = pick.思考
      const backTo = known?.effort && this.efforts.some((x) => x.value === known.effort) ? known.effort : undefined
      const effort = (gone.思考 ? undefined : pick.思考) ?? backTo
      if (effort && (this.settingsUncertain || this.actualEffort !== effort)) {
        await update('thought_level', effort)
        if (!stopped() && this.actualEffort !== effort) throw new Error('Antigravity 未确认已切换思考等级，请重试')
      }
      this.settingsUncertain = false
      if (gone.模型 || gone.思考) this.emit({ t: 'delisted', ...gone })
    } catch (e) {
      if (!stopped()) throw e
    }
  }

  /** 开一段临时会话，记下它现在的默认模型和等级，马上关掉（只在记着的默认和正在用的都下架时用）。 */
  private async learnDefault(): Promise<void> {
    try {
      const r = await this.call<SessionState>('session/new', { cwd: this.cwd, mcpServers: [] }, this.opts.sessionWaitMs ?? SESSION_TIMEOUT_MS, 'Antigravity 开会话一直没回话，请稍后再试')
      this.noteDefaults(r.configOptions)
      void this.call('session/close', { sessionId: String(r.sessionId) }, CONFIG_TIMEOUT_MS).catch(() => undefined)
    } catch {
      // 问不到：用列表里还在的
    }
  }

  /** 打开大脑面板时重新问一次列表：在已有的会话上把思考等级设成它现在的值（不改任何东西），读回执里的列表；不另开会话。 */
  refreshModels(): Promise<void> {
    if (this.refreshing) return this.refreshing
    const sessionId = this.sessionId ?? this.probeSessionId ?? this.probeResume
    if (!this.proc || !sessionId) return Promise.resolve()
    const [configId, value] = this.actualEffort ? ['thought_level', this.actualEffort] : this.actualModel ? ['model', this.actualModel] : []
    if (!configId || !value) return Promise.resolve()
    this.refreshing = this.call<SessionState>('session/set_config_option', { sessionId, configId, value }, CONFIG_TIMEOUT_MS)
      .then((state) => { if (!this.closed && (this.sessionId ?? this.probeSessionId ?? this.probeResume) === sessionId) this.applyConfig(state.configOptions) }, () => {
        // 设回原值被拒（多半是正在用的那一项下架了）：下一句先重设模型拿到新列表，再判下架
        this.settingsUncertain = true
      })
      .finally(() => { this.refreshing = undefined })
    return this.refreshing
  }

  async send(said: string, files?: AttachFile[]): Promise<{ turnId: string }> {
    if (!this.sessionId) throw new Error('还没开会话')
    const turnId = `agy-${this.inst}-${++this.turnSeq}`
    this.turnId = turnId
    this.stopping = false
    this.seg = 0
    const prefix = this.prefix
    const body0 = composeText(said, files)
    const body = prefix ? `${prefix}\n\n---\n\n${body0}` : body0
    const pics = this.canImage ? inlineImages(files) : []
    this.prefix = undefined
    this.heard = false
    const sessionId = this.sessionId
    const model = this.actualModel
    // 这一句自己的记账编号：每次发送新生成，换进程、接会话都不会撞
    const mark = crypto.randomUUID()
    this.emit({ t: 'turn-start', turnId })
    this.call<{ stopReason?: string; usage?: Json }>('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: body }, ...pics.map((p) => ({ type: 'image', data: p.data, mimeType: p.mime }))]
    }).then(
      (r) => {
        this.recordUsage(mark, sessionId, model, r.usage)
        void this.settled().then(() => {
          // 一个字正文、一个步骤都没回：说明（含交接）没到它手里，下一句重新带上
          if (!this.heard && prefix && this.prefix === undefined) this.prefix = prefix
          this.endTurn(turnId, r.stopReason === 'cancelled' ? '被打断' : r.stopReason === 'end_turn' || !r.stopReason ? '完成' : '失败', r.stopReason)
        })
      },
      (err: Error) => {
        if (!this.heard && prefix && this.prefix === undefined) this.prefix = prefix
        if (isAuthError(err)) this.notLoggedIn()
        // 像额度用完：问一次它自己的 `agy usage`，把刷新时间那一行附在后面（带话那层据此说几号几点刷新）
        const extra = looksLikeQuota(err) ? this.usageLine() : Promise.resolve('')
        void extra.then((line) => this.endTurn(turnId, '失败', line ? `${err.message}（agy usage：${line}）` : err.message))
      }
    )
    return { turnId }
  }

  /** 每句回执里的用量逐行记进 Crewdeck 自己的用量文件；记不下只影响统计。 */
  private recordUsage(mark: string, sessionId: string, model: string | undefined, usage?: Json): void {
    if (!usage || typeof usage !== 'object') return
    try {
      appendAgyUsage(this.opts.usage, { 编号: mark, 会话: sessionId, 时间: new Date().toISOString(), 模型: model ?? '未知模型', 用量: usage })
    } catch {
      // 用量记不下不挡这一轮
    }
  }

  /** 跑一次官方的 `agy usage`（不花额度），挑剩得最少的那一行（带百分比和刷新时间）。拿不到返回空字。
   *  真机不在终端里跑时它用制表符分隔、刷新时间是 UTC（2026-12-13T08:29:06Z）；在终端里是「2026-12-13 16:29 CST」。统一写成北京时间。 */
  private usageLine(): Promise<string> {
    return new Promise((resolve) => {
      execFile(this.program, ['usage'], { env: agyEnv(this.env), timeout: 30000, maxBuffer: 1024 * 1024 }, (_err, out) => {
        const lines = String(out ?? '')
          .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
          .split(/[\r\n]+/)
          .map((l) => beijingReset(l.replace(/\t+/g, '  ').trim()))
          .filter((l) => /\d{1,3}%\s+\d{4}-\d{2}-\d{2} \d{1,2}:\d{2}/.test(l))
        const left = (l: string) => Number(/(\d{1,3})%/.exec(l)?.[1] ?? 100)
        lines.sort((a, b) => left(a) - left(b))
        resolve((lines[0] ?? '').replace(/[（）]/g, ''))
      })
    })
  }

  /** 最后一条 session/update 之后安静 QUIET_MS 再算这一轮真结束（最多等 SETTLE_MAX_MS）。 */
  private settled(): Promise<void> {
    const start = Date.now()
    return new Promise((resolve) => {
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
    for (const [itemId, said] of this.msgs) this.emit({ t: 'say', itemId, text: said })
    this.msgs.clear()
  }

  private endTurn(turnId: string, 状态: '完成' | '被打断' | '失败', why?: string): void {
    if (this.turnId !== turnId) return
    // 正常结束：缓冲里的话算说完了；取消或失败：不当说完，由带话按「没说完」照实记下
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
      this.refused.add(req.toolCallId)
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
    const allow = allowWanted && req.see ? pick('allow_once') : undefined
    const chosen = allow ?? pick('reject_once')
    if (!allow) this.refused.add(req.toolCallId)
    this.write({ id: req.id, result: chosen ? { outcome: { outcome: 'selected', optionId: chosen.optionId } } : { outcome: { outcome: 'cancelled' } } })
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    try {
      if (this.opts.draftOnly) return killDraft(this.proc?.pid)
      this.proc?.stdin.end()
      this.proc?.kill('SIGTERM')
    } catch {
      // 已经退出了
    }
  }

  private onExit(code: number | null, err?: Error): void {
    if (this.exited) return
    this.exited = true
    const wasClosed = this.closed
    this.closed = true
    for (const c of this.calls.values()) c.fail(err ?? new Error('Antigravity 退出了'))
    this.calls.clear()
    for (const key of this.asks.keys()) this.emit({ t: 'ask-gone', key, 原因: 'Antigravity 退出了' })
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
      const c = this.calls.get(Number(id))
      if (!c) return
      this.calls.delete(Number(id))
      if (m.error) c.fail(new Error(String((m.error as Json).message ?? 'Antigravity 报错')))
      else c.ok(m.result ?? {})
      return
    }
    if (id !== undefined && method) return this.onRequest(id, method, (m.params ?? {}) as Json)
    if (method !== 'session/update' || this.resuming) return
    const params = (m.params ?? {}) as Json
    const u = params.update as Json | undefined
    const kind = u?.sessionUpdate
    if (kind === 'config_option_update' && params.sessionId === this.sessionId) this.applyConfig((u as SessionState).configOptions)
    const said = (((u?.content ?? {}) as Json).text as string | undefined) ?? ''
    // 它回过正文或步骤才算这一句到了它手里（只想了一下不算）
    if ((kind === 'agent_message_chunk' && said.trim()) || kind === 'tool_call' || kind === 'tool_call_update') this.heard = true
    this.onUpdate(u)
  }

  private onRequest(id: number | string, method: string, p: Json): void {
    if (method !== 'session/request_permission') {
      this.write({ id, error: { code: -32601, message: 'Crewdeck 不支持这个请求' } })
      return
    }
    const key = `${this.inst}:${String(id)}`
    const call = (p.toolCall ?? {}) as Json
    const toolCallId = String(call.toolCallId ?? '')
    const known = this.tools.get(toolCallId)
    const input = { ...((known?.rawInput as Json | undefined) ?? {}), ...((call.rawInput as Json | undefined) ?? {}) }
    const options = Array.isArray(p.options) ? (p.options as Json[]) : []
    const canAllow = options.some((o) => o.kind === 'allow_once')
    const kind = String(call.kind ?? known?.kind ?? '').toLowerCase()
    const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
    const command = str(input.CommandLine) ?? str(input.command)
    const diffs = (Array.isArray(call.content) ? (call.content as Json[]) : []).filter((c) => c.type === 'diff' && typeof c.path === 'string')
    const where = (Array.isArray(call.locations) ? (call.locations as Json[]) : []).map((l) => str(l.path)).filter((x): x is string => !!x)
    let ask: AskDetail
    let see = true
    if (kind === 'execute' && command) {
      // 命令在哪跑：它给了目录就用它的（相对的以会话目录为准），没给就是会话目录；能找到就按真实位置显示
      const dir = str(input.Cwd) ?? str(input.cwd)
      let at = dir ? path.resolve(this.cwd, dir) : this.cwd
      try {
        at = fs.realpathSync.native(at)
      } catch {
        // 还不存在：按算出来的写
      }
      ask = { 种类: '命令', 命令: command, 目录: at, 可允许: canAllow }
    } else if (kind === 'edit' && diffs.length) {
      ask = {
        种类: '改文件',
        文件: diffs.map((d) => {
          const after = typeof d.newText === 'string' ? d.newText : ''
          const before = typeof d.oldText === 'string' ? d.oldText : undefined
          const diff = before === undefined ? (after || '（写成空文件）') : `- ${before}\n+ ${after}`
          return {
            路径: String(d.path),
            改法: before === undefined ? '新建，或整个写成下面的内容（原来的会被覆盖）' : '替换（把上面一段换成下面一段）',
            差异: diff.slice(0, DIFF_MAX),
            ...(diff.length > DIFF_MAX ? { 差异截断: true } : {})
          }
        }),
        可允许: canAllow
      }
    } else if ((kind === 'read' || kind === 'search') && (where.length || str(input.Path) || str(input.AbsolutePath))) {
      // 读工作区外面的文件（真机：员工说明里叫它先读的方法文件）：写清读哪个，只读不改
      const files = where.length ? where : [str(input.Path) ?? str(input.AbsolutePath)!]
      ask = { 种类: '读文件', 文件: files.map((f) => ({ 路径: f, 改法: '只读，不改' })), 可允许: canAllow }
    } else if ((kind === 'delete' || kind === 'move') && where.length) {
      ask = { 种类: '改文件', 文件: where.map((f) => ({ 路径: f, 改法: kind === 'delete' ? '删掉这个文件' : '挪走这个文件' })), 可允许: canAllow }
    } else {
      see = false
      ask = { 种类: '看不清' }
    }
    if (ask.文件?.some((f) => f.差异截断)) {
      // 改动太长、卡上看不全：为安全起见只能拒绝
      ask.可允许 = false
      ask.理由 = '改动太长，卡上没法看全，为安全起见这张卡只能拒绝'
      see = false
    }
    this.asks.set(key, { id, options, see, toolCallId, input: JSON.stringify(call.rawInput ?? known?.rawInput ?? {}) })
    this.emit({ t: 'ask', key, ...(this.turnId ? { turnId: this.turnId } : {}), ask })
  }

  private stepKind(u: Json): StepKind {
    const kind = String(u.kind ?? '').toLowerCase()
    if (kind === 'execute') return '命令'
    if (kind === 'edit' || kind === 'delete' || kind === 'move') return '改文件'
    if (kind === 'read' || kind === 'search') return '读文件'
    return '其他'
  }

  private stepTitle(u: Json): string {
    const input = (u.rawInput ?? {}) as Json
    const loc = Array.isArray(u.locations) ? ((u.locations as Json[])[0]?.path as string | undefined) : undefined
    return String(input.CommandLine ?? input.command ?? loc ?? input.Path ?? u.title ?? u.name ?? '')
  }

  private onUpdate(u: Json | undefined): void {
    if (!u) return
    this.lastUpdate = Date.now()
    switch (u.sessionUpdate) {
      case 'agent_message_chunk': {
        // 这一轮已经收尾后才到的字不再当流式字发出去
        if (!this.turnId) return
        const itemId = typeof u.messageId === 'string' && u.messageId ? u.messageId : `${this.turnId}-${this.seg}`
        const said = String(((u.content ?? {}) as Json).text ?? '')
        for (const k of [...this.msgs.keys()]) if (k !== itemId) {
          this.emit({ t: 'say', itemId: k, text: this.msgs.get(k)! })
          this.msgs.delete(k)
        }
        this.msgs.set(itemId, (this.msgs.get(itemId) ?? '') + said)
        this.emit({ t: 'delta', itemId, text: said })
        return
      }
      case 'tool_call': {
        this.flushSay()
        this.seg += 1
        const id = String(u.toolCallId ?? '')
        this.tools.set(id, u)
        this.emit({ t: 'step-start', itemId: id, 种类: this.stepKind(u), 标题: this.stepTitle(u) })
        return
      }
      case 'tool_call_update': {
        const id = String(u.toolCallId ?? '')
        const status = u.status
        const known = this.tools.get(id)
        if (u.rawInput && status !== 'completed' && status !== 'failed') {
          // 卡挂着时它把这一步的参数改了：卡上的已经不是它要做的了，作废（参数一样的「在跑」是正常更新，不作废）
          const now = JSON.stringify(u.rawInput)
          for (const [key, req] of this.asks) {
            if (req.toolCallId !== id || req.input === now) continue
            try {
              this.write({ id: req.id, result: { outcome: { outcome: 'cancelled' } } })
            } catch {
              // 已经断了
            }
            this.asks.delete(key)
            this.emit({ t: 'ask-gone', key, 原因: '它改了要做的事，请看新的那张' })
          }
          if (known) this.tools.set(id, { ...known, rawInput: u.rawInput })
        }
        if (status !== 'completed' && status !== 'failed') return
        const merged = { ...known, ...u, rawInput: u.rawInput ?? known?.rawInput }
        const parts = Array.isArray(u.content) ? (u.content as Json[]) : []
        const out = parts
          .map((c) => (c.type === 'diff' ? `改了 ${String(c.path ?? '')}` : String(((c.content ?? {}) as Json).text ?? '')))
          .filter(Boolean)
          .join('\n')
        const result = status === 'completed' ? '做完了' : this.refused.has(id) ? '没做（你拒绝了或作废了）' : this.stopping ? '没跑完' : '没做成'
        this.emit({ t: 'step-end', itemId: id, 种类: this.stepKind(merged), 标题: this.stepTitle(merged), 结果: result, 输出: redactOutput(out) })
        return
      }
      default:
        return
    }
  }
}
