import fs from 'node:fs'
import path from 'node:path'
import { resolveWorkDir, rootDirs, type Place } from '../paths'
import type { EmployeeRecord } from './store'

export function realOr(p: string): string {
  try {
    return fs.realpathSync(p)
  } catch {
    return p
  }
}

const inside = (parent: string, child: string) => {
  const rel = path.relative(parent, child)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}

/** 谁的工作目录都不能落进去的：在册员工、删掉的员工留底、Crewdeck 状态（去掉链接后的真实位置）。留底还没建时照它将来的位置算。 */
export function guardedDirs(place: Place): string[] {
  const { employees, kept } = rootDirs(place.root)
  return [employees, kept, place.state].map(p => fs.existsSync(p) ? realOr(p) : path.join(realOr(path.dirname(p)), path.basename(p)))
}

/** 能不能自动建这个工作目录：最近一级已有的上层（去掉链接后）在数据根里，而且不在员工数据、Crewdeck 状态里。 */
function canCreate(place: Place, work: string): boolean {
  let p = work
  while (!fs.existsSync(p) && p !== path.dirname(p)) p = path.dirname(p)
  const target = path.join(realOr(p), path.relative(p, work))
  const root = realOr(place.root)
  return inside(root, target) && target !== root && !guardedDirs(place).some(g => inside(g, target))
}

/** 工作目录要存在、是个文件夹，而且不能和员工数据、Crewdeck 状态互相包含（否则大脑能不经确认改自己的档案）。 */
export function workDirOf(place: Place, rec: EmployeeRecord): string {
  const work = resolveWorkDir(rec.config!.工作目录, place.root)
  if (!work) throw new Error('工作目录写法不对')
  let st: fs.Stats
  try {
    st = fs.statSync(work)
  } catch {
    // 写成 {根}/… 的（比如搬来的演练员工）：在 Crewdeck 数据根下建一个空的；别的写法说清让你改
    if (rec.config!.工作目录.startsWith('{根}/') && canCreate(place, work)) {
      fs.mkdirSync(work, { recursive: true })
      st = fs.statSync(work)
    } else throw new Error(`工作目录不存在：${work}（改员工.json 的「工作目录」，或者先建好这个文件夹）`)
  }
  if (!st.isDirectory()) throw new Error(`工作目录不是一个文件夹：${work}`)
  const real = fs.realpathSync(work)
  const rp = (p: string) => {
    try {
      return fs.realpathSync(p)
    } catch {
      return p // 不存在就按原样比
    }
  }
  // 不能在员工文件夹、留底、Crewdeck 状态里面；也不能把员工数据根、状态包进去（数据根下的演练项目是可以的）
  const lower = (p: string) => p.toLowerCase() // Mac 上大小写不同也是同一个文件夹
  for (const p of guardedDirs(place)) if (inside(lower(p), lower(real))) throw new Error('工作目录不能放在员工文件夹、删掉的员工留底或 Crewdeck 的状态里')
  for (const p of [place.root, place.state]) if (inside(real, rp(p))) throw new Error('工作目录不能把 Crewdeck 的数据包进去')
  return work
}
