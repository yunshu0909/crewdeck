import { useEffect, useReducer, useRef } from 'react'
import type { EmployeeSummary } from '../../../shared/types'
import { DeptDesk } from './desk'
import { reordered } from './model'

/** 部门这一块的读和存；名册变了、回到窗口时重读一遍。 */
export function useDepartments(emps: EmployeeSummary[]): DeptDesk {
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const ref = useRef<DeptDesk>(undefined)
  const desk = (ref.current ??= new DeptDesk(window.crewdeck, redraw))
  desk.emps = emps
  const roster = JSON.stringify(emps.filter(e => !e.分身).map(e => e.id))
  useEffect(() => {
    desk.settle()
    void desk.load()
  }, [desk, roster])
  useEffect(() => {
    const again = () => void desk.load()
    window.addEventListener('focus', again)
    return () => window.removeEventListener('focus', again)
  }, [desk])
  return desk
}

/** 侧栏拖完松手：先在窗口里换顺序（松手马上看到），再交给主进程记下来。 */
export async function moveEmployee(emps: EmployeeSummary[], show: (list: EmployeeSummary[]) => void, id: string, to: number, group: string[]) {
  const next = reordered(emps, id, to, group)
  if (!next) return
  show(next)
  show(await window.crewdeck.setEmployeeOrder(next.map(e => e.id)))
}
