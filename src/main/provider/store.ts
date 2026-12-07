// 第三方接入 · 本机存储。
// 状态目录放 Crewdeck 自己的状态目录下（<state>/模型接入/），不碰 CodePal 的目录：
//   models.json                  配置（不含 Key）
//   secrets/<供应商>.key         Key 原文（0600，只给主进程，不读回界面）
//   status/<供应商>__<模型>.json 最近一次测试结果
// 目录 0700、文件 0600、原子替换；readKey 只有主进程和测试调用。

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { MAX_OUTPUT_CAP, PRESETS, modelCapabilities, modelDefaults, type ProviderId, type ProviderPreset } from './presets'
import type { FailReason } from './classify'

const DIR_MODE = 0o700
const FILE_MODE = 0o600
const NAME_RE = /^[A-Za-z0-9._-]{1,64}$/

export interface ProviderModelEntry {
  id: string
  name: string
  /** 这一个模型实例；删掉后同名重加是新实例，旧结果不能落上来。 */
  uid: string
  effort: string | null
  contextTokens: number
  maxOutputTokens: number
  autoCompactWindow: number
}

export interface ProviderConfig {
  keySet?: boolean
  models: ProviderModelEntry[]
}

export interface ProviderConfigFile {
  schemaVersion: 1
  providers: Partial<Record<ProviderId, ProviderConfig>>
}

export interface TestStatus {
  ok: boolean
  reason: FailReason | null
  message: string | null
  at: string
  source: 'test'
  /** 这次测试实际连的端点。 */
  endpoint: string
  /** 发给 CLI 的原生模型名。 */
  modelName: string
  /** 测试开始时的模型实例。 */
  modelUid: string
  /** 测试开始时的 Key 版本。 */
  keyVersion: string
  /** 测试时的 Claude Code 版本。 */
  cliVersion: string
  runId?: string
}

function fail(code: string, message: string): Error {
  const err = new Error(message) as Error & { code?: string }
  err.code = code
  return err
}

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: DIR_MODE })
  const mode = fs.statSync(dir).mode & 0o777
  if (mode & 0o077) fs.chmodSync(dir, mode & DIR_MODE)
}

function writePrivate(file: string, text: string): void {
  ensureDir(path.dirname(file))
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  fs.writeFileSync(tmp, text, { mode: FILE_MODE, flag: 'wx' })
  try {
    fs.chmodSync(tmp, FILE_MODE)
    fs.renameSync(tmp, file)
  } catch (err) {
    fs.rmSync(tmp, { force: true })
    throw err
  }
}

export class ProviderStore {
  readonly home: string

  constructor(stateDir: string) {
    this.home = path.join(stateDir, '模型接入')
  }

  private configFile(): string {
    return path.join(this.home, 'models.json')
  }

  private secretFile(providerId: ProviderId): string {
    return path.join(this.home, 'secrets', `${providerId}.json`)
  }

  /** 旧版只存 Key 原文的文件；读到就用它的哈希当版本。 */
  private legacySecretFile(providerId: ProviderId): string {
    return path.join(this.home, 'secrets', `${providerId}.key`)
  }

  /** Key 和版本在同一个文件里一次原子写：换 Key 时不会出现「新 Key 配旧版本」的中间态。 */
  private readSecret(providerId: ProviderId): { key: string; version: string } | undefined {
    // 新文件存在就只认它；坏了返回空，不回落到旧 .key（否则换坏的新 Key 会悄悄用回旧 Key）。
    if (fs.existsSync(this.secretFile(providerId))) {
      try {
        const o = JSON.parse(fs.readFileSync(this.secretFile(providerId), 'utf8')) as { key?: unknown; version?: unknown }
        if (typeof o?.key === 'string' && o.key && typeof o?.version === 'string' && o.version) return { key: o.key, version: o.version }
      } catch {
        // 坏了
      }
      return undefined
    }
    try {
      const key = fs.readFileSync(this.legacySecretFile(providerId), 'utf8')
      if (key) return { key, version: crypto.createHash('sha256').update(key).digest('hex').slice(0, 16) }
    } catch {
      // 没有
    }
    return undefined
  }

  private statusDir(): string {
    return path.join(this.home, 'status')
  }

  private statusFile(providerId: ProviderId, modelId: string): string {
    return path.join(this.statusDir(), `${providerId}__${modelId}.json`)
  }

  readConfig(): ProviderConfigFile {
    let text: string
    try {
      text = fs.readFileSync(this.configFile(), 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { schemaVersion: 1, providers: {} }
      throw fail('read_failed', '模型配置文件读不出')
    }
    try {
      const cfg = JSON.parse(text) as ProviderConfigFile
      if (!cfg || typeof cfg !== 'object' || typeof cfg.providers !== 'object') throw new Error('shape')
      if (cfg.schemaVersion !== 1) throw new Error('shape')
      return cfg
    } catch {
      throw fail('read_failed', '模型配置文件无法解析')
    }
  }

  writeConfig(cfg: ProviderConfigFile): void {
    writePrivate(this.configFile(), JSON.stringify(cfg, null, 2) + '\n')
  }

  presetOf(providerId: unknown): ProviderPreset {
    if (typeof providerId !== 'string' || !Object.hasOwn(PRESETS, providerId)) throw fail('not_found', `不认识的供应商：${String(providerId)}`)
    return PRESETS[providerId as ProviderId]
  }

  validateKey(providerId: ProviderId, key: unknown): void {
    const preset = this.presetOf(providerId)
    if (typeof key !== 'string' || !key.trim() || /\p{Cc}/u.test(key)) throw fail('invalid_input', 'Key 格式不对')
    if (!key.startsWith(preset.keyPrefix) || key.length <= preset.keyPrefix.length) {
      throw fail('invalid_input', `${preset.name} 的 Key 以 ${preset.keyPrefix} 开头`)
    }
  }

  private makeModel(preset: ProviderPreset, name: string): ProviderModelEntry {
    return { id: name, name, uid: crypto.randomBytes(6).toString('hex'), ...modelDefaults(preset, name) }
  }

  /** 保存 Key；这家第一次存 Key 时自动加预设默认模型。 */
  setKey(providerId: ProviderId, key: string): void {
    this.validateKey(providerId, key)
    const preset = this.presetOf(providerId)
    const cfg = this.readConfig()
    writePrivate(this.secretFile(providerId), JSON.stringify({ key, version: crypto.randomBytes(8).toString('hex') }) + '\n')
    const prov = cfg.providers[providerId] ?? { models: [] }
    if (!prov.keySet && prov.models.length === 0) prov.models.push(this.makeModel(preset, preset.defaultModel))
    prov.keySet = true
    cfg.providers[providerId] = prov
    this.writeConfig(cfg)
    // 旧 Key 的测试结果一律作废：这家全部回待测，必须用新 Key 重测。
    for (const m of prov.models) fs.rmSync(this.statusFile(providerId, m.id), { force: true })
  }

  /** Key 版本的来源就是 Key 内容本身：先写 Key 再写配置、或者中间退出，都不会让旧结果匹配新 Key。 */
  keyVersionOf(providerId: ProviderId): string | undefined {
    return this.readSecret(providerId)?.version
  }

  keyState(providerId: ProviderId): { keySet: boolean; keyReadable: boolean } {
    const prov = this.readConfig().providers[providerId]
    const keySet = Boolean(prov?.keySet)
    return { keySet, keyReadable: keySet && !!this.readSecret(providerId)?.key }
  }

  /** 只给界面看 Key 后四位，不是 Key 本体。 */
  keyTail(providerId: ProviderId): string | undefined {
    const key = this.readKey(providerId)
    if (!key) return undefined
    const tail = key.replace(/[^A-Za-z0-9]/g, '').slice(-4)
    return tail || undefined
  }

  /** 读 Key 原文，只给主进程；读不到返回 null。 */
  readKey(providerId: ProviderId): string | null {
    return this.readSecret(providerId)?.key ?? null
  }

  private validateModelName(prov: ProviderConfig, name: unknown, selfId?: string): asserts name is string {
    if (typeof name !== 'string' || !NAME_RE.test(name)) throw fail('invalid_input', '只能用字母、数字和 . - _')
    if (Object.keys(PRESETS).some((id) => id.toLowerCase() === name.toLowerCase())) throw fail('invalid_input', '不能和供应商同名')
    const clash = prov.models.find((m) => m.id !== selfId && m.name.toLowerCase() === name.toLowerCase())
    if (clash) throw fail('duplicate', '已经有这个模型了')
  }

  private providerOf(cfg: ProviderConfigFile, providerId: ProviderId): ProviderConfig {
    this.presetOf(providerId)
    const prov = cfg.providers[providerId]
    if (!prov) throw fail('not_found', '这家还没填 Key')
    return prov
  }

  addModel(providerId: ProviderId, rawName: string): ProviderModelEntry {
    const cfg = this.readConfig()
    const prov = this.providerOf(cfg, providerId)
    const name = typeof rawName === 'string' ? rawName.trim() : rawName
    this.validateModelName(prov, name)
    const model = this.makeModel(this.presetOf(providerId), name)
    prov.models.push(model)
    this.writeConfig(cfg)
    return model
  }

  /** 改一个模型的默认思考档位；null 表示照预设默认。 */
  updateModel(providerId: ProviderId, modelId: string, effort: string | null): ProviderModelEntry {
    const cfg = this.readConfig()
    const prov = this.providerOf(cfg, providerId)
    const model = prov.models.find((m) => m.id === modelId)
    if (!model) throw fail('not_found', '没有这个模型')
    if (effort !== null && !this.presetOf(providerId).efforts.includes(effort)) throw fail('invalid_input', '这个档位这家不支持')
    model.effort = effort
    this.writeConfig(cfg)
    return model
  }

  removeModel(providerId: ProviderId, modelId: string): void {
    const cfg = this.readConfig()
    const prov = this.providerOf(cfg, providerId)
    const before = prov.models.length
    prov.models = prov.models.filter((m) => m.id !== modelId)
    if (prov.models.length === before) throw fail('not_found', '没有这个模型')
    this.writeConfig(cfg)
    fs.rmSync(this.statusFile(providerId, modelId), { force: true })
  }

  /** 读一个模型的当前参数（测试/启动用）。 */
  modelOf(providerId: ProviderId, modelId: string): ProviderModelEntry {
    const prov = this.providerOf(this.readConfig(), providerId)
    const model = prov.models.find((m) => m.id === modelId)
    if (!model) throw fail('not_found', '没有这个模型')
    return model
  }

  /** 这家的全部模型（界面用，含 Key 在不在）。 */
  providerView(providerId: ProviderId): { keySet: boolean; keyReadable: boolean; models: ProviderModelEntry[]; lastResults: Record<string, TestStatus> } {
    const cfg = this.readConfig()
    const prov = cfg.providers[providerId]
    const state = this.keyState(providerId)
    const statuses = this.readStatuses()
    const lastResults: Record<string, TestStatus> = {}
    if (prov) for (const m of prov.models) { const s = statuses[`${providerId}__${m.id}`]; if (s) lastResults[m.id] = s }
    return { ...state, models: prov?.models ?? [], lastResults }
  }

  writeStatus(providerId: ProviderId, model: ProviderModelEntry, result: { ok: boolean; reason: FailReason | null; message: string | null; runId?: string }, cliVersion: string): TestStatus {
    const keyVersion = this.keyVersionOf(providerId)
    if (!keyVersion) throw fail('not_found', '这家还没填 Key')
    const record: TestStatus = {
      ok: Boolean(result.ok),
      reason: result.reason ?? null,
      message: result.message ?? null,
      at: new Date().toISOString(),
      source: 'test',
      endpoint: this.presetOf(providerId).baseUrl,
      modelName: model.name,
      modelUid: model.uid,
      keyVersion,
      cliVersion,
      runId: result.runId ?? crypto.randomUUID()
    }
    writePrivate(this.statusFile(providerId, model.id), JSON.stringify(record) + '\n')
    return record
  }

  /** 开测时的快照；提交结果前用它核对这中间 Key、模型实例或 CLI 有没有换过。 */
  snapshot(providerId: ProviderId, model: ProviderModelEntry, cliVersion: string): { keyVersion: string; modelUid: string; cliVersion: string } {
    const keyVersion = this.keyVersionOf(providerId)
    if (!keyVersion) throw fail('not_found', '这家还没填 Key')
    return { keyVersion, modelUid: model.uid, cliVersion }
  }

  stillCurrent(providerId: ProviderId, model: ProviderModelEntry, snap: { keyVersion: string; modelUid: string; cliVersion: string }): boolean {
    return this.keyVersionOf(providerId) === snap.keyVersion &&
      this.isCurrentModel(providerId, { id: model.id, uid: model.uid }) &&
      model.uid === snap.modelUid
  }

  /** 这条结果还能不能给这个模型用：端点、模型实例、Key 版本、CLI 版本全对上才算。 */
  private fresh(providerId: ProviderId, model: ProviderModelEntry, status: TestStatus | undefined): boolean {
    const keyVersion = this.keyVersionOf(providerId)
    return !!status && status.ok === true &&
      !!keyVersion && status.keyVersion === keyVersion &&
      status.modelUid === model.uid && status.modelName === model.name &&
      status.endpoint === this.presetOf(providerId).baseUrl &&
      typeof status.cliVersion === 'string' && status.cliVersion.length > 0 &&
      typeof status.runId === 'string' && status.runId.length > 0
  }

  /** 调用开始时的那个模型实例现在还在不在（调用期间被删、改名、同名重加都算不在）。 */
  isCurrentModel(providerId: ProviderId, model: { id: string; uid?: string }): boolean {
    try {
      const now = this.readConfig().providers[providerId]?.models.find((m) => m.id === model.id)
      return Boolean(now) && now!.uid === model.uid
    } catch {
      return false
    }
  }

  readStatuses(): Record<string, TestStatus> {
    const out: Record<string, TestStatus> = {}
    let names: string[] = []
    try {
      names = fs.readdirSync(this.statusDir())
    } catch {
      return out
    }
    for (const n of names) {
      if (!n.endsWith('.json')) continue
      try {
        out[n.slice(0, -5)] = JSON.parse(fs.readFileSync(path.join(this.statusDir(), n), 'utf8')) as TestStatus
      } catch {
        // 坏文件当没有
      }
    }
    return out
  }

  /** 界面上能选的模型：Key 读得出、最新测试通过且绑定全对。 */
  usableModels(providerId: ProviderId): ProviderModelEntry[] {
    const view = this.providerView(providerId)
    if (!view.keyReadable) return []
    return view.models.filter((m) => this.fresh(providerId, m, view.lastResults[m.id]))
  }

  /** 模型能不能用（启动前核对）：Key 读得出、结果绑定全对。 */
  usable(providerId: ProviderId, modelName: string): boolean {
    const view = this.providerView(providerId)
    if (!view.keyReadable) return false
    const m = view.models.find((x) => x.name === modelName)
    return !!m && this.fresh(providerId, m, view.lastResults[m.id])
  }

  /** 测试一个模型时的能力（预设 + 模型名）。 */
  capabilitiesOf(providerId: ProviderId, modelName: string): { efforts: readonly string[]; alwaysThinkingEnabled?: boolean } {
    return modelCapabilities(this.presetOf(providerId), modelName)
  }

  maxOutput(): number {
    return MAX_OUTPUT_CAP
  }
}
