import fs from 'node:fs'
import path from 'node:path'
import { employeeIdentity } from '../brains/current'
import { redact } from '../conversation/redact'
import { BRAIN_NAMES, LEGACY_BRAIN_NAMES, type BrainId } from '../../shared/types'
import { readBrainSettings } from '../employees/brain-settings'
import { tasksEnabled } from './enabled'
import { childInstructions } from './instructions'
import {
  applyDraft, finishRecord, interruptForRestart, isOpen, needsEmployee, noteProgress, noteStage, readBook, restartReplyLabel, retireZCode, writeBook, type TaskBook, type TaskRecord
} from './ledger'
import { clearPosts, clearVerdict, POSTS, readPosts, readVerdict } from './protocol'
import type { TaskRunner } from './runner'

export interface TaskTarget {
  employee: string
  dir: string
  brain: BrainId
  methods?: readonly string[]
  /** 做事方法所在文件夹：分身用本人的（方法共享），不写就用 target.dir。 */
  methodDir?: string
  /** 员工的工作目录：没写目录的活在这里做，排队时和写了目录的活按真实路径比。 */
  work?: string
}

/** 会改的活按真实目录排队：尾斜杠、符号链接、写没写目录都认成同一处。 */
function realPlace(dir: string): string {
  try {
    // native 版在 macOS 上还会把大小写对成磁盘上的真名
    return fs.realpathSync.native(dir)
  } catch {
    return path.resolve(dir)
  }
}

type Origin = 'user' | 'internal' | 'routine' | 'other'

interface Note {
  text: string
  attempted?: boolean
}

interface EmployeeTasks {
  target: TaskTarget
  identity: string
  book: TaskBook
  notes: Note[]
  turn?: TaskTurn
  storageBlocked?: boolean
  recoveryPending?: boolean
}

export interface TaskTurn {
  ref: EmployeeTasks
  origin: Origin
  writable: boolean
  /** 这一轮里老板插进来答过话（点选项、轮内插答）的时刻：收轮时只清这个时刻之前问的，之后新问的留着。 */
  answeredAt?: string
  /** 老板这一轮答过的问题题面：同轮补写的同一道题算已答，别又挂回托盘。 */
  answeredTexts?: string[]
  delivered?: { notes: Note[]; tasks: Array<{ uuid: string; step: number }> }
}

interface TurnResult {
  normal: boolean
  spoken: boolean
  reported?: ReadonlySet<number>
  /** 员工这一轮公开说的话：提到事名也算交代过。 */
  said?: string
  /** 最后一条公开的「员工」记录的时间：老板在这之后发话才算看过汇报。 */
  saidAt?: string
  /** 这一轮公开的「员工」发言和各自时间：按事名找到真正那条汇报，别用后面补话的时间。 */
  saidParts?: Array<{ 时间: string; 文字: string }>
}

const DONE = /做完|完成|办完|看完|查完|改完|改好|修好|好了|结果|卡住|撤掉|撤了|不做了|停了|交付|已交|验过|通过|过了/
const NOT_YET = /还没|尚未|未完成|没做完|回头|稍后|待会|晚点|在等|等反馈|还在|复验|仍在|预检|还没开始|未开始|待验收|等验收/

/** 一个事名里别的事名没有的三字片段：员工常用简称（「查颜色那件」），按片段认。 */
function marks(title: string, others: readonly string[]): string[] {
  const chars = [...title.replace(/\s+/g, '')]
  const out = new Set<string>()
  for (let i = 0; i + 3 <= chars.length; i++) {
    const piece = chars.slice(i, i + 3).join('')
    if (!others.some((o) => o.replace(/\s+/g, '').includes(piece))) out.add(piece)
  }
  return [...out]
}

/**
 * 员工这一轮有没有真的把这件事交代给老板：按标点分成短句，短句里提到这件活、并且同一句（或紧跟的
 * 结果句/下一行）有做完、卡住之类的结论。标题相近时只认最长的那个（「修导出样式」不会算成「修导出」）。
 */
export function reportedIn(said: string, title: string, others: readonly string[]): boolean {
  const norm = (s: string) => s.replace(/\s+/g, '')
  const mine = norm(title)
  const longer = others.filter((o) => norm(o).length > mine.length && norm(o).includes(mine))
  const pieces = marks(title, others).map(norm)
  const clausesOf = (line: string) => line.split(/[。！？!?，,；;]/).map(norm).filter(Boolean)
  const named = (clause: string): boolean => {
    if (longer.some((o) => clause.includes(norm(o)))) return false
    return clause.includes(mine) || pieces.some((p) => clause.includes(p))
  }
  const namedOther = (clause: string): boolean => others.some((o) => clause.includes(norm(o)))
  const done = (clause: string): boolean => DONE.test(clause) && !NOT_YET.test(clause)
  const lines = said.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const clauses = clausesOf(lines[i]!)
    for (let j = 0; j < clauses.length; j++) {
      if (!named(clauses[j]!)) continue
      if (done(clauses[j]!)) return true
      if (clauses[j + 1] && !namedOther(clauses[j + 1]!) && done(clauses[j + 1]!)) return true
      if (!clauses[j + 1]) {
        const next = clausesOf(lines[i + 1] ?? '')
        if (next[0] && !namedOther(next[0]) && done(next[0])) return true
      }
    }
  }
  return false
}

const lostSession = (text: string | undefined) => !!text && /会话/.test(text) && /接不上|找不到|丢了|不存在/.test(text)

/** 台账里给总管看的大脑名：旧记录里的 zcode 显示成 ZCode，不出现空白。 */
const brainName = (brain: string): string => BRAIN_NAMES[brain as BrainId] ?? LEGACY_BRAIN_NAMES[brain] ?? brain

interface Hooks {
  wake: (target: TaskTarget) => void
  mark: (target: TaskTarget, text: string) => void
  changed?: (target: TaskTarget) => void
  /** 用这位员工认得的保密值再打一遍码（问话题面要进台账）。 */
  scrub?: (employee: string, text: string) => string
}

export class TaskScheduler {
  private readonly employees = new Map<string, EmployeeTasks>()
  private readonly active = new Map<string, { ref: EmployeeTasks; mode: TaskRecord['方式']; place: string }>()
  private order = 0
  private closing = false

  constructor(private runner: Pick<TaskRunner, 'run' | 'stop' | 'ready'> & Partial<Pick<TaskRunner, 'releaseOf'>>, private hooks: Hooks) {}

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
    const interrupted = interruptForRestart(book)
    const entry: EmployeeTasks = { target, identity, book, notes: [], recoveryPending: retired || interrupted }
    this.employees.set(target.employee, entry)
    this.saveRecovery(entry)
    return entry
  }

  private saveRecovery(ref: EmployeeTasks): void {
    if (!ref.recoveryPending) return
    try {
      writeBook(ref.target.dir, ref.book)
      ref.recoveryPending = false
    } catch {
      this.hooks.mark(ref.target, '后台活的重启记录暂时存不下')
    }
  }

  private edit<T>(ref: EmployeeTasks, change: (book: TaskBook) => T): T {
    if (!this.live(ref)) throw new Error('员工已换')
    const book = structuredClone(ref.book)
    const result = change(book)
    writeBook(ref.target.dir, book)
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
    try {
      const ref = this.ensure(target)
      const turn: TaskTurn = { ref, origin, writable: false }
      ref.turn = turn
      try {
        clearPosts(target.dir)
        turn.writable = true
      } catch {
        this.hooks.mark(target, '后台活的投稿目录暂时不能使用')
      }
      return turn
    } catch {
      this.hooks.mark(target, '后台活的台账暂时读不了')
      return undefined
    }
  }

  /** 只有真实用户发话获回执，才重置其后内部轮的计数和纠正机会。 */
  sent(turn: TaskTurn, opts: { queued?: boolean; queuedAt?: string } = {}): void {
    const { ref } = turn
    if (ref.turn !== turn || !this.usable(ref) || turn.origin !== 'user') return
    const at = new Date().toISOString()
    try {
      this.edit(ref, (book) => {
        book.内部已接 = 0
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
      this.hooks.mark(ref.target, '后台活的本轮计数暂时存不下')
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

  context(turn: TaskTurn): string {
    const { ref } = turn
    if (ref.turn !== turn || !this.usable(ref) || (turn.origin !== 'user' && turn.origin !== 'internal')) return ''
    const tasks = ref.book.活.filter((task) => isOpen(task) || task.未交代 || this.undelivered(task))
    const notes = [...ref.notes]
    turn.delivered = {
      notes,
      tasks: tasks.filter(needsEmployee).map((task) => ({ uuid: task.UUID, step: task.子轮 }))
    }
    if (!tasks.length && !notes.length) return ''
    const lines = tasks.map((t) => [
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
    lines.push(...notes.map((n) => (n.attempted ? '上次可能已给过你 · ' : '') + n.text))
    const historical = ref.book.活.length - tasks.length
    if (historical) lines.push(`另有 ${historical} 件已结束，需要时自己查台账`)
    return lines.join('\n')
  }

  private undelivered(task: TaskRecord): boolean {
    return needsEmployee(task) && task.已交给 < task.子轮
  }

  private deliver(turn: TaskTurn, { normal, spoken, reported, said, saidAt, saidParts }: TurnResult): void {
    const { ref, delivered } = turn
    if (!delivered) return
    let followUp = false
    if (delivered.tasks.length) {
      this.edit(ref, (book) => {
        for (const { uuid, step } of delivered.tasks) {
          const task = book.活.find((t) => t.UUID === uuid)
          if (!task || task.子轮 !== step || !needsEmployee(task)) continue
          if (normal) {
            const titles = book.活.filter((t) => t.UUID !== task.UUID).map((t) => t.标题)
            // 按事名判有没有真汇报：老板发话那轮和内部轮都一样；没有原话可判时才退回「开了口就算」
            const named = !!said && reportedIn(said, task.标题, titles)
            const told = spoken && (!!reported?.has(task.编号) || named || (turn.origin !== 'user' && !said))
            if (turn.origin === 'user' && task.未交代 && !told && this.undelivered(task)) followUp = true
            task.已交给 = step
            delete task.可能给过
            if (told) {
              delete task.未交代
              if (task.状态 === '做完') {
                const reportAt = saidParts
                  ?.filter((part) => reportedIn(part.文字, task.标题, titles))
                  .at(-1)?.时间
                task.交代于 = reportAt ?? saidAt ?? new Date().toISOString()
              }
            }
          } else if (this.undelivered(task)) task.可能给过 = true
        }
      })
    }
    if (normal) ref.notes = ref.notes.filter((n) => !delivered.notes.includes(n))
    else for (const note of delivered.notes) note.attempted = true
    if (followUp) this.hooks.wake(ref.target)
  }

  /** 回报本轮是否接收了新派出，供主对话抑制普通的完成通知。 */
  finish(turn: TaskTurn, outcome: TurnResult): boolean {
    const { ref } = turn
    if (ref.turn !== turn || !this.usable(ref) || this.closing) return false
    ref.turn = undefined
    let accepted = false
    const errors: string[] = []
    try {
      this.deliver(turn, outcome)
      if (!outcome.normal || !turn.writable) return false
      if (turn.origin === 'routine' && ref.book.已纠正) this.edit(ref, (book) => { book.已纠正 = false })
      for (const submitted of readPosts(ref.target.dir)) {
        if ('error' in submitted) {
          errors.push(`「${submitted.title ?? submitted.file}」没派出去：${submitted.error}`)
          continue
        }
        let { draft } = submitted
        if (draft.操作 === '等老板定' && draft.内容) draft.内容 = this.hooks.scrub?.(ref.target.employee, draft.内容) ?? draft.内容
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
          let writtenAt = new Date().toISOString()
          try { writtenAt = fs.statSync(path.join(ref.target.dir, POSTS, submitted.file)).mtime.toISOString() } catch { /* 用现在 */ }
          const task = this.edit(ref, (book) => applyDraft(book, draft, ++this.order, turn.origin === 'internal', writtenAt))
          if (draft.操作 === '撤掉') {
            if (task.停止) this.runner.stop(task.UUID)
            else if (this.undelivered(task)) this.hooks.wake(ref.target)
          }
          if (draft.操作 === '派出') accepted = true
        } catch (error) {
          const name = draft.操作 === '派出' ? draft.标题 : ref.book.活.find((t) => t.编号 === draft.编号)?.标题 ?? `编号 ${draft.编号} 的活`
          const reason = (error as NodeJS.ErrnoException).code ? '台账暂时存不下' : (error as Error).message
          errors.push(redact(draft.操作 === '等老板定' ? `「${name}」没标成等老板定：${reason}` : `「${name}」没派出去：${reason}`))
        }
      }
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
        if (ref.book.已纠正) for (const error of errors) this.hooks.mark(ref.target, error)
        else {
          this.edit(ref, (book) => { book.已纠正 = true })
          this.note(ref, errors.join('\n'))
        }
      }
    } catch {
      for (const error of errors.length ? errors : ['后台活的台账暂时存不下']) this.hooks.mark(ref.target, error)
    } finally {
      this.hooks.changed?.(ref.target)
      this.pump()
    }
    return accepted
  }

  /** 重开把未结活改为卡住，留给原员工决定后续。 */
  recover(targets: Iterable<TaskTarget>): void {
    for (const target of targets) {
      if (!tasksEnabled(target.brain)) continue
      try {
        const ref = this.ensure(target)
        if (ref.book.活.some((task) => this.undelivered(task))) this.hooks.wake(target)
      } catch {
        this.hooks.mark(target, '后台活的重启记录暂时读不了')
      }
    }
  }

  /** 侧栏只算还在跑的（排队、在做），等员工回答的归员工自己处理。 */
  count(employee: string): number {
    return this.summary(employee).件数
  }

  summary(employee: string): { 件数: number; 在做: string[] } {
    const ref = this.employees.get(employee)
    if (!ref || !this.usable(ref)) return { 件数: 0, 在做: [] }
    const live = ref.book.活.filter((t) => t.状态 === '排队' || t.状态 === '在做')
    return { 件数: live.length, 在做: live.filter((t) => t.状态 === '在做').map((t) => t.标题) }
  }

  /** 手上还有没结束的活（排队、在做、等员工回答、卡住都要留着入口）：关分身/删本人前用。 */
  unfinished(employee: string): boolean {
    const ref = this.employees.get(employee)
    return !!ref && this.usable(ref) && ref.book.活.some((t) =>
      (t.状态 !== '做完' && t.状态 !== '不做了') || !!t.等老板定)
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
    if ([...this.active.values()].some(({ ref }) => ref.target.employee === employee)) return true
    const ref = this.employees.get(employee)
    return !!ref && this.usable(ref) && ref.book.活.some((t) => t.状态 === '排队' || t.状态 === '在做')
  }

  busy(): string[] {
    return [...this.employees.keys()].filter((id) => this.occupied(id))
  }

  stopTaking(): void { this.closing = true }

  private pump(): void {
    if (this.closing || !this.runner.ready()) return
    while (this.active.size < 2) {
      const ready = [...this.employees.values()].filter((ref) => !ref.storageBlocked && this.usable(ref)).flatMap((ref) =>
        ref.book.活.filter((t) => t.状态 === '排队' && !this.active.has(t.UUID)).map((task) => ({ ref, task })))
        .sort((a, b) => a.task.顺序 - b.task.顺序)
      // 会改的活按项目目录排队：同一目录一次一件，不同目录可以同时做
      const placeOf = (ref: EmployeeTasks, task: TaskRecord) => {
        const dir = task.目录 ?? ref.target.work
        return dir ? realPlace(dir) : `员工:${ref.target.employee}`
      }
      // 一个目录在另一个里面（项目根目录和它的子目录）也算同一处
      const overlap = (a: string, b: string) => a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep)
      const candidate = ready.find(({ ref, task }) => task.方式 === '只读' ||
        ![...this.active.values()].some((r) => r.mode === '会改' && overlap(r.place, placeOf(ref, task))))
      if (!candidate) return
      const { ref, task } = candidate
      this.active.set(task.UUID, { ref, mode: task.方式, place: placeOf(ref, task) })
      void this.run(ref, task).finally(() => {
        this.active.delete(task.UUID)
        if (this.usable(ref)) this.hooks.changed?.(ref.target)
        this.pump()
      })
    }
  }

  private async run(ref: EmployeeTasks, queued: TaskRecord): Promise<void> {
    const { target } = ref
    const uuid = queued.UUID
    const update = (change: (task: TaskRecord) => void) => {
      this.edit(ref, (book) => change(book.活.find((t) => t.UUID === uuid && t.子轮 === queued.子轮)!))
      this.hooks.changed?.(target)
    }
    let released: Promise<void> | undefined
    try {
      update((t) => {
        t.状态 = '在做'
        t.实际大脑 = queued.大脑 ?? target.brain
        noteStage(t, '在做')
      })
      clearVerdict(target.dir, uuid)
      const request = (resume: TaskRecord['会话'], prompt: string) => this.runner.run({
        employee: target.employee, uuid,
        prompt, resume, ...(queued.目录 ? { cwd: queued.目录 } : {}), ...(queued.大脑 ? { brain: queued.大脑 } : {}),
        ...(queued.模型 ? { 模型: queued.模型, ...(queued.思考 ? { 思考: queued.思考 } : {}) } : {}),
        instructions: childInstructions(target.dir, uuid, queued.方式, target.methods ?? [], target.methodDir ?? target.dir),
        remind: () => {
          if (this.usable(ref) && !this.closing) this.note(ref, `「${queued.标题}」15 分钟没动静`)
        }
      })
      const prompt = queued.待续 ?? queued.交代
      let result = await request(queued.会话, prompt)
      // 原会话接不上：等接头放开后新开一段，带上原交代，还算同一件事，老板看不到「重派」
      if (queued.会话 && result && !result.normal && lostSession(result.outcome.一句) && this.usable(ref) && !this.closing) {
        await result.released
        // 等放开的这段时间里老板可能撤了：撤了就不再新开
        const still = ref.book.活.find((t) => t.UUID === uuid && t.子轮 === queued.子轮)
        if (still && !still.停止 && this.usable(ref) && !this.closing) {
          clearVerdict(target.dir, uuid)
          const fresh = prompt.includes(queued.交代) ? prompt : `原交代：${queued.交代}\n${prompt}`
          result = await request(undefined, fresh)
        }
      }
      released = result?.released
      if (!this.usable(ref) || this.closing) return
      const verdict = result?.normal ? readVerdict(target.dir, uuid) : undefined
      update((task) => {
        if (result?.session) task.会话 = result.session
        if (task.停止) {
          finishRecord(task, '不做了', result?.exited
            ? '已撤掉，已产生的改动保留'
            : '已撤掉，接头还没确认退出，已产生的改动保留')
        } else if (verdict) finishRecord(task, verdict.结案, verdict.内容)
        else if (result?.normal && result.outcome.结果 === '做完了') finishRecord(task, '做完', result.text || '请核对子活档案', true)
        else if (result?.normal && result.outcome.结果 === '问了你') finishRecord(task, '等员工回答', result.text || '请核对题面', true)
        else finishRecord(task, '卡住', result?.outcome.一句 || '子活没正常收尾', true)
      })
      this.hooks.wake(target)
    } catch (error) {
      if (this.usable(ref) && !this.closing) {
        try {
          update((task) => {
            if (task.停止) finishRecord(task, '不做了', '已撤掉，已产生的改动保留')
            else finishRecord(task, '卡住', (error as Error).message || '子活启动失败')
          })
          this.hooks.wake(target)
        } catch {
          ref.storageBlocked = true
          this.hooks.mark(target, `第 ${queued.编号} 件的结果暂时存不下`)
        }
      }
    } finally {
      await (released ?? this.runner.releaseOf?.(uuid))
    }
  }
}
