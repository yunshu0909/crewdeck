import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { maskKeys, protect } from '../../src/main/api-keys/mask'
import { hideText, scrubText, Secrets } from '../../src/main/conversation/redact'
import { readBook } from '../../src/main/tasks/ledger'
import { readTray } from '../../src/main/tasks/progress'
import type { TaskRequest, TaskRunResult } from '../../src/main/tasks/runner'
import { TaskScheduler, type TaskTarget } from '../../src/main/tasks/scheduler'
import { until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// #151 老板在保密题里填过的字，员工写进派活、接着说、跑命令时怎么收。打码规则用真的那一套（和 relay.scrubFor 同一算法）。

beforeEach(() => { vi.stubEnv('CREWDECK_TASKS', '1') })
const stops: Array<() => Promise<void>> = []
afterEach(async () => { for (const stop of stops.splice(0)) await stop(); vi.unstubAllEnvs() })

function setup(answers: Record<string, string>, { work = '', models = [] as string[], owner = false } = {}) {
  const { root } = tempPlace()
  const dir = writeEmployee(root, '甲', goodConfig({ 主脑: 'claude' }))
  const workDir = path.join(root, work || '项目')
  fs.mkdirSync(workDir, { recursive: true })
  const target: TaskTarget = { employee: '甲', dir, brain: 'claude', work: workDir, ...(owner ? { ownerId: '本人' } : {}) }
  const known = Object.fromEntries(Object.entries(answers).map(([who, a]) => { const s = new Secrets(); s.learn(a); return [who, s] }))
  const scrub = (who: string, text: string, mode?: 'reference' | '原话') => {
    const s = known[who]
    return maskKeys(!s ? text : mode ? scrubText(text, s) : hideText(text, s), mode === 'reference' ? mode : undefined)
  }
  const runs: Array<{ request: TaskRequest; end: (r: TaskRunResult) => void }> = []
  const runner = { run: vi.fn((request: TaskRequest) => new Promise<TaskRunResult>((end) => runs.push({ request, end }))), stop: vi.fn(), ready: () => true }
  const mark = vi.fn()
  const scheduler = new TaskScheduler(runner, { wake: vi.fn(), mark, scrub, knownModel: (name) => models.includes(name) })
  stops.push(() => scheduler.stopTaking())
  /** 交一轮稿，返回员工下一轮收到的全文。 */
  const submit = (...drafts: Array<Record<string, unknown> | [string, Record<string, unknown>]>) => {
    const turn = scheduler.begin(target, 'user')!
    scheduler.sent(turn)
    scheduler.context(turn)
    drafts.forEach((d, i) => { const [name, body] = Array.isArray(d) ? d : [`${i}.json`, d]; fs.writeFileSync(path.join(dir, '活/投稿', name), JSON.stringify({ 版本: 1, ...body })) })
    scheduler.finish(turn, { normal: true })
    const left = fs.readdirSync(path.join(dir, '活/投稿'))
    const next = scheduler.begin(target, 'internal')!
    const heard = scheduler.context(next)
    scheduler.finish(next, { normal: true })
    return { heard, left }
  }
  /** 老板没再发话，员工在内部轮又投一次。 */
  const again = (draft: Record<string, unknown>, normal = true) => {
    const turn = scheduler.begin(target, 'internal')!
    fs.writeFileSync(path.join(dir, '活/投稿/again.json'), JSON.stringify({ 版本: 1, ...draft }))
    scheduler.finish(turn, { normal })
    return fs.readdirSync(path.join(dir, '活/投稿'))
  }
  const disk = () => fs.readdirSync(path.join(dir, '活'), { recursive: true }).map((f) => path.join(dir, '活', String(f))).filter((f) => fs.statSync(f).isFile()).map((f) => fs.readFileSync(f, 'utf8')).join('\n')
  const everywhere = () => JSON.stringify([disk(), readTray(dir, 'claude'), runs.map((r) => r.request), mark.mock.calls])
  return { root, dir, workDir, runs, mark, submit, again, everywhere, book: () => readBook(dir) }
}

const send = (over: Record<string, unknown> = {}) => ({ 操作: '派出', 标题: '修导出', 交代: '照单子修', 方式: '会改', ...over })
const run = (over: Record<string, unknown> = {}) => ({ 操作: '跑命令', 种类: '测试', 标题: '跑一遍', 命令: 'true', ...over })

for (const secret of ['蓝鲸', 'K9x', 'Synthetic77']) {
  it.each<[string, Record<string, unknown>, string]>([
    ['派出标题', send({ 标题: `用 ${secret} 登录` }), '标题'],
    ['派出交代', send({ 交代: `口令是 ${secret} 。` }), '交代'],
    ['派出目录', send({ 目录: `/tmp/${secret}/项目` }), '目录'],
    ['派出模型', send({ 模型: secret }), '模型'],
    ['派出思考', send({ 模型: 'opus', 思考: secret }), '思考'],
    ['命令标题', run({ 标题: `试 ${secret}` }), '标题'],
    ['命令正文', run({ 命令: `echo ${secret}` }), '命令'],
    ['命令目录', run({ 目录: `/tmp/${secret}` }), '目录']
  ])(`规-01 ${secret} 在%s：整份不收，员工只听到是哪一栏`, (_name, draft, field) => {
    const s = setup({ 甲: secret })
    const { heard, left } = s.submit(draft)
    expect(s.book().活).toEqual([])
    expect(s.book().命令 ?? []).toEqual([])
    expect(s.runs).toEqual([])
    expect(heard).toContain(`「${field}」里有老板在保密题里填过的字`)
    expect(heard).not.toContain(secret)
    expect(left).toEqual([])
    expect(s.everywhere()).not.toContain(secret)
  })

  it(`规-01 ${secret} 在接着说：不重新排队，帮手收不到，原活不变`, async () => {
    const s = setup({ 甲: secret })
    s.submit(send())
    await until(() => s.runs.length === 1)
    s.runs[0]!.end({ normal: true, outcome: { 结果: '做完了', 一句: '好' }, text: '好了', exited: true, released: Promise.resolve() } as TaskRunResult)
    await until(() => s.book().活[0]?.状态 === '做完')
    const { heard } = s.submit(['续.json', { 操作: '接着说', 编号: 1, 内容: `再用 ${secret} 试` }])
    expect(heard).toContain('给编号 1 的「接着说」')
    expect(heard).toContain('「内容」里有老板在保密题里填过的字')
    expect(s.book().活[0]).toMatchObject({ 状态: '做完', 子轮: 1 })
    expect(s.runs).toHaveLength(1)
    expect(s.everywhere() + heard).not.toContain(secret)
  })

  it(`规-03 ${secret} 在写错的稿里：第一次退回给员工、再次退回记进对话，都没有原字`, () => {
    const s = setup({ 甲: secret })
    const bad = [
      ['a.json', { 操作: '派出', 标题: `${secret} 登录`, 方式: '会改' }], // 漏交代
      ['b.json', run({ 标题: `试 ${secret}`, 目录: '相对/目录' })],
      [`${secret}.json`, { 操作: '接着说', 编号: 1, 内容: '' }],
      ['d.json', { 操作: '没有这种', 标题: `${secret}` }]
    ] as Array<[string, Record<string, unknown>]>
    const first = s.submit(...bad)
    expect(first.heard.split('没派出去')).toHaveLength(5)
    expect(first.heard).not.toContain(secret)
    const turn = s.submit(...bad) // 老板又发过话，纠正机会重新算
    expect(turn.heard).not.toContain(secret)
    expect(JSON.stringify(s.mark.mock.calls)).not.toContain(secret)
  })
}

it('规-01 命令种类带短口令：不收', () => {
  const s = setup({ 甲: '蓝鲸' })
  expect(s.submit(run({ 种类: '试蓝鲸' })).heard).toContain('「种类」里有老板在保密题里填过的字')
  expect(s.everywhere()).not.toContain('蓝鲸')
})

it('动-01a 同一次发话里又带了一遍：记进对话的那句也没有原字', () => {
  const s = setup({ 甲: '蓝鲸' })
  s.submit(send({ 标题: '蓝鲸号', 交代: '口令 蓝鲸' }))
  expect(s.mark).not.toHaveBeenCalled()
  s.again(send({ 标题: '蓝鲸号', 交代: '还是蓝鲸' }))
  expect(s.mark.mock.calls[0]![1]).toContain('「［已打码］号」没派出去：「标题」里有老板在保密题里填过的字')
  expect(s.everywhere()).not.toContain('蓝鲸')
})

it('动-01b 几份一起投：只退带口令的，别的照收', () => {
  const s = setup({ 甲: '蓝鲸' })
  const { heard, left } = s.submit(send({ 标题: '好的一件' }), send({ 标题: '坏的一件', 交代: '口令蓝鲸' }), run())
  expect(s.book().活.map((t) => t.标题)).toEqual(['好的一件'])
  expect(s.book().命令).toHaveLength(1)
  expect(heard).toContain('「坏的一件」没派出去')
  expect(left).toEqual(['0.json', '2.json'])
})

it('规-02 进度、结果、等老板定照旧打码后收下；验收页路径带短口令也退回', () => {
  const s = setup({ 甲: '蓝鲸' })
  s.submit(send())
  const { left } = s.submit({ 操作: '进度', 编号: 1, 内容: '用蓝鲸试过了' }, { 操作: '等老板定', 编号: 1, 内容: '还用蓝鲸吗' }, { 操作: '进度', 编号: 1, 内容: '接着看' })
  expect(left).toEqual(['2.json'])
  expect(s.book().活[0]).toMatchObject({ 等老板定: '还用［已打码］吗' })
  expect(s.book().活[0]!.进度记录!.at(-1)!.一句).toBe('接着看')
  expect(JSON.stringify(s.book().活[0])).toContain('用［已打码］试过了')
})

it('规-02 验收页的路径带短口令：退回，不标做完', () => {
  const s = setup({ 甲: '蓝鲸' })
  s.submit(send())
  const page = path.join(s.root, '蓝鲸.html')
  fs.writeFileSync(page, '<p>')
  const file = path.join(s.dir, '活/台账.json'), book = JSON.parse(fs.readFileSync(file, 'utf8'))
  expect(book.活[0].状态).toMatch(/排队|在做/)
  const { heard, left } = s.submit({ 操作: '做完', 编号: 1, 结果: '好', 验收页: page })
  expect(heard).toContain('验收页')
  expect(left).toEqual([])
  expect(heard + s.everywhere()).not.toContain('蓝鲸')
})

it('规-03 版本写错、写坏了、文件名带着、这一轮被停下：稿件都当场删，别的稿留着', () => {
  const s = setup({ 甲: '蓝鲸' })
  const { heard, left } = s.submit(send({ 版本: 2, 交代: '用蓝鲸登' }), ['蓝鲸.json', send({ 标题: '名字带着', 版本: 2 })], ['坏.json', send({ 交代: '用\u84dd\u9cb8登', 方式: '乱写' })], send({ 标题: '好的' }))
  expect(left).toEqual(['3.json'])
  expect(s.book().活.map((t) => t.标题)).toEqual(['好的'])
  expect(heard + s.everywhere()).not.toContain('蓝鲸')
  expect(s.again(send({ 交代: '用蓝鲸登' }), false)).toEqual([])
})

it('规-04 分身派活：本人答过的、分身答过的都认', () => {
  const s = setup({ 甲: '蓝鲸', 本人: 'K9x' }, { owner: true })
  const { heard } = s.submit(send({ 标题: '一', 交代: '用 K9x 登' }), send({ 标题: '二', 交代: '用蓝鲸登' }), run({ 命令: 'echo K9x' }))
  expect(s.book().活).toEqual([])
  expect(s.book().命令 ?? []).toEqual([])
  expect(heard + s.everywhere()).not.toMatch(/蓝鲸|K9x/)
})

it('规-05 短口令只是长数字、长单词里的一截：照收', () => {
  const s = setup({ 甲: '123' })
  s.submit(send({ 交代: '看端口 51234' }), run({ 命令: 'echo 41235' }))
  expect(s.book().活).toHaveLength(1)
  expect(s.book().命令).toHaveLength(1)
})

for (const secret of ['demo', 'pin']) {
  it(`留-01 工作目录碰巧叫 ${secret}：不写目录、写了这个目录、命令和交代里提到它，都照收；别的目录带它才退`, () => {
    const s = setup({ 甲: secret }, { work: secret })
    s.submit(run(), run({ 标题: '二', 目录: s.workDir, 命令: `cd ${s.workDir}/子 && true` }), send({ 目录: s.workDir, 交代: `改 ${s.workDir}/a.ts` }))
    expect(s.book().命令).toHaveLength(2)
    expect(s.book().活).toHaveLength(1)
    s.submit(send({ 标题: '紧挨着写', 交代: `改${s.workDir}/a.ts，目录:${s.workDir}，cwd=${s.workDir}` }))
    expect(s.book().活).toHaveLength(2)
    const elsewhere = [`${s.workDir}/${secret}`, `${s.workDir}-${secret}`, `/other${s.workDir}`, `/备份${s.workDir}`, `/备份/${s.workDir}`]
    s.submit(...elsewhere.map((目录) => send({ 标题: '别处', 目录 })), send({ 标题: '网址', 交代: `打开 https://a.example${s.workDir}` }))
    expect(s.book().活).toHaveLength(2)
  })
}

it('动-02 口令和工作目录里的字一样：收过的进度稿、帮手的结案里照样不留；验收页在工作目录里的能打开', async () => {
  const s = setup({ 甲: 'pin' }, { work: 'pin' })
  s.submit(send())
  await until(() => s.runs.length === 1)
  expect(s.submit({ 操作: '进度', 编号: 1, 内容: `在改 ${s.workDir}/a.ts` }).left).toEqual([])
  const { request, end } = s.runs[0]!, file = path.join(s.dir, '活', request.uuid, '结案.json'), page = path.join(s.workDir, '验收.html')
  fs.writeFileSync(file, JSON.stringify({ 版本: 1, 结案: '做完', 内容: `改了 ${s.workDir}/a.ts`, 验收页: page }))
  end({ normal: true, outcome: { 结果: '做完了', 一句: '好' }, text: '好', exited: true, released: Promise.resolve() } as TaskRunResult)
  await until(() => s.book().活[0]?.状态 === '做完' && fs.readFileSync(file, 'utf8').includes('［已打码］'))
  expect(fs.readFileSync(file, 'utf8')).not.toMatch(/\bpin\b/)
  expect(s.book().活[0]!.验收页).toBe(page)
})

for (const secret of ['demo', 'pin']) {
  it(`留-01 工作目录碰巧叫 ${secret}：员工自己收尾，验收页放在里面照收；放在别处、路径里带它的退回`, async () => {
    const s = setup({ 甲: secret }, { work: secret })
    s.submit(send())
    const other = path.join(s.root, '别处', secret)
    fs.mkdirSync(other, { recursive: true })
    const [page, bad] = [s.workDir, other].map((dir) => { const file = path.join(dir, '验收.html'); fs.writeFileSync(file, '<p>'); return file }) as [string, string]
    await until(() => s.runs.length === 1)
    s.runs[0]!.end({ normal: false, outcome: { 结果: '出错停住', 一句: '停住了' }, text: '', exited: true, released: Promise.resolve() } as TaskRunResult)
    await until(() => s.book().活[0]?.状态 === '卡住')
    expect(s.submit({ 操作: '做完', 编号: 1, 结果: '好', 验收页: bad }).heard).toContain('验收页路径里像有保密值')
    s.submit({ 操作: '做完', 编号: 1, 结果: '好', 验收页: page })
    expect(s.book().活[0]).toMatchObject({ 状态: '做完', 验收页: page })
  })
}

it('留-02 模型和思考是大脑报过的名字：碰巧和口令一样也照收', () => {
  const s = setup({ 甲: 'opus\nhigh' }, { models: ['opus', 'high'] })
  s.submit(send({ 模型: 'opus', 思考: 'high' }))
  expect(s.book().活[0]).toMatchObject({ 模型: 'opus', 思考: 'high' })
})

it('留-04 存过的 API 密钥照旧：标题里打码收下，命令里退回', () => {
  const key = 'demo-stored-key-151'
  protect(key)
  const s = setup({ 甲: '蓝鲸' })
  const { heard } = s.submit(send({ 标题: `用 ${key}` }), run({ 命令: `echo ${key}` }))
  expect(s.book().活).toHaveLength(1)
  expect(s.book().命令 ?? []).toEqual([])
  expect(heard).toContain('$变量名')
  expect(heard + s.everywhere()).not.toContain(key)
})

it('动-02 帮手自己说出口令：结果和台账里都打码；交给帮手的打码办法认得本人和分身', async () => {
  const s = setup({ 甲: '蓝鲸', 本人: 'K9x' }, { owner: true })
  s.submit(send())
  await until(() => s.runs.length === 1)
  const { request, end } = s.runs[0]!
  expect(request.scrub!('蓝鲸和 K9x')).toBe('［已打码］和 ［已打码］')
  fs.writeFileSync(path.join(s.dir, '活', request.uuid, '结案.json'), JSON.stringify({ 版本: 1, 结案: '做完', 内容: '配置里是蓝鲸', 结果: '口令 K9x 能用', 验收页: '/tmp/蓝鲸.html' }))
  end({ normal: true, outcome: { 结果: '做完了', 一句: '好' }, text: '好', exited: true, released: Promise.resolve() } as TaskRunResult)
  await until(() => s.book().活[0]?.状态 === '做完')
  expect(s.book().活[0]).toMatchObject({ 内容: '配置里是［已打码］', 结果: '口令 ［已打码］ 能用' })
  expect(s.book().活[0]!.验收页).toBeUndefined()
  await until(() => !/蓝鲸|K9x/.test(s.everywhere()))
})

it('动-02 帮手收尾那一下台账没写进去：结果不能跟着口令一起丢，结案里留着遮过的那份', async () => {
  const s = setup({ 甲: '蓝鲸' })
  s.submit(send())
  await until(() => s.runs.length === 1)
  const { request, end } = s.runs[0]!, file = path.join(s.dir, '活', request.uuid, '结案.json')
  fs.writeFileSync(file, JSON.stringify({ 版本: 1, 结案: '做完', 内容: '用蓝鲸登上去了，导出修好了' }))
  const real = fs.renameSync
  let failed = false
  const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (!failed && String(to).endsWith('台账.json')) { failed = true; throw Object.assign(new Error('写不进去'), { code: 'EIO' }) }
    real(from, to)
  })
  end({ normal: true, outcome: { 结果: '做完了', 一句: '好' }, text: '好', exited: true, released: Promise.resolve() } as TaskRunResult)
  await until(() => s.book().活[0]?.状态 === '卡住' && !/蓝鲸/.test(s.everywhere()))
  spy.mockRestore()
  expect(JSON.parse(fs.readFileSync(file, 'utf8')).内容).toBe('用［已打码］登上去了，导出修好了')
})

it('留-01 帮手的结案里没有口令：原样留着', async () => {
  const s = setup({ 甲: '蓝鲸' })
  s.submit(send())
  await until(() => s.runs.length === 1)
  const { request, end } = s.runs[0]!, file = path.join(s.dir, '活', request.uuid, '结案.json')
  fs.writeFileSync(file, JSON.stringify({ 版本: 1, 结案: '做完', 内容: '好了' }))
  end({ normal: true, outcome: { 结果: '做完了', 一句: '好' }, text: '好', exited: true, released: Promise.resolve() } as TaskRunResult)
  await until(() => s.book().活[0]?.状态 === '做完')
  await new Promise((r) => setTimeout(r, 20))
  expect(fs.existsSync(file)).toBe(true)
})
