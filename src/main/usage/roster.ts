import fs from 'node:fs'
import path from 'node:path'
import { employeeIdentity } from '../brains/current'
import { rootDirs, rootKey, type Place } from '../paths'
import type { Look } from '../../shared/types'
import type { 名册结果, 名册项 } from '../../shared/usage'

// 名册只读已经记下的：员工文件夹里的名字（只打开 员工.json）、员工文件夹身份、
// 头像.json 里记过的外形、总管.json。不读对话、不读我是谁.md、不递归遍历「方法」、
// 不重算「只有你能改」的指纹、不写 员工顺序.json / 头像.json。

const COLORS = 7
const SHAPES = 4

function readObject(file: string): Record<string, unknown> | undefined {
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
    if (o && typeof o === 'object' && !Array.isArray(o)) return o as Record<string, unknown>
  } catch {
    // 没有、坏了：当作没记过
  }
  return undefined
}

function lookOf(v: unknown): Look | undefined {
  const o = v as Look
  if (!o || typeof o !== 'object') return undefined
  return Number.isInteger(o.色) && o.色 >= 1 && o.色 <= COLORS && Number.isInteger(o.形) && o.形 >= 1 && o.形 <= SHAPES ? { 色: o.色, 形: o.形 } : undefined
}

/** 只读 员工.json 的名字；别的资料（我是谁、方法）一概不碰。读不出就不给名字。 */
function nameOf(dir: string): string | undefined {
  try {
    const o = JSON.parse(fs.readFileSync(path.join(dir, '员工.json'), 'utf8')) as { 名字?: unknown }
     return typeof o?.名字 === 'string' && o.名字.trim() ? o.名字 : undefined
  } catch {
    return undefined
  }
}

export function rosterOf(place: Place): 名册结果 {
  const { 读不出, 名单 } = foldersOf(place)
  return { 读不出, 名单: 名单.map((x) => x.项) }
}

/** 同一份名册，每位带上文件夹名和位置。 */
export function foldersOf(place: Place): { 读不出: boolean; 名单: Array<{ id: string; dir: string; 项: 名册项 }> } {
  const base = rootDirs(place.root).employees
  try {
    const st = fs.lstatSync(base)
    if (!st.isDirectory() || st.isSymbolicLink()) return { 读不出: true, 名单: [] }
  } catch {
    // 整个员工目录都不在：不标已离职，照日文件里的名字显示
    return { 读不出: true, 名单: [] }
  }
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(base, { withFileTypes: true })
  } catch {
    // 能 lstat 到目录、却枚举不了（权限异常）：明说读不出，不拿空名册当「人都没了」
    return { 读不出: true, 名单: [] }
  }
  const key = rootKey(place)
  const looksAll = readObject(path.join(place.state, '头像.json')) ?? {}
  const mine = looksAll[key]
  const looks = mine && typeof mine === 'object' && !Array.isArray(mine) ? (mine as Record<string, unknown>) : {}
  const chiefAll = readObject(path.join(place.state, '总管.json')) ?? {}
  const chief = typeof chiefAll[key] === 'string' ? chiefAll[key] : undefined

  const 名单 = entries
    .filter((e) => !e.name.startsWith('.') && e.isDirectory() && !e.isSymbolicLink())
    .sort((a, b) => a.name.localeCompare(b.name, 'zh'))
    .map((e) => {
      const dir = path.join(base, e.name)
      const identity = employeeIdentity(dir)
      const name = nameOf(dir)
      const look = lookOf(looks[e.name])
      const 项: 名册项 = {
        身份: identity,
        ...(name ? { 名字: name } : {}),
        ...(look ? { 外形: look } : {}),
        ...(e.name === chief ? { 总管: true } : {})
      }
      return { id: e.name, dir, 项 }
    })
  return { 读不出: false, 名单 }
}
