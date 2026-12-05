import { findClone, isClone, type CloneTarget } from '../clones/store'
import { readEmployee, type EmployeeRecord } from '../employees/store'
import { employeeDirOf, type Place } from '../paths'

/** 无论是本人还是分身，都从名册解析，用户输入的运行编号不能直接拼路径。 */
export function conversationDirOf(place: Place, id: string): string {
  return isClone(id) ? findClone(place, id).dir : employeeDirOf(place, id)
}

export function cloneRecord(owner: EmployeeRecord, clone: CloneTarget): EmployeeRecord {
  return { ...owner, id: clone.id, dir: clone.dir, clone }
}

export function conversationRecord(place: Place, id: string): EmployeeRecord {
  if (!isClone(id)) return readEmployee(id, employeeDirOf(place, id))
  const clone = findClone(place, id)
  return cloneRecord(readEmployee(clone.ownerId, clone.ownerDir), clone)
}
