import fs from 'node:fs'
import path from 'node:path'
import type { Look } from '../../shared/types'
import { rootKey, type Place } from '../paths'

// 侧栏的两样东西，记在 Crewdeck 自己的状态目录里（不写员工文件夹：员工.json 只有你能改，写了会被当成「设定在外面被改了」）。
// 按数据目录分开记：换一个数据目录，那边各记各的。
// - 员工顺序.json：员工第一次出现在 Crewdeck 里的先后（入职先后）。
// - 头像.json：每个员工分到的颜色（1～7）和形状（1～4），分好不变。

const ORDER_FILE = '员工顺序.json'
const LOOK_FILE = '头像.json'
export const COLORS = 7
export const SHAPES = 4

function readAll(place: Place, file: string): Record<string, unknown> {
  try {
    const o = JSON.parse(fs.readFileSync(path.join(place.state, file), 'utf8')) as unknown
    if (o && typeof o === 'object' && !Array.isArray(o)) return o as Record<string, unknown>
  } catch {
    // 没有或坏了：当作空的，重新记
  }
  return {}
}

/** 先写临时文件再改名：写到一半被关掉，原来那份还在。 */
function writeAll(place: Place, file: string, all: Record<string, unknown>): void {
  fs.mkdirSync(place.state, { recursive: true })
  const target = path.join(place.state, file)
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2))
  fs.renameSync(tmp, target)
}

/**
 * 照第一次出现的先后排（ids 是这次读到的员工，按现在的顺序给）。没记过的照给的顺序接在后面并记下。
 * 记不下（状态目录写不进去）也照样排，只是下次再记。
 */
export function inHireOrder(place: Place, ids: string[]): string[] {
  const all = readAll(place, ORDER_FILE)
  const key = rootKey(place)
  const mine = Object.hasOwn(all, key) ? all[key] : undefined
  const known = Array.isArray(mine) ? mine.filter((x): x is string => typeof x === 'string') : []
  const fresh = ids.filter((id) => !known.includes(id))
  const order = [...known, ...fresh]
  if (fresh.length) {
    try {
      writeAll(place, ORDER_FILE, Object.fromEntries([...Object.entries(all).filter(([k]) => k !== key), [key, order]]))
    } catch {
      // 记不下：这次照样排
    }
  }
  const rank = new Map(order.map((id, i) => [id, i]))
  return [...ids].sort((a, b) => rank.get(a)! - rank.get(b)!)
}

const valid = (v: unknown): v is Look => {
  const o = v as Look
  return !!o && typeof o === 'object' && Number.isInteger(o.色) && o.色 >= 1 && o.色 <= COLORS && Number.isInteger(o.形) && o.形 >= 1 && o.形 <= SHAPES
}

/** 从 1～n 里挑用得最少的（先挑没人用的），一样少的随机挑一个。 */
function leastUsed(n: number, used: number[]): number {
  const count = Array.from({ length: n }, (_, i) => used.filter((u) => u === i + 1).length)
  const min = Math.min(...count)
  const pool = count.map((c, i) => (c === min ? i + 1 : 0)).filter(Boolean)
  return pool[Math.floor(Math.random() * pool.length)]!
}

/** 记下的那份（只认自己的键，不认继承来的：文件夹名可以叫 constructor、__proto__）。 */
function recorded(all: Record<string, unknown>, key: string): Map<string, unknown> {
  const mine = Object.hasOwn(all, key) ? all[key] : undefined
  return new Map(mine && typeof mine === 'object' && !Array.isArray(mine) ? Object.entries(mine as Record<string, unknown>) : [])
}

/** 每个员工的头像外形（总管不传进来：它固定）。没分过的照「先挑没人用的」分一个并记下。 */
export function looksOf(place: Place, ids: string[]): Map<string, Look> {
  const all = readAll(place, LOOK_FILE)
  const key = rootKey(place)
  const mine = recorded(all, key)
  const out = new Map<string, Look>()
  for (const id of ids) {
    const v = mine.get(id)
    if (valid(v)) out.set(id, { 色: v.色, 形: v.形 })
  }
  const fresh: string[] = []
  for (const id of ids) {
    if (out.has(id)) continue
    const taken = [...out.values()]
    const look = { 色: leastUsed(COLORS, taken.map((l) => l.色)), 形: leastUsed(SHAPES, taken.map((l) => l.形)) }
    out.set(id, look)
    mine.set(id, look)
    fresh.push(id)
  }
  if (fresh.length) {
    try {
      writeAll(place, LOOK_FILE, Object.fromEntries([...Object.entries(all).filter(([k]) => k !== key), [key, Object.fromEntries(mine)]]))
    } catch {
      // 记不下（状态目录写不进去）：这次用按名字算的固定外形，免得每次打开都换一张脸；下次再试着记
      for (const id of fresh) out.set(id, fixedLook(id))
    }
  }
  return out
}

/** 按名字算一个固定外形（记不下的时候用）。 */
function fixedLook(id: string): Look {
  let h = 0
  for (const ch of id) h = (h * 31 + ch.codePointAt(0)!) >>> 0
  return { 色: (h % COLORS) + 1, 形: (Math.floor(h / COLORS) % SHAPES) + 1 }
}

/**
 * 这个文件夹名来了一个新员工（入职、重建演练员工）：旧员工留下的位置和脸不接给它，它排最后、重新分外形。
 * 列出时从不清（员工目录一次读不出，不能把大家的顺序和脸都清掉）。
 */
export function forgetLook(place: Place, id: string): void {
  const key = rootKey(place)
  try {
    const order = readAll(place, ORDER_FILE)
    const list = Object.hasOwn(order, key) ? order[key] : undefined
    if (Array.isArray(list) && list.includes(id))
      writeAll(place, ORDER_FILE, Object.fromEntries([...Object.entries(order).filter(([k]) => k !== key), [key, list.filter((x) => x !== id)]]))
    const looks = readAll(place, LOOK_FILE)
    const mine = recorded(looks, key)
    if (mine.delete(id)) writeAll(place, LOOK_FILE, Object.fromEntries([...Object.entries(looks).filter(([k]) => k !== key), [key, Object.fromEntries(mine)]]))
  } catch {
    // 清不掉：最多是新员工接了旧的位置和脸
  }
}
