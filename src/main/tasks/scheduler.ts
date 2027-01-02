import { connectivity, WAIT_START } from '../connectivity'
import { deferOffline, interruptedWaiting, requeueInterrupted, started } from './reconnect'
import { maskKeys } from '../api-keys/mask'
import { commandLog, CommandRun, type CommandLaunch } from './command-runner'
import { finishCommand, type CommandRecord } from './command-record'
import { restrictedTask } from '../continuity/sharing'
import { projectAt } from '../continuity/project'
import fs from 'node:fs'
import path from 'node:path'
import { employeeIdentity } from '../brains/current'
import { redact } from '../conversation/redact'
import { BRAIN_NAMES, LEGACY_BRAIN_NAMES, type BrainId, type PeerAccess } from '../../shared/types'
import { readBrainSettings } from '../employees/brain-settings'
import { FixedBriefError, readFixedBrief } from '../employees/fixed-brief'
import { tasksEnabled } from './enabled'
import { userOnlyFiles } from '../employees/guard'
import { childInstructions } from './instructions'
import {
  applyDraft, nextNumber, finishRecord, interruptForRestart, isOpen, needsEmployee, noteProgress, noteStage, readBook, restartReplyLabel, retireZCode, stuckSince, writeBook, type TaskBook, type TaskRecord
} from './ledger'
import { carries, cleanFor, guardFor, type ScrubHooks, type ScrubMode } from './leaks'
import { clearPosts, clearVerdict, dropLeaks, maskVerdict, POSTS, readPosts, readVerdict, type CommandDraft } from './protocol'
import type { TaskRunner } from './runner'
import { dispatchAccess, type TaskTarget, type TurnHooks } from './target'
export type { TaskTarget } from './target'

type Origin = 'user' | 'internal' | 'routine' | 'other'

/** 关分身时算「手上还有活」的任务：排队、在做、等员工回答，以及还等老板定。卡住不算（关时只提醒一句）。 */
export const holdsWork = (task: Pick<TaskRecord, '状态' | '等老板定'>): boolean =>
  task.状态 === '排队' || task.状态 === '在做' || task.状态 === '等员工回答' || !!task.等老板定

interface Note {
  text: string
  attempted?: boolean
}

interface EmployeeTasks {
  target: TaskTarget
  identity: string
  book: TaskBook
  /** 仅收稿时待过目的子轮用开轮设置，按派活顺序隔开，不写进台账。 */
  pendingReview?: Map<number, TaskTarget>
  notes: Note[]
  turn?: TaskTurn
  storageBlocked?: boolean
  recoveryPending?: boolean
}

export interface TaskReport {
  uuid: string
  title: string
}

export interface TaskTurn {
  restricted?: boolean
  ref: EmployeeTasks
  origin: Origin
  writable: boolean
  completedReports?: TaskReport[]
  /** 这一轮里老板插进来答过话（点选项、轮内插答）的时刻：收轮时只清这个时刻之前问的，之后新问的留着。 */
  answeredAt?: string
  /** 老板这一轮答过的问题题面：同轮补写的同一道题算已答，别又挂回托盘。 */
  answeredTexts?: string[]
  delivered?: { notes: Note[]; commands: number[]; tasks: Array<{ uuid: string; step: number }> }
}

interface TurnResult {
  /** 正常收轮才接稿；交没交代只看「已交代」稿，不看员工这一轮说了什么。 */
  normal: boolean
}

const lostSession = (text: string | undefined) => !!text && /会话/.test(text) && /接不上|找不到|丢了|不存在/.test(text)

/** 台账里给总管看的大脑名：旧记录里的 zcode 显示成 ZCode，不出现空白。 */
const brainName = (brain: string): string => BRAIN_NAMES[brain as BrainId] ?? LEGACY_BRAIN_NAMES[brain] ?? brain

const STUCK_REMINDER_DELAY_MS = 30 * 60_000
const STUCK_REMINDER_RETRY_DELAYS_MS = [10 * 60_000, 6 * 60 * 60_000, 24 * 60 * 60_000]

export interface StuckReminder {
  attemptAt: string
  cards: Set<string>
}

function dueStuckCards(book: TaskBook, now: number): TaskRecord[] {
  return book.活.filter((task) => {
    if (task.状态 !== '卡住' || task.停止) return false
    const since = stuckSince(task) ?? task.卡住初见于
    if (!since || !(now - Date.parse(since) >= STUCK_REMINDER_DELAY_MS)) return false
    const attempt = task.卡住复查
    if (!attempt) return true
    const retryDelay = STUCK_REMINDER_RETRY_DELAYS_MS[attempt.次数 - 1]
    return !attempt.已发起 && retryDelay !== undefined && now - Date.parse(attempt.尝试于) >= retryDelay
  })
}

function matchingStuckAttempt(task: TaskRecord, reminder: StuckReminder): TaskRecord['卡住复查'] {
  if (task.状态 !== '卡住' || task.停止 || !reminder.cards.has(task.UUID)) return undefined
  const attempt = task.卡住复查
  return attempt?.尝试于 === reminder.attemptAt ? attempt : undefined
}

interface Hooks extends ScrubHooks, TurnHooks {
  peerAccess?: (employee: string) => PeerAccess | { 变化: string[] } | undefined
  commandEnv?: (target: TaskTarget) => NodeJS.ProcessEnv
  commandNote?: (target: TaskTarget, row: CommandRecord) => void
  wake: (target: TaskTarget) => void
  mark: (target: TaskTarget, text: string) => void
  changed?: (target: TaskTarget) => void
}

export class TaskScheduler {
  private readonly employees = new Map<string, EmployeeTasks>()
  private readonly active = new Map<string, { ref: EmployeeTasks }>()
  private readonly commands = new Set<CommandRun>()
  private order = 0
  private closing = false

  constructor(private runner: Pick<TaskRunner, 'run' | 'stop' | 'ready'> & Partial<Pick<TaskRunner, 'releaseOf' | 'recover' | 'cleaning'>>, private hooks: Hooks) {}

  private readonly clean = (target: TaskTarget, text: string, mode?: ScrubMode) => cleanFor(this.hooks, target, text, mode)
  private readonly guard = (target: TaskTarget) => guardFor(this.hooks, target)

  private live(ref: EmployeeTasks): boolean {
    return this.employees.get(ref.target.employee) === ref && employeeIdentity(ref.target.dir) === ref.identity
  }

  private usable(ref: EmployeeTasks): boolean {
    return this.live(ref) && tasksEnabled(ref.target.brain)
  }

  private ensure(target: TaskTarget): EmployeeTasks {
    const identity = employeeIdentity(target.dir)
    const previous = this.employees.get(target.employee)
    if (previous?.identity === identity) {
      previous.target = target
      this.saveRecovery(previous)
      return previous
    }
    const book = readBook(target.dir)
    // ZCode 下线收尾先做：把旧活标成卡住，再走原来的重启收尾（两步都要跑，不能短路）。收尾改过就一定要落盘。
    const retired = retireZCode(book)
    let interrupted = interruptForRestart(book, connectivity.blocked)
    for (const row of book.命令 ?? []) {
      if (row.状态 !== '在跑' || row.进程组) continue
      finishCommand(row, '被打断')
      interrupted = true
    }
    const entry: EmployeeTasks = { target, identity, book, notes: [], recoveryPending: retired || interrupted }
    this.employees.set(target.employee, entry)
    this.saveRecovery(entry)
    // 收尾也算在跑，和本次新开的命令一起等。收干净前不开放重跑、不叫员工。
    for (const row of book.命令 ?? []) {
      if (row.状态 === '在跑' && row.进程组) this.trackCommand(entry, structuredClone(row))
    }
    return entry
  }

  private saveRecovery(ref: EmployeeTasks): boolean {
    if (!ref.recoveryPending) return true
    try {
      writeBook(ref.target.dir, ref.book)
      ref.recoveryPending = false
      return true
    } catch {
      this.hooks.mark(ref.target, '后台活的重启记录暂时存不下')
      return false
    }
  }

  private edit<T>(ref: EmployeeTasks, change: (book: TaskBook) => T): T {
    if (!this.live(ref)) throw new Error('员工已换')
    const book = structuredClone(ref.book)
    const result = change(book)
    writeBook(ref.target.dir, book, ref.book)
    ref.book = book
    ref.storageBlocked = false
    ref.recoveryPending = false
    return result
  }

  private note(ref: EmployeeTasks, text: string): void {
    ref.notes.push({ text: redact(text) })
    this.hooks.wake(ref.target)
  }

  /** 只在实际主轮开工前清旧稿，所有收尾都用本轮对象核对归属。 */
  begin(target: TaskTarget, origin: Origin): TaskTurn | undefined {
    if (this.closing || !tasksEnabled(target.brain)) return
    this.hooks.began?.(target, origin === 'user')
    try {
      const ref = this.ensure(target)
      const turn: TaskTurn = { ref, origin, writable: false }
      ref.turn = turn
      // 重启记录还没落盘：不接投稿，也不把内存里的新状态交给员工
      if (ref.recoveryPending) return turn
      try {
        clearPosts(target.dir)
        turn.writable = true
      } catch {
        this.hooks.mark(target, '后台活的投稿目录暂时不能使用')
      }
      return turn
    } catch {
      this.hooks.mark(target, '后台活的台账暂时读不了'); this.hooks.ended?.(target, false) // 这一轮没有收尾可等
      return undefined
    }
  }

  /** 只有真实用户发话获回执，才重置其后内部轮的纠正机会。 */
  sent(turn: TaskTurn, opts: { queued?: boolean; queuedAt?: string } = {}): void {
    const { ref } = turn
    if (ref.turn !== turn || !this.usable(ref) || turn.origin !== 'user') return
    const at = new Date().toISOString()
    try {
      this.edit(ref, (book) => {
        book.已纠正 = false
        // 排队消息按老板写它的时刻算：写的时候汇报已经发出来，才算他看过汇报。
        // 手动补发旧消息只能往前记，不能把已经看过汇报的时间倒退回去。
        const markAt = opts.queued ? opts.queuedAt : at
        if (markAt && (!book.老板上次发话 || markAt > book.老板上次发话)) book.老板上次发话 = markAt
        // 老板这一句真送到了：他替这些活问的事算有了回答。
        // 排队旧消息要是写在这件活提问之前，它答不了这个问题，别清。
        for (const task of book.活) {
          if (!task.等老板定) continue
          if (opts.queued && opts.queuedAt) {
            const asked = [...(task.经过 ?? [])].reverse().find((row) => row.状态 === '等老板定')
            if (asked && opts.queuedAt < asked.时间) continue
          }
          delete task.等老板定
          noteStage(task, '老板回答', at)
        }
      })
    } catch {
      this.hooks.mark(ref.target, '后台活的台账暂时存不下')
    }
    this.hooks.changed?.(ref.target)
  }

  /** 老板在员工这一轮里点选项或插话回答（不走新的一句）：清掉等老板定的记号，并记下他发过话。 */
  answered(target: TaskTarget, texts: readonly string[] = []): void {
    const ref = this.employees.get(target.employee)
    if (!ref || !this.live(ref) || !this.usable(ref)) return
    const at = new Date().toISOString()
    try {
      this.edit(ref, (book) => {
        book.老板上次发话 = at
        for (const task of book.活) {
          if (!task.等老板定) continue
          delete task.等老板定
          noteStage(task, '老板回答', at)
        }
      })
      if (ref.turn) {
        ref.turn.answeredAt = at
        if (texts.length) ref.turn.answeredTexts = [...(ref.turn.answeredTexts ?? []), ...texts.map((x) => x.trim()).filter(Boolean)]
      }
    } catch {
      this.hooks.mark(ref.target, '老板的回答暂时记不下')
    }
    this.hooks.changed?.(ref.target)
  }

  hasCommandResult(turn: TaskTurn): boolean {
    return !!turn.ref.book.命令?.some(c => c.待递话)
  }

  context(turn: TaskTurn): string {
    const { ref } = turn
    if (ref.turn !== turn || !this.usable(ref) || (turn.origin !== 'user' && turn.origin !== 'internal')) return ''
    // 重启记录还存不下：这次只告诉员工存储出了问题，别按磁盘上还不成立的状态安排续做
    if (ref.recoveryPending) return '后台活的重启记录暂时存不下：这次先不接后台活的稿件，等存储恢复再说'
    const tasks = ref.book.活.filter((task) => isOpen(task) || task.未交代 || task.状态 === '被打断' || this.undelivered(task))
    // 限用任务尚在排队或运行时不作无关轮次的背景。需要转达时，普通追问与内部汇报同样限用。
    const visible = tasks.filter(task => {
      if (!restrictedTask(task)) return true
      if (!needsEmployee(task)) return false
      if (turn.origin === 'internal' && !this.undelivered(task) && !task.未交代 && task.状态 !== '被打断') return false
      turn.restricted = true
      return true
    })
    const commands = turn.origin === 'internal' ? (ref.book.命令 ?? []).filter(c => c.待递话) : []
    // 命令输出只供交稿会话使用，不能作为本人或其他分身接续工作时的共享资料。
    if (commands.length) turn.restricted = true
    const notes = [...ref.notes]
    turn.delivered = {
      notes, commands: commands.map(c => c.编号),
      tasks: visible.filter(needsEmployee).map((task) => ({ uuid: task.UUID, step: task.子轮 }))
    }
    if (!visible.length && !notes.length && !commands.length) return ''
    const lines = visible.map((t) => [
      `「${t.标题}」${t.状态}（编号 ${t.编号}，只在稿件里用，对老板说事名）`,
      t.目录 && `目录 ${t.目录}`,
      t.大脑 && `交给 ${brainName(t.大脑)}`,
      t.模型 && `用模型 ${t.模型}${t.思考 ? `（思考 ${t.思考}）` : ''}`,
      t.未交代 && '还没向老板交代', t.可能给过 && '上次可能已给过你',
      this.undelivered(t) && '新通知', t.推断 && '推断',
      t.内容 && (this.undelivered(t) && t.状态 === '等员工回答' ? t.内容 : t.内容.slice(0, 360)),
      t.重启前?.题面 && `重启前的题面：${t.重启前.题面}`,
      t.重启前?.待续 && `${restartReplyLabel(t.重启前)}：${t.重启前.待续.slice(0, 360)}`
    ].filter(Boolean).join(' · '))
    lines.push(...commands.map(c => c.待递话!))
    lines.push(...notes.map((n) => (n.attempted ? '上次可能已给过你 · ' : '') + n.text))
    const historical = ref.book.活.length - tasks.length
    if (historical) lines.push(`另有 ${historical} 件已结束，需要时自己查台账`)
    return lines.join('\n')
  }

  private undelivered(task: TaskRecord): boolean {
    return needsEmployee(task) && task.已交给 < task.子轮
  }

  /**
   * 这一轮看过的活记成已交给。交没交代只看员工投的「已交代」稿（在 finish 里处理），不从话里猜；
   * 没投的兜底：内部轮正常收轮就当汇报过（老板下一次发话收起，不永远挂着）；老板发话那一轮
   * 还挂着「还没交代」的，交回要再叫员工一次的那几件，等稿件处理完再看要不要叫。
   */
  private deliver(turn: TaskTurn, { normal }: TurnResult): { followUp: string[]; arrange: string[] } {
    const { ref, delivered } = turn
    if (!delivered) return { followUp: [], arrange: [] }
    const followUp: string[] = []
    // 老板发话那一轮看到了被打断的活、却没顺手安排：收轮再叫一次内部轮
    const arrange: string[] = []
    if (delivered.tasks.length || delivered.commands.length) {
      const at = new Date().toISOString()
      this.edit(ref, (book) => {
        if (normal) for (const row of book.命令 ?? []) {
          if (!delivered.commands.includes(row.编号)) continue
          delete row.待递话
          row.交代于 = at
        }
        for (const { uuid, step } of delivered.tasks) {
          const task = book.活.find((t) => t.UUID === uuid)
          if (!task || task.子轮 !== step || !needsEmployee(task)) continue
          if (normal) {
            task.已交给 = step
            delete task.可能给过
            if (!task.未交代) {
              // 被重启打断的活不算交代，但要一直等到员工接着说或自己收尾；
              // 老板这一轮只交代了别的事，收轮后专门叫一次内部轮来安排它
              if (turn.origin === 'user' && task.状态 === '被打断') arrange.push(uuid)
              continue
            }
            if (turn.origin === 'user') followUp.push(uuid)
            else {
              delete task.未交代
              if (task.状态 === '做完') task.交代于 = at
            }
          } else if (this.undelivered(task)) task.可能给过 = true
        }
      })
    }
    if (normal) ref.notes = ref.notes.filter((n) => !delivered.notes.includes(n))
    else for (const note of delivered.notes) note.attempted = true
    return { followUp, arrange }
  }

  /** 回报本轮是否接收了新派出，供主对话抑制普通的完成通知。 */
  finish(turn: TaskTurn, outcome: TurnResult): boolean {
    const { ref } = turn; this.hooks.ended?.(ref.target, outcome.normal)
    if (ref.turn !== turn || !this.usable(ref) || this.closing) return false
    ref.turn = undefined
    let accepted = false
    const errors: string[] = []
    let followUp: string[] = []
    let arrangeFor: string[] = []
    const wakeFor: string[] = []
    /** 这一轮员工自己收成做完、还没标已交代的：收完稿再叫他去汇报。 */
    const doneFor: string[] = []
    const reportedBefore = new Map(ref.book.活.map((task) => [task.UUID, task.交代于]))
    try {
      // 投稿在兜底汇报之前读：这轮有同件的「做完」稿时，好知道哪些已交代要跟着它一起判
      const posts = outcome.normal && turn.writable
        ? readPosts(ref.target.dir, ref.target.methodDir, text => this.clean(ref.target, text, '原话'), this.guard(ref.target)) : []
      const pendingBefore = new Set(ref.book.活.filter((task) => task.未交代).map((task) => task.编号))
      const deliveredNow = this.deliver(turn, outcome)
      followUp = deliveredNow.followUp
      arrangeFor = deliveredNow.arrange
      if (!outcome.normal || !turn.writable) return false
      if (turn.origin === 'routine' && ref.book.已纠正) this.edit(ref, (book) => { book.已纠正 = false })
      // 「已交代」说的是这一轮之前的结果，先处理：同轮再「接着说」不会把它退回；
      // 同轮也撤了那件的，等撤掉处理完再标（标的是这次撤单）。
      // 同一件同轮还投了「做完」的，等做完落成之后再收已交代：做完没落成，这条已交代也不认。
      const cancelled = new Set(posts.flatMap((x) => 'draft' in x && x.draft.操作 === '撤掉' ? [x.draft.编号] : []))
      const marked = (x: (typeof posts)[number]) => 'draft' in x && x.draft.操作 === '已交代'
      const late = (x: (typeof posts)[number]) => marked(x) && 'draft' in x && cancelled.has((x.draft as { 编号: number }).编号)
      // 进度最后收：同轮撤掉的，不管文件名先后都不再记进度
      const progress = (x: (typeof posts)[number]) => 'draft' in x && x.draft.操作 === '进度'
      const doneNo = (x: (typeof posts)[number]): number | undefined => {
        if ('draft' in x) return x.draft.操作 === '做完' ? x.draft.编号 : undefined
        return x.操作 === '做完' ? x.编号 : undefined
      }
      const done = new Set(posts.flatMap((x) => { const n = doneNo(x); return n === undefined ? [] : [n] }))
      const doneOk = new Set<number>()
      const sameDone = (x: (typeof posts)[number]) => {
        if (!('draft' in x)) return false
        return x.draft.操作 === '已交代' && !late(x) && done.has(x.draft.编号)
      }
      const ordered = [
        ...posts.filter((x) => marked(x) && !late(x) && !sameDone(x)),
        ...posts.filter((x) => !marked(x) && !progress(x) && doneNo(x) === undefined),
        ...posts.filter((x) => doneNo(x) !== undefined),
        ...posts.filter(sameDone),
        ...posts.filter(late),
        ...posts.filter(progress)
      ]
      for (const submitted of ordered) {
        if ('error' in submitted) {
          errors.push(`「${submitted.title ?? submitted.file}」没派出去：${submitted.error}`)
          continue
        }
        let { draft } = submitted
        // 同一件的「做完」没落成，跟着的「已交代」也不认，免得拿旧状态冒充汇报过
        if (draft.操作 === '已交代' && done.has(draft.编号) && !doneOk.has(draft.编号)) {
          const n = draft.编号
          const name = ref.book.活.find((t) => t.编号 === n)?.标题 ?? `编号 ${n} 的活`
          errors.push(redact(`「${name}」没标成已交代：同一轮的「做完」没成功，先补做完再交代`))
          continue
        }
        if ((draft.操作 === '等老板定' || draft.操作 === '进度') && draft.内容) draft.内容 = this.clean(ref.target, draft.内容)
        if (draft.操作 === '做完') {
          const n = draft.编号
          draft = { ...draft, 结果: this.clean(ref.target, draft.结果) } // 要进托盘，先过保密值
          // 验收页路径里带保密值的，不落盘、不存改坏的路径：退回让他换个文件名
          if (draft.验收页) {
            if (carries(draft.验收页, this.guard(ref.target)) || maskKeys(draft.验收页, 'reference') !== draft.验收页) {
              const name = ref.book.活.find((t) => t.编号 === n)?.标题 ?? `编号 ${n} 的活`
              errors.push(redact(`「${name}」没标成做完：验收页路径里像有保密值，换个文件名再投`))
              continue
            }
          }
        }
        // 点名了模型、没写大脑：记下员工现在的大脑（模型名是那家的），员工之后换了大脑，这件续做、重开也还交给原来那家
        if (draft.操作 === '派出' && draft.模型 && !draft.大脑) draft = { ...draft, 大脑: ref.target.brain }
        // 交给别的大脑：那个大脑用哪个模型由派活稿点名，没点名就由面板定死；都没有就不接，免得落回默认模型走别的计费账户
        if (draft.操作 === '派出' && draft.大脑 && draft.大脑 !== ref.target.brain) {
          const other = draft.大脑
          if (!tasksEnabled(other)) {
            errors.push(redact(`「${draft.标题}」没派出去：后台派活现在不能用 ${BRAIN_NAMES[other]}`))
            continue
          }
          let picked = !!draft.模型
          if (!picked) try { picked = !!readBrainSettings(ref.target.dir)[other]?.模型 } catch { picked = false }
          if (!picked) {
            errors.push(redact(`「${draft.标题}」没派出去：老板还没在大脑面板给你的 ${BRAIN_NAMES[other]} 选模型；派活稿写上「模型」点名用哪个，或者先请老板去面板选好，或者交给你自己的大脑`))
            continue
          }
        }
        try {
          if (draft.操作 === '跑命令') {
            this.launchCommand(ref, draft)
            accepted = true
            continue
          }
          let writtenAt = new Date().toISOString()
          try { writtenAt = fs.statSync(path.join(ref.target.dir, POSTS, submitted.file)).mtime.toISOString() } catch { /* 用现在 */ }
          // 已交代记收轮这一刻：员工常先写稿再说汇报，记稿件时刻会让老板中途插话就提前收起
          const at = draft.操作 === '已交代' ? new Date().toISOString() : writtenAt
          let fallback: TaskTarget | undefined
          const task = this.edit(ref, (book) => {
            const row = applyDraft(book, draft, ++this.order, turn.origin === 'internal', at, ref.target.work)
            if (draft.操作 === '派出' || draft.操作 === '接着说') {
              const snapshot = dispatchAccess(ref.target, this.hooks.peerAccess?.(ref.target.employee))
              row.协作 = snapshot.access
              fallback = snapshot.fallback
            }
            if (row.状态 === '排队' && connectivity.blocked) row.等联网 ??= '开工'
            const receipt = draft.操作 === '已交代'
            if ((turn.restricted && !receipt) || (turn.origin !== 'user' && draft.操作 === '派出')) {
              if (turn.restricted) row.接续限用 = true
              delete row.接续项目
              delete row.接续共享
            }
            return row
          })
          if (fallback) (ref.pendingReview ??= new Map()).set(task.顺序, fallback)
          if (draft.操作 === '撤掉') {
            ref.pendingReview?.delete(task.顺序)
            if (task.停止) this.runner.stop(task.UUID)
            else wakeFor.push(task.UUID)
          }
          if (draft.操作 === '做完') {
            doneOk.add(task.编号)
            doneFor.push(task.UUID)
          }
          if (draft.操作 === '派出') accepted = true
        } catch (error) {
          const name = draft.操作 === '派出' || draft.操作 === '跑命令' ? draft.标题 : ref.book.活.find((t) => t.编号 === draft.编号)?.标题 ?? `编号 ${draft.编号} 的活`
          const reason = (error as NodeJS.ErrnoException).code ? '台账暂时存不下' : (error as Error).message
          const what = { 等老板定: '没标成等老板定', 进度: '进度没记上', 已交代: '没标成已交代', 做完: '没标成做完' }[draft.操作 as string] ?? '没派出去'
          errors.push(redact(`「${name}」${what}：${reason}`))
        }
      }
      // 同轮的真做完稿被退回：内部轮的兜底汇报刚把「还没交代」清掉了，补回来，
      // 别让这件从待汇报里消失；等员工补好稿件再来一轮。
      const failedDone = [...done].filter((n) => !doneOk.has(n) && pendingBefore.has(n))
      if (failedDone.length) this.edit(ref, (book) => {
        for (const task of book.活) {
          if (!failedDone.includes(task.编号)) continue
          if (task.未交代 || task.状态 === '做完' || task.状态 === '不做了') continue
          task.未交代 = true
        }
      })
      if (turn.answeredAt) this.edit(ref, (book) => {
        for (const task of book.活) {
          if (!task.等老板定) continue
          const same = turn.answeredTexts?.some((text) => text && (text.includes(task.等老板定!) || task.等老板定!.includes(text)))
          if (!same) {
            // 只清老板答话之前问的；他答完这轮里新问的（不同题面）别一起清掉
            const asked = [...(task.经过 ?? [])].reverse().find((row) => row.状态 === '等老板定')
            if (asked && asked.时间 > turn.answeredAt!) continue
          }
          delete task.等老板定
          noteStage(task, '老板回答')
        }
      })
      if (errors.length) {
        errors.forEach((error, i) => { errors[i] = this.clean(ref.target, error) }) // 标题、文件名里也可能有
        if (ref.book.已纠正) for (const error of errors) this.hooks.mark(ref.target, error)
        else {
          this.edit(ref, (book) => { book.已纠正 = true })
          this.note(ref, errors.join('\n'))
        }
      }
    } catch {
      for (const error of errors.length ? errors : ['后台活的台账暂时存不下']) this.hooks.mark(ref.target, error)
    } finally {
      dropLeaks(ref.target.dir, this.guard(ref.target))
      // 同一条公开汇报可以有几件做完的活，按这一轮实际交代的件数交给通知。
      if (outcome.normal) {
        turn.completedReports = ref.book.活
          .filter((task) => task.状态 === '做完' && task.交代于 && task.交代于 !== reportedBefore.get(task.UUID))
          .map((task) => ({ uuid: task.UUID, title: task.标题 }))
      }
      // 老板发话那一轮看到做完的、却没投「已交代」，或撤下来的还没交代，或这轮自己收成做完还没交代：
      // 再叫员工一次。稿件都处理完再看，同轮标了已交代的就不叫。
      const pending = (uuid: string) => ref.book.活.find((t) => t.UUID === uuid)
      if (followUp.some((uuid) => pending(uuid)?.未交代) ||
          arrangeFor.some((uuid) => pending(uuid)?.状态 === '被打断') ||
          wakeFor.some((uuid) => { const t = pending(uuid); return !!t && this.undelivered(t) }) ||
          doneFor.some((uuid) => !!pending(uuid)?.未交代)) this.hooks.wake(ref.target)
      this.hooks.changed?.(ref.target)
      this.pump()
    }
    return accepted
  }

  /** 重开把未结活改为被打断，留给原员工决定接着做还是自己收尾。 */
  recover(targets: Iterable<TaskTarget>): void {
    for (const target of targets) {
      if (!tasksEnabled(target.brain)) continue
      try {
        const ref = this.ensure(target)
        // 落盘失败时不叫：磁盘上还是重启前的样子，先别让员工按没存下的状态做事
        if (ref.recoveryPending) continue
        for (const row of ref.book.命令 ?? []) {
          if (row.待递话 && !row.已记) this.recordCommand(ref, row)
        }
        for (const task of ref.book.活) this.order = Math.max(this.order, task.顺序)
        // 还挂着「还没向老板交代」的也叫：重开前安排的补报轮可能没跑成
        if (ref.book.命令?.some(c => c.待递话) || ref.book.活.some(t => !interruptedWaiting(t) && (this.undelivered(t) || t.未交代 || t.状态 === '被打断'))) this.hooks.wake(target)
      } catch {
        this.hooks.mark(target, '后台活的重启记录暂时读不了')
      }
    }
    if (!connectivity.blocked) this.networkChanged()
  }

  networkChanged(): void {
    if (this.closing || connectivity.blocked) return
    for (const ref of this.employees.values()) {
      if (!ref.book.活.some(interruptedWaiting) || !this.usable(ref)) continue
      try { this.edit(ref, requeueInterrupted) } catch {
        this.hooks.mark(ref.target, '后台活的重启记录暂时存不下')
      }
    }
    this.pump()
  }

  /** 老账可能没有卡住时刻，记首次看到它卡住的时间，只用于安排复查。 */
  stuckReminderEmployees(now: number): string[] {
    if (this.closing || !Number.isFinite(now)) return []
    const employees: string[] = []
    const needsObservation = (task: TaskRecord) => task.状态 === '卡住' && !task.停止 &&
      !stuckSince(task) && !Number.isFinite(Date.parse(task.卡住初见于 ?? ''))
    for (const ref of this.employees.values()) {
      if (ref.recoveryPending || !this.usable(ref)) continue
      if (ref.book.活.some(needsObservation)) {
        try {
          this.edit(ref, (book) => {
            const at = new Date(now).toISOString()
            for (const task of book.活.filter(needsObservation)) task.卡住初见于 = at
          })
        } catch {
          console.error('[crewdeck] 卡住的活首次观察时间暂时存不下')
        }
      }
      if (dueStuckCards(ref.book, now).length) employees.push(ref.target.employee)
    }
    return employees
  }

  prepareStuckReminder(employee: string, now: number): StuckReminder | undefined {
    const ref = this.employees.get(employee)
    if (this.closing || !ref || ref.turn || ref.recoveryPending || !this.usable(ref)) return undefined
    if (!dueStuckCards(ref.book, now).length) return undefined
    const attemptAt = new Date(now).toISOString()
    return this.edit(ref, (book) => {
      const cards = new Set<string>()
      for (const task of dueStuckCards(book, now)) {
        task.卡住复查 = { 尝试于: attemptAt, 次数: (task.卡住复查?.次数 ?? 0) + 1 }
        cards.add(task.UUID)
      }
      return { attemptAt, cards }
    })
  }

  /** 临发前从最新台账生成内容。已发起但不确定有没有送达的也去重。 */
  stuckReminderInput(turn: TaskTurn, reminder: StuckReminder): string | undefined {
    const { ref } = turn
    if (ref.turn !== turn || !turn.writable || turn.origin !== 'internal' || !this.usable(ref)) return undefined
    const current = (task: TaskRecord) => {
      const attempt = matchingStuckAttempt(task, reminder)
      return attempt && !attempt.已发起
    }
    if (!ref.book.活.some(current)) return undefined
    return this.edit(ref, (book) => {
      const lines = book.活.filter(current).map((task) => {
        if (restrictedTask(task)) turn.restricted = true
        task.卡住复查!.已发起 = true
        const completion = book.活.findLast((other) => other.状态 === '做完' && other.结果 && !other.推断 &&
          other.接替?.编号 === task.编号 && other.接替.子轮 === task.子轮)
        const evidence = completion ? `；接替它的编号 ${completion.编号} 已做完` : ''
        return `- 「${task.标题}」（编号 ${task.编号}）${evidence}`
      })
      return redact([
        '下面的后台活卡住超过半小时，仍未收尾。请逐件核对是否已在别处做完。确认做完就给原卡投「做完」，向老板汇报并标「已交代」。如果还要做，用「接着说」；确认无需再做，用「撤掉」。已有待老板回答的问题沿用原题面。只有核对到新结果或需要老板决定时才汇报，其余回「无需打扰」。',
        ...lines
      ].join('\n'))
    })
  }

  /** 大脑明确以失败收轮时才放回补试。进程掉线或送达不确定时保留去重。 */
  retryStuckReminder(turn: TaskTurn, reminder: StuckReminder): void {
    const { ref } = turn
    if (ref.turn !== turn || turn.origin !== 'internal' || !this.usable(ref)) return
    try {
      this.edit(ref, (book) => {
        for (const task of book.活) {
          const attempt = matchingStuckAttempt(task, reminder)
          if (attempt?.已发起 && attempt.次数 <= STUCK_REMINDER_RETRY_DELAYS_MS.length) delete attempt.已发起
        }
      })
    } catch {
      console.error('[crewdeck] 卡住的活补试状态暂时存不下')
    }
  }

  /** 侧栏算在跑的命令和后台活（排队、在做），等员工回答的归员工自己处理。 */
  count(employee: string): number {
    return this.summary(employee).件数
  }

  /** 还没结束的后台活（排队、在做、等你回答）的目录、方式和当前要它做的事：主进程判断草稿是不是还在被写。 */
  openWork(employee: string): Array<{ 标题: string; 交代: string; 待续?: string; 方式?: '只读' | '会改'; 目录?: string }> {
    const ref = this.employees.get(employee)
    if (!ref || !this.usable(ref)) return []
    return ref.book.活
      .filter((t) => t.状态 === '排队' || t.状态 === '在做' || t.状态 === '等员工回答')
      .map((t) => ({
        标题: t.标题,
        交代: t.交代,
        方式: t.方式,
        ...(t.待续 ? { 待续: t.待续 } : {}),
        ...(t.目录 ? { 目录: t.目录 } : {})
      }))
  }

  summary(employee: string): { 件数: number; 在做: string[] } {
    const ref = this.employees.get(employee)
    if (!ref || !this.usable(ref)) return { 件数: 0, 在做: [] }
    const live = ref.book.活.filter((t) => t.状态 === '排队' || t.状态 === '在做')
    const commands = (ref.book.命令 ?? []).filter(c => c.状态 === '在跑')
    const 在做 = [...live.filter(t => t.状态 === '在做'), ...commands]
      .sort((a, b) => a.编号 - b.编号)
      .map(t => '种类' in t ? `${t.种类} · ${t.标题}` : t.标题)
    return { 件数: live.length + commands.length, 在做 }
  }

  /** 手上还有没结束的活（排队、在做、等员工回答、卡住都要留着入口）：删本人前用。 */
  unfinished(employee: string): boolean {
    const ref = this.employees.get(employee)
    return !!ref && this.usable(ref) && ref.book.活.some((t) =>
      (t.状态 !== '做完' && t.状态 !== '不做了') || !!t.等老板定)
  }

  /** 关分身时算「手上还有活」的：排队、在做、等员工回答、还等老板定；接头还在收尾的也算。卡住不再挡关闭。 */
  closeBlocked(employee: string): boolean {
    if ([...this.active.values()].some(({ ref }) => ref.target.employee === employee)) return true
    const ref = this.employees.get(employee)
    return !!ref && this.usable(ref) && ref.book.活.some(holdsWork)
  }

  /** 关分身提醒用：台账里有几件做不下去、卡住的活。 */
  stuck(employee: string): number {
    const ref = this.employees.get(employee)
    if (!ref || !this.usable(ref)) return 0
    return ref.book.活.filter((t) => t.状态 === '卡住').length
  }

  /** 帮手报来一句进度：写进台账，长任务里命令输出再多也不会把进度挤出托盘。 */
  noteProgress(employee: string, uuid: string, records: Array<{ 时间: string; 一句: string }>): void {
    const ref = this.employees.get(employee)
    if (!ref || !this.live(ref) || !this.usable(ref) || !records.length) return
    try {
      this.edit(ref, (book) => {
        const task = book.活.find((t) => t.UUID === uuid)
        if (task) noteProgress(task, records)
      })
    } catch {
      // 台账暂时写不下：托盘还能从帮手对话里读到最近的进度
    }
  }

  occupied(employee: string): boolean {
    if (this.runningCommand(employee)) return true
    if ([...this.active.values()].some(({ ref }) => ref.target.employee === employee)) return true
    const ref = this.employees.get(employee)
    return !!ref && this.usable(ref) && ref.book.活.some((t) => t.状态 === '排队' || t.状态 === '在做')
  }

  busy(): string[] {
    return [...this.employees.keys()].filter((id) => this.occupied(id))
  }

  /** Count individual queued and running tasks, including a running task whose employee folder was moved. */
  pendingCount(): number {
    const pending = new Set(this.active.keys())
    for (const ref of this.employees.values()) {
      if (!this.usable(ref)) continue
      for (const task of ref.book.活) {
        if (task.状态 === '排队' || task.状态 === '在做') pending.add(task.UUID)
      }
    }
    return pending.size + this.commands.size
  }

  async stopTaking(): Promise<void> {
    this.closing = true
    await Promise.all([...this.commands].map(c => c.stop('被打断')))
  }

  runningCommand(employee: string): boolean {
    return [...this.commands].some(c => c.employee === employee)
  }

  async stopCloneCommands(employee: string) {
    await Promise.all([...this.commands].filter(c => c.employee === employee).map(c => c.stop('关分身')))
  }

  /** 窗口只能指定本会话的编号，不能传入要执行的脚本或目录。 */
  async commandAction(target: TaskTarget, number: number, action: '停掉' | '重跑') {
    if (this.closing || !tasksEnabled(target.brain)) throw new Error('员工已换')
    const { employee } = target
    // 启动时配置不可用的员工可能未载入。只在缺席时补读，已有会话不能换成同名的新员工。
    const ref = this.employees.get(employee) ?? this.ensure(target)
    if (ref.target.dir !== target.dir || !this.usable(ref)) throw new Error('员工已换')
    const row = ref.book.命令?.find(c => c.编号 === number)
    if (!row) throw new Error('找不到这条命令')
    if (action === '停掉') {
      const run = [...this.commands].find(c => c.employee === employee && c.row.编号 === number)
      if (!run) throw new Error('命令已结束')
      await run.stop('停掉')
      return
    }
    if (action !== '重跑' || (row.状态 !== '停掉' && row.状态 !== '被打断')) throw new Error('这条命令不能重跑')
    const id = this.launchCommand(ref, { ...row, 操作: '跑命令' })
    this.hooks.changed?.(ref.target)
    return id
  }

  private recordCommand(ref: EmployeeTasks, row: CommandRecord) {
    if (!this.hooks.commandNote) return
    try {
      this.hooks.commandNote(ref.target, row)
      this.edit(ref, book => { book.命令!.find(c => c.编号 === row.编号)!.已记 = true })
    } catch {
      this.hooks.mark(ref.target, '命令的递话暂时存不下')
    }
  }

  private launchCommand(ref: EmployeeTasks, draft: CommandDraft) {
    const { dir, work } = ref.target
    const 目录 = draft.目录 ?? work
    if (!目录) throw new Error('找不到员工的工作目录，请写上目录')
    const scrub = (s: string) => this.clean(ref.target, s)
    // 老板答过的保密值收稿时已经挡了，这里再管重跑旧命令
    if ([draft.命令, 目录].some(s => maskKeys(s) !== s || carries(s, this.guard(ref.target)))) {
      throw new Error('命令或目录含保密值，请改用 $变量名')
    }
    const env = () => {
      if (!this.usable(ref)) throw new Error('员工已换')
      return this.hooks.commandEnv?.(ref.target) ?? process.env
    }
    const 编号 = nextNumber(ref.book)
    const 开始 = new Date().toISOString()
    const row: CommandRecord = {
      类型: '命令', 编号, 种类: scrub(draft.种类), 标题: scrub(draft.标题), 命令: draft.命令, 目录, 开始,
      日志路径: path.join(dir, commandLog(编号)), 状态: '在跑', 已过: 0, 没过: 0, 失败项: [], 记录: [{ 时间: 开始, 一句: connectivity.blocked ? WAIT_START : '开跑' }],
      ...(connectivity.blocked ? { 等联网: true } : {})
    }
    // 先落账才启动。运行中的计数保存在独立对象，其他投稿引起的台账写入不提前发布它。
    this.edit(ref, book => {
      const list = book.命令 ??= []
      list.push(structuredClone(row))
    })
    this.trackCommand(ref, row, { dir, env, scrub, order: ++this.order })
    return 编号
  }

  private trackCommand(ref: EmployeeTasks, row: CommandRecord, launch?: CommandLaunch) {
    const { 编号 } = row
    const save = (register = false) => {
      if (!this.live(ref)) return false
      try {
        this.edit(ref, book => {
          const index = book.命令!.findIndex(c => c.编号 === 编号)
          book.命令![index] = structuredClone(row)
        })
      } catch {
        if (row.状态 === '在跑') return false
        // 保留已经拿到的结果，下次能写入时一起存。绝不因为存储错误重新执行。
        Object.assign(ref.book.命令!.find(c => c.编号 === 编号)!, row)
        this.hooks.mark(ref.target, '命令的结果暂时存不下')
      }
      if (register) return true
      if (!this.closing && row.待递话) {
        this.recordCommand(ref, row)
        this.hooks.wake(ref.target)
      }
      this.hooks.changed?.(ref.target)
      return true
    }
    const run = new CommandRun(ref.target.employee, row, save, launch)
    this.commands.add(run)
    void run.done.then(() => {
      this.commands.delete(run)
      save()
    })
  }

  private pump(): void {
    if (this.closing || connectivity.blocked) return
    const commands = [...this.commands].filter(c => c.resume).sort((a, b) => a.order! - b.order!)
    // 不设同时件数上限，也不按目录排队（老板 2026-12-07 定）：同一项目几件会改的活怎么不互相改乱，
    // 归派活的员工和 Shipwright 管（一件活一份代码副本），Crewdeck 只管派出去
    const ready = !this.runner.ready() ? [] : [...this.employees.values()].filter((ref) => !ref.storageBlocked && this.usable(ref)).flatMap((ref) =>
      ref.book.活.filter((t) => t.状态 === '排队' && !this.active.has(t.UUID)).map((task) => ({ ref, task })))
      .sort((a, b) => a.task.顺序 - b.task.顺序)
    for (const { ref, task } of ready) {
      while (commands.length && commands[0]!.order! < task.顺序) commands.shift()!.resume?.()
      this.active.set(task.UUID, { ref })
      void this.run(ref, task).finally(() => {
        this.active.delete(task.UUID)
        if (this.usable(ref)) this.hooks.changed?.(ref.target)
        this.pump()
      })
    }
    for (const command of commands) command.resume?.()
  }

  private async run(ref: EmployeeTasks, queued: TaskRecord): Promise<void> {
    const fallback = ref.pendingReview?.get(queued.顺序)
    const target = fallback ?? ref.target
    const uuid = queued.UUID
    const update = (change: (task: TaskRecord) => void) => {
      this.edit(ref, (book) => change(book.活.find((t) => t.UUID === uuid && t.子轮 === queued.子轮)!))
      this.hooks.changed?.(target)
    }
    let released: Promise<void> | undefined
    let stopTold = false
    try {
      // 上次异常退出留着的旧帮手还在收尾：等它和它的后代都退出再起新的，免得两件同时改一个工作副本
      if (this.runner.cleaning?.()) await this.runner.recover?.()
      if (!this.usable(ref) || this.closing) return
      // 等旧帮手收尾的这段时间里，这件可能被撤了或换了子轮：核对还在排队才起新的
      const waiting = ref.book.活.find((t) => t.UUID === uuid && t.子轮 === queued.子轮)
      if (connectivity.blocked || !waiting || waiting.状态 !== '排队' || waiting.停止) return
      const resuming = queued.等联网 === '续接'
      const brain = queued.大脑 ?? (resuming ? queued.会话?.brain ?? queued.实际大脑 : undefined)
      const methodDir = target.methodDir ?? target.dir
      const raw = readFixedBrief(methodDir), brief = raw && this.clean(target, raw, '原话')
      update((t) => {
        started(t)
        t.状态 = '在做'
        t.实际大脑 = brain ?? target.brain
        delete t.实际模型
        delete t.实际思考
        if (t.接续项目 && projectAt(queued.目录 ?? target.work)?.key !== t.接续项目) delete t.接续项目
        noteStage(t, '在做')
      })
      clearVerdict(target.dir, uuid)
      let pendingModel: Pick<TaskRecord, '实际模型' | '实际思考'> | undefined
      const request = (resume: TaskRecord['会话'], prompt: string) => this.runner.run({
        employee: target.employee, uuid, reviewed: fallback?.reviewed,
        prompt, resume, scrub: text => this.clean(target, text), ...(queued.目录 ? { cwd: queued.目录 } : {}), ...(brain ? { brain } : {}),
        expectedModel: resuming ? queued.续接模型 : undefined,
        ...(queued.模型 ? { 模型: queued.模型, ...(queued.思考 ? { 思考: queued.思考 } : {}) } : {}),
        onSession: session => {
          if (this.usable(ref) && !this.closing) update(t => { t.会话 = session })
        },
        onModel: (model, effort) => {
          if (!this.usable(ref) || this.closing) return
          pendingModel = undefined
          if (model === queued.模型 && effort === queued.思考) return
          const snapshot = { 实际模型: model, 实际思考: effort }
          try {
            update(t => Object.assign(t, snapshot))
          } catch {
            // 已经发出去了，记显示信息失败不能打断帮手，收尾写结果时一起补。
            pendingModel = snapshot
          }
        },
        instructions: childInstructions(target.dir, uuid, queued.方式, target.methods ??
          userOnlyFiles(methodDir).filter(f => f.startsWith('方法/')), methodDir, { brief, continuing: !!resume, access: queued.协作 }),
        remind: () => {
          if (this.usable(ref) && !this.closing) this.note(ref, `「${queued.标题}」15 分钟没动静`)
        }
      })
      const prompt = queued.待续 ?? queued.交代
      let result = await request(queued.会话, prompt)
      // 原会话接不上：等接头放开后新开一段，带上原交代，还算同一件事，老板看不到「重派」
      if (queued.会话 && result && !result.normal && !result.offline && lostSession(result.outcome.一句) && this.usable(ref) && !this.closing) {
        await result.released
        // 等放开的这段时间里老板可能撤了：撤了就不再新开
        const still = ref.book.活.find((t) => t.UUID === uuid && t.子轮 === queued.子轮)
        if (still && !still.停止 && this.usable(ref) && !this.closing) {
          clearVerdict(target.dir, uuid)
          const fresh = prompt.includes(queued.交代) ? prompt : `原交代：${queued.交代}\n${prompt}`
          update(t => { delete t.会话 })
          if (connectivity.blocked) {
            update(t => { t.状态 = '排队'; t.等联网 = '开工'; t.待续 = fresh })
            return
          }
          result = await request(undefined, fresh)
        }
      }
      released = result?.released
      if (!this.usable(ref) || this.closing) return
      const verdict = result?.normal ? readVerdict(target.dir, uuid) : undefined
      update((task) => {
        if (pendingModel) Object.assign(task, pendingModel)
        if (result?.session) task.会话 = result.session
        else if (result?.normal) delete task.会话
        if (result && deferOffline(task, result)) return
        if (task.停止) {
          // 只在确认退出时免汇报：接头还没确认退出，照样叫员工去告诉老板
          stopTold = !!task.交代于 && !!result?.exited
          finishRecord(task, '不做了', result?.exited
            ? '已撤掉，已产生的改动保留'
            : '已撤掉，接头还没确认退出，已产生的改动保留')
          // 员工撤的时候已经向老板交代过（同轮投了「已交代」）：不再叫他汇报一遍
          if (stopTold) {
            delete task.未交代
            task.已交给 = task.子轮
          }
        } else if (verdict) { // 帮手可能从文件里读到老板答过的保密值，自己写进结案
          const { 结果, 验收页 } = verdict, page = 验收页 && !carries(验收页, this.guard(target)) ? 验收页 : undefined
          finishRecord(task, verdict.结案, this.clean(target, verdict.内容), false, undefined, { 结果: 结果 && this.clean(target, 结果), 验收页: page })
        }
        else if (result?.normal && result.outcome.结果 === '做完了') finishRecord(task, '做完', result.text || '请核对子活档案', true)
        else if (result?.normal && result.outcome.结果 === '问了你') finishRecord(task, '等员工回答', result.text || '请核对题面', true)
        else finishRecord(task, '卡住', result?.outcome.一句 || '子活没正常收尾', true)
      })
      if (!stopTold && !ref.book.活.find(t => t.UUID === uuid)?.等联网) this.hooks.wake(target)
    } catch (error) {
      if (this.usable(ref) && !this.closing) {
        try {
          update((task) => {
            if (task.停止) finishRecord(task, '不做了', '已撤掉，已产生的改动保留')
            else {
              finishRecord(task, '卡住', (error as Error).message || '子活启动失败')
              // 固定交代还没读通，业务续话没有发出去。
              if (error instanceof FixedBriefError && queued.待续) task.待续 = queued.待续
            }
          })
          this.hooks.wake(target)
        } catch {
          ref.storageBlocked = true
          this.hooks.mark(target, `第 ${queued.编号} 件的结果暂时存不下`)
        }
      }
    } finally {
      maskVerdict(target.dir, this.guard(target), uuid)
      if (fallback && !ref.book.活.some(t => t.顺序 === queued.顺序 && t.状态 === '排队')) ref.pendingReview?.delete(queued.顺序)
      await (released ?? this.runner.releaseOf?.(uuid))
    }
  }
}
