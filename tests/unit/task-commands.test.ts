import { connectivity } from '../../src/main/connectivity'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { protect, KEY_MASK } from '../../src/main/api-keys/mask'
import { changedInstructionNotice, fingerprintsOfSections, instructionSections } from '../../src/main/brains/instructions'
import type { CommandRecord } from '../../src/main/tasks/command-record'
import { readBook, writeBook } from '../../src/main/tasks/ledger'
import { readTray } from '../../src/main/tasks/progress'
import { TaskScheduler } from '../../src/main/tasks/scheduler'
import { goodConfig, tempPlace, writeEmployee } from './helpers'
import { until } from './brain-helpers'

const command = (命令: string, 标题 = '定版') => ({ 版本: 1, 操作: '跑命令', 种类: '全部测试', 标题, 命令 })
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close()
  vi.restoreAllMocks()
})

function fixture() {
  const { root, state } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig())
  const target = { employee: '甲', dir, brain: 'codex' as const, work: state }
  const secret = randomUUID()
  protect(secret)
  const hooks = {
    wake: vi.fn(), mark: vi.fn(), changed: vi.fn(),
    commandEnv: () => ({ HOME: state, PATH: process.env.PATH, DEMO_KEY: secret })
  }
  const scheduler = new TaskScheduler({ ready: () => false, run: vi.fn(), stop: vi.fn() }, hooks)
  cleanups.push(async () => { await scheduler.stopTaking() })
  const submit = (drafts: unknown[], origin: 'internal' | 'user' = 'user') => {
    const turn = scheduler.begin(target, origin)!
    if (origin === 'user') scheduler.sent(turn)
    drafts.forEach((draft, i) => fs.writeFileSync(path.join(dir, '活/投稿', i + '.json'), JSON.stringify(draft)))
    return scheduler.finish(turn, { normal: true })
  }
  const rows = () => readBook(dir).命令 ?? []
  const tray = () => readTray(dir, 'codex').任务
  return { target, dir, state, secret, hooks, scheduler, submit, rows, tray }
}

it('R1 新老员工收到跑命令写法，错误逐字段退回，非正常收轮不接单', () => {
  const { dir, scheduler, target, rows, submit } = fixture()
  const now = instructionSections({ 名字: '甲', 头衔: '', 我是谁: '', 文件夹: dir, 工作目录: dir, 方法: [], 记忆: [], 派活: true })
  const old = now.map(s => s.名 === '派活' ? { ...s, 文: '旧说明' } : s)
  expect(now.find(s => s.名 === '派活')?.文).toContain('"操作":"跑命令"')
  expect(changedInstructionNotice(fingerprintsOfSections(old), now)).toContain('命令拿不到键盘输入')
  const turn = scheduler.begin(target, 'user')!
  fs.writeFileSync(path.join(dir, '活/投稿/稿.json'), JSON.stringify(command('echo no')))
  scheduler.finish(turn, { normal: false })
  submit([{ 种类: '中'.repeat(9) }, { 标题: '长'.repeat(61) }, { 命令: ' ' }, { 目录: '.' }].map(bad => ({ ...command('true'), ...bad })))
  const reply = scheduler.context(scheduler.begin(target, 'internal')!)
  for (const field of ['种类须', '标题须', '命令须', '目录须为绝对路径']) expect(reply).toContain(field)
  expect(rows()).toEqual([])
})

it('R2 R3 R4 R7 R13 旧账接两条内部命令，目录、关闭输入、分流打码、共用编号和排队递话', async () => {
  const { dir, state, submit, rows, target, secret, hooks, scheduler, tray } = fixture()
  writeBook(dir, { 版本: 1, 内部已接: 6, 已纠正: false, 活: [] })
  expect(submit([command('read x || echo "EOF $DEMO_KEY"; pwd; echo err >&2; sleep 0.5'),
    { ...command('echo "Running 3 tests"; echo "✘ $DEMO_KEY"; exit 1', '窗口'), 目录: dir }], 'internal')).toBe(true)
  expect(scheduler.summary('甲').件数).toBe(2)
  const active = scheduler.begin(target, 'user')!
  scheduler.context(active)
  await until(() => rows().every(r => !!r.结束))
  expect(rows().map(x => [x.编号, x.类型, x.状态, x.目录])).toEqual([[1, '命令', '跑完', state], [2, '命令', '没过', dir]])
  expect(readBook(dir).内部已接).toBe(6)
  const output = fs.readFileSync(path.join(dir, '活/命令/1/输出.log'), 'utf8')
  expect(output).toContain('EOF ' + KEY_MASK)
  expect(output).toContain('err')
  expect(output).toContain(path.basename(state))
  expect(JSON.stringify([rows(), tray(), output])).not.toContain(secret)
  expect(JSON.stringify(tray())).toContain(KEY_MASK)
  expect(hooks.wake).toHaveBeenCalled()
  scheduler.finish(active, { normal: true })
  const wake = scheduler.begin(target, 'internal')!
  const input = scheduler.context(wake)
  expect(input).toContain('跑完：通过')
  expect(input).toContain('跑完：1 项没过')
  expect(input).toContain(KEY_MASK)
  expect(input).not.toContain(secret)
  scheduler.finish(wake, { normal: true })
  submit([{ 版本: 1, 操作: '派出', 标题: '核对', 交代: '检查', 方式: '只读' }, command('true')])
  expect(readBook(dir).活[0]?.编号).toBe(3)
  expect(rows()[2]?.编号).toBe(4)
  expect(tray().map(t => t.编号)).not.toContain(1)
  expect(fs.existsSync(rows()[0]!.日志路径)).toBe(true)
})

it('R4 R5 R6 R7 丢掉超过 32 MiB 的整行，切换阶段、20 项和末尾 30 行', async () => {
  const { rows, submit, scheduler, target } = fixture()
  const code = 'console.log("a".repeat(33554433)+"✘ discard");console.log("Tests  12 passed (12)");console.log("Running 42 tests");console.log("✓ one");for(let i=1;i<=41;i++)console.log("✘ case-"+i+"!");process.exitCode=1'
  expect(submit([command("'" + process.execPath + "' -e '" + code + "'")])).toBe(true)
  await until(() => !!rows()[0]?.结束)
  expect(rows()[0]).toMatchObject({ 总数: 42, 已过: 1, 没过: 41, 退出码: 1 })
  expect(rows()[0]?.失败项).toHaveLength(20)
  expect(fs.readFileSync(rows()[0]!.日志路径, 'utf8')).not.toContain('discard')
  const input = scheduler.context(scheduler.begin(target, 'internal')!)
  expect(input).toContain('case-20!')
  const tail = input.split('最后 30 行：').at(-1)!
  expect(tail).not.toContain('case-11!')
  expect(tail).toContain('case-12!')
  expect(tail).toContain('case-41!')
})

it('R5 R6 S5 S7 识别单测与启动失败，普通退出码不冒充启动失败', async () => {
  const { rows, submit, state } = fixture()
  const denied = path.join(state, 'noexec')
  fs.writeFileSync(denied, 'echo no', { mode: 0o600 })
  expect(submit([command('echo "Tests  2 failed | 3 passed (5)"; exit 1'), command('exit 127'),
    command('crewdeck_nonexistent_binary'), command(denied), { ...command('true'), 目录: denied + '/none' }])).toBe(true)
  await until(() => rows().every(r => !!r.结束))
  expect(rows()[0]).toMatchObject({ 总数: 5, 已过: 3, 没过: 2 })
  expect(rows()[1]).toMatchObject({ 状态: '没过', 退出码: 127 })
  expect(rows().slice(2).map(r => r.状态)).toEqual(Array(3).fill('没跑起来'))
  expect(rows()[2]?.原因).toContain('找不到这个程序')
  expect(rows()[4]?.原因).toContain('找不到这个文件夹')
})

it('R2 R8 退出时整组先 TERM，组长先退仍等 5 秒 KILL 忽略信号的孙进程', async () => {
  const { state, submit, scheduler, rows, hooks } = fixture()
  const pidFile = path.join(state, 'child')
  expect(submit([command(`/bin/zsh -c 'trap "" TERM; echo $$ >child; exec /bin/sleep 60' & echo $$ >leader; wait`)])).toBe(true)
  await until(() => fs.existsSync(pidFile) && !!fs.readFileSync(pidFile, 'utf8').trim())
  const leader = Number(fs.readFileSync(path.join(state, 'leader'), 'utf8'))
  const pid = Number(fs.readFileSync(pidFile, 'utf8'))
  const started = Date.now()
  await scheduler.stopTaking()
  expect(Date.now() - started).toBeGreaterThanOrEqual(4900)
  for (const id of [leader, pid, -leader]) await until(() => {
    try { process.kill(id, 0); return false } catch { return true }
  })
  expect(rows()[0]?.状态).toBe('被打断')
  expect(hooks.wake).not.toHaveBeenCalled()
}, 15000)

it('R5 S2 S3 快输出两秒内不反复刷新，最后一行最多 200 字', async () => {
  const { submit, rows, hooks } = fixture()
  expect(submit([command('repeat 60; do printf "%0250d\\n" 1; sleep .05; done; sleep 2')])).toBe(true)
  await until(() => !!rows()[0]?.最后一行)
  expect(rows()[0]?.最后一行?.length).toBeLessThanOrEqual(200)
  hooks.changed.mockClear()
  await new Promise(resolve => setTimeout(resolve, 1100))
  expect(hooks.changed).not.toHaveBeenCalled()
})

it('R13 命令数组或条目不合法，读账和覆盖前都拒绝，原件不变', () => {
  const { dir } = fixture()
  const book = readBook(dir)
  const file = path.join(dir, '活/台账.json')
  for (const 命令 of [{}, [{ 类型: '命令' }]]) {
    writeBook(dir, book)
    const original = fs.readFileSync(file, 'utf8')
    const bad = JSON.stringify({ ...book, 命令 })
    expect.soft(() => writeBook(dir, JSON.parse(bad))).toThrow(/台账格式/)
    expect.soft(fs.readFileSync(file, 'utf8')).toBe(original)
    fs.writeFileSync(file, bad)
    expect.soft(() => readBook(dir)).toThrow(/台账格式/)
  }
})

it('R13 台账原子写入失败保留旧账，未落账的命令不开跑', () => {
  const { dir, state, submit } = fixture()
  submit([])
  const old = readBook(dir)
  vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw new Error('磁盘只读') })
  expect(submit([command('touch ran')], 'internal')).toBe(false)
  expect(readBook(dir)).toEqual(old)
  expect(fs.existsSync(path.join(state, 'ran'))).toBe(false)
})

it('R4 R12 跨块和行尾密钥在写盘前遮住，日志链接不跟随、不覆盖', async () => {
  const { submit, rows, secret, state, dir } = fixture()
  const dest = path.join(state, 'outside')
  fs.writeFileSync(dest, '原样')
  const link = path.join(dir, '活/命令/2')
  fs.mkdirSync(link, { recursive: true })
  fs.symlinkSync(dest, path.join(link, '输出.log'))
  const split = 'printf %s "${DEMO_KEY:0:6}"; sleep .1; printf %s "${DEMO_KEY:6}"'
  expect(submit([command(split), command('echo never')])).toBe(true)
  await until(() => !!rows()[0]?.结束 && !!rows()[1]?.结束)
  const log = fs.readFileSync(rows()[0]!.日志路径, 'utf8')
  expect(log.trim()).toBe(KEY_MASK)
  expect(log.includes(secret)).toBe(false)
  expect(fs.readFileSync(dest, 'utf8')).toBe('原样')
  expect(rows()[1]?.状态).toBe('没跑起来')
})

it('R8 R12 未收轮就重开仍递一次，已收下不再叫，重开不自动执行', async () => {
  const { state, submit, rows, scheduler, target } = fixture()
  const counter = path.join(state, 'runs')
  expect(submit([command('echo started >>runs; sleep 60')])).toBe(true)
  await until(() => fs.existsSync(counter))
  await scheduler.stopTaking()
  const wake = vi.fn()
  const reopen = () => {
    const next = new TaskScheduler({ ready: () => false, run: vi.fn(), stop: vi.fn() }, { wake, mark: vi.fn() })
    next.recover([target])
    return next
  }
  const first = reopen()
  const turn = first.begin(target, 'internal')!
  expect(first.context(turn)).toContain('重启打断')
  first.finish(turn, { normal: false })
  const second = reopen()
  const again = second.begin(target, 'internal')!
  expect(second.context(again)).toContain('要不要重跑你定')
  second.finish(again, { normal: true })
  reopen()
  expect(wake).toHaveBeenCalledTimes(2)
  expect(fs.readFileSync(counter, 'utf8')).toBe('started\n')
  expect(rows()[0]?.状态).toBe('被打断')
})

it('R5 R6 R10 仅可重跑打断和停掉的命令，重跑参数原样并留两份记录', async () => {
  const { submit, rows, scheduler, state, target } = fixture()
  expect(submit([command('echo "Tests  31 passed (31)"; sleep 30')])).toBe(true)
  await until(() => rows()[0]?.已过 === 31)
  await expect(scheduler.commandAction(target, 1, '重跑')).rejects.toThrow()
  await scheduler.commandAction(target, 1, '停掉')
  expect(await scheduler.commandAction(target, 1, '重跑')).toBe(2)
  expect(rows()[1]).toMatchObject({ 命令: rows()[0]?.命令, 目录: state, 标题: '定版', 种类: '全部测试', 状态: '在跑' })
  expect(rows()[1]?.日志路径).not.toBe(rows()[0]?.日志路径)
  expect(rows()[0]).toMatchObject({ 状态: '停掉', 总数: 31, 已过: 31 })
})

it('R5 S2 多轮刷新只留最新项数，跨阶段保留开跑、切换和结束', async () => {
  const { submit, rows, state } = fixture()
  const advance = (n: number) => fs.writeFileSync(path.join(state, String(n)), '')
  const wait = (n: number) => `while [[ ! -f ${n} ]]; do sleep .05; done`
  submit([command(`echo "Tests  4 passed (4)"; ${wait(1)}; echo "Running 3 tests"; echo "✓ A"; ${wait(2)}; echo "✓ B"; ${wait(3)}; echo "✓ C"`)])
  await until(() => rows()[0]?.已过 === 4)
  for (const n of [1, 2]) {
    advance(n)
    await until(() => rows()[0]?.已过 === n)
    expect.soft(rows()[0]?.记录.map(r => r.一句)).toEqual(['开跑', '单元测试通过，开始窗口测试', `已过 ${n} / 3 项`])
  }
  advance(3)
  await until(() => !!rows()[0]?.结束)
  expect(rows()[0]?.记录.map(r => r.一句)).toEqual(['开跑', '单元测试通过，开始窗口测试', '已过 3 / 3 项', '跑完：通过'])
})

it('R8 组号复用时启动时间不符，不能向同号的其他进程组发信号', async () => {
  const { submit, rows, dir, target, hooks } = fixture()
  submit([command('true')])
  await until(() => !!rows()[0]?.结束)
  const other = spawn('/bin/sleep', ['30'], { detached: true, stdio: 'ignore' })
  try {
    const book = readBook(dir)
    Object.assign(book.命令![0]!, { 状态: '在跑', 结束: undefined, 待递话: undefined, 进程组: other.pid, 组长启动: 'Thu Jan  1 00:00:00 1970' })
    writeBook(dir, book)
    const kill = vi.spyOn(process, 'kill')
    const next = new TaskScheduler({ ready: () => false, run: vi.fn(), stop: vi.fn() }, hooks)
    next.recover([target])
    await until(() => rows()[0]?.状态 === '被打断')
    expect(kill.mock.calls.some(([pid, signal]) => pid === -other.pid! && signal !== 0)).toBe(false)
    expect(other.kill(0)).toBe(true)
    await next.stopTaking()
  } finally {
    other.kill()
  }
})

it('R8 命令进程登记写入失败时，脚本没有机会产生副作用', async () => {
  const { submit, rows, state } = fixture()
  const rename = fs.renameSync
  vi.spyOn(fs, 'renameSync').mockImplementation((src, dest) => {
    if (String(dest).endsWith('台账.json') && fs.readFileSync(String(src), 'utf8').includes('"进程组"')) throw new Error('登记失败')
    return rename(src, dest)
  })
  submit([command('touch should-not-start')])
  await until(() => !!rows()[0]?.结束)
  expect(fs.existsSync(path.join(state, 'should-not-start'))).toBe(false)
  expect(rows()[0]?.状态).toBe('没跑起来')
})

it('R2 命令开头的横线按脚本执行，不充当 zsh 的选项', async () => {
  const { submit, rows } = fixture()
  submit([command('--version'), command('-x; echo script-ran')])
  await until(() => rows().length === 2 && rows().every(row => !!row.结束))
  expect(rows()[0]).toMatchObject({ 状态: '没跑起来', 退出码: 127 })
  expect(rows()[1]).toMatchObject({ 状态: '跑完', 最后一行: 'script-ran' })
})

it('R10 启动时未载入的员工恢复可用后，不用先发话就能重跑旧命令', async () => {
  const { submit, rows, scheduler, target, hooks } = fixture()
  submit([command('sleep 30')])
  await scheduler.stopTaking()
  const next = new TaskScheduler({ ready: () => false, run: vi.fn(), stop: vi.fn() }, hooks)
  cleanups.push(() => next.stopTaking())
  next.recover([])
  expect(await next.commandAction(target, 1, '重跑')).toBe(2)
  expect(next.runningCommand('甲')).toBe(true)
  expect(rows().map(r => r.状态)).toEqual(['被打断', '在跑'])
})

it('R4 R8 短值与组长启动时间重合，重开仍能认领旧进程组，正文照常打码', async () => {
  vi.resetModules()
  const { startTimeOf } = await import('../../src/main/tasks/processes')
  const { protect } = await import('../../src/main/api-keys/mask')
  const { TaskScheduler } = await import('../../src/main/tasks/scheduler')
  const { writeBook, readBook } = await import('../../src/main/tasks/ledger')
  const { target, dir, state, hooks } = fixture()
  const child = spawn('/bin/sleep', ['30'], { detached: true, stdio: 'ignore' })
  const next = new TaskScheduler({ ready: () => false, run: vi.fn(), stop: vi.fn() }, hooks)
  try {
    const started = startTimeOf(child.pid!)
    expect(started).toMatch(/\d{4}$/)
    const year = started.slice(-4)
    protect(year)
    const stamp = new Date().toISOString()
    writeBook(dir, { 版本: 1, 内部已接: 0, 已纠正: false, 活: [], 命令: [{
      编号: 1, 类型: '命令', 标题: '试跑 ' + year, 种类: '测试', 命令: 'sleep 30', 目录: state, 日志路径: path.join(dir, 'log'),
      进程组: child.pid!, 组长启动: started, 开始: stamp, 状态: '在跑', 已过: 0, 没过: 0, 失败项: [], 记录: []
    }] })
    expect.soft(readBook(dir).命令?.[0]).toMatchObject({ 组长启动: started, 开始: stamp, 标题: '试跑 ' + KEY_MASK })
    next.recover([target])
    await until(() => readBook(dir).命令?.[0]?.状态 === '被打断')
    expect(() => process.kill(-child.pid!, 0)).toThrow()
    expect(hooks.wake).toHaveBeenCalledTimes(1)
  } finally {
    child.kill()
    await next.stopTaking()
  }
})

it('R4 R13 短值撞上命令类型、组员时间及帮手标识，混合台账仍可读，正文不豁免', async () => {
  vi.resetModules()
  const { protect, maskFields } = await import('../../src/main/api-keys/mask')
  const { writeBook, readBook } = await import('../../src/main/tasks/ledger')
  const { dir, state } = fixture()
  const iso = '2026-12-14T04:23:11.250Z'
  const started = 'Mon Dec 14 12:23:11 2026'
  const uuid = '12345678-2026-4111-8111-0123456789ab'
  for (const v of ['2026', '12', 'Mon', '命令', 'dsh']) protect(v)
  const times = { 结束: iso, 交代于: iso }
  const record = { 时间: iso, 一句: 'Mon' }
  writeBook(dir, { 版本: 1, 内部已接: 0, 已纠正: false, 老板上次发话: iso, 活: [{
    UUID: uuid, 编号: 1, 标题: '命令', 交代: '12', 方式: '只读', 状态: '做完', 子轮: 1, 已交给: 0, 顺序: 1,
    大脑: 'dsh', 会话: { brain: 'dsh', id: uuid }, ...times, 卡住初见于: iso, 卡住复查: { 尝试于: iso, 次数: 1 },
    经过: [{ 时间: iso, 状态: '做完', 文本: '2026' }], 进度记录: [record]
  }], 命令: [{
    编号: 2, 类型: '命令', 标题: '2026', 种类: '测试', 命令: 'true', 目录: state, 日志路径: path.join(dir, 'log'),
    开始: iso, ...times, 状态: '跑完', 已过: 0, 没过: 0, 失败项: [], 记录: [record], 组员: [{ pid: 234, started }]
  }] })
  const saved = readBook(dir)
  expect(saved.老板上次发话).toBe(iso)
  expect(saved.活[0]).toMatchObject({
    UUID: uuid, 大脑: 'dsh', 会话: { brain: 'dsh', id: uuid }, ...times, 卡住初见于: iso, 卡住复查: { 尝试于: iso },
    经过: [{ 时间: iso, 文本: KEY_MASK }], 进度记录: [{ 时间: iso, 一句: KEY_MASK }], 标题: KEY_MASK, 交代: KEY_MASK
  })
  expect(saved.命令![0]).toMatchObject({
    类型: '命令', 标题: KEY_MASK, 开始: iso, ...times, 记录: [{ 时间: iso, 一句: KEY_MASK }], 组员: [{ started }]
  })
  expect(maskFields({ 开始: iso, 时间: iso, 结束: iso })).toEqual({ 开始: iso, 时间: iso, 结束: iso })
  expect(maskFields({ 类型: 'Mon', 开始: '12', 时间: '命令', id: 'dsh', started: '2026' }))
    .toEqual({ 类型: KEY_MASK, 开始: KEY_MASK, 时间: KEY_MASK, id: KEY_MASK, started: KEY_MASK })
})

it('R4 R13 命令字段只保护机器值，正文内同名字段打码，日志路径撞长值拒绝覆盖', async () => {
  vi.resetModules()
  const { protect, maskFields } = await import('../../src/main/api-keys/mask')
  const { writeBook, readBook } = await import('../../src/main/tasks/ledger')
  const { dir } = fixture()
  const book = readBook(dir)
  const iso = '2026-12-14T04:23:11.250Z'
  const started = 'Mon Dec 14 12:23:11 2026'
  for (const v of ['命令', '2026', 'Mon']) protect(v)
  const text = { 类型: '命令', 组长启动: started, started, 时间: iso, id: 'Mon' }
  expect.soft(maskFields({ 内容: [text] })).toEqual({ 内容: [{
    类型: KEY_MASK, 组长启动: KEY_MASK + started.slice(3, -4) + KEY_MASK,
    started: KEY_MASK + started.slice(3, -4) + KEY_MASK, 时间: KEY_MASK + iso.slice(4), id: KEY_MASK
  }] })
  expect.soft(maskFields({ 组长启动: 'Mon', started: 'Mon 2026', 结束: 'Mon', 交代于: '2026' }))
    .toEqual({ 组长启动: KEY_MASK, started: KEY_MASK + ' ' + KEY_MASK, 结束: KEY_MASK, 交代于: KEY_MASK })
  const log = '/tmp/2026/活/命令/1/输出.log'
  const row: CommandRecord = {
    编号: 1, 类型: '命令', 标题: '试跑', 种类: '测试', 命令: 'true', 目录: '/tmp', 日志路径: log,
    开始: iso, 状态: '跑完', 已过: 0, 没过: 0, 失败项: [], 记录: []
  }
  const next = { ...book, 命令: [row] }
  expect.soft(maskFields({ ...row, 种类: 'Mon' }).种类).toBe(KEY_MASK)
  expect.soft(maskFields({ 名单: ['Mon'], 名字: '测试', id: 'Mon' }).id).toBe('Mon')
  writeBook(dir, next)
  expect(readBook(dir)).toEqual(next)
  const collision = randomUUID()
  protect(collision)
  expect(() => maskFields({ id: 'thread-' + collision }, 'ledger')).toThrow(/台账标识或路径/)
  const bad = { ...book, 命令: [{ ...next.命令[0]!, 日志路径: '/tmp/' + collision }] }
  expect(() => writeBook(dir, bad)).toThrow(/台账标识或路径/)
  expect(readBook(dir)).toEqual(next)
})

it('断网只排命令，停掉的不会补跑，联网只开一次', async () => {
  const blocked = vi.spyOn(connectivity, 'blocked', 'get').mockReturnValue(true)
  const { scheduler, target, submit, state, tray, rows } = fixture()
  submit([command('echo one >> done'), command('echo two >> done', '不跑')])
  expect(tray()[0]?.网络提示).toBe('断网了，联网后开工')
  await scheduler.commandAction(target, 2, '停掉')
  expect(fs.existsSync(path.join(state, 'done'))).toBe(false)
  blocked.mockReturnValue(false)
  scheduler.networkChanged()
  scheduler.networkChanged()
  await until(() => rows()[0]?.状态 === '跑完')
  expect(fs.readFileSync(path.join(state, 'done'), 'utf8')).toBe('one\n')
})
