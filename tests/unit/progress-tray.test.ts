import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BRAIN_NAMES, type BrainId } from '../../src/shared/types'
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

/** 帮手工作记录的几条：员工说的话、过程里做完的一步。 */
function writeLog(dir: string, n: number, entries: Array<Record<string, unknown>>) {
  const d = path.join(dir, '活', uuid(n), '对话')
  fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(d, '0001.jsonl'), entries.map((e, i) => JSON.stringify({
    序号: i + 1, 时间: at(i * 5), 类: '员工', 内容: '', ...e
  })).join('\n') + '\n')
}

async function trayOf(dir: string, own: BrainId = 'claude', work?: string) {
  const module = await load()
  return module?.readTray(dir, own, work)
}

for (const brain of ['claude', 'codex', 'dsh', 'agy'] as const) {
  it(`${brain}：交给哪家大脑来自台账，没写就是员工自己的大脑`, async () => {
    const { root } = tempPlace()
    const dir = writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
    writeBook(dir, [task(1, { 大脑: brain }), task(2)])
    writeLog(dir, 1, [{ 类: '员工', 内容: '进度：等审代码' }])
    const tray = await trayOf(dir, 'dsh')
    expect(tray?.任务.map((t: { 大脑: string }) => t.大脑).sort()).toEqual([BRAIN_NAMES[brain], BRAIN_NAMES.dsh].sort())
  })
}

it('没档位的只带模型，没模型的旧账和未知默认都不补猜', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
  writeBook(dir, [task(1, { 实际大脑: 'dsh', 实际模型: 'deepseek-flash' }), task(2), task(3, { 思考: 'high' })])
  const tray = await trayOf(dir)
  expect(tray?.任务[0]).toMatchObject({ 大脑: BRAIN_NAMES.dsh, 模型: 'deepseek-flash' })
  expect(tray?.任务[0]).not.toHaveProperty('思考')
  for (const t of tray!.任务.slice(1)) {
    expect(t).not.toHaveProperty('模型')
    expect(t).not.toHaveProperty('思考')
  }
})

it('总管也有自己的台账，照常读出托盘', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '总管', goodConfig({ 主脑: 'codex', 名字: '总管' }))
  writeBook(dir, [task(1, { 状态: '排队', 标题: '整理这周的安排' })])
  const tray = await trayOf(dir, 'codex')
  expect(tray?.任务).toHaveLength(1)
  expect(tray?.任务[0]).toMatchObject({ 状态: '排着', 标题: '整理这周的安排' })
})

it('分身有自己的台账，读它的文件夹也出托盘', async () => {
  const { root } = tempPlace()
  const owner = writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
  const dir = path.join(owner, '分身', uuid(9))
  fs.mkdirSync(dir, { recursive: true })
  writeBook(dir, [task(1, { 状态: '卡住', 标题: '分身手上的活', 内容: '命令卡住了' })])
  const tray = await trayOf(dir, 'claude')
  expect(tray?.任务[0]).toMatchObject({ 状态: '卡住', 标题: '分身手上的活' })
})

it('分身用自己的文件夹派活，活不落到本人账下', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { root } = tempPlace()
  const owner = writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
  const cloneDir = path.join(owner, '分身', uuid(77))
  fs.mkdirSync(cloneDir, { recursive: true })
  fs.copyFileSync(path.join(owner, '员工.json'), path.join(cloneDir, '员工.json'))
  fs.writeFileSync(path.join(cloneDir, '我是谁.md'), '我是分身。')
  fs.mkdirSync(path.join(owner, '方法'), { recursive: true })
  fs.writeFileSync(path.join(owner, '方法', '验收.md'), '# 验收方法')
  const target: TaskTarget = { employee: '.clone-' + uuid(77), dir: cloneDir, brain: 'claude', methods: ['方法/验收.md'], methodDir: owner }
  const runs: Array<{ request: { uuid: string; instructions: string }; end: (r: unknown) => void }> = []
  const runner = {
    run: vi.fn((request: { uuid: string; instructions: string }) => new Promise((end) => runs.push({ request, end }))),
    stop: vi.fn(),
    ready: () => true
  }
  const module = await import('../../src/main/tasks/scheduler')
  const scheduler = new module.TaskScheduler(runner as never, { wake: vi.fn(), mark: vi.fn() })
  submit(scheduler, target, [{ 版本: 1, 操作: '派出', 标题: '分身的一件', 交代: '做', 方式: '只读' }])
  await until(() => runs.length === 1)
  const mine = JSON.parse(fs.readFileSync(path.join(cloneDir, '活', '台账.json'), 'utf8')).活
  expect(mine).toHaveLength(1)
  expect(mine[0]).toMatchObject({ 标题: '分身的一件', 实际大脑: 'claude' })
  expect(fs.existsSync(path.join(owner, '活', '台账.json'))).toBe(false)
  expect(runs[0]!.request.instructions).toContain(path.join(cloneDir, '活'))
  // 方法在本人那里共享，帮手指到本人的方法文件，不指分身目录
  expect(runs[0]!.request.instructions).toContain(path.join(owner, '方法', '验收.md'))
  expect(runs[0]!.request.instructions).not.toContain(path.join(cloneDir, '方法'))
  endRun(runs[0]!, '做完', '分身做完了')
  await until(() => JSON.parse(fs.readFileSync(path.join(cloneDir, '活', '台账.json'), 'utf8')).活[0].状态 === '做完')
  vi.unstubAllEnvs()
})

it('状态照台账对应；不做了不出现；等老板定排最前显示等你回答', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig())
  writeBook(dir, [
    task(1, { 状态: '排队', 标题: '排着的' }),
    task(2, { 状态: '在做', 标题: '在做的' }),
    task(3, { 状态: '等员工回答', 标题: '等员工的', 内容: '选甲还是乙？' }),
    task(4, { 状态: '卡住', 标题: '卡住的', 内容: '跑不下去' }),
    task(5, { 状态: '做完', 标题: '做完的', 内容: '结果已交' }),
    task(6, { 状态: '不做了', 标题: '不做了的' }),
    task(7, { 状态: '在做', 标题: '问老板的', 等老板定: '要不要保留历史文件？' }),
    task(8, { 状态: '等员工回答', 标题: '等员工也标了', 内容: '要不要带封面？', 等老板定: '要保留历史文件还是覆盖？' })
  ])
  const tray = await trayOf(dir)
  expect(tray?.任务.map((t: { 标题: string }) => t.标题)).toEqual([
    '问老板的', '等员工也标了', '卡住的', '在做的', '等员工的', '排着的', '做完的'
  ])
  expect(tray?.任务.map((t: { 状态: string }) => t.状态)).toEqual([
    '等你回答', '等你回答', '卡住', '在做', '等员工定', '排着', '做完'
  ])
  expect(tray?.任务.find((t: { 标题: string }) => t.标题 === '不做了的')).toBeUndefined()
  expect(tray?.任务.find((t: { 标题: string }) => t.标题 === '问老板的')?.进度).toBe('问你：要不要保留历史文件？')
  expect(tray?.任务.find((t: { 标题: string }) => t.标题 === '等员工也标了')?.进度).toBe('问你：要保留历史文件还是覆盖？')
})

it('只有等员工定的活也排在排着之前、做完之前', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig())
  writeBook(dir, [
    task(1, { 状态: '做完' }),
    task(2, { 状态: '等员工回答', 内容: '选一个' }),
    task(3, { 状态: '排队' })
  ])
  const tray = await trayOf(dir)
  expect(tray?.任务.map((t: { 状态: string }) => t.状态)).toEqual(['等员工定', '排着', '做完'])
})

it('最新进度优先取「进度：」那句，没有就退到最近做完的一步，进度记录带时间', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig())
  writeBook(dir, [
    task(1),
    task(2),
    task(3, { 状态: '等员工回答', 内容: '导出要不要带封面？' }),
    task(4, { 状态: '卡住', 内容: '命令报错了' })
  ])
  writeLog(dir, 1, [
    { 类: '你', 内容: '原交代' },
    { 类: '过程', 内容: { 种类: '命令', 标题: 'npm test' } },
    { 类: '员工', 内容: '进度：在跑全套测试\n别的废话' }
  ])
  writeLog(dir, 2, [
    { 类: '你', 内容: '原交代' },
    { 类: '过程', 内容: { 种类: '命令', 标题: 'npm test' } }
  ])
  writeLog(dir, 3, [{ 类: '你', 内容: '原交代' }])
  writeLog(dir, 4, [{ 类: '员工', 内容: '进度：准备开始打包' }])
  const tray = await trayOf(dir)
  const by = (n: number) => tray?.任务.find((t: { 编号: number }) => t.编号 === n)!
  expect(by(1)!.进度).toBe('在跑全套测试')
  expect(by(1)!.记录.at(-1)!.一句).toBe('在跑全套测试')
  // 帮手没报「进度：」：不露命令，写大白话
  expect(by(2)!.进度).toBe('在干活（没报进度）')
  expect(by(3)!.进度).toContain('导出要不要带封面？')
  expect(by(4)!.进度).toBe('原因：命令报错了')
})

it('做了多久从帮手第一条记录算，做完停在结束；没有记录就留空', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig())
  writeBook(dir, [
    task(1, { 结束: at(42), 状态: '做完', 内容: '结果' }),
    task(2),
    task(3, { 状态: '卡住', 内容: '启动不了' })
  ])
  writeLog(dir, 1, [{ 类: '员工', 内容: '进度：交活了' }])
  writeLog(dir, 2, [
    { 类: '你', 内容: '原交代' },
    { 类: '过程', 内容: { 种类: '命令', 标题: 'npm test' } }
  ])
  const tray = await trayOf(dir)
  expect(tray?.任务.find((t: { 编号: number }) => t.编号 === 1)).toMatchObject({ 开始: at(0), 结束: at(42) })
  expect(tray?.任务.find((t: { 编号: number }) => t.编号 === 2)).toMatchObject({ 开始: at(0) })
  expect(tray?.任务.find((t: { 编号: number }) => t.编号 === 3)?.开始).toBeUndefined()
})

it('展开的进度记录按时间排状态变化和进度句，旧账没有经过就补开工和最后状态', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig())
  writeBook(dir, [
    task(1, {
      状态: '卡住', 内容: '命令报错了',
      经过: [
        { 时间: at(0), 状态: '排队' },
        { 时间: at(1), 状态: '在做' },
        { 时间: at(2), 状态: '等员工回答' },
        { 时间: at(3), 状态: '等老板定' },
        { 时间: at(4), 状态: '老板回答' },
        { 时间: at(5), 状态: '在做' },
        { 时间: at(6), 状态: '卡住' }
      ]
    }),
    task(2, { 状态: '做完', 内容: '交活了' })
  ])
  writeLog(dir, 1, [{ 类: '员工', 内容: '进度：在跑测试' }])
  writeLog(dir, 2, [{ 类: '员工', 内容: '进度：交活了' }])
  const tray = await trayOf(dir)
  const one = tray?.任务.find((t: { 编号: number }) => t.编号 === 1)!
  expect(one.记录.map((r: { 一句: string }) => r.一句)).toEqual([
    '排着', '在跑测试', '开工', '等员工定：命令报错了', '等你回答：命令报错了', '老板回答', '接着做', '卡住：命令报错了'
  ])
  const two = tray?.任务.find((t: { 编号: number }) => t.编号 === 2)!
  expect(two.记录.map((r: { 一句: string }) => r.一句)).toEqual(['开工', '交活了', '做完：交活了'])
})

it('验收页只认明确标了「验收页」的目标；相对路径按这件活的目录算，支持行内代码和 Markdown', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig())
  const work = tempPlace().root
  const taskDir = tempPlace().root
  fs.mkdirSync(path.join(work, 'reports'), { recursive: true })
  fs.mkdirSync(path.join(taskDir, 'reports'), { recursive: true })
  const page = path.join(work, 'reports', 'check.html')
  fs.writeFileSync(page, '<html></html>')
  const taskPage = path.join(taskDir, 'reports', 'task.html')
  fs.writeFileSync(taskPage, '<html></html>')
  const spaced = path.join(work, '带 空格 的验收页.html')
  fs.writeFileSync(spaced, '<html></html>')
  const other = path.join(work, 'reports', 'other.html')
  fs.writeFileSync(other, '<html></html>')
  writeBook(dir, [
    task(1, { 状态: '做完', 结束: at(5), 内容: `结果一句话\n验收页：${spaced}\n别的` }),
    task(2, { 状态: '做完', 结束: at(5), 内容: '没有链接，只有结论' }),
    task(3, { 状态: '做完', 结束: at(5), 内容: '网页 https://example.com/job/验收页.html' }),
    task(4, { 状态: '做完', 结束: at(5), 内容: '改了 /项目/app.ts，日志在 /tmp/a.log' }),
    task(5, { 状态: '做完', 结束: at(5), 内容: '验收页：reports/check.html' }),
    task(6, { 状态: '做完', 结束: at(5), 内容: '验收页：reports/已经移走.html' }),
    task(7, { 状态: '做完', 结束: at(5), 内容: `交付在 ${page}` }),
    task(8, { 状态: '做完', 结束: at(5), 内容: `交付在 ${page} 和 ${other}` }),
    task(9, { 状态: '做完', 结束: at(5), 内容: `验收页：[打开](<${spaced}>)` }),
    task(10, { 状态: '做完', 结束: at(5), 内容: '验收页：`' + spaced + '`' }),
    task(11, { 状态: '做完', 结束: at(5), 内容: '验收页：reports/task.html', 目录: taskDir }),
    task(12, { 状态: '做完', 结束: at(5), 内容: `验收页：[打开](<${encodeURI(spaced)}>)` }),
    task(13, { 状态: '做完', 结束: at(5), 内容: `供参考的普通预览：\`${other}\`（验收另发）` }),
    task(14, { 状态: '做完', 结束: at(5), 内容: `验收页：旧预览 [旧](<${other}>) 新验收页 [新](<${page}>)` }),
    task(15, { 状态: '做完', 结束: at(5), 内容: `交付物：${page}` }),
    task(16, { 状态: '做完', 结束: at(5), 内容: `交付物：${page} 和 ${other}` })
  ])
  const tray = await trayOf(dir, 'claude', work)
  const by = (n: number) => tray?.任务.find((t: { 编号: number }) => t.编号 === n)!
  expect(by(1)!.验收页).toBe(spaced)
  expect(by(2)!.验收页).toBeUndefined()
  expect(by(3)!.验收页).toBe('https://example.com/job/验收页.html')
  expect(by(4)!.验收页).toBeUndefined()
  expect(by(5)!.验收页).toBe(page)
  expect(by(6)!.验收页).toBeUndefined()
  // 没标「验收页」的不猜：源码、日志、普通 HTML 都不算
  expect(by(7)!.验收页).toBeUndefined()
  expect(by(8)!.验收页).toBeUndefined()
  // 标了验收页的，行内代码和 Markdown 链接也认
  expect(by(9)!.验收页).toBe(spaced)
  expect(by(10)!.验收页).toBe(spaced)
  // 派活单写了自己的目录：相对路径按那件活的目录，不按员工工作目录
  expect(by(11)!.验收页).toBe(taskPage)
  // Markdown 链接里 URL 编码的空格也认
  expect(by(12)!.验收页).toBe(spaced)
  // 只提「验收」的参考说明不认
  expect(by(13)!.验收页).toBeUndefined()
  // 同一行有旧预览和新验收页时取「验收页」后面那个
  expect(by(14)!.验收页).toBe(page)
  // 帮手只写「交付物」时，唯一真实 HTML 也认；多个不猜
  expect(by(15)!.验收页).toBe(page)
  expect(by(16)!.验收页).toBeUndefined()
})

it('做完的：汇报之后老板再发话才收起；汇报前老板问话还留着', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig())
  writeBook(dir, [
    task(1, { 状态: '做完', 结束: at(10), 交代于: at(20), 标题: '汇报后老板才发话' }),
    task(2, { 状态: '做完', 结束: at(5), 交代于: at(30), 标题: '老板先问话' }),
    task(3, { 状态: '做完', 结束: at(8), 标题: '旧账没交代时间' })
  ], { 老板上次发话: at(25) })
  const tray = await trayOf(dir)
  expect(tray?.任务.map((t: { 标题: string }) => t.标题)).toEqual(['老板先问话'])
})

it('旧账没有交代时间：老板在它做完之后发过话就不要再翻出来', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig())
  writeBook(dir, [task(1, { 状态: '做完', 结束: at(10) })], { 老板上次发话: at(15) })
  expect((await trayOf(dir))?.任务).toEqual([])
})

it('新活做完还没汇报时，老板问别的事也不能把它收起', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig())
  writeBook(dir, [task(1, { 状态: '做完', 结束: at(10), 未交代: true })], { 老板上次发话: at(20) })
  const tray = await trayOf(dir)
  expect(tray?.任务.map((t: { 标题: string }) => t.标题)).toEqual(['第 1 件'])
})

it('做完的已经收起，后来又向老板提问，要重新出现在最前面', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig())
  writeBook(dir, [
    task(1, { 状态: '做完', 结束: at(10), 交代于: at(20), 等老板定: '要不要返工？' }),
    task(2, { 状态: '在做' })
  ], { 老板上次发话: at(25) })
  const tray = await trayOf(dir)
  expect(tray?.任务.map((t: { 标题: string }) => t.标题)).toEqual(['第 1 件', '第 2 件'])
  expect(tray?.任务[0]).toMatchObject({ 状态: '等你回答', 进度: '问你：要不要返工？' })
})

it('台账里记下的进度句不靠日志末尾也能读到', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig())
  writeBook(dir, [task(1, { 进度记录: [{ 时间: at(0), 一句: '定位导出问题' }, { 时间: at(1), 一句: '准备开始打包' }] })])
  const tray = await trayOf(dir)
  expect(tray?.任务[0]?.进度).toBe('准备开始打包')
  expect(tray?.任务[0]?.记录.map((r: { 一句: string }) => r.一句)).toContain('定位导出问题')
})

it('升级前的旧账没有老板发话时间：从主对话里找他最后的回话，已经看过的旧活不翻出来', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig())
  writeBook(dir, [task(1, { 状态: '做完', 结束: at(10) })])
  fs.mkdirSync(path.join(dir, '对话'), { recursive: true })
  fs.writeFileSync(path.join(dir, '对话', '0001.jsonl'), [
    { 序号: 1, 时间: at(5), 类: '你', 内容: '做吧' },
    { 序号: 2, 时间: at(9), 类: '员工', 内容: '做完了' },
    { 序号: 3, 时间: at(20), 类: '你', 内容: '收到' }
  ].map((e) => JSON.stringify(e)).join('\n') + '\n')
  expect((await trayOf(dir))?.任务).toEqual([])
})

it('老板在汇报前写下的排队消息，入档时间更晚也不能把完成项收起', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig())
  writeBook(dir, [task(1, { 状态: '做完', 结束: at(10), 交代于: at(20) })], { 老板上次发话: at(5) })
  fs.mkdirSync(path.join(dir, '对话'), { recursive: true })
  fs.writeFileSync(path.join(dir, '对话', '0001.jsonl'), JSON.stringify({ 序号: 1, 时间: at(30), 类: '你', 内容: '旧消息送达' }) + '\n')
  expect((await trayOf(dir))?.任务).toHaveLength(1)
})

it('旧账的老板回话不在主对话末尾也能找到（整份读，不只读末尾一段）', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig())
  writeBook(dir, [task(1, { 状态: '做完', 结束: at(10) })])
  fs.mkdirSync(path.join(dir, '对话'), { recursive: true })
  const lines = [
    { 序号: 1, 时间: at(5), 类: '你', 内容: '做吧' },
    { 序号: 2, 时间: at(9), 类: '员工', 内容: '做完了' },
    { 序号: 3, 时间: at(20), 类: '你', 内容: '收到' },
    { 序号: 4, 时间: at(21), 类: '过程', 内容: { 种类: '命令', 标题: '跑测试', 输出: 'x'.repeat(300 * 1024) } }
  ]
  fs.writeFileSync(path.join(dir, '对话', '0001.jsonl'), lines.map((e) => JSON.stringify(e)).join('\n') + '\n')
  expect((await trayOf(dir))?.任务).toEqual([])
})

it('同一本账里无日志的排队活、启动失败的卡住活和有进度的活都在', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig())
  writeBook(dir, [
    task(1, { 状态: '排队', 标题: '还没开工' }),
    task(2, { 状态: '卡住', 标题: '启动失败', 内容: '工作目录不存在' }),
    task(3, { 状态: '在做', 标题: '正常在做' })
  ])
  writeLog(dir, 3, [{ 类: '员工', 内容: '进度：在核对' }])
  const tray = await trayOf(dir)
  expect(tray?.任务.map((t: { 标题: string }) => t.标题)).toEqual(['启动失败', '正常在做', '还没开工'])
  expect(tray?.任务.find((t: { 标题: string }) => t.标题 === '启动失败')?.进度).toBe('原因：工作目录不存在')
  expect(tray?.任务.find((t: { 标题: string }) => t.标题 === '正常在做')?.进度).toBe('在核对')
})

it('交给哪家大脑优先用明确指定、再实际用过、再保存的会话；旧 ZCode 记成 ZCode', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig())
  writeBook(dir, [
    task(1, { 实际大脑: 'claude' }),
    task(2, { 实际大脑: 'codex', 会话: { brain: 'zcode', id: '旧会话' } }),
    task(3, { 会话: { brain: 'zcode', id: '旧会话' } }),
    task(4, { 实际大脑: 'agy', 大脑: 'dsh' })
  ])
  const tray = await trayOf(dir, 'codex')
  expect(tray?.任务.map((t: { 大脑: string }) => t.大脑)).toEqual(['Claude Code', 'Codex', 'ZCode', 'DeepSeek Harness'])
})

it('台账读坏返回空托盘，不拖垮窗口', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig())
  fs.mkdirSync(path.join(dir, '活'), { recursive: true })
  fs.writeFileSync(path.join(dir, '活', '台账.json'), '{坏掉的台账')
  const tray = await trayOf(dir)
  expect(tray?.任务).toEqual([])
})

async function schedulerSetup(extraHooks: { scrub?: (employee: string, text: string) => string } = {}) {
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
  const scheduler = new module.TaskScheduler(runner as never, { wake: vi.fn(), mark: vi.fn(), ...extraHooks })
  return { root, target, scheduler, runs }
}

function post(target: TaskTarget, name: string, input: unknown) {
  const dir = path.join(target.dir, '活', '投稿')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, name), JSON.stringify(input))
}

function submit(scheduler: TaskScheduler, target: TaskTarget, drafts: unknown[], origin: 'user' | 'internal' = 'user') {
  const turn = scheduler.begin(target, origin)!
  if (origin === 'user') scheduler.sent(turn)
  drafts.forEach((input, i) => post(target, i + '.json', input))
  return scheduler.finish(turn, { normal: true })
}

function ledger(target: TaskTarget) {
  return JSON.parse(fs.readFileSync(path.join(target.dir, '活', '台账.json'), 'utf8'))
}

const endRun = (run: { request: { uuid: string; instructions: string }; end: (r: unknown) => void }, verdict: string | undefined, text: string) => {
  if (verdict) fs.writeFileSync(path.join(run.request.instructions.match(/结案文件：(.+)$/m)![1]!), JSON.stringify({ 版本: 1, 结案: verdict, 内容: text }))
  run.end({ normal: true, session: { brain: 'claude', id: '会话-' + run.request.uuid }, outcome: { 结果: '做完了' }, text, exited: true, released: Promise.resolve() })
}

describe('台账上的等老板定和做活时间', () => {
  beforeEach(() => vi.stubEnv('CREWDECK_TASKS', '1'))
  afterEach(() => vi.unstubAllEnvs())

  it('派活稿能标等老板定，老板下一句送达后自动取消；内部轮不算', async () => {
    const { target, scheduler, runs } = await schedulerSetup()
    submit(scheduler, target, [{ 版本: 1, 操作: '派出', 标题: '要问老板', 交代: '做', 方式: '会改' }])
    await until(() => runs.length === 1)
    expect(ledger(target).活[0]).toMatchObject({ 状态: '在做', 实际大脑: 'claude' })
    expect(ledger(target).活[0].经过.map((r: { 状态: string }) => r.状态)).toEqual(['排队', '在做'])
    scheduler.noteProgress(target.employee, runs[0]!.request.uuid, [{ 时间: at(7), 一句: '在跑测试' }])
    expect(ledger(target).活[0].进度记录).toEqual([{ 时间: at(7), 一句: '在跑测试' }])
    submit(scheduler, target, [{ 版本: 1, 操作: '等老板定', 编号: 1, 内容: '口令 sk-ant-abcdefghijklmnop 要不要换？' }], 'internal')
    expect(ledger(target).活[0].等老板定).toContain('已打码')
    expect(ledger(target).活[0].等老板定).not.toContain('sk-ant-abcdefghijklmnop')
    expect(ledger(target).活[0].经过.at(-1).状态).toBe('等老板定')
    const turn = scheduler.begin(target, 'user')!
    scheduler.sent(turn)
    expect(ledger(target).活[0].等老板定).toBeUndefined()
    expect(ledger(target).老板上次发话).toBeTruthy()
    expect(ledger(target).活[0].经过.at(-1).状态).toBe('老板回答')
    // 内部轮不清：员工自己开会不该当成老板回答
    submit(scheduler, target, [{ 版本: 1, 操作: '等老板定', 编号: 1 }], 'internal')
    const again = scheduler.begin(target, 'internal')!
    scheduler.sent(again)
    expect(ledger(target).活[0].等老板定).toBeTruthy()
    endRun(runs[0]!, '做完', '做完交活')
    await until(() => ledger(target).活[0].状态 === '做完')
    expect(ledger(target).活[0].结束).toBeTruthy()
  })

  it('做完写结束、接着说清结束；帮手转等员工回答不清老板那边的等', async () => {
    const { target, scheduler, runs } = await schedulerSetup()
    submit(scheduler, target, [{ 版本: 1, 操作: '派出', 标题: '一号', 交代: '做', 方式: '会改' }])
    await until(() => runs.length === 1)
    submit(scheduler, target, [{ 版本: 1, 操作: '等老板定', 编号: 1 }], 'internal')
    expect(ledger(target).活[0].等老板定).toBeTruthy()
    endRun(runs[0]!, '等员工回答', '选甲还是乙？')
    await until(() => ledger(target).活[0].状态 === '等员工回答')
    expect(ledger(target).活[0].等老板定).toBeTruthy()
    expect(ledger(target).活[0].结束).toBeUndefined()
    submit(scheduler, target, [{ 版本: 1, 操作: '接着说', 编号: 1, 内容: '选甲' }])
    // 接话后调度马上开跑（同一个 submit 里就转「在做」），结束时间要清掉
    expect(ledger(target).活[0].状态).toBe('在做')
    expect(ledger(target).活[0].结束).toBeUndefined()
    expect(ledger(target).活[0].等老板定).toBeUndefined()
    expect(ledger(target).活[0].交代于).toBeUndefined()
    await until(() => runs.length === 2)
    endRun(runs[1]!, '做完', '做完了')
    await until(() => ledger(target).活[0].状态 === '做完')
    expect(ledger(target).活[0].结束).toBeTruthy()
    expect(ledger(target).活[0].等老板定).toBeUndefined()
    expect(scheduler.unfinished(target.employee)).toBe(false)
    // 做完的活后来又向老板提问：关分身/删本人仍要拦住
    submit(scheduler, target, [{ 版本: 1, 操作: '等老板定', 编号: 1, 内容: '要不要返工？' }], 'internal')
    expect(scheduler.unfinished(target.employee)).toBe(true)
  })

  it('卡住的活还有问题等老板时，内部轮补报卡住原因不清掉「等你回答」', async () => {
    const { target, scheduler, runs } = await schedulerSetup()
    submit(scheduler, target, [{ 版本: 1, 操作: '派出', 标题: '修导出', 交代: '做', 方式: '只读' }])
    await until(() => runs.length === 1)
    submit(scheduler, target, [{ 版本: 1, 操作: '等老板定', 编号: 1, 内容: '要保留历史文件吗？' }], 'internal')
    endRun(runs[0]!, '卡住', '现有档案不齐')
    await until(() => ledger(target).活[0].状态 === '卡住')
    const report = scheduler.begin(target, 'internal')!
    scheduler.context(report)
    scheduler.finish(report, { normal: true })
    expect(ledger(target).活[0].等老板定).toBe('要保留历史文件吗？')
  })

  it('做完的汇报时间记投「已交代」那一轮收轮的时刻', async () => {
    const { target, scheduler, runs } = await schedulerSetup()
    submit(scheduler, target, [{ 版本: 1, 操作: '派出', 标题: '要汇报的', 交代: '做', 方式: '只读' }])
    await until(() => runs.length === 1)
    endRun(runs[0]!, '做完', '结果已交')
    await until(() => ledger(target).活[0].状态 === '做完')
    const report = scheduler.begin(target, 'internal')!
    expect(scheduler.context(report)).toContain('还没向老板交代')
    post(target, '交代.json', { 版本: 1, 操作: '已交代', 编号: 1 })
    const before = new Date().toISOString()
    scheduler.finish(report, { normal: true })
    expect(ledger(target).活[0].交代于 >= before).toBe(true)
  })

  it('内部轮六件满了仍能标等老板定，第七件新活才被退回', async () => {
    const { target, scheduler, runs } = await schedulerSetup()
    submit(scheduler, target, Array.from({ length: 6 }, (_, i) => ({ 版本: 1, 操作: '派出', 标题: '活' + i, 交代: '做', 方式: '只读' })), 'internal')
    expect(ledger(target).活).toHaveLength(6)
    expect(ledger(target).内部已接).toBe(6)
    submit(scheduler, target, [{ 版本: 1, 操作: '等老板定', 编号: 1 }], 'internal')
    expect(ledger(target).活[0].等老板定).toBeTruthy()
    submit(scheduler, target, [{ 版本: 1, 操作: '派出', 标题: '第七件', 交代: '做', 方式: '只读' }], 'internal')
    expect(ledger(target).活).toHaveLength(6)
    expect(runs.length).toBeGreaterThan(0)
  })

  it('老板在轮内点选项回答后，收轮时不会把刚答过的问题又挂回去', async () => {
    const { target, scheduler, runs } = await schedulerSetup()
    submit(scheduler, target, [{ 版本: 1, 操作: '派出', 标题: '一边做一边问', 交代: '做', 方式: '只读' }])
    await until(() => runs.length === 1)
    const turn = scheduler.begin(target, 'user')!
    scheduler.sent(turn)
    post(target, '问.json', { 版本: 1, 操作: '等老板定', 编号: 1 })
    await new Promise((resolve) => setTimeout(resolve, 10))
    scheduler.answered(target)
    scheduler.finish(turn, { normal: true })
    expect(ledger(target).活[0].等老板定).toBeUndefined()
    expect(ledger(target).活[0].经过.at(-1).状态).toBe('老板回答')
  })

  it('老板答完这一轮里新问的另一件事，收轮时不会被一起清掉', async () => {
    const { target, scheduler, runs } = await schedulerSetup()
    submit(scheduler, target, [{ 版本: 1, 操作: '派出', 标题: '两件都问', 交代: '做', 方式: '只读' }])
    await until(() => runs.length === 1)
    const turn = scheduler.begin(target, 'user')!
    scheduler.sent(turn)
    scheduler.answered(target)
    await new Promise((resolve) => setTimeout(resolve, 10))
    post(target, '新问.json', { 版本: 1, 操作: '等老板定', 编号: 1, 内容: '返工要保留旧文件吗？' })
    scheduler.finish(turn, { normal: true })
    expect(ledger(target).活[0].等老板定).toBe('返工要保留旧文件吗？')
  })

  it('老板答过的那道题，同轮补写的问稿不会又挂回托盘', async () => {
    const { target, scheduler, runs } = await schedulerSetup()
    submit(scheduler, target, [{ 版本: 1, 操作: '派出', 标题: '导出', 交代: '做', 方式: '只读' }])
    await until(() => runs.length === 1)
    const turn = scheduler.begin(target, 'user')!
    scheduler.sent(turn)
    scheduler.answered(target, ['导出要不要保留历史文件？'])
    await new Promise((resolve) => setTimeout(resolve, 10))
    post(target, '补稿.json', { 版本: 1, 操作: '等老板定', 编号: 1, 内容: '导出要不要保留历史文件？' })
    scheduler.finish(turn, { normal: true })
    expect(ledger(target).活[0].等老板定).toBeUndefined()
  })

  it('问题提出前写下的排队消息送达，不清等老板定', async () => {
    const { target, scheduler, runs } = await schedulerSetup()
    submit(scheduler, target, [{ 版本: 1, 操作: '派出', 标题: '导出', 交代: '做', 方式: '只读' }])
    await until(() => runs.length === 1)
    submit(scheduler, target, [{ 版本: 1, 操作: '等老板定', 编号: 1, 内容: '要保留哪个文件？' }], 'internal')
    const queued = scheduler.begin(target, 'user')!
    scheduler.sent(queued, { queued: true, queuedAt: at(1) })
    expect(ledger(target).活[0].等老板定).toBe('要保留哪个文件？')
  })

  it('问话题面的保密值会被这位员工认得的秘密值再打一遍码', async () => {
    const { target, scheduler } = await schedulerSetup({
      scrub: (_employee, text) => text.replace('自填秘密值', '［已打码］')
    })
    submit(scheduler, target, [{ 版本: 1, 操作: '派出', 标题: '导出', 交代: '做', 方式: '只读' }])
    submit(scheduler, target, [{ 版本: 1, 操作: '等老板定', 编号: 1, 内容: '按自填秘密值 处理吗？' }], 'internal')
    expect(ledger(target).活[0].等老板定).toContain('已打码')
    expect(ledger(target).活[0].等老板定).not.toContain('自填秘密值')
  })

  it('老板的消息还在排队时送达：清掉等老板定，但不算老板看过刚出的汇报', async () => {
    const { target, scheduler, runs } = await schedulerSetup()
    submit(scheduler, target, [{ 版本: 1, 操作: '派出', 标题: '做一件', 交代: '做', 方式: '只读' }])
    await until(() => runs.length === 1)
    submit(scheduler, target, [{ 版本: 1, 操作: '等老板定', 编号: 1 }], 'internal')
    const before = ledger(target).老板上次发话
    const queued = scheduler.begin(target, 'user')!
    scheduler.sent(queued, { queued: true })
    expect(ledger(target).活[0].等老板定).toBeUndefined()
    // 排队旧消息送达不更新「老板上次发话」：不能拿它证明老板看过刚出的汇报
    expect(ledger(target).老板上次发话).toBe(before)
    const live = scheduler.begin(target, 'user')!
    scheduler.sent(live)
    expect(ledger(target).老板上次发话).toBeTruthy()
    // 排队消息写着老板写下它的时刻：写的时候汇报已经出来了，就算看过
    const queuedAt = new Date(Date.now() + 1000).toISOString()
    const later = scheduler.begin(target, 'user')!
    scheduler.sent(later, { queued: true, queuedAt })
    expect(ledger(target).老板上次发话).toBe(queuedAt)
    // 手动补发一条更早写的旧消息，不能把时间倒退
    const old = scheduler.begin(target, 'user')!
    scheduler.sent(old, { queued: true, queuedAt: at(1) })
    expect(ledger(target).老板上次发话).toBe(queuedAt)
  })

  it('等老板定的编号不存在时退回执，不写坏台账', async () => {
    const { target, scheduler } = await schedulerSetup()
    submit(scheduler, target, [{ 版本: 1, 操作: '派出', 标题: '一号', 交代: '做', 方式: '只读' }])
    const turn = scheduler.begin(target, 'internal')!
    post(target, '标记.json', { 版本: 1, 操作: '等老板定', 编号: 99 })
    scheduler.finish(turn, { normal: true })
    expect(ledger(target).活[0].等老板定).toBeUndefined()
  })
})

describe('说明书里告诉员工怎么标、告诉帮手写进度', () => {
  it('派活说明有「等老板定」的稿子写法和分身的台账目录；帮手说明要求做完一段写一行进度', async () => {
    const { dispatchInstructions, childInstructions } = await import('../../src/main/tasks/instructions')
    const dispatch = dispatchInstructions('/tmp/甲/分身/某号', 'claude')
    expect(dispatch).toContain('等老板定')
    expect(dispatch).toContain('老板回话后自动取消')
    expect(dispatch).toContain('/tmp/甲/分身/某号/活/台账.json')
    const child = childInstructions('/tmp/甲', uuid(1), '会改', [])
    expect(child).toContain('进度：')
  })
})

it('待验收只给还在托盘、做完带页且完成后没发过话的任务，等你回答仍优先', async () => {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig())
  const page = path.join(root, '交付.html')
  fs.writeFileSync(page, '<h1>交付</h1>')
  const done = { 状态: '做完', 结束: at(10), 验收页: page, 未交代: true }
  writeBook(dir, [
    task(1, done),
    task(2, { ...done, 结束: at(5) }),
    task(3, { ...done, 等老板定: '发布吗？' }),
    task(4, { ...done, 验收页: path.join(root, '不存在.html') }),
    task(5, { ...done, 验收页: undefined, 内容: '验收页：' + page }),
    task(6, { ...done, 结束: at(5), 交代于: at(6), 未交代: false })
  ], { 老板上次发话: at(7) })
  const tray = await trayOf(dir)
  expect(tray?.任务.map(t => t.编号)).toEqual([3, 1, 2, 4, 5])
  expect(tray?.任务[0]?.状态).toBe('等你回答')
  expect(tray?.任务[2]).toMatchObject({ 状态: '做完', 验收页: page })
  expect(tray?.任务.filter(t => '待验收' in t && t.待验收).map(t => t.编号)).toEqual([1, 5])
})
