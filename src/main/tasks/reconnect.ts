import { RESUME_PROMPT, RESUMING } from '../connectivity'
import { noteProgress, noteStage, restartReplyLabel, type TaskBook, type TaskRecord } from './ledger'
import type { TaskRunResult } from './runner'

/** 保持编号、子轮、顺序和交付游标。等接头彻底放手，才能由原调度器再次取走。 */
export function deferOffline(task: TaskRecord, result: TaskRunResult) {
  if (!result.offline || result.normal || task.停止 || (task.自动续接 ?? 0) >= 2) return false
  task.等联网 = '续接'
  task.续接模型 = result.selectedModel
  task.状态 = '排队'
  // 还没交给大脑的原话要保留；第三方 Claude 不保留转录，按原来的新会话规则带原交代。
  if (result.unsent) task.待续 ??= task.交代
  else if (task.会话) task.待续 = RESUME_PROMPT
  else {
    const prior = task.待续 ?? task.交代
    task.待续 = [!prior.includes(task.交代) && `原交代：${task.交代}`, prior,
      !prior.includes(RESUME_PROMPT) && RESUME_PROMPT].filter(Boolean).join('\n')
  }
  noteStage(task, '排队')
  return true
}

/** 先保留原先的重启打断记录。只恢复已明确在等网的卡，不把普通重启、等回答或已结案的卡拉起来。 */
export const interruptedWaiting = (task: TaskRecord) =>
  task.状态 === '被打断' && !!task.等联网 && !task.停止 && (task.自动续接 ?? 0) < 2

export function requeueInterrupted(book: TaskBook) {
  for (const task of book.活.filter(interruptedWaiting)) {
    task.状态 = '排队'
    const prior = task.重启前
    task.待续 = prior?.待续 ?? (task.等联网 === '续接' ? RESUME_PROMPT : undefined)
    // 进程启动后不一定已发出续话。保留原话供核对，再次重启时不重复拼接。
    if (prior?.可能已送达 && task.会话 && prior.待续 && !prior.待续.startsWith(RESUME_PROMPT)) {
      task.待续 = `${RESUME_PROMPT}\n${restartReplyLabel(prior)}：${prior.待续}`
    }
    delete task.重启前
    delete task.内容
    delete task.结束
    noteStage(task, '排队')
  }
}

export function started(task: TaskRecord) {
  if (task.等联网 === '续接') {
    task.自动续接 = (task.自动续接 ?? 0) + 1
    noteProgress(task, [{ 时间: new Date().toISOString(), 一句: RESUMING }])
  }
  delete task.续接模型
  delete task.等联网
}
