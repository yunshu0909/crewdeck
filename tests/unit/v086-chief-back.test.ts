import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ensureChief, list } from '../../src/main/service'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// 0.8.7 第 3 件（#9）：没有总管时「+ 总管」把它叫回来；平时启动仍然尊重删除。

const REPO = fileURLToPath(new URL('../..', import.meta.url))
const TEMPLATES = path.join(REPO, 'templates')
const chiefDir = (place: { root: string }) => path.join(place.root, '员工', '总管')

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

describe('0.8.7 总管叫回来（#9）', () => {
  it('C1 尊重删除：不带 restore 再叫一次，删掉的总管不冒出来', () => {
    const place = tempPlace()
    ensureChief(place, TEMPLATES)
    fs.rmSync(chiefDir(place), { recursive: true })
    ensureChief(place, TEMPLATES)
    expect(fs.existsSync(chiefDir(place))).toBe(false)
    expect(list(place).some((e) => e.总管)).toBe(false)
  })

  it('C2 叫回来：照模板建回来、排最前、写回总管记录', () => {
    const place = tempPlace()
    ensureChief(place, TEMPLATES)
    fs.rmSync(chiefDir(place), { recursive: true })
    ensureChief(place, TEMPLATES, { restore: true })
    expect(fs.existsSync(path.join(chiefDir(place), '员工.json'))).toBe(true)
    const l = list(place)
    expect(l[0]).toMatchObject({ id: '总管', 名字: '总管', 头衔: '全能助手：办琐事，帮你招员工', 总管: true })
    expect(l[0]!.主脑).toBe('claude')
    const rec = JSON.parse(fs.readFileSync(path.join(place.state, '总管.json'), 'utf8')) as Record<string, unknown>
    expect(Object.values(rec)).toContain('总管')
  })

  it('C3 已经手动拷回来的：认它、一个字节不动、只补记录', () => {
    const place = tempPlace()
    ensureChief(place, TEMPLATES)
    const dir = writeEmployee(place.root, '总管', goodConfig({ 名字: '老总管', 主脑: 'codex' }), '我是老总管。')
    const before = snapshot(dir)
    fs.rmSync(path.join(place.state, '总管.json'))
    ensureChief(place, TEMPLATES, { restore: true })
    expect(snapshot(dir)).toBe(before)
    const l = list(place)
    expect(l.filter((e) => e.总管)).toHaveLength(1)
    expect(l.find((e) => e.总管)).toMatchObject({ id: '总管', 名字: '老总管' })
    expect(Object.values(JSON.parse(fs.readFileSync(path.join(place.state, '总管.json'), 'utf8')) as Record<string, unknown>)).toContain('总管')
  })

  it('C4 位置不对（普通文件）：报「先把它挪走」，文件不动、记录不写', () => {
    const place = tempPlace()
    fs.mkdirSync(path.join(place.root, '员工'), { recursive: true })
    fs.writeFileSync(chiefDir(place), '不是员工文件夹')
    expect(() => ensureChief(place, TEMPLATES, { restore: true })).toThrow(/挪走/)
    expect(fs.readFileSync(chiefDir(place), 'utf8')).toBe('不是员工文件夹')
    expect(fs.existsSync(path.join(place.state, '总管.json'))).toBe(false)
  })

  it('C6 旧记录指到的位置是链接：不算总管（恢复按钮仍会出现，点了走「先挪走」这条路）', () => {
    const place = tempPlace()
    ensureChief(place, TEMPLATES)
    const moved = path.join(place.root, '旧总管备份')
    fs.renameSync(chiefDir(place), moved)
    fs.symlinkSync(moved, chiefDir(place))
    expect(list(place).some((e) => e.总管)).toBe(false)
    ensureChief(place, TEMPLATES) // 平时启动仍然尊重删除
    expect(fs.lstatSync(chiefDir(place)).isSymbolicLink()).toBe(true)
    expect(() => ensureChief(place, TEMPLATES, { restore: true })).toThrow(/挪走/)
  })

  it('C7 新建返回 true、认现有的返回 false：窗口据此清掉旧总管没发出去的草稿', () => {
    const place = tempPlace()
    expect(ensureChief(place, TEMPLATES)).toBe(true)
    fs.rmSync(chiefDir(place), { recursive: true })
    expect(ensureChief(place, TEMPLATES, { restore: true })).toBe(true)
    expect(ensureChief(place, TEMPLATES, { restore: true })).toBe(false)
  })

  it('C5 连点两次：只有一位总管、不报错', () => {
    const place = tempPlace()
    ensureChief(place, TEMPLATES)
    fs.rmSync(chiefDir(place), { recursive: true })
    ensureChief(place, TEMPLATES, { restore: true })
    expect(() => ensureChief(place, TEMPLATES, { restore: true })).not.toThrow()
    expect(list(place).filter((e) => e.总管)).toHaveLength(1)
  })
})