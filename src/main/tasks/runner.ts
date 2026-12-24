import { connectivity, connectionError } from '../connectivity'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { friendlyBrainError, turnOutcome, type TurnOutcome } from '../../shared/outcome'
import { BRAIN_NAMES, type BrainId } from '../../shared/types'
import type { Brain, BrainEvent, BrainInfo } from '../brains/types'
import { fitClaudePick, type ClaudeChoices } from '../brains/claude-models'
import { currentBrain, employeeIdentity } from '../brains/current'
import { appendEntry, lastSeq, readLog, readTail } from '../conversation/log'
import { redact } from '../conversation/redact'
import { PRESETS } from '../provider/presets'
import { parsePick } from '../provider/guard'
import { brainSettingsProblem, readBrainSettings, type BrainSetting } from '../employees/brain-settings'
import { safePath } from '../employees/writer'
import type { EmployeeRecord } from '../employees/store'
import { resolveWorkDir, type Place } from '../paths'
import { assertUsable } from '../service'
import { tasksEnabled } from './enabled'
import type { ModelCatalog } from './models'
import { TaskProcesses, type ProcessOptions, type WatchProcess } from './processes'
import type { UsageHooks } from '../usage/types'

const QUIET_MS = 15 * 60 * 1000
const EXIT_GRACE_MS = 2000
const TRAY_REFRESH_MS = 15_000
const DSH_WAITING = '在等帮手继续'
const PROGRESS_LINE = /^\s*进度[:：]\s*(.+?)\s*$/

/** 一层的字段逐个过（对话是一句话，步骤是标题加输出）；种类、结果是固定的词，不碰。 */
function eachText(content: unknown, scrub: (text: string) => string): unknown {
  if (typeof content === 'string') return scrub(content)
  if (!content || typeof content !== 'object') return content
  return Object.fromEntries(Object.entries(content).map(([k, v]) => [k, typeof v === 'string' && k !== '种类' && k !== '结果' ? scrub(v) : v]))
}

/** 只用工具类型和可辨认的命令挑固定文案，托盘不接收命令、路径或输出。 */
function dshStepLabel(event: Extract<BrainEvent, { t: 'step-start' }>): string {
  switch (event.种类) {
    case '读文件': return '在核对资料'
    case '改文件': return '在改文件'
    case '其他': return '在处理任务步骤'
    case '命令': {
      const command = event.标题.trim().replace(/^cd\s+(?:"[^"\n]+"|'[^'\n]+'|[^\s;&|]+)\s*&&\s*/, '')
      if (/^(?:npm|pnpm|yarn)\s+(?:run\s+)?test(?=$|[ \t]*(?:[|;&]|[12]?>))/.test(command)) return '在跑全套测试'
      if (/^(?:(?:npx|pnpm exec)\s+)?(?:vitest\s+run|playwright\s+test)(?:\s|$)/.test(command)) return '在跑测试'
      const script = /^(?:python3?\s+)?(?:"([^"\n]+)"|'([^'\n]+)'|(\S+))\s+(\S+)/.exec(command)
      if (script) {
        const program = path.basename(script[1] ?? script[2] ?? script[3]!)
        const action = script[4]!
        if (program === 'runtests.py' && (action === 'all' || action === 'full')) return '在跑全套测试'
        if (program === 'runtests.py' && (action === 'red' || action === 'related')) return '在跑测试'
        if (program === 'review.py' && /^(?:doc|first|recheck|checkup)$/.test(action)) return '在等检查结果'
      }
      return '在运行任务命令'
    }
  }
}

function waitingForDshJob(label?: string): string {
  if (label === '在跑全套测试') return '在等全套测试结果'
  if (label === '在跑测试') return '在等测试结果'
  if (label === '在等检查结果') return label
  return '在等后台步骤结果'
}

export interface TaskSession {
  brain: BrainId
  id: string
}

export interface TaskRequest {
  employee: string
  reviewed?: EmployeeRecord
  uuid: string
  prompt: string
  instructions: string
  resume?: TaskSession
  /** 这件活在哪个项目文件夹做；没写用员工的工作目录。 */
  cwd?: string
  /** 交给哪个大脑做；没写用员工本人的大脑。 */
  brain?: BrainId
  /** 派活点名的模型、思考等级；没写跟员工在大脑面板给这家选的。 */
  模型?: string
  思考?: string
  expectedModel?: string
  /** 帮手说的话、步骤标题和输出落盘前，遮掉派活那位员工认得的保密值。 */
  scrub?: (text: string) => string
  onSession?: (session: TaskSession) => void
  onModel?: (model: string, effort?: string) => void
  remind?: () => void
}

export interface TaskRunResult {
  normal: boolean
  selectedModel?: string
  offline?: boolean
  unsent?: boolean
  session?: TaskSession
  outcome: TurnOutcome
  text: string
  exited: boolean
  released: Promise<void>
}

export type MakeTaskBrain = (employee: string, kind: BrainId, watch: WatchProcess, token?: string, reviewed?: EmployeeRecord) => Brain

interface Lane {
  provider?: string
  keyRevision?: number
  employee: string
  token: string
  remind?: () => void
  activity: number
  warned: boolean
  draining: boolean
  releaseAt?: number
  dshStep?: string
  stop: () => void
  done: Promise<TaskRunResult | undefined>
  released: Promise<void>
  release: () => void
}

type End = { 状态: '完成' | '被打断' | '失败'; 错误?: string }

export class TaskRunner {
  private readonly lanes = new Map<string, Lane>()
  private readonly processes: TaskProcesses
  private readonly now: () => number
  private readonly enabled: (brain: BrainId) => boolean
  private readonly usage?: UsageHooks
  private readonly claudeModels?: () => ClaudeChoices
  private readonly activity?: (employee: string) => void
  private readonly progress?: (employee: string, uuid: string, rows: Array<{ 时间: string; 一句: string }>) => void
  private readonly catalog?: Pick<ModelCatalog, 'noteInfo' | 'file'>
  private readonly askClaude?: () => Promise<void>
  private timer?: NodeJS.Timeout
  private nextTrayRefresh = 0
  private closing = false
  private recovery?: Promise<void>
  private recovering = false
  /** 正在补收的那几件：记着补收本身，退出时要等它收完。 */
  private reclaiming = new Map<string, Promise<boolean>>()

  constructor(private place: Place, private make: MakeTaskBrain, options: ProcessOptions & {
    now?: () => number
    enabled?: (brain: BrainId) => boolean
    usage?: UsageHooks
    /** Claude Code 报的模型列表（下架判断用）。 */
    claudeModels?: () => ClaudeChoices
    /** 帮手记了一条（说话、步骤、进度、收尾）：主进程据此刷新对话页的托盘。 */
    activity?: (employee: string) => void
    /** 帮手报的「进度：」句：写进台账，长任务里命令输出再多也不会把它挤出托盘。 */
    progress?: (employee: string, uuid: string, rows: Array<{ 时间: string; 一句: string }>) => void
    /** 模型表：帮手接头报的可选模型记一笔，点名错了告诉员工去哪查。 */
    catalog?: Pick<ModelCatalog, 'noteInfo' | 'file'>
    /** 重新问 Claude Code 能选哪些模型（点名 Claude 的模型、却从没问到过列表时问一次）。 */
    askClaude?: () => Promise<void>
  } = {}) {
    this.processes = new TaskProcesses(place.state, options)
    this.now = options.now ?? Date.now
    this.enabled = options.enabled ?? tasksEnabled
    this.usage = options.usage
    this.claudeModels = options.claudeModels
    this.activity = options.activity
    this.progress = options.progress
    this.catalog = options.catalog
    this.askClaude = options.askClaude
  }

  /** 清理外壳上次异常退出留下的、本机登记里可确认归属的进程。 */
  recover(): Promise<void> {
    if (!this.recovery) {
      this.recovering = true
      this.recovery = this.processes.recover().finally(() => { this.recovering = false })
    }
    return this.recovery
  }

  /** 上一次异常退出留下的进程还在收：退出前要等它，不然刚重开就退出会把孤儿留在机器上。 */
  cleaning(): boolean { return this.recovering }

  /** 子活仍在执行、等待退出或处于退出宽限期。 */
  busy(employee: string): boolean {
    return [...this.lanes.values()].some((lane) => lane.employee === employee)
  }

  ready(): boolean { return !this.closing }

  stop(uuid: string): void { this.lanes.get(uuid)?.stop() }

  /** 即使子活收尾未写进档案，调度仍需等接头释放。 */
  releaseOf(uuid: string): Promise<void> | undefined { return this.lanes.get(uuid)?.released }

  async shutdown(): Promise<void> {
    this.closing = true
    const lanes = [...this.lanes.values()]
    for (const lane of lanes) lane.stop()
    const settled = await Promise.allSettled(lanes.map((lane) => lane.done))
    // 这一次还没收干净（收尾期又起了后代）：退出前再收一轮，别拿着 exited: false 就走
    await Promise.all(lanes.map(async (lane, i) => {
      const done = settled[i]
      if (done?.status !== 'fulfilled' || done.value?.exited !== false) return
      // 心跳正在补收：等它收完；收干净了就放，没收干净再收一轮
      const running = this.reclaiming.get(lane.token)
      if (running && await running.catch(() => false)) return lane.release()
      const job = this.processes.drain(lane.token)
      this.reclaiming.set(lane.token, job)
      try {
        if (await job) lane.release()
      } finally {
        if (this.reclaiming.get(lane.token) === job) this.reclaiming.delete(lane.token)
      }
    }))
    await this.recovery
    clearInterval(this.timer)
  }

  pulse(): void {
    if ([...this.lanes.values()].some((lane) => lane.releaseAt === undefined)) {
      const scanned = this.now()
      this.processes.poll(() => {
        for (const lane of this.lanes.values()) {
          if (!lane.draining || lane.releaseAt !== undefined || this.reclaiming.has(lane.token)) continue
          // 收尾期又认领到新后代：接着扫、接着等，别让它一直占着名字或活过退出
          const job = this.processes.drain(lane.token)
          this.reclaiming.set(lane.token, job)
          void job.then((exited) => {
            if (exited) lane.releaseAt = scanned + EXIT_GRACE_MS
          }).finally(() => {
            if (this.reclaiming.get(lane.token) === job) this.reclaiming.delete(lane.token)
          })
        }
      })
    }
    const now = this.now()
    const refreshTray = now >= this.nextTrayRefresh
    if (refreshTray) this.nextTrayRefresh = now + TRAY_REFRESH_MS
    for (const lane of this.lanes.values()) {
      // 没有新工具事件时也要让过期的人工进度腾出托盘那一行。
      if (refreshTray && lane.dshStep) this.activity?.(lane.employee)
      if (lane.draining) {
        if (lane.releaseAt !== undefined && now >= lane.releaseAt) lane.release()
      } else if (!connectivity.blocked && !lane.warned && connectivity.activeTime(now) - lane.activity >= QUIET_MS) {
        lane.warned = true
        try {
          lane.remind?.()
        } catch (error) {
          console.error(`[crewdeck] 子活提醒没送到：${(error as Error).message}`)
        }
      }
    }
  }

  dshStep(employee: string, uuid: string): string | undefined {
    const lane = this.lanes.get(uuid)
    if (lane?.employee === employee) return lane.dshStep
  }

  /** 派活点名的模型或等级这家没有：说清是哪个、它现在能选哪些、完整的去哪查（不悄悄换）。 */
  private namedMiss(kind: BrainId, named: BrainSetting, gone: { 模型?: string; 思考?: string }, list?: Array<{ id: string; 思考: string[] }>): string {
    // 员工收到的通知只取前 360 字：先说结论、去哪查、怎么办，候选放最后，放不下的整个不列（不留半截名字）
    const where = this.catalog ? `完整的可选模型见 ${this.catalog.file}。` : ''
    const fix = '点名错了的这件撤掉，用对的名字另派。'
    const fit = (head: string, label: string, items: string[]) => {
      let out = `${head}${where}${fix}${label}`
      let shown = 0
      for (const id of items) {
        const next = `${out}${shown ? '、' : ''}${id}`
        if (next.length > 340) break
        out = next
        shown++
      }
      return shown < items.length ? `${out}${shown ? ' ' : ''}等 ${items.length} 个` : out
    }
    if (gone.模型) {
      const ids = (list ?? []).map((m) => m.id)
      const head = `派活点名的模型 ${gone.模型}，${BRAIN_NAMES[kind]} 现在报的可选模型里没有（写错了或下架了），这件没开工。`
      return ids.length ? fit(head, '可选：', ids) : `${head}${where}${fix}它这次没列出可选模型。`
    }
    const levels = list?.find((m) => m.id === named.模型)?.思考 ?? []
    const head = `派活点名的模型 ${named.模型} 没有思考等级 ${gone.思考}，这件没开工。`
    return levels.length ? fit(head, '它可选的等级：', levels) : `${head}${where}${fix}它没报可选的等级。`
  }

  providerBusy(providerId: string): string[] {
    return [...this.lanes.values()].filter(lane => lane.provider === providerId && lane.releaseAt === undefined)
      .map(lane => lane.employee)
  }

  keysPending(revision: number) {
    return [...this.lanes.values()].some(lane => !lane.draining && lane.keyRevision !== undefined && lane.keyRevision < revision)
  }

  async run(input: TaskRequest): Promise<TaskRunResult | undefined> {
    if (this.closing) return
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input.uuid)) throw new Error('子活编号不对')
    if (this.lanes.has(input.uuid)) throw new Error('这件活的接头还没退出')
    const employee = assertUsable(this.place, input.employee, input.reviewed)
    const primary = currentBrain(this.place.state, employee.dir, employee.config!)
    // 这件活指定了大脑就用它，没写用员工现在的大脑；旧会话是别的大脑就不能接着用了
    const kind = input.brain ?? primary
    if (!this.enabled(kind)) return
    // 派活点名了模型就用点名的（只写模型时等级照那家自己的设置，不搬面板里给别的模型选的等级）；没点名跟面板
    const named: BrainSetting | undefined = input.模型 ? { 模型: input.模型, ...(input.思考 ? { 思考: input.思考 } : {}) } : undefined
    const selected = () => {
      if (named) return named
      const problem = kind === 'claude' && brainSettingsProblem(employee.dir)
      if (problem) throw new Error(problem)
      return readBrainSettings(employee.dir)[kind] ?? {}
    }
    const readPick = () => {
      const value = selected()
      if (input.expectedModel !== undefined && (value.模型 ?? '') !== input.expectedModel) {
        throw new Error('模型已经换了，没有自动接着做')
      }
      return value
    }
    const pick = readPick()
    const provider = kind === 'claude' ? parsePick(pick.模型) : undefined
    // 交给别的大脑的活：没点名就每次开工前都核一遍面板选了模型，没选就停下说清，不悄悄用它的默认模型
    const unpicked = kind !== primary && !pick.模型
    const stale = !!input.resume && (input.resume.brain !== kind || !!provider)

    const work = input.cwd ?? resolveWorkDir(employee.config!.工作目录, this.place.root)
    if (!work || !fs.existsSync(work) || !fs.statSync(work).isDirectory()) throw new Error(input.cwd ? `这件活的目录不存在：${input.cwd}` : '工作目录不存在')
    const dir = path.dirname(safePath(employee.dir, `活/${input.uuid}/结案.json`, { makeParents: true }))
    const identity = employeeIdentity(employee.dir)
    const sameEmployee = () => employeeIdentity(employee.dir) === identity
    const token = crypto.randomUUID()
    const watch = this.processes.watch(token, kind)
    // 后台帮手的大脑也算「活大脑」，让用量统计认得它和它另起的命令行。
    const watched: WatchProcess = (pid, ownsGroup) => {
      watch(pid, ownsGroup)
      if (!pid) return
      try {
        this.usage?.brainProcess({ 员工: input.employee, 文件夹: employee.dir, 大脑: kind, 进程号: pid })
      } catch {
        // 用量记账不影响派活
      }
    }
    let release!: () => void
    const released = new Promise<void>((resolve) => { release = resolve })
    let finish!: (result: End) => void
    const ended = new Promise<End>((resolve) => { finish = resolve })
    let result: End | undefined
    let brain: Brain | undefined
    let session: TaskSession | undefined
    let turn: string | undefined
    let sent = false
    let offline = false
    let networkError: string | undefined
    const remember = (id: string) => {
      if (session?.id === id) return
      session = { brain: kind, id }
      if (!provider) input.onSession?.(session)
    }
    const start = lastSeq(dir)
    const partial = new Map<string, string>()
    const log = (kind: Parameters<typeof appendEntry>[1], content: unknown) => {
      if (!sameEmployee()) return
      const entry = appendEntry(dir, kind, input.scrub ? eachText(content, input.scrub) : content)
      const rows: Array<{ 时间: string; 一句: string }> = []
      // 用写进对话的那份（已打码）解析，别把原文带进台账和托盘
      if (kind === '员工' && typeof entry.内容 === 'string') {
        for (const line of entry.内容.split('\n')) {
          const hit = PROGRESS_LINE.exec(line)
          if (hit?.[1]?.trim()) rows.push({ 时间: entry.时间, 一句: hit[1].trim() })
        }
      } else if (kind === '过程') {
        const c = (entry.内容 ?? {}) as { 种类?: string; 标题?: string }
        if (c.种类 === '进度' && c.标题?.trim()) rows.push({ 时间: entry.时间, 一句: c.标题.trim() })
      }
      if (rows.length) {
        try {
          this.progress?.(input.employee, input.uuid, rows)
        } catch {
          // 台账写不下不挡帮手干活；托盘还能从对话里读到
        }
      }
      this.activity?.(input.employee)
    }
    const end = (next: End) => {
      if (result) return
      if (next.状态 === '完成') connectivity.success()
      if (next.状态 === '失败' && !offline) offline = connectivity.failed(kind, next.错误 || networkError || '')
      result = next
      lane.warned = true
      lane.dshStep = undefined
      finish(next)
    }
    const lane: Lane = {
      provider: provider?.providerId,
      employee: input.employee,
      token,
      remind: () => { if (sameEmployee()) input.remind?.() },
      activity: connectivity.activeTime(this.now()),
      warned: false,
      draining: false,
      stop: () => {
        if (result) return
        end({ 状态: '被打断' })
        if (sent) void brain?.interrupt().catch(() => undefined)
      },
      done: Promise.resolve(undefined),
      released,
      release: () => {
        this.lanes.delete(input.uuid)
        if (!this.lanes.size) {
          clearInterval(this.timer)
          this.timer = undefined
        }
        release()
      }
    }
    this.lanes.set(input.uuid, lane)
    this.timer ??= setInterval(() => this.pulse(), 100)
    this.timer.unref()
    const dshSteps = kind === 'dsh'
      ? { tools: new Map<string, string>(), jobs: new Map<string, string>(), justDetached: undefined as string | undefined }
      : undefined
    const showDshStep = (label: string) => {
      if (lane.dshStep === label) return
      lane.dshStep = label
      this.activity?.(input.employee)
    }
    const showActiveDshStep = (steps: NonNullable<typeof dshSteps>) => {
      showDshStep([...steps.tools.values()].at(-1) ?? steps.justDetached ?? DSH_WAITING)
    }
    // 设置这一句时大脑报的「没用上」（选的下架了）
    let gone: { 模型?: string; 思考?: string } = {}
    // 这家这次报的可选模型（开接头时和之后的 info）：记进模型表，点名错了列给员工
    let listed: BrainInfo['可选模型']
    let settings = pick
    let versions: ClaudeChoices['版本'] | undefined
    let reported: BrainInfo | undefined
    let recorded = false
    // 开会话时的设置可能在发话前被换掉。等发出后再记，Claude 的默认型号可能要等首条回复才知道。
    const recordModel = () => {
      if (recorded || !input.onModel) return
      const applied = brain?.appliedSetting
      // DeepSeek 供应商的目录 id 还带路由，不能只存它报的裸型号。
      const route = kind === 'dsh' ? listed?.find(m => m.确认)?.id : undefined
      const model = applied?.模型 ?? settings.模型 ?? route ?? reported?.模型 ?? reported?.默认模型
      if (typeof model !== 'string' || !model) return
      const item = listed?.find(m => m.id === model)
      const unknown = item?.档位 === '无' || item?.档位 === '没问到' || (item?.确认 === false && !item.档位)
      const actual = reported?.模型 === model || route === model ? reported?.思考 : undefined
      const effort = settings.思考 ?? applied?.思考 ?? actual
      const version = versions?.[model]
      input.onModel(typeof version === 'string' ? version : model, unknown || typeof effort !== 'string' ? undefined : effort)
      recorded = true
    }
    const noteInfo = (info: BrainInfo) => {
      reported = info
      if (info.可选模型?.length && info.目录已加载 !== false) listed = info.可选模型
      try {
        this.catalog?.noteInfo(info)
      } catch {
        // 模型表写不下不挡这一件活
      }
    }
    const onEvent = (event: BrainEvent) => {
      if (event.t === 'info') noteInfo(event.info)
      if (event.t === 'delisted') {
        gone = { ...gone, ...(event.模型 ? { 模型: event.模型 } : {}), ...(event.思考 ? { 思考: event.思考 } : {}) }
        return
      }
      if (result) return
      if (!sameEmployee()) return end({ 状态: '失败', 错误: '员工文件夹已经换了' })
      lane.activity = connectivity.activeTime(this.now())
      lane.warned = false
      try {
        switch (event.t) {
          case 'info':
            if (sent) recordModel()
            break
          case 'ask':
            brain!.answer(event.key, { 允许: false })
            log('过程', { 种类: '其他', 标题: '需要确认，已经拒绝' })
            break
          case 'delta':
            partial.set(event.itemId, event.replace ? event.text : (partial.get(event.itemId) ?? '') + event.text)
            break
          case 'say':
            partial.delete(event.itemId)
            if (event.text.trim()) log('员工', event.text)
            break
          case 'step-start':
            if (dshSteps && lane.dshStep) {
              // 别的步骤已经开始。作业编号留给之后取结果，用它继续填空档会误报仍在等待。
              dshSteps.justDetached = undefined
              const label = event.dshJobId
                ? dshSteps.jobs.get(event.dshJobId) ?? waitingForDshJob()
                : dshStepLabel(event)
              dshSteps.tools.set(event.itemId, label)
              showActiveDshStep(dshSteps)
            }
            break
          case 'step-end':
            if (dshSteps && lane.dshStep) {
              const label = dshSteps.tools.get(event.itemId)
              dshSteps.tools.delete(event.itemId)
              if (event.dshJob?.state === 'background' && label) {
                const waiting = waitingForDshJob(label)
                dshSteps.jobs.set(event.dshJob.id, waiting)
                if (!dshSteps.tools.size) dshSteps.justDetached = waiting
              }
              if (event.dshJob?.state === 'finished') dshSteps.jobs.delete(event.dshJob.id)
              showActiveDshStep(dshSteps)
            }
            log('过程', { 种类: event.种类, 标题: event.标题, 结果: event.结果, 输出: event.输出 })
            break
          case 'turn-start':
            turn = event.turnId
            if (dshSteps) showDshStep('在干活（没报进度）')
            // 逐句接头到这里才报会话号：续话时对不上就是原会话丢了
            if (event.sessionId) {
              if (input.resume && event.sessionId !== input.resume.id) return end({ 状态: '失败', 错误: '原来的会话接不上了' })
              remember(event.sessionId)
              try {
                this.usage?.noteSession({ 员工: input.employee, 文件夹: employee.dir, 大脑: kind, 会话号: event.sessionId, 来路: '后台帮手', 活编号: input.uuid })
              } catch {
                // 用量的会话账写不下也不挡这一件活
              }
            }
            break
          case 'turn-end':
            if (sent && (!turn || event.turnId === turn)) end(event)
            break
          case 'error':
            if (connectionError(event.message)) networkError = event.message
            log('标记', `大脑报错：${event.message}`)
            break
          case 'session-lost':
            end({ 状态: '失败', 错误: '原来的会话接不上了' })
            break
          case 'exit':
            end({ 状态: '失败', 错误: networkError ?? '原接头断开了' })
            break
        }
      } catch (error) {
        end({ 状态: '失败', 错误: (error as Error).message })
      }
    }

    const launch = async () => {
      // 按「原会话接不上」处理：调度会带上原交代新开一段，还算同一件事
      if (unpicked) throw new Error(`大脑面板里没给这位员工的 ${BRAIN_NAMES[kind]} 选模型，先选好再接着做`)
      if (stale) throw new Error('原来的会话接不上了（换了大脑或模型）')
      brain = this.make(input.employee, kind, watched, token, input.reviewed)
      lane.keyRevision = brain.keyRevision
      brain.onEvent(onEvent)
      const info = await brain.open()
      noteInfo(info)
      if (result) return
      if (!provider && info.登录 === '没登录') throw new Error('大脑没有登录')
      const resume = input.resume?.id
      const attach = await brain.start({
        // 第三方必须在启动时就选对供应商，Claude 接头会核对可用性及实际模型。官方点名仍在发话前核列表。
        cwd: work, instructions: redact(input.instructions), ...(named && !provider ? {} : pick),
        ...(resume ? { resume, requireResume: resume, confirmResume: true } : {})
      })
      if (result) return
      if (resume && (!attach.resumed || (attach.sessionId !== undefined && attach.sessionId !== resume))) throw new Error('原来的会话接不上了')
      if (attach.sessionId) {
        remember(attach.sessionId)
        try {
          this.usage?.noteSession({ 员工: input.employee, 文件夹: employee.dir, 大脑: kind, 会话号: attach.sessionId, 来路: '后台帮手', 活编号: input.uuid })
        } catch {
          // 用量的会话账写不下也不挡这一件活
        }
      }
      if (!sameEmployee()) throw new Error('员工文件夹已经换了')
      // 帮手用什么模型、思考等级由 Crewdeck 定死：和这位员工本人在大脑面板选的一样（主对话每轮也这样设）。
      // 设不上就不发话，不悄悄落回各家默认模型（曾因此走了别的计费账户）。
      // 发话前读最新的面板设置：接头启动这一会儿里改选了也跟上
      if (brain.setTurnSettings) {
        const latest = readPick()
        if (provider && latest.思考 && !PRESETS[provider.providerId].efforts.includes(latest.思考)) {
          throw new Error(`${PRESETS[provider.providerId].name} 不支持思考等级 ${latest.思考}，这件没开工`)
        }
        // 启动这一会儿面板里把模型清空了：交给别的大脑的活照样不接（不落回它的默认模型）
        if (!named && kind !== primary && !latest.模型) throw new Error(`大脑面板里没给这位员工的 ${BRAIN_NAMES[kind]} 选模型，先选好再接着做`)
        const noList = () => new Error(`这次没拿到 ${BRAIN_NAMES[kind]} 的可选模型列表，派活点名的模型 ${named!.模型} 核不了，这件没开工；过一会儿再派，或者交给别的大脑`)
        let claude = kind === 'claude' && this.claudeModels ? this.claudeModels() : undefined
        // 点名了 Claude 的模型、却从没问到过它的列表（比如 Crewdeck 开着时才装好 Claude Code）：先问一次，问不到才按兜底那几个核
        if (named && !provider && claude && !claude.问到 && this.askClaude) {
          await this.askClaude().catch(() => undefined)
          if (result) return
          claude = this.claudeModels!()
        }
        // 点名的一定按这家报的列表核过才发：Claude 没问到列表时按兜底那几个核；Codex 这次没列出来就不开工
        if (named && kind === 'codex' && !listed?.length) throw noList()
        const fit = claude ? fitClaudePick(latest, named ? { ...claude, 问到: true } : claude) : { pick: latest, gone: {} }
        versions = claude?.版本
        gone = fit.gone
        try {
          await brain.setTurnSettings(fit.pick, () => !!result)
          settings = fit.pick
        } catch (error) {
          if (named && /没有(?:返回|报)可用的模型/.test((error as Error).message)) throw noList()
          throw error
        }
        // 选的下架了：帮手不落回默认（防止走到别的计费账户），停下说清
        if (named && (gone.模型 || gone.思考)) throw new Error(this.namedMiss(kind, named, gone, claude?.列表 ?? listed))
        const what = gone.模型 ? `模型 ${gone.模型}` : gone.思考 ? `思考等级 ${gone.思考}` : ''
        if (what) throw new Error(`大脑面板里给这位员工的 ${BRAIN_NAMES[kind]} 选的${what} 已下架，先请老板在大脑面板改选再接着做`)
      }
      if (result) return
      // 等设置的这一会儿员工文件夹可能被挪走：发话前再核一次
      if (!sameEmployee()) throw new Error('员工文件夹已经换了')
      if (connectivity.blocked) {
        offline = true
        return end({ 状态: '失败', 错误: '网络断了，等网络恢复' })
      }
      log('你', input.prompt)
      log('标记', '开始')
      sent = true
      const receipt = await brain.send(redact(input.prompt))
      recordModel()
      turn ??= receipt.turnId
      if (receipt.送达未确认) throw new Error('子活送达未确认')
    }

    lane.done = (async () => {
      const launchDone = launch().catch((error: Error) => end({ 状态: '失败', 错误: error.message }))
      const answer = await ended
      this.processes.collect()
      brain?.close()
      await launchDone
      const exited = await this.processes.drain(token)
      lane.draining = true
      if (exited) lane.releaseAt = this.now() + EXIT_GRACE_MS
      if (answer.状态 !== '完成') {
        for (const text of partial.values()) if (text.trim()) log('员工', `${text}（没说完）`)
        if (!sent) log('标记', '开始')
        // 先按实际接入翻译，避免第三方认证失败被说成需要登录官方账号。
        const why = answer.错误 && (provider || kind === 'agy')
          ? friendlyBrainError(answer.错误, { 脑: kind, 供应商: provider && PRESETS[provider.providerId].name }) : answer.错误
        log('标记', `这一轮没做成：${why ?? '子活已停下'}`)
      }
      log('标记', '结束')
      const tail = sameEmployee() ? readTail(dir) : []
      const entries = tail.filter((e) => e.序号 > start)
      const round = entries.some((e) => e.类 === '标记' && e.内容 === '开始')
        ? entries
        : sameEmployee() ? readLog(dir).entries.filter((e) => e.序号 > start) : []
      return {
        offline, selectedModel: settings.模型 ?? '',
        unsent: !sent,
        normal: answer.状态 === '完成' && sameEmployee(),
        // 第三方 Claude 不保存转录，续做要带原交代重开，不能把这个号交给官方。
        session: provider ? undefined : session,
        outcome: turnOutcome(round) ?? { 结果: '出错停住', 一句: answer.错误 ?? '子活没正常收尾' },
        text: String(round.findLast((e) => e.类 === '员工')?.内容 ?? ''),
        exited,
        released
      }
    })()
    return lane.done
  }
}
