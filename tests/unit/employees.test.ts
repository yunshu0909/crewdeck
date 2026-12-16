import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { crewdeckRoot, employeeDirOf, resolveWorkDir, rootDirs, stateRoot } from '../../src/main/paths'
import { listEmployees } from '../../src/main/employees/store'
import { detail, setPeerAccess } from '../../src/main/service'
import { acceptGuard, checkGuard } from '../../src/main/employees/guard'
import { createFromTemplate } from '../../src/main/employees/template'
import { appendInside, safePath } from '../../src/main/employees/writer'
import { REPO, goodConfig, tempPlace, writeEmployee } from './helpers'

const TEMPLATE = path.join(REPO, 'templates', '演练员工')

describe('员工文件夹', () => {
  it('U1 读两个合格员工：名字、头衔、主脑、工作目录', () => {
    const { root } = tempPlace()
    writeEmployee(root, '演练员工', goodConfig())
    writeEmployee(root, 'GitHub 管理', goodConfig({ 名字: 'GitHub 管理员工', 头衔: '只读出日报', 主脑: 'dsh', 工作目录: '{根}/项目' }))
    const list = listEmployees(root)
    expect(list.map((e) => e.id).sort()).toEqual(['GitHub 管理', '演练员工'])
    const demo = list.find((e) => e.id === '演练员工')!
    expect(demo.problems).toEqual([])
    expect(demo.config?.名字).toBe('演练员工')
    expect(demo.config?.头衔).toBe('试做一件小事')
    expect(demo.config?.主脑).toBe('codex')
    expect(demo.whoami).toBe('我是测试员工。')
    expect(list.find((e) => e.id === 'GitHub 管理')!.config?.主脑).toBe('dsh')
    expect(resolveWorkDir('{根}/项目', root, '/home/x')).toBe(path.join(root, '项目'))
    expect(resolveWorkDir('~/演练项目', root, '/home/x')).toBe('/home/x/演练项目')
    expect(resolveWorkDir('/abs/p', root)).toBe('/abs/p')
    expect(resolveWorkDir('相对/路径', root)).toBeUndefined()
  })

  it('U2 校验表：坏 JSON、缺主脑、主脑不认识、类型不对、格式版本不认识、相对工作目录；别人照常', () => {
    const { root } = tempPlace()
    writeEmployee(root, '好的', goodConfig())
    writeEmployee(root, '坏 JSON', '{ 名字: ')
    const noBrain: Record<string, unknown> = goodConfig()
    delete noBrain.主脑
    writeEmployee(root, '缺主脑', noBrain)
    writeEmployee(root, '不认识', goodConfig({ 主脑: 'gpt' }))
    writeEmployee(root, '名字是数字', goodConfig({ 名字: 42 }))
    writeEmployee(root, '能换成不是列表', goodConfig({ 能换成: 'dsh' }))
    writeEmployee(root, '格式二', goodConfig({ 格式: 2 }))
    writeEmployee(root, '相对目录', goodConfig({ 工作目录: '演练项目' }))
    writeEmployee(root, '权限乱写', goodConfig({ 权限档: '全放开' })) // 0.6 起权限档不再起作用：写什么都不报错
    fs.writeFileSync(path.join(root, '员工', '.DS_Store'), 'x')
    fs.writeFileSync(path.join(root, '员工', '随手放的.txt'), 'x')
    fs.mkdirSync(path.join(root, '员工', '缺我是谁'))
    fs.writeFileSync(path.join(root, '员工', '缺我是谁', '员工.json'), JSON.stringify(goodConfig()))
    const byId = Object.fromEntries(listEmployees(root).map((e) => [e.id, e]))
    expect(Object.keys(byId)).not.toContain('.DS_Store')
    expect(Object.keys(byId)).not.toContain('随手放的.txt')
    expect(byId['好的']!.problems).toEqual([])
    const p = (id: string) => byId[id]!.problems.join('；')
    expect(p('坏 JSON')).toMatch(/读不出/)
    expect(p('缺主脑')).toMatch(/缺「主脑」/)
    expect(p('不认识')).toMatch(/主脑.*gpt/)
    expect(p('名字是数字')).toMatch(/名字/)
    expect(p('能换成不是列表')).toMatch(/能换成/)
    expect(p('格式二')).toMatch(/只认 1/)
    expect(p('相对目录')).toMatch(/工作目录/)
    expect(p('权限乱写')).toBe('')
    expect(p('缺我是谁')).toMatch(/我是谁/)
    for (const id of ['坏 JSON', '缺主脑', '不认识', '格式二']) expect(byId[id]!.config).toBeUndefined()
  })

  it('U3 位置：数据根和状态目录，没设用默认，设了用设的', () => {
    expect(crewdeckRoot({}, '/home/x')).toBe('/home/x/Documents/Crewdeck')
    expect(crewdeckRoot({ CREWDECK_HOME: '/tmp/某处' }, '/home/x')).toBe('/tmp/某处')
    expect(crewdeckRoot({ CREWDECK_HOME: '~/别处' }, '/home/x')).toBe('/home/x/别处')
    expect(stateRoot({}, '/home/x')).toBe('/home/x/Library/Application Support/Crewdeck')
    expect(stateRoot({ CREWDECK_STATE: '/tmp/状态' }, '/home/x')).toBe('/tmp/状态')
    expect(rootDirs('/r').employees).toBe('/r/员工')
  })

  it('U4 指纹：新来的要过目；确认后一致；改我是谁给前后；方法增删改名都触发；改记忆不触发', () => {
    const place = tempPlace()
    const dir = writeEmployee(place.root, '演练员工', goodConfig(), '第一版')
    expect(checkGuard(place, '演练员工').状态).toBe('新来的')
    acceptGuard(place, '演练员工')
    expect(checkGuard(place, '演练员工').状态).toBe('一致')
    fs.writeFileSync(path.join(dir, '记忆', 'x.md'), '大脑记的')
    expect(checkGuard(place, '演练员工').状态).toBe('一致')
    fs.writeFileSync(path.join(dir, '我是谁.md'), '第二版')
    const g = checkGuard(place, '演练员工')
    if (g.状态 !== '改过') throw new Error('应当改过')
    expect(g.变化).toEqual([{ 文件: '我是谁.md', 怎么变: '改了', 之前: '第一版', 之后: '第二版' }])
    acceptGuard(place, '演练员工', g.凭据)
    fs.mkdirSync(path.join(dir, '方法', '子'), { recursive: true })
    fs.writeFileSync(path.join(dir, '方法', '子', '做法.md'), '新方法')
    const g2 = checkGuard(place, '演练员工')
    if (g2.状态 !== '改过') throw new Error('应当改过')
    expect(g2.变化.map((c) => `${c.文件}:${c.怎么变}`)).toEqual(['方法/子/做法.md:新加'])
    acceptGuard(place, '演练员工', g2.凭据)
    fs.renameSync(path.join(dir, '方法', '子', '做法.md'), path.join(dir, '方法', '子', '改名.md'))
    const g3 = checkGuard(place, '演练员工')
    if (g3.状态 !== '改过') throw new Error('应当改过')
    expect(g3.变化.map((c) => `${c.文件}:${c.怎么变}`).sort()).toEqual(['方法/子/做法.md:删了', '方法/子/改名.md:新加'])
  })

  it('U4b 看完又被改：带旧凭据确认被拒；指纹文件坏了按新来的', () => {
    const place = tempPlace()
    const dir = writeEmployee(place.root, '演练员工', goodConfig(), '第一版')
    const seen = checkGuard(place, '演练员工')
    fs.writeFileSync(path.join(dir, '我是谁.md'), '偷偷改')
    expect(() => acceptGuard(place, '演练员工', seen.凭据)).toThrow(/又被改过/)
    expect(checkGuard(place, '演练员工').状态).toBe('新来的')
    acceptGuard(place, '演练员工')
    const snaps = fs.readdirSync(path.join(place.state, '确认过'))
    expect(snaps).toHaveLength(1)
    fs.writeFileSync(path.join(place.state, '确认过', snaps[0]!), '{"半截')
    expect(checkGuard(place, '演练员工').状态).toBe('新来的')
  })

  it('U5 指纹不在员工数据里；拷一个员工或整个根到别处，都要重新过目', () => {
    const a = tempPlace()
    const dir = writeEmployee(a.root, '演练员工', goodConfig())
    acceptGuard(a, '演练员工')
    const inside = (fs.readdirSync(a.root, { recursive: true }) as string[]).map(String)
    expect(inside.some((f) => f.includes('确认过'))).toBe(false)
    const b = tempPlace()
    fs.cpSync(dir, path.join(b.root, '员工', '演练员工'), { recursive: true })
    expect(checkGuard(b, '演练员工').状态).toBe('新来的')
    const c = { root: tempPlace().root, state: a.state }
    fs.cpSync(a.root, c.root, { recursive: true })
    expect(checkGuard(c, '演练员工').状态).toBe('新来的')
  })

  it('U11 照模板建演练员工：文件齐全、指纹已记、合格；同名不覆盖', () => {
    const place = tempPlace()
    const id = createFromTemplate(place, TEMPLATE, '演练员工')
    expect(id).toBe('演练员工')
    const dir = path.join(place.root, '员工', '演练员工')
    for (const f of ['员工.json', '我是谁.md', '记忆/MEMORY.md', '工作记录/记录.md', '方法/做事方法.md']) {
      expect(fs.existsSync(path.join(dir, f)), f).toBe(true)
    }
    expect(fs.existsSync(path.join(place.root, '演练项目', 'README.md'))).toBe(true)
    expect(checkGuard(place, '演练员工').状态).toBe('一致')
    expect(listEmployees(place)[0]!.problems).toEqual([])
    fs.writeFileSync(path.join(dir, '我是谁.md'), '我改过的')
    expect(() => createFromTemplate(place, TEMPLATE, '演练员工')).toThrow(/已经有/)
    expect(fs.readFileSync(path.join(dir, '我是谁.md'), 'utf8')).toBe('我改过的')
  })
})

describe('路径安全', () => {
  it('U13 员工编号不能跑出员工目录；不能是链接', () => {
    const place = tempPlace()
    writeEmployee(place.root, '演练员工', goodConfig())
    for (const bad of ['../x', '..', '.', '', 'a/b', '.crewdeck', '演练员工/../..']) {
      expect(() => employeeDirOf(place, bad), bad).toThrow()
    }
    const outside = tempPlace().root
    fs.symlinkSync(outside, path.join(place.root, '员工', '链接员工'))
    expect(() => employeeDirOf(place, '链接员工')).toThrow(/不是一个员工文件夹/)
    const listed = listEmployees(place).find((e) => e.id === '链接员工')!
    expect(listed.problems.join('')).toMatch(/链接/)
  })

  it('U14 写入经过链接或跑出文件夹的一律拒绝；我是谁是链接算格式有问题', () => {
    const place = tempPlace()
    const dir = writeEmployee(place.root, '演练员工', goodConfig())
    const outside = path.join(tempPlace().root, '别人的.txt')
    fs.writeFileSync(outside, '原样')
    fs.mkdirSync(path.join(dir, '工作记录'))
    fs.symlinkSync(outside, path.join(dir, '工作记录', '记录.md'))
    expect(() => appendInside(dir, '工作记录/记录.md', '写进去')).toThrow(/链接/)
    expect(fs.readFileSync(outside, 'utf8')).toBe('原样')
    expect(() => safePath(dir, '../外面.txt')).toThrow(/不在员工文件夹里/)
    fs.rmSync(path.join(dir, '我是谁.md'))
    fs.symlinkSync(outside, path.join(dir, '我是谁.md'))
    const rec = listEmployees(place).find((e) => e.id === '演练员工')!
    expect(rec.problems.join('')).toMatch(/链接/)
    expect(rec.whoami).toBe('')
  })
})

describe('首审后补的回归（员工）', () => {
  it('R6 确认记录和前后对照里的原文是打码后的', () => {
    const place = tempPlace()
    const dir = writeEmployee(place.root, '演练员工', goodConfig(), '例子：DEEPSEEK_API_KEY=sk3f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c')
    acceptGuard(place, '演练员工')
    const snap = fs.readdirSync(path.join(place.state, '确认过')).map((f) => fs.readFileSync(path.join(place.state, '确认过', f), 'utf8')).join('')
    expect(snap).not.toContain('sk3f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c')
    fs.writeFileSync(path.join(dir, '我是谁.md'), '去掉了钥匙')
    const g = checkGuard(place, '演练员工')
    if (g.状态 !== '改过') throw new Error('应当改过')
    expect(g.变化[0]!.之前).not.toContain('sk3f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c')
  })

  it('R7 一个员工的方法文件读不出，只标它自己，列表照常；确认记录里条目坏了按新来的', async () => {
    const { list } = await import('../../src/main/service')
    const place = tempPlace()
    writeEmployee(place.root, '好的', goodConfig())
    const bad = writeEmployee(place.root, '读不出', goodConfig())
    fs.mkdirSync(path.join(bad, '方法'))
    fs.writeFileSync(path.join(bad, '方法', '步骤.md'), 'x')
    fs.chmodSync(path.join(bad, '方法', '步骤.md'), 0o000)
    try {
      const all = list(place)
      expect(all.find((e) => e.id === '好的')!.问题).toEqual([])
      expect(all.find((e) => e.id === '读不出')!.问题.join('')).toMatch(/读不出/)
    } finally {
      fs.chmodSync(path.join(bad, '方法', '步骤.md'), 0o644)
    }
    acceptGuard(place, '好的')
    const f = fs.readdirSync(path.join(place.state, '确认过'))[0]!
    const snap = JSON.parse(fs.readFileSync(path.join(place.state, '确认过', f), 'utf8'))
    snap.文件['方法/没了.md'] = null
    fs.writeFileSync(path.join(place.state, '确认过', f), JSON.stringify(snap))
    expect(checkGuard(place, '好的').状态).toBe('新来的')
  })

  it('R8 数据根下已有同名项目：另起一个副本，不碰你已有的；员工指向新副本', () => {
    const place = tempPlace()
    fs.mkdirSync(path.join(place.root, '演练项目'), { recursive: true })
    fs.writeFileSync(path.join(place.root, '演练项目', '用户项目.txt'), '我的')
    createFromTemplate(place, TEMPLATE, '演练员工')
    expect(fs.readdirSync(path.join(place.root, '演练项目'))).toEqual(['用户项目.txt'])
    expect(fs.existsSync(path.join(place.root, '演练项目-2', 'check.sh'))).toBe(true)
    const rec = listEmployees(place).find((e) => e.id === '演练员工')!
    expect(rec.config?.工作目录).toBe('{根}/演练项目-2')
    expect(checkGuard(place, '演练员工').状态).toBe('一致')
  })

  it('R9 失效链接的方法目录也标出来；链接员工的详情照样给出问题', async () => {
    const { detail } = await import('../../src/main/service')
    const place = tempPlace()
    const dir = writeEmployee(place.root, '演练员工', goodConfig())
    fs.symlinkSync(path.join(place.root, '不存在'), path.join(dir, '方法'))
    expect(listEmployees(place).find((e) => e.id === '演练员工')!.problems.join('')).toMatch(/方法.*链接/)
    fs.symlinkSync(tempPlace().root, path.join(place.root, '员工', '链接员工'))
    const d = detail(place, '链接员工')
    expect(d.概要.问题.join('')).toMatch(/链接/)
  })
})

describe('复查后补的回归（员工）', () => {
  it('R13 确认记录写不进去：这次建的员工和项目都收掉，修好后能重建', () => {
    const place = tempPlace()
    fs.mkdirSync(path.join(place.state, '确认过'), { recursive: true })
    fs.chmodSync(path.join(place.state, '确认过'), 0o500)
    try {
      expect(() => createFromTemplate(place, TEMPLATE, '演练员工')).toThrow()
      expect(fs.existsSync(path.join(place.root, '员工', '演练员工'))).toBe(false)
      expect(fs.existsSync(path.join(place.root, '演练项目'))).toBe(false)
    } finally {
      fs.chmodSync(path.join(place.state, '确认过'), 0o700)
    }
    expect(createFromTemplate(place, TEMPLATE, '演练员工')).toBe('演练员工')
  })

  it('R14 链接员工的详情不读链接目标里的交接', async () => {
    const { detail } = await import('../../src/main/service')
    const place = tempPlace()
    const target = tempPlace().root
    fs.mkdirSync(path.join(target, '交接'))
    fs.writeFileSync(path.join(target, '交接', '外面的.md'), 'x')
    fs.mkdirSync(path.join(place.root, '员工'), { recursive: true })
    fs.symlinkSync(target, path.join(place.root, '员工', '链接员工'))
    expect(detail(place, '链接员工')).not.toHaveProperty('交接')
  })
})

describe('体检后补的回归（员工）', () => {
  it('R17 员工自己的交接是链接时不读', async () => {
    const { detail } = await import('../../src/main/service')
    const place = tempPlace()
    const dir = writeEmployee(place.root, '演练员工', goodConfig())
    const target = tempPlace().root
    fs.writeFileSync(path.join(target, '外面的.md'), 'x')
    fs.symlinkSync(target, path.join(dir, '交接'))
    expect(detail(place, '演练员工')).not.toHaveProperty('交接')
  })
})

describe('资料里的协作设置', () => {
  function setup() {
    const place = tempPlace()
    const old = goodConfig({ 备注: { 未来字段: '保留' } })
    const dir = writeEmployee(place.root, '甲', old)
    acceptGuard(place, '甲')
    const file = path.join(dir, '员工.json')
    const read = () => fs.readFileSync(file, 'utf8')
    return { place, dir, file, read, old }
  }

  it('互-03、06 旧员工直读不写回，新员工同默认；只改协作，关能看再开不恢复能改', () => {
    const { place, file, read, old } = setup()
    const before = read()
    createFromTemplate(place, TEMPLATE, '乙')
    const initial = { 能看: true, 能改: false }
    for (const id of ['甲', '乙']) expect(detail(place, id).配置?.协作).toEqual(initial)
    expect(read()).toBe(before)
    fs.chmodSync(file, 0o640)
    setPeerAccess(place, '甲', '能改', true)
    expect(JSON.parse(read())).toEqual({ ...old, 协作: { 能看: true, 能改: true } })
    expect(fs.statSync(file).mode & 0o777).toBe(0o640)
    expect(checkGuard(place, '甲').状态).toBe('一致')
    expect(setPeerAccess(place, '甲', '能看', false)).toEqual({ 能看: false, 能改: false })
    expect(() => setPeerAccess(place, '甲', '能改', true)).toThrow(/能看/)
    expect(setPeerAccess(place, '甲', '能看', true)).toEqual(initial)
    expect(detail(place, '乙').配置?.协作).toEqual(initial)
  })

  it('互-06 拒绝非法编号、错误参数、未过目的改动和链接', () => {
    const { place, dir, file, read } = setup()
    const before = read()
    for (const id of ['../甲', '.clone-x', ['甲']]) expect(() => setPeerAccess(place, id, '能改', true)).toThrow(/编号/)
    expect(() => setPeerAccess(place, '甲', '主脑', true)).toThrow(/协作/)
    expect(() => setPeerAccess(place, '甲', '能改', 'true')).toThrow(/协作/)
    fs.writeFileSync(path.join(dir, '我是谁.md'), '外面改过了')
    expect(() => setPeerAccess(place, '甲', '能改', true)).toThrow(/过目|看一眼/)
    expect(checkGuard(place, '甲').状态).toBe('改过')
    fs.renameSync(file, file + '.old')
    fs.symlinkSync(file + '.old', file)
    expect(() => setPeerAccess(place, '甲', '能改', true)).toThrow()
    expect(read()).toBe(before)
  })

  it('互-06 保存途中外部改动不能一并通过过目', () => {
    const { place, dir, file, read } = setup()
    const before = read()
    const rename = fs.renameSync
    const fault = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      rename(from, to)
      if (to === file) fs.writeFileSync(path.join(dir, '我是谁.md'), '别处的新修改')
    })
    try {
      expect(() => setPeerAccess(place, '甲', '能改', true)).toThrow(/改过/)
    } finally { fault.mockRestore() }
    expect(read()).toBe(before)
    expect(checkGuard(place, '甲').状态).toBe('改过')
  })

  it.each(['员工.json', '确认过'])('P5 %s 改名失败仍保留原件和过目记录，可重试', (which) => {
    const { place, dir, file, read } = setup()
    const before = read()
    const names = fs.readdirSync(dir)
    const rename = fs.renameSync
    const fault = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (which === '员工.json' ? to === file : String(to).includes('/确认过/')) throw new Error('模拟写入失败')
      rename(from, to)
    })
    try {
      expect(() => setPeerAccess(place, '甲', '能改', true)).toThrow(/失败|写不进/)
    } finally { fault.mockRestore() }
    expect(read()).toBe(before)
    expect(checkGuard(place, '甲').状态).toBe('一致')
    expect(fs.readdirSync(dir)).toEqual(names)
    expect(fs.readdirSync(path.join(place.state, '确认过'))).toHaveLength(1)
    expect(setPeerAccess(place, '甲', '能改', true).能改).toBe(true)
  })
})
