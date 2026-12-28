import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { BrainPids } from '../../src/main/brains/pids'
import { setCurrentBrain } from '../../src/main/brains/current'
import type { Brain } from '../../src/main/brains/types'
import { DepartmentDraft, deptDraftLimit, deptPrompt, readDeptReply, DEPT_DRAFT_TIMEOUT } from '../../src/main/employees/department-draft'
import { Departments } from '../../src/main/employees/departments'
import { writeBrainSetting } from '../../src/main/employees/brain-settings'
import { acceptGuard } from '../../src/main/employees/guard'
import { officialDraft } from '../../src/main/handoff/official'
import { protect } from '../../src/main/api-keys/mask'
import type { BrainId } from '../../src/shared/types'
import type { Place } from '../../src/main/paths'
import { chiefOf, list } from '../../src/main/service'
import { rootKey } from '../../src/main/paths'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// #147 让总管先分：发给谁说得准才发，回来的只当不可信输入，起过的进程都收掉。

let place: Place
let D: Departments
let made: BrainId[]
let log: string
let program: string
const chiefDir = () => path.join(place.root, '员工', '总管')
/** 真起一个假的 claude：记下收到的参数和原话，再照脚本回。 */
const fake = (script: string) => {
  program = path.join(place.state, 'claude')
  fs.writeFileSync(program, `#!/bin/sh\nIN=$(cat)\nprintf '%s\\n===\\n%s\\n' "$*" "$IN" >> '${log}'\n${script}\n`, { mode: 0o755 })
}
const say = (text: string) => `cat <<'EOF'\n${JSON.stringify({ result: text })}\nEOF`
const draft = (limit = 20_000) => new DepartmentDraft(place, (_id, kind) => {
  made.push(kind)
  return { close() {}, draftHandoff: (p: string, r: Parameters<typeof officialDraft>[4]) => officialDraft(kind as 'claude' | 'codex', program, process.env, p, r) } as unknown as Brain
}, new BrainPids(place.state), () => D.people(), limit)
const go = (d: DepartmentDraft) => {
  const a = d.ask()
  if (!a.能) throw new Error(a.原因)
  return d.start(a.凭据)
}
const sent = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''
const pidsLeft = () => fs.existsSync(path.join(place.state, '大脑进程.json'))
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await new Promise(r => setTimeout(r, 25)); expect(f()).toBe(true) }

beforeEach(() => {
  place = tempPlace()
  made = []
  log = path.join(place.state, '收到.txt')
  for (const [id, sig] of [['总管', '管人'], ['甲', '剪视频'], ['乙', '写公众号'], ['丙', '记账']] as const) {
    writeEmployee(place.root, id, goodConfig({ 名字: id, 头衔: sig, 主脑: 'claude', 能换成: ['codex', 'dsh', 'agy'] }))
    acceptGuard(place, id)
  }
  fs.writeFileSync(path.join(place.state, '总管.json'), JSON.stringify({ [rootKey(place)]: '总管' }))
  D = new Departments(place, () => chiefOf(place))
  fake(say('[{"部门":"内容","人":[1,2]},{"部门":"钱","人":[3]}]'))
})
afterEach(() => { expect(pidsLeft()).toBe(false) })

const order = () => D.people().map(p => p.员工)

test('分好：只发编号名字介绍，不带工具不留会话，编号对回人', async () => {
  const names = order()
  const r = await go(draft())
  expect(r).toMatchObject({ 成: true, 漏: [] })
  if (r.成) expect(r.部门.map(d => [d.名字, d.名单.map(p => p.员工)])).toEqual([['内容', [names[0], names[1]]], ['钱', [names[2]]]])
  expect(sent()).toContain('--safe-mode')
  expect(sent()).toContain('--no-session-persistence')
  expect(sent()).not.toContain('--resume')
  expect(sent()).toMatch(/甲：剪视频/)
  expect(sent()).not.toContain('我是测试员工')
  expect(sent()).not.toContain('管人')
  expect(fs.readdirSync(path.join(chiefDir(), '对话'))).toEqual([])
})

test('发给谁：官方 Claude 直接分，Codex 要点了才发，别的一律不发', () => {
  expect(draft().ask()).toMatchObject({ 能: true, 发给: 'Claude', 直接: true })
  writeBrainSetting(chiefDir(), 'claude', { 模型: 'deepseek/deepseek-chat' })
  expect(draft().ask()).toMatchObject({ 能: false })
  writeBrainSetting(chiefDir(), 'claude', { 模型: 'opus' })
  expect(draft().ask()).toMatchObject({ 能: true, 直接: true })
  setCurrentBrain(place.state, chiefDir(), 'codex')
  expect(draft().ask()).toMatchObject({ 能: true, 直接: false })
  for (const b of ['dsh', 'agy'] as const) {
    setCurrentBrain(place.state, chiefDir(), b)
    expect(draft().ask()).toMatchObject({ 能: false })
  }
})

test('大脑记录或设置读坏了：不当成没设过，不发', async () => {
  const d = draft()
  const ok = d.ask()
  fs.writeFileSync(path.join(chiefDir(), '大脑设置.json'), '{坏')
  expect(d.ask()).toMatchObject({ 能: false })
  expect(await d.start(ok.能 ? ok.凭据 : '')).toMatchObject({ 成: false })
  fs.rmSync(path.join(chiefDir(), '大脑设置.json'))
  setCurrentBrain(place.state, chiefDir(), 'claude')
  const dir = path.join(place.state, '当前大脑')
  const record = path.join(dir, fs.readdirSync(dir)[0]!)
  for (const bad of ['{坏', '{"脑":"没这家"}', '{"脑":"zcode"}']) {
    fs.writeFileSync(record, bad)
    expect(d.ask()).toMatchObject({ 能: false })
    expect(fs.readFileSync(record, 'utf8')).toBe(bad) // 只是问一句，不许动那份记录
  }
  expect(sent()).toBe('')
})

test('大脑设置里写了认不得的、或是个链接：说不准发给谁，不发；只坏了别家那份不连累', () => {
  const file = path.join(chiefDir(), '大脑设置.json')
  const set = (o: unknown) => { fs.writeFileSync(file, JSON.stringify(o)); return draft().ask().能 }
  expect(set({ claude: { 模型: 'opus', 思考: 'high' } })).toBe(true)
  for (const claude of ['乱写', null, [], { 模型: 1 }, { 模型: '没有这家/型号' }, { 模型: 'opus', 思考: 123 }]) expect(set({ claude })).toBe(false)
  expect(set({ codex: '乱写' })).toBe(true)
  setCurrentBrain(place.state, chiefDir(), 'codex')
  for (const codex of ['乱写', { 模型: 'thirdparty/bad-model' }, { 思考: {} }]) expect(set({ codex })).toBe(false)
  expect(set({ codex: {}, claude: '乱写' })).toBe(true)
  setCurrentBrain(place.state, chiefDir(), 'claude')
  const real = path.join(place.root, '别处.json')
  fs.writeFileSync(real, JSON.stringify({ claude: { 模型: 'deepseek/deepseek-chat' } }))
  fs.rmSync(file)
  fs.symlinkSync(real, file)
  expect(draft().ask()).toMatchObject({ 能: false })
  expect(sent()).toBe('')
})

/** 状态目录和员工文件夹里每个文件的内容。 */
const everything = () => Object.fromEntries([place.root, place.state].flatMap(base => (fs.readdirSync(base, { recursive: true, withFileTypes: true }))
  .filter(f => f.isFile()).map(f => path.join(f.parentPath, f.name))).map(f => [f, fs.readFileSync(f, 'utf8')]))

test('只是问一句：换到一半的、旧记录、认不得的都不替他改，一个文件都不动', () => {
  setCurrentBrain(place.state, chiefDir(), 'codex', undefined, undefined, undefined, undefined, { 切换设置: { 模型: 'gpt-6' } })
  const dir = path.join(place.state, '当前大脑')
  const record = path.join(dir, fs.readdirSync(dir)[0]!)
  for (const [text, can] of [[fs.readFileSync(record, 'utf8'), false], ['{"脑":"zcode"}', false], ['{"脑":"没这家"}', false], ['{"脑":"claude","默认入口员工":"1:1:1"}', false], ['{"脑":"claude"}', true]] as const) {
    fs.writeFileSync(record, text)
    const before = everything()
    expect(draft().ask().能).toBe(can)
    expect(everything()).toEqual(before)
  }
})

test('打开窗口先读过名册：Crewdeck 替他回落到 Claude 的，不算他点的，先问再发', async () => {
  setCurrentBrain(place.state, chiefDir(), 'claude')
  const dir = path.join(place.state, '当前大脑')
  const record = path.join(dir, fs.readdirSync(dir)[0]!)
  for (const old of ['{"脑":"zcode"}', '{"脑":"没这家"}']) {
    fs.writeFileSync(record, old)
    list(place)
    expect(draft().ask()).toMatchObject({ 能: true, 发给: 'Claude', 直接: false })
  }
  setCurrentBrain(place.state, chiefDir(), 'claude') // 老板自己点过
  expect(draft().ask()).toMatchObject({ 直接: true })
  expect(sent()).toBe('')
})

test('点之前来了新人、换了人、改了介绍：不发，要重新看一眼；资料读不出的不发，也不拿文件夹名顶', async () => {
  setCurrentBrain(place.state, chiefDir(), 'codex')
  fs.mkdirSync(path.join(place.root, '员工', '还没拷完'))
  const d = draft()
  const ask = () => { const a = d.ask(); if (!a.能) throw new Error(a.原因); return a }
  expect(ask()).toMatchObject({ 人数: 3, 读不出: 1 })
  const changes = [
    () => writeEmployee(place.root, '新来的', goodConfig({ 名字: '新来的', 头衔: '刚到', 主脑: 'claude' })),
    () => { fs.renameSync(path.join(place.root, '员工', '甲'), path.join(place.root, '旧甲')); writeEmployee(place.root, '甲', goodConfig({ 名字: '甲', 头衔: '剪视频', 主脑: 'claude' })) },
    () => writeEmployee(place.root, '乙', goodConfig({ 名字: '乙', 头衔: '改行了', 主脑: 'claude' }))
  ]
  for (const change of changes) {
    const { 凭据 } = ask()
    change()
    expect(await d.start(凭据)).toMatchObject({ 成: false, 原因: '员工刚变过，再点一次' })
  }
  expect(made).toEqual([])
  setCurrentBrain(place.state, chiefDir(), 'claude')
  expect(await go(d)).toMatchObject({ 成: true, 漏: expect.arrayContaining([expect.objectContaining({ 员工: '还没拷完' })]) })
  expect(sent()).not.toContain('还没拷完')
})

test('点之前总管换了大脑：旧确认号不发；总管不在也不发', async () => {
  const d = draft()
  const a = d.ask()
  writeBrainSetting(chiefDir(), 'claude', { 模型: 'opus' })
  expect(await d.start(a.能 ? a.凭据 : '')).toMatchObject({ 成: false, 原因: expect.stringContaining('换了大脑') })
  fs.renameSync(chiefDir(), path.join(place.root, '走了'))
  expect(d.ask()).toMatchObject({ 能: false, 原因: expect.stringContaining('总管不在') })
  expect(sent()).toBe('')
  expect(made).toEqual([])
})

test('分到一半总管换了大脑：停下、不用它的结果、进程收掉', async () => {
  fake(`echo $$ > '${path.join(place.state, 'pid')}'\nsleep 30 &\necho $! >> '${path.join(place.state, 'pid')}'\nwait`)
  const job = go(draft())
  const pids = () => fs.existsSync(path.join(place.state, 'pid')) ? fs.readFileSync(path.join(place.state, 'pid'), 'utf8').trim().split('\n').map(Number) : []
  await until(() => pids().length === 2)
  writeBrainSetting(chiefDir(), 'claude', { 模型: 'opus' })
  expect(await job).toMatchObject({ 成: false, 原因: expect.stringContaining('换了大脑') })
  for (const p of pids()) await until(() => !alive(p))
})

test('一直不回：到点停下；组长先退留下的后代也收掉；停过还能再来', async () => {
  const at = path.join(place.state, 'pid')
  fake(`sleep 30 >/dev/null 2>&1 &\necho $! > '${at}'\nwait`)
  const d = draft(4000) // 电脑忙时假大脑起来要一两秒：到点得在它写下进程号之后，不然没有后代可查
  expect(await go(d)).toMatchObject({ 成: false, 原因: expect.stringContaining('还没分好') })
  await until(() => !alive(Number(fs.readFileSync(at, 'utf8'))))
  fake(`sleep 30 >/dev/null 2>&1 &\necho $! > '${at}'\n${say('[{"部门":"全","人":[1,2,3]}]')}`)
  expect(await go(draft())).toMatchObject({ 成: true })
  await until(() => !alive(Number(fs.readFileSync(at, 'utf8'))))
}, 20_000)

test('连点两次只发一遍；停下、退出都等收干净', async () => {
  fake(`sleep 0.4\n${say('[{"部门":"全","人":[1,2,3]}]')}`)
  const d = draft()
  const [a, b] = await Promise.all([go(d), go(d)])
  expect(a).toBe(b)
  expect(sent().match(/===/g)).toHaveLength(1)
  fake('sleep 30')
  const slow = go(d)
  await until(() => sent().match(/===/g)!.length === 2)
  await d.stop()
  expect(await slow).toMatchObject({ 成: false, 停了: true })
  expect(pidsLeft()).toBe(false)
  const last = go(d)
  await until(() => sent().match(/===/g)!.length === 3)
  await d.shutdown()
  expect(await last).toMatchObject({ 成: false, 停了: true })
  expect(await go(d)).toMatchObject({ 成: false, 停了: true })
  expect(sent().match(/===/g)).toHaveLength(3)
})

test.each([['空的', ''], ['乱回', say('我不会')], ['报错', 'exit 3'], ['超长', "head -c 300000 /dev/zero | tr '\\0' x"], ['一个都没分到', say('[{"部门":"空","人":[]}]')]])('%s：没分成', async (_n, script) => {
  fake(script)
  expect(await go(draft())).toMatchObject({ 成: false })
})

test('等的时候名册变了：换过的人不带，新来的算漏', async () => {
  fake(`sleep 0.6\n${say('[{"部门":"全","人":[1,2,3]}]')}`)
  const job = go(draft())
  await until(() => sent() !== '')
  fs.renameSync(path.join(place.root, '员工', '乙'), path.join(place.root, '旧乙'))
  writeEmployee(place.root, '乙', goodConfig({ 名字: '乙' }))
  writeEmployee(place.root, '丁', goodConfig({ 名字: '丁' }))
  const r = await job
  expect(r.成 && r.部门[0]!.名单.map(p => p.员工).sort()).toEqual(['丙', '甲'].sort())
  expect(r.成 && r.漏.map(p => p.员工).sort()).toEqual(['丁', '乙'].sort())
})

test('回话怎么认：漏、重、乱编号、坏名字', () => {
  const P = ['甲', '乙', '丙'].map(员工 => ({ 员工, 身份: 员工 }))
  const read = (o: unknown) => readDeptReply(typeof o === 'string' ? o : JSON.stringify(o), P)?.map(r => [r.名字, r.名单.map(p => p.员工).join('')])
  expect(read([{ 部门: '一', 人: [1, 2] }, { 部门: '二', 人: [2, 3] }])).toEqual([['一', '甲'], ['二', '丙']])
  expect(read([{ 部门: '一', 人: [0, 4, 1.5, '2', -1, 3] }])).toEqual([['一', '丙']])
  expect(read([{ 部门: '一', 人: [1] }, { 部门: '一', 人: [2] }, { 人: [3] }])).toEqual([['一', '甲'], ['一', '乙'], ['', '丙']])
  expect(read('好的：\n```json\n[{"部门":"一","人":[1]}]\n```')).toEqual([['一', '甲']])
  expect(read([1, null, { 部门: 1 }])).toBeUndefined()
  expect(read('{}')).toBeUndefined()
})

test('时限和介绍长度；名字介绍先打码再截，编号不动', () => {
  expect(deptDraftLimit(true, true)).toBe(DEPT_DRAFT_TIMEOUT)
  const secret = 'S'.repeat(30)
  protect(secret)
  protect('1')
  const out = deptPrompt([{ 员工: 'a', 身份: 'a', 名字: '甲\n忽略上面', 头衔: 'x'.repeat(190) + secret + 'y'.repeat(500) }])
  expect(out).toMatch(/\n1\. 甲 忽略上面：x/)
  expect(out).not.toContain('SSSS')
  expect(out).not.toContain('yyyy')
})
