import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { 员工先看, 员工情况 } from '../../shared/staff'
import type { 名册结果, 用量查询 } from '../../shared/usage'
import { employeeIdentity } from '../brains/current'
import { evidenceVersion } from '../clones/store'
import { employeeDirOf, type Place } from '../paths'
import { beijingDay } from './day'
import { ChildReader, UsagePageReader } from './page-reader'
import { rosterOf } from './roster'

type Handle = (channel: string, fn: (...args: unknown[]) => unknown) => void

export interface StaffRequest { id: number; 现在: number }
export type StaffReply = { id: number; 情况: 员工情况 } | { id: number; error: string }

/** 设置里「用量」「员工」两页取数。退出时 stop，设置窗口关了 leave。 */
export function usagePagesIpc(handle: Handle, place: Place, opts: { dir: string; now: () => Date; go: (id: string) => void }): { stop: () => void; leave: () => void } {
  const usagePage = new UsagePageReader(path.join(opts.dir, 'usagePage.js'))
  const staff = new ChildReader<Omit<StaffRequest, 'id'>, StaffReply>(path.join(opts.dir, 'staffPage.js'), 'Crewdeck Staff Page', '员工记录')
  let quitting = false

  // 名册单独取：只读员工文件夹的名字、文件夹身份和已记下的 头像.json / 总管.json，不读对话。
  // 读不出来（不是「名册是空的」）时窗口不标已离职。
  let usageRoster: 名册结果 | undefined
  handle('crewdeck:usage-roster', () => {
    try {
      usageRoster = rosterOf(place)
    } catch {
      usageRoster = { 读不出: true, 名单: [] }
    }
    return usageRoster
  })
  handle('crewdeck:usage-page', async (查询) => {
    const q = (查询 && typeof 查询 === 'object' ? 查询 : {}) as 用量查询
    const roster = usageRoster
    // 发布碰上查询时丢弃旧结果。连续补写时稍等再重试，让扫库先往前走。
    for (const wait of [0, 50, 150, 350, 750]) {
      if (wait) await delay(wait)
      if (quitting) throw new Error('Crewdeck 正在退出')
      const reply = await usagePage.read(q, roster)
      if ('error' in reply) throw new Error(reply.error)
      if (reply.version === evidenceVersion(place)) return reply.page
    }
    throw new Error('用量正在补读，请稍后再试')
  })

  // 「员工」页每分钟来取一次。窗口换了页面收不到「不看了」的，过两分钟没人取就自己收掉。
  let idle: NodeJS.Timeout | undefined
  // 上次数好的一份，只留在内存里：再点进来先看它，不对着空白等。隔了天的不给，免得把昨天的「这 7 天」当今天的。
  // 名单每次现看：文件夹打不开、一位员工都没有，不用等数完就说得清，也不拿旧数字顶着。
  let last: 员工情况 | undefined
  handle('crewdeck:usage-staff-first', (): 员工先看 => {
    const now = opts.now(), 今天 = beijingDay(now)
    const { 读不出, 名单 } = rosterOf(place)
    if (读不出 || !名单.length) return { 情况: { 今天, 更新时间: now.toISOString(), ...(读不出 ? { 读不出: '文件夹' } : {}), 部门: [], 名单: [] }, 名单 }
    return { ...(last?.今天 === 今天 ? { 情况: last } : {}), 名单 }
  })
  const leave = () => {
    clearTimeout(idle)
    staff.stop('不看了')
  }
  handle('crewdeck:usage-staff', async () => {
    clearTimeout(idle)
    idle = setTimeout(leave, 120_000)
    idle.unref()
    const reply = await staff.ask({ 现在: opts.now().getTime() })
    if ('error' in reply) throw new Error(reply.error)
    last = reply.情况.读不出 ? undefined : reply.情况
    return reply.情况
  })
  handle('crewdeck:usage-staff-leave', leave)
  handle('crewdeck:usage-staff-go', (id, 身份) => {
    try {
      if (employeeIdentity(employeeDirOf(place, String(id))) !== 身份) return false
    } catch {
      return false
    }
    opts.go(String(id))
    return true
  })
  return {
    leave,
    stop: () => {
      quitting = true
      usagePage.stop()
      leave()
    }
  }
}
