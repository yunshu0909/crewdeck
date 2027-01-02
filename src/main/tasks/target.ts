import type { BrainId, PeerAccess } from '../../shared/types'
import type { EmployeeRecord } from '../employees/store'

export interface TaskTarget {
  employee: string
  dir: string
  brain: BrainId
  /** 开轮时已经过目的员工设置，只在内存中用于本轮派活。 */
  reviewed?: EmployeeRecord
  methods?: readonly string[]
  /** 做事方法所在文件夹：分身用本人的（方法共享），不写就用 target.dir。 */
  methodDir?: string
  /** 分身本人的员工编号，用于共享资料里的保密值打码。 */
  ownerId?: string
  /** 员工的工作目录：没写目录的活在这里做，排队时和写了目录的活按真实路径比。 */
  work?: string
  /** 这一轮发给他的那句话（打过码）：总管管员工核对老板说没说过（#168）。 */
  said?: string
}

/** 一轮开始、收轮：总管管员工（#168）要知道这一轮是不是老板当面说的。 */
export interface TurnHooks {
  began?: (target: TaskTarget, boss: boolean) => void
  ended?: (target: TaskTarget, normal: boolean) => void
}

/** 只有收稿时遇到外部改动才沿用开轮设置。未过目的配置、方法和修改授权都不带给帮手。 */
export function dispatchAccess(target: TaskTarget, access?: PeerAccess | { 变化: string[] }) {
  if (!access || !('变化' in access)) return { access }
  const changed = new Set(access.变化)
  const methods = target.methods?.filter(file => !changed.has(file)) ?? []
  const 能看 = target.reviewed?.config?.协作?.能看 === true
  return { access: { 能看, 能改: false }, fallback: { ...target, methods } }
}
