import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { readProtocolLines } from '../lines'
import { brainEnv } from './locate'
import type { BrainSetting } from '../employees/brain-settings'
import { parsePick } from '../provider/guard'

// Claude Code 能选哪些模型、每个模型有哪些思考等级：问它自己要（#61）。
// 它没有列模型的命令，但它的自动化入口（-p --input-format stream-json）收到「初始化」控制请求时会报 models：
// 每项有简称、实际版本、显示名、支持的思考档位。只发这一句、不发话、不花额度，读完就关。
// 面板列简称那几项（default 不列；写全名的旧版本，系列已有简称的不列，新系列还没有简称的列它报的全名）；
// 问到的存一份，重启后先用；从没问到过才用兜底（四个简称 + 记录里见过的新系列 + 五档）。

export interface ClaudeChoice {
  id: string
  名字: string
  思考: string[]
  默认?: true
  /** 第三方模型的分组（供应商名和 id）；官方模型没有。 */
  组?: string
  组id?: string
}

export interface ClaudeChoices {
  列表: ClaudeChoice[]
  /** 简称 → 实际版本（它报的）。 */
  版本: Record<string, string>
  /** 列表是它自己报的（这次或以前问到的）；false 是兜底猜的，这时不判「已下架」。 */
  问到: boolean
}

/** 从没问到过时的兜底（Claude Code 旧版不报列表）。 */
export const CLAUDE_FALLBACK = { 模型: ['fable', 'opus', 'sonnet', 'haiku'], 思考: ['low', 'medium', 'high', 'xhigh', 'max'] }

export const LIST_FILE = 'Claude模型列表.json'
const SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
/** 简称：字母开头、不带「claude-」的全名，也不是 default。 */
const isAlias = (v: string) => SAFE.test(v) && /^[a-z][a-z0-9]*$/.test(v) && v !== 'default'
/** 全名里的系列：claude-opus-5-5 → opus。 */
export const seriesOf = (full: string) => /^claude-([a-z]{2,20})-\d/.exec(full.toLowerCase())?.[1]
const ASK_TIMEOUT_MS = 20000

type Raw = { value?: unknown; resolvedModel?: unknown; displayName?: unknown; supportsEffort?: unknown; supportedEffortLevels?: unknown }

/** 把它报的 models 翻成面板要的列表和版本；一项简称都没有就当没问到。 */
export function parseClaudeModels(raw: unknown): { 列表: ClaudeChoice[]; 版本: Record<string, string> } | undefined {
  if (!Array.isArray(raw)) return undefined
  const items = raw.filter((x): x is Raw => !!x && typeof x === 'object')
  const str = (v: unknown) => (typeof v === 'string' && v.length <= 100 ? v : undefined)
  const def = str(items.find((x) => x.value === 'default')?.resolvedModel)
  const 列表: ClaudeChoice[] = []
  const 版本: Record<string, string> = {}
  const add = (x: Raw, id: string) => {
    const resolved = str(x.resolvedModel)
    const efforts = Array.isArray(x.supportedEffortLevels) ? x.supportedEffortLevels.filter((e): e is string => typeof e === 'string' && SAFE.test(e)) : []
    // default 指向的那个标默认（几个指向同一个时只标第一个）
    const isDefault = !!def && resolved === def && !列表.some((m) => m.默认)
    列表.push({ id, 名字: str(x.displayName)?.trim() || id, 思考: efforts, ...(isDefault ? { 默认: true as const } : {}) })
    if (resolved && SAFE.test(resolved)) 版本[id] = resolved
  }
  for (const x of items) {
    const id = str(x.value)
    if (id && isAlias(id) && !列表.some((m) => m.id === id)) add(x, id)
  }
  // 新系列它只报了全名（还没有简称）：列它报的第一个全名，这个名字它认、发得出去
  const covered = new Set(列表.map((m) => seriesOf(版本[m.id] ?? '') ?? m.id))
  for (const x of items) {
    const id = str(x.value)
    const series = id && SAFE.test(id) ? seriesOf(id) : undefined
    if (!id || !series || covered.has(series)) continue
    covered.add(series)
    add(x, id)
  }
  return 列表.length ? { 列表, 版本 } : undefined
}

/** 起一个不发话的 Claude Code，只发「初始化」，读它报的 models。问不到返回 undefined，从不报错。 */
export function askClaudeModels(program: string, env: NodeJS.ProcessEnv, cwd: string, timeoutMs = ASK_TIMEOUT_MS): Promise<unknown> {
  return new Promise((resolve) => {
    let done = false
    let p: ReturnType<typeof spawn>
    const finish = (v: unknown) => {
      if (done) return
      done = true
      clearTimeout(timer)
      try {
        p?.kill()
      } catch {
        // 已经退了
      }
      resolve(v)
    }
    const timer = setTimeout(() => finish(undefined), timeoutMs)
    try {
      p = spawn(program, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence'], {
        cwd, env: brainEnv(env, 'claude'), stdio: ['pipe', 'pipe', 'ignore']
      })
    } catch {
      finish(undefined)
      return
    }
    const id = `models-${crypto.randomUUID()}`
    p.on('error', () => finish(undefined))
    p.on('close', () => finish(undefined))
    p.stdin?.on('error', () => undefined)
    readProtocolLines(p.stdout!, (line) => {
      if (!line.includes(id)) return
      try {
        const o = JSON.parse(line) as { type?: string; response?: { request_id?: string; subtype?: string; response?: { models?: unknown } } }
        if (o.type === 'control_response' && o.response?.request_id === id) finish(o.response.subtype === 'success' ? o.response.response?.models : undefined)
      } catch {
        // 不是这一行
      }
    }, () => finish(undefined))
    p.stdin?.write(JSON.stringify({ type: 'control_request', request_id: id, request: { subtype: 'initialize' } }) + '\n')
  })
}

export class ClaudeModels {
  private asked?: { 列表: ClaudeChoice[]; 版本: Record<string, string> }
  private last?: { stamp?: string }
  private running?: Promise<void>
  /** 最近一次问到了没有。 */
  private ok = false
  private file: string

  constructor(
    private stateDir: string,
    private opts: {
      /** 找到的 Claude Code 程序（没装是 undefined）。 */
      program: () => string | undefined
      env?: NodeJS.ProcessEnv
      /** 程序文件的指纹：变了就是升级了，要重新问。 */
      stamp?: () => string | undefined
      /** 记录里见过的系列 → 最近见过的全名（兜底用）。 */
      seen?: () => Record<string, string>
      /** 问到的列表变了（推给面板）。 */
      onChange?: (now: ClaudeChoices) => void
    }
  ) {
    this.file = path.join(stateDir, LIST_FILE)
    try {
      if (fs.lstatSync(this.file).isFile()) {
        const o = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { 列表?: unknown }
        const back = parseClaudeModels(o.列表)
        if (back) this.asked = back
      }
    } catch {
      // 没有、或坏了：当没问到过
    }
  }

  get(): ClaudeChoices {
    if (this.asked) return { 列表: this.asked.列表.map((m) => ({ ...m, 思考: [...m.思考] })), 版本: { ...this.asked.版本 }, 问到: true }
    let seen: Record<string, string> = {}
    try {
      seen = this.opts.seen?.() ?? {}
    } catch {
      seen = {}
    }
    // 四个简称照旧；记录里见过的新系列用记录里的全名（它认这个名字），面板写系列名
    const 列表: ClaudeChoice[] = CLAUDE_FALLBACK.模型.map((id) => ({ id, 名字: id, 思考: [...CLAUDE_FALLBACK.思考] }))
    for (const [series, full] of Object.entries(seen)) {
      if (CLAUDE_FALLBACK.模型.includes(series) || !SAFE.test(full) || 列表.some((m) => m.id === full)) continue
      列表.push({ id: full, 名字: series, 思考: [...CLAUDE_FALLBACK.思考] })
    }
    return { 列表, 版本: {}, 问到: false }
  }

  /** 问一次（正在问就等那一次）。onlyIfUpgraded：只在程序文件变了（升级了）、或还没问过时才问。 */
  refresh(onlyIfUpgraded = false): Promise<void> {
    if (this.running) return this.running
    const program = this.opts.program()
    if (!program) return Promise.resolve()
    let stamp: string | undefined
    try {
      stamp = this.opts.stamp?.()
    } catch {
      stamp = undefined
    }
    if (onlyIfUpgraded && this.last && this.last.stamp === stamp) return Promise.resolve()
    this.running = (async () => {
      try {
        const raw = await askClaudeModels(program, this.opts.env ?? process.env, this.stateDir)
        this.last = { stamp }
        const got = parseClaudeModels(raw)
        this.ok = !!got
        if (!got) return
        const changed = JSON.stringify(got) !== JSON.stringify(this.asked)
        this.asked = got
        if (!changed) return
        this.save(raw)
        this.opts.onChange?.(this.get())
      } finally {
        this.running = undefined
      }
    })()
    return this.running
  }

  /** 换大脑前核模型用：正在问就等它问完，上次没问到就再问一次；返回列表是不是刚问到的。 */
  async listed(): Promise<boolean> {
    if (this.running || !this.ok) await this.refresh()
    return this.ok
  }

  private save(raw: unknown): void {
    try {
      fs.mkdirSync(this.stateDir, { recursive: true })
      const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`
      fs.writeFileSync(tmp, JSON.stringify({ 格式: 1, 列表: raw }, null, 2) + '\n', { flag: 'wx' })
      fs.renameSync(tmp, this.file)
    } catch (err) {
      console.error(`[crewdeck] Claude Code 模型列表没存上：${(err as Error).message}`)
    }
  }
}

/** 员工选的 Claude Code 模型、思考等级不在它报的列表里（下架了）：这一句照它自己的默认。列表是猜的（没问到）时不判。 */
export function fitClaudePick(pick: BrainSetting, choices: ClaudeChoices): { pick: BrainSetting; gone: { 模型?: string; 思考?: string } } {
  // 第三方模型不在 Claude 官方目录里，不能按「下架」删掉；它由接入那边判断能不能用。
  if (parsePick(pick.模型)) return { pick, gone: {} }
  if (!choices.问到) return { pick, gone: {} }
  const next: BrainSetting = { ...pick }
  const gone: { 模型?: string; 思考?: string } = {}
  if (next.模型 && !choices.列表.some((m) => m.id === next.模型)) {
    gone.模型 = next.模型
    delete next.模型
  }
  const item = next.模型 ? choices.列表.find((m) => m.id === next.模型) : choices.列表.find((m) => m.默认)
  if (item && next.思考 && !item.思考.includes(next.思考)) {
    gone.思考 = next.思考
    delete next.思考
  }
  return { pick: next, gone }
}
