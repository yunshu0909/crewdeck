import fs from 'node:fs'
import path from 'node:path'
import { rootKey, type Place } from '../paths'
import { redact } from '../conversation/redact'

// 入职记录：总管对话里那张卡入职以后写「已入职」。入职会把草稿挪进名册，草稿就没了，所以在 Crewdeck 状态目录里记一笔
// （按数据目录分开记，不写员工文件夹）。重开 Crewdeck 卡照样是「已入职」。

const FILE = '入职记录.json'

export interface Hired {
  id: string
  名字: string
  头衔: string
  时间: string
}

function readAll(place: Place): Record<string, unknown> {
  try {
    const o = JSON.parse(fs.readFileSync(path.join(place.state, FILE), 'utf8')) as unknown
    if (o && typeof o === 'object' && !Array.isArray(o)) return o as Record<string, unknown>
  } catch {
    // 没有或坏了
  }
  return {}
}

const valid = (x: unknown): x is Hired => {
  const o = x as Hired
  return !!o && typeof o === 'object' && typeof o.id === 'string' && typeof o.名字 === 'string' && typeof o.头衔 === 'string' && typeof o.时间 === 'string'
}

/** 这个数据目录里入职过的（老的在前）。 */
export function hiredList(place: Place): Hired[] {
  const all = readAll(place)
  const key = rootKey(place)
  const mine = Object.hasOwn(all, key) ? all[key] : undefined
  // 读出来也打码（早先记下的、别处写进来的都一样）
  return Array.isArray(mine) ? mine.filter(valid).map((h) => ({ ...h, 名字: redact(h.名字), 头衔: redact(h.头衔) })) : []
}

/** 记一笔入职（记不下只影响卡上那三个字，不影响入职本身）。 */
export function noteHired(place: Place, h: Omit<Hired, '时间'>, now = new Date()): void {
  try {
    const all = readAll(place)
    const key = rootKey(place)
    // 名字、头衔照草稿卡上那样打码（里面贴了钥匙也不原样记下、不原样显示）
    const next = [...hiredList(place), { id: h.id, 名字: redact(h.名字), 头衔: redact(h.头衔), 时间: now.toISOString() }]
    fs.mkdirSync(place.state, { recursive: true })
    const target = path.join(place.state, FILE)
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries([...Object.entries(all).filter(([k]) => k !== key), [key, next]]), null, 2))
    fs.renameSync(tmp, target)
  } catch {
    // 记不下：卡上不写「已入职」，员工照样在名册里
  }
}
