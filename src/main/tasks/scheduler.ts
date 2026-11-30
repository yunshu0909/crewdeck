import { employeeIdentity } from '../brains/current'
import { redact } from '../conversation/redact'
import type { BrainId } from '../../shared/types'
import { tasksEnabled } from './enabled'
import { childInstructions } from './instructions'
import {
  applyDraft, finishRecord, interruptForRestart, isOpen, needsEmployee, readBook, restartReplyLabel, writeBook, type TaskBook, type TaskRecord
} from './ledger'
import { clearPosts, clearVerdict, readPosts, readVerdict } from './protocol'
import type { TaskRunner } from './runner'

export interface TaskTarget {
  employee: string
  dir: string
  brain: BrainId
  methods?: readonly string[]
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
  delivered?: { notes: Note[]; tasks: Array<{ uuid: string; step: number }> }
}

interface TurnResult {
  normal: boolean
  spoken: boolean
  reported?: ReadonlySet<number>
}

interface Hooks {
  wake: (target: TaskTarget) => void
  mark: (target: TaskTarget, text: string) => void
  changed?: (target: TaskTarget) => void
}

export class TaskScheduler {
  private readonly employees = new Map<string, EmployeeTasks>()
  private readonly active = new Map<string, { ref: EmployeeTasks; mode: TaskRecord['方式'] }>()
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
    const entry: EmployeeTasks = { target, identity, book, notes: [], recoveryPending: interruptForRestart(book) }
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
  sent(turn: TaskTurn): void {
    const { ref } = turn
    if (ref.turn !== turn || !this.usable(ref) || turn.origin !== 'user') return
    if (!ref.book.内部已接 && !ref.book.已纠正) return
    try {
      this.edit(ref, (book) => { book.内部已接 = 0; book.已纠正 = false })
    } catch {
      this.hooks.mark(ref.target, '后台活的本轮计数暂时存不下')
    }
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
      `第 ${t.编号} 件「${t.标题}」${t.状态}（子轮 ${t.子轮}）`,
      t.未交代 && '还没向老板交代', t.可能给过 && '上次可能已给过你',
      this.undelivered(t) && '新通知', t.推断 && '推断',
      t.内容 && (this.undelivered(t) && t.状态 === '等员工回答' ? t.内容 : t.内容.slice(0, 360)),
      t.重启前?.题面 && `重启前的题面：${t.重启前.题面}`,
      t.重启前?.待续 && `${restartReplyLabel(t.重启前)}：${t.重启前.待续.slice(0, 360)}`
    ].filter(Boolean).join(' · '))
    lines.push(...notes.map((n) => (n.attempted ? '上次可能已给过你 · ' : '') + n.text))
    const historical = ref.book.活.length - tasks.length
    if (historical) lines.push(`另有 ${historical} 件已结束，可按编号查台账`)
    return lines.join('\n')
  }

  private undelivered(task: TaskRecord): boolean {
    return needsEmployee(task) && task.已交给 < task.子轮
  }

  private deliver(turn: TaskTurn, { normal, spoken, reported }: TurnResult): void {
    const { ref, delivered } = turn
    if (!delivered) return
    let followUp = false
    if (delivered.tasks.length) {
      this.edit(ref, (book) => {
        for (const { uuid, step } of delivered.tasks) {
          const task = book.活.find((t) => t.UUID === uuid)
          if (!task || task.子轮 !== step || !needsEmployee(task)) continue
          if (normal) {
            const told = spoken && (turn.origin !== 'user' || !reported || reported.has(task.编号))
            if (turn.origin === 'user' && task.未交代 && !told && this.undelivered(task)) followUp = true
            task.已交给 = step
            delete task.可能给过
            if (told) delete task.未交代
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
        const { draft } = submitted
        try {
          const task = this.edit(ref, (book) => applyDraft(book, draft, ++this.order, turn.origin === 'internal'))
          if (draft.操作 === '撤掉') {
            if (task.停止) this.runner.stop(task.UUID)
            else if (this.undelivered(task)) this.hooks.wake(ref.target)
          }
          if (draft.操作 === '派出') accepted = true
        } catch (error) {
          const name = draft.操作 === '派出' ? draft.标题 : `第 ${draft.编号} 件`
          const reason = (error as NodeJS.ErrnoException).code ? '台账暂时存不下' : (error as Error).message
          errors.push(redact(`「${name}」没派出去：${reason}`))
        }
      }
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

  count(employee: string): number {
    const ref = this.employees.get(employee)
    return ref && this.usable(ref) ? ref.book.活.filter(isOpen).length : 0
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
      const candidate = ready.find(({ ref, task }) => task.方式 === '只读' ||
        ![...this.active.values()].some((r) => r.ref === ref && r.mode === '会改'))
      if (!candidate) return
      const { ref, task } = candidate
      this.active.set(task.UUID, { ref, mode: task.方式 })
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
      update((t) => { t.状态 = '在做' })
      clearVerdict(target.dir, uuid)
      const result = await this.runner.run({
        employee: target.employee, uuid,
        prompt: queued.待续 ?? queued.交代, resume: queued.会话,
        instructions: childInstructions(target.dir, uuid, queued.方式, target.methods ?? []),
        remind: () => {
          if (this.usable(ref) && !this.closing) this.note(ref, `第 ${queued.编号} 件 15 分钟没动静`)
        }
      })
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
