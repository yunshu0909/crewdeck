import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Departments } from '../../src/main/employees/departments'
import { samePerson, type DeptAction, type DeptMove, type DeptPerson } from '../../src/shared/departments'
import { maskFields, protect } from '../../src/main/api-keys/mask'
import { rootDirs, type Place } from '../../src/main/paths'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// #147 部门怎么存：一个数据目录一份，人用文件夹名＋身份一起认，坏了不覆盖。

let place: Place
let D: Departments
const folder = (id: string, at = place) => path.join(rootDirs(at.root).employees, id)
const hire = (id: string, at = place) => writeEmployee(at.root, id, goodConfig({ 名字: id }))
const who = (id: string): DeptPerson => D.read().在册.find(p => p.员工 === id)!
const from = (id: string): DeptMove => {
  const s = D.read()
  return { ...who(id), 从: s.部门.find(d => d.名单.some(p => p.员工 === id))?.id ?? null }
}
const act = (a: DeptAction) => D.act(a)
/** 照窗口刚读到的名单改：存完该有谁，和窗口一样算。 */
const edit = (a: Omit<Extract<DeptAction, { 做: '改' }>, '做' | '该有'>) => {
  const d = D.read().部门.find(x => x.id === a.id)!
  const same = (list: DeptPerson[], p: DeptPerson) => list.some(x => samePerson(x, p))
  const left = [...d.名单, ...(d.缺 ?? [])].filter(p => !same(a.减, p) && !same(a.加, p))
  return act({ ...a, 做: '改', 该有: [...left, ...a.加] })
}
const build = (名字: string, ...ids: string[]) => {
  const r = act({ 做: '建', 名字, 加: ids.map(from) })
  expect(r.没成).toBeUndefined()
  return r.新的!
}
const shape = () => Object.fromEntries(D.read().部门.map(d => [d.名字, d.名单.map(p => p.员工)]))
const files = () => fs.existsSync(path.join(place.state, '部门')) ? fs.readdirSync(path.join(place.state, '部门')) : []
const file = () => path.join(place.state, '部门', files().find(f => /^[0-9a-f]+\.json$/.test(f))!)

beforeEach(() => {
  place = tempPlace()
  for (const id of ['甲', '乙', '丙', '丁']) hire(id)
  D = new Departments(place, () => undefined)
})
afterEach(() => { vi.restoreAllMocks() })

test('没有文件：没分过，不建文件、不写员工文件夹', () => {
  const before = fs.readdirSync(folder('甲'))
  expect(D.read()).toMatchObject({ 存档: '好', 版: 0, 部门: [] })
  expect(D.read().在册.map(p => p.员工).sort()).toEqual(['丁', '丙', '乙', '甲'].sort())
  expect(files()).toEqual([])
  build('视频', '甲')
  expect(fs.readdirSync(folder('甲'))).toEqual(before)
})

test('建、改、挪、删、排：重开还在', () => {
  const v = build('视频', '甲', '乙')
  const w = build('写作', '丙')
  expect(edit({ id: v, 原名: '视频', 名字: '视频组', 加: [from('丁')], 减: [who('乙')] }).没成).toBeUndefined()
  act({ 做: '挪', 人: from('甲'), 到: w })
  act({ 做: '排', id: w, 前: v })
  D = new Departments(place, () => undefined)
  expect(Object.keys(shape())).toEqual(['写作', '视频组'])
  expect(shape()).toEqual({ 写作: ['丙', '甲'], 视频组: ['丁'] })
  const now = D.read().部门.find(d => d.id === w)!
  act({ 做: '删', id: w, 原名: '写作', 名单: now.名单 })
  expect(shape()).toEqual({ 视频组: ['丁'] })
})

test('总管和分身进不去；名字照规矩', () => {
  D = new Departments(place, () => '甲')
  expect(D.read().在册.map(p => p.员工)).not.toContain('甲')
  expect(act({ 做: '建', 名字: '视频', 加: [{ 员工: '甲', 身份: 'x', 从: null }] }).换人).toEqual(['甲'])
  build('视频')
  for (const n of ['', '  ', '一二三四五六七八九', '全部', '没分部门', '总管', '设置', '视频', ' 视频 ']) expect(act({ 做: '建', 名字: n, 加: [] }).没成).toBeTruthy()
  build('ABC')
  expect(act({ 做: '建', 名字: 'ａｂｃ', 加: [] }).没成).toContain('已经有')
  expect(D.read().部门).toHaveLength(2)
})

test('同名新人不接旧部门，放回来的还是原来的人，全程不用清理', () => {
  build('视频', '甲', '乙')
  const away = path.join(place.root, '甲-废纸篓')
  fs.renameSync(folder('甲'), away)
  expect(shape()).toEqual({ 视频: ['乙'] })
  hire('甲')
  expect(shape()).toEqual({ 视频: ['乙'] })
  expect(D.read().在册.map(p => p.员工)).toContain('甲')
  const w = build('写作', '甲') // 新甲进写作：重开不能因为记录里有两个「甲」就判成坏了
  D = new Departments(place, () => undefined)
  expect(D.read()).toMatchObject({ 存档: '好' })
  expect(shape()).toEqual({ 视频: ['乙'], 写作: ['甲'] })
  act({ 做: '删', id: w, 原名: '写作', 名单: [who('甲')] })
  fs.renameSync(folder('甲'), path.join(place.root, '新甲'))
  fs.renameSync(away, folder('甲'))
  expect(shape()).toEqual({ 视频: ['甲', '乙'] })
})

test('名册一时读不全：不显示，别人再改也不会把他弄丢', () => {
  const v = build('视频', '甲', '乙')
  fs.renameSync(folder('甲'), path.join(place.root, '暂时'))
  edit({ id: v, 原名: '视频', 名字: '视频组', 加: [from('丙')], 减: [] })
  act({ 做: '排', id: v, 前: null })
  fs.renameSync(path.join(place.root, '暂时'), folder('甲'))
  expect(shape()).toEqual({ 视频组: ['甲', '乙', '丙'] })
})

test('草稿留着时人被拖走，再接着改名：不拖回来', () => {
  const v = build('视频', '甲', '乙')
  const w = build('写作')
  act({ 做: '挪', 人: from('甲'), 到: w })
  expect(edit({ id: v, 原名: '视频', 名字: '视频组', 加: [], 减: [] }).没成).toBeUndefined()
  expect(shape()).toEqual({ 视频组: ['乙'], 写作: ['甲'] })
})

test('改部门：存出来和窗口上勾的对不上就不写，说一声；人被挪走但本来就要移出的不拦；文件夹暂时读不出的不算对不上', () => {
  const v = build('视频', '甲', '乙')
  const w = build('写作')
  const now = D.read().部门.find(d => d.id === v)!.名单
  act({ 做: '挪', 人: from('丁'), 到: v })
  const 版 = D.read().版
  expect(act({ 做: '改', id: v, 原名: '视频', 名字: '视频组', 加: [], 减: [], 该有: now }).没成).toContain('刚才变过')
  expect(D.read().版).toBe(版)
  act({ 做: '挪', 人: from('甲'), 到: w })
  expect(act({ 做: '改', id: v, 原名: '视频', 加: [], 减: [who('甲')], 该有: [who('乙'), who('丁')] }).没成).toBeUndefined()
  const all = [who('乙'), who('丁')]
  fs.renameSync(folder('乙'), path.join(place.root, '暂时'))
  expect(D.read().部门.find(d => d.id === v)).toMatchObject({ 名单: [all[1]], 缺: [all[0]] })
  expect(act({ 做: '改', id: v, 原名: '视频', 名字: '视频组', 加: [], 减: [], 该有: all }).没成).toBeUndefined()
  fs.renameSync(path.join(place.root, '暂时'), folder('乙'))
  expect(shape()).toEqual({ 视频组: ['乙', '丁'], 写作: ['甲'] })
})

test('真冲突才拦：归属变过、人换过、改名和删部门对不上', () => {
  const v = build('视频', '甲')
  const w = build('写作')
  const stale = from('甲')
  act({ 做: '挪', 人: from('甲'), 到: w })
  const 版 = D.read().版
  let r = act({ 做: '建', 名字: '研究', 加: [stale, from('乙')] })
  expect(r).toMatchObject({ 变了: ['甲'] })
  expect(r.没成).toBeTruthy()
  expect(D.read().版).toBe(版)
  expect(edit({ id: v, 原名: '老名字', 名字: '新名字', 加: [], 减: [] }).没成).toBeTruthy()
  const seen = D.read().部门.find(d => d.id === w)!.名单
  act({ 做: '挪', 人: from('乙'), 到: w })
  r = act({ 做: '删', id: w, 原名: '写作', 名单: seen })
  expect(r.没成).toContain('刚')
  expect(shape().写作).toEqual(['甲', '乙'])
  const old = from('丙')
  fs.renameSync(folder('丙'), path.join(place.root, '旧丙'))
  hire('丙')
  expect(act({ 做: '挪', 人: old, 到: v })).toMatchObject({ 换人: ['丙'] })
  expect(shape().视频).toEqual([])
  expect(act({ 做: '挪', 人: from('丁'), 到: 'd-没有' }).没成).toBeTruthy()
})

test('招人删人不加版；撤销只认刚改完的那一版', () => {
  build('视频', '甲')
  const 版 = D.read().版
  hire('戊')
  expect(D.read().版).toBe(版)
  const v = D.read().部门[0]!
  act({ 做: '删', id: v.id, 原名: '视频', 名单: v.名单 })
  expect(D.read().部门).toEqual([])
  const after = D.read().版
  expect(after).toBeGreaterThan(版)
  expect(act({ 做: '撤销', 版: after }).没成).toBeUndefined()
  expect(shape()).toEqual({ 视频: ['甲'] })
  expect(act({ 做: '撤销', 版: after }).没成).toBeTruthy()
  const n = D.read().版
  build('写作')
  expect(act({ 做: '撤销', 版: n }).没成).toBeTruthy()
  expect(Object.keys(shape())).toEqual(['视频', '写作'])
})

test('第一次分好：空行不建、换过的人不带、分过了就不收', () => {
  const gone = who('丁')
  fs.renameSync(folder('丁'), path.join(place.root, '旧丁'))
  hire('丁')
  const r = act({ 做: '分好', 部门: [{ 名字: '视频', 名单: [who('甲'), gone] }, { 名字: '', 名单: [] }, { 名字: '人刚走光', 名单: [gone] }, { 名字: '写作', 名单: [who('乙')] }] })
  expect(r.没成).toBeUndefined()
  expect(shape()).toEqual({ 视频: ['甲'], 写作: ['乙'] })
  expect(act({ 做: '分好', 部门: [{ 名字: '新的', 名单: [who('丙')] }] }).没成).toBeTruthy()
  expect(act({ 做: '撤销', 版: D.read().版 }).没成).toBeUndefined()
  expect(D.read().部门).toEqual([])
  expect(act({ 做: '分好', 部门: [{ 名字: '一', 名单: [who('甲')] }, { 名字: '一', 名单: [who('乙')] }] }).没成).toContain('已经有')
  expect(act({ 做: '分好', 部门: [{ 名字: '一', 名单: [who('甲')] }, { 名字: '二', 名单: [who('甲')] }] }).没成).toBeTruthy()
  expect(D.read().部门).toEqual([])
})

const bad: [string, string][] = [
  ['不是 JSON', '{"格式":1,'], ['空文件', ''], ['数组', '[]'], ['格式号不认识', '{"格式":9,"版":1,"部门":[]}'],
  ['人不是数组', '{"格式":1,"版":1,"部门":[{"id":"a","名字":"视频","名单":"甲"}]}'],
  ['编号重复', '{"格式":1,"版":1,"部门":[{"id":"a","名字":"一","名单":[]},{"id":"a","名字":"二","名单":[]}]}'],
  ['重名', '{"格式":1,"版":1,"部门":[{"id":"a","名字":"一","名单":[]},{"id":"b","名字":"一","名单":[]}]}'],
  ['同一人两处', '{"格式":1,"版":1,"部门":[{"id":"a","名字":"一","名单":[{"员工":"甲","身份":"1"}]},{"id":"b","名字":"二","名单":[{"员工":"甲","身份":"1"}]}]}']
]
test.each(bad)('坏了（%s）：照旧一列，原件不动；只有重新建才换，先留一份', (_n, text) => {
  build('视频', '甲')
  const f = file()
  fs.writeFileSync(f, text)
  expect(D.read()).toMatchObject({ 存档: '坏了', 部门: [] })
  expect(D.read().在册).toHaveLength(4)
  expect(act({ 做: '挪', 人: { ...who('甲'), 从: null }, 到: 'a' }).没成).toBeTruthy()
  expect(fs.readFileSync(f, 'utf8')).toBe(text)
  // 备份写不成：不换
  const copy = vi.spyOn(fs, 'copyFileSync').mockImplementationOnce(() => { throw new Error('满了') })
  expect(act({ 做: '建', 名字: '写作', 加: [] }).没成).toBeTruthy()
  expect(fs.readFileSync(f, 'utf8')).toBe(text)
  copy.mockRestore()
  build('写作', '甲')
  expect(shape()).toEqual({ 写作: ['甲'] })
  const kept = files().filter(n => n.includes('坏了'))
  expect(kept).toHaveLength(1)
  expect(fs.readFileSync(path.join(place.state, '部门', kept[0]!), 'utf8')).toBe(text)
})

test('坏了，备份成了、换的时候断了：重开还是「坏了」，不会变成没分过', () => {
  build('视频', '甲')
  const f = file()
  fs.writeFileSync(f, '坏')
  vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('断了') })
  expect(act({ 做: '建', 名字: '写作', 加: [] }).没成).toBeTruthy()
  vi.restoreAllMocks()
  D = new Departments(place, () => undefined)
  expect(D.read().存档).toBe('坏了')
  expect(files().filter(n => n.endsWith('.tmp'))).toEqual([])
})

test('坏了几个字节、看着还像 JSON：也算坏，不替换成问号接着存', () => {
  const v = build('视频', '甲')
  build('写作')
  const raw = fs.readFileSync(file())
  raw[raw.indexOf(Buffer.from('视频'))] = 0xff
  const where = file()
  fs.writeFileSync(where, raw)
  expect(D.read()).toMatchObject({ 存档: '坏了', 部门: [] })
  expect(act({ 做: '排', id: v, 前: null }).没成).toBeTruthy()
  expect(fs.readFileSync(where).equals(raw)).toBe(true)
})

test('又减又加的同一个人算留下；已经没部门的人也要核对从哪来', () => {
  const v = build('视频', '甲')
  expect(edit({ id: v, 原名: '视频', 加: [{ ...who('甲'), 从: v }], 减: [who('甲')] }).没成).toBeUndefined()
  expect(shape()).toEqual({ 视频: ['甲'] })
  expect(act({ 做: '建', 名字: '写作', 加: [{ ...who('乙'), 从: v }] }).变了).toEqual(['乙'])
  expect(shape()).toEqual({ 视频: ['甲'] })
})

test('这会儿读不出：说读不出，一切写入都拒绝，不留备份', () => {
  build('视频', '甲')
  const f = file()
  const text = fs.readFileSync(f, 'utf8')
  const real = fs.readFileSync
  vi.spyOn(fs, 'readFileSync').mockImplementation(((p: fs.PathOrFileDescriptor, o?: unknown) => {
    if (p === f) throw Object.assign(new Error('没权限'), { code: 'EACCES' })
    return real(p, o as never)
  }) as typeof fs.readFileSync)
  expect(D.read()).toMatchObject({ 存档: '读不出', 部门: [] })
  expect(act({ 做: '建', 名字: '写作', 加: [] }).没成).toBeTruthy()
  vi.restoreAllMocks()
  expect(fs.readFileSync(f, 'utf8')).toBe(text)
  expect(files()).toHaveLength(1)
  expect(shape()).toEqual({ 视频: ['甲'] })
})

test('写不进去：说没存上，原来那份一字不变，不留临时文件', () => {
  const v = build('视频', '甲')
  const text = fs.readFileSync(file(), 'utf8')
  for (const step of ['writeFileSync', 'fsyncSync', 'renameSync'] as const) {
    vi.spyOn(fs, step).mockImplementationOnce(() => { throw new Error('满了') })
    const r = edit({ id: v, 原名: '视频', 名字: '改', 加: [], 减: [] })
    expect(r.没成, step).toContain('没存上')
    expect(r.现在.部门[0]!.名字).toBe('视频')
    vi.restoreAllMocks()
    expect(fs.readFileSync(file(), 'utf8')).toBe(text)
    expect(files()).toHaveLength(1)
  }
})

test('两个数据目录各记各的，一个坏了不连累另一个', () => {
  build('视频', '甲')
  const other = { ...tempPlace(), state: place.state }
  hire('甲', other)
  const E = new Departments(other, () => undefined)
  expect(E.read().部门).toEqual([])
  E.act({ 做: '建', 名字: '那边', 加: [] })
  for (const f of files()) if (!fs.readFileSync(path.join(place.state, '部门', f), 'utf8').includes('那边')) fs.writeFileSync(path.join(place.state, '部门', f), '坏')
  expect(D.read().存档).toBe('坏了')
  build('重来')
  expect(E.read().部门.map(d => d.名字)).toEqual(['那边'])
})

test('回窗口时打码不碰员工编号，照着挪再重读还对得上', () => {
  protect('甲') // 模块里的保护值收不回来，这条放最后
  const v = build('视频')
  const seen = maskFields(D.read())
  const p = seen.在册.find(x => x.员工 === '甲')!
  expect(p).toEqual(who('甲'))
  expect(act({ 做: '挪', 人: { ...p, 从: null }, 到: v }).没成).toBeUndefined()
  expect(maskFields(D.act({ 做: '排', id: v, 前: null })).现在.部门[0]!.名单[0]!.员工).toBe('甲')
  // 没成时点的名字也不能打码：窗口要照着它把换过的人清掉
  expect(maskFields(D.act({ 做: '挪', 人: { ...p, 从: null }, 到: build('写作') })).变了).toEqual(['甲'])
  expect(maskFields(D.act({ 做: '挪', 人: { ...p, 身份: '1:1', 从: v }, 到: v })).换人).toEqual(['甲'])
  const made = D.act({ 做: '建', 名字: '设计', 加: [] })
  protect(made.新的!.split('-')[2]!)
  expect(maskFields(made).新的).toBe(made.新的)
})
