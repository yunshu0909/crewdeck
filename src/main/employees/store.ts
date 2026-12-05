import fs from 'node:fs'
import path from 'node:path'
import type { EmployeeConfig } from '../../shared/types'
import { rootDirs, type Place } from '../paths'
import { parseConfig } from './format'
import { readInside } from './writer'
import type { CloneTarget } from '../clones/store'

export interface EmployeeRecord {
  id: string
  clone?: CloneTarget
  dir: string
  config?: EmployeeConfig
  /** 员工.json 里写着已下线的 ZCode 的地方（只在内存里，不写回文件）。 */
  旧ZCode?: Array<'主脑' | '能换成'>
  problems: string[]
  whoami: string
}

/** 读员工列表。一个员工坏了只标它自己，不影响别人。隐藏项和普通文件跳过。 */
export function listEmployees(place: Place | string): EmployeeRecord[] {
  const root = typeof place === 'string' ? place : place.root
  const base = rootDirs(root).employees
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(base, { withFileTypes: true })
  } catch {
    return []
  }
  const out: EmployeeRecord[] = []
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name, 'zh'))) {
    if (e.name.startsWith('.')) continue
    const dir = path.join(base, e.name)
    if (e.isSymbolicLink()) {
      out.push({ id: e.name, dir, problems: ['员工文件夹是一个链接，为安全起见不打开'], whoami: '' })
      continue
    }
    if (!e.isDirectory()) continue
    out.push(readEmployee(e.name, dir))
  }
  return out
}

export function readEmployee(id: string, dir: string): EmployeeRecord {
  const problems: string[] = []
  let config: EmployeeConfig | undefined
  let 旧ZCode: EmployeeRecord['旧ZCode']
  let whoami = ''
  try {
    const text = readInside(dir, '员工.json')
    if (text === undefined) problems.push('没有 员工.json')
    else {
      const r = parseConfig(text)
      problems.push(...r.problems)
      config = r.config
      旧ZCode = r.config?.旧ZCode
    }
  } catch (err) {
    problems.push((err as Error).message)
  }
  try {
    const text = readInside(dir, '我是谁.md')
    if (text === undefined) problems.push('没有 我是谁.md')
    else whoami = text
  } catch (err) {
    problems.push((err as Error).message)
  }
  try {
    const methods = path.join(dir, '方法')
    let mst: fs.Stats | undefined
    try {
      mst = fs.lstatSync(methods)
    } catch {
      mst = undefined
    }
    if (mst) {
      if (mst.isSymbolicLink()) problems.push('「方法」是一个链接，为安全起见不读')
      else if (!mst.isDirectory()) problems.push('「方法」应当是一个文件夹')
      else
        for (const f of fs.readdirSync(methods, { recursive: true }) as string[]) {
          if (fs.lstatSync(path.join(methods, f)).isSymbolicLink()) problems.push(`「方法/${f}」是一个链接，为安全起见不读`)
        }
    }
  } catch (err) {
    problems.push((err as Error).message)
  }
  return { id, dir, ...(problems.length ? {} : { config }), ...(旧ZCode?.length ? { 旧ZCode } : {}), problems, whoami }
}
