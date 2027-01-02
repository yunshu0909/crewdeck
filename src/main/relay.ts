import { connectivity, connectionError, WAIT_START } from './connectivity'
import { capped, OLD_WRITER, startTime, waitGone, waitConnection, withTimeout } from './brains/lifecycle'
import { Halted, orStopped, stopWaiting, type Waiting } from './brains/give-up'
export { waitGone }
import { chatQuota } from '../shared/chatQuota'
import { quotaPreview } from './quota'
import { lastAvailable, noteAvailable } from './quota/available'
import { PRESETS, type ProviderId } from './provider/presets'
import { keyTail, type KeyRequest } from '../shared/api-keys'
import { keyRequest } from './api-keys/request'
import type { ApiKeys } from './api-keys/store'
import { hasProtectedKeys, maskKeys, safeStream } from './api-keys/mask'
import { restricted, SharingScope } from './continuity/sharing'
import { prepareWork, type WorkTurn } from './continuity/prepare'
import { proofFor } from './continuity/records'
import { brainSettingsProblem, readBrainSettings, validateBrainSetting, type BrainSetting } from './employees/brain-settings'
import fs from 'node:fs'
import path from 'node:path'
import { parsePick, ProviderSwitch } from './provider/guard'
import { ProviderVerificationError } from './provider/verify'
import { BRAIN_IDS, BRAIN_NAMES, type BrainId, type CloneCloseResult, type Live, type LogEntry, type QueuedMessage, type SubmitResult, type SwitchRoute, type WorkStatus } from '../shared/types'
import { Broker, type Card } from './approvals/broker'
import { rosterForTurn } from './helpers/history'
import { changedInstructionNotice, fingerprintsOfSections, employeeSections, renderInstructions } from './brains/instructions'
import { clearSession, loadSession, saveSession, sessionOlderThanFolder, sessionWasZCode } from './brains/sessions'
import { MissingResume, SendRejected, type AskAnswer, type Brain, type BrainEvent, type BrainInfo } from './brains/types'
import { versionOf, type BrainRefresh } from './brains/refresh'
import { fitClaudePick, type ClaudeChoices } from './brains/claude-models'
import { backupReport, hasPendingReport, logRest, recoverPartialFile } from './conversation/partial'
import { appendEntry, lastSeq, markInterruptedIfNeeded, readLog, readTail, readWhole, startSegment } from './conversation/log'
import { MASK, Secrets, hide, hideStream, hideText, redact, redactDeep, scrub, scrubText } from './conversation/redact'
import crypto from 'node:crypto'
import os from 'node:os'
import { forgetGuard, userOnlyFiles } from './employees/guard'
import { listEmployees, readEmployee, type EmployeeRecord } from './employees/store'
import { preserveCloneSessions } from './usage/ledger'
import { ingestReceipts } from './usage/receipts'
import { addWorkNote } from './memory/store'
import { beginPage, commitMemory, openingMemory, recoverPages, rememberPage, type PageSession } from './memory/long-page'
import { DailySummaries } from './memory/daily'
import { FirstPages } from './memory/first-page'
import {
  closeClone as commitCloneClose, clonesForRemoval, findClone, interruptedRemovals, isClone,
  listClones, markOwnerRemoval, rememberCloneArchive, rememberCloneOwner, rememberCloneSessionByIdentity, settleOwnerRemoval, syncCloneArchives, syncCloneAttributions, type CloneTarget
} from './clones/store'
import { cloneRecord, conversationDirOf } from './conversation/target'
import { employeeDirOf, resolveWorkDir, type Place } from './paths'
import { workDirOf } from './employees/work-dir'
import { codexConfigStamps } from './brains/codex-config'
import { chatNow, chatSession, forgetNewChat, openNewChat, settleHalf, settleNewChat, talked, withKept, type KeptModel } from './conversation/new-chat'
import { keepUnlogged, restoreUnlogged } from './conversation/unlogged-answers'
import { chats } from '../shared/new-chat'
import { swapMark } from '../shared/model-swap'
import { assertUsable, decideLongPage, chiefOf, openClone as createClone } from './service'
import { appendInside, readInside } from './employees/writer'
import { allowedBrains, clearPendingHandoff, clearZCodeNotice, currentBrainInfo, employeeIdentity, finishSwitchSettings, forgetCurrentBrain, pendingHandoff, setCurrentBrain, verifiedExternalHandoff } from './brains/current'
import { forgetNotice, hasHistory, isMoved, noticeEmployee } from './employees/moved'
import { buildHandoff, forBrain, localEntry, portableOf, writeHandoff } from './handoff/build'
import { prepareSwitchHandoff } from './handoff/switch'
import { WAIT_CHAT, turnOutcome, friendlyBrainError, plainLine, type TurnOutcome } from '../shared/outcome'
import { deliveryStatus, RECEIPT } from '../shared/choice'
import { atOnce, readCard, readPick } from './pick-choice'
import { attachmentPath, checkAttachments, removeStored, storeAttachments } from './attachments'
import { forgetLook } from './employees/look'
import { forgetRoutines } from './routines/scheduler'
import type { AttachFile } from './brains/attach'
import type { UsageHooks } from './usage/types'
import { messageText, SendQueue, type QueueItem } from './send-queue'
import { tasksEnabled, tasksOn } from './tasks/enabled'
import { hasPublic, isSilence, publicText, saidSilence } from './tasks/silence'
import { settleTaskInput, taskInput, type TaskNotices } from './tasks/notices'
import { InternalWork } from './internal-work'
import type { StuckReminder, TaskReport, TaskScheduler, TaskTurn } from './tasks/scheduler'
import { forgetLogin, setReady, WAIT_FILE, WaitHub, WaitStats } from './brains/wait'
import { BrainPids } from './brains/pids'
import { externalModel, handoffWriters, noteCandidate, openSwitchCandidate, previewExternal, confirmSwitch, sameReceiver, switchRoute } from './handoff/route'

// 带话：你说一句 → 叫员工的大脑 → 把它说的、做的、要确认的原样记下、原样递给你。
// 壳从不替你答；大脑断了就标「被打断」，不自动重跑。

/** 推给页面的实时消息（流式的字、正在跑的命令、状态变化、新记下的一条）。 */
export type LiveEvent =
  | Omit<Extract<Live, { t: 'clone-deferred' }>, '员工'>
  | Omit<Extract<Live, { t: 'clone-closed' }>, '员工'>
  | Omit<Extract<Live, { t: 'clone-error' }>, '员工'>
  | { t: 'delta'; itemId: string; text: string; replace?: boolean }
  | { t: 'step-start'; itemId: string; 种类: string; 标题: string }
  | { t: 'step-output'; itemId: string; text: string }
  | { t: 'entry'; entry: LogEntry }
  | Omit<Extract<Live, { t: 'status' }>, '员工'>
  | { t: 'queue'; 队列: QueuedMessage[]; 等你回答: boolean }
  | { t: 'info'; info: BrainInfo }
  | { t: 'turn'; 结果: TurnOutcome; 不通知?: boolean }
  | { t: 'notice-turn'; 结果: TurnOutcome; 开始: number; 例行?: string; 汇报?: TaskReport[]; 只清停住?: boolean }
  | { t: 'notice-reply'; 序号: number; 重试开始?: number; 截至?: number; 只清停住?: boolean }

class RecordedSendError extends Error {
  constructor(readonly entry: LogEntry, reason: string) { super(reason) }
}

export type RelayStatus = WorkStatus
export type RelayEmit = (employee: string, e: LiveEvent) => void

/** 主进程自己发的话带什么：例行任务（到点替老板发），或者草稿检查（不是老板说的）。 */
type TurnMeta = NonNullable<LogEntry['例行任务']> | { 草稿检查: { 说明?: string } }
export type MakeBrain = (employee: string, brain: BrainId) => Brain

/** 点了「停下」多久大脑还不停，就关掉它。 */
export const STOP_TIMEOUT_MS = 10000

const INTERNAL_WAIT_MS = 2500

interface InternalTurn {
  words: string[]
  public: boolean
  stuckReminder?: StuckReminder
}

interface Runtime extends Waiting {
  /** 这一句设置时大脑报的「没用上」（下架了）。 */
  turnGone?: { 模型?: string; 思考?: string }
  /** 已经在对话里说过下架的值（大脑:模型/思考:值），回到列表里就去掉，再下架会再说。 */
  delistedSaid?: Set<string>
  notices?: TaskNotices
  internal?: InternalTurn
  taskTurn?: TaskTurn
  taskDispatched?: boolean
  taskReports?: TaskReport[]
  routineNotice?: string
  draftCheck?: boolean
  dir: string
  info?: BrainInfo
  kept?: KeptModel
  turnProvider?: ProviderId
  providerFailure?: ProviderVerificationError
  turnSentAt?: number
  quotaNotices: Map<BrainId | ProviderId, number>
  missingResume?: string
  confirmSession?: (sessionId: string) => void
  page?: PageSession
  ownerDir?: string
  ownerId?: string
  deferredClose?: boolean
  stepCount?: number
  lastStep?: string
  /** 起这个大脑时的设置；设置变了就关掉、下一句按新设置重起。 */
  configKey?: string
  launchStamp?: string
  launchVersion?: string
  upgrade?: { kind: BrainId; retiringPid?: number; marker?: string }
  /** 正在起大脑（握手、查登录）：预启动和发话共用这一次，不重复起。 */
  opening?: Promise<Brain>; unreachable?: boolean // 现在这家最近一次没连上（换大脑时不找它写交接）；连上或换了别家就清掉
  turnOpen: boolean
  sending?: boolean
  queue?: SendQueue
  queueSending?: string
  networkTurn?: { 目标: string; 接收方: string; 次数: number; 盯?: string; error?: string }
  queueStart?: number
  queueUncertain?: boolean
  buffered?: BrainEvent[]
  turnId?: string
  /** 这一轮结束得比点选项的确认早：结果先不推，等提交有结果再推、再通知。 */
  outcomeDeferred?: boolean
  stopping: boolean; /** 点停下时框里已经有新写的：没发出去的那句留在对话里。 */ keepUnsent?: boolean
  stopTimer?: NodeJS.Timeout
  /** 屏幕上流出来、还没说完的话；正在跑、还没结束的命令。停下或断了时照实记下。 */
  keyDraft?: KeyRequest
  keyCard?: KeyRequest
  savingKey?: boolean
  partial: Map<string, string>
  running: Map<string, { 种类: string; 标题: string }>
  /** 你答过的保密值：之后它在任何记录里出现（比如大脑照念一遍）都打掉。 */
  secrets: Secrets
  /** 回答已经送给大脑、但记录没写进去的卡：窗口照实显示你的回答，下次启动补记。 */
  unlogged: Map<string, string>
  /** 这一轮里有记录没写进去。 */
  logFailed?: boolean
  /** 起这个运行记录时员工文件夹的身份：同名换人后不接前任的会话和半截内容。 */
  身份: string
  /** 这一轮记下前最后一条对话的序号。重开接头时也沿用同一位置。 */
  beforeTurn?: number
  previousModel?: string
  handoffPick?: BrainSetting
  handoffDraft?: { controller: AbortController; provider?: ProviderId }
  /** 正在换大脑：停下不管用、旧大脑的消息不收。 */
  switching?: boolean; switchTo?: string // 正在换去的接收方：换的时候发的话，就是要发给它的
  /** 这次会话带了换大脑时写的交接，第一句发出去后清掉待交接。 */
  handoffSent?: boolean
  /** 开着的这个会话是哪一段对话的（新开对话的号）。发话前对一下，不是现在这段的就放下。 */
  段?: string
  // 完整收轮前不写共用目录。原对话仍在每条消息到达时落盘。
  sharing?: { scope: SharingScope; notes: { text: string; memory: boolean }[] }
  workTurn?: WorkTurn
  workOpening?: { handoff?: string }
  /** 正在删除这位员工：不接新活。 */
  removing?: boolean
  /** 接旧会话时算出的「说明有更新」：下一句话前带上，发成功才清。 */
  说明更新?: string
  /** 这次说明的按节指纹：接旧会话发成功后写进会话文件。 */
  说明指纹?: Record<string, string>
}

const PROGRESS_LINE = /^\s*进度[:：]\s*(.+?)\s*$/

export class Relay {
  private rt = new Map<string, Runtime>()
  private shuttingDown = false
  private recovering = false
  private broker = new Broker()
  /** 正在提交的选项（员工:提问序号）：确认回来之前不接第二次，切走再切回也拦得住。 */
  private picking = new Set<string>()

  private stopTimeoutMs: number
  private trash?: (dir: string) => Promise<void>
  private keys?: ApiKeys
  private refresh?: BrainRefresh
  private tasks?: TaskScheduler
  private usage?: UsageHooks
  private claudeModels?: () => ClaudeChoices; private claudeListed?: () => Promise<boolean>
  private waits: WaitHub
  readonly thinking = (id: string) => !!this.rt.get(id)?.turnOpen && this.waits.thinking(id)
  private pids: BrainPids
  readonly daily: DailySummaries
  readonly firstPages: FirstPages
  readonly selfWork = new InternalWork() // #139 后台活交回后员工自己那一轮在干什么（托盘一行、对话底部那句）

  constructor(
    private place: Place,
    private make: MakeBrain,
    private emit: RelayEmit,
    opts: { makeDaily?: MakeBrain; keys?: ApiKeys; stopTimeoutMs?: number; /** 把一个文件夹挪进废纸篓（真运行是系统废纸篓；测试给临时文件夹）。 */ trash?: (dir: string) => Promise<void>; refresh?: BrainRefresh; tasks?: TaskScheduler; usage?: UsageHooks; /** Claude Code 报的模型列表（下架判断用）。 */ claudeModels?: () => ClaudeChoices;
      /** 等这次问 Claude Code 模型列表问完，问到了没有。 */ claudeListed?: () => Promise<boolean> } = {}
  ) {
    this.stopTimeoutMs = opts.stopTimeoutMs ?? STOP_TIMEOUT_MS
    this.trash = opts.trash
    this.keys = opts.keys
    this.refresh = opts.refresh
    this.tasks = opts.tasks
    this.usage = opts.usage
    this.claudeModels = opts.claudeModels; this.claudeListed = opts.claudeListed
    this.waits = new WaitHub(new WaitStats(path.join(place.state, WAIT_FILE)))
    this.pids = new BrainPids(place.state)
    this.firstPages = new FirstPages(place.state, opts.makeDaily ?? make, id => this.pushStatus(id), this.pids)
    this.daily = new DailySummaries(place, opts.makeDaily ?? make, this.pids, id => this.shuttingDown || this.isRemoving(id))
  }

  retryPage(id: string, auto = false) {
    if (this.shuttingDown || this.isRemoving(id)) return
    const rec = assertUsable(this.place, id)
    const brain = this.rt.get(id)?.brain
    const applied = brain?.id === this.effective(rec).脑 ? brain.appliedSetting : undefined
    this.firstPages.schedule(rec, this.workDir(rec), auto ? 'auto' : 'manual', applied)
  }

  reviewPage(id: string, token: unknown, use: unknown) {
    const result = decideLongPage(this.place, id, token, use)
    this.pushStatus(id)
    return result
  }

  keyCard(id: string) {
    const r = this.rt.get(id)
    return r && r.身份 === employeeIdentity(r.dir) ? r.keyCard : undefined
  }

  keysPending(revision: number) {
    return [...this.rt.values()].some(r => r.brain && (r.brain.keyRevision ?? 0) < revision)
  }

  keysChanged() {
    for (const [id, r] of this.rt) this.refreshKeys(id, r)
  }

  private refreshKeys(id: string, r: Runtime) {
    if (!this.keys || !r.brain || r.brain.keyRevision === undefined || r.brain.keyRevision === this.keys.revision || r.switching ||
        r.sending || r.turnOpen || r.removing || this.shuttingDown || r.opening) return
    // 旧会话仍在磁盘，下次发话照常接回。不能让旧进程继续带着已删的变量。
    const old = r.brain
    r.brain = undefined
    r.sessionId = undefined
    r.info = undefined
    old.close()
    if (!r.keyCard && !r.upgrade) void this.prepare(id).catch(() => undefined)
  }

  async answerKey(id: string, card: unknown, secret?: unknown) {
    const r = this.rt.get(id)
    const request = this.keyCard(id)
    if (!r || !this.keys || !request || request.id !== card || r.savingKey || r.removing)
      throw new Error('这张卡已处理')
    r.savingKey = true
    let reply = '老板没存'
    try {
      if (secret !== undefined) {
        if (typeof secret !== 'string') throw new Error('请粘贴密钥')
        const rec = assertUsable(this.place, id)
        const row = await this.keys.save({ ...request, by: rec.config!.名字, secret })
        reply = '已存：' + row.name + ' · ' + row.variable + ' · ' + keyTail(row.tail) + ' · 所有员工可用'
        this.keysChanged()
      }
      if (this.keyCard(id) !== request) return
      r.keyCard = undefined
      try {
        await this.send(id, reply)
      } catch {
        this.mark(id, reply + '。大脑没接上，请再发一句。')
        this.pushStatus(id)
      }
    } finally {
      r.savingKey = false
    }
  }

  dismissKeyCards() {
    for (const [id, r] of this.rt) {
      if (r.keyCard && !r.savingKey) void this.answerKey(id, r.keyCard.id).catch(() => undefined)
    }
  }

  checkBrainVersions(): void {
    const kinds = new Set<BrainId>()
    for (const r of this.rt.values()) if (r.brain?.pid) kinds.add(r.brain.id)
    for (const kind of kinds) this.refresh?.check(kind)
  }

  status(id: string): RelayStatus {
    if (this.rt.get(id)?.keyCard || this.broker.pending(id).length) return '等你确认'
    const r = this.rt.get(id)
    return r?.internal && !r.internal.public ? '在看后台的活' : r?.turnOpen || r?.sending || r?.outcomeDeferred ? '在干活' : '空闲'
  }
  going(id: string): boolean { return this.status(id) !== '空闲' && !this.rt.get(id)?.stopping } // 这一轮还开着、没被叫停

  /** 这会儿没空下来的员工（在干活、在等你确认）：退出前问一句用。 */
  busy(): string[] {
    return [...this.rt.keys()].filter((id) => this.status(id) !== '空闲')
  }

  /** 回答已送出、记录没写进去的卡和你的回答。 */
  unloggedAnswers(id: string): Record<string, string> {
    return Object.fromEntries(this.rt.get(id)?.unlogged ?? [])
  }

  private unloggedFile(dir: string): string {
    return this.partialFile(dir).replace(`${path.sep}半截${path.sep}`, `${path.sep}未记下的回答${path.sep}`)
  }

  /** 还在等你的卡（页面据此决定哪张卡显示按钮）。 */
  pendingCards(id: string): string[] {
    return this.broker.pending(id).map((c) => c.卡)
  }

  info(id: string): BrainInfo | undefined {
    const r = this.rt.get(id)
    if (!r?.info) return undefined
    if (r.info.登录 === '没登录') {
      // 选了第三方 Claude 模型的员工：官方 Claude 没登录不影响这条接入（Key 由接入那边管）。
      // 这里若返回 undefined，每次回到空闲、界面查状态都会重探、把现有第三方会话关掉，下一句就新开。
      try {
        const rec = assertUsable(this.place, id)
        if (this.effective(rec).脑 === 'claude' && parsePick(readBrainSettings(rec.dir).claude?.模型)) return r.info
      } catch {
        // 读不出就照旧当没登录
      }
      return undefined // 没登录的不留着：下次选中、回到窗口时重新看一眼（你可能刚在终端登录好）
    }
    try {
      const rec = assertUsable(this.place, id)
      // 同一个编号的文件夹已经换成别人（同名删了又建）：旧实例的信息不算，让 runtime 按身份清掉
      if (r.身份 !== employeeIdentity(rec.dir)) return undefined
      if (this.effective(rec).脑 !== r.info.脑 || r.configKey !== this.configKey(rec)) return undefined // 大脑或设置换了：旧的信息不算，重看一眼
    } catch {
      return undefined
    }
    return this.shownInfo(r, r.info)
  }

  private shownInfo = (r: Runtime, info: BrainInfo) => r.kept ? withKept(info, r.kept, readBrainSettings(r.dir).claude?.模型) : info

  private runtime(id: string, dir: string): Runtime {
    const 身份 = employeeIdentity(dir)
    let r = this.rt.get(id)
    if (r && r.身份 !== 身份) {
      // 同一个名字的文件夹被换成了新员工：旧大脑、旧会话、旧半截、旧卡都不留给新人
      const timer = this.partialTimers.get(r)
      if (timer) clearTimeout(timer)
      this.partialTimers.delete(r)
      if (r.stopTimer) clearTimeout(r.stopTimer)
      clearTimeout(r.notices?.timer)
      r.page?.turn?.finish()
      r.brain?.close()
      this.forgetPid(id)
      this.broker.expire((c) => c.员工 === id)
      for (const f of [this.partialFile(dir), `${this.partialFile(dir)}.补记中`, this.unloggedFile(dir)]) {
        try {
          fs.rmSync(f, { force: true })
        } catch {
          // 删不掉也不会把它当成新人的
        }
      }
      this.rt.delete(id)
      r = undefined
    }
    if (!r) {
      r = { dir, 身份, quotaNotices: new Map(), turnOpen: false, stopping: false, partial: new Map(), running: new Map(), secrets: new Secrets(), unlogged: new Map() }
      this.rt.set(id, r)
      this.pushStatus(id)
      try { this.halfChat(id, r) } catch { /* 发话前还会再补，补不上那句就不发 */ }
    }
    return r
  }

  /** 记一条进对话并推给窗口；shown 是给你看的那份（卡上的目录用大脑报的原样真路径），不给就照记下的推（卡上目录换回真路径）。 */
  /** 结构化的标记不切轮，不触发未读、待办或系统通知。 */
  commandNote(id: string, note: { 主句: string; 后文: string; 失败: boolean }) {
    this.runtime(id, conversationDirOf(this.place, id))
    this.log(id, '标记', { 命令递话: note })
  }

  /** 调度自己的记事（例行任务没跑成、被打断）：不看这位员工现在能不能说话，直接记一笔并推给窗口。 */
  mark(id: string, text: string): void {
    const dir = conversationDirOf(this.place, id)
    this.runtime(id, dir)
    this.log(id, '标记', text)
  }

  /** 在员工的对话里记一笔（比如你打开了哪一版验收页）。 */
  note(id: string, text: string): void {
    const rec = assertUsable(this.place, id)
    this.runtime(id, rec.dir)
    this.log(id, '标记', text)
  }

  /** 额度先于大脑报错用完时，在当前对话记一次。面板里看其他家不写记录。 */
  noteQuota(id: string, brain: unknown): void {
    const r = this.rt.get(id)
    if (!r?.info || r.info.脑 !== brain || r.removing || r.switching || this.status(id) !== '空闲') return
    const kind = r.info.脑
    if (kind === 'dsh' || !this.info(id) || externalModel(kind, readBrainSettings(r.dir)[kind] ?? {}, r.info)) return
    const quota = this.currentChatQuota(kind)
    if (quota?.level !== 'out' || this.quotaAlreadyNoted(r, kind)) return
    const snapshot = { 脑: kind, 刷新于: quota.reset }
    const entry = this.log(id, '标记', BRAIN_NAMES[kind] + ' 额度已用完', undefined, { 额度用完: snapshot })
    r.quotaNotices.set(kind, Date.parse(entry.时间))
  }

  /** 成功发过话后，旧的零余额不能再触发提示，也不能拿来给下一次报错填刷新时间。 */
  private currentChatQuota(brain: BrainId) {
    const card = quotaPreview(brain).卡
    if (card?.状态 === '有数' && card.时刻 >= lastAvailable(brain)) return chatQuota(card, Date.now())
  }

  /** 查询和报错共用同一条提醒。刷新时间补齐、改变、过期都不能证明额度已经恢复。 */
  private quotaAlreadyNoted(r: Runtime, brain: BrainId, provider?: ProviderId): boolean {
    const key = provider ?? brain
    const notices = r.quotaNotices
    if (!notices.has(key)) {
      const last = readTail(r.dir).findLast(e => e.额度用完?.脑 === brain && e.额度用完.供应商 === provider)
      notices.set(key, last ? Date.parse(last.时间) : 0)
    }
    const at = notices.get(key)!
    return at > 0 && lastAvailable(key) <= at
  }

  private log(id: string, kind: LogEntry['类'], content: unknown, shown?: unknown, extra: Parameters<typeof appendEntry>[4] = {}): LogEntry {
    const r = this.rt.get(id)
    if (!r || r.身份 !== employeeIdentity(r.dir)) throw new Error('员工不在')
    let entry: LogEntry
    try {
      const known = !(kind === '标记' && typeof content === 'string' && RECEIPT.test(content)) && r.secrets.size + r.secrets.短.size, clean = kind === '你' ? scrub : hide // 你自己打的话还要原样发给大脑，短的不打
      const safeExtra = known
        ? {
            ...extra,
            ...(extra.附件 ? { 附件: scrub(extra.附件, r.secrets) as typeof extra.附件 } : {}),
            ...(extra.选择 ? { 选择: clean(extra.选择, r.secrets) as typeof extra.选择 } : {}),
            // 原始报错里也可能回显你答过的保密值：和正文一样先打掉再落盘。
            ...(extra.原文 ? { 原文: clean(extra.原文, r.secrets) as string } : {})
          }
        : extra
      // 旧版的「外部模型」是隔离标记。只在读取旧记录时识别，新回合统一按分享范围处理。
      entry = appendEntry(r.dir, kind, known ? clean(content, r.secrets) : content, undefined, safeExtra)
    } catch (err) {
      // 半截内容（员工的话、没跑完的命令）没记进去：收尾时备份留着，下次补；别的记录写失败不影响备份
      if (kind === '员工' || (kind === '过程' && (content as { 结果?: string })?.结果 === '没跑完')) r.logFailed = true
      throw err
    }
    if (kind === '员工' || kind === '你') this.observeSharing(r, content, kind === '员工')
    if (r.workTurn && kind === '员工') r.workTurn.last = entry
    if (r.workTurn && kind === '你') r.workTurn.question = entry
    this.emit(id, { t: 'entry', entry: shown === undefined ? localEntry(entry, r.dir, this.place.root) : { ...entry, 内容: redactDeep(hide(shown, r.secrets)) } })
    return entry
  }

  private pushStatus(id: string, 发送预览?: string, 连接供应商?: string, retry = false): void {
    const current = this.rt.get(id)
    if (!current?.internal || current.internal.public) this.selfWork.end(id) // #139 这一轮结束或员工开口：员工自己那一行去掉
    if (current && this.keys?.revision) this.refreshKeys(id, current)
    // Claude 默认模型只写入消息就返回，等它自己报出模型才算醒了。
    const waiting = current?.turnOpen && current.brain?.id === 'claude' && !current.turnProvider && !current.info?.模型
    const preview = 发送预览 && { 发送预览: redact(this.scrubFor(id, 发送预览, '原话')) }
    const { active, ...wait } = current?.turnOpen ? this.waits.status(id) : { active: false } // #118：有等待行时照真实步骤画，不再只写「正在叫醒大脑」
    this.emit(id, { t: 'status', 状态: this.status(id), 连接供应商, 唤醒中: active ? !!wait.等待 : preview || retry ? !current?.brain || !current.sessionId : waiting, ...preview, ...wait })
  }

  /** 这台机器第一次碰这个员工（选中、发话、换大脑）：文件夹里已经有过往的，是搬来的（新开会话时交接要点写「搬家」）。 */
  private notice(rec: EmployeeRecord): void {
    noticeEmployee(this.place.state, rec.dir, hasHistory(rec.dir), loadSession(this.place.state, rec.dir) !== undefined)
  }

  /** 现在实际用的大脑：换过大脑的用换的。权限一律全开（什么事要问你由员工自己的说明和插件定）。 */
  /** 员工写的字要给人看、要存下来，都过这一道（长短保密值都打）。'原话'：要照样发给大脑或拿来跑的，短的不碰；'reference'：文件位置。 */
  scrubFor(id: string, text: string, mode?: 'reference' | '原话'): string {
    const r = this.rt.get(id)
    return maskKeys(!r ? text : mode ? scrubText(text, r.secrets) : hideText(text, r.secrets), mode === 'reference' ? mode : undefined)
  }

  effective(rec: EmployeeRecord): { 脑: BrainId; 说明ZCode: boolean; 搬来的: boolean; 能换: BrainId[] } {
    const cfg = rec.config!
    const info = currentBrainInfo(this.place.state, rec.dir, cfg)
    return { 脑: info.脑, 说明ZCode: info.说明ZCode, 搬来的: isMoved(this.place.state, rec.dir), 能换: allowedBrains(cfg) }
  }

  private configKey(rec: EmployeeRecord): string {
    const eff = rec.config ? this.effective(rec) : undefined
    const stamps = eff?.脑 === 'codex' ? codexConfigStamps(rec.config ? resolveWorkDir(rec.config.工作目录, this.place.root) : undefined) : []
    return JSON.stringify([rec.config, rec.whoami, userOnlyFiles(rec.clone?.ownerDir ?? rec.dir), stamps, eff?.脑])
  }

  private workDir(rec: EmployeeRecord): string {
    return workDirOf(this.place, rec)
  }

  /** Antigravity 起不来的原因（没装、起不来）：面板直接说怎么装，不只写「还没起」。 */
  private agyDown = new Map<string, string>()

  /** 这位员工现在用 Antigravity、上次起不来的原因；起来了就没有。 */
  startError(id: string): string | undefined {
    return this.agyDown.get(id)
  }

  /** 选中员工时就起大脑看一眼程序、版本、登录方式（不开会话、不花额度）。 */
  async prepare(id: string): Promise<BrainInfo | undefined> {
    let rec: EmployeeRecord
    try {
      rec = assertUsable(this.place, id)
      this.notice(rec)
    } catch {
      return undefined
    }
    const r = this.runtime(id, rec.dir)
    if (r.removing) return undefined
    if (this.status(id) !== '空闲') return r.info // 这一轮还在干：不换大脑，设置的改动等这一轮结束再生效
    // 正在起的那一次可能是换主脑之前的大脑：等它起完再看对不对得上，对不上重起
    if (r.opening) await r.opening.catch(() => undefined)
    if (r.removing) return undefined
    if (this.status(id) !== '空闲' || r.upgrade) return r.info
    if (r.brain && this.info(id)) return this.info(id)
    try {
      await this.openBrain(id, r, rec)
      this.agyDown.delete(id)
    } catch (err) {
      if (this.effective(rec).脑 === 'agy' && !(err instanceof Halted)) this.agyDown.set(id, (err as Error).message)
      return undefined
    }
    try {
      // 不发话先问一次它支持什么：DeepSeek Harness 靠这个把桌面版接的供应商列进下拉。
      // 有旧会话就顺手接回来问，面板显示的才是这段对话实际在用的供应商；问不到就仍用静态名单。
      const work = this.workDir(rec)
      this.firstPages.schedule(rec, work, 'auto')
      const last = chatSession(this.place.state, rec.dir)
      const resume = !last?.已失效 && last?.脑 === this.effective(rec).脑 && (!last.工作目录 || last.工作目录 === work) ? last.会话 : undefined
      if (r.brain?.probe) await r.brain.probe(work, resume)
      if (r.brain?.probe) setReady(r.brain, 'session', true) // #118 R1b：空会话已开好，发第一句时不再画「准备对话」
    } catch {
      // 静态名单照用
    }
    if (r.brain?.prewarm) void this.prewarmSession(id, r, rec).catch(() => undefined)
    return this.info(id) ?? r.info
  }

  /** 向这位员工现在的大脑问这个模型支持哪些思考档位（只有 DeepSeek Harness 能问）；问不到返回 undefined，不把错抛给页面。 */
  async effortsFor(id: string, model?: string): Promise<string[] | undefined> {
    if (!model) return undefined
    let rec: EmployeeRecord
    try {
      rec = assertUsable(this.place, id)
    } catch {
      return undefined
    }
    if (this.effective(rec).脑 !== 'dsh') return undefined
    try {
      const r = this.rt.get(id)
      if (!r?.brain || !this.info(id)) {
        if (!(await this.prepare(id))) return undefined
      }
      const brain = this.rt.get(id)?.brain
      if (!brain?.effortsFor) return undefined
      const work = this.workDir(rec)
      // 目录里还没有这个模型：可能还没接上旧会话/还没问到，再问一次供应商目录
      if (!this.rt.get(id)?.info?.可选模型?.some((m) => m.id === model)) {
        const last = chatSession(this.place.state, rec.dir)
        const resume = !last?.已失效 && last?.脑 === 'dsh' && (!last.工作目录 || last.工作目录 === work) ? last.会话 : undefined
        await brain.probe?.(work, resume)
      }
      return await brain.effortsFor(model, work)
    } catch {
      return undefined
    }
  }

  /** 起大脑、握手、查登录。正在起的就等那一次；查到没登录就关掉，下次再查（你登录了重试就行）。 */
  private openBrain(id: string, r: Runtime, rec: EmployeeRecord): Promise<Brain> {
    if (r.opening) return r.opening
    if (r.removing) return Promise.reject(new Error('这位员工正在被删除'))
    if (r.brain) {
      // 主脑换了（员工.json 改了）：旧的那家先关掉
      const old = r.brain
      r.brain = undefined
      old.close()
    }
    const kind = this.effective(rec).脑
    const stamp = this.refresh?.stamp(kind)
    const brain = this.make(id, kind)
    const p = (async () => {
      r.ownerDir = rec.clone?.ownerDir
      r.ownerId = rec.clone?.ownerId
      brain.onEvent((e) => this.onEvent(id, brain, e))
      r.brain = brain
      r.sessionId = undefined
      r.configKey = this.configKey(rec)
      try {
        if (this.waits.opening(id, kind)) this.pushStatus(id)
        r.info = await withTimeout(orStopped(r, brain.open()), 30000, '大脑 30 秒没响应')
        if (this.rt.get(id) !== r || r.removing && isClone(id)) throw new Error('大脑已关掉')
        if (this.waits.opened(id, brain)) this.pushStatus(id)
        r.launchStamp = stamp; r.unreachable = false
        r.launchVersion = this.refresh?.opened(kind, stamp, r.info.版本)
      } catch (err) {
        r.brain = undefined
        if (!(err instanceof Halted)) r.unreachable = true, forgetLogin(kind) // R6：任何一步出错就清掉记着的登录（你停下的不算出错）
        if (this.rt.get(id) === r) this.track(id, brain) // 握手没成就放掉的进程也记着：删除时等它退出
        brain.close()
        throw err
      }
      this.recordPid(id, brain)
      this.emit(id, { t: 'info', info: this.shownInfo(r, r.info) })
      const thirdParty = kind === 'claude' ? parsePick(readBrainSettings(rec.dir).claude?.模型) : undefined
      if (!thirdParty && r.info.登录 === '没登录') {
        r.brain = undefined; r.unreachable = true
        brain.close()
      }
      return brain
    })()
    r.opening = p
    void p.then(() => {
      r.opening = undefined
      this.refreshKeys(id, r)
    }, () => { r.opening = undefined })
    return p
  }

  private async retireForUpgrade(id: string, r: Runtime): Promise<void> {
    const upgrade = r.upgrade!
    if (r.brain) {
      const old = r.brain
      upgrade.retiringPid = old.pid
      r.brain = undefined
      r.sessionId = undefined
      old.close()
    }
    if (!await waitGone(upgrade.retiringPid)) throw new Error('旧版大脑还没退出，请稍后重试')
    this.assertUpgradeTurn(id, r)
    upgrade.retiringPid = undefined
    upgrade.marker = undefined
    this.forgetPid(id)
  }

  private assertUpgradeTurn(id: string, r: Runtime, brain = r.brain): void {
    if (this.rt.get(id) !== r || !r.turnOpen || r.brain !== brain || employeeIdentity(r.dir) !== r.身份)
      throw new Error('这次换新版已中止')
  }

  /** 这位员工正在被删除。 */
  isRemoving(id: string): boolean {
    return !!this.rt.get(id)?.removing
  }

  private taskRuntime(id: string): Runtime | undefined {
    if (this.shuttingDown || !tasksOn()) return
    const rec = assertUsable(this.place, id)
    const kind = this.effective(rec).脑
    if (!tasksEnabled(kind)) return
    const r = this.runtime(id, rec.dir)
    return r.removing ? undefined : r
  }

  /** 由后台调度提交给这位员工。取得主轮发话权时再取这一批资料。 */
  notifyTask(id: string, text: string): void {
    if (!text.trim()) return
    const r = this.taskRuntime(id)
    if (!r) return
    const notices = r.notices ??= { pending: [], wake: false }
    notices.pending.push(text)
    notices.wake = true
    this.releaseQueue(id, r)
  }

  remindStuckTasks(id: string, now: number): void {
    const r = this.taskRuntime(id)
    if (this.recovering || connectivity.blocked || !r || this.status(id) !== '空闲' || r.deferredClose || r.queue?.next() || r.notices?.wake) return
    const reminder = this.tasks?.prepareStuckReminder(id, now)
    if (reminder) void this.sendInternal(id, r, reminder)
  }

  private armInternal(id: string, r: Runtime): void {
    const notices = r.notices
    if (!notices?.wake || notices.timer) return
    notices.timer = setTimeout(() => {
      notices.timer = undefined
      if (this.rt.get(id) !== r || r.身份 !== employeeIdentity(r.dir) || r.removing) return
      if (connectivity.blocked || this.status(id) !== '空闲' || r.queue?.next() || !notices.wake) return
      notices.wake = false
      void this.sendInternal(id, r)
    }, INTERNAL_WAIT_MS)
  }

  private async sendInternal(id: string, r: Runtime, stuckReminder?: StuckReminder): Promise<void> {
    r.internal = { words: [], public: false, stuckReminder }; this.selfWork.start(id)
    r.sending = true
    try {
      const rec = assertUsable(this.place, id)
      if (!tasksEnabled(this.effective(rec).脑)) {
        r.notices = undefined
        return
      }
      await this.sendTurn(id, r, rec, '')
    } catch (err) {
      const raw = (err as Error).message
      if (connectivity.blocked && r.notices) r.notices.wake = true
      this.archiveInternal(r, '失败', this.friendly(r, raw), raw)
    } finally {
      if (!r.turnOpen) {
        r.internal = undefined
        settleTaskInput(r, false)
      }
      r.sending = false
      if (this.rt.get(id) === r && r.身份 === employeeIdentity(r.dir)) this.pushStatus(id)
      this.releaseQueue(id, r)
    }
  }

  private archiveInternal(r: Runtime, 类: string, 内容: unknown, 原文?: string): void {
    if (r.身份 !== employeeIdentity(r.dir)) return
    try {
      const safe = redactDeep(hide(内容, r.secrets))
      const raw = 原文 ? redactDeep(hide(原文, r.secrets)) : undefined
      appendInside(r.dir, '活/内部轮.jsonl', JSON.stringify({ 时间: new Date().toISOString(), 类, 内容: safe, ...(raw ? { 原文: raw } : {}) }) + '\n', { alreadyRedacted: true })
    } catch (err) {
      console.error(`[crewdeck] 内部轮没记下：${(err as Error).message}`)
    }
  }

  private publishInternal(id: string, r: Runtime, choiceText?: string): void {
    const internal = r.internal!
    const silent = saidSilence(internal.words)
    let written = 0
    try {
      this.recoverPartial(r)
      r.queueStart = this.log(id, '标记', '开始').序号
      this.flushPartial(id, r)
      for (const text of internal.words) {
        const spoken = publicText(text, silent)
        if (spoken) this.log(id, '员工', spoken)
        written++
      }
      internal.public = true
    } catch (err) {
      // 「开始」也可能写不进。只备份尚未公开的正文，不能把静默词和内部进度补进对话。
      r.queueUncertain = true
      const missing = internal.words.slice(written).map(t => publicText(t, silent)).filter(Boolean)
      if (choiceText) missing.push(publicText(choiceText, silent))
      if (missing.length) backupReport(this.partialFile(r.dir), r.身份, missing.map(t => hideText(t, r.secrets)))
      throw err
    } finally {
      internal.words = []
    }
    this.pushStatus(id)
  }

  private turnMark(id: string, r: Runtime, text: string, extra?: { 原文?: string; 交接起点?: number }): void {
    if (r.internal && !r.internal.public) this.archiveInternal(r, '标记', text, extra?.原文)
    else {
      const brain = r.info?.脑 ?? r.brain?.id
      if (brain && /^(这一轮没做成|大脑没接上|大脑报错)：额度用完了/.test(text)) {
        // 这里只取已有的数，不让额度查询拖住收尾，也不用官方数替第三方猜时间。
        const provider = brain === 'claude' ? r.turnProvider : undefined
        const quota = provider || brain === 'dsh' ? undefined : this.currentChatQuota(brain)
        const repeated = brain !== 'dsh' && this.quotaAlreadyNoted(r, brain, provider)
        // 即使提示已出现，也要记下这轮失败，让侧栏和重开后的轮次结果保持正确。
        const snapshot: LogEntry['额度用完'] = { 脑: brain, 供应商: provider, 刷新于: quota?.reset, 已提醒: repeated || undefined }
        const entry = this.log(id, '标记', text, undefined, { ...extra, 额度用完: snapshot })
        if (brain !== 'dsh') r.quotaNotices.set(provider ?? brain, Date.parse(entry.时间))
      } else this.log(id, '标记', text, undefined, extra)
    }
  }

  /** 选的模型、思考等级下架了：对话里一行提示。同一个值只说一次；回到列表里（这一句没报它）就忘掉，再下架会再说。 */
  private noteDelisted(id: string, r: Runtime, kind: BrainId, pick: BrainSetting, gone: { 模型?: string; 思考?: string } = {}): void {
    const said = (r.delistedSaid ??= new Set())
    for (const field of ['模型', '思考'] as const) {
      const v = pick[field]
      if (!v) continue
      const key = `${kind}:${field}:${v}`
      if (gone[field] !== v) {
        said.delete(key)
        continue
      }
      if (said.has(key)) continue
      said.add(key)
      this.turnMark(id, r, field === '模型'
        ? `已选的模型 ${v} 已下架，这一句先用 ${BRAIN_NAMES[kind]} 自己的默认模型`
        : `已选的思考等级 ${v} 已下架，这一句先用 ${BRAIN_NAMES[kind]} 自己的思考等级`)
    }
  }

  /** 打开大脑面板时：让这位员工现在的大脑重新问一次能选的模型（空闲时才问，不打断正在干的）。 */
  async refreshModels(id: string): Promise<void> {
    const r = this.rt.get(id)
    if (!r?.brain?.refreshModels || this.status(id) !== '空闲' || r.opening) return
    await withTimeout(r.brain.refreshModels(), 15000, '大脑 15 秒没回列表').catch(() => undefined)
  }

  /** 面板里给这位员工别的 brain 选过模型的显示名（按固定顺序）；额度用完时提示可以换过去。 */
  private otherBrainNames(r: Runtime): string[] {
    try {
      const settings = readBrainSettings(r.dir)
      return BRAIN_IDS.filter((b) => b !== r.info?.脑 && settings[b]?.模型).map((b) => BRAIN_NAMES[b])
    } catch {
      return []
    }
  }

  /** 大脑报错换成给人看的话：写锁、额度用完、登录失效说中文，能换的别的大脑一并提示。 */
  private friendly(r: Runtime, raw: string): string {
    const provider = r.brain?.provider
    const 供应商 = provider ? PRESETS[provider as ProviderId]?.name ?? provider : undefined
    return friendlyBrainError(raw, { 别的大脑: this.otherBrainNames(r), 脑: r.info?.脑, ...(供应商 ? { 供应商 } : {}) })
  }

  /** 老板在员工这一轮里答了话：让托盘把「等你回答」改回老板答过。 */
  private bossAnswered(id: string, rec: EmployeeRecord, texts: readonly string[] = []): void {
    if (!this.tasks) return
    let work: string | undefined
    try { work = this.workDir(rec) } catch { work = undefined }
    try {
      this.tasks.answered({ employee: id, dir: rec.dir, brain: this.effective(rec).脑, ...(work ? { work } : {}) }, texts)
    } catch {
      // 托盘记号清不掉不影响这一轮继续
    }
  }

  private queueFor(r: Runtime): SendQueue {
    return r.queue ??= new SendQueue(this.place.state, r.dir, r.身份)
  }

  questionSeq(id: string): number | undefined {
    return this.queueFor(this.runtime(id, conversationDirOf(this.place, id))).questionSeq
  }

  queueState(id: string): { 队列: QueuedMessage[]; 等你回答: boolean } {
    try {
      const q = this.queueFor(this.runtime(id, conversationDirOf(this.place, id)))
      return { 队列: q.snapshot(), 等你回答: q.waiting }
    } catch {
      return { 队列: [], 等你回答: false }
    }
  }

  routineWaiting(id: string, urgent = false): boolean { // urgent：盯盘出事，有题没答也照样叫，那道题留着
    const r = this.runtime(id, conversationDirOf(this.place, id))
    const q = this.queueFor(r)
    return connectivity.blocked || r.removing === true || this.status(id) !== '空闲' || q.length > 0 || (q.waiting && !urgent) || !!r.notices?.wake
  }

  private queueUpdate(id: string, r: Runtime, change: (queue: SendQueue) => void): void {
    if (this.rt.get(id) !== r || r.身份 !== employeeIdentity(r.dir)) return
    try {
      change(this.queueFor(r))
    } catch (err) {
      console.error(`[crewdeck] ${id} 待发消息状态没写进去：${(err as Error).message}`)
    }
    if (r.queue) this.emit(id, { t: 'queue', 队列: r.queue.snapshot(), 等你回答: r.queue.waiting })
  }

  openClone(owner: string): string {
    if (this.shuttingDown || this.isRemoving(owner)) throw new Error('这位员工正在关闭')
    return createClone(this.place, owner)
  }

  cloneDeferred(id: string): boolean {
    return this.rt.get(id)?.deferredClose === true
  }

  private deferClose(id: string, r: Runtime, deferred: boolean): void {
    if (!!r.deferredClose === deferred) return
    r.deferredClose = deferred
    this.emit(id, { t: 'clone-deferred', 开着: deferred })
  }

  /** 重新取状态。不写时机：空着时直接关，正在做或等答时交给窗口确认；ask：只问不关，空着也返回名字让窗口先确认。 */
  async closeClone(id: string, mode?: unknown): Promise<CloneCloseResult> {
    if (mode !== undefined && mode !== 'ask' && mode !== 'later' && mode !== 'now') throw new Error('关闭方式不对')
    const clone = findClone(this.place, id)
    const r = this.runtime(id, clone.dir)
    if (r.removing || this.shuttingDown) throw new Error('这个分身正在关闭')
    const status = this.status(id)
    const waiting = status === '等你确认' || this.queueFor(r).waiting
    // 接头还在收尾时也算占用：别在进程没退干净前撤掉分身入口；
    // 卡住的不再挡关闭：它们没在跑，关的时候在确认框里提醒一句几件、关掉后怎样
    const background = !!this.tasks?.closeBlocked(id)
    const stuck = this.tasks?.stuck(id) ?? 0
    if (background) throw new Error('它手上还有后台活，等它们做完再关（免得活做到一半找不到人）')
    const running = this.tasks?.runningCommand(id)
    const busy = waiting || running || status !== '空闲'
    if (mode === 'ask' || (mode === undefined && busy)) {
      const owner = readEmployee(clone.ownerId, clone.ownerDir).config?.名字 ?? clone.ownerId
      const 名字 = `${owner} · ${clone.number}`
      if (!busy) return { 状态: '空闲', 名字, 本人: owner, ...(stuck ? { 卡住: stuck } : {}) }
      return {
        状态: waiting ? '等你回答' : '在干活',
        名字,
        本人: owner,
        ...(stuck ? { 卡住: stuck } : {}),
        进度: r.lastStep,
        步数: r.stepCount
      }
    }
    if (mode === 'later' && status !== '等你确认' && (running || status !== '空闲' || this.queueFor(r).next())) {
      this.deferClose(id, r, true)
      this.releaseQueue(id, r)
      return { 状态: '做完就关' }
    }
    await this.finishCloneClose(clone, r)
    return { 状态: '已关' }
  }

  private async finishCloneClose(clone: CloneTarget, r: Runtime): Promise<void> {
    const id = clone.id
    r.removing = true
    this.deferClose(id, r, false)
    let rollback: (() => void) | undefined
    try {
      // 先封住在途轮次的投稿，再收命令。否则等待旧进程退出期间会漏掉新起的活。
      await this.retireClone(clone, r)
      if (this.tasks?.runningCommand(id)) await this.tasks.stopCloneCommands(id)
      this.assertRemovingClone(clone, r)
      if (this.tasks?.occupied(id) || this.tasks?.closeBlocked(id)) throw new Error('分身还有后台活在收尾，过一会儿再关')
      rollback = this.queueFor(r).archiveUnsent(clone.dir)
      let name = clone.id
      try {
        const owner = readEmployee(clone.ownerId, clone.ownerDir).config?.名字 ?? clone.ownerId
        name = `${owner} · ${clone.number}`
        rememberCloneOwner(this.place, clone, { 名字: owner })
      } catch {
        // 名字读不出就用分身编号记
      }
      try { preserveCloneSessions(this.place, clone, name) } catch { /* 还有归属/回执可补，不挡关闭 */ }
      try {
        ingestReceipts(this.place, { 员工: clone.id, 名字: name, 员工身份: clone.identity }, new Date())
      } catch {
        // 同上
      }
      try { await rememberCloneArchive(this.place, clone) } catch { /* 归档补读没成：关停前留着的归档还在，下一轮扫库能重试 */ }
      commitCloneClose(this.place, clone)
    } catch (err) {
      rollback?.()
      r.removing = false
      r.stopping = false
      this.pushStatus(id)
      throw err
    }
    this.clearCloneState(clone)
    this.emit(id, { t: 'clone-closed', 本人: clone.ownerId })
  }

  private assertRemovingClone(clone: CloneTarget, r: Runtime): void {
    if (this.shuttingDown || this.rt.get(clone.id) !== r || findClone(this.place, clone.id).identity !== r.身份) {
      throw new Error('这个分身的记录已换，请重新选择')
    }
  }

  private async retireClone(clone: CloneTarget, r: Runtime): Promise<void> {
    const id = clone.id
    r.stopping = true
    r.handoffDraft?.controller.abort()
    const brain = r.brain
    if (brain) this.track(id, brain)
    r.brain = undefined
    r.info = undefined
    brain?.close()
    await r.opening?.catch(() => undefined)
    const deadline = Date.now() + 30000
    while (r.sending || r.switching || this.pickingFor(id)) {
      this.assertRemovingClone(clone, r)
      if (Date.now() >= deadline) throw new Error('分身这一轮还在收尾，过一会儿再关')
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    this.assertRemovingClone(clone, r)
    await this.waitForBrains(id, brain?.pid)
    this.assertRemovingClone(clone, r)
    if (r.turnOpen) {
      if (r.partial.size || r.running.size) this.flushPartial(id, r)
      else this.recoverPartial(r)
      this.turnMark(id, r, '你停下了')
      this.endTurn(id, r)
    } else this.recoverPartial(r)
    this.expire(id, () => true, '这个分身关掉了')
    r.stopping = false
  }

  private clearCloneState(clone: CloneTarget): void {
    const { id, dir, identity } = clone
    const r = this.rt.get(id)
    if (r?.stopTimer) clearTimeout(r.stopTimer)
    if (r) {
      clearTimeout(this.partialTimers.get(r))
      this.partialTimers.delete(r)
    }
    this.rt.delete(id)
    this.broker.expire((c) => c.员工 === id)
    const cleanup = [
      () => SendQueue.forgetIdentity(this.place.state, identity),
      () => forgetNewChat(this.place.state, identity),
      () => clearSession(this.place.state, dir),
      () => forgetCurrentBrain(this.place.state, dir),
      () => forgetNotice(this.place.state, dir),
      () => fs.rmSync(this.partialFile(dir), { force: true }),
      () => fs.rmSync(`${this.partialFile(dir)}.补记中`, { force: true }),
      () => fs.rmSync(this.unloggedFile(dir), { force: true })
    ]
    for (const clean of cleanup) {
      try { clean() } catch (err) {
        console.error(`[crewdeck] 分身关掉后清状态没清干净：${(err as Error).message}`)
      }
    }
  }

  pendingWake(id: string) {
    return !!this.rt.get(id)?.notices?.wake
  }

  networkChanged() {
    for (const [id, r] of this.rt) {
      if (r.queue?.length) this.queueUpdate(id, r, () => undefined)
      if (!connectivity.blocked && (r.queue?.next() || r.notices?.wake || r.deferredClose)) this.releaseQueue(id, r)
    }
  }

  private releaseQueue(id: string, r: Runtime): void {
    queueMicrotask(() => {
      if (this.recovering || this.shuttingDown || this.rt.get(id) !== r || r.身份 !== employeeIdentity(r.dir) || r.removing) return
      const status = this.status(id)
      if (status !== '空闲' && !(r.deferredClose && status === '等你确认')) return
      if (connectivity.blocked && (r.queue?.next() || r.notices?.wake)) return
      const item = status === '空闲' ? r.queue?.next() : undefined
      if (item) void this.deliverQueued(id, r, item)
      else if (r.deferredClose && !this.tasks?.runningCommand(id) && !r.notices?.wake) {
        void this.closeClone(id, 'now').catch((err: unknown) => {
          this.deferClose(id, r, false)
          this.emit(id, { t: 'clone-error', 错误: (err as Error).message })
        })
      } else this.armInternal(id, r)
    })
  }

  /**
   * 主进程自己的提醒（草稿没过检查）：把话交给员工去做，但不记成老板说的话，
   * 不算老板发话时间、不清「等老板定」、不进交接里老板说过的话。
   */
  async remind(id: string, text: string, 说明?: string): Promise<void> {
    const rec = assertUsable(this.place, id)
    const r = this.runtime(id, rec.dir)
    if (r.removing) throw new Error('这位员工正在被删除')
    if (this.status(id) !== '空闲') throw new Error('它还在干活，先停下或等它做完')
    r.sending = true
    try {
      await this.sendTurn(id, r, rec, text, undefined, { 草稿检查: { ...(说明 ? { 说明 } : {}) } })
    } finally {
      r.sending = false
      if (this.rt.get(id) === r && r.身份 === employeeIdentity(r.dir)) this.pushStatus(id)
      this.releaseQueue(id, r)
    }
  }

  async submit(id: string, raw: unknown, files?: unknown): Promise<SubmitResult> {
    const rec = assertUsable(this.place, id)
    const r = this.runtime(id, rec.dir)
    if (r.removing) throw new Error('这位员工正在被删除，不能再发话')
    const q = this.queueFor(r)
    connectivity.check()
    if (!connectivity.blocked && this.status(id) === '空闲' && q.canSendDirectly) {
      try { return { 已送: await this.send(id, raw, files) } }
      catch (err) {
        if (err instanceof RecordedSendError) return err.entry.未发出 ? { 已送: err.entry } : { 已记下: err.entry, 失败: err.message }
        throw err
      }
    }
    const text = scrubText(messageText(raw), r.secrets)
    q.enqueue(text, checkAttachments(files), lastSeq(rec.dir), r.switching ? r.switchTo : this.receiver(rec))
    this.deferClose(id, r, false)
    this.queueUpdate(id, r, () => undefined)
    this.releaseQueue(id, r)
    return { 已入队: true }
  }

  async queueAction(id: string, key: unknown, action: unknown): Promise<void> {
    if (typeof key !== 'string' || (action !== 'withdraw' && action !== 'send')) throw new Error('待发消息操作不对')
    const r = this.runtime(id, conversationDirOf(this.place, id))
    if (r.removing) throw new Error('这位员工正在被删除')
    const q = this.queueFor(r)
    const item = q.get(key)
    if (r.sending && r.queueSending === key) throw new Error('这条消息正在送出，请稍等')
    if (action === 'withdraw') {
      q.remove(key)
      this.queueUpdate(id, r, () => undefined)
      this.releaseQueue(id, r)
      return
    }
    if (this.status(id) !== '空闲') throw new Error('等员工这一轮结束再发出')
    if (connectivity.blocked) throw new Error(WAIT_START)
    if (!q.isHead(key) || !item.reason || item.intent) throw new Error('这条消息目前不能手动发出')
    this.deferClose(id, r, false)
    // 你看着「还没发」的原因点了发出：就发给你现在选的这家
    q.retarget(item, this.receiver(assertUsable(this.place, id)))
    await this.deliverQueued(id, r, q.get(key))
  }

  /** 现在发话会发给谁：official（官方大脑）或「供应商/模型」（单独收费的那家）；DeepSeek 还没报目录时说不准，是 undefined。 */
  private receiver(rec: EmployeeRecord, kind = this.effective(rec).脑, set = readBrainSettings(rec.dir)[kind] ?? {}): string | undefined {
    const info = this.rt.get(rec.id)?.info, paid = externalModel(kind, set, info?.脑 === kind ? info : undefined)
    return paid === 'dsh/未核实' ? undefined : paid ?? 'official'
  }

  private async deliverQueued(id: string, r: Runtime, item: QueueItem): Promise<void> {
    r.queueSending = item.id
    try {
      const queue = this.queueFor(r)
      await this.send(id, item.text, queue.files(item), undefined, undefined, undefined, item)
    } catch (err) {
      this.queueUpdate(id, r, (q) => {
        if (q.get(item.id) === item) q.failed(item, (err as Error).message, false)
      })
    } finally {
      if (r.queueSending === item.id) r.queueSending = undefined
      this.releaseQueue(id, r)
    }
  }

  /** meta 只有主进程自己的例行任务调度会传（页面发来的不带）：那一条记录标上「例行任务」；mark 是点选项时记「答的哪条提问」。重试复用原记录。 */
  async send(id: string, text: unknown, files?: unknown, meta?: TurnMeta, mark?: { 答题?: number; 要求会话?: string }, retry?: LogEntry, queued?: QueueItem): Promise<LogEntry> {
    const rec = assertUsable(this.place, id)
    const r = this.runtime(id, rec.dir)
    if (r.removing) throw new Error('这位员工正在被删除，不能再发话')
    if (this.status(id) !== '空闲') throw new Error('它还在干活，先停下或等它做完')
    if (meta && rec.clone) throw new Error('例行任务由本人运行')
    if (meta && r.notices?.wake) throw new Error('员工还有后台资料要看')
    if (r.deferredClose && !queued) {
      const clean = messageText(text)
      if (clean.trim() || checkAttachments(files, retry?.附件).length) this.deferClose(id, r, false)
    }
    r.sending = true
    try {
      return (await this.sendTurn(id, r, rec, text, files, meta, mark, retry, queued))!
    } finally {
      r.sending = false
      if (this.rt.get(id) === r && r.身份 === employeeIdentity(r.dir)) this.pushStatus(id)
      if (!queued) this.releaseQueue(id, r)
    }
  }

  private async sendTurn(id: string, r: Runtime, rec: EmployeeRecord, text: unknown, files?: unknown, meta?: TurnMeta, mark?: { 答题?: number; 要求会话?: string }, retry?: LogEntry, queued?: QueueItem): Promise<LogEntry | undefined> {
    if (connectivity.blocked) throw new Error(WAIT_START)
    const internal = r.internal
    /** 主进程自己发的草稿检查提醒：不记成老板说的话。 */
    const auto = !!meta && '草稿检查' in meta
    const autoNote = auto ? (meta as { 草稿检查: { 说明?: string } }).草稿检查.说明 : undefined
    r.ownerDir = rec.clone?.ownerDir
    r.ownerId = rec.clone?.ownerId
    r.stepCount = undefined
    r.lastStep = undefined
    const clean = messageText(text)
    const checked = checkAttachments(files, retry?.附件)
    if (!internal && !clean.trim() && !checked.length) throw new Error('消息是空的')
    const work = this.workDir(rec)
    const kind = this.effective(rec).脑
    if (kind === 'claude') {
      const problem = brainSettingsProblem(rec.dir)
      if (problem) throw new Error(`${problem}；先停住，修好再发`)
    }
    const pick = readBrainSettings(rec.dir)[kind] ?? {}
    const target = kind === 'claude' ? parsePick(pick.模型) : undefined
    const currentTarget = target ? `${target.providerId}/${target.modelName}` : 'official'
    const route = JSON.stringify([kind, pick.模型])
    if (queued?.续接 && queued.续接.目标 !== route) throw new Error('模型已经换了，没有自动接着做')
    if (queued?.续接?.会话 && !target) mark = { 要求会话: queued.续接.会话 }
    if (kind !== 'dsh' && queued?.接收方 && queued.接收方 !== currentTarget) throw new Error('这句排队时的模型和现在不一样；先停住，没把它发给别家')
    // 旧版排的队没记下发给谁：现在要发给第三方的，先停住等你点「发出」确认
    if (queued && !queued.接收方 && target) throw new Error('这句是更早排的队，没记下当时发给哪家；现在选的是第三方模型，先停住，确认后点「发出」')
    if (target) r.providerFailure?.checkRetry(pick)
    r.providerFailure = undefined
    // #106：例行任务照员工当前选的模型跑，第三方也一样（老板 2026-12-14 选 A：「你给它选了 GLM，就是要用 GLM」）
    r.previousModel = r.brain?.id === kind ? r.info?.模型 : undefined
    r.handoffPick = undefined
    this.halfChat(id, r)
    const chat = chatNow(r.dir)
    if (r.sessionId && r.段 !== chat.号) this.leaveBrain(r)
    if (r.kept) { r.kept = undefined; if (r.info) this.emit(id, { t: 'info', info: r.info }) }
    const oldProvider = r.brain?.provider
    const providerChanged = target?.providerId !== oldProvider || target?.modelName !== r.brain?.providerModel
    // Claude 预热只查版本和登录，start 才绑定供应商。没有进程、会话或旧供应商时不用重查。
    const prepared = r.brain?.id === 'claude' && !r.brain.pid && !r.sessionId && !oldProvider
    const cleanSession = !!target || (!!oldProvider && !!r.sessionId)
    if (providerChanged && cleanSession && mark?.要求会话) throw new SendRejected('原来的会话接不上了，这句话没发出去')
    if (providerChanged && r.brain && !prepared) {
      // 官方↔第三方、A 家↔B 家、同家换模型：旧进程不能继续发，会话号也不带过去；下一步开干净会话。
      const old = r.brain
      r.brain = undefined
      r.sessionId = undefined
      try { old.close() } catch { /* 已经退了 */ }
    }
    this.notice(rec)
    r.sharing = { scope: new SharingScope(), notes: [] }
    this.observeSharing(r, clean, false)
    r.turnOpen = true // 同一步占住，免得连发两句都溜进去
    r.stopping = false
    let entry: LogEntry | undefined
    let stored!: ReturnType<typeof storeAttachments>
    let openError: Error | undefined, halted = false // halted：还在接大脑时你点了停下，这句照样记下、标「还没发给大脑」
    r.turnProvider = target?.providerId
    r.networkTurn = { 目标: route, 接收方: currentTarget, 次数: queued?.续接?.次数 ?? 0, 盯: queued?.续接?.盯 ?? (meta && '盯' in meta ? meta.事 : undefined) }
    const logUser = () => queued?.续接
      ? this.log(id, '标记', `系统代发：${clean}`, undefined, { 消息ID: queued.id })
      : this.log(id, '你', clean, undefined, {
          附件: stored.记,
          ...(meta && !('草稿检查' in meta) ? { 例行任务: meta } : {}),
          ...(mark?.答题 !== undefined ? { 答题: mark.答题 } : {}),
          ...(queued ? { 消息ID: queued.id } : {})
        })
    const start = () => { r.queueStart = this.log(id, '标记', '开始').序号 }
    r.queueStart = undefined
    r.queueUncertain = !!internal && hasPendingReport(this.partialFile(r.dir), r.身份)
    r.taskDispatched = undefined
    r.taskReports = undefined
    r.routineNotice = meta && '事' in meta ? meta.事 : queued?.续接?.盯
    r.draftCheck = auto
    const direct = !queued && !internal && !meta && !mark
    const preview = direct && !retry ? clean || '附件' : undefined
    const reuse = !!r.sessionId
    if ((preview || retry) && !target) this.waits.begin(id, kind, r.brain?.id === kind ? r.brain : undefined, reuse) // 第三方照旧写「正在连接 X…」
    this.pushStatus(id, preview, direct && target && !reuse ? PRESETS[target.providerId].name : undefined, !!retry)
    try {
      if (!internal) this.recoverPartial(r) // 上一轮公开对话的半截在下一次公开发话时补
      r.logFailed = false
      if (r.opening) await r.opening.catch(() => undefined)
      if (r.upgrade && r.upgrade.kind !== kind) r.upgrade = undefined
      const available = r.brain?.pid && r.brain.id === kind ? await this.refresh?.available(kind) : undefined
      if (available && r.launchVersion && available !== r.launchVersion) {
        r.upgrade ??= { kind }
        await this.retireForUpgrade(id, r)
      } else if (r.upgrade?.retiringPid) await this.retireForUpgrade(id, r)
      if (r.upgrade) this.assertUpgradeTurn(id, r)
      if (r.upgrade && r.stopping) throw new Error('你停下了（还没发给大脑）')
      const stalePreflight = kind === 'claude' && this.refresh && !r.brain?.pid && r.launchStamp !== this.refresh.stamp(kind)
      // 大脑自己说这个进程跟不上它的设置了（DeepSeek 设置里新的默认不在目录里）：和改了配置一样重开、接回原会话。
      // 只问这一句真正要接着用的接头：员工已经改成别的大脑或大配置改了时，旧接头马上要关，别让它拦住这一句。
      const asked = r.brain
      const keepAsked = !!asked && asked.id === kind && r.configKey === this.configKey(rec)
      const behind = keepAsked && asked.stale ? await asked.stale(pick) : false
      // 等它重读设置的这一会儿你点了停下、员工被关、Crewdeck 在退出：不再重开、不发
      if (r.stopping) throw new Error('你停下了（还没发给大脑）')
      if (!r.turnOpen || r.removing || this.shuttingDown) throw new Error('这一轮已经停下')
      if (r.brain && (stalePreflight || (this.keys && r.brain.keyRevision !== this.keys.revision) || r.configKey !== this.configKey(rec) || (behind && r.brain === asked))) {
        const old = r.brain
        r.brain = undefined
        old.close()
      }
      // 找不到程序等同步检查仍直接退回。握手或登录失败则让本次发话走下方同一条出错收尾。
      if (!r.brain && direct && reuse) this.pushStatus(id, preview, target && PRESETS[target.providerId].name, !!retry)
      if (!r.brain) await this.openBrain(id, r, rec).catch(err => { if (err instanceof Halted) halted = true; else openError = err })
      if (target && r.stopping) throw new Error('你停下了（还没发给大脑）')
      if (r.upgrade) this.assertUpgradeTurn(id, r)
      if (!halted && ((!target && r.info?.登录 === '没登录') || !r.brain)) openError ??= new Error(`${r.info?.程序 ?? '大脑'} 没登录：在终端里跑一次它的登录命令，登录好了再发`)
      if (openError && (!direct || r.stopping)) throw openError
      if (!r.turnOpen || r.removing || r.身份 !== employeeIdentity(r.dir)) throw new Error('这一轮已经停下')
      r.beforeTurn = retry ? retry.序号 - 1 : lastSeq(rec.dir)
      // 原文件可能被挪走，正式记下前再查一遍。写记录失败要一并清掉新存的截图。
      stored = storeAttachments(rec.dir, checkAttachments(files, retry?.附件))
      if (!queued && !internal && !auto) entry = retry ?? logUser()
    } catch (err) {
      // 你点停下时还没接好、这句也还没记：框空着就退回框里；你已经在写下一句，就把原话和附件记进对话，不然上一句就没了
      if (r.stopping && r.keepUnsent && direct && !retry && !stored && r.turnOpen && !r.removing && r.身份 === employeeIdentity(r.dir)) try {
        stored = storeAttachments(rec.dir, checkAttachments(files))
        entry = logUser()
        start()
        this.turnMark(id, r, '你停下了（还没发给大脑）')
        this.endTurn(id, r)
        return { ...entry, 未发出: true }
      } catch { /* 记不下就照没发成退回输入框 */ }
      if (stored) removeStored(stored.新存)
      this.waits.end(id)
      if (!r.stopping) forgetLogin(kind) // R6：开会话前就失败（起大脑、查设置、换新版）也清
      if (r.stopTimer) clearTimeout(r.stopTimer)
      r.stopTimer = undefined
      r.turnOpen = false
      r.sharing = undefined
      if (!queued && !internal) this.queueUpdate(id, r, (q) => q.freeze(Infinity, '上一句没发成'))
      throw err
    }
    let dispatched = false
    let attempted = false
    let acknowledged = false
    try {
      if (!queued && !internal) start()
      if (openError) throw openError
      if (autoNote) this.log(id, '标记', autoNote)
      const dispatch = async (fresh = false) => {
        const brain = r.brain!
        if (!r.sessionId) await this.startSession(id, r, rec, work, pick, mark?.要求会话, fresh, cleanSession)
        if (mark?.要求会话 && r.sessionId !== mark.要求会话) throw new Error('原来的会话接不上了，这句话没发出去')
        if (!r.stopping && brain.setTurnSettings) {
          // 选的被下架了：这一句照它自己的默认，对话里说一声（Claude Code 的列表在这里判，别家在接头里判、报「没用上」）
          const fit = kind === 'claude' && this.claudeModels ? fitClaudePick(pick, this.claudeModels()) : { pick, gone: {} }
          r.turnGone = fit.gone
          await brain.setTurnSettings(fit.pick, () => r.stopping)
          if (kind === 'dsh' && !r.stopping) r.networkTurn!.接收方 = sameReceiver(queued?.接收方, r.info) // 它这时才说得准发给谁
          if (!r.stopping) this.noteDelisted(id, r, kind, pick, r.turnGone)
          r.turnGone = undefined
        }
        if (r.upgrade) this.assertUpgradeTurn(id, r, brain)
        if (!r.turnOpen || r.stopping) return undefined
        if (r.身份 !== employeeIdentity(r.dir) || r.brain !== brain) throw new Error('原来的员工会话已断开')
        if (r.handoffPick) this.assertHandoffTurn(id, r, brain, r.handoffPick)
        this.rememberTurnPick(r, kind, pick)
        // 起会话期间附件可能被挪走；说明更新附在原话之后，留住工具检查的第一行。
        if (files !== undefined) checkAttachments(files, retry?.附件)
        const body = retry ? redact(this.scrubFor(id, clean, '原话')) : entry ? String(entry.内容) : redact(clean)
        if (this.tasks && tasksEnabled(kind)) {
          const origin = internal ? 'internal' : queued?.续接 ? 'other' : meta ? 'routine' : (!mark || mark.答题 !== undefined) && clean.trim() ? 'user' : 'other'
          let work: string | undefined
          try { work = this.workDir(rec) } catch { work = undefined }
          r.taskTurn = this.tasks.begin({
            employee: id, dir: rec.dir, brain: kind, reviewed: rec, said: body, ...(work ? { work } : {}),
            methods: userOnlyFiles(rec.clone?.ownerDir ?? rec.dir).filter((file) => file.startsWith('方法/')),
            ...(rec.clone ? { methodDir: rec.clone.ownerDir, ownerId: rec.clone.ownerId } : {})
          }, origin)
        }
        const reminder = r.internal?.stuckReminder
        const reminderText = reminder && r.taskTurn && this.tasks?.stuckReminderInput(r.taskTurn, reminder)
        if (reminder && !reminderText) return undefined
        const material = tasksEnabled(kind) && (internal || (!meta && !mark && clean.trim()))
          ? taskInput(this.tasks, r, !!internal, reminderText) : ''
        if (internal) { this.archiveInternal(r, '输入', material); this.selfWork.count(id, r.taskTurn?.delivered) }
        // 普通追问也可能先收到限用结果，后台原交代不一定出现在通知文字里。
        if (r.taskTurn?.restricted && r.sharing) r.sharing.scope.limited = true
        if (material) this.observeSharing(r, material, false)
        const withMaterial = material ? (internal ? material : `${body}\n\n${material}`) : body
        const toSend = r.说明更新 ? `${withMaterial}\n\n${r.说明更新}` : withMaterial
        if (queued) {
          this.queueFor(r).begin(queued)
          dispatched = true
          r.buffered = []
        }
        const dir = rec.clone?.ownerDir ?? rec.dir
        const update = beginPage(this.place, dir, id, r.page ??= {}, r.sharing!.scope, t => scrubText(t, r.secrets))
        const input = toSend + scrubText(update, r.secrets)
        r.workTurn = undefined
        const localOnly = r.sharing?.scope.limited
        if (r.taskTurn && localOnly) r.taskTurn.restricted = true
        if (!localOnly && !internal && !meta && (!mark || mark.答题 !== undefined)) {
          r.workTurn = prepareWork({
            place: this.place, rec, instance: r.身份, work, brain: kind, session: r.sessionId,
            first: !!r.workOpening, handoff: r.workOpening?.handoff, body, input, material, since: chat.从
          })
          r.workTurn.question = entry
        }
        attempted = true
        r.turnSentAt = Date.now()
        const helpers = rosterForTurn(this.place.state, rec.clone?.ownerDir ?? rec.dir, text => this.scrubFor(rec.clone?.ownerId ?? id, this.scrubFor(id, text, '原话'), '原话'))
        const supplement = r.workTurn?.input.slice(input.length) ?? ''
        return brain.send(input + scrubText(supplement, r.secrets) + helpers, stored.给.length ? stored.给 : undefined)
      }
      let sent: Awaited<ReturnType<typeof dispatch>> = undefined
      try {
        if (!halted && !r.stopping) sent = await dispatch()
      } catch (err) {
        if (err instanceof Halted && !target) sent = undefined // 接会话时点了停下
        else if (mark?.要求会话) throw err
        else if (err instanceof ProviderSwitch && !attempted) {
          const old = r.brain
          r.brain = undefined
          r.sessionId = undefined
          old?.close()
          if (!r.stopping) {
            await this.openBrain(id, r, rec)
            if (!r.brain) throw new Error('大脑没登录')
            sent = await dispatch(true)
          }
        } else {
          if (!(err instanceof MissingResume) || !r.upgrade) throw err
          r.page?.turn?.finish()
          dispatched = false
          r.buffered = undefined
          await this.retireForUpgrade(id, r)
          if (!r.stopping) {
            await this.openBrain(id, r, rec)
            this.assertUpgradeTurn(id, r)
            if (!r.brain) throw new Error('新版大脑没登录')
            sent = await dispatch(true)
          }
        }
      }
      if (this.rt.get(id) !== r || r.身份 !== employeeIdentity(r.dir)) throw new Error('员工已换，请重新选择')
      if (!sent) {
        if (queued) throw new SendRejected('你停下了（还没发给大脑）')
        if (r.turnOpen) {
          this.turnMark(id, r, '你停下了（还没发给大脑）')
          if (r.removing && entry) this.turnMark(id, r, '关掉时没发出')
          this.endTurn(id, r)
        }
        return entry && { ...entry, 未发出: true }
      }
      if (r.turnOpen) r.turnId = sent.turnId
      if (!internal && !meta && !queued?.续接 && settleNewChat(this.place.state, rec.dir)) this.pushStatus(id)
      if (!internal && !meta && !sent.送达未确认 && !r.page?.turn) {
        this.firstPages.schedule(rec, work, 'first', r.brain?.appliedSetting)
      }
      if (sent.送达未确认 && r.notices?.input) r.notices.failed = true
      if (r.taskTurn && !sent.送达未确认) this.tasks?.sent(r.taskTurn, queued ? { queued: true, ...(queued.at ? { queuedAt: queued.at } : {}) } : {})
      if (retry && !sent.送达未确认) {
        try {
          if (retry.答题 !== undefined) this.markAnswered(id, retry.答题)
          else this.log(id, '标记', `重试已送达 #${retry.序号}`)
        } catch (err) {
          console.error(`[crewdeck] ${id} 重试已发出，确认没写进记录：${(err as Error).message}`)
        }
      }
      if (queued) {
        if (sent.送达未确认) throw new Error('送达未确认')
        acknowledged = true
        entry = logUser()
        const seq = entry.序号
        if (!meta && !internal && !queued.续接) this.emit(id, { t: 'notice-reply', 序号: seq, 截至: queued.after, 只清停住: mark?.答题 !== undefined })
        this.queueUpdate(id, r, (q) => q.delivered(queued.id, seq))
        start()
        const events = r.buffered
        r.buffered = undefined
        const brain = r.brain
        if (brain) for (const event of events ?? []) this.onEvent(id, brain, event)
      } else if (entry && !sent.送达未确认 && !meta && !internal) {
        this.emit(id, { t: 'notice-reply', 序号: entry.序号, 重试开始: retry ? r.queueStart : undefined, 只清停住: mark?.答题 !== undefined })
        if (clean.trim()) this.queueUpdate(id, r, (q) => q.sent(entry!.序号))
      }
      if (r.upgrade) {
        const note = r.upgrade.marker
        r.upgrade = undefined
        if (note) {
          try {
            this.turnMark(id, r, note)
          } catch (err) {
            console.error(`[crewdeck] ${id} 已换上新版，记录没写进去：${(err as Error).message}`)
          }
        }
      }
      if (r.stopping) await r.brain?.interrupt()
    } catch (err) {
      if (err instanceof ProviderVerificationError && !r.stopping) r.providerFailure = err
      if (!r.stopping) forgetLogin(kind) // R6：开会话、发送直接抛错也清
      const raw = (err as Error).message
      const reason = this.friendly(r, raw)
      if (r.turnOpen && !queued && attempted && this.deferOffline(id, r, kind, raw)) return entry
      if (queued) {
        r.buffered = undefined
        const unknown = acknowledged || (dispatched && !(err instanceof MissingResume || err instanceof SendRejected))
        if (!unknown) removeStored(stored.新存)
        else {
          const brain = r.brain
          r.brain = undefined
          r.sessionId = undefined
          brain?.close()
        }
        this.queueUpdate(id, r, (q) => {
          if (!entry) q.failed(queued, reason, unknown)
          q.freeze(Infinity, '上一句没发成')
        })
        if (r.turnOpen) this.endTurn(id, r, false, true)
        if (entry) return entry // 已经发出并记下，后续收尾失败也不能重发
        throw new Error(reason)
      }
      if (this.rt.get(id) !== r || r.身份 !== employeeIdentity(r.dir)) throw err
      if (r.upgrade) {
        if (!r.turnOpen) throw err
        try { await this.retireForUpgrade(id, r) } catch { /* 旧进程号还在，下次发话继续等。 */ }
        if (this.rt.get(id) !== r) throw err
      }
      const stopped = r.stopping && !attempted && err instanceof SendRejected
      try {
        this.turnMark(id, r, stopped ? '你停下了（还没发给大脑）' : `大脑没接上：${reason}`, reason !== raw ? { 原文: raw } : undefined)
        if (r.removing && entry && (!attempted || err instanceof SendRejected)) this.turnMark(id, r, '关掉时没发出')
      } catch {
        // 连记录都写不进去：至少把状态放开
      }
      this.endTurn(id, r, true, true)
      if (entry) throw new RecordedSendError(stopped ? { ...entry, 未发出: true } : entry, reason)
      throw new Error(reason)
    }
    return entry
  }

  /** 一道题真发出去了：补「答了题 #」确认（点选项和重试共用，界面据此收起这道题）。 */
  private markAnswered(id: string, 序号: number): void {
    this.log(id, '标记', `答了题 #${序号}`)
  }

  /** 重试复用原话和附件。点选项答的那句只回原会话，送出后才确认。 */
  async retryLast(id: string): Promise<LogEntry> {
    const rec = assertUsable(this.place, id)
    const entries = readWhole(rec.dir)
    const last = entries.findLast(e => e.类 === '你')
    if (!last || typeof last.内容 !== 'string') throw new Error('没有可以重试的话')
    const chat = chats(entries)
    if (chat.of(last.序号) !== chat.now) throw new Error('这句是另一段对话里的，没重发；还要用就重新发一遍')
    const files = last.附件?.map(a => ({ 路径: attachmentPath(rec.dir, a) }))
    const mark = last.答题 === undefined ? undefined : { 答题: last.答题, 要求会话: entries.find(e => e.序号 === last.答题)?.会话 }
    return this.send(id, last.内容, files, last.例行任务, mark, last)
  }

  /** 点了「新开对话」还没发第一句：分隔线的序号（这时能撤回）。 */
  pendingChat(id: string): number | undefined {
    try { return this.halfChat(id, this.runtime(id, conversationDirOf(this.place, id)))?.序号 } catch { return undefined }
  }

  /** 新开、撤回做到一半的先补完；还能撤回就返回存着的那份。 */
  private halfChat(id: string, r: Runtime) {
    const ask = (question?: number) => {
      this.queueFor(r).reopen(question)
      this.queueUpdate(id, r, () => undefined)
    }
    const pending = settleHalf(this.place.state, r.dir, ask)
    if (!pending) return undefined
    if ((this.queueFor(r).questionSeq ?? Infinity) < pending.序号) ask()
    return pending
  }

  private leaveBrain(r: Runtime): void {
    const old = r.brain
    r.brain = undefined
    r.sessionId = undefined
    r.info = undefined
    old?.close()
  }

  /** 新开一段对话。存了盘的旧会话马上放下（撤回时接得回来）；第三方的不存盘，留着进程，发第一句时才放。 */
  async newChat(id: string): Promise<void> {
    const { rec, r, q } = await this.betweenTurns(id, '新开')
    if (this.halfChat(id, r)) throw new Error('已经是新对话了')
    if (!talked(readWhole(rec.dir))) throw new Error('还没聊过，不用新开')
    const info = this.info(id), 选 = readBrainSettings(rec.dir).claude?.模型
    const 被换 = info?.换过 && info.模型 ? { ...(选 ? { 选 } : {}), 模型: info.模型, 换过: info.换过 } : undefined
    q.freeze(Infinity, '新开了对话，这句是之前排的，没自动发')
    const saved = openNewChat(this.place.state, rec.dir, { 待答: q.questionSeq, 被换 }, (号) => this.log(id, '标记', '新对话', undefined, { 分段: { 号 } }))
    r.kept = undefined
    if (saved || !r.sessionId) this.leaveBrain(r)
    this.halfChat(id, r)
    this.queueUpdate(id, r, () => undefined)
    this.pushStatus(id)
  }

  async undoNewChat(id: string): Promise<void> {
    const { r, q } = await this.betweenTurns(id, '撤回')
    const saved = this.halfChat(id, r)
    if (!saved) throw new Error('已经在新对话里聊了，撤不回去了')
    q.freeze(Infinity, '撤回了新对话，这句是在那里排的，没自动发')
    this.log(id, '标记', '撤回了新对话', undefined, { 分段: { 号: saved.号, 撤回: true } })
    if (!r.sessionId || r.段 !== chatNow(r.dir).号) this.leaveBrain(r)
    r.kept = saved.被换
    this.halfChat(id, r)
    this.queueUpdate(id, r, () => undefined)
    this.pushStatus(id)
  }

  private async betweenTurns(id: string, what: string) {
    const rec = assertUsable(this.place, id), r = this.runtime(id, rec.dir), q = this.queueFor(r)
    if (r.opening) await r.opening.catch(() => undefined)
    if (r.removing || this.status(id) !== '空闲') throw new Error(`这一轮结束后才能${what}`)
    if (q.resuming) throw new Error(`断网没做完的那一轮还等着接上，做完再${what}`)
    this.recoverPartial(r) // 这一段还没补记的先补在这一段，别落到分隔线下面
    return { rec, r, q }
  }

  /** 新开对话会带入的开场说明（各节）。发话和资料面板「上下文」共用同一份。 */
  opening(id: string, rec = assertUsable(this.place, id), work = this.workDir(rec), brain = this.effective(rec).脑, peek?: { memory: ReturnType<typeof openingMemory>; 日报: string }) {
    const ownerDir = rec.clone?.ownerDir ?? rec.dir, memory = peek?.memory ?? openingMemory(ownerDir, this.place.state) // 面板只读传 peek：不恢复、不建目录
    return { memory, sections: employeeSections(rec, work, this.place.state, brain, { ...memory, 日报: peek ? peek.日报 : this.daily.opening(ownerDir), 总管: chiefOf(this.place) === id, 派活: !!this.tasks && tasksEnabled(brain) }) }
  }

  /** 开会话前要算的：说明、接不接旧会话、带哪份交接。发话和 #118 预热共用，预热的进程只有这些对得上才直接用。 */
  private planSession(id: string, r: Runtime, rec: EmployeeRecord, work: string, pick: BrainSetting, cutoff: number | undefined, requireSession?: string, fresh = false, cleanSession = false) {
    const cfg = rec.config!
    const eff = this.effective(rec)
    const external = externalModel(eff.脑, pick, r.info)
    const ownerDir = rec.clone?.ownerDir ?? rec.dir, { memory, sections } = this.opening(id, rec, work, eff.脑)
    const instructions = renderInstructions(sections), 指纹 = fingerprintsOfSections(sections)
    const 段 = chatNow(rec.dir).号, last = chatSession(this.place.state, rec.dir, 段)
    // 旧会话是已经下线的 ZCode：loadSession 会过滤成空，这里直接读旧文件认出来，交接要点写「从 ZCode 来」。
    const zcodeBefore = sessionWasZCode(this.place.state, rec.dir)
    const 身份 = employeeIdentity(rec.dir)
    const sameSession = last?.脑 === eff.脑 && (!last.工作目录 || last.工作目录 === work) && (!last.身份 ? !sessionOlderThanFolder(this.place.state, rec.dir) : last.身份 === 身份)
    const canResume = !cleanSession && !fresh && sameSession && !last?.已失效
    // 新开会话而对话里已经有过往来（换大脑、接不上旧会话、搬家）：带上交接要点
    // 只看你刚说的这句之前的记录（这句和「开始」不算最后一轮）
    const before = readWhole(rec.dir).filter((e) => cutoff === undefined || e.序号 <= cutoff)
    const history = talked(before) // 新开过对话的只看新的这段
    // 第三方 Claude 进程不留可续的会话号。重启后也从本段记录交接，新进程开成前仍保留旧官方存档。
    const modelRestart = history && !requireSession && !zcodeBefore &&
      (sameSession || (eff.脑 === 'claude' && (cleanSession || (!last && !eff.搬来的))))
    const upTo = before.length
    // 换大脑时写好的那份（记在状态里，重启后也在）优先
    const pendingSession = sameSession ? last?.待交接 : undefined
    const pendingFile = pendingSession ?? pendingHandoff(this.place.state, rec.dir, eff.脑, 段)
    let readBack: string | undefined
    try {
      if (pendingFile) readBack = readInside(rec.dir, path.join('交接', pendingFile))
    } catch {
      // 文件被移走、换成链接等，不重建旧原话发送出去。
    }
    const allowed = !external || (!!readBack && verifiedExternalHandoff(this.place.state, rec.dir, external, readBack))
    const switched = !allowed || readBack === undefined ? undefined : redact(r.secrets.size ? scrubText(readBack, r.secrets) : readBack)
    const handoffReason = (eff.搬来的 ? '搬家' : zcodeBefore ? '换大脑' : '新开会话') as '搬家' | '换大脑' | '新开会话'
    const handoffOptions = { dir: rec.dir, memoryDir: ownerDir, state: this.place.state, root: this.place.root, 名字: cfg.名字, 到: eff.脑, 原因: handoffReason, ...(zcodeBefore ? { 从名字: 'ZCode' } : {}), upTo }
    const handoff = switched ?? (!modelRestart && !pendingFile && history ? buildHandoff(handoffOptions) : undefined)
    // 送给大脑的说明也打码：你在我是谁里贴过的钥匙不跟着发出去
    const base = { cwd: work, instructions: redact(instructions), ...(handoff ? { [switched !== undefined ? 'handoffPending' : 'handoffIfNew']: forBrain(handoff, rec.dir, this.place.root) } : {}), ...(canResume ? { resume: last!.会话, resumeMissing: last!.会话 === r.missingResume } : {}) }
    return { cfg, eff, external, memory, sections, 指纹, 段, last, 身份, sameSession, canResume, modelRestart, pendingSession, pendingFile, switched, handoffOptions, handoff, base }
  }

  /** #118 R5：Claude 选中员工时把会话进程起好、等到 system/init（不发话、不花额度）；发第一句时说明、交接、接哪段会话对不上，接头关掉按新的重开。 */
  private async prewarmSession(id: string, r: Runtime, rec: EmployeeRecord): Promise<void> {
    const brain = r.brain
    const pick = readBrainSettings(rec.dir).claude ?? {}
    if (!brain?.prewarm || r.sessionId || r.turnOpen || r.upgrade || parsePick(pick.模型) || brainSettingsProblem(rec.dir)) return
    const plan = this.planSession(id, r, rec, this.workDir(rec), pick, lastSeq(rec.dir))
    // 原会话接得上就预热接回；接不上又要先让大脑代写交接的（换过模型、接手模型不同）不预热，代写等真发话、确认接不上时才做
    if (!plan.canResume && plan.modelRestart && (!plan.pendingFile || (plan.external && !plan.switched))) return
    await brain.prewarm(plan.base)
  }

  private async startSession(id: string, r: Runtime, rec: EmployeeRecord, work: string, pick: BrainSetting, requireSession?: string, fresh = false, cleanSession = false): Promise<void> {
    const cutoff = r.beforeTurn
    const { cfg, eff, external, memory, sections, 指纹, 段, last, 身份, sameSession, canResume, modelRestart, pendingSession, pendingFile, switched, handoffOptions, handoff, base } =
      this.planSession(id, r, rec, work, pick, cutoff, requireSession, fresh, cleanSession)
    // 点选项答回原会话：只许接上原来那一段；接不上就报错，不新开、不覆盖存着的会话号
    if (requireSession && (!canResume || last?.会话 !== requireSession)) throw new Error('原来的会话接不上了，这句话没发出去')
    const brain = r.brain!
    let generated: { body: string; simplified: boolean } | undefined
    const draftForNewSession = async () => {
      const assertCurrent = () => this.assertHandoffTurn(id, r, brain, pick)
      assertCurrent()
      const plan = prepareSwitchHandoff({ ...handoffOptions, 从: eff.脑 }, {
        scrub: (text) => this.scrubFor(id, text)
      })
      const source = last?.设置 ?? {}
      generated = await this.composeHandoff(id, r, plan, work, { brain, pick, external }, {
        kind: eff.脑,
        session: sameSession && !last?.已失效 ? last?.会话 : undefined,
        pick: { ...source, 模型: source.模型 ?? r.previousModel }
      }, assertCurrent)
      assertCurrent()
      r.handoffPick = pick
      return forBrain(generated.body, rec.dir, this.place.root)
    }
    let draftStarted: (() => void) | undefined
    let preparingHandoff: Promise<string | undefined> | undefined
    const drafting = new Promise<void>((resolve) => { draftStarted = resolve })
    const prepareHandoffIfNew = modelRestart && (!pendingFile || (external && !switched)) ? () => {
      preparingHandoff = draftForNewSession()
      draftStarted?.()
      return preparingHandoff
    } : undefined
    if (r.turnProvider) this.pushStatus(id, undefined, PRESETS[r.turnProvider].name)
    else if (this.waits.starting(id, brain)) this.pushStatus(id)
    const opening = orStopped(r, brain.start({
      ...base,
      ...(prepareHandoffIfNew ? { prepareHandoffIfNew } : {}),
      ...((handoff || prepareHandoffIfNew) && eff.脑 === 'dsh' ? { handoffRecipient: external ?? 'official' } : {}),
      ...(r.upgrade ? { confirmResume: true } : {}),
      ...(requireSession ? { requireResume: requireSession } : {}),
      // 你在大脑面板里给这个员工、这个大脑选的模型和思考等级（没选就照它自己的设置）
      ...pick
    }))
    let s: Awaited<typeof opening>
    if (r.upgrade) {
      const timeout = '新版大脑 30 秒没接上会话，请重试'
      const opened = await withTimeout(Promise.race([opening, drafting]), 30000, timeout)
      if (opened) s = opened
      else {
        // 代写有自己的超时，等首轮材料齐了再开始计新会话的启动时间。
        await preparingHandoff
        s = await withTimeout(opening, 30000, timeout)
      }
      this.assertUpgradeTurn(id, r, brain)
    } else s = await opening
    if (this.waits.started(id, brain)) this.pushStatus(id)
    if (generated) this.assertHandoffTurn(id, r, brain, pick)
    if (r.removing || this.rt.get(id) !== r) throw new Error('这一轮已经停下')
    if (s.note) this.turnMark(id, r, s.note) // 接会话时大脑顺带要说的（比如原来的模型下架了、已改过来接上）
    const notice = s.resumed ? changedInstructionNotice(last?.说明, sections) : undefined // 接上旧会话才提醒说明变了：新会话本来就把新说明完整交给它
    r.说明更新 = notice ? redact(notice) : undefined
    r.说明指纹 = 指纹
    r.page = { seen: memory.长期页, saved: memory.长期页, openingNotice: s.resumed ? undefined : memory.待归位 }
    this.recordPid(id, brain) // Claude 开会话时才起进程。
    const keep = s.resumed ? last?.说明 : 指纹
    const newHandoff = generated?.body ?? (switched === undefined ? handoff : undefined)
    const handoffFile = !s.resumed && newHandoff ? writeHandoff(rec.dir, newHandoff, handoffOptions) : undefined
    const pending = (generated || r.upgrade ? handoffFile : undefined) ?? pendingSession
    const remember = (sessionId: string) => {
      r.sessionId = sessionId
      r.段 = 段
      if (eff.脑 === 'claude' && external) clearSession(this.place.state, rec.dir)
      else saveSession(this.place.state, rec.dir, { 脑: eff.脑, 会话: sessionId, 工作目录: work, 身份, ...(段 ? { 段 } : {}), ...(keep ? { 说明: keep } : {}), ...(pending ? { 待交接: pending } : {}) })
      // 用量账只记会话号；写不进也绝不挡住开会话。
      try {
        this.usage?.noteSession({
          员工: id,
          名字: rec.clone ? `${cfg.名字} · ${rec.clone.number}` : cfg.名字,
          文件夹: rec.dir,
          大脑: eff.脑,
          会话号: sessionId,
          来路: '主对话'
        })
      } catch {
        // 记账失败只影响统计，不影响这一轮
      }
      const fallback = cleanSession ? '新开了一段' : canResume || fresh ? '接不上上次的会话，新开了一段' : '新开了一段'
      const simplified = generated?.simplified ? ' · 这次用的是简版交接' : ''
      const link = handoffFile ? ` · 交接要点：交接/${handoffFile}` : ''
      if (generated && handoffFile) {
        this.turnMark(id, r, fallback + simplified + link, { 交接起点: cutoff ?? 0 })
      }
      if (r.upgrade && r.info) {
        const version = versionOf(r.info.版本)
        const outcome = s.resumed ? '接着原来的对话' : fallback
        if (version) r.upgrade.marker = `${BRAIN_NAMES[eff.脑]} 升级到 ${version}，已换上新版，${outcome}${generated ? '' : link}`
      } else if (!generated && !s.resumed && (canResume || handoffFile)) this.turnMark(id, r, fallback + link)
    }
    r.workOpening = !s.resumed || switched !== undefined
      ? { handoff: switched ?? generated?.body ?? handoff } : undefined
    r.handoffSent = switched !== undefined || !!pending
    if (s.sessionId) remember(s.sessionId)
    else r.confirmSession = remember
  }

  private assertHandoffTurn(id: string, r: Runtime, brain: Brain, pick: BrainSetting): void {
    if (r.stopping || !r.turnOpen || r.removing || this.shuttingDown || this.rt.get(id) !== r ||
      r.brain !== brain || r.身份 !== employeeIdentity(r.dir)) {
      throw new SendRejected('这一轮已经停下，没把话发给大脑')
    }
    const chosen = readBrainSettings(r.dir)[brain.id] ?? {}
    // 档位随这句已经取到的设置发送。后来改的档位从下一句起生效，收件模型必须再核对。
    if (chosen.模型 !== pick.模型) {
      throw new SendRejected('大脑面板里的选择变了，请按新选择重新发送')
    }
  }

  private rememberTurnPick(r: Runtime, kind: BrainId, pick: BrainSetting): void {
    try {
      const session = loadSession(this.place.state, r.dir)
      if (!session || session.脑 !== kind || session.会话 !== r.sessionId) return
      if (session.设置 && session.设置.模型 === pick.模型 && session.设置.思考 === pick.思考) return
      saveSession(this.place.state, r.dir, { ...session, 设置: pick })
    } catch {
      // 本轮仍可以发送；缺少具体模型时，代写仍可按会话或本机记录接手。
    }
  }

  private async composeHandoff(
    id: string, r: Runtime, plan: ReturnType<typeof prepareSwitchHandoff>, work: string,
    target: { brain: Brain; pick: BrainSetting; external?: string },
    source: { kind: BrainId; session?: string; pick: BrainSetting },
    assertCurrent?: () => void, onFallback?: () => void
  ) {
    const next = target.brain
    const controller = new AbortController()
    const write = (kind: BrainId, setting: BrainSetting, session?: string) => async (prompt: string) => {
      assertCurrent?.()
      const active = r.brain
      const brain = kind === next.id ? next : active?.id === kind ? active : this.make(id, kind)
      try {
        return await brain.draftHandoff?.(prompt, { cwd: work, setting, session, signal: onFallback && session ? capped(controller.signal, OLD_WRITER.ms) : controller.signal })
      } finally {
        if (brain !== next && brain !== active) brain.close()
      }
    }
    const can = handoffWriters(source, { kind: next.id, external: target.external })
    const old = can.old ? write(source.kind, source.pick, source.session) : undefined
    const recipient = can.recipient ? write(next.id, target.pick) : undefined
    // 换脑时旧会话和目标各自判断代写能力，只有目标 Claude 可能占用第三方供应商。
    r.handoffDraft = { controller, provider: next.id === 'claude' ? parsePick(target.external)?.providerId : undefined }
    try {
      return await plan.compose(old, recipient, { fallback: onFallback, wrote: (who, ms) => this.waits.stats.addHandoff(who === 'old' ? source.kind : next.id, ms) })
    } finally {
      r.handoffDraft = undefined
    }
  }

  /** 这一轮真把说明送到它手里了：才把新指纹写进会话文件、不再重复提醒。 */
  private settleNotice(r: Runtime): void {
    if (!r.说明更新 || !r.说明指纹) return
    try {
      const last = loadSession(this.place.state, r.dir)
      if (last) saveSession(this.place.state, r.dir, { ...last, 说明: r.说明指纹 })
    } catch {
      // 指纹没写上：下次接会话再提醒一次，不影响这一轮
    }
    r.说明更新 = undefined
  }

  private onEvent(id: string, brain: Brain, e: BrainEvent): void {
    const r = this.rt.get(id)
    if (e.t === 'wake') return void (this.waits.event(id, brain, e, r?.brain === brain) && this.pushStatus(id))
    if (e.t === 'process' && e.exitedPid) return void (this.spawned.get(id)?.delete(e.exitedPid), this.forgetPid(id, e.exitedPid))
    if ((e.t === 'turn-end' && e.状态 === '失败') || e.t === 'error' || e.t === 'exit') forgetLogin(brain.id) // R6：失败、出错、异常退出都清
    if (e.t === 'delisted') {
      // 设置这一句时报的：发话前由 noteDelisted 在对话里说一声
      if (r?.brain === brain) r.turnGone = { ...r.turnGone, ...(e.模型 ? { 模型: e.模型 } : {}), ...(e.思考 ? { 思考: e.思考 } : {}) }
      return
    }
    if (r?.brain === brain && r.buffered && e.t !== 'process' && e.t !== 'info' && e.t !== 'session-lost') {
      r.buffered.push(e)
      return
    }
    try {
      this.handleEvent(id, brain, e)
    } catch (err) {
      // 记录写不进去之类：不能变成主进程没接住的错；这一轮要收的照样收
      console.error(`[crewdeck] ${id} 处理大脑消息出错：${(err as Error).message}`)
      if (r?.brain === brain || (r && e.t === 'exit')) {
        r.queueUncertain = true
        if ((e.t === 'turn-end' || e.t === 'exit') && r.turnOpen) this.endTurn(id, r, false, true)
      }
    }
  }

  private handleEvent(id: string, brain: Brain, e: BrainEvent): void {
    const r = this.rt.get(id)
    if (!r || r.brain !== brain) return // 旧大脑的消息不算
    // 文件夹已经换成别人了：旧大脑这一轮剩下的字、步骤、收尾都不许写进新档案
    if (r.身份 !== employeeIdentity(r.dir)) return
    if (e.t === 'warm-exit' || (r.switching && e.t === 'exit')) {
      if (e.t === 'warm-exit') r.missingResume = e.missingResume
      r.brain = undefined
      r.info = undefined
      r.sessionId = undefined
      return
    }
    if (r.switching) {
      // 正在换大脑：旧大脑这时冒出来的确认一律回绝，别的不收
      if (e.t === 'ask') {
        try {
          brain.answer(e.key, { 允许: false })
        } catch {
          // 它已经不等了
        }
        this.log(id, '标记', `正在换大脑时旧大脑又要确认一件事（${e.ask.命令 ?? e.ask.种类}），已经过时，没有执行`)
      }
      return
    }
    if (e.t === 'model-swap') return void this.log(id, '标记', swapMark(e.从, e.到)) // 后台汇报那一轮被换，老板也要知道
    if (e.t === 'handoff-skipped') {
      this.log(id, '标记', '接手模型变了，这次交接留在本机')
      return
    }
    if (r.turnOpen && !r.stopping && (((e.t === 'delta' || e.t === 'say') && e.text.trim()) || e.t === 'step-start')) {
      if (this.waits.word(id, e.t !== 'step-start')) this.pushStatus(id)
      r.workOpening = undefined
      if (r.workTurn?.confirm && r.sessionId) {
        r.workTurn.confirm(r.sessionId)
        r.workTurn.confirm = undefined
      }
    }
    if (r.handoffSent && (((e.t === 'delta' || e.t === 'say') && e.text.trim()) || e.t === 'step-start')) {
      // 新大脑真回了话（交接到了它手里）：清掉待交接；发出去后服务报错的，下一句照样带
      r.handoffSent = false
      clearPendingHandoff(this.place.state, r.dir)
      try {
        const session = loadSession(this.place.state, r.dir)
        if (session?.待交接) {
          delete session.待交接
          saveSession(this.place.state, r.dir, session)
        }
      } catch {
        // 本次已经交到；状态文件没写上时，下次接回还会带一次。
      }
    }
    // 真回了话、开始跑步骤、要确认、正常收尾：说明已经送到；只有送话回执不算（额度用完、登录失效时也会先收回执）
    if (
      ((e.t === 'delta' || e.t === 'say') && e.text.trim()) ||
      e.t === 'step-start' ||
      e.t === 'step-output' ||
      e.t === 'ask'
    ) {
      if (r.turnOpen && (e.t !== 'ask' || !e.turnId || !r.turnId || e.turnId === r.turnId)) r.page?.turn?.settle()
      this.settleNotice(r)
    }
    if (e.t === 'say' || (e.t === 'delta' && e.replace)) {
      const prior = r.partial.get(e.itemId)
      if (prior && prior !== e.text) this.observeSharing(r, prior)
    }
    if (e.t === 'delta' && r.page?.turn && restricted((r.partial.get(e.itemId) ?? '').slice(-256) + e.text)) r.page.turn.limit()
    if (e.t === 'step-end' && e.种类 !== '读文件') r.page?.turn?.snapshot()
    if (e.t === 'step-output' && !(e = { ...e, text: hideStream(e.text, r.secrets) }).text) return // 大脑给的是拼好的最后一行
    if (r.internal && this.captureInternal(id, r, e)) return
    switch (e.t) {
      case 'info': {
        // 大脑报来实际在用的模型这些（开会话、起进程之后才知道）
        if (r.info && r.info.脑 === e.info.脑) {
          const woke = r.turnOpen && !r.sending && brain.id === 'claude' && !r.info.模型 && e.info.模型
          r.info = { ...r.info, ...e.info }
          this.emit(id, { t: 'info', info: this.shownInfo(r, r.info) })
          if (woke) this.pushStatus(id)
        }
        return
      }
      case 'delta': {
        const first = !r.partial.has(e.itemId)
        r.partial.set(e.itemId, e.replace ? e.text : (r.partial.get(e.itemId) ?? '') + e.text)
        if (first) this.rewritePartial(r) // 第一次出字立刻落盘，之后 0.12 秒内跟上
        else this.savePartial(r)
        this.emit(id, hasProtectedKeys() || r.secrets.size + r.secrets.短.size
          ? { ...e, replace: true, text: safeStream(hideStream(r.partial.get(e.itemId)!, r.secrets)) } : e)
        return
      }
      case 'step-start':
        if (!r.running.has(e.itemId)) r.stepCount = (r.stepCount ?? 0) + 1
        r.lastStep = plainLine(hideText(e.标题, r.secrets))
        r.running.set(e.itemId, { 种类: e.种类, 标题: e.标题 })
        this.rewritePartial(r)
        this.emit(id, hide(e, r.secrets) as typeof e)
        return
      case 'step-output':
        this.emit(id, e)
        return
      case 'say': {
        // 后台派活打开时，静默词在任何一轮都不给老板看
        let message = e.text
        if (this.keys && r.turnOpen && !e.选择?.length) {
          const parsed = keyRequest(e.text, this.keys)
          r.keyDraft = parsed.request
          message = parsed.text
        }
        const text = r.taskTurn ? message.split('\n').filter((line) => !isSilence(line)).join('\n') : message
        if (!text.trim()) {
          r.partial.delete(e.itemId)
          this.rewritePartial(r)
          return
        }
        // 先放进半截备份并立刻落盘，再记进对话，成功了再从半截里拿掉（写不进去就留在备份里，下次补）
        r.partial.set(e.itemId, text)
        this.rewritePartial(r)
        const said = this.log(id, '员工', text, undefined, e.选择?.length ? { 选择: e.选择, ...(r.sessionId ? { 会话: r.sessionId } : {}), ...(r.turnId ? { 轮: r.turnId } : {}) } : {})
        if (e.选择?.length && r.sessionId && r.ownerId && r.身份) {
          try {
            rememberCloneSessionByIdentity(this.place, r.身份, undefined, r.sessionId, '主对话')
          } catch {
            // 证据写不下不影响对话
          }
        }
        if (e.选择?.length) this.queueUpdate(id, r, (q) => q.asked(said.序号))
        r.partial.delete(e.itemId)
        this.rewritePartial(r)
        this.saveProgress(id, r, text)
        return
      }
      case 'step-end':
        r.running.delete(e.itemId)
        this.rewritePartial(r)
        this.log(id, '过程', { 种类: e.种类, 标题: e.标题, 结果: e.结果, 步骤号: e.itemId, ...(e.输出 ? { 输出: e.输出 } : {}), ...(e.文件 ? { 文件: e.文件 } : {}) })
        return
      case 'ask': {
        if (!r.turnOpen || (e.turnId && r.turnId && e.turnId !== r.turnId)) {
          // 这一轮已经结束了才送来的确认：过时了，不出卡、不执行（按拒绝回给它，免得它一直等）
          try {
            brain.answer(e.key, { 允许: false })
          } catch {
            // 它已经不等了
          }
          this.log(id, '标记', `大脑在这一轮结束后又要确认一件事（${e.ask.命令 ?? e.ask.种类}），已经过时，没有执行`)
          return
        }
        const turn = e.turnId ?? r.turnId
        const card = this.broker.open({ 员工: id, 会话: r.sessionId ?? '', ...(turn ? { 轮: turn } : {}), 大脑请求: e.key, ask: e.ask })
        try {
          // 卡上的目录记成能搬走的写法（{根}、{员工文件夹}、~），员工文件夹里不写死本机路径
          this.log(
            id,
            '确认',
            { 卡: card.卡, 状态: '等你', ...e.ask, ...(e.ask.目录 ? { 目录: portableOf(r.dir, this.place.root)(e.ask.目录) } : {}) },
            { 卡: card.卡, 状态: '等你', ...e.ask }
          )
        } catch (err) {
          // 卡记不下来、你看不到它：作废，按拒绝回给大脑（不执行）
          this.broker.expire((c) => c.卡 === card.卡)
          try {
            brain.answer(e.key, { 允许: false })
          } catch {
            // 它已经不等了
          }
          throw err
        }
        this.pushStatus(id)
        if (r.deferredClose) this.releaseQueue(id, r)
        return
      }
      case 'ask-gone':
        this.expire(id, (c) => c.大脑请求 === e.key, e.原因)
        return
      case 'process':
        this.recordPid(id, brain) // 退出的那条在 onEvent 里就收了（不管是不是现在的接头）
        return
      case 'turn-start': {
        r.turnId = e.turnId
        const confirm = r.confirmSession
        if (e.sessionId && confirm && r.turnOpen) {
          r.confirmSession = undefined
          try {
            confirm(e.sessionId)
          } catch {
            this.turnMark(id, r, '这一句已接上，但会话号没记下来，重开后可能需要交接')
          }
        }
        return
      }
      case 'turn-end':
        if (!r.turnOpen || (r.turnId && e.turnId && r.turnId !== e.turnId)) return
        if (e.状态 === '完成') {
          connectivity.success()
          r.page?.turn?.settle()
        } else this.flushPartial(id, r)
        if (e.状态 === '被打断' && r.stopping) this.turnMark(id, r, '你停下了')
        else if (e.状态 === '被打断') this.turnMark(id, r, '被打断')
        else if (e.状态 === '失败') {
          const raw = e.错误 || r.networkTurn?.error || '大脑报错'
          if (this.deferOffline(id, r, brain.id, raw)) return
          const text = this.friendly(r, raw)
          this.turnMark(id, r, `这一轮没做成：${text}`, text !== raw ? { 原文: raw } : undefined)
          const reminder = r.internal?.stuckReminder
          if (reminder && r.taskTurn && !r.internal?.public && !r.stopping && !r.queueUncertain) {
            this.tasks?.retryStuckReminder(r.taskTurn, reminder)
          }
        }
        this.endTurn(id, r, true, false, false, e.状态 === '完成')
        return
      case 'error':
        if (r.networkTurn && connectionError(e.message)) r.networkTurn.error = e.message
        if (r.notices?.input) r.notices.failed = true
        {
          const raw = e.message
          const text = this.friendly(r, raw)
          this.turnMark(id, r, `大脑报错：${text}`, text !== raw ? { 原文: raw } : undefined)
        }
        return
      case 'session-lost': {
        // 确认旧会话不存在了。留下交接来源，下一句只许新开；已经交给 CLI 的这句不自动重发。
        const lost = loadSession(this.place.state, r.dir)
        try {
          if (lost && lost.会话 === r.sessionId) saveSession(this.place.state, r.dir, { ...lost, 已失效: true })
        } catch {
          clearSession(this.place.state, r.dir)
        }
        r.sessionId = undefined
        const b = r.brain
        r.brain = undefined
        r.info = undefined
        this.forgetPid(id)
        b?.close()
        if (r.internal && r.turnOpen) {
          this.turnMark(id, r, '这一轮没做成：原会话接不上了')
          this.endTurn(id, r)
        }
        return
      }
      case 'exit':
        r.brain = undefined
        r.sessionId = undefined
        this.forgetPid(id)
        // 握手时退出由 open 的失败路径收尾，避免在「你」之前插入被打断。
        if (r.turnOpen && !(r.opening && r.sending && r.queueStart === undefined)) {
          this.expire(id, () => true, '大脑退出了')
          this.flushPartial(id, r)
          if (r.networkTurn?.error && this.deferOffline(id, r, brain.id, r.networkTurn.error)) return
          this.turnMark(id, r, `${r.info?.脑 === 'codex' ? 'Codex' : '大脑'}退出了`)
          this.turnMark(id, r, '被打断')
          this.endTurn(id, r, false)
        }
        return
    }
  }

  private deferOffline(id: string, r: Runtime, brain: BrainId, reason: string) {
    const turn = r.networkTurn
    if (!turn || r.stopping || r.removing || r.queueUncertain || this.shuttingDown ||
      !connectivity.failed(brain, reason) || turn.次数 >= 2) return false
    if (r.internal) {
      if (r.notices?.input) r.notices.wake = true
      if (r.internal.stuckReminder && r.taskTurn) this.tasks?.retryStuckReminder(r.taskTurn, r.internal.stuckReminder)
    } else if (!r.draftCheck) {
      try {
        this.queueFor(r).resume({ 目标: turn.目标, 会话: r.sessionId, 次数: turn.次数 + 1, 盯: turn.盯 }, turn.接收方, lastSeq(r.dir))
      } catch { return false }
    }
    this.turnMark(id, r, WAIT_CHAT)
    r.queueStart = undefined
    this.endTurn(id, r)
    return true
  }

  private observeSharing(r: Runtime, text: unknown, reply = true): void {
    if (!r.sharing?.scope.observe(text, reply)) return
    r.page?.turn?.limit()
    r.sharing.notes.length = 0
    if (r.workTurn) r.workTurn.project = undefined
    if (r.taskTurn) r.taskTurn.restricted = true
  }

  private saveProgress(id: string, r: Runtime, text: string, internal = false): void {
    if (internal) this.observeSharing(r, text)
    for (const line of text.split('\n')) {
      const progress = PROGRESS_LINE.exec(line)?.[1]
      const memory = !internal && !r.page?.turn && /^\s*记住[:：]\s*(.+?)\s*$/.exec(line)?.[1]
      const note = progress || memory
      if (note && r.sharing && !r.sharing.scope.limited) r.sharing.notes.push({ text: hideText(note, r.secrets), memory: !!memory })
      if (progress && !internal) this.log(id, '过程', { 种类: '进度', 标题: progress })
    }
  }

  private commitNotes(id: string, r: Runtime, publish: boolean): void {
    const turn = r.sharing
    r.page?.turn?.finish()
    if (r.page?.seen !== undefined && r.page.saved !== r.page.seen) {
      rememberPage(this.place.state, r.dir, r.ownerDir ?? r.dir, r.sessionId, r.page.seen)
      r.page.saved = r.page.seen
    }
    r.sharing = undefined
    if (!publish || !turn?.notes.length || turn.scope.limited) return
    try {
      const owner = r.ownerDir ?? r.dir
      for (const note of turn.notes) {
        const text = hideText(note.text, r.secrets)
        if (!note.memory) addWorkNote(owner, text)
        else commitMemory(this.place.state, owner, text, r.ownerDir ? id : '本人')
      }
    } catch {
      // 共用目录不可写不应中断当前会话，也不把待写内容留到下一轮。
      console.error('[crewdeck] 本轮共用记忆或进度未全部保存')
    }
  }

  /** 内部流式字先合起来再脱敏，避免值被拆到两个事件里。 */
  private captureInternal(id: string, r: Runtime, e: BrainEvent): boolean {
    const internal = r.internal!
    if (internal.public) return false
    this.selfWork.see(id, e, text => redact(this.scrubFor(id, text)))
    switch (e.t) {
      case 'delta':
        r.partial.set(e.itemId, e.replace ? e.text : (r.partial.get(e.itemId) ?? '') + e.text)
        return true
      case 'say':
        this.archiveInternal(r, e.t, e)
        r.partial.delete(e.itemId)
        if (e.选择?.length) {
          this.publishInternal(id, r, e.text)
          return false
        }
        internal.words.push(e.text)
        this.saveProgress(id, r, e.text, true)
        return true
      case 'ask':
        if (!r.turnOpen || (e.turnId && r.turnId && e.turnId !== r.turnId)) {
          r.brain?.answer(e.key, { 允许: false })
          return true
        }
        this.archiveInternal(r, e.t, e)
        this.publishInternal(id, r)
        return false
      case 'step-start':
      case 'step-end':
      case 'step-output':
        this.archiveInternal(r, e.t, e)
        return true
      default:
        return false
    }
  }

  private partialFile(dir: string): string {
    let real = dir
    try { real = fs.realpathSync(dir) } catch { /* 用原路径 */ }
    return path.join(this.place.state, '半截', `${crypto.createHash('sha256').update(real).digest('hex').slice(0, 32)}.json`)
  }

  private partialTimers = new Map<Runtime, NodeJS.Timeout>()

  /** 半截话和没跑完的命令先存在状态目录（打码后）：Crewdeck 被强行关掉，下次启动照实补进对话。 */
  private savePartial(r: Runtime): void {
    if (this.partialTimers.has(r)) return
    this.partialTimers.set(
      r,
      setTimeout(() => {
        this.partialTimers.delete(r)
        if (!r.turnOpen || r.身份 !== employeeIdentity(r.dir)) return
        try {
          const f = this.partialFile(r.dir)
          fs.mkdirSync(path.dirname(f), { recursive: true })
          fs.writeFileSync(f, JSON.stringify({ ...redactPartial(r), 身份: r.身份 }))
        } catch {
          // 存不下只影响强退后的补记
        }
      }, 120)
    )
  }

  /** 状态目录里留着的半截内容补进对话（补进去了才删）。 */
  private recoverPartial(r: Runtime): void {
    // 文件夹已经换成别人了：不补记、也不删（这份可能是新人正在写的）
    if (r.身份 !== employeeIdentity(r.dir)) return
    recoverPartialFile(this.partialFile(r.dir), r.dir, r.身份)
  }

  /** 立刻重写半截文件（说完一段、命令结束时：已经落盘的不再留在半截里，免得强退后重复补）。 */
  private rewritePartial(r: Runtime): void {
    if (r.身份 !== employeeIdentity(r.dir)) return
    try {
      const f = this.partialFile(r.dir)
      if (!r.partial.size && !r.running.size) fs.rmSync(f, { force: true })
      else {
        fs.mkdirSync(path.dirname(f), { recursive: true })
        fs.writeFileSync(f, JSON.stringify({ ...redactPartial(r), 身份: r.身份 }))
      }
    } catch {
      // 不要紧
    }
  }

  private clearPartialFile(r: Runtime): void {
    if (r.身份 !== employeeIdentity(r.dir)) return
    const t = this.partialTimers.get(r)
    if (t) clearTimeout(t)
    this.partialTimers.delete(r)
    fs.rmSync(this.partialFile(r.dir), { force: true })
  }

  /** 停下或断了：把屏幕上已经出现过的半截话、没跑完的命令照实记下。 */
  private flushPartial(id: string, r: Runtime): void {
    if (r.身份 !== employeeIdentity(r.dir)) return
    if (r.internal && !r.internal.public) {
      for (const text of r.partial.values()) {
        this.observeSharing(r, text)
        this.archiveInternal(r, '半截', text)
      }
      r.partial.clear()
      return
    }
    for (const text of r.partial.values()) if (text.trim()) this.log(id, '员工', `${text}（没说完）`)
    for (const s of r.running.values()) this.log(id, '过程', { 种类: s.种类, 标题: s.标题, 结果: '没跑完' })
    r.partial.clear()
    r.running.clear()
  }

  private endTurn(id: string, r: Runtime, mark = true, tolerant = false, keepPartialFile = false, completed = false): void {
    // 这个运行实例的文件夹已经换成别人了：旧内容一个字都别往新档案里收
    if (r.身份 !== employeeIdentity(r.dir)) return
    this.waits.end(id)
    const internal = r.internal
    if (internal) {
      if (!internal.public) this.flushPartial(id, r)
      if (!internal.public && completed && !r.notices?.failed) {
        try {
          if (internal.words.some((text) => hasPublic(text, saidSilence(internal.words)))) this.publishInternal(id, r)
        } catch (err) {
          this.archiveInternal(r, '失败', (err as Error).message)
          r.queueUncertain = true
        }
      }
      this.archiveInternal(r, '收尾', { 完成: completed && !r.queueUncertain && !r.notices?.failed, 已公开: internal.public })
      r.internal = undefined
      if (!internal.public) {
        mark = false
        keepPartialFile = true
      }
    }
    // 正常做完时还有没等到「说完」的话（有的大脑最后一段只发了流式字）：按正常回复记下，不当「没说完」
    let caughtUp = false // 说完时没记进去的，这里都补上了：备份不用再留，免得以后又补一遍
    if (completed && !r.stopping && !internal && r.partial.size) {
      caughtUp = logRest(id, r.partial.values(), (raw) => {
        const parsed = this.keys ? keyRequest(raw, this.keys) : { text: raw }
        if (parsed.request) r.keyDraft = parsed.request
        const text = r.taskTurn ? parsed.text.split('\n').filter((line) => !isSilence(line)).join('\n') : parsed.text
        if (!text.trim()) return
        this.log(id, '员工', text)
        this.saveProgress(id, r, text)
      })
      r.partial.clear()
    }
    // 异常收尾路径也要在清空残余流式文字前检查限制，不能只依赖最后一次正式回复。
    for (const tail of r.partial.values()) this.observeSharing(r, tail)
    const trusted = completed && !r.stopping && !r.removing && !r.queueUncertain && !r.notices?.failed && !r.logFailed
    // 完成后才确认发话时可用。保留这轮开始后才报的“刚用完”，不让旧的零余额再次提醒。
    const source = r.turnProvider ?? r.brain?.id
    if (trusted && source && source !== 'dsh' && r.turnSentAt !== undefined) noteAvailable(source, r.turnSentAt)
    r.turnSentAt = undefined
    if (trusted && !internal) r.keyCard = r.keyDraft
    r.keyDraft = undefined
    const work = r.workTurn
    r.workTurn = undefined
    const proof = trusted && work?.question && work.last && work.project && r.brain && r.sessionId
      ? proofFor(work.last, work.project, r.身份, r.brain.id, r.sessionId, work.question) : undefined
    settleTaskInput(r, completed && !r.queueUncertain)
    // 先放开状态：记录写不进去也不能一直「在干活」
    if (r.stopTimer) clearTimeout(r.stopTimer)
    r.stopTimer = undefined
    r.turnOpen = false
    r.turnId = undefined
    r.confirmSession = undefined
    r.stopping = false
    r.partial.clear()
    r.running.clear()
    if (!keepPartialFile && (caughtUp || !r.logFailed)) {
      try {
        this.clearPartialFile(r)
      } catch {
        // 状态目录暂时写不进去：下次启动最多多补一段「没说完」
      }
    }
    try {
      this.expire(id, () => true, '这一轮结束了')
      if (mark) this.log(id, '标记', '结束', undefined, { 交付依据: proof })
    } catch (err) {
      // 记录写不进去：状态已经放开，记一笔诊断，不往外抛
      r.queueUncertain = true
      if (!tolerant) console.error(`[crewdeck] ${id} 这一轮收尾时写不进记录：${(err as Error).message}`)
    }
    // 停止或失败也保留已经说完的公开笔记。先核对所有半截限制，交付证明仍要求正常完成。
    this.commitNotes(id, r, !r.queueUncertain && !r.logFailed)
    if (r.ownerId) this.pushStatus(r.ownerId)
    const taskTurn = r.taskTurn
    r.taskTurn = undefined
    if (taskTurn) {
      r.taskDispatched = this.tasks?.finish(taskTurn, { normal: trusted && !r.queueUncertain })
      r.taskReports = taskTurn.completedReports
    }
    this.pushStatus(id)
    // 点选项还在提交：等它确认后再算这一轮的结果，别先弹「问了你」又改
    if (this.pickingFor(id)) r.outcomeDeferred = true
    else {
      r.outcomeDeferred = false
      if (r.queueStart !== undefined) this.pushOutcome(id, r)
      this.finishQueueTurn(id, r)
    }
  }

  private finishQueueTurn(id: string, r: Runtime): void {
    const start = r.queueStart
    r.queueStart = undefined
    if (r.queueUncertain) this.queueUpdate(id, r, q => q.freeze(Infinity, '上一轮收尾未确认'))
    else if (start !== undefined) {
      this.queueUpdate(id, r, (q) => {
        let tail = readTail(r.dir)
        if ((tail[0]?.序号 ?? Infinity) > start) tail = readLog(r.dir).entries
        let anchor = Infinity
        const round = tail.filter((e) => e.序号 >= start)
        const result = turnOutcome(round, (seq) => { anchor = seq })
        if (!result) q.freeze(Infinity, '上一轮收尾未确认')
        else if (result.结果 === '问了你') q.questionEnded(anchor)
        else if (result.结果 !== '做完了') q.freeze(anchor, result.一句 ?? result.结果)
      })
    }
    this.releaseQueue(id, r)
  }

  /** 一轮收尾：照记下的对话认这一轮的结果（做完了、问了你、出错停住、被你停下），推给窗口。 */
  private pushOutcome(id: string, r: Runtime, notify = true): void {
    let outcome: TurnOutcome | undefined
    try {
      outcome = turnOutcome(readTail(r.dir))
    } catch {
      outcome = undefined // 读不出：不报结果，窗口照旧
    }
    if (outcome) {
      const quiet = !notify || (outcome.结果 === '做完了' && r.taskDispatched)
      this.emit(id, { t: 'turn', 结果: outcome, ...(quiet ? { 不通知: true } : {}) })
      const sendNotice = (!quiet || !!r.taskReports?.length) && !r.draftCheck
      const recovered = outcome.结果 === '做完了' || outcome.结果 === '问了你'
      if (notify && (sendNotice || recovered) && r.queueStart !== undefined) {
        // 成功收尾即使没有要弹的消息，也能证明上一轮的技术停顿已经恢复。
        this.emit(id, { t: 'notice-turn', 结果: outcome, 开始: r.queueStart, 例行: r.routineNotice, 汇报: r.taskReports, 只清停住: !sendNotice })
      }
    }
  }

  private expire(id: string, match: (c: Card) => boolean, 原因: string): void {
    for (const c of this.broker.expire((c) => c.员工 === id && match(c))) {
      this.log(id, '确认', { 卡: c.卡, 状态: '作废', 原因 })
    }
    this.pushStatus(id)
  }

  /** 你点了卡。只认发出它的员工、只认一次、只认这张卡允许的回答；作废的、答过的都不算。 */
  answer(id: string, 卡: unknown, a: unknown): void {
    if (this.isRemoving(id) || typeof 卡 !== 'string') throw new Error('这张卡已经作废了')
    const peek = this.broker.peek(卡, id), known = this.rt.get(id)?.secrets
    const ans = readCard(a, peek.ask.问题, (t) => redact(known ? hideText(t, known) : t))
    if (peek.ask.种类 === '选择题') {
      const ids = new Set((peek.ask.问题 ?? []).map((q) => q.id))
      if (!('回答' in ans) || !Object.keys(ans.回答).length || Object.keys(ans.回答).some((k) => !ids.has(k))) throw new Error('这道题要选一个回答')
    } else if (!('允许' in ans)) throw new Error('这张卡只能允许或拒绝')
    else if (ans.允许 && peek.ask.可允许 === false) throw new Error('这张卡只能拒绝')
    const card = this.broker.take(卡, id)
    const brain = this.rt.get(id)?.brain
    if (!brain) {
      this.log(id, '确认', { 卡, 状态: '作废', 原因: '大脑已经不在了' })
      throw new Error('这张卡已经作废了')
    }
    // 看不清的卡点了允许也按拒绝回
    const sent: AskAnswer = '允许' in ans && card.ask.种类 === '看不清' ? { 允许: false } : ans
    try {
      brain.answer(card.大脑请求, sent)
    } catch {
      this.log(id, '确认', { 卡, 状态: '作废', 原因: '大脑那边已经不等了' })
      throw new Error('这张卡已经作废了')
    }
    // 只有「选择题」是员工在问老板；工具确认卡（跑命令、改文件）不代表答了后台活的题
    if (peek.ask.种类 === '选择题') {
      try {
        settleNewChat(this.place.state, this.rt.get(id)!.dir)
        this.bossAnswered(id, assertUsable(this.place, id), (peek.ask.问题 ?? []).map((q) => q.标题))
      } catch { /* 托盘记号清不掉不影响回答 */ }
    }
    const 状态 = '回答' in sent ? '你回答了' : sent.允许 ? '你允许了' : '你拒绝了'
    const secret = new Set((card.ask.问题 ?? []).filter((q) => q.保密).map((q) => q.id))
    if ('回答' in sent) for (const [k, v] of Object.entries(sent.回答)) if (secret.has(k)) this.rt.get(id)!.secrets.learn(v, card.ask.问题!.find((q) => q.id === k)!.选项)
    const shown = '回答' in sent ? Object.fromEntries(Object.entries(sent.回答).map(([k, v]) => [k, secret.has(k) ? '（保密，没记下）' : v])) : undefined
    try {
      this.log(id, '确认', { 卡, 状态, ...(shown ? { 回答: shown } : {}) })
    } catch (err) {
      // 你的回答已经送给大脑了，只是记录没写进去：不报「作废」；窗口照实显示，存一份到状态目录，下次启动补记
      console.error(`[crewdeck] ${id} 回答已送出，但记录写不进去：${(err as Error).message}`)
      const r = this.rt.get(id)!
      r.unlogged.set(卡, 状态)
      keepUnlogged(this.unloggedFile(r.dir), 卡, 状态, shown, r.secrets)
    }
    this.pushStatus(id)
  }

  private pickingFor(id: string): boolean {
    return [...this.picking].some((key) => key.startsWith(`${id}:`))
  }

  /**
   * 答回话里带的提问：核对这条提问、没答过、现在还是 Codex（写成哪句话见 readPick），再发回原来的会话。
   */
  async pickChoice(id: string, 序号: number, answers: unknown, files?: unknown): Promise<LogEntry> {
    const rec = assertUsable(this.place, id)
    const r = this.runtime(id, rec.dir)
    if (r.removing) throw new Error('这段对话正在关闭')
    if (this.effective(rec).脑 !== 'codex') throw new Error('这道题是 Codex 问的，现在的大脑不是 Codex，答不回原来的会话了')
    const given = checkAttachments(files)
    const { q, titles, text } = readPick(readLog(rec.dir).entries, 序号, answers, r.sessionId, given.length)
    const lock = `${id}:${序号}`
    if (r.outcomeDeferred || this.picking.has(lock)) throw new Error('这道题正在发，等它确认')
    this.picking.add(lock)
    let ok = false
    try {
      // 问完之后它还在这一轮里干（异步提问）：把答案插进同一轮；不是这一轮的题就等它做完
      if (r.turnOpen) {
        if (r.stopping) throw new Error('你停下了，这个回答没发出去')
        if (!r.brain?.steer || !r.turnId || q.轮 !== r.turnId) throw new Error('它正在做别的事，等这一轮做完再选')
        const answeredThrough = lastSeq(rec.dir)
        const stored = storeAttachments(rec.dir, given)
        const took = atOnce(() => {
          if (this.rt.get(id) !== r || r.身份 !== employeeIdentity(r.dir)) throw new Error('员工已换，请重新选择')
          this.deferClose(id, r, false)
          settleNewChat(this.place.state, rec.dir)
          this.queueUpdate(id, r, (queue) => queue.sent(answeredThrough + 1))
          const entry = this.log(id, '你', text, undefined, { 答题: 序号, ...(stored.记.length ? { 附件: stored.记 } : {}) })
          this.emit(id, { t: 'notice-reply', 序号: answeredThrough + 1, 只清停住: true })
          this.markAnswered(id, 序号)
          this.bossAnswered(id, rec, titles)
          return entry
        })
        try {
          await r.brain.steer(text, stored.给.length ? stored.给 : undefined, took.run)
        } catch (err) {
          // 不自动重发：它可能已经收到这句了，再发一遍会做两次
          if (!r.turnOpen) {
            atOnce(() => this.log(id, '标记', `答题没确认 #${序号}`)).run() // 记录写不进去也先照实告诉老板
            throw new Error('它这一轮已经结束，答案可能已经送到：先看它有没有接着做；没反应就打字告诉它，别急着再点')
          }
          removeStored(stored.新存)
          throw new Error(`答案没插进去：${(err as Error).message}。等它这一轮做完再点。`)
        }
        const entry = took.get()
        ok = true
        return entry
      }
      const sent = await this.send(id, text, files, undefined, { 答题: 序号, ...(q.会话 ? { 要求会话: q.会话 } : {}) })
      if (sent.未发出) throw new Error('没发出去：你点了停下')
      this.markAnswered(id, 序号)
      ok = true
      return sent
    } finally {
      this.picking.delete(lock)
      if (!this.pickingFor(id) && this.rt.get(id) === r && r.身份 === employeeIdentity(r.dir)) {
        const deferred = !!r.outcomeDeferred
        r.outcomeDeferred = false
        this.pushOutcome(id, r, !ok || deferred)
        if (deferred) {
          this.finishQueueTurn(id, r)
          this.pushStatus(id)
        }
      }
    }
  }

  isSwitching(id: string): boolean { return this.rt.get(id)?.switching === true }

  /** 读取候选模型目录，不修改选择，也不占用员工的主会话。 */
  async switchOptions(id: string, to: BrainId, model?: string): Promise<import('../shared/types').SwitchOptions> {
    const rec = assertUsable(this.place, id)
    if (!allowedBrains(rec.config!).includes(to)) throw new Error('只能选择菜单里的大脑')
    const setting = readBrainSettings(rec.dir)[to] ?? {}
    if (to === 'claude' && this.claudeModels) {
      const { 列表, 版本, 问到 } = this.claudeModels()
      return { models: 列表, versions: 版本, known: 问到, setting }
    }
    const candidate = this.make(id, to)
    try {
      const work = this.workDir(rec)
      let info = await openSwitchCandidate(candidate, work)
      // 只问预选模型的档位，未提交前不碰在用的会话。
      const key = model ?? setting.模型
      const item = info.可选模型?.find(m => m.id === key)
      if (to === 'dsh' && item && !item.档位 && candidate.effortsFor) {
        await candidate.effortsFor(item.id, work)
        info = await candidate.open()
      }
      noteCandidate(id, to, info)
      return { models: info.可选模型 ?? [], setting }
    } finally {
      candidate.close()
    }
  }

  /** 切换只占用主对话。后台帮手照各自的会话继续，结果等主对话空闲再交。 */
  async switchBrain(id: string, to: unknown, setting?: BrainSetting,
    connection?: { controller: AbortController; shown?: string; handover(route?: SwitchRoute): void }
  ): Promise<void> {
    const rec = assertUsable(this.place, id)
    this.notice(rec)
    const eff = this.effective(rec)
    if (typeof to !== 'string' || !(eff.能换 as string[]).includes(to)) throw new Error(`只能选择菜单里的大脑：${eff.能换.map((b) => BRAIN_NAMES[b]).join('、')}`)
    const target = to as BrainId
    const r = this.runtime(id, rec.dir)
    if (r.removing) throw new Error('这位员工正在被删除，不能换大脑')
    if (this.status(id) !== '空闲') throw new Error('它还在干活或者在等你确认，等这一轮结束再换')
    if (target === eff.脑) return
    if (setting) validateBrainSetting(target, setting)
    const problem = brainSettingsProblem(rec.dir)
    if (setting && problem) throw new Error(`${problem}；先修好再换`)
    const picks = readBrainSettings(rec.dir)
    const chosen = setting ?? picks[target] ?? {}
    const 身份 = employeeIdentity(rec.dir)
    r.turnOpen = true // 换的全程占住：中间不能发话、不能再换
    r.switchTo = (connection?.shown ?? this.receiver(rec, target, chosen)) || 'official'; r.switching = true // 停下对换大脑不管用；旧大脑这时冒出来的卡直接回绝
    this.pushStatus(id)
    const signal = connection?.controller.signal
    let fresh: Brain | undefined
    try {
      const work = this.workDir(rec)
      const 段 = chatNow(rec.dir).号, last = chatSession(this.place.state, rec.dir, 段)
      const source = last?.设置 ?? picks[eff.脑] ?? {}
      const sourcePick = { ...source, 模型: source.模型 ?? (r.brain?.id === eff.脑 ? r.info?.模型 : undefined) }
      const away = !!r.opening || !!r.unreachable, currentSession = !away && !last?.已失效 && last?.脑 === eff.脑 && (!last.工作目录 || last.工作目录 === work) &&
        (last.身份 ? last.身份 === 身份 : !sessionOlderThanFolder(this.place.state, rec.dir))
        ? last.会话 : undefined
      const opts = { dir: rec.dir, memoryDir: rec.clone?.ownerDir, state: this.place.state, root: this.place.root, 名字: rec.config!.名字, 从: eff.脑, 到: target, 原因: '换大脑' as const }
      const handoffPlan = () => prepareSwitchHandoff(opts, { scrub: (text) => this.scrubFor(id, text) })
      // #118 R8：点「切换」时就告诉界面走哪条路；连上后照实再推一次，旧大脑写不了改由新大脑补写时再推
      const route = (plan: { simple: boolean; turns: number }, external: string | undefined, 阶段: SwitchRoute['阶段'], fallback = false) => connection?.handover(switchRoute({
        from: eff.脑, to: target, short: plan.simple, turns: plan.turns, fallback, ...handoffWriters({ kind: eff.脑, session: currentSession, pick: sourcePick }, { kind: target, external })
      }, (kind) => this.waits.stats.handoff(kind), 阶段))
      route(handoffPlan(), previewExternal(id, target, chosen), 'connecting')
      if (r.opening) await (stopWaiting(r), r.opening.catch(() => undefined)) // #156：旧的那家还没连上就放手，交接也不找它写
      if (signal?.aborted) return
      // 先把新大脑起起来、查好登录（不开会话、不花额度）；起不来就什么都不变
      const stamp = this.refresh?.stamp(target)
      fresh = this.make(id, target)
      const next = fresh
      let exited = false
      let committed = false
      // 一起来就挂上：换成之前它退出了就不算；换成之后照常转给带话
      next.onEvent((e) => {
        if (committed) this.onEvent(id, next, e)
        else if (e.t === 'exit') exited = true
      })
      const info = await openSwitchCandidate(next, work, signal)
      const listed = target !== 'claude' || !setting?.模型 || !!parsePick(setting.模型) || await waitConnection(this.claudeListed?.() ?? Promise.resolve(true), signal)
      if (signal?.aborted) return
      if (connection && target === 'claude' && info.登录 === '没登录' && !externalModel(target, chosen, info)) {
        throw new Error('Claude Code 没登录')
      }
      const claude = target === 'claude' ? this.claudeModels?.() : undefined, models = claude?.列表 ?? info.可选模型
      const external = confirmSwitch(target, setting?.模型, externalModel(target, chosen, info), { models, read: info.目录已加载 !== false && (listed || !claude?.问到) }, connection?.shown)
      if (exited) throw new Error(`${BRAIN_NAMES[target]} 起来后马上退出了，没换`)
      // 与上面的取消检查在同一同步段（下面都是同步的）。推出交接阶段后，即使关闭弹窗也继续原有交接。
      try {
        this.recoverPartial(r) // 上一轮留着的半截先补进对话，交接要点才是全的
      } catch {
        // 补不进去也照换
      }
      this.recordPid(id, next) // 交接期间退出也要等候选进程结束，旧进程仍在同一张表里。
      const plan = handoffPlan()
      route(plan, external, 'handover')
      const result = await this.composeHandoff(id, r, plan, work, { brain: next, pick: chosen, external }, {
        kind: eff.脑, session: currentSession, pick: sourcePick
      }, undefined, () => route(plan, external, 'handover', true))
      const now = assertUsable(this.place, id)
      if (r.removing || this.shuttingDown || this.rt.get(id) !== r) throw new Error('这段对话正在关闭')
      if (!allowedBrains(now.config!).includes(target)) throw new Error(`${BRAIN_NAMES[target]} 已经不在这位员工可选的大脑里了，没换`)
      if (身份 !== employeeIdentity(now.dir)) throw new Error('这位员工的文件夹已经换了，请重新选择大脑')
      if (exited) throw new Error(`${BRAIN_NAMES[target]} 起来后马上退出了，没换`)
      const file = writeHandoff(rec.dir, result.body, opts)
      try {
        setCurrentBrain(this.place.state, rec.dir, target, file, 身份, undefined, undefined, {
          ...(段 ? { 段 } : {}), ...(setting ? { 切换设置: setting } : {}),
          ...(external ? { 外发交接: { 收件模型: external, 校验: crypto.createHash('sha256').update(redact(result.body)).digest('hex') } } : {})
        })
      } catch (err) {
        fs.rmSync(path.join(rec.dir, '交接', file), { force: true })
        throw err
      }
      if (setting) {
        try {
          finishSwitchSettings(this.place.state, rec.dir, target)
        } catch {
          // 当前大脑已提交；读当前选择时重试，不能拿未同步的模型发话。
        }
      }
      try {
        clearSession(this.place.state, rec.dir)
      } catch {
        // 旧会话号留着也不会接：新大脑和它记的脑对不上。不能因为清不掉就报「没换」
      }
      const previous = r.brain
      if (!tasksEnabled(target)) {
        clearTimeout(r.notices?.timer)
        r.notices = undefined
      }
      r.brain = next; r.unreachable = false
      committed = true
      this.waits.opened(id, next) // 已经叫醒、查过登录：下一句不再画这两步
      r.info = info
      r.upgrade = undefined
      r.launchStamp = stamp
      r.launchVersion = this.refresh?.opened(target, stamp, info.版本)
      r.sessionId = undefined
      r.turnProvider = target === 'claude' ? parsePick(external)?.providerId : undefined
      try { r.configKey = this.configKey(rec) } catch { r.configKey = undefined }
      fresh = undefined
      previous?.close()
      try {
        startSegment(rec.dir)
        const count = plan.count === undefined ? '交接件数未核实' : `交接 ${plan.count} 件活`
        const model = setting?.模型 ? ` · ${models?.find((m) => m.id === setting.模型)?.名字 ?? setting.模型}` : ''
        const simplified = result.simplified ? ' · 这次用的是简版交接' : ''
        this.log(id, '标记', `换成了 ${BRAIN_NAMES[target]}${model} · ${count}${simplified} · 交接要点：交接/${file}`)
      } catch (err) {
        console.error(`[crewdeck] ${id} 换大脑后记一笔没写进去：${(err as Error).message}`)
      }
      this.emit(id, { t: 'info', info })
    } catch (err) {
      if (signal?.aborted) return
      this.queueUpdate(id, r, (q) => q.freeze(Infinity, '换大脑没成功'))
      throw err
    } finally {
      if (fresh) this.track(id, fresh) // 没换成就放掉的候选进程也记着：删除时等它退出
      fresh?.close()
      r.switching = false
      r.turnOpen = false
      this.pushStatus(id)
      this.releaseQueue(id, r)
    }
  }

  /** 实际连这家的员工里，有哪些正在跑（换 Key 要等他们结束）。 */
  providerBusy(providerId: string): string[] {
    const out: string[] = []
    for (const [id, r] of this.rt) {
      if (!r.turnOpen) continue
      const provider = r.handoffDraft?.provider ?? r.brain?.provider
      if (provider || r.switching) {
        if (provider === providerId) out.push(id)
        continue
      }
      // 首轮进程尚未绑定供应商时，按员工设置判断。
      try {
        if (parsePick(readBrainSettings(r.dir).claude?.模型)?.providerId === providerId) out.push(id)
      } catch { /* 设置读不出 */ }
    }
    return out
  }

  /** 某位员工这组 Claude 进程实际连的第三方供应商；官方没有。 */
  providerOf(id: string): string | undefined {
    return this.rt.get(id)?.brain?.provider
  }

  /** 换 Key/删 Key：停掉实际连这家的所有 Claude 运行时，清会话，下一句开干净会话；不重放已经做过的工具。 */
  async stopProvider(providerId: string): Promise<void> {
    this.firstPages.stop(undefined, providerId)
    this.daily.stop(undefined, providerId)
    for (const [id, r] of this.rt) {
      if (r.handoffDraft?.provider === providerId) r.handoffDraft.controller.abort()
      const brain = r.brain
      if (!brain || brain.provider !== providerId) continue
      if (r.turnOpen) {
        try {
          await this.stop(id)
        } catch {
          // 已经停了
        }
      }
      try { r.brain?.close() } catch { /* 已经退了 */ }
      r.brain = undefined
      r.sessionId = undefined
      clearSession(this.place.state, r.dir)
      this.pushStatus(id)
    }
  }

  async stop(id: string, keepUnsent = false): Promise<void> {
    const r = this.rt.get(id)
    if (r?.keyCard) return this.answerKey(id, r.keyCard.id)
    // 已经在停了（连按两下）：不再起第二个到点关掉的计时，免得它留到下一轮误关
    if (!r?.turnOpen || r.switching || r.stopping) return
    r.stopping = true; r.keepUnsent = keepUnsent
    if (!r.internal || r.internal.public) this.queueUpdate(id, r, q => q.freeze(Infinity, '被你停下'))
    if (r.handoffDraft) {
      r.handoffDraft.controller.abort()
      return
    }
    const brain = r.brain
    if (!brain || stopWaiting(r)) return
    // 到点它还没停，就关掉它，记「被打断」
    r.stopTimer = setTimeout(() => {
      if (!r.turnOpen || r.brain !== brain || !r.stopping) return // 这一轮收尾时会清掉这个计时（endTurn），只有一个
      // 文件夹被挪走或换成了新员工：旧进程照样关掉、状态照样清（不然放回来还一直「在干活」），只是不往档案里写
      const stale = r.身份 !== employeeIdentity(r.dir)
      r.brain = undefined
      r.sessionId = undefined
      brain.close()
      const partial = { 话: [...r.partial.values()], 命令: [...r.running.values()] }
      if (stale) {
        this.rt.delete(id)
        this.broker.expire((c) => c.员工 === id)
        return
      }
      if (r.queueStart === undefined) {
        if (r.internal) this.archiveInternal(r, '标记', '停不下来，关掉了大脑')
        r.queueUncertain = true
        this.endTurn(id, r, false, true)
        return
      }
      try {
        for (const t of partial.话) if (t.trim()) this.log(id, '员工', `${t}（没说完）`)
        for (const c of partial.命令) this.log(id, '过程', { 种类: c.种类, 标题: c.标题, 结果: '没跑完' })
        this.log(id, '标记', '停不下来，关掉了大脑')
        this.log(id, '标记', '被打断')
        this.clearPartialFile(r) // 记进对话了才删
      } catch (err) {
        // 写不进去：半截内容留在状态目录，下次启动补进对话
        r.queueUncertain = true
        console.error(`[crewdeck] ${id} 停下时写不进记录：${(err as Error).message}`)
      } finally {
        this.endTurn(id, r, false, true, true)
      }
    }, this.stopTimeoutMs)
    await brain.interrupt()
  }

  /** 这个员工起过的大脑进程（带启动时间，防进程号被别的程序复用）：删除时要等它们都退出。 */
  private spawned = new Map<string, Map<number, string>>()
  private track(id: string, brain: Brain): void {
    if (!brain.pid) return
    const m = this.spawned.get(id) ?? new Map<number, string>()
    m.set(brain.pid, startTime(brain.pid))
    this.spawned.set(id, m)
  }

  private recordPid(id: string, brain: Brain): void {
    this.track(id, brain)
    if (!brain.pid) return
    try {
      const dir = this.rt.get(id)?.dir
      this.usage?.brainProcess({ 员工: id, ...(dir ? { 文件夹: dir } : {}), 大脑: brain.id, 进程号: brain.pid, 启动: startTime(brain.pid) })
    } catch {
      // 记不下只影响进程归属，不影响大脑
    }
    this.pids.record(id, brain.id, brain.pid)
  }

  private forgetPid(id: string, pid?: number | 'all'): void {
    this.pids.forget(id, pid)
  }

  /** 启动时：清掉上次留下的大脑进程；没结束的一轮补「被打断」，还挂着的卡补「作废（重启过）」。 */
  async startup(recoverTasks?: () => void | Promise<void>): Promise<void> {
    this.recovering = true
    const cleanup = this.pids.killLeftovers()
    try {
      for (const removal of interruptedRemovals(this.place)) {
        for (const clone of removal.clones) this.clearCloneState(clone)
        settleOwnerRemoval(this.place, removal.id, removal.identity, true)
      }
    } catch (err) {
      console.error(`[crewdeck] 没能补完分身回收：${(err as Error).message}`)
    }
    const records = listEmployees(this.place).flatMap(owner =>
      [owner, ...listClones(this.place, owner.id, owner.dir).map(clone => cloneRecord(owner, clone))])
    for (const rec of records) {
      if (rec.problems.length) continue // 链接员工、格式错的不碰
      try {
        // 老员工的当前大脑记着 ZCode（或员工.json 的旧主脑是 ZCode）：换成还能用的大脑，在主对话里说明一次。
        const rt0 = this.runtime(rec.id, rec.dir)
        const info = this.effective(rec)
        if (info.说明ZCode) {
          try {
            const said = readLog(rec.dir).entries.some((e) => e.类 === '标记' && typeof e.内容 === 'string' && e.内容.startsWith('ZCode 不再支持'))
            if (!said) this.log(rec.id, '标记', `ZCode 不再支持，换成了 ${BRAIN_NAMES[info.脑]}，接着原来的对话`)
            clearZCodeNotice(this.place.state, rec.dir)
          } catch (err) {
            // 小字没写成只影响提示，不挡启动和发话；记号留着，下次再试
            console.error(`[crewdeck] ${rec.id} 的 ZCode 下线说明没写进去：${(err as Error).message}`)
          }
        }
        try {
          this.recoverPartial(rt0)
        } catch {
          // 还写不进去：留着下次补
        }
        // 上次回答已送出、记录没写进去的：先补记（标「补记」），免得下面被当成没答、记成作废
        const answered = restoreUnlogged(this.unloggedFile(rec.dir), rec.dir, (卡, 状态) => this.runtime(rec.id, rec.dir).unlogged.set(卡, 状态))
        markInterruptedIfNeeded(rec.dir)
        if (SendQueue.exists(this.place.state, rt0.身份)) this.queueFor(rt0)
        const last = new Map<string, string>()
        for (const e of readLog(rec.dir).entries) {
          if (e.类 !== '确认') continue
          const c = e.内容 as { 卡?: unknown; 状态?: unknown }
          if (typeof c.卡 === 'string' && typeof c.状态 === 'string') last.set(c.卡, c.状态)
        }
        for (const [卡, 状态] of last) {
          if (状态 === '等你' && !answered.has(卡)) appendEntry(rec.dir, '确认', { 卡, 状态: '作废', 原因: '重启过' })
        }
      } catch {
        // 一个员工读不出不影响别人
      }
    }
    await cleanup
    recoverPages(this.place.state, records)
    if (this.shuttingDown) return
    this.firstPages.recover(records, id => this.retryPage(id, true))
    await recoverTasks?.()
    this.recovering = false
    // 恢复期间的联网和后台唤醒统一到这里处理。每位员工先送队首，再看内部轮。
    for (const [id, r] of this.rt) if (r.queue?.next() || r.notices?.wake) this.releaseQueue(id, r)
  }

  private async waitForBrains(id: string, alreadyClosing?: number): Promise<void> {
    const mine = new Map(this.spawned.get(id) ?? [])
    for (const old of this.pids.entries(id)) if (old.启动) mine.set(old.pid, old.启动)
    const own = (pid: number) => !!mine.get(pid) && startTime(pid) === mine.get(pid)
    for (const pid of mine.keys()) {
      if (pid !== alreadyClosing && own(pid)) {
        try { process.kill(pid, 'SIGTERM') } catch { /* 刚退出了 */ }
      }
    }
    for (const pid of mine.keys()) {
      if (own(pid) && !(await waitGone(pid, () => own(pid))) && own(pid)) {
        throw new Error('它的大脑进程关不掉，过一会儿再试')
      }
    }
    this.spawned.delete(id)
    this.forgetPid(id, 'all')
  }

  /**
   * 删除员工：它的文件夹挪进废纸篓（不是彻底删掉）。先锁住不接新活，忙或在等你确认就拦下；放掉大脑、等进程退出，再挪；
   * 挪不动就恢复原样（解锁、什么都不清，下一句话重新起大脑、接回原来的会话）；挪成功才清 Crewdeck 自己记的关于它的状态。
   * 各家大脑自己存的原始记录不动。
   */
  async remove(id: string, confirmedClones: string[] = []): Promise<void> {
    if (!this.trash) throw new Error('这里没有废纸篓可用')
    const dir = employeeDirOf(this.place, id)
    const r = this.runtime(id, dir)
    if (r.removing) throw new Error('正在删除它')
    const busy = () => {
      if (this.tasks?.occupied(id) || this.tasks?.unfinished(id)) throw new Error('后台还有没做完的活，等它们收尾或撤掉再删除')
      return this.status(id) !== '空闲'
    }
    if (busy()) throw new Error('它在干活，先让它停下')
    const clones = clonesForRemoval(this.place, id, dir)
    if (clones.length !== confirmedClones.length || !clones.every((clone) => confirmedClones.includes(clone.id))) {
      throw new Error('开着的分身有变化，请重新确认删除')
    }
    const children = clones.map((clone) => ({ clone, runtime: this.runtime(clone.id, clone.dir) }))
    if (children.some(({ runtime }) => runtime.removing)) throw new Error('有分身正在关闭，稍后再删')
    if (children.some(({ clone }) => this.tasks?.occupied(clone.id) || this.tasks?.unfinished(clone.id))) throw new Error('有分身手上还有没做完的活，等它们收尾或撤掉再删除')
    this.firstPages.stop(id)
    this.daily.stop(id)
    r.removing = true
    const rollbacks: Array<() => void> = []
    let removalIdentity: string | undefined
    let moved = false
    for (const { clone, runtime } of children) {
      runtime.removing = true
      this.deferClose(clone.id, runtime, false)
    }
    try {
      // 起大脑的那一次要收尾干净
      if (r.opening) await r.opening.catch(() => undefined)
      if (busy()) throw new Error('它在干活，先让它停下')
      const queue = this.queueFor(r)
      const real = fs.realpathSync(dir) // 挪走以后就算不出了：状态文件按它的真实路径记
      // Crewdeck 的状态目录放在它的文件夹里（自定义目录）：整个挪走会连别的员工的状态一起带走，不删
      const native = (p: string) => {
        try {
          return fs.realpathSync.native(p) // 取系统认的真实大小写
        } catch {
          return p
        }
      }
      const rel = path.relative(native(dir), native(this.place.state))
      if (rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))) throw new Error('Crewdeck 的状态目录放在它的文件夹里，删它会把别人的状态一起带走，先把状态目录挪出去')
      const b = r.brain
      r.brain = undefined
      r.info = undefined
      r.sessionId = undefined
      r.configKey = undefined
      if (b) this.track(id, b)
      b?.close()
      await this.waitForBrains(id, b?.pid)
      for (const { clone, runtime } of children) {
        await this.retireClone(clone, runtime)
        rollbacks.push(this.queueFor(runtime).archiveUnsent(clone.dir))
      }
      if (this.shuttingDown || r.身份 !== employeeIdentity(dir)) throw new Error('员工的文件夹已换，请重新确认删除')
      removalIdentity = markOwnerRemoval(this.place, id, dir)
      const ownerName = (() => {
        try { return readEmployee(id, dir).config?.名字 ?? id } catch { return id }
      })()
      // 旧版已经关掉、不在当前名单里的分身，文件夹还在员工目录下：挪进废纸篓前先把可验证的归属和会话证据补下来。
      try {
        syncCloneAttributions(this.place, id)
      } catch {
        // 补不下也不挡删除；这一轮之后归档目录还在废纸篓，能读到的归属照旧
      }
      try {
        await syncCloneArchives(this.place, id)
      } catch {
        // 归档补读没成：下一轮扫库或废纸篓里的归档仍可重试
      }
      // 挪走以后按名册就找不到它的用量回执了（#54）：先把已送审的那几笔记进账，记不下也不挡删除
      try {
        ingestReceipts(this.place, { 员工: id, 名字: ownerName, 员工身份: employeeIdentity(dir) }, new Date())
      } catch {
        // 不挡删除
      }
      // 分身退出名单前，同样保全它们的会话、归属和回执。
      for (const { clone } of children) {
        let name = clone.id
        try {
          name = `${ownerName} · ${clone.number}`
          rememberCloneOwner(this.place, clone, { 名字: ownerName })
          preserveCloneSessions(this.place, clone, name)
        } catch {
          // 还有归属/回执可补，不挡删除
        }
        try {
          ingestReceipts(this.place, { 员工: clone.id, 名字: name, 员工身份: clone.identity }, new Date())
        } catch {
          // 同上
        }
      }
      await this.trash(dir)
      moved = true
      for (const { clone } of children) {
        this.clearCloneState(clone)
        this.emit(clone.id, { t: 'clone-closed', 本人: id })
      }
      if (removalIdentity) {
        try { settleOwnerRemoval(this.place, id, removalIdentity, true) } catch (err) {
          console.error(`[crewdeck] 删除意图留到重开清理：${(err as Error).message}`)
        }
      }
      // 挪成功了：清 Crewdeck 自己记的
      const rm = (f: string) => {
        try {
          fs.rmSync(f, { force: true })
        } catch {
          // 清不掉不挡着
        }
      }
      // 每一项各清各的：一项清不掉不挡着别的（文件夹已经进了废纸篓，这次算删成了）
      const each = (fn: () => void) => {
        try {
          fn()
        } catch (err) {
          console.error(`[crewdeck] 删除 ${id} 后清状态没清干净：${(err as Error).message}`)
        }
      }
      each(() => queue.forget())
      each(() => forgetNewChat(this.place.state, r.身份))
      each(() => clearSession(this.place.state, real))
      each(() => forgetCurrentBrain(this.place.state, real))
      each(() => forgetGuard(this.place, real))
      each(() => forgetNotice(this.place.state, real))
      rm(this.partialFile(real))
      rm(`${this.partialFile(real)}.补记中`)
      rm(this.unloggedFile(real))
      each(() => forgetLook(this.place, id))
      each(() => forgetRoutines(this.place, id))
      each(() => this.daily.forget(id))
      const t = this.partialTimers.get(r)
      if (t) clearTimeout(t)
      this.partialTimers.delete(r)
      this.broker.expire((c) => c.员工 === id)
      this.rt.delete(id)
    } catch (err) {
      if (!moved) {
        for (const undo of rollbacks) undo()
        if (removalIdentity) {
          try { settleOwnerRemoval(this.place, id, removalIdentity, false) } catch { /* 下次仍可按原目录核对 */ }
        }
        for (const { clone, runtime } of children) {
          runtime.removing = false
          runtime.stopping = false
          this.pushStatus(clone.id)
        }
      }
      r.removing = false
      this.pushStatus(id)
      throw err
    }
  }

  /** 编号没变、文件夹已经换成新员工了（叫回来的总管是新建立的）：旧实例整个放掉，别让它的会话、卡片、半截接到新人身上。 */
  discardStale(id: string): boolean {
    const r = this.rt.get(id)
    if (!r) return false
    let dir: string
    try {
      dir = employeeDirOf(this.place, id)
    } catch {
      return false
    }
    if (r.身份 === employeeIdentity(dir)) return false
    this.runtime(id, dir) // 按身份清：关旧大脑、清卡片和半截、把运行记录换掉
    return true
  }

  /** 这个员工编号的运行实例整个放掉（入职一个同名的新员工前：旧员工的大脑、卡片、半截不能接到新员工身上）。 */
  forget(id: string): void {
    const r = this.rt.get(id)
    if (r) {
      if (r.removing) throw new Error(`「${id}」这位员工正在被删除，等删完再入职`)
      if (r.turnOpen) throw new Error(`「${id}」这个名字的员工还在干活，等它停下再入职`)
      const b = r.brain
      r.brain = undefined
      if (r.stopTimer) clearTimeout(r.stopTimer)
      const t = this.partialTimers.get(r)
      if (t) clearTimeout(t)
      this.partialTimers.delete(r)
      b?.close()
      this.rt.delete(id)
    }
    this.broker.expire((c) => c.员工 === id)
  }

  shutdown(): Promise<void> {
    this.shuttingDown = true
    const drafts = Promise.all([this.firstPages.shutdown(), this.daily.shutdown()])
    for (const [id, r] of this.rt.entries()) {
      r.handoffDraft?.controller.abort()
      const b = r.brain
      r.brain = undefined
      if (r.stopTimer) clearTimeout(r.stopTimer)
      clearTimeout(r.notices?.timer)
      const t = this.partialTimers.get(r)
      if (t) clearTimeout(t)
      this.partialTimers.delete(r)
      if (r.turnOpen) {
        try {
          this.flushPartial(id, r) // 退出时保留当前轮的半截
          r.page?.turn?.finish()
          if (r.internal && !r.internal.public) this.archiveInternal(r, '收尾', '应用退出')
          else this.clearPartialFile(r) // 记进对话了，状态目录里那份不再要（免得下次启动重复补）
        } catch {
          // 写不进去：状态目录里那份留着，下次启动补
        }
      }
      b?.close()
    }
    this.rt.clear()
    return drafts.then(() => this.pids.killLeftovers())
  }
}

function redactPartial(r: Runtime): { 话: string[]; 命令: Array<{ 种类: string; 标题: string }> } {
  return {
    话: [...r.partial.values()].map((t) => redact(safeStream(hideText(t, r.secrets)))),
    命令: [...r.running.values()].map((c) => ({ 种类: c.种类, 标题: redact(hideText(c.标题, r.secrets)) }))
  }
}
