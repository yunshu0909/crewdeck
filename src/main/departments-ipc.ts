import type { DeptAction } from '../shared/departments'
import type { EmployeeSummary } from '../shared/types'
import { BrainPids } from './brains/pids'
import { DepartmentDraft, deptDraftLimit } from './employees/department-draft'
import { Departments } from './employees/departments'
import type { Place } from './paths'
import type { MakeBrain } from './relay'
import { chiefOf, reorder } from './service'

type Handle = (channel: string, fn: (...args: unknown[]) => unknown) => void

/** 侧栏怎么排、怎么分：员工先后、部门（#147）。返回退出时要等的那一步。 */
export function sidebarIpc(handle: Handle, place: Place, make: MakeBrain, roster: (list: EmployeeSummary[]) => EmployeeSummary[],
  mode: { packaged: boolean; test: boolean }): () => Promise<void> {
  // 侧栏拖出来的先后：记在现有的 员工顺序.json 里；返回那份名册（带状态，跟 list 一样）
  handle('crewdeck:reorder', ids => roster(reorder(place, Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : [])))
  const departments = new Departments(place, () => chiefOf(place))
  const draft = new DepartmentDraft(place, make, new BrainPids(place.state), () => departments.people(), deptDraftLimit(mode.packaged, mode.test))
  handle('crewdeck:departments', () => departments.read())
  handle('crewdeck:departments-act', action => departments.act(action as DeptAction))
  handle('crewdeck:departments-ask', () => draft.ask())
  handle('crewdeck:departments-draft', token => draft.start(String(token)))
  handle('crewdeck:departments-stop', () => draft.stop())
  return () => draft.shutdown()
}
