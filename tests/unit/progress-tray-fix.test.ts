import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TaskScheduler, TaskTarget } from '../../src/main/tasks/scheduler'
import { until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

const modules = import.meta.glob<typeof import('../../src/main/tasks/progress')>('../../src/main/tasks/progress.ts')
const load = () => modules['../../src/main/tasks/progress.ts']?.()

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 6, 10, minutes, 0)).toISOString()

function task(n: number, over: Record<string, unknown> = {}) {
  return {
    编号: n, UUID: uuid(n), 标题: `第 ${n} 件`, 交代: '做这件事', 方式: '会改',
    状态: '在做', 子轮: 1, 已交给: 0, 顺序: n, ...over
  }
}

function writeBook(dir: string, tasks: unknown[], extra: Record<string, unknown> = {}) {
  fs.mkdirSync(path.join(dir, '活'), { recursive: true })
  fs.writeFileSync(path.join(dir, '活', '台账.json'), JSON.stringify({
    版本: 1, 内部已接: 0, 已纠正: false, ...extra, 活: tasks
  }, null, 2) + '\n')
}

function writeLog(dir: string, n: number, entries: Array<Record<string, unknown>>) {
  const d = path.join(dir, '活', uuid(n), '对话')
  fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(d, '0001.jsonl'), entries.map((e, i) => JSON.stringify({
    序号: i + 1, 时间: at(i * 5), 类: '员工', 内容: '', ...e
  })).join('\n') + '\n')
}

async function trayOf(dir: string, own: 'claude' | 'codex' | 'dsh' | 'agy' = 'claude', work?: string) {
  const module = await load()
  return module?.readTray(dir, own, work)
}

const html = (file: string, title = '验收页') => fs.writeFileSync(file, `<html><head><title>${title}</title></head><body>${title}</body></html>`)

it('做完那行写结案结果第一句，不写做完前最后一条进度', async () => {
  const { root } = tempPlace()
  const work = tempPlace().root
  const dir = writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
  const page = path.join(work, '验收页.html')
  html(page)
  writeBook(dir, [
    task(1, {
      状态: '做完', 结束: at(9), 内容: `结果一句话\n验收页：${page}`,
      经过: [{ 时间: at(6), 状态: '排队' }, { 时间: at(7), 状态: '在做' }, { 时间: at(9), 状态: '做完', 文本: `验收页：${page}` }]
    })
  ])
  writeLog(dir, 1, [{ 类: '员工', 内容: '进度：等 6.2 sol 审代码' }])
  const tray = await trayOf(dir, 'claude', work)
  expect(tray?.任务[0]?.进度).toBe('结果一句话')
  expect(tray?.任务[0]?.验收页).toBe(page)
})

it('结案里新旧验收页都有时，打开最新的那个', async () => {
  const { root } = tempPlace()
  const work = tempPlace().root
  const dir = writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
  const fresh = path.join(work, 'new.html')
  const old = path.join(work, 'old.html')
  html(fresh, '新版')
  html(old, '上一版，仅供对照')
  writeBook(dir, [
    task(1, { 状态: '做完', 结束: at(9), 内容: `验收页：[新版](<${fresh}>)；上一版验收页（仅供对照）：[旧版](<${old}>)` }),
    task(2, { 状态: '做完', 结束: at(9), 内容: `上一版验收页：[旧版](<${old}>)；验收页：[新版](<${fresh}>)` })
  ])
  const tray = await trayOf(dir, 'claude', work)
  const by = (n: number) => tray?.任务.find((t: { 编号: number }) => t.编号 === n)!
  expect(by(1)!.验收页).toBe(fresh)
  expect(by(2)!.验收页).toBe(fresh)
})

it('帮手只写「交付物」的相对链接时，按这件活的目录找到并出按钮', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
  const taskDir = tempPlace().root
  fs.mkdirSync(path.join(taskDir, 'reports'), { recursive: true })
  const fresh = path.join(taskDir, 'reports', 'new.html')
  html(fresh)
  writeBook(dir, [
    task(1, { 状态: '做完', 结束: at(9), 内容: '交付物：[成品](reports/new.html)', 目录: taskDir })
  ])
  const tray = await trayOf(dir, 'claude', tempPlace().root)
  expect(tray?.任务[0]?.验收页).toBe(fresh)
})

it('交付物混着旧预览的绝对路径时，按钮指向新成品', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
  const taskDir = tempPlace().root
  fs.mkdirSync(path.join(taskDir, 'reports'), { recursive: true })
  const fresh = path.join(taskDir, 'reports', 'new.html')
  const old = path.join(taskDir, 'old-preview.html')
  html(fresh)
  html(old, '旧预览')
  writeBook(dir, [
    task(1, { 状态: '做完', 结束: at(9), 内容: `交付物：[成品](reports/new.html)；旧预览：${old}`, 目录: taskDir })
  ])
  const tray = await trayOf(dir, 'claude', tempPlace().root)
  expect(tray?.任务[0]?.验收页).toBe(fresh)
})

it('回归：旧预览在前、新验收页在后取新；交付物两个绝对路径仍不猜；没标验收的 HTML 不出按钮', async () => {
  const { root } = tempPlace()
  const work = tempPlace().root
  const dir = writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
  const fresh = path.join(work, 'new.html')
  const old = path.join(work, 'old.html')
  const another = path.join(work, 'another.html')
  html(fresh, '新版')
  html(old, '旧预览')
  html(another, '另一个')
  writeBook(dir, [
    task(1, { 状态: '做完', 结束: at(9), 内容: `验收页：旧预览 [旧](<${old}>) 新验收页 [新](<${fresh}>)` }),
    task(2, { 状态: '做完', 结束: at(9), 内容: `交付物：${fresh} 和 ${another}` }),
    task(3, { 状态: '做完', 结束: at(9), 内容: `供参考的普通预览：${another}（验收另发）` })
  ])
  const tray = await trayOf(dir, 'claude', work)
  const by = (n: number) => tray?.任务.find((t: { 编号: number }) => t.编号 === n)!
  expect(by(1)!.验收页).toBe(fresh)
  expect(by(2)!.验收页).toBeUndefined()
  expect(by(3)!.验收页).toBeUndefined()
})

it('结案里明写的「结果」和「验收页」：托盘直接用，不再翻正文', async () => {
  const { root } = tempPlace()
  const work = tempPlace().root
  const dir = writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
  const fresh = path.join(work, 'new.html')
  const old = path.join(work, 'old.html')
  const missing = path.join(work, 'gone.html')
  html(fresh, '新版')
  html(old, '旧版')
  writeBook(dir, [
    // 正文第一句和链接都指向旧的，结案字段说新的：以结案字段为准
    task(1, { 状态: '做完', 结束: at(9), 内容: `正文里那句旧结果\n验收页：${old}`, 结果: '一句话结果', 验收页: fresh }),
    // 只写了验收页、没写结果：结果退回正文第一句，按钮仍用结案字段
    task(2, { 状态: '做完', 结束: at(9), 内容: `正文里的结果\n验收页：${old}`, 验收页: fresh }),
    // 结案字段里的文件不在：不出按钮，也不退回正文（免得打开旧版）
    task(3, { 状态: '做完', 结束: at(9), 内容: `结果还在正文\n验收页：${old}`, 结果: '一句话结果', 验收页: missing }),
    // 相对路径不当结案字段用：退回正文
    task(4, { 状态: '做完', 结束: at(9), 内容: `结果还在正文\n验收页：${old}`, 验收页: 'reports/rel.html' })
  ])
  const tray = await trayOf(dir, 'claude')
  const by = (n: number) => tray?.任务.find((t: { 编号: number }) => t.编号 === n)!
  expect(by(1)!.进度).toBe('一句话结果')
  expect(by(1)!.验收页).toBe(fresh)
  expect(by(2)!.进度).toBe('正文里的结果')
  expect(by(2)!.验收页).toBe(fresh)
  expect(by(3)!.进度).toBe('一句话结果')
  expect(by(3)!.验收页).toBeUndefined()
  // 字段写了但写成相对路径：也不退回正文
  expect(by(4)!.验收页).toBeUndefined()
})

it('新旧验收页分行写、或新旧写法混着，也打开最新的', async () => {
  const { root } = tempPlace()
  const work = tempPlace().root
  const dir = writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
  const fresh = path.join(work, 'new.html')
  const old = path.join(work, 'old.html')
  html(fresh, '新版')
  html(old, '上一版，仅供对照')
  writeBook(dir, [
    task(1, { 状态: '做完', 结束: at(9), 内容: `上一版验收页（仅供对照）：[旧版](<${old}>)\n验收页：[新版](<${fresh}>)` }),
    task(2, { 状态: '做完', 结束: at(9), 内容: `验收页：[结果](<${old}>)；[新版](<${fresh}>)` }),
    task(3, { 状态: '做完', 结束: at(9), 内容: `上一版验收页：${old}\n验收页：[新版](<${fresh}>)` }),
    task(4, { 状态: '做完', 结束: at(9), 内容: `上一版验收页：https://example.com/old/验收页.html\n验收页：[新版](<${fresh}>)` }),
    task(5, { 状态: '做完', 结束: at(9), 内容: `验收页：[新版](<${fresh}>)，上一版验收页：[旧版](<${old}>)` })
  ])
  const tray = await trayOf(dir, 'claude', work)
  const by = (n: number) => tray?.任务.find((t: { 编号: number }) => t.编号 === n)!
  expect(by(1)!.验收页).toBe(fresh)
  expect(by(2)!.验收页).toBe(fresh)
  expect(by(3)!.验收页).toBe(fresh)
  expect(by(4)!.验收页).toBe(fresh)
  expect(by(5)!.验收页).toBe(fresh)
})

it('交付物里标了旧预览的链接不挡新版；旧预览单独一行也不当交付物', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
  const taskDir = tempPlace().root
  fs.mkdirSync(path.join(taskDir, 'reports'), { recursive: true })
  const fresh = path.join(taskDir, 'reports', 'new.html')
  const old = path.join(taskDir, 'reports', 'old.html')
  html(fresh, '成品')
  html(old, '旧预览')
  writeBook(dir, [
    task(1, { 状态: '做完', 结束: at(9), 内容: '交付物：[成品](reports/new.html)；[旧预览](reports/old.html)', 目录: taskDir }),
    task(2, { 状态: '做完', 结束: at(9), 内容: `交付物：[成品](reports/new.html)\n交付路径：上一版预览：[旧版](<${old}>)`, 目录: taskDir }),
    task(3, { 状态: '做完', 结束: at(9), 内容: `交付物：上一版预览：${old}`, 目录: taskDir }),
    task(4, { 状态: '做完', 结束: at(9), 内容: '交付物：[成品](reports/new.html)，上一版预览：[旧版](reports/old.html)', 目录: taskDir }),
    task(5, { 状态: '做完', 结束: at(9), 内容: '交付物：[成品](reports/new.html)；[对照](reports/old.html)，仅供对照', 目录: taskDir })
  ])
  const tray = await trayOf(dir, 'claude', tempPlace().root)
  const by = (n: number) => tray?.任务.find((t: { 编号: number }) => t.编号 === n)!
  expect(by(1)!.验收页).toBe(fresh)
  expect(by(2)!.验收页).toBe(fresh)
  expect(by(3)!.验收页).toBeUndefined()
  expect(by(4)!.验收页).toBe(fresh)
  expect(by(5)!.验收页).toBe(fresh)
})

it('交付物多行、多个路径时仍不猜；中文文件名、括号和锚点能认，.html.bak 不认', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
  const taskDir = tempPlace().root
  fs.mkdirSync(path.join(taskDir, 'reports'), { recursive: true })
  const one = path.join(taskDir, 'reports', 'one.html')
  const two = path.join(taskDir, 'reports', 'two.html')
  const three = path.join(taskDir, 'reports', 'three.html')
  const cn = path.join(taskDir, 'reports', '最终报告.html')
  const paren = path.join(taskDir, 'reports', '报告(新版).html')
  const newer = path.join(taskDir, 'reports', 'new.html')
  const backed = path.join(taskDir, 'reports', 'new.html.bak')
  html(one)
  html(two)
  html(three)
  html(cn)
  html(paren)
  html(newer)
  fs.writeFileSync(backed, '备份')
  writeBook(dir, [
    task(1, { 状态: '做完', 结束: at(9), 内容: `交付物：${one} 和 ${two}\n交付路径：${three}`, 目录: taskDir }),
    task(2, { 状态: '做完', 结束: at(9), 内容: `交付物：${one}；${two}`, 目录: taskDir }),
    task(3, { 状态: '做完', 结束: at(9), 内容: '交付物：reports/最终报告.html', 目录: taskDir }),
    task(4, { 状态: '做完', 结束: at(9), 内容: '交付物：[成品](<reports/报告(新版).html>)', 目录: taskDir }),
    task(5, { 状态: '做完', 结束: at(9), 内容: '交付物：[成品](<reports/最终报告.html#结果>)', 目录: taskDir }),
    task(6, { 状态: '做完', 结束: at(9), 内容: '交付物：reports/new.html.bak', 目录: taskDir }),
    task(7, { 状态: '做完', 结束: at(9), 内容: `交付物：${one}，${two}`, 目录: taskDir })
  ])
  const tray = await trayOf(dir, 'claude', tempPlace().root)
  const by = (n: number) => tray?.任务.find((t: { 编号: number }) => t.编号 === n)!
  expect(by(1)!.验收页).toBeUndefined()
  expect(by(2)!.验收页).toBeUndefined()
  expect(by(3)!.验收页).toBe(cn)
  expect(by(4)!.验收页).toBe(paren)
  expect(by(5)!.验收页).toBe(cn)
  expect(by(6)!.验收页).toBeUndefined()
  expect(by(7)!.验收页).toBeUndefined()
})

it('验收页旁边的更新说明不抢；文件名里的 %23 不当锚点', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
  const taskDir = tempPlace().root
  fs.mkdirSync(path.join(taskDir, 'reports'), { recursive: true })
  const fresh = path.join(taskDir, 'reports', 'new.html')
  const notes = path.join(taskDir, 'reports', 'notes.html')
  const sharp = path.join(taskDir, 'reports', '验收报告#2.html')
  const plain = path.join(taskDir, 'reports', '验收报告.html')
  html(fresh, '成品')
  html(notes, '变更记录')
  html(sharp, '带井号的报告')
  html(plain, '旁边那份')
  writeBook(dir, [
    task(1, { 状态: '做完', 结束: at(9), 内容: `验收页：[成品](<${fresh}>)\n验收页更新说明：[变更记录](<${notes}>)` }),
    task(2, { 状态: '做完', 结束: at(9), 内容: '交付物：[成品](reports/验收报告%232.html)', 目录: taskDir }),
    task(3, { 状态: '做完', 结束: at(9), 内容: '交付物：[成品](reports/验收报告.html%232.html)', 目录: taskDir })
  ])
  const tray = await trayOf(dir, 'claude')
  const by = (n: number) => tray?.任务.find((t: { 编号: number }) => t.编号 === n)!
  expect(by(1)!.验收页).toBe(fresh)
  expect(by(2)!.验收页).toBe(sharp)
  expect(by(3)!.验收页).toBeUndefined()
})

it('验收页旁的更新说明、新功能说明不抢；文件名里的 # 不当锚点', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
  const taskDir = tempPlace().root
  fs.mkdirSync(path.join(taskDir, 'reports'), { recursive: true })
  const fresh = path.join(taskDir, 'reports', 'new.html')
  const notes = path.join(taskDir, 'reports', 'notes.html')
  const sharp = path.join(taskDir, 'reports', '验收报告#2.html')
  const plain = path.join(taskDir, 'reports', '验收报告.html')
  const paren = path.join(taskDir, 'reports', '报告(新版).html')
  const spaced = path.join(taskDir, 'reports', '导出 报告.html')
  html(fresh, '成品')
  html(notes, '变更记录')
  html(sharp, '带井号的报告')
  html(plain, '旁边那份')
  html(paren, '括号名')
  html(spaced, '带空格')
  writeBook(dir, [
    task(1, { 状态: '做完', 结束: at(9), 内容: `验收页：[成品](<${fresh}>)\n验收页更新说明：[变更记录](<${notes}>)` }),
    task(2, { 状态: '做完', 结束: at(9), 内容: `验收页更新说明：[变更记录](<${notes}>)\n验收页：[成品](<${fresh}>)` }),
    task(3, { 状态: '做完', 结束: at(9), 内容: `验收页：[成品](<${fresh}>)；[新功能说明](<${notes}>)` }),
    task(4, { 状态: '做完', 结束: at(9), 内容: `验收页：${sharp}` }),
    task(5, { 状态: '做完', 结束: at(9), 内容: '交付物：[成品](reports/验收报告.html#3.html)', 目录: taskDir }),
    task(6, { 状态: '做完', 结束: at(9), 内容: '交付物：[成品](reports/报告(新版).html)', 目录: taskDir }),
    task(7, { 状态: '做完', 结束: at(9), 内容: '交付物：reports/导出 报告.html', 目录: taskDir }),
    task(8, { 状态: '做完', 结束: at(9), 内容: `验收页：[新版](<${fresh}>)（替换上一版）` })
  ])
  const tray = await trayOf(dir, 'claude')
  const by = (n: number) => tray?.任务.find((t: { 编号: number }) => t.编号 === n)!
  expect(by(1)!.验收页).toBe(fresh)
  expect(by(2)!.验收页).toBe(fresh)
  expect(by(3)!.验收页).toBe(fresh)
  expect(by(4)!.验收页).toBe(sharp)
  expect(by(5)!.验收页).toBeUndefined()
  expect(by(6)!.验收页).toBe(paren)
  expect(by(7)!.验收页).toBe(spaced)
  expect(by(8)!.验收页).toBe(fresh)
})

it('交付物用英文逗号列多个路径时仍不猜', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
  const taskDir = tempPlace().root
  fs.mkdirSync(path.join(taskDir, 'reports'), { recursive: true })
  for (const name of ['one.html', 'two.html', 'three.html']) html(path.join(taskDir, 'reports', name))
  writeBook(dir, [
    task(1, { 状态: '做完', 结束: at(9), 内容: '交付物：reports/one.html,reports/two.html\n交付路径：reports/three.html', 目录: taskDir })
  ])
  const tray = await trayOf(dir, 'claude')
  expect(tray?.任务[0]?.验收页).toBeUndefined()
})

it('结案第一行只写「结果：」时，做完那行往下取结果句', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
  writeBook(dir, [task(1, { 状态: '做完', 结束: at(9), 内容: '结果：\n导出支持中文文件名' })])
  writeLog(dir, 1, [{ 类: '员工', 内容: '进度：等 6.2 sol 审代码' }])
  const tray = await trayOf(dir)
  expect(tray?.任务[0]?.进度).toBe('导出支持中文文件名')
})


async function schedulerSetup() {
  const { root } = tempPlace()
  const target: TaskTarget = {
    employee: '甲', dir: writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' })), brain: 'claude'
  }
  const runs: Array<{ request: { uuid: string; instructions: string }; end: (r: unknown) => void }> = []
  const runner = {
    run: vi.fn((request: { uuid: string; instructions: string }) => new Promise((end) => runs.push({ request, end }))),
    stop: vi.fn(),
    ready: () => true
  }
  const module = await import('../../src/main/tasks/scheduler')
  const scheduler = new module.TaskScheduler(runner as never, { wake: vi.fn(), mark: vi.fn() })
  return { target, scheduler, runs }
}

function post(target: TaskTarget, name: string, input: unknown) {
  const dir = path.join(target.dir, '活', '投稿')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, name), JSON.stringify(input))
}

function ledger(target: TaskTarget) {
  return JSON.parse(fs.readFileSync(path.join(target.dir, '活', '台账.json'), 'utf8'))
}

describe('结案字段进台账', () => {
  beforeEach(() => vi.stubEnv('CREWDECK_TASKS', '1'))
  afterEach(() => vi.unstubAllEnvs())

  it('帮手结案里的结果和验收页落进台账；员工话里提到事名不算交代，投了「已交代」才算', async () => {
    const page = path.join(tempPlace().root, '验收页.html')
    html(page)
    const { target, scheduler, runs } = await schedulerSetup()
    const turn = scheduler.begin(target, 'user')!
    scheduler.sent(turn)
    post(target, '1.json', { 版本: 1, 操作: '派出', 标题: '修导出', 交代: '做', 方式: '只读' })
    scheduler.finish(turn, { normal: true })
    await until(() => runs.length === 1)
    const verdictFile = runs[0]!.request.instructions.match(/结案文件：(.+)$/m)![1]!
    fs.mkdirSync(path.dirname(verdictFile), { recursive: true })
    fs.writeFileSync(verdictFile, JSON.stringify({
      版本: 1, 结案: '做完', 内容: '正文里的结果与交付', 结果: '导出修好了', 验收页: page
    }))
    runs[0]!.end({ normal: true, session: { brain: 'claude', id: '会话' }, outcome: { 结果: '做完了' }, text: '正文里的结果与交付', exited: true, released: Promise.resolve() })
    await until(() => ledger(target).活[0].状态 === '做完')
    expect(ledger(target).活[0]).toMatchObject({ 结果: '导出修好了', 验收页: page })

    const report = scheduler.begin(target, 'internal')!
    expect(scheduler.context(report)).toContain('还没向老板交代')
    post(target, '交代.json', { 版本: 1, 操作: '已交代', 编号: 1 })
    scheduler.finish(report, { normal: true })
    expect(ledger(target).活[0].交代于).toBeTruthy()
    expect(ledger(target).活[0].未交代).toBeUndefined()
  })

  it('结案里的验收页写相对路径不算数，结果超长也不接', async () => {
    const { target, scheduler, runs } = await schedulerSetup()
    const turn = scheduler.begin(target, 'user')!
    scheduler.sent(turn)
    post(target, '1.json', { 版本: 1, 操作: '派出', 标题: '修字体', 交代: '做', 方式: '只读' })
    scheduler.finish(turn, { normal: true })
    await until(() => runs.length === 1)
    const verdictFile = runs[0]!.request.instructions.match(/结案文件：(.+)$/m)![1]!
    fs.mkdirSync(path.dirname(verdictFile), { recursive: true })
    fs.writeFileSync(verdictFile, JSON.stringify({ 版本: 1, 结案: '做完', 内容: '正文里的结果', 结果: 'x'.repeat(500), 验收页: 'reports/a.html' }))
    runs[0]!.end({ normal: true, session: { brain: 'claude', id: '会话' }, outcome: { 结果: '做完了' }, text: '正文里的结果', exited: true, released: Promise.resolve() })
    await until(() => ledger(target).活[0].状态 === '做完')
    expect(ledger(target).活[0].结果).toBeUndefined()
    expect(ledger(target).活[0].验收页).toBeUndefined()
  })
})

it('验收页字段只认 .html 的绝对路径：.htm、相对、软链接按真文件算', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
  const work = tempPlace().root
  const fresh = path.join(work, 'new.html')
  const htm = path.join(work, 'old.htm')
  const link = path.join(work, 'link.html')
  const old = path.join(work, 'old.html')
  html(fresh, '新版')
  html(htm, '后缀不同')
  html(old, '旧版')
  fs.symlinkSync(fresh, link)
  writeBook(dir, [
    task(1, { 状态: '做完', 结束: at(9), 内容: `正文旧链接\n验收页：${old}`, 验收页: htm }),
    task(2, { 状态: '做完', 结束: at(9), 内容: `正文旧链接\n验收页：${old}`, 验收页: link })
  ])
  const tray = await trayOf(dir, 'claude', work)
  const by = (n: number) => tray?.任务.find((t: { 编号: number }) => t.编号 === n)!
  expect(by(1)!.验收页).toBeUndefined()
  expect(by(2)!.验收页).toBe(fs.realpathSync(fresh))
})

it('先写「已交代」稿、老板中途插话、再说汇报：交代时间记收轮，不会在插话时提前收起', async () => {
  const { target, scheduler, runs } = await schedulerSetup()
  const turn = scheduler.begin(target, 'user')!
  scheduler.sent(turn)
  post(target, '1.json', { 版本: 1, 操作: '派出', 标题: '修导出', 交代: '做', 方式: '只读' })
  scheduler.finish(turn, { normal: true })
  await until(() => runs.length === 1)
  const verdictFile = runs[0]!.request.instructions.match(/结案文件：(.+)$/m)![1]!
  fs.mkdirSync(path.dirname(verdictFile), { recursive: true })
  fs.writeFileSync(verdictFile, JSON.stringify({ 版本: 1, 结案: '做完', 内容: '结果已交' }))
  runs[0]!.end({ normal: true, session: { brain: 'claude', id: '会话' }, outcome: { 结果: '做完了' }, text: '结果已交', exited: true, released: Promise.resolve() })
  await until(() => ledger(target).活[0].状态 === '做完')
  const report = scheduler.begin(target, 'user')!
  scheduler.sent(report)
  expect(scheduler.context(report)).toContain('还没向老板交代')
  post(target, '交代.json', { 版本: 1, 操作: '已交代', 编号: 1 })
  await new Promise((r) => setTimeout(r, 5))
  scheduler.answered(target)
  const interjected = ledger(target).老板上次发话
  await new Promise((r) => setTimeout(r, 5))
  scheduler.finish(report, { normal: true })
  expect(ledger(target).活[0].交代于 > interjected).toBe(true)
  expect((await trayOf(target.dir))?.任务[0]?.状态).toBe('做完')
})

it('验收页字段写了大写后缀或软链接到 .htm：能开的才出按钮', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
  const work = tempPlace().root
  const upper = path.join(work, 'Report.HTML')
  const htm = path.join(work, 'old.htm')
  const toHtm = path.join(work, 'to-htm.html')
  const old = path.join(work, 'old.html')
  html(upper, '大写后缀')
  html(htm, '.htm')
  fs.symlinkSync(htm, toHtm)
  html(old, '旧版')
  writeBook(dir, [
    task(1, { 状态: '做完', 结束: at(9), 内容: `正文旧链接\n验收页：${old}`, 验收页: upper }),
    task(2, { 状态: '做完', 结束: at(9), 内容: `正文旧链接\n验收页：${old}`, 验收页: toHtm })
  ])
  const tray = await trayOf(dir, 'claude', work)
  const by = (n: number) => tray?.任务.find((t: { 编号: number }) => t.编号 === n)!
  expect(by(1)!.验收页).toBe(upper)
  expect(by(2)!.验收页).toBeUndefined()
})

it('旧结案正文里先写团队验收索引、下一行才写验收页：先认验收页', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
  const work = tempPlace().root
  const page = path.join(work, 'check.html')
  html(page)
  writeBook(dir, [
    task(1, { 状态: '做完', 结束: at(9), 内容: `团队验收索引 https://example.com/验收索引\n验收页：${page}` })
  ])
  const tray = await trayOf(dir, 'claude', work)
  expect(tray?.任务[0]?.验收页).toBe(page)
})
