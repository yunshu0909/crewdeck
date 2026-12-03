import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ensureChief, list, reorder } from '../../src/main/service'
import { rootKey } from '../../src/main/paths'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// #43：侧栏员工上下拖动换位置。顺序还是记在现有的「员工顺序.json」里，别的存法不新造。

const REPO = fileURLToPath(new URL('../..', import.meta.url))
const TEMPLATES = path.join(REPO, 'templates')

type P = { root: string; state: string }
const ids = (place: P) => list(place).map((s) => s.id)

/** 整个文件夹每个文件的内容指纹（逐字节比前后）。 */
function snapshot(dir: string): string {
  const h = crypto.createHash('sha256')
  for (const f of (fs.readdirSync(dir, { recursive: true }) as string[]).sort()) {
    const p = path.join(dir, f)
    h.update(f)
    if (fs.statSync(p).isFile()) h.update(fs.readFileSync(p))
  }
  return h.digest('hex')
}

function seeded(folders: string[]): { place: P; dirs: string[]; chief: string } {
  const place = tempPlace()
  const dirs = folders.map((n) => writeEmployee(place.root, n, goodConfig({ 名字: n })))
  ensureChief(place, TEMPLATES)
  const chief = list(place).find((s) => s.总管)!.id
  return { place, dirs, chief }
}

const savedOrder = (place: P): string[] => {
  const all = JSON.parse(fs.readFileSync(path.join(place.state, '员工顺序.json'), 'utf8')) as Record<string, unknown>
  return all[rootKey(place)] as string[]
}

describe('#43 拖动后顺序存在现有记录里', () => {
  it('拖过的先后写进员工顺序.json，再读名册还是新顺序，员工文件夹一个字节不变', () => {
    const { place, dirs, chief } = seeded(['甲', '乙', '丙'])
    const first = ids(place)
    const before = dirs.map(snapshot)
    const chiefBefore = snapshot(path.join(place.root, '员工', chief))
    const rest = first.filter((id) => id !== chief).reverse()
    const want = [chief, ...rest]

    expect(reorder(place, want).map((s) => s.id)).toEqual(want)
    // 模拟关掉再打开：重新读一遍名册
    expect(ids(place)).toEqual(want)
    expect(savedOrder(place)).toEqual(want)
    expect(dirs.map(snapshot)).toEqual(before)
    expect(snapshot(path.join(place.root, '员工', chief))).toBe(chiefBefore)
  })

  it('总管永远排第一：记录里把它拖到后面也一样', () => {
    const { place, chief } = seeded(['甲', '乙'])
    const others = ids(place).filter((id) => id !== chief)
    reorder(place, [...others, chief])
    expect(ids(place)[0]).toBe(chief)
    expect(ids(place).slice(1)).toEqual(others)
  })

  it('改过顺序后新入职的排最后', () => {
    const { place, chief } = seeded(['甲', '乙', '丙'])
    const rest = ids(place).filter((id) => id !== chief)
    const want = [chief, ...rest.slice().reverse()]
    reorder(place, want)
    writeEmployee(place.root, '戊', goodConfig({ 名字: '戊' }))
    expect(ids(place)).toEqual([...want, '戊'])
  })

  it('拖的时候名单里暂时没有的旧员工，记录留着；回来还排在后面，不丢', () => {
    const { place, chief } = seeded(['甲', '乙', '丙'])
    const gone = path.join(place.root, '员工', '丙')
    fs.renameSync(gone, `${gone}.搬走`)
    try {
      reorder(place, [chief, '甲', '乙'])
    } finally {
      fs.renameSync(`${gone}.搬走`, gone)
    }
    expect(savedOrder(place)).toContain('丙')
    expect(ids(place).at(-1)).toBe('丙')
  })

  it('顺序文件读不出来、内容坏了：这次不保存，原文件一字不动，不拿空记录去覆盖', () => {
    const { place, chief } = seeded(['甲', '乙'])
    const others = ids(place).filter((id) => id !== chief)
    const file = path.join(place.state, '员工顺序.json')
    const bad = '{"坏掉的顺序":'
    fs.writeFileSync(file, bad)
    expect(() => reorder(place, [chief, ...others.reverse()])).toThrow(/内容坏了/)
    expect(fs.readFileSync(file, 'utf8')).toBe(bad)
    // 失败后窗口会回读名册：回读也不能把坏文件当成空的写回去
    expect(ids(place)).toHaveLength(3)
    expect(fs.readFileSync(file, 'utf8')).toBe(bad)
  })
})