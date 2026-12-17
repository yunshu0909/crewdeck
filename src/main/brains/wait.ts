import fs from 'node:fs'
import path from 'node:path'
import { BRAIN_NAMES, type BrainId, type WaitView } from '../../shared/types'
import type { Brain, BrainInfo } from './types'
import { programStamp } from './refresh'

// #118 等大脑：新建会话的等待步骤（R1、R1a、R1b）、「平时约 X 秒」和写交接用时的样本（R3、R9）、查版本和登录的 10 分钟记忆（R6）。
// 步骤只跟接头报的真实事件走，不用定时器假装。

export type WakeStep = 'wake' | 'login' | 'session'

/** 四家各自的步骤（最后一步「在想」不在这里，由等待行补上）。 */
const STEPS: Record<BrainId, WakeStep[]> = { claude: ['wake', 'session'], codex: ['wake', 'login'], dsh: ['wake', 'session'], agy: ['wake', 'session'] }
const START_DEFAULT: Record<BrainId, number> = { claude: 12, codex: 6, dsh: 3, agy: 7 }
const HANDOFF_DEFAULT: Partial<Record<BrainId, number>> = { claude: 15, codex: 18 }
const HANDOFF_OTHER = 16
const KEEP = 10
const ENOUGH = 3

export function stepName(kind: BrainId, step: WakeStep): string {
  return step === 'wake' ? `叫醒 ${BRAIN_NAMES[kind]}` : step === 'login' ? '检查登录' : '准备对话'
}

/** 查版本、查登录在缓存里命中时，这一家不用做的步骤。 */
export function cachedSteps(kind: BrainId): WakeStep[] {
  if (!cachedLogin(kind)) return []
  return kind === 'claude' ? ['wake'] : kind === 'codex' ? ['login'] : []
}

// 每个接头已经做完的步骤（选中员工时的预热、开空会话）。接头换了就是新的一份。
const ready = new WeakMap<object, Set<WakeStep>>()
const readyOf = (brain: object) => {
  let set = ready.get(brain)
  if (!set) ready.set(brain, set = new Set())
  return set
}
export const isReady = (brain: object | undefined, step: WakeStep) => !!brain && !!ready.get(brain)?.has(step)
export function setReady(brain: object, step: WakeStep, on: boolean): void {
  if (on) readyOf(brain).add(step)
  else ready.get(brain)?.delete(step)
}

interface Turn { kind: BrainId; steps: WakeStep[]; done: Set<WakeStep>; 起: number; skipped: boolean; /** Codex 没有现成会话：thread/start 回来才算进「在想」（R1a）。 */ opening: boolean }

/** 一位员工这一轮发话的等待行：开头只列还没做完的步骤，真要重做的步骤（重起进程）再补进来。 */
export class WaitLine {
  private turn?: Turn

  begin(kind: BrainId, brain: object | undefined, hasSession: boolean, now = Date.now()): void {
    const skip = cachedSteps(kind)
    const steps = STEPS[kind].filter((s) => !isReady(brain, s) && !skip.includes(s) && !(s === 'session' && hasSession))
    this.turn = { kind, steps, done: new Set(), 起: now, skipped: steps.length < STEPS[kind].length, opening: kind === 'codex' && !hasSession }
  }

  get active(): boolean {
    return !!this.turn
  }

  /** 这一步真要做（起进程、开会话）。返回等待行有没有变。 */
  need(step: WakeStep): boolean {
    const t = this.turn
    if (!t || !STEPS[t.kind].includes(step) || t.steps.includes(step) || t.done.has(step)) return false
    const order = STEPS[t.kind]
    t.steps = order.filter((s) => s === step || t.steps.includes(s))
    return true
  }

  /** 这一步做完了；前面的步骤一并算完。返回等待行有没有变。 */
  done(step: WakeStep): boolean {
    const t = this.turn
    if (!t) return false
    const order = STEPS[t.kind]
    const at = order.indexOf(step)
    if (at < 0) return false
    let changed = false
    for (const s of order.slice(0, at + 1)) {
      if (t.steps.includes(s) && !t.done.has(s)) changed = true
      t.done.add(s)
    }
    return changed
  }

  /** 画步骤时的样子；只剩「在想」时不画（R1b），返回 undefined。 */
  view(typical: (kind: BrainId) => number): WaitView | undefined {
    const t = this.turn
    if (!t || (!t.steps.length && !t.opening)) return undefined
    // 预热完的 Codex 没有步骤可画，但首句仍须等会话回执，正文和侧栏才一起切到「在想」。
    if (!t.steps.length) return { 步骤: [], 到: 0, 起: t.起, 平时: typical(t.kind), 开会话中: true }
    const at = t.steps.findIndex((s) => !t.done.has(s))
    return { 步骤: [...t.steps.map((s) => stepName(t.kind, s)), '在想'], 到: at < 0 ? t.steps.length : at, 起: t.起, 平时: typical(t.kind), ...(t.opening ? { 开会话中: true as const } : {}) }
  }

  /** 走到「在想」还没见字（R1c）。 */
  get thinking(): boolean {
    const t = this.turn
    return !!t && !t.opening && t.steps.every((s) => t.done.has(s))
  }

  /** Codex 开好会话了（thread/start、thread/resume 回来）。 */
  opened(): boolean {
    const t = this.turn
    if (!t?.opening) return false
    t.opening = false
    return true
  }

  /** 见到第一个字：结束这一轮的等待；整轮都是冷启动（没命中预热、缓存）时返回从发出到见字的毫秒数（R3）。 */
  finish(now = Date.now()): { kind: BrainId; ms: number } | undefined {
    const t = this.turn
    this.turn = undefined
    if (!t || t.skipped || t.steps.length < STEPS[t.kind].length) return undefined
    return { kind: t.kind, ms: now - t.起 }
  }

  end(): void {
    this.turn = undefined
  }
}

type Group = '新建' | '交接'
type Samples = Partial<Record<Group, Partial<Record<BrainId, number[]>>>>
type Read = { state: 'ok' | 'missing' | 'bad'; data: Samples } | { state: 'unreadable' }

function median(list: number[]): number {
  const sorted = [...list].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const samplesOf = (v: unknown) => (Array.isArray(v) ? v.filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0) : [])

/** 这台电脑上的用时样本：存在 Crewdeck 的应用数据目录，重启后保留；读不出、写不进、结构不对都不挡发话，照默认值算。 */
export class WaitStats {
  constructor(private file: string) {}

  /** 缺文件（第一次）和坏文本可以重新写；已有文件暂时读不了时不能拿空的去盖它。每组、每家只收数字数组，坏项丢掉。 */
  private read(): Read {
    let text: string
    try {
      text = fs.readFileSync(this.file, 'utf8')
    } catch (err) {
      return (err as NodeJS.ErrnoException)?.code === 'ENOENT' ? { state: 'missing', data: {} } : { state: 'unreadable' }
    }
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch {
      return { state: 'bad', data: {} }
    }
    const data: Samples = {}
    if (isObject(raw)) {
      for (const group of ['新建', '交接'] as const) {
        const bucket = raw[group]
        if (!isObject(bucket)) continue
        const clean: Partial<Record<BrainId, number[]>> = {}
        for (const [kind, list] of Object.entries(bucket)) if (Array.isArray(list)) clean[kind as BrainId] = samplesOf(list)
        data[group] = clean
      }
    }
    return { state: 'ok', data }
  }

  private typical(group: Group, kind: BrainId, fallback: number): number {
    try {
      const read = this.read()
      const list = read.state === 'unreadable' ? [] : (read.data[group]?.[kind] ?? []).slice(-KEEP)
      return list.length < ENOUGH ? fallback : Math.round(median(list) / 1000)
    } catch {
      return fallback
    }
  }

  private add(group: Group, kind: BrainId, ms: number): void {
    try {
      const read = this.read()
      if (read.state === 'unreadable') return // 原件留着，下次读得到再记
      const all = read.data
      const bucket = all[group] ?? {}
      bucket[kind] = [...(bucket[kind] ?? []), Math.round(ms)].slice(-KEEP)
      all[group] = bucket
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      const tmp = `${this.file}.${process.pid}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(all))
      fs.renameSync(tmp, this.file)
    } catch (err) {
      console.error(`[crewdeck] 等待用时没记上：${(err as Error).message}`)
    }
  }

  start(kind: BrainId): number {
    return this.typical('新建', kind, START_DEFAULT[kind])
  }

  handoff(kind: BrainId): number {
    return this.typical('交接', kind, HANDOFF_DEFAULT[kind] ?? HANDOFF_OTHER)
  }

  addStart(kind: BrainId, ms: number): void {
    this.add('新建', kind, ms)
  }

  addHandoff(kind: BrainId, ms: number): void {
    this.add('交接', kind, ms)
  }
}

export const WAIT_FILE = '大脑等待.json'

// R6：查到已登录时，在这次运行里记 10 分钟；设置「大脑接入」点重试、检测、升级，或者任何一步出错就清掉。
// 清掉时作废之前发起、还没回来的查询（凭查询开始时领的号对账）；程序指纹和换版检查共用（含 ChatGPT 应用包里的 Codex），查询开始和结束都核对。
const LOGIN_MS = 10 * 60 * 1000
type Login = Pick<BrainInfo, '版本' | '登录' | '计费'>
const logins = new Map<BrainId, { program: string; stamp: string; info: Login; until: number }>()
const generations = new Map<BrainId, number>()
let allGeneration = 0
const generationOf = (kind: BrainId) => `${allGeneration}:${generations.get(kind) ?? 0}`
const stampOf = (kind: BrainId, program: string) => {
  try {
    return programStamp(kind, program)
  } catch {
    return ''
  }
}

export interface LoginTicket { generation: string; stamp: string }

/** 开始查版本、查登录前领一张号：查完拿它记，中途被清过或程序换过就不记。 */
export function loginTicket(kind: BrainId, program: string): LoginTicket {
  return { generation: generationOf(kind), stamp: stampOf(kind, program) }
}

export function rememberLogin(kind: BrainId, program: string, info: Login, ticket = loginTicket(kind, program), now = Date.now()): void {
  const stamp = stampOf(kind, program)
  if (ticket.generation !== generationOf(kind) || !stamp || ticket.stamp !== stamp) return
  logins.set(kind, { program, stamp, info: { 版本: info.版本, 登录: info.登录, 计费: info.计费 }, until: now + LOGIN_MS })
}

export function cachedLogin(kind: BrainId, program?: string, now = Date.now()): Login | undefined {
  const hit = logins.get(kind)
  if (!hit) return undefined
  if (hit.until <= now || stampOf(kind, hit.program) !== hit.stamp) {
    logins.delete(kind)
    return undefined
  }
  return program === undefined || hit.program === program ? hit.info : undefined
}

export function forgetLogin(kind?: BrainId): void {
  if (kind) {
    logins.delete(kind)
    generations.set(kind, (generations.get(kind) ?? 0) + 1)
  } else {
    logins.clear()
    allGeneration++
  }
}

/** 带话那层用的：每位员工一条等待行，加上这台电脑的用时样本。 */
export class WaitHub {
  private lines = new Map<string, WaitLine>()
  constructor(readonly stats: WaitStats) {}

  private line(id: string): WaitLine {
    let line = this.lines.get(id)
    if (!line) this.lines.set(id, line = new WaitLine())
    return line
  }

  begin(id: string, kind: BrainId, brain: object | undefined, hasSession: boolean): void {
    this.line(id).begin(kind, brain, hasSession)
  }

  /** 要起接头了：叫醒这一步真要做（Codex 的检查登录没命中缓存也要做）。 */
  opening(id: string, kind: BrainId): boolean {
    const skip = cachedSteps(kind)
    const line = this.line(id)
    const woke = !skip.includes('wake') && line.need('wake')
    return (kind === 'codex' && !skip.includes('login') && line.need('login')) || woke
  }

  /** 接头起好了（查完版本和登录）。 */
  opened(id: string, brain: Brain): boolean {
    setReady(brain, 'wake', true)
    setReady(brain, 'login', true)
    return this.line(id).done(brain.id === 'codex' ? 'login' : 'wake')
  }

  /** 接头报的步骤；current：它是不是这位员工现在用的接头。 */
  event(id: string, brain: Brain, e: { 步: WakeStep; 好: boolean }, current: boolean): boolean {
    setReady(brain, e.步, e.好)
    if (!current) return false
    if (brain.id === 'codex' && e.步 === 'session') return e.好 && this.line(id).opened()
    return e.好 ? this.line(id).done(e.步) : this.line(id).need(e.步)
  }

  /** 开会话：DeepSeek / Antigravity 没有预先开好的空会话时，「准备对话」这一步真要做（Claude 由接头自己报）。 */
  starting(id: string, brain: Brain): boolean {
    return (brain.id === 'dsh' || brain.id === 'agy') && !isReady(brain, 'session') && this.line(id).need('session')
  }

  started(id: string, brain: Brain): boolean {
    const changed = brain.id === 'dsh' || brain.id === 'agy' ? this.line(id).done('session') : brain.id === 'codex' ? this.line(id).opened() : false
    setReady(brain, 'session', false) // 预先开好的会话已经用掉了
    return changed
  }

  /** 真回了话或开始做事：等待结束；text 时记一次冷启动样本。返回之前是不是在等。 */
  word(id: string, text: boolean): boolean {
    const line = this.lines.get(id)
    if (!line?.active) return false
    const sample = line.finish()
    if (sample && text) this.stats.addStart(sample.kind, sample.ms)
    return true
  }

  end(id: string): void {
    this.lines.get(id)?.end()
  }

  /** 刷新名册只取当前阶段，不为画等待步骤再读一次用时样本。 */
  thinking(id: string): boolean {
    return this.lines.get(id)?.thinking ?? false
  }

  status(id: string): { active: boolean; 等待?: WaitView; 在想?: boolean } {
    const line = this.lines.get(id)
    if (!line?.active) return { active: false }
    const 等待 = line.view((kind) => this.stats.start(kind))
    return { active: true, ...(等待 ? { 等待 } : {}), ...(line.thinking ? { 在想: true } : {}) }
  }
}
