import fs from 'node:fs'
import { safePath } from '../employees/writer'
import type { Place } from '../paths'
import type { Relay } from '../relay'
import { assertUsable } from '../service'
import { commandLog } from './command-runner'
import { tasksOn } from './enabled'
import type { TaskScheduler } from './scheduler'

/** 窗口只给编号，目录和日志位置一律由主进程核定。 */
export function commandHandler(place: Place, relay: Relay, tasks: TaskScheduler, reveal: (target: string) => void) {
  return (id: unknown, number: unknown, action: unknown) => {
    if (typeof id !== 'string' || typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1 ||
        !tasksOn() || relay.isRemoving(id)) throw new Error('这条命令已不可用')
    const rec = assertUsable(place, id)
    if (action === '日志') {
      const target = safePath(rec.dir, commandLog(number))
      if (!fs.statSync(target, { throwIfNoEntry: false })?.isFile()) throw new Error('找不到输出日志')
      reveal(target)
      return
    }
    if (action !== '停掉' && action !== '重跑') throw new Error('不认识这个操作')
    return tasks.commandAction({ employee: id, dir: rec.dir, brain: relay.effective(rec).脑 }, number, action)
  }
}
