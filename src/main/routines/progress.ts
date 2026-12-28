import type { LogEntry } from '../../shared/types'
import { hasWords, plainLine, turnOutcome } from '../../shared/outcome'
import type { Told } from '../watch/watcher'
import { readLog, readTail } from '../conversation/log'
import { employeeDirOf, type Place } from '../paths'
import { routineEnded } from './scheduler'

/** Crewdeck 替你发的那一句和它后面的对话；没有这一句（没发出去）返回空。sure：有哪一份读不出就报错，不当成没有。 */
function since(place: Place, id: string, hit: (e: LogEntry) => boolean, sure = false): LogEntry[] {
  const dir = employeeDirOf(place, id)
  let tail = readTail(dir)
  let at = tail.findLastIndex(hit)
  if (at < 0) {
    // 这一轮输出很多，开头那句落在读的那一截之前：整份对话再找一遍
    const all = readLog(dir)
    if (sure && all.errors.length) throw new Error(all.errors[0])
    tail = all.entries
    at = tail.findLastIndex(hit)
  }
  return at < 0 ? [] : tail.slice(at)
}

/** 到这个时刻的那次例行任务走到哪了。strict：开了派活的大脑要认紧跟着的那一轮收尾。 */
export function routineFinished(place: Place, id: string, 时刻: string, 事: string, strict: () => boolean): 'none' | 'done' | 'cut' {
  try {
    const list = since(place, id, e => e.类 === '你' && e.例行任务?.时刻 === 时刻 && e.例行任务.事 === 事)
    if (!list.length) return 'none'
    if (strict()) return routineEnded(list, 0) ? 'done' : 'cut'
    return list.some(e => e.类 === '标记' && e.内容 === '结束') ? 'done' : 'cut'
  } catch {
    return 'done'
  }
}

/**
 * 盯到之后请员工说的那一次走到哪了：没发出去、还在说、没说成（停下、出错、额度用完、只有半截）、说完了。
 * 读不出单说，不猜：猜「没发」会重说，猜「说了」会漏说。
 */
export function watchTold(place: Place, id: string, 时刻: string): Told {
  try {
    const list = since(place, id, e => e.类 === '你' && e.例行任务?.盯 !== undefined && e.例行任务.时刻 === 时刻, true)
    if (!list.length) return { 态: '没发' }
    for (const [i, e] of list.entries()) {
      if (e.类 !== '标记' || (e.内容 !== '结束' && e.内容 !== '被打断')) continue
      const body = list.slice(0, i + 1)
      const how = turnOutcome(body)?.结果 // 断网等着接着做的那种还没有结果，往后看下一次收尾
      if (!how) continue
      // 只认收尾的那一段：断网前的半句、只写了「进度：」都不算说了
      const said = body.slice(body.findLastIndex(x => x.类 === '标记' && x.内容 === '开始') + 1)
        .findLast(x => x.类 === '员工' && typeof x.内容 === 'string' && hasWords(x.内容))
      return (how === '做完了' || how === '问了你') && said ? { 态: '说了', 话: plainLine((said.内容 as string).split('\n').filter(hasWords).join('\n')) } : { 态: '没说' }
    }
    return { 态: '在说' }
  } catch {
    return { 态: '读不出' }
  }
}
