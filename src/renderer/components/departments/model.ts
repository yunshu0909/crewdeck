import type { DeptState } from '../../../shared/departments'
import type { EmployeeSummary } from '../../../shared/types'
import { workload } from '../sidebarModel'

// 部门和搜索的纯计算（#147）：不碰界面、不读盘。

/** 「没分部门」不存，现算；拿它当一个部门编号用。 */
export const NONE = 'none'

export const ownerOf = (e: EmployeeSummary) => e.分身?.本人 ?? e.id

/** 这个人在哪个部门（分身按本人）；哪都不在就是没分部门。 */
export const deptOf = (state: DeptState, owner: string) => state.部门.find(d => d.名单.some(p => p.员工 === owner))?.id ?? NONE

/** 能选的部门，有人没归部门才多一个「没分部门」。 */
export function deptTabs(state: DeptState, emps: EmployeeSummary[]) {
  const tabs = state.部门.map(d => ({ id: d.id, 名字: d.名字 }))
  const left = emps.some(e => !e.总管 && !e.分身 && deptOf(state, e.id) === NONE)
  return tabs.length && left ? [...tabs, { id: NONE, 名字: '没分部门' }] : tabs
}

/** 左边那条只有四个字宽：长的从中间折成两行。 */
export const twoLines = (name: string): string[] => {
  const all = [...name]
  const half = Math.ceil(all.length / 2)
  return all.length > 4 ? [all.slice(0, half).join(''), all.slice(half).join('')] : [name]
}

/** 和侧栏一样的先后：总管 → 在忙 → 待命，分身跟在本人后面（收起的也算）。 */
export function searchOrder(emps: EmployeeSummary[]): EmployeeSummary[] {
  const families = emps.filter(e => !e.总管 && !e.分身).map(e => [e, ...emps.filter(c => c.分身?.本人 === e.id)])
  const busy = (f: EmployeeSummary[]) => f.some(e => workload(e).count > 0)
  return [...emps.filter(e => e.总管), ...families.filter(busy).flat(), ...families.filter(f => !busy(f)).flat()]
}

const clean = (q: string) => q.trim().toLowerCase()

/** 整句对不上时拆开找：中文两个字两个字地拆，英文和数字按整个词。 */
function pieces(q: string): string[] {
  return (q.match(/[\p{Script=Han}]+|[\p{L}\p{N}]+/gu) ?? []).flatMap(run => {
    if (!/\p{Script=Han}/u.test(run)) return run.length > 1 ? [run] : []
    const all = [...run]
    return all.slice(0, -1).map((c, i) => c + all[i + 1]!)
  })
}

/** 对得上几分：名字整段 100，介绍或在做的事整段 50，都不行再数拆开的。 */
function score(q: string, e: EmployeeSummary): number {
  const name = e.名字.toLowerCase()
  const all = [name, e.分身 ? '' : e.头衔, ...(e.后台在做 ?? [])].join('\n').toLowerCase()
  return name.includes(q) ? 100 : all.includes(q) ? 50 : pieces(q).filter(p => all.includes(p)).length
}

export function findPeople(query: string, emps: EmployeeSummary[]): EmployeeSummary[] {
  const q = clean(query)
  if (!q) return emps
  return emps.map(e => ({ e, n: score(q, e) })).filter(x => x.n).sort((a, b) => b.n - a.n).map(x => x.e)
}

/** 搜到的人第二行写什么：先写对得上的那件活，介绍对得上就写介绍；都没对上（比如名字对上的）才照平时写第一件活。
 *  返回要写的那件活，空的就是写介绍。 */
export function doingShown(query: string, e: EmployeeSummary): string | undefined {
  const q = clean(query)
  const jobs = e.后台在做 ?? []
  const intro = e.分身 ? '' : e.头衔
  const whole = (t: string) => !!q && t.toLowerCase().includes(q)
  const part = (t: string) => pieces(q).some(p => t.toLowerCase().includes(p))
  const job = jobs.find(whole) ?? (whole(intro) ? undefined : jobs.find(part))
  return job ?? (whole(intro) || part(intro) ? undefined : jobs[0])
}

export const findDepts = <T extends { 名字: string }>(query: string, tabs: T[]) => {
  const q = clean(query)
  return q ? tabs.filter(t => t.名字.toLowerCase().includes(q)) : []
}

/** 部门名像不像这个人：再放宽到单个字。只用来排到前面，不替老板选。 */
export function likeDept(query: string, emps: EmployeeSummary[]): EmployeeSummary[] {
  const q = clean(query)
  if (!q) return []
  const single = [...q].filter(c => !'的和员师部门组人 '.includes(c))
  return emps.map(e => ({ e, n: score(q, e) * 10 + single.filter(c => e.名字.toLowerCase().includes(c)).length * 4 }))
    .filter(x => x.n > 1).sort((a, b) => b.n - a.n).map(x => x.e)
}

/** 哪几段字对上了，用来标绿。 */
export function marks(text: string, query: string): { t: string; on: boolean }[] {
  const q = clean(query)
  const low = text.toLowerCase()
  // 有的字改成小写会变长（İ），位置就对不上了：这种不标
  const keys = !q || low.length !== text.length ? [] : low.includes(q) ? [q] : pieces(q)
  const out: { t: string; on: boolean }[] = []
  let plain = ''
  for (let i = 0; i < text.length;) {
    const key = keys.find(k => low.startsWith(k, i))
    if (!key) {
      plain += text[i++]
      continue
    }
    if (plain) out.push({ t: plain, on: false })
    plain = ''
    out.push({ t: text.slice(i, i + key.length), on: true })
    i += key.length
  }
  if (plain) out.push({ t: plain, on: false })
  return out
}

export interface Box { left: number; right: number; top: number; bottom: number }
const within = (x: number, y: number, b: Box) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom

interface DropSpots { side: Box; column: Box; rail?: Box; tabs: { id: string; box: Box }[]; now: string }

/** 指针对着哪个部门。只看高度：小卡片画在鼠标右边，照着卡片对准时鼠标常常已经推过头，到了格子左边甚至窗口外面。 */
function tabAt(y: number, at: DropSpots): string | undefined {
  const rail = at.rail
  if (!rail || y < rail.top || y > rail.bottom) return undefined
  // 两格中间的缝一边算一半，划过去不会一闪一闪；滚到只剩一条边、看不出绿的那格不算
  return at.tabs.find(t => y >= t.box.top - 3 && y <= t.box.bottom + 3 && Math.min(t.box.bottom, rail.bottom) - Math.max(t.box.top, rail.top) >= 8)?.id
}

/**
 * 拖着一个人，指针这会儿算什么：在名单这一列左边 → 换到高度对着的那个部门；在名单这一列 → 排先后；别处 → 不算。
 * 预览和松手都问这一个，不会看着是一回事、松手是另一回事。
 */
export function dropAt(x: number, y: number, at: DropSpots): { 部门: string } | { 排: true } | undefined {
  if (at.rail && x < at.column.left) {
    const id = tabAt(y, at)
    return id && id !== NONE && id !== at.now ? { 部门: id } : undefined
  }
  return within(x, y, at.side) ? { 排: true } : undefined
}

const NEAR = 16

/**
 * 先后没变、也没换成部门的一次松手（或被打断），是不是想放进部门却没放成。看鼠标到没到部门那条：
 * 到了就算，放回他本来的部门除外；差一点没碰到的，得是从右边挪过来的才算，上下拖偏一点不算。
 */
export function dropMissed(from: number, x: number, y: number, at: DropSpots): boolean {
  if (!at.rail) return false
  return x < at.column.left ? tabAt(y, at) !== at.now : x < at.column.left + NEAR && from - x >= NEAR
}

/** 拖完一行之后的整份名册；没动就返回 undefined。to 是拖之前这一组里的落点。 */
export function reordered(emps: EmployeeSummary[], id: string, to: number, group: string[]): EmployeeSummary[] | undefined {
  const rest = emps.filter(e => !e.总管 && !e.分身)
  // 只重排这一组占用的位置，别组、别的部门的员工仍留在原来的位置。
  const subset = rest.filter(e => group.includes(e.id))
  const from = subset.findIndex(e => e.id === id)
  if (from < 0 || to < 0 || to > subset.length || from === to || from + 1 === to) return undefined
  const [moved] = subset.splice(from, 1)
  subset.splice(to > from ? to - 1 : to, 0, moved!)
  let index = 0
  const next = rest.map(e => (group.includes(e.id) ? subset[index++]! : e))
  return [...emps.filter(e => e.总管), ...next.flatMap(owner => [owner, ...emps.filter(e => e.分身?.本人 === owner.id)])]
}
