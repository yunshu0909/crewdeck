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

function readAllFile(place: Place, file: string): { all: Record<string, unknown>; broke: boolean } {
  const p = path.join(place.state, file)
  let text: string
  try {
    text = fs.readFileSync(p, 'utf8')
  } catch (err) {
    // 没有：第一次记，不算坏；有但读不出来：坏了，别让后面写的时候当成空的覆盖掉
    return { all: {}, broke: (err as NodeJS.ErrnoException).code !== 'ENOENT' }
  }
  try {
    const o = JSON.parse(text) as unknown
    if (o && typeof o === 'object' && !Array.isArray(o)) return { all: o as Record<string, unknown>, broke: false }
  } catch {
    // 内容坏了
  }
  return { all: {}, broke: true }
}

function readAll(place: Place, file: string): Record<string, unknown> {
  return readAllFile(place, file).all
}

/**
 * 保存顺序前读：文件不在算空的（第一次记）；文件在但读不出来、内容坏了，要报错。
 * 不能当成空的去覆盖，把别的数据目录和暂时不在的旧员工整份记录一起丢掉。
 */
function readAllStrict(place: Place, file: string): Record<string, unknown> {
  const p = path.join(place.state, file)
  let text: string
  try {
    text = fs.readFileSync(p, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw new Error(`「${file}」读不出来，这次不保存顺序：${(err as Error).message}`)
  }
  let o: unknown
  try {
    o = JSON.parse(text)
  } catch {
    throw new Error(`「${file}」的内容坏了，这次不保存顺序（先把文件修好）`)
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error(`「${file}」的内容不是记录，这次不保存顺序（先把文件修好）`)
  return o as Record<string, unknown>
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
  const { all, broke } = readAllFile(place, ORDER_FILE)
  const key = rootKey(place)
  const mine = Object.hasOwn(all, key) ? all[key] : undefined
  const known = Array.isArray(mine) ? mine.filter((x): x is string => typeof x === 'string') : []
  const fresh = ids.filter((id) => !known.includes(id))
  const order = [...known, ...fresh]
  // 文件坏了/读不出来时不回写：这一次照样按现在读到的排，但别拿空记录把原文件覆盖掉（别的数据目录也在里面）
  if (fresh.length && !broke) {
    try {
      writeAll(place, ORDER_FILE, Object.fromEntries([...Object.entries(all).filter(([k]) => k !== key), [key, order]]))
    } catch {
      // 记不下：这次照样排
    }
  }
  const rank = new Map(order.map((id, i) => [id, i]))
  return [...ids].sort((a, b) => rank.get(a)! - rank.get(b)!)
}

/**
 * 把侧栏拖出来的先后记下来（ids 是拖完后的整份名册，总管也在里面）。
 * 记在原来那份 员工顺序.json 里，还按数据目录分开。名单里暂时没有的旧员工接在后面，不因为一次拖动丢掉记录。
 * 记不下就抛错：这一次拖动不能算数（窗口会把名册换回主进程那份）。
 */
export function rememberOrder(place: Place, ids: string[]): void {
  const all = readAllStrict(place, ORDER_FILE)
  const key = rootKey(place)
  const mine = Object.hasOwn(all, key) ? all[key] : undefined
  const known = Array.isArray(mine) ? mine.filter((x): x is string => typeof x === 'string') : []
  const seen = new Set<string>()
  const order: string[] = []
  for (const id of ids) {
    if (typeof id !== 'string' || !id || seen.has(id)) continue
    seen.add(id)
    order.push(id)
  }
  for (const id of known) if (!seen.has(id)) order.push(id)
  writeAll(place, ORDER_FILE, Object.fromEntries([...Object.entries(all).filter(([k]) => k !== key), [key, order]]))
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

/** 删员工时留一份位置和脸，找回来时放回原处（#168）。 */
export function heldLook(place: Place, id: string): { 位置: number; 外形?: Look } {
  const key = rootKey(place)
  const order = readAll(place, ORDER_FILE)[key]
  const look = recorded(readAll(place, LOOK_FILE), key).get(id)
  return { 位置: Array.isArray(order) ? order.indexOf(id) : -1, ...(valid(look) ? { 外形: { 色: look.色, 形: look.形 } } : {}) }
}

export function resumeLook(place: Place, id: string, held: { 位置: number; 外形?: Look }): void {
  const key = rootKey(place)
  if (held.位置 >= 0) {
    const all = readAllStrict(place, ORDER_FILE)
    const list = Array.isArray(all[key]) ? (all[key] as unknown[]).filter((x): x is string => typeof x === 'string' && x !== id) : []
    list.splice(Math.min(held.位置, list.length), 0, id)
    writeAll(place, ORDER_FILE, { ...all, [key]: list })
  }
  if (!valid(held.外形)) return
  const looks = readAllStrict(place, LOOK_FILE)
  const mine = recorded(looks, key)
  mine.set(id, held.外形)
  writeAll(place, LOOK_FILE, { ...looks, [key]: Object.fromEntries(mine) })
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
