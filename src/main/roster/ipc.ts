import path from 'node:path'
import type { RosterAct } from '../../shared/roster'
import type { DraftSummary, Live, SidebarAction } from '../../shared/types'
import { clonesForRemoval } from '../clones/store'
import { Departments } from '../employees/departments'
import { rootDirs, type Place } from '../paths'
import type { Notifier } from '../notify'
import type { Relay } from '../relay'
import * as service from '../service'
import type { TaskScheduler } from '../tasks/scheduler'
import type { TaskTarget } from '../tasks/target'
import type { Watcher } from '../watch/watcher'
import { RosterDesk } from './desk'
import type { KeptEmployees } from './kept'

type Handle = (channel: string, fn: (...args: unknown[]) => unknown) => void

/** 每个员工每一轮都经过这里：这边出错不能连累他说话。 */
const quietly = (fn: () => void) => {
  try { fn() } catch (err) { console.error(`[crewdeck] 总管管员工这一轮没接上：${(err as Error).message}`) }
}

/** 总管管员工（#168）接到各处：一轮的开头结尾、删除、窗口。 */
export function rosterIpc(handle: Handle, d: {
  place: Place; kept: KeptEmployees; relay: Relay; tasks: TaskScheduler; watcher: Watcher; notifier: Notifier
  send: (e: Live) => void; now: () => Date
}) {
  const { place, relay, tasks } = d
  d.kept.watch = d.watcher
  const clones = (id: string) => clonesForRemoval(place, id, path.join(rootDirs(place.root).employees, id)).map(c => c.id)
  const own = (id: string): string | undefined => {
    if (relay.status(id) !== '空闲') return '它正在干活'
    const n = tasks.summary(id).件数
    return n ? `后台还有 ${n} 件活` : tasks.occupied(id) || tasks.unfinished(id) ? '后台还有活没收尾' : undefined
  }
  const remove = async (id: string, confirmed?: string[], who?: { 身份: string; 名字: string }) => {
    service.assertRemovable(place, id)
    if (who) d.kept.only.set(id, who) // 关大脑要等一会儿，挪之前再认一次是不是他、改没改名
    try { await relay.remove(id, confirmed) } finally { d.kept.only.delete(id) }
    d.watcher.forget(id); d.notifier.forget(id) // 盯盘的记录、没看的点不留
  }
  const desk = new RosterDesk({
    place, kept: d.kept, now: d.now, remove,
    departments: new Departments(place, () => service.chiefOf(place)),
    chief: () => service.chiefOf(place),
    list: () => service.list(place),
    busy: id => {
      const mine = own(id)
      if (mine) return mine
      try { return clones(id).some(own) ? '它的分身手上还有活' : undefined } catch { return '分身的名单这会儿读不出来' }
    },
    clones: id => { try { return clones(id) } catch { return [] } },
    release: id => relay.forget(id),
    going: id => relay.going(id),
    changed: roster => d.send({ 员工: service.chiefOf(place) ?? '', t: 'roster', ...(roster ? { 名册: true as const } : {}) })
  })
  handle('crewdeck:roster', () => desk.cards())
  handle('crewdeck:roster-act', a => desk.act(a as RosterAct))
  return {
    began: (t: TaskTarget, boss: boolean) => quietly(() => desk.began(t.employee, t.dir, boss, t.said)),
    ended: (t: TaskTarget, normal: boolean) => quietly(() => desk.ended(t.employee, normal)),
    sidebar: (id: string): SidebarAction[] => desk.sidebar(id),
    hired: (id: string) => desk.hired(id),
    withDept: <T extends DraftSummary>(list: T[]) => desk.withDept(list),
    /** 资料里自己点的删除：同一套留底；没点的删除卡上有它的，跟着去掉。 */
    remove: async (id: string, confirmed?: string[]) => {
      await remove(id, confirmed)
      d.send({ 员工: service.chiefOf(place) ?? '', t: 'roster' })
    }
  }
}
