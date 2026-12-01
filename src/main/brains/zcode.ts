import { execFile, execFileSync, spawn, type ChildProcessByStdio } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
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
import { SendRejected, type Brain, type BrainEvent, type BrainInfo, type SendReceipt, type StartOptions, type StepKind } from './types'
import type { WatchProcess } from '../tasks/processes'

const runFile = promisify(execFile)
const CHECK_SETTINGS = '请在终端检查 ZCode 的模型设置和登录'
const BAD_TURN = `ZCode 没能完成这一轮，${CHECK_SETTINGS}`
const UNCONFIRMED = 'ZCode 没有确认是否收到这句，请先核对工作结果再重试'
const SANDBOX = `(version 1)
(allow default)
(deny file-write*
  (subpath (param "ZCODE_HOME")) (subpath (param "DSH_HOME"))
  (subpath (param "REAL_ZCODE_HOME")) (subpath (param "REAL_DSH_HOME"))
  (literal (param "PROVIDER")) (literal (param "REAL_PROVIDER")) (literal (param "CREDENTIALS")))`

type Json = Record<string, unknown>
type Step = { 种类: StepKind; 标题: string }
type Child = ChildProcessByStdio<null, Readable, Readable>

const object = (v: unknown): Json => v && typeof v === 'object' ? v as Json : {}
const str = (v: unknown): string => typeof v === 'string' ? v : ''
const displayId = (v: unknown): string | undefined => {
  const s = str(v)
  return /^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,159}$/.test(s) && redact(s) === s ? s : undefined
}

/** 内部模型键：供应商和模型各自编码再拿 / 连起来（同 DSH 的做法），跨供应商同名模型不会撞。 */
export function zcodeModelKey(provider: string, model: string): string {
  return `${encodeURIComponent(provider)}/${encodeURIComponent(model)}`
}

/** 键里那段的模型名（给对话和交接要点看，不显示内部键）。 */
export function zcodeModelName(key: string): string {
  const i = key.indexOf('/')
  if (i <= 0) return key
  try {
    return decodeURIComponent(key.slice(i + 1))
  } catch {
    return key.slice(i + 1)
  }
}

const providerName = (id: string): string => id === 'baiduqianfan' ? '百度千帆' : id

type ProviderModel = { id: string; 名字: string; 组: string; 组id: string }

function providerRules(raw: unknown): Json[] {
  const rules = object(object(object(raw).config).providerConfigRules).providerRules
  return Array.isArray(rules) ? rules.map(object) : []
}

function personalModels(rule: Json): string[] {
  const ids = object(rule.config).personalModelIds
  return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : []
}

/** 这个模型在 ZCode 设置里被单独停用了吗（个人模型规则里的 enabled: false）。 */
function modelDisabled(raw: unknown, provider: string, model: string): boolean {
  const rules = object(object(object(raw).config).modelConfigRules)
  let disabled = false
  for (const key of ['providerModelRules', 'manualProviderModelRules']) {
    const list = rules[key]
    if (!Array.isArray(list)) continue
    for (const item of list) {
      const rule = object(item)
      if (str(rule.providerId) !== provider || str(rule.modelId) !== model) continue
      const enabled = object(rule.config).enabled
      if (typeof enabled === 'boolean') disabled = !enabled
    }
  }
  return disabled
}

/** 供应商的钥匙、地址被清空时 ZCode 不会用它，列出来、选了都会被跳过。 */
function providerUsable(rule: Json): boolean {
  const config = object(rule.config)
  const access = config.access
  if (access && typeof access === 'object') {
    const a = object(access)
    const type = str(a.type)
    if (type === 'api-key' || type === 'zhipu-coding-plan-api-key') {
      if (!str(a.apiKey).trim()) return false
    } else if (type === 'zhipu-account' && a.entitled === false) return false
  }
  const api = config.api
  if (api && typeof api === 'object' && 'baseUrl' in object(api) && !str(object(api).baseUrl).trim()) return false
  return true
}

/** 从 CLI 自己物化到 Crewdeck 状态目录的 builtin 配置里拿模板/供应商自带的模型。 */
function builtinModelIds(builtin: unknown, provider: string, templateId?: string): string[] {
  const rules = object(object(object(builtin).config).providerConfigRules)
  const pick = (list: unknown, idKey: 'templateId' | 'providerId', id: string) => {
    if (!Array.isArray(list)) return undefined
    const rule = list.map(object).find((x) => str(x[idKey]) === id)
    const ids = rule ? object(object(rule).config).builtinModelIds : undefined
    return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string' && !!x) : []
  }
  return (templateId ? pick(rules.templateRules, 'templateId', templateId) : undefined) ?? pick(rules.providerRules, 'providerId', provider) ?? []
}

/** 随 CLI 安装的 builtin 配置：程序是包装脚本时从里面找它引用的入口（和 CLI 自己找法一致）。 */
function bundledBuiltinFile(program: string): string | undefined {
  const near = (entry: string) => {
    const dir = path.dirname(realPath(entry))
    for (const file of [path.join(dir, 'provider', 'zcode-builtin.json'), path.resolve(dir, '../../../../../config/provider/zcode-builtin.json')])
      if (fs.existsSync(file)) return file
    return undefined
  }
  if (/\.(cjs|js)$/.test(program)) {
    const found = near(program)
    if (found) return found
  }
  try {
    const fd = fs.openSync(program, 'r')
    const buf = Buffer.alloc(16384)
    let n = 0
    try {
      n = fs.readSync(fd, buf, 0, buf.length, 0)
    } finally {
      fs.closeSync(fd)
    }
    for (const m of buf.subarray(0, n).toString('utf8').matchAll(/["']([^"'\n]+?\.(?:cjs|js))["']/g)) {
      const entry = m[1]!.replace(/^\$\{?HOME\}?/, os.homedir()).replace(/^~/, os.homedir())
      if (!path.isAbsolute(entry) || !fs.existsSync(entry)) continue
      const found = near(entry)
      if (found) return found
    }
  } catch {
    // 二进制或读不到：走状态目录里物化的那份
  }
  return undefined
}

/** 在状态目录里找 CLI 物化出来的 builtin 配置（第一层怎么变都在 provider/ 下面按版本分）。 */
function findBuiltinFile(root: string): string | undefined {
  const base = path.join(root, '.zcode', 'v2', 'runtime', 'provider')
  let found: { file: string; mtime: number } | undefined
  const walk = (dir: string, depth: number) => {
    if (depth > 5) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(file, depth + 1)
      else if (entry.isFile() && entry.name === 'zcode-builtin.json') {
        try {
          const mtime = fs.statSync(file).mtimeMs
          if (!found || mtime > found.mtime) found = { file, mtime }
        } catch {
          // 读不到这一份
        }
      }
    }
  }
  walk(base, 0)
  return found?.file
}

/** 只读用户 ZCode 配置里的模型名：按供应商分组，不读、不复制、不打印钥匙和其他字段。读不到就是空。 */
export function readProviderModels(file: string): ProviderModel[] {
  let raw: unknown
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return []
  }
  const out: ProviderModel[] = []
  const seen = new Set<string>()
  for (const rule of providerRules(raw)) {
    const providerId = displayId(rule.providerId)
    if (!providerId) continue
    // 在 ZCode 里隐藏或停用的供应商不列、也选不了
    if (rule.enabled === false || object(rule.config).visibility === 'hidden' || !providerUsable(rule)) continue
    for (const item of personalModels(rule)) {
      const model = displayId(item)
      if (!model || modelDisabled(raw, providerId, model)) continue
      const id = zcodeModelKey(providerId, model)
      if (seen.has(id)) continue
      seen.add(id)
      out.push({ id, 名字: model, 组: providerName(providerId), 组id: providerId })
    }
  }
  return out
}

const copyFile = (dataDir: string, employeeId: string) =>
  path.join(dataDir, '配置', `${createHash('sha256').update(employeeId).digest('hex').slice(0, 32)}.json`)

/** 用用户当前配置写这个员工的副本（只多改选中的模型排第一和默认选择），目录 700、文件 600，先写临时文件再改名。 */
function writeProviderCopy(dataDir: string, employeeId: string, config: unknown): string {
  const dir = path.join(dataDir, '配置')
  const fail = () => new Error('写不进 ZCode 的配置副本：请检查 Crewdeck 状态目录的权限后重试')
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.chmodSync(dir, 0o700)
  } catch {
    throw fail()
  }
  const file = copyFile(dataDir, employeeId)
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(config), { mode: 0o600, flag: 'wx' })
    fs.chmodSync(tmp, 0o600)
    fs.renameSync(tmp, file)
    return file
  } catch {
    try {
      fs.rmSync(tmp, { force: true })
    } catch {
      // 临时文件清不掉也不挡报错
    }
    throw fail()
  }
}

/** 员工删掉、或者清空选择回「照它自己的设置」时删掉副本；删不掉不挡发话。 */
export function forgetProviderCopy(dataDir: string, employeeId: string): void {
  try {
    fs.rmSync(copyFile(dataDir, employeeId), { force: true })
  } catch {
    // 清不掉不挡事
  }
}

/** 副本里这个模型自带的思考档位（有就写进默认选择，ZCode 才会真认这个模型）。 */
function reasoningLevelOf(config: Json, provider: string, model: string): string | undefined {
  const rules = object(config.modelConfigRules)
  for (const key of ['providerModelRules', 'manualProviderModelRules']) {
    const list = rules[key]
    if (!Array.isArray(list)) continue
    for (const raw of list) {
      const rule = object(raw)
      if (str(rule.providerId) !== provider || str(rule.modelId) !== model) continue
      const spec = object(object(object(rule.config).optionSpecs).reasoningLevel)
      const values = Array.isArray(spec.values) ? spec.values.filter((x): x is string => typeof x === 'string' && !!x) : []
      if (values.length) return values[values.length - 1]
    }
  }
  return undefined
}

function splitProviderKey(key: string): { provider: string; model: string } {
  const i = key.indexOf('/')
  if (i <= 0 || i === key.length - 1) throw new Error('这个 ZCode 模型键不对，请在大脑面板改选')
  try {
    const provider = decodeURIComponent(key.slice(0, i))
    const model = decodeURIComponent(key.slice(i + 1))
    if (!provider || !model) throw new Error('空')
    return { provider, model }
  } catch {
    throw new Error('这个 ZCode 模型键不对，请在大脑面板改选')
  }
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
  resolve: (v: SendReceipt) => void
  reject: (e: Error) => void
}

export class ZCodeBrain implements Brain {
  readonly id = 'zcode'
  private emit: (e: BrainEvent) => void = () => {}
  private info: BrainInfo
  private readonly env: NodeJS.ProcessEnv
  private readonly home: string
  private readonly actualHome: string
  /** 用户自己的 ZCode provider 配置：只读，永不写。 */
  private readonly realProvider: string
  private readonly credentials: string
  /** 这一句用的 provider 配置：没选模型就是用户那份，选了就是员工副本。 */
  private provider: string
  /** CLI 自己物化到状态目录的 builtin 配置（模板/供应商自带的模型在里面）。 */
  private builtin?: unknown
  private builtinTried = false
  private opts?: StartOptions
  private turn?: Turn

  constructor(private readonly program: string, env: NodeJS.ProcessEnv, private readonly data: string, private readonly 员工编号: string,
    /** 后台活：登记每轮的进程，强退重开后能回收 */
    private readonly watchProcess?: WatchProcess) {
    this.home = env.HOME || os.homedir()
    this.actualHome = os.userInfo().homedir
    this.realProvider = realPath(expandHome(env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE?.trim() || '~/.zcode/v2/provider_config.json', this.home))
    this.credentials = realPath(expandHome(env.ZCODE_CREDENTIALS_FILE?.trim() || '~/.zcode/v2/credentials.json', this.home))
    this.provider = this.realProvider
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
      ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: this.realProvider,
      ZCODE_CREDENTIALS_FILE: this.credentials
    })
    this.info = { 脑: this.id, 程序: program, 版本: '', 登录: '不知道', 计费: '不知道' }
  }

  /**
   * 沙盒只挡用户自己的 ZCode 配置、凭据和两个家目录。员工的配置副本是 Crewdeck 每句前重写的，
   * ZCode 读它时会整理并改名写回；挡了改名它会把读配置当失败、退成空配置，报「请先选模型」。
   */
  private sandbox(_provider: string): string[] {
    return ['-p', SANDBOX,
      '-D', `ZCODE_HOME=${path.join(this.home, '.zcode')}`,
      '-D', `DSH_HOME=${path.join(this.home, '.dsh')}`,
      '-D', `REAL_ZCODE_HOME=${path.join(this.actualHome, '.zcode')}`,
      '-D', `REAL_DSH_HOME=${path.join(this.actualHome, '.dsh')}`,
      '-D', `PROVIDER=${this.realProvider}`, '-D', `REAL_PROVIDER=${this.realProvider}`, '-D', `CREDENTIALS=${this.credentials}`, this.program]
  }

  get pid(): number | undefined { return this.turn?.child.pid }

  onEvent(cb: (e: BrainEvent) => void): void { this.emit = cb }

  async open(): Promise<BrainInfo> {
    try {
      const { stdout } = await runFile('/usr/bin/sandbox-exec', [...this.sandbox(this.realProvider), '--version'], { env: this.env, timeout: 10000, maxBuffer: 16384 })
      const version = versionOf(stdout)
      if (!version) throw new Error('缺版本')
      // 只读用户 ZCode 配置里的模型名；没有下拉就不挂这一项
      const 可选模型 = readProviderModels(this.realProvider)
      this.info = { ...this.info, 版本: version, ...(可选模型.length ? { 可选模型: 可选模型.map((m) => ({ ...m, 思考: [] })) } : {}) }
      return this.info
    } catch {
      throw new Error('ZCode 无法启动：请在终端检查 zcode --version')
    }
  }

  async start(opts: StartOptions): Promise<{ resumed: boolean }> {
    this.opts = opts
    this.provider = await this.providerFor(opts.模型)
    return { resumed: !!opts.resume }
  }

  /**
   * 跑一次本地的 /help（不花额度）：CLI 会把随包自带的 builtin 配置物化到我们自己的状态目录。
   * 有了它才知道模板/供应商自带的模型，排序时才能把选中的模型真正排到最前。
   */
  private async loadBuiltin(): Promise<unknown> {
    if (this.builtinTried) return this.builtin
    this.builtinTried = true
    // 先让 CLI 把这一版生效的 builtin 配置物化到我们自己状态目录（/help 不花额度）；
    // 在线更新过模板时，生效的那份比安装包里的新，排序要用生效的那份。
    try {
      fs.mkdirSync(this.data, { recursive: true })
      await runFile('/usr/bin/sandbox-exec', [...this.sandbox(this.realProvider), '--prompt=/help', '--cwd', this.data, '--mode', 'yolo', '--output-format', 'stream-json'], { env: this.env, timeout: 15000, maxBuffer: 65536 })
    } catch {
      // 跑不成还是可以用安装包里的那份
    }
    const file = findBuiltinFile(this.data) ?? bundledBuiltinFile(this.program)
    if (!file) return undefined
    try {
      this.builtin = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch {
      this.builtin = undefined
    }
    return this.builtin
  }

  /** 这一句用哪份 provider 配置：没选就是用户那份（并清掉旧副本）；选了就按用户当前配置写副本。 */
  private async providerFor(pick?: string): Promise<string> {
    if (!pick) {
      forgetProviderCopy(this.data, this.员工编号)
      return this.realProvider
    }
    const { provider, model } = splitProviderKey(pick)
    let raw: unknown
    try {
      raw = JSON.parse(fs.readFileSync(this.realProvider, 'utf8'))
    } catch {
      throw new Error('读不到 ZCode 的模型配置：请在终端检查 ZCode 的设置后重试')
    }
    const rule = providerRules(raw).find((r) => displayId(r.providerId) === provider)
    if (!rule || rule.enabled === false || object(rule.config).visibility === 'hidden' || !providerUsable(rule) || modelDisabled(raw, provider, model))
      throw new Error('这个 ZCode 模型现在用不了（在 ZCode 里被隐藏、停用，或者供应商的钥匙没填），请在大脑面板改选')
    const ids = personalModels(rule)
    if (!ids.includes(model)) throw new Error('ZCode 里没有这个模型了，请在大脑面板改选')
    // 只改这个员工的副本，其余字段原样；用户在 ZCode 里换了钥匙、加了模型，下一句也是最新的
    const config = object(rule.config)
    config.personalModelIds = [model, ...ids.filter((x) => x !== model)]
    // 只挪 personalModelIds 不够：ZCode 新会话会先看 modelOrder 和供应商顺序。
    // 模板新加的内置模型不在旧排序里时会排到最前面，所以把 builtin 自带的模型也一起排进来，选中的放第一。
    const oldOrder = Array.isArray(config.modelOrder) ? config.modelOrder.filter((x): x is string => typeof x === 'string') : []
    const builtin = await this.loadBuiltin()
    const inherited = builtinModelIds(builtin, provider, str(rule.templateId) || undefined)
    config.modelOrder = [...new Set([model, ...inherited, ...oldOrder, ...ids])]
    const outer = object(raw)
    outer.config = object(outer.config)
    const outerConfig = object(outer.config)
    const oldProviders = Array.isArray(outerConfig.providerOrder) ? outerConfig.providerOrder.filter((x): x is string => typeof x === 'string') : []
    outerConfig.providerOrder = [provider, ...oldProviders.filter((x) => x !== provider)]
    // 有这个模型的档位配置就一并给默认选择，否则 ZCode 会退回按顺序挑
    const level = reasoningLevelOf(outerConfig, provider, model)
    outerConfig.defaultModelSelection = { providerId: provider, modelId: model, ...(level ? { options: { reasoningLevel: level } } : {}) }
    return realPath(writeProviderCopy(this.data, this.员工编号, outer))
  }

  async send(text: string, files?: AttachFile[]): Promise<SendReceipt> {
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
    const child = spawn('/usr/bin/sandbox-exec', [...this.sandbox(this.provider), ...args], { cwd, env: { ...this.env, ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: this.provider }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    this.watchProcess?.(child.pid, true)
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
    const 供应商 = provider ? providerName(provider) : undefined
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
        turn.reject(new SendRejected('接不上上次的会话：下一句会新开一段，带上交接要点'))
        return
      }
      if (errors.includes('Select a model before sending a message')) {
        turn.reject(new SendRejected(`ZCode 还没选模型，${CHECK_SETTINGS}`))
        return
      }
    }
    if (!turn.id && (spawnError || (turn.stopped && !turn.mismatch))) {
      turn.reject(new SendRejected(turn.stopped ? '你停下了（还没发给大脑）' : 'ZCode 没启动，这句没有发出去'))
      return
    }
    const turnId = turn.id ?? turn.localId
    if (!turn.id) turn.resolve({ turnId, 送达未确认: true })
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
