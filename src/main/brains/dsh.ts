import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { draftProbe, killDraft, reapDraft } from './lifecycle'
import { readProtocolLines } from '../lines'
import { version as crewdeckVersion } from '../../../package.json'
import { redactOutput } from '../conversation/redact'
import { brainEnv } from './locate'
import { DSH_DEFAULT_MODEL, DSH_OFFICIAL, type BrainSetting } from '../employees/brain-settings'
import { composeText, inlineImages, type AttachFile } from './attach'
import { freshHandoff } from './types'
import type { AskAnswer, AskDetail, Brain, BrainEvent, BrainInfo, DshJobChange, StartOptions, StepKind } from './types'
import type { WatchProcess } from '../tasks/processes'

// DeepSeek Harness 接头：起你电脑上的 `dsh --profile acp`（它官方的自动化入口，通用 ACP 协议）。
// 它的会话数据放 Crewdeck 自己的目录（不和你平时用的混）；钥匙它自己从它的凭据文件读，Crewdeck 只告诉它文件在哪、不打开。

type Json = Record<string, unknown>
type ConfigValue = { value?: string; name?: string; options?: ConfigValue[] }
type ConfigGroup = { group?: string; name?: string; options?: ConfigValue[] }
type ConfigOption = { id?: string; currentValue?: string; options?: Array<ConfigValue | ConfigGroup> }
type ConfigState = { configOptions?: ConfigOption[] }
const DSH_PROVIDER = DSH_OFFICIAL
const QIANFAN_PROVIDER = 'baiduqianfan'
// 模型、档位的值原样交回给它：只收字母数字和 . _ -（不写死有哪些，列表全用它报的）
const SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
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

function jobTarget(tool: Json | undefined): string | undefined {
  if (tool?.title !== 'job_output' && tool?.title !== 'job_kill') return
  const id = (tool.rawInput as Json | undefined)?.job_id
  if (typeof id === 'string') return id
}

/** ACP 没有后台进程字段，DSH 把转后台、进程结局放在对应工具输出的末行。 */
function jobChange(tool: Json | undefined, output: string): DshJobChange | undefined {
  const text = output.trimEnd()
  const last = text.slice(text.lastIndexOf('\n') + 1)
  const target = jobTarget(tool)
  if (target && /\[status: (?:completed|killed|failed)(?:, [^\]]*)?\]$/.test(last)) return { id: target, state: 'finished' }
  if (tool?.title !== 'bash' && tool?.title !== 'pwsh') return
  const promoted = /^\[still running after \d+ms; moved to background job ([\w-]+)\]$/.exec(last)
  const started = (tool.rawInput as Json | undefined)?.run_in_background === true
    ? /^started background job ([\w-]+)$/.exec(last)
    : undefined
  const id = promoted?.[1] ?? started?.[1]
  if (id) return { id, state: 'background' }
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

/** 内部模型键：官方的用裸 id（旧设置不用迁；以前存成「官方/型号」的读设置时已换成裸 id），别家把两段各自编码再用 / 隔开，含 / 或 : 也不会撞。 */
function modelKey(provider: string, model: string): string {
  return provider === DSH_PROVIDER && SAFE.test(model) ? model : `${encodeURIComponent(provider)}/${encodeURIComponent(model)}`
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
  /** 桌面版那层配置（只读底座，整层最后叠在它后面的是 Crewdeck 自己的覆盖层）。接头建好时文件可能还没有；
   *  每次读配置、起进程前现看它在不在，出现了就跟上，不用重开 Crewdeck。 */
  desktopPatch?: string
  draftOnly?: boolean
}

/** 它自己设置里的默认模型和思考等级（「agent-default-model」那一项）。 */
export type DshDefault = { provider: string; model: string; effort?: string }
/** 读默认的结果：读到了 / 确认没有这一项（官方兜底）/ 有这一项但读不懂或读不了（不能猜）。 */
type DshDefaultRead = { state: 'found'; value: DshDefault } | { state: 'none' } | { state: 'invalid' }

// 供应商、模型名都照它报的收；`@` 开头的模型 ID（有的供应商这样写）也要认，别把合法的第三方默认判成读不懂。
const DEFAULT_PART = /^[A-Za-z0-9@][A-Za-z0-9@._:/-]{0,127}$/

/** 从 `dsh --dump-config` 打出的整份配置里只取「默认模型」那一项（供应商、模型、思考等级）；别的一概不看、不留。 */
function readDefaultFromDump(dump: string): DshDefaultRead {
  const lines = dump.split('\n')
  const start = lines.findIndex((l) => l.trim() === '- id: agent-default-model')
  if (start < 0) return { state: 'none' }
  const found: Record<string, string> = {}
  for (const line of lines.slice(start + 1)) {
    if (/^- /.test(line) || /^#/.test(line)) break
    const m = /^\s+(provider|model|reasoningEffort):\s*(.+?)\s*$/.exec(line)
    if (m) found[m[1]!] = m[2]!.replace(/^(['"])(.*)\1$/, '$2')
  }
  const { provider, model, reasoningEffort } = found
  // 这一项在、但供应商或模型读不懂：不能当成「没设默认」去走官方按量
  if (!provider || !model || !DEFAULT_PART.test(provider) || !DEFAULT_PART.test(model)) return { state: 'invalid' }
  return { state: 'found', value: { provider, model, ...(reasoningEffort && SAFE.test(reasoningEffort) ? { effort: reasoningEffort } : {}) } }
}

/** 只认可用的默认；没有这一项或读不懂都返回 undefined（要区分这两种情况的调用者用 readDefaultFromDump）。 */
export function defaultFromDump(dump: string): DshDefault | undefined {
  const got = readDefaultFromDump(dump)
  return got.state === 'found' ? got.value : undefined
}

/** 覆盖层：凭据文件在哪、起步模型（它自己设置里的默认；读不到用官方 flash）、权限全开。不写钥匙。 */
export function dshPatch(credentials: string, start?: DshDefault, draftOnly = false): string {
  return [
    '# Crewdeck 生成：告诉 DeepSeek Harness 它自己的凭据文件在哪（Crewdeck 不读这个文件），起步模型用它自己设置里的默认',
    '- id: credentials', '  config:',
    `    path: ${JSON.stringify(credentials)}`,
    '    watch: false',
    '- id: acp', '  config:',
    `    provider: ${JSON.stringify(start?.provider ?? DSH_PROVIDER)}`,
    `    model: ${JSON.stringify(start?.model ?? DSH_DEFAULT_MODEL)}`,
    // 日报独立起草沿用默认权限，遇到工具请求就中止。
    ...(draftOnly ? [] : ['- id: permission', '  config:', '    defaultPreset: danger-full-access']),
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
  private prefix?: string
  private handoffRecipient?: string // 新会话第一句前面要带的员工说明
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
  /** 它自己设置里的默认模型和等级（读不到是 undefined）。 */
  private ownDefault?: DshDefault
  /** 上一次读它设置里的默认：读到了、确认没这一项（官方兜底）、还是读不懂/读不了；没读过是 undefined。 */
  private defaultRead?: 'found' | 'none' | 'fail'
  /** 上次读默认时桌面层文件的样子（不存在 / inode:size:mtime / 查不了）；发现你后来又改了就要重读。 */
  private desktopSeen?: string
  /** 正在读它默认配置的那个子进程（关接头时一起关）。 */
  private dumping?: ReturnType<typeof execFile>
  /** 打开面板时正在重新问目录：这一句的设置等它问完再设，免得被它设回的旧值盖掉。 */
  private refreshing?: Promise<void>

  constructor(
    private program: string,
    private env: NodeJS.ProcessEnv,
    private paths: DshPaths,
    /** 后台活：登记进程，强退重开后能回收 */
    private watchProcess?: WatchProcess
  ) {}

  get pid() { return (this.paths.draftOnly && this.dumping?.pid) || this.proc?.pid }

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

  /** 桌面版那层配置现在是什么样：确认不存在、确认在（带文件指纹）、还是查不了。
   *  只有 ENOENT 才算「没配过桌面版」；权限这类查不了不能当成没配，否则会漏掉 --patch、读到官方默认。 */
  private desktopLayer(): { state: 'missing' | 'present' | 'unknown'; stamp: string } {
    const file = this.paths.desktopPatch
    if (!file) return { state: 'missing', stamp: 'missing' }
    try {
      const st = fs.statSync(file)
      if (!st.isFile()) return { state: 'unknown', stamp: 'unknown' }
      return { state: 'present', stamp: `${st.ino}:${st.size}:${st.mtimeMs}` }
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === 'ENOENT'
        ? { state: 'missing', stamp: 'missing' }
        : { state: 'unknown', stamp: 'unknown' }
    }
  }

  /** 读一次它自己设置里的默认（`dsh --dump-config`，只取「默认模型」那一项；整份配置不记不存）。
   *  读之前和回执到达时各看一次桌面层文件：中途新建、删除、替换了就丢掉这次结果重读，
   *  免得把旧命令读到的官方默认记到刚写好的千帆配置名下。读不懂、读不了的都记成没读通，不猜。 */
  private async readOwnDefault(): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const before = this.desktopLayer()
      if (before.state === 'unknown') {
        this.defaultRead = 'fail'
        this.desktopSeen = before.stamp
        return
      }
      const desktop = before.state === 'present' ? this.paths.desktopPatch : undefined
      const args = ['--profile', 'acp', ...(desktop ? ['--patch', desktop] : []), '--dump-config']
      const run = this.paths.draftOnly ? draftProbe : execFile
      const env = { ...brainEnv(this.env), DSH_HOME: this.paths.home }
      const got = await new Promise<{ err?: Error; out: string }>((resolve) => {
        const child = run(this.program, args, { env, timeout: 15000, maxBuffer: 4 * 1024 * 1024 }, (err, out) => {
          if (this.dumping === child) this.dumping = undefined
          resolve({ err: err ?? undefined, out: String(out) })
        })
        this.dumping = child
        if (this.paths.draftOnly) this.emit({ t: 'process' })
      })
      if (this.closed && this.paths.draftOnly) return
      const after = this.desktopLayer()
      if (after.state === 'unknown') {
        this.defaultRead = 'fail'
        this.desktopSeen = after.stamp
        return
      }
      if (after.state !== before.state || after.stamp !== before.stamp) continue
      if (got.err) {
        this.defaultRead = 'fail'
        // 桌面层没了还读失败：别留着上一次从桌面层读到的默认（那会跟它现在的设置不一致）
        if (before.state === 'missing') this.ownDefault = undefined
      } else {
        const parsed = readDefaultFromDump(got.out)
        this.defaultRead = parsed.state === 'invalid' ? 'fail' : parsed.state
        this.ownDefault = parsed.state === 'found' ? parsed.value : undefined
      }
      this.desktopSeen = before.stamp
      return
    }
    // 连着两次读的中途桌面层都在变：这次结果不可信，按没读通处理（发话前会提示）
    this.defaultRead = 'fail'
    this.desktopSeen = this.desktopLayer().stamp
  }

  /** 这一句可能要用默认模型时，确认读到的默认就是现在的：桌面层文件变了或还没读通就重读；
   *  重读还不行、而桌面层文件确实在，就停发并提示——宁可这一句没发出去，也不猜着走官方按量扣钱。 */
  private async ensureDefaultFresh(pick: BrainSetting): Promise<void> {
    if (pick.模型) return
    const layer = this.desktopLayer()
    if (layer.state === 'unknown') throw new Error('读不到 DeepSeek 桌面版的配置文件，这一句先没发：请检查它的读取权限后再试')
    // 读失败过就每句都再试一次：临时故障过去后，不用打开面板也能直接恢复发送
    if (this.defaultRead === 'fail' || layer.stamp !== this.desktopSeen) await this.readOwnDefault()
    // 读失败一律停发：分不清是「没配桌面版」还是「配置读不了/读不懂」，后者可能正是一个第三方默认，不能猜着走官方按量
    if (this.defaultRead === 'fail') {
      throw new Error('读不到 DeepSeek 当前的默认模型，这一句先没发（免得误走官方按量计费）：请先检查桌面版的默认模型，或在大脑面板里手动选一个模型后再发')
    }
  }

  async open(): Promise<BrainInfo> {
    if (this.infoCache && this.proc) return this.infoCache
    fs.mkdirSync(this.paths.home, { recursive: true })
    // 起步模型写成它自己设置里的默认（老板 2026-12-06 选的：没手选模型的员工跟它的默认走）
    await this.readOwnDefault()
    // 读的这一会儿接头被关了：不再起它
    if (this.closed) throw new Error('DeepSeek Harness 没在运行')
    try {
      fs.writeFileSync(this.paths.patch, dshPatch(this.paths.credentials, this.ownDefault, this.paths.draftOnly))
    } catch {
      // 写不上照用原来那份覆盖层；每句发话前照样设成默认
    }
    const env = { ...brainEnv(this.env), DSH_HOME: this.paths.home }
    const desktop = this.desktopLayer().state === 'present' ? this.paths.desktopPatch : undefined
    const args = ['--profile', 'acp', ...(desktop ? ['--patch', desktop] : []), '--patch', this.paths.patch]
    this.proc = spawn(this.program, args, { env, detached: !!this.watchProcess || this.paths.draftOnly, stdio: ['pipe', 'pipe', 'pipe'] })
    if (this.paths.draftOnly) reapDraft(this.proc)
    if (this.paths.draftOnly) this.emit({ t: 'process' })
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
    const init = await this.call<{ agentCapabilities?: { promptCapabilities?: { image?: unknown } } }>('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'crewdeck', title: 'Crewdeck', version: crewdeckVersion }
    })
    this.canImage = init?.agentCapabilities?.promptCapabilities?.image === true
    this.emit({ t: 'wake', 步: 'wake', 好: true }) // #118 R1a：initialize 回来就勾叫醒（查版本不算）。钥匙只看凭据文件在不在，不打开
    const 登录 = fs.existsSync(this.paths.credentials) ? 'DeepSeek 钥匙（它自己存的）' : '没登录'
    // 列表全等它目录里报的（开会话、接会话时回来）；之前面板写「正在读」
    this.modelChoices = new Map()
    this.infoCache = {
      脑: 'dsh',
      程序: this.program,
      版本: this.paths.draftOnly ? '不知道' : await new Promise<string>(resolve => {
        execFile(this.program, ['--version'], { env: brainEnv(this.env), timeout: 10000 }, (err, out) => resolve(err ? '不知道' : String(out).trim()))
      }),
      登录,
      目录已加载: false,
      ...(this.defaultRead !== 'fail' ? { 默认模型: this.defaultKey() } : {}),
      计费: '按量扣钱',
      ...(登录 === '没登录' ? {} : { 可选模型: [] })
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
          return v && SAFE.test(v) ? [v] : []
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
    this.handoffRecipient = o.handoffRecipient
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
        if (o.confirmResume || o.prepareHandoffIfNew || o.requireResume) {
          const message = (err as Error).message.replace(/^Invalid params: /, '')
          // Crewdeck 的存档号只来自本地的 ACP 主会话，子代理不会写进这里。
          if (!/^session not found$/i.test(message) && message !== `session is not resumable: ${o.resume}`) throw err
        }
      } finally {
        this.resuming = false
      }
    }
    if (o.requireResume) throw new Error('原来的会话接不上了')
    const handoff = await freshHandoff(o)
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
        const name = (option.name ?? '').trim() || route.model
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
    this.efforts = (reasoning?.options ?? []).flatMap((x) => (x as ConfigValue).value && SAFE.test((x as ConfigValue).value!) ? [(x as ConfigValue).value!] : [])
    if (!this.infoCache) return true
    const 可选模型 = [...choices.values()].map((choice) => {
      // 不是当前模型时 DSH 没报它的等级：用之前专门问过的结果，没问过就先空着（官方的也一样问，不写死）
      const asked = this.effortCache.get(choice.key)
      const list = choice.key === this.actualKey ? this.efforts : asked ?? []
      const 档位: '有' | '无' | '没问到' | undefined = choice.key === this.actualKey
        ? list.length ? '有' : '无'
        : asked
          ? asked.length ? '有' : '无'
          : this.effortFailed.has(choice.key) ? '没问到' : undefined
      return {
        id: choice.key,
        名字: choice.name,
        组: choice.providerName,
        组id: choice.provider,
        ...(choice.key === this.defaultKey() ? { 默认: true } : {}),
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
      默认模型: this.defaultRead !== 'fail' ? this.defaultKey() : undefined,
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

  /** 它设置里的默认（重读到的）不在这个进程的目录里（比如你刚在桌面版加了新供应商并设成默认），没手选模型的这一句要重开它才走得到。
   *  打开面板那次重读还没完：先等它读完再判（不然这一句会照旧默认走）。
   *  这一句没手选、或手选已经不在目录里（要退到默认）：先把默认读到当下，再判要不要重开。 */
  async stale(pick: BrainSetting): Promise<boolean> {
    if (this.refreshing) await this.refreshing
    const picked = !!(pick.模型 && this.modelChoices?.has(pick.模型))
    if (!picked) await this.ensureDefaultFresh(pick.模型 ? {} : pick)
    if (!this.modelChoices?.size) return true
    if (!this.ownDefault) return false
    return !picked && !this.modelChoices.has(this.defaultKey())
  }

  /** 没选模型时用哪个：它自己设置里的默认；读不到时用官方 flash（以前的做法）。 */
  private defaultKey(): string {
    return this.ownDefault ? modelKey(this.ownDefault.provider, this.ownDefault.model) : DSH_DEFAULT_MODEL
  }

  /** 打开大脑面板时重新问一次目录：在已有的会话上把一项设成它现在的值（不改任何东西），读回执里的目录；不另开会话。 */
  refreshModels(): Promise<void> {
    if (this.refreshing) return this.refreshing
    const sessionId = this.sessionId ?? this.probeSessionId ?? this.probeResume
    if (!this.proc) return Promise.resolve()
    // 顺带重读它自己设置里的默认（你在 DeepSeek 桌面版改了默认，下一句就跟上）
    if (!sessionId || !this.modelChoices?.size) {
      this.refreshing = this.readOwnDefault().finally(() => { this.refreshing = undefined })
      return this.refreshing
    }
    // 问失败过、问过的档位也重新问（它可能加了、减了档位）
    this.effortFailed.clear()
    this.effortCache.clear()
    const current = this.actualKey ? this.modelChoices.get(this.actualKey) : undefined
    // 改模型会清掉等级覆盖，所以有等级时设等级（设回原值），没有等级才设模型
    const [configId, value] = this.actualEffort && this.efforts.includes(this.actualEffort)
      ? ['reasoning_effort', this.actualEffort]
      : current ? ['model', current.value] : []
    if (!configId || !value) return Promise.resolve()
    this.refreshing = this.readOwnDefault()
      .then(() => this.call<ConfigState>('session/set_config_option', { sessionId, configId, value }, CONFIG_TIMEOUT_MS))
      .then((state) => { if (!this.closed && (this.sessionId ?? this.probeSessionId ?? this.probeResume) === sessionId) this.applyConfigState(state) }, () => {
        // 设回原值被拒（多半是正在用的那一项下架了）：下一句先重设模型拿到新目录，再判下架
        this.settingsUncertain = true
      })
      .finally(() => { this.refreshing = undefined })
    return this.refreshing
  }

  async setTurnSettings(pick: BrainSetting, stopped: () => boolean): Promise<void> {
    if (this.refreshing) await this.refreshing
    // 这一句没手选：先把默认读到当下；手选的在下面判出下架、要退到默认时再读（见 gone.模型）
    await this.ensureDefaultFresh(pick)
    if (!this.modelChoices?.size) {
      if (pick.模型 || pick.思考) throw new Error('DeepSeek 没有返回可用的模型，请在大脑面板清空选择后重试')
      throw new Error('DeepSeek 还没拿到它当前的默认模型，这一句先没发：请打开大脑面板确认模型后再发')
    }
    const gone: { 模型?: string; 思考?: string } = {}
    // 选的模型不在它这次报的目录里（下架了）：这一句用它的默认，说一声；等级也一起退回默认（不知道默认模型支不支持）
    if (pick.模型 && !this.modelChoices.has(pick.模型)) gone.模型 = pick.模型
    if (gone.模型) await this.ensureDefaultFresh({})
    const want = this.defaultKey()
    // 这一句要用默认（没手选，或手选下架了）：默认模型必须确实在它这次报的目录里；确认不了就停发，
    // 不再退到这段会话当前在用的模型（那可能是另一个计费账户）。
    if ((!pick.模型 || gone.模型) && !this.modelChoices.has(want)) {
      throw new Error('DeepSeek 当前的默认模型不在它报的列表里，这一句先没发：请打开大脑面板重试，或手动选一个模型后再发')
    }
    const model = gone.模型 ? want : pick.模型 ?? want
    const choice = this.modelChoices.get(model)
    if (!choice) throw new Error('DeepSeek 没有返回可用的模型，请在大脑面板清空选择后重试')
    // 用的是它的默认模型、等级也没选：照它设置里的默认等级（它这个模型有这一档才设）
    const ownEffort = !pick.思考 && choice.key === want ? this.ownDefault?.effort : undefined
    let effortPick = pick.思考 ?? ownEffort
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
      const switched = this.settingsUncertain || this.actualKey !== choice.key || (!effortPick && (!this.lastPick || this.lastPick.思考))
      if (switched) await update('model', choice.value)
      if (stopped()) return
      if (this.actualKey !== choice.key) throw new Error('DeepSeek 未确认已切换模型，请重试')
      if (effortPick && !this.efforts.includes(effortPick)) {
        // 这个模型的档位里没有选的那一档（下架了）：照它的默认档位，说一声（它设置里的默认等级不说）
        if (effortPick !== ownEffort) gone.思考 = effortPick
        effortPick = undefined
        // 上一句设过等级（或不确定）：设一次模型把等级覆盖清掉，回到它的默认档位
        if (!switched && (!this.lastPick || this.lastPick.思考)) await update('model', choice.value)
        if (stopped()) return
      }
      if (effortPick && (this.settingsUncertain || this.actualEffort !== effortPick)) {
        await update('reasoning_effort', effortPick)
        if (!stopped() && this.actualEffort !== effortPick) throw new Error('DeepSeek 未确认已切换思考等级，请重试')
      }
      this.settingsUncertain = false
      this.lastPick = { ...(gone.模型 ? {} : pick.模型 ? { 模型: pick.模型 } : {}), ...(effortPick ? { 思考: effortPick } : {}) }
      if (gone.模型 || gone.思考) this.emit({ t: 'delisted', ...gone })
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
    const recipient = this.actualProvider === DSH_PROVIDER ? 'official' : this.actualKey
    if (this.prefix && this.handoffRecipient && recipient !== this.handoffRecipient) {
      // 它的实时默认或下架回退可能已换成另一家；旧说明和交接一起留在本机。
      this.prefix = undefined
      this.handoffRecipient = undefined
      this.emit({ t: 'handoff-skipped' })
    }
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
      if (this.paths.draftOnly) return killDraft(this.dumping?.pid, this.proc?.pid)
      this.dumping?.kill()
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
        const dshJobId = u.title === 'job_output' ? jobTarget(u) : undefined
        this.emit({ t: 'step-start', itemId: id, 种类, 标题, ...(dshJobId ? { dshJobId } : {}) })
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
        const dshJob = status === 'completed' ? jobChange(known, out) : undefined
        this.emit({ t: 'step-end', itemId: id, 种类, 标题, 结果: result, 输出: redactOutput(out), ...(dshJob ? { dshJob } : {}) })
        return
      }
      default:
        return
    }
  }
}
