import { useEffect, useState } from 'react'
import type { DraftSummary, EmployeeSummary, SidebarAction, SidebarInfo, UnseenState } from '../../shared/types'
import type { AvState } from './Avatar'

/** 只在名册变化、重新聚焦或影响侧栏的事件到来时取摘要，不随输出和时钟读盘。 */
export function useSidebarInfo(emps: EmployeeSummary[]) {
  const [info, setInfo] = useState<Record<string, SidebarInfo>>({})
  const roster = JSON.stringify(emps.map(e => [e.id, e.身份, e.核对凭据, e.问题.length]))
  useEffect(() => {
    const ids = new Set((JSON.parse(roster) as [string][]).map(([id]) => id))
    let closed = false
    const versions = new Map<string, number>()
    const load = (id: string) => {
      const version = (versions.get(id) ?? 0) + 1
      versions.set(id, version)
      void window.crewdeck.sidebar(id).then(value => {
        if (closed || versions.get(id) !== version) return
        setInfo(old => ({ ...old, [id]: value }))
      }, () => undefined)
    }
    const refresh = () => ids.forEach(load)
    const off = window.crewdeck.onLive(event => {
      if (event.t === 'page-opened') {
        // 同一页可能挂在不同员工名下。重查当前版本，也让打开之前发出的旧查询失效。
        refresh()
        return
      }
      if (!ids.has(event.员工)) return
      if (event.t === 'tasks' || event.t === 'queue' || event.t === 'turn' || event.t === 'status' || event.t === 'roster' ||
          (event.t === 'entry' && (event.entry.类 === '确认' || event.entry.内容 === '开始' || event.entry.选择))) {
        load(event.员工)
      }
    })
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      closed = true
      off()
      window.removeEventListener('focus', refresh)
    }
  }, [roster])
  return info
}

export function rowStatus(e: EmployeeSummary): { av: AvState; st?: string } {
  if (e.问题.length) return { av: 'error', st: '设置有问题' }
  if (e.核对.状态 !== '一致') return { av: 'asking', st: e.核对.状态 === '新来的' ? '等你看一眼' : '设定被改了' }
  if (working(e)) return { av: 'working', st: '正在干活' } // #139：后台活交回后那一轮也写「正在干活」，和对话里一致
  if (e.状态 === '等你确认' || (e.等你回答 ?? e.结果?.结果 === '问了你')) return { av: 'asking', st: '等你回答' }
  if (e.结果?.结果 === '出错停住') return { av: 'error', st: '出错了' }
  if (e.后台活) return e.后台在做?.length ? { av: 'working', st: '在做' } : { av: 'idle', st: '收到，正在启动' }
  return { av: 'idle' }
}

const working = (e: EmployeeSummary) => e.状态 === '在干活' || e.状态 === '在看后台的活'

export function workload(e: EmployeeSummary, info?: SidebarInfo) {
  const count = Number(working(e)) + (e.后台在做?.length ?? 0)
  const starts = [working(e) && info?.started, e.后台在做?.length && info?.background]
    .filter((v): v is number => !!v)
  return { count, start: starts.length ? Math.min(...starts) : undefined }
}

/** 侧栏的时长只到分钟：不到 1 分钟「刚开始」，满 1 小时只写小时，满 1 天只写天（#104，名字优先）。 */
export function shortDuration(ms: number | undefined): string {
  if (!ms || ms < 60000) return '刚开始'
  const minutes = Math.floor(ms / 60000)
  if (minutes < 60) return `${minutes} 分`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时`
  return `${Math.floor(hours / 24)} 天`
}

/** 在忙那一行的第二行：在做哪件事（第一件后台活，没有就是主对话在干活）和一共几件。不在忙返回 undefined。 */
export function doingLine(e: EmployeeSummary): { what: string; count: number; 在想?: boolean } | undefined {
  const count = Number(working(e)) + (e.后台在做?.length ?? 0)
  if (!count) return undefined
  // #118 R1c：主对话走到「在想」、还没见字时，副标题同步写「在想」
  if (!e.后台在做?.length && working(e) && e.在想) return { what: '在想', count, 在想: true }
  return { what: e.后台在做?.[0] ?? '正在干活', count }
}

export function actionsFor(emps: EmployeeSummary[], details: Record<string, SidebarInfo>, drafts: DraftSummary[]) {
  const spoke = new Map<string, number>()
  const owner = (e: EmployeeSummary) => e.分身?.本人 ?? e.id
  for (const e of emps) {
    spoke.set(owner(e), Math.max(spoke.get(owner(e)) ?? 0, details[e.id]?.spoke ?? 0))
  }
  const rows: (SidebarAction & { employee: EmployeeSummary })[] = []
  for (const employee of emps) {
    const { id, 核对 } = employee
    for (const a of details[id]?.actions ?? []) {
      if (a.page && a.at && (spoke.get(owner(employee)) ?? 0) > a.at) continue
      rows.push({ ...a, employee })
    }
    if (!employee.分身 && 核对.状态 !== '一致') {
      const text = 核对.状态 === '新来的' ? '新来的员工，看看它的设定' : '设定被改了：' + 核对.变化.map(c => c.文件).join('、')
      rows.push({ employee, label: '看一眼', text, at: employee.过目时间 ?? 0 })
    }
    if (employee.总管 && (!employee.状态 || employee.状态 === '空闲')) {
      for (const d of drafts) {
        if (d.出卡 ?? !d.问题.length) rows.push({ employee, label: '入职', text: [d.名字, d.头衔].filter(Boolean).join(' · '), at: d.起草于 ?? 0 })
      }
    }
  }
  return rows.sort((a, b) => a.at - b.at)
}

/** 「等你的」没看行的时间（#114）：不到 1 分钟「刚刚」，满 1 小时只写小时，满 1 天只写天（不用「昨天」）。 */
export function agoText(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  return `${Math.floor(hours / 24)} 天前`
}

/**
 * 「等你的」下段：回了话没看的会话，每次重画现算、不另存（#114）。
 * 不是总管 ＋ 有未读 ＋ 这个会话现在没有白卡；本人和分身各是一段会话。最新在上。
 */
export function waitingFor(emps: EmployeeSummary[], unseen: UnseenState | undefined, actions: { employee: EmployeeSummary }[]) {
  if (!unseen) return []
  const carded = new Set(actions.map(a => a.employee.id))
  const ids = new Set(unseen.名单)
  return emps
    .filter(e => !e.总管 && ids.has(e.id) && !carded.has(e.id))
    .map(employee => ({ employee, count: unseen.数目[employee.id] ?? 1, at: unseen.时间[employee.id] ?? 0 }))
    .sort((a, b) => b.at - a.at)
}
