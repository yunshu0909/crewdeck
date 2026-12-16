import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ensureChief, list, rename, detail } from '../../src/main/service'
import { checkGuard } from '../../src/main/employees/guard'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

const REPO = fileURLToPath(new URL('../..', import.meta.url))
const TEMPLATES = path.join(REPO, 'templates')
const files = (dir: string) => (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => fs.statSync(path.join(dir, f)).isFile()).sort()

describe('0.7 总管', () => {
  it('Z1 全新数据目录：建一个总管（照模板、不用过目、排在最前）；再叫一次不重复建', () => {
    const place = tempPlace()
    ensureChief(place, TEMPLATES)
    const l = list(place)
    expect(l.map((e) => e.id)).toEqual(['总管'])
    expect(l[0]).toMatchObject({ 名字: '总管', 总管: true, 核对: { 状态: '一致' } })
    ensureChief(place, TEMPLATES)
    expect(list(place)).toHaveLength(1)
    const d = detail(place, '总管')
    expect(d.配置?.主脑).toBe('claude')
    expect(d.配置?.工作目录).toBe('{根}/总管的桌面')
    expect(d.我是谁).toContain('别的员工的文件夹：照协作开关来')
  })
  it('Z2 已经有员工的数据目录升级后也建总管、排在最前；你删了它不再自动建；本来就有叫「总管」的文件夹就认它', () => {
    const place = tempPlace()
    writeEmployee(place.root, '阿甲', goodConfig({ 名字: '阿甲' }))
    ensureChief(place, TEMPLATES)
    expect(list(place).map((e) => e.id)).toEqual(['总管', '阿甲'])
    fs.rmSync(path.join(place.root, '员工', '总管'), { recursive: true })
    ensureChief(place, TEMPLATES)
    expect(list(place).map((e) => e.id)).toEqual(['阿甲'])
    const other = tempPlace()
    writeEmployee(other.root, '总管', goodConfig({ 名字: '我自己的总管' }))
    ensureChief(other, TEMPLATES)
    expect(list(other).find((e) => e.id === '总管')).toMatchObject({ 名字: '我自己的总管', 总管: true })
  })
  it('Z3 总管方法里的空白员工模板、员工文件夹怎么写，和代码仓里的原件一模一样', () => {
    const copy = path.join(TEMPLATES, '总管', '员工', '方法', '空白员工模板')
    const orig = path.join(TEMPLATES, '空白员工')
    expect(files(copy)).toEqual(files(orig))
    for (const f of files(orig)) expect(fs.readFileSync(path.join(copy, f), 'utf8')).toBe(fs.readFileSync(path.join(orig, f), 'utf8'))
    expect(fs.readFileSync(path.join(TEMPLATES, '总管', '员工', '方法', '员工文件夹怎么写.md'), 'utf8')).toBe(fs.readFileSync(path.join(TEMPLATES, '怎么加员工.md'), 'utf8'))
  })
  it('Z4 档案里改名：员工.json 的名字跟着改、不用再过目；空的、太长的、带换行的不收；设置正等你过目时先过目再改', () => {
    const place = tempPlace()
    ensureChief(place, TEMPLATES)
    rename(place, '总管', '小管家')
    expect(list(place)[0]).toMatchObject({ 名字: '小管家', 核对: { 状态: '一致' } })
    expect(JSON.parse(fs.readFileSync(path.join(place.root, '员工', '总管', '员工.json'), 'utf8')).名字).toBe('小管家')
    expect(() => rename(place, '总管', '  ')).toThrow(/名字/)
    expect(() => rename(place, '总管', '一'.repeat(21))).toThrow(/名字/)
    expect(() => rename(place, '总管', '甲\n乙')).toThrow(/名字/)
    fs.appendFileSync(path.join(place.root, '员工', '总管', '我是谁.md'), '\n外面改了一句')
    expect(checkGuard(place, '总管').状态).toBe('改过')
    expect(() => rename(place, '总管', '大管家')).toThrow(/看一眼/)
  })
})

describe('0.7 总管：首审补的', () => {
  it('Z6 同一份状态换了数据目录：新目录照样建总管；员工文件夹里同名的是普通文件就不认、不记，清掉以后再建', () => {
    const a = tempPlace()
    ensureChief(a, TEMPLATES)
    const b = { root: tempPlace().root, state: a.state }
    ensureChief(b, TEMPLATES)
    expect(list(b).map((e) => e.id)).toEqual(['总管'])
    const c = { root: tempPlace().root, state: a.state }
    fs.mkdirSync(path.join(c.root, '员工'), { recursive: true })
    fs.writeFileSync(path.join(c.root, '员工', '总管'), '不是文件夹')
    ensureChief(c, TEMPLATES)
    expect(list(c).some((e) => e.总管)).toBe(false)
    fs.rmSync(path.join(c.root, '员工', '总管'))
    ensureChief(c, TEMPLATES)
    expect(list(c).find((e) => e.总管)?.id).toBe('总管')
  })
  it('Z7 改名保留员工.json 原来的读写权限；生僻字按真实字数算', () => {
    const place = tempPlace()
    ensureChief(place, TEMPLATES)
    const file = path.join(place.root, '员工', '总管', '员工.json')
    fs.chmodSync(file, 0o600)
    rename(place, '总管', '𠮷'.repeat(20))
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(list(place)[0]!.名字).toBe('𠮷'.repeat(20))
  })
})

describe('0.7 总管：复查补的', () => {
  it('Z8 经过链接打开同一份数据：认得是同一个数据目录，删了的总管不会冒出来', () => {
    const a = tempPlace()
    ensureChief(a, TEMPLATES)
    fs.rmSync(path.join(a.root, '员工', '总管'), { recursive: true })
    const alias = path.join(path.dirname(a.root), `别名-${path.basename(a.root)}`)
    fs.symlinkSync(a.root, alias)
    ensureChief({ root: alias, state: a.state }, TEMPLATES)
    expect(fs.existsSync(path.join(a.root, '员工', '总管'))).toBe(false)
  })
})
