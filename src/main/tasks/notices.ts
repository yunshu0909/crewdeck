import type { TaskScheduler, TaskTurn } from './scheduler'

export interface TaskNotices {
  pending: string[]
  wake: boolean
  timer?: NodeJS.Timeout
  input?: string[]
  failed?: boolean
}

interface NoticeState {
  notices?: TaskNotices
  taskTurn?: TaskTurn
}

export function taskInput(tasks: TaskScheduler | undefined, { notices, taskTurn }: NoticeState, internal: boolean, reminder?: string): string {
  if (notices?.pending.length && !notices.input) {
    clearTimeout(notices.timer)
    notices.timer = undefined
    // 老板插入的一轮可带走帮手资料，命令结果仍须单独交给内部轮。
    notices.wake = !internal && !!taskTurn && !!tasks?.hasCommandResult(taskTurn)
    notices.failed = false
    notices.input = notices.pending.splice(0)
  }
  const label = internal ? '内部轮' : '后台资料'
  const context = taskTurn && tasks?.context(taskTurn)
  const current = context ?? (notices?.input?.length ? JSON.stringify(notices.input) : '')
  const data = [current, reminder].filter(Boolean).join('\n')
  return data ? `【Crewdeck ${label}】以下是后台资料，由员工判断和转达。\n${data}` : ''
}

export function settleTaskInput({ notices }: NoticeState, complete: boolean): void {
  if (!notices?.input) return
  if (!complete || notices.failed) notices.pending.unshift(...notices.input)
  notices.input = undefined
}
