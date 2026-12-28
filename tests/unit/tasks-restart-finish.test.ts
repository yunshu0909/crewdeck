import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { TaskRequest, TaskRunResult } from '../../src/main/tasks/runner'
import type { TaskTarget } from '../../src/main/tasks/scheduler'
import { applyDraft, interruptForRestart, readBook, writeBook, type TaskBook } from '../../src/main/tasks/ledger'
import { maskKeys, protect } from '../../src/main/api-keys/mask'
import { TaskScheduler } from '../../src/main/tasks/scheduler'
import { connectivity, RESUME_PROMPT } from '../../src/main/connectivity'
import { requeueInterrupted, started } from '../../src/main/tasks/reconnect'
import { readTray } from '../../src/main/tasks/progress'
import { goodConfig, tempPlace, writeEmployee } from './helpers'
import { until } from './brain-helpers'

afterEach(() => vi.unstubAllEnvs())

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 7, 10, minutes, 0)).toISOString()

function task(n: number, over: Record<string, unknown> = {}) {
  return {
    编号: n, UUID: uuid(n), 标题: `第 ${n} 件`, 交代: '做这件事', 方式: '会改',
    状态: '在做', 子轮: 1, 已交给: 1, 顺序: n, ...over
  }
}

function seed(dir: string, tasks: unknown[], extra: Record<string, unknown> = {}) {
  fs.mkdirSync(path.join(dir, '活'), { recursive: true })
  fs.writeFileSync(path.join(dir, '活', '台账.json'), JSON.stringify({
    版本: 1, 内部已接: 0, 已纠正: false, ...extra, 活: tasks
  }, null, 2) + '\n')
}

const ledger = (dir: string) => readBook(dir).活

function post(target: TaskTarget, name: string, input: unknown) {
  const dir = path.join(target.dir, '活', '投稿')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, name), JSON.stringify(input))
}

function setup(scrub?: (employee: string, text: string, mode?: 'reference' | '原话') => string, gateRecovery = false) {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
  const target: TaskTarget = { employee: '甲', dir, brain: 'claude' }
  const runs: Array<{ request: TaskRequest; end: (r: TaskRunResult) => void }> = []
  let cleaning = gateRecovery
  let openRecover: () => void = () => {}
  const recovery = new Promise<void>((resolve) => { openRecover = () => { cleaning = false; resolve() } })
  if (!gateRecovery) openRecover()
  const runner = {
    run: vi.fn((request: TaskRequest) => new Promise<TaskRunResult>((end) => runs.push({ request, end }))),
    stop: vi.fn(),
    ready: () => true,
    cleaning: () => cleaning,
    recover: vi.fn(() => recovery)
  }
  const wake = vi.fn()
  const mark = vi.fn()
  const scheduler = new TaskScheduler(runner, { wake, mark, ...(scrub ? { scrub } : {}) })
  return { root, dir, target, runs, runner, wake, mark, scheduler, openRecover }
}

function turn(scheduler: TaskScheduler, target: TaskTarget, origin: 'user' | 'internal' = 'internal') {
  const t = scheduler.begin(target, origin)!
  if (origin === 'user') scheduler.sent(t)
  return t
}

function submit(scheduler: TaskScheduler, target: TaskTarget, posts: Array<[string, unknown]>, origin: 'user' | 'internal' = 'internal') {
  const t = turn(scheduler, target, origin)
  const material = scheduler.context(t)
  for (const [name, input] of posts) post(target, name, input)
  const accepted = scheduler.finish(t, { normal: true })
  return { t, material, accepted }
}

const done = (n: number, result: string, page?: string) => ({
  版本: 1, 操作: '做完', 编号: n, 结果: result, ...(page ? { 验收页: page } : {})
})

const trayOf = (dir: string) => readTray(dir, 'claude')

it('重启把在跑的活标成被打断，叫停的照撤掉收；托盘不报卡住', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
  seed(dir, [
    task(1, { 标题: '在做的', 子轮: 2, 已交给: 2 }),
    task(2, { 标题: '排着的', 状态: '排队' }),
    task(3, { 标题: '等员工的', 状态: '等员工回答', 内容: '选甲还是乙？' }),
    task(4, { 标题: '叫停又汇报过的', 停止: true, 交代于: at(0) }),
    task(5, { 标题: '叫停还没汇报的', 停止: true })
  ])
  const book = readBook(dir)
  expect(interruptForRestart(book)).toBe(true)
  writeBook(dir, book)
  const rows = readBook(dir).活
  expect(rows).toHaveLength(5)
  expect(rows[0]).toMatchObject({ 状态: '被打断', 子轮: 3 })
  expect(rows[0]!.内容).toContain('被重启打断')
  expect(rows[0]!.未交代).toBeUndefined()
  expect(rows[1]).toMatchObject({ 状态: '被打断' })
  expect(rows[1]!.未交代).toBeUndefined()
  expect(rows[2]).toMatchObject({ 状态: '被打断', 重启前: { 题面: '选甲还是乙？' } })
  expect(rows[3]).toMatchObject({ 状态: '不做了' })
  expect(rows[3]!.未交代).toBeUndefined()
  expect(rows[4]).toMatchObject({ 状态: '不做了', 未交代: true })

  const tray = await trayOf(dir)
  expect(tray.任务).toHaveLength(3)
  expect(tray.任务.map((t) => t.状态)).toEqual(['被打断', '被打断', '被打断'])
  for (const one of tray.任务) {
    expect(one.进度).toBe('被重启打断，等员工接着安排')
    expect(one.记录.map((r) => r.一句)).toContain('被重启打断')
  }
  expect(tray.任务.some((t) => t.状态 === '卡住')).toBe(false)
})

it('新旧台账都能读：现在被打断的、做完但历史上被打断过的都不让整本台账读不出', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
  seed(dir, [
    task(1, { 标题: '现在被打断的', 状态: '被打断', 内容: '被重启打断：接着说，或核对后投「做完」稿自己收尾' }),
    task(2, {
      标题: '做完了但历史上被打断过', 状态: '做完', 内容: '合进去了', 结果: '这件做完了', 结束: at(5),
      经过: [
        { 时间: at(0), 状态: '排队' },
        { 时间: at(1), 状态: '在做' },
        { 时间: at(2), 状态: '被打断' },
        { 时间: at(3), 状态: '在做' },
        { 时间: at(4), 状态: '做完' }
      ]
    }),
    task(3, { 标题: '排着的', 状态: '排队' })
  ])
  expect(ledger(dir)).toHaveLength(3)
  const tray = await trayOf(dir)
  expect(tray.任务.map((t) => t.状态).sort()).toEqual(['做完', '排着', '被打断'].sort())
  expect(tray.任务.find((t) => t.编号 === 2)?.记录.map((r) => r.一句)).toContain('被重启打断')
})

it('被打断的活能接着说回排队，也能投「做完」稿自己收尾，交代后老板发话收起', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { dir, target, scheduler, wake } = setup()
  seed(dir, [task(1, { 状态: '在做', 子轮: 1, 已交给: 1 })])
  const book = readBook(dir)
  interruptForRestart(book)
  writeBook(dir, book)

  const first = turn(scheduler, target)
  expect(scheduler.context(first)).toContain('被重启打断')
  expect(scheduler.context(first)).toContain('接着说')
  scheduler.finish(first, { normal: true })

  const page = path.join(dir, '验收页.html')
  fs.writeFileSync(page, '<html><body>验收</body></html>')
  wake.mockClear()
  const firstDone = submit(scheduler, target, [['做完.json', done(1, '这件已经核对合并', page)]])
  expect(firstDone.accepted).toBe(false)
  expect(ledger(dir)[0]).toMatchObject({
    状态: '做完', 结果: '这件已经核对合并', 验收页: page, 未交代: true
  })
  expect(wake).toHaveBeenCalled()
  const after = await trayOf(dir)
  expect(after.任务[0]).toMatchObject({ 状态: '做完', 进度: '这件已经核对合并', 验收页: page })

  const report = turn(scheduler, target)
  expect(scheduler.context(report)).toContain('还没向老板交代')
  post(target, '已交代.json', { 版本: 1, 操作: '已交代', 编号: 1 })
  scheduler.finish(report, { normal: true })
  const reported = ledger(dir)[0]!
  expect(reported).toMatchObject({ 状态: '做完', 交代于: expect.any(String) })
  expect('未交代' in reported).toBe(false)
  expect((await trayOf(dir)).任务).toHaveLength(1)

  const boss = turn(scheduler, target, 'user')
  scheduler.finish(boss, { normal: true })
  expect((await trayOf(dir)).任务).toEqual([])
})

it('同一轮「做完」和「已交代」都生效；做完没落成时已交代也退回，原待汇报标记保留', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { dir, target, scheduler } = setup()
  seed(dir, [
    task(1, { 标题: '能收尾的', 状态: '卡住', 内容: '跑不下去', 未交代: true }),
    task(2, { 标题: '别再动它', 状态: '卡住', 内容: '跑不下去', 未交代: true })
  ])
  const { material } = submit(scheduler, target, [
    ['1-坏做完.json', { 版本: 1, 操作: '做完', 编号: 2 }],
    ['2-跟着交代.json', { 版本: 1, 操作: '已交代', 编号: 2 }],
    ['3-做完.json', done(1, '已经核对合并')],
    ['4-已交代.json', { 版本: 1, 操作: '已交代', 编号: 1 }]
  ])
  // 内部轮先取资料：兜底汇报会先把待汇报标记清掉；这一条要真走到那条路径
  expect(material).toContain('还没向老板交代')
  const rows = ledger(dir)
  expect(rows[0]).toMatchObject({ 状态: '做完', 结果: '已经核对合并', 交代于: expect.any(String) })
  expect('未交代' in rows[0]!).toBe(false)
  expect(rows[1]).toMatchObject({ 状态: '卡住', 未交代: true })
  const next = turn(scheduler, target)
  const nextMaterial = scheduler.context(next)
  expect(nextMaterial).toContain('别再动它')
  expect(nextMaterial).toContain('还没向老板交代')
})

it('做完稿的验收页要本机现在能打开；缺结果、目录、不存在的页、不是 .html 都退回，原状态不动', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { root, dir, target, scheduler } = setup()
  seed(dir, [
    task(1, { 标题: '缺结果的', 状态: '卡住', 内容: '跑不下去' }),
    task(2, { 标题: '目录当页的', 状态: '卡住', 内容: '跑不下去' }),
    task(3, { 标题: '不存在的', 状态: '卡住', 内容: '跑不下去' }),
    task(4, { 标题: '不是页的', 状态: '卡住', 内容: '跑不下去' }),
    task(5, { 标题: '早就做完的', 状态: '做完', 内容: '交过了' })
  ])
  const folder = path.join(root, '资料')
  fs.mkdirSync(folder, { recursive: true })
  const html = path.join(root, '好页.htm')
  fs.writeFileSync(html, '<html></html>')
  const goodPage = path.join(root, '在做的也能打开的.html')
  fs.writeFileSync(goodPage, '<html></html>')
  submit(scheduler, target, [
    ['1.json', { 版本: 1, 操作: '做完', 编号: 1 }],
    ['2.json', done(2, '这页是目录', folder)],
    ['3.json', done(3, '这页不在', path.join(root, '没有.html'))],
    ['4.json', done(4, '不是网页', html)],
    ['5.json', done(5, '早就做完了', goodPage)]
  ])
  expect(ledger(dir).map((t) => t.状态)).toEqual(['卡住', '卡住', '卡住', '卡住', '做完'])
  const next = turn(scheduler, target)
  const material = scheduler.context(next)
  expect(material).toContain('结果')
  expect(material).toContain('验收页')
  expect(material).toContain('不能自己收成做完')

  const direct: TaskBook = {
    版本: 1, 内部已接: 0, 已纠正: false, 活: [task(9, { 状态: '在做' }) as never]
  }
  expect(() => applyDraft(direct, { 操作: '做完', 编号: 9, 结果: '还在做就抢着收尾' }, 1, false)).toThrow('不能自己收成做完')
})

it('做完稿的结果先过员工认得的保密值打码；验收页路径带保密值就退回', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const scrub = (_employee: string, text: string) => text.replaceAll('秘密口令', '***')
  const { root, dir, target, scheduler } = setup(scrub)
  seed(dir, [
    task(1, { 标题: '结果带密', 状态: '卡住', 内容: '跑不下去' }),
    task(2, { 标题: '路径带密', 状态: '卡住', 内容: '跑不下去' })
  ])
  const page = path.join(root, '秘密口令-验收页.html')
  fs.writeFileSync(page, '<html></html>')
  submit(scheduler, target, [
    ['1.json', done(1, '成果里有秘密口令这一串')],
    ['2.json', done(2, '另一次的成果', page)]
  ])
  const rows = ledger(dir)
  expect(rows[0]).toMatchObject({ 状态: '做完', 结果: '成果里有***这一串' })
  expect(rows[0]!.内容).not.toContain('秘密口令')
  expect(rows[1]).toMatchObject({ 状态: '卡住' })
  expect(fs.readFileSync(path.join(dir, '活', '台账.json'), 'utf8')).not.toContain('秘密口令')
  const next = turn(scheduler, target)
  expect(scheduler.context(next)).toContain('保密值')
})

it('上次异常退出的旧帮手还在收尾时，新帮手不先起', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { dir, target, scheduler, runner, runs, openRecover } = setup(undefined, true)
  seed(dir, [task(1, { 状态: '被打断', 子轮: 2, 已交给: 1, 内容: '被重启打断：接着说，或核对后投「做完」稿自己收尾' })])
  submit(scheduler, target, [['接着.json', { 版本: 1, 操作: '接着说', 编号: 1, 内容: '接着核对' }]])
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(runner.run).not.toHaveBeenCalled()
  openRecover()
  await until(() => runs.length === 1)
  expect(runs).toHaveLength(1)
})

it('等旧帮手收尾时这件被撤了，等待结束后不再起新帮手，也不误报存不下', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { dir, target, scheduler, runner, mark, openRecover } = setup(undefined, true)
  seed(dir, [task(1, { 状态: '被打断', 子轮: 2, 已交给: 2 })])
  submit(scheduler, target, [['接着.json', { 版本: 1, 操作: '接着说', 编号: 1, 内容: '接着核对' }]])
  await Promise.resolve()
  // 旧帮手还在收尾，员工又说这件先别做
  submit(scheduler, target, [['撤.json', { 版本: 1, 操作: '撤掉', 编号: 1 }]], 'user')
  expect(ledger(dir)[0]).toMatchObject({ 状态: '不做了' })
  openRecover()
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(runner.run).not.toHaveBeenCalled()
  expect(mark).not.toHaveBeenCalledWith(target, expect.stringContaining('结果暂时存不下'))
  expect(ledger(dir)[0]).toMatchObject({ 状态: '不做了' })
})

it('认得出的坏「做完」稿不占八份名额，缺版本也认得出它想收哪件', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { dir, target, scheduler } = setup()
  seed(dir, [task(1, { 标题: '还卡着的', 状态: '卡住', 内容: '跑不下去', 未交代: true })])
  const posts: Array<[string, unknown]> = [
    ['00-缺版本.json', { 操作: '做完', 编号: 1, 结果: '这条应该先被退回' }],
    ['01-缺结果.json', { 版本: 1, 操作: '做完', 编号: 1 }]
  ]
  for (let i = 1; i <= 8; i++) posts.push([`1${i}.json`, { 版本: 1, 操作: '派出', 标题: `第 ${i} 件活`, 交代: '做', 方式: '只读' }])
  posts.push(['99-已交代.json', { 版本: 1, 操作: '已交代', 编号: 1 }])
  submit(scheduler, target, posts, 'user')
  const rows = ledger(dir)
  expect(rows.filter((t) => t.标题 !== '还卡着的')).toHaveLength(8)
  expect(rows.find((t) => t.编号 === 1)).toMatchObject({ 状态: '卡住', 未交代: true })
})

it('老板先发别的消息时，被打断的活不会被算成已结束，收轮后再叫一次内部轮', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { dir, target, scheduler, wake } = setup()
  seed(dir, [task(1, { 状态: '被打断', 子轮: 2, 已交给: 2, 内容: '被重启打断：接着说，或核对后投「做完」稿自己收尾' })])
  const boss = turn(scheduler, target, 'user')
  expect(scheduler.context(boss)).toContain('被重启打断')
  scheduler.finish(boss, { normal: true })
  expect(wake).toHaveBeenCalled()
  const internal = turn(scheduler, target, 'internal')
  const material = scheduler.context(internal)
  expect(material).toContain('被打断')
  expect(material).toContain('被重启打断')
  expect(material).not.toContain('另有 1 件已结束')
})

it('老板那一轮顺手接了被打断的活，就不再额外叫内部轮', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { dir, target, scheduler, wake } = setup()
  seed(dir, [task(1, { 状态: '被打断', 子轮: 2, 已交给: 2, 内容: '被重启打断：接着说，或核对后投「做完」稿自己收尾' })])
  const { accepted } = (() => {
    const t = turn(scheduler, target, 'user')
    scheduler.context(t)
    post(target, '接着.json', { 版本: 1, 操作: '接着说', 编号: 1, 内容: '接着做' })
    return { accepted: scheduler.finish(t, { normal: true }) }
  })()
  expect(accepted).toBe(false)
  expect(ledger(dir)[0]!.状态).not.toBe('被打断')
  expect(wake).not.toHaveBeenCalled()
})

it('老台账停在 6 件上：被打断的和卡住的都能接着说，不等老板发话', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { dir, target, scheduler } = setup()
  seed(dir, [
    task(1, { 标题: '被打断的', 状态: '被打断', 子轮: 2, 已交给: 2 }),
    task(2, { 标题: '卡住的', 状态: '卡住', 内容: '跑不下去', 未交代: true })
  ], { 内部已接: 6 })
  submit(scheduler, target, [
    ['1.json', { 版本: 1, 操作: '接着说', 编号: 1, 内容: '接着做' }],
    ['2.json', { 版本: 1, 操作: '接着说', 编号: 2, 内容: '也接着做' }]
  ])
  const rows = ledger(dir)
  expect(['排队', '在做']).toContain(rows[0]!.状态)
  expect(rows[0]!.待续).toContain('接着做')
  expect(['排队', '在做']).toContain(rows[1]!.状态)
  expect(rows[1]!.待续).toContain('也接着做')
  expect(scheduler.context(turn(scheduler, target))).not.toContain('等老板发话')
})

it('从还认 ZCode 的版本升级时，重启前叫停的 ZCode 活照撤单结案，不标回卡住', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { dir, target, scheduler } = setup()
  seed(dir, [
    task(1, { 标题: '叫停已汇报', 状态: '在做', 大脑: 'zcode', 停止: true, 交代于: at(0) }),
    task(2, { 标题: '叫停没汇报', 状态: '在做', 大脑: 'zcode', 停止: true })
  ])
  scheduler.recover([target])
  const rows = ledger(dir)
  expect(rows[0]).toMatchObject({ 状态: '不做了' })
  expect(rows[0]!.未交代).toBeUndefined()
  expect(rows[1]).toMatchObject({ 状态: '不做了', 未交代: true })
  expect(rows.some((t) => t.状态 === '卡住')).toBe(false)
})

it('重启记录存不下时，老板发话也不把没落盘的状态交给员工；写入恢复后第一轮才看到被打断', async () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { dir, target, runner, wake, mark } = setup()
  seed(dir, [task(1, { 标题: '在做的一件', 状态: '在做' })])
  const restarted = new TaskScheduler(runner, { wake, mark })
  const live = path.join(dir, '活')
  fs.chmodSync(live, 0o500)
  try {
    restarted.recover([target])
    expect(wake).not.toHaveBeenCalled()
    const blocked = restarted.begin(target, 'user')!
    expect(restarted.context(blocked)).toContain('暂时存不下')
    expect(restarted.context(blocked)).not.toContain('被重启打断')
    expect(restarted.finish(blocked, { normal: true })).toBe(false)
    // 磁盘上还是重启前的样子，托盘也照旧
    expect(JSON.parse(fs.readFileSync(path.join(live, '台账.json'), 'utf8')).活[0].状态).toBe('在做')
  } finally {
    fs.chmodSync(live, 0o700)
  }
  const after = restarted.begin(target, 'user')!
  expect(restarted.context(after)).toContain('被重启打断')
  restarted.finish(after, { normal: true })
  expect(ledger(dir)[0]!.状态).toBe('被打断')
})
it('做完稿里的验收页保留同名目录，结果里的短值仍打码', () => {
  vi.stubEnv('CREWDECK_TASKS', '1')
  const { root, dir, target, scheduler } = setup((_, text, mode) => maskKeys(text, mode === 'reference' ? mode : undefined))
  const folder = 'code'
  protect(folder)
  seed(dir, [task(1, { 状态: '卡住' })])
  const page = path.join(root, folder, '验收页.html')
  fs.mkdirSync(path.dirname(page), { recursive: true })
  fs.writeFileSync(page, '<html></html>')
  submit(scheduler, target, [['1.json', done(1, folder, page)]])
  expect(ledger(dir)[0]).toMatchObject({ 状态: '做完', 验收页: page, 结果: '••••（已打码）' })
})

it('断网重启先记打断，联网后同一编号接原会话和未开工的活，完成和撤回不重跑', () => {
  const { dir, target, scheduler, runs, wake } = setup()
  const session = { brain: 'claude', id: '手头的会话' }
  seed(dir, [
    task(1, { 会话: session, 状态: '排队', 等联网: '续接', 待续: RESUME_PROMPT }),
    task(2, { 状态: '排队', 等联网: '开工' }),
    task(3, { 状态: '做完' }),
    task(4, { 停止: true, 交代于: at(4) })
  ])
  const blocked = vi.spyOn(connectivity, 'blocked', 'get').mockReturnValue(true)
  try {
    scheduler.recover([target])
    expect(ledger(dir).map(t => t.状态)).toEqual(['被打断', '被打断', '做完', '不做了'])
    expect(wake).not.toHaveBeenCalled()
    expect(runs).toHaveLength(0)
    blocked.mockReturnValue(false)
    scheduler.networkChanged()
    scheduler.networkChanged()
    expect(runs.map(r => r.request)).toMatchObject([
      { uuid: uuid(1), resume: session, prompt: RESUME_PROMPT }, { uuid: uuid(2), prompt: '做这件事' }
    ])
  } finally { blocked.mockRestore() }
})

it('断网重启接原会话时保留员工追加的原话，连续重启也只提醒核对一次', () => {
  const { dir } = setup()
  const session = { brain: 'claude', id: 's1' }
  const reply = '员工接着说：再补一张图表'
  seed(dir, [task(1, { 状态: '在做', 会话: session, 待续: reply })])
  const book = readBook(dir)
  for (let restart = 0; restart < 2; restart++) {
    if (restart) {
      started(book.活[0]!)
      book.活[0]!.状态 = '在做'
    }
    expect(interruptForRestart(book, true)).toBe(true)
    requeueInterrupted(book)
    expect(book.活[0]).toMatchObject({
      状态: '排队', 会话: session, 待续: `${RESUME_PROMPT}\n重启前的续话（可能已经送达，先核对）：${reply}`
    })
  }
})
