import { currentPage, initPage } from '../../src/main/memory/long-page'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { afterEach, expect, it } from 'vitest'
import { type Brain, type BrainEvent, type StartOptions } from '../../src/main/brains/types'
import { findClone } from '../../src/main/clones/store'
import { appendEntry } from '../../src/main/conversation/log'
import { acceptGuard } from '../../src/main/employees/guard'
import { parsePick } from '../../src/main/provider/guard'
import { Relay } from '../../src/main/relay'
import { TaskScheduler } from '../../src/main/tasks/scheduler'
import { applyDraft, readBook, writeBook } from '../../src/main/tasks/ledger'
import type { BrainId } from '../../src/shared/types'
import { until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length) cleanups.pop()!()
})

function rehearsal(parent = false, tasks?: TaskScheduler) {
  const place = tempPlace()
  const project = path.join(place.root, '工作区', '演练项目')
  fs.mkdirSync(project, { recursive: true })
  execFileSync('git', ['init', '-q', project])
  const owner = writeEmployee(place.root, '甲', goodConfig({ 工作目录: parent ? path.dirname(project) : project, 能换成: ['claude', 'dsh'] }))
  acceptGuard(place, '甲')
  initPage(owner)
  const sent: Array<{ id: string; brain: BrainId; input: string }> = []
  const writePage = (note: string) => fs.appendFileSync(path.join(owner, '记忆/长期要记的.md'), '- **演练**：' + note + '\n')
  let reply = ''
  let fail = false
  let drafts = 0
  const openings: Array<{ id: string; instructions: string }> = []
  type Segment = (emit: (e: BrainEvent) => void) => void
  let segment: Segment | undefined
  const startRelay = () => new Relay(place, (id, kind) => {
    let event: (e: BrainEvent) => void = () => undefined
    let handoff = ''
    let pick: ReturnType<typeof parsePick>
    return {
      id: kind,
      get provider() { return pick?.providerId },
      get providerModel() { return pick?.modelName },
      async open() { return { 脑: kind, 程序: '演练', 版本: '', 登录: '演练', 计费: '不知道', 模型: '演练模型' } },
      async start(options: StartOptions) {
        if (kind === 'claude') pick = parsePick(options.模型)
        openings.push({ id, instructions: options.instructions })
        handoff = options.handoffPending ?? (options.resume ? '' : await options.prepareHandoffIfNew?.() ?? options.handoffIfNew ?? '')
        return { sessionId: options.resume ?? randomUUID(), resumed: !!options.resume }
      },
      async draftHandoff() { drafts++; return undefined },
      async send(input) {
        sent.push({ id, brain: kind, input: handoff ? handoff + '\n\n' + input : input })
        const turnId = randomUUID()
        const emitSegment = segment
        segment = undefined
        const broken = fail
        const message = reply
        fail = false
        reply = ''
        setTimeout(() => {
          event({ t: 'turn-start', turnId })
          emitSegment?.(event)
          if (broken) {
            event({ t: 'turn-end', turnId, 状态: '失败', 错误: '演练中断' })
            return
          }
          if (message) event({ t: 'say', itemId: turnId, text: message })
          handoff = ''
          event({ t: 'turn-end', turnId, 状态: '完成' })
        }, 0)
        return { turnId }
      },
      async interrupt() {},
      answer() {},
      close() {},
      onEvent(fn) { event = fn }
    } satisfies Brain
  }, () => undefined, { tasks })
  let running = startRelay()
  cleanups.push(() => {
    running.shutdown()
    fs.rmSync(place.root, { recursive: true, force: true })
    fs.rmSync(place.state, { recursive: true, force: true })
  })
  async function send(text: string, opts: { id?: string; reply?: string; page?: string; fail?: boolean; answer?: number; segment?: Segment } = {}) {
    const id = opts.id ?? '甲'
    reply = opts.reply ?? '演练回执'
    segment = emit => {
      if (opts.page) writePage(opts.page)
      opts.segment?.(emit)
    }
    fail = opts.fail ?? false
    const before = performance.now()
    await running.send(id, text, undefined, undefined, opts.answer ? { 答题: opts.answer } : undefined)
    await until(() => running.status(id) === '空闲')
    const input = sent.at(-1)!.input
    if (process.env.CREWDECK_CONTINUITY_MEASURE === '1') fs.writeSync(1, '样本 ' + JSON.stringify({
      text, brain: sent.at(-1)!.brain, bytes: Buffer.byteLength(input), ms: performance.now() - before,
      drafts, fail: !!opts.fail, hits: ['隔日校对', '换脑时新到的材料', '分身已交材料', '官方资料', '第三方交付资料', '终端额外完成'].filter(x => input.includes(x))
    }) + '\n')
    return input
  }
  const createTask = (title: string, dir = owner, cwd = project) => {
    const book = readBook(dir)
    const task = applyDraft(book, { 操作: '派出', 标题: title, 交代: '只在演练项目校对', 目录: cwd, 方式: '只读' }, book.活.length + 1, false)
    task.状态 = '做完'
    task.结束 = new Date().toISOString()
    task.结果 = '复查记录已收到'
    writeBook(dir, book)
    return task
  }
  const delivery = async (name: string, opts: { id?: string; file?: string; prefix?: string } = {}) => {
    const file = path.join(project, opts.file ?? name + '.md')
    fs.writeFileSync(file, name)
    await send('给我 ' + name, { id: opts.id, reply: (opts.prefix ?? '交给你 ') + '[' + name + '](' + file + ')' })
    return file
  }
  return {
    place, get running() { return running }, owner, project, send, createTask, delivery, sent, drafts: () => drafts,
    openings, restart() { running.shutdown(); running = startRelay() }
  }
}

it('用例 01、03、08，十件已知工作与压缩不可见下主动查找，外部终端证据未知', async () => {
  const w = rehearsal()
  for (const name of ['流程校核单', '对比图稿', '演示页稿']) await w.delivery(name)
  const tasks = ['独立校核', '证据汇总', '补录来源', '核对进度', '整理清单', '检查归档', '复核产物']
  for (const name of tasks) w.createTask(name)
  fs.writeFileSync(path.join(w.project, '终端额外完成.txt'), '无 Crewdeck 来源')
  const start = performance.now()
  const input = await w.send('查工作记录')
  const expected = [...tasks, '流程校核单', '对比图稿', '演示页稿']
  const found = expected.filter((name) => input.includes(name))
  if (process.env.CREWDECK_CONTINUITY_MEASURE === '1') {
    fs.writeSync(1, JSON.stringify({
      场景: '十件已知工作回查',
      已定位: found.length,
      漏报: expected.length - found.length,
      外部终端误报: Number(input.includes('终端额外完成')),
      输入多出字节: Buffer.byteLength(input) - Buffer.byteLength('查工作记录'),
      额外交接代写请求: w.drafts(),
      替身整轮毫秒: performance.now() - start
    }) + '\n')
  }
  for (const name of expected) expect.soft(input).toContain(name)
  expect.soft(input).toContain('曾提供链接')
  expect.soft(input).toContain('未知')
  expect.soft(input).not.toContain('终端额外完成')
  expect.soft(w.drafts()).toBe(0)
})

it('用例 02，同一会话确认后只补变化，无变化完全原样', async () => {
  const w = rehearsal()
  await w.send('开始演练')
  w.createTask('隔日校对')
  expect.soft(await w.send('接着做')).toContain('隔日校对')
  expect.soft(await w.send('接着做')).toBe('接着做')
})

it('用例 04、06，换脑并切回，只有确认收到才推进', async () => {
  const w = rehearsal()
  await w.send('开始演练')
  await w.running.switchBrain('甲', 'claude')
  const clone = w.running.openClone('甲')
  w.createTask('换脑时新到的材料', findClone(w.place, clone).dir)
  const first = await w.send('接着做', { fail: true })
  const retry = await w.send('接着做')
  for (const input of [first, retry]) expect.soft(input.match(/换脑时新到的材料/g)).toHaveLength(1)
  expect.soft(await w.send('继续')).toBe('继续')
  await w.running.switchBrain('甲', 'codex')
  expect.soft(await w.send('回到上件事')).toContain('换脑时新到的材料')
  expect.soft(w.sent.at(-1)?.brain).toBe('codex')
})

it('用例 05、10，同号任务和已关分身的来源仍可查，其他项目和员工不进入', async () => {
  const w = rehearsal()
  const other = path.join(w.place.root, '另一份', '演练项目')
  fs.mkdirSync(other, { recursive: true })
  const colleague = writeEmployee(w.place.root, '乙', goodConfig({ 工作目录: w.project }))
  const clone = w.running.openClone('甲')
  const c = findClone(w.place, clone)
  w.createTask('本人编号一')
  w.createTask('分身编号一', c.dir)
  await w.delivery('分身已交材料', { id: clone })
  w.createTask('同名项目的私有标记', c.dir, other)
  w.createTask('其他员工的私有标记', colleague)
  await w.running.closeClone(clone, 'now')
  const input = await w.send('查工作记录')
  for (const s of ['本人编号一', '分身编号一', '分身已交材料']) expect.soft(input).toContain(s)
  expect.soft(input).not.toContain('同名项目的私有标记')
  expect.soft(input).not.toContain('其他员工的私有标记')
})

it('用例 07，可区分路径覆盖和引用，删除来源后重建不恢复', async () => {
  const w = rehearsal()
  await w.delivery('初版材料', { file: '文件.md' })
  await w.delivery('二版材料', { file: '文件.md' })
  await w.delivery('参考资料', { prefix: '参考 ' })
  appendEntry(w.owner, '你', '过去同意安装的独有标记')
  const clone = w.running.openClone('甲')
  const query = await w.send('查工作记录', { id: clone })
  expect.soft(query.match(/文件\.md/g)?.length ?? 0).toBeGreaterThanOrEqual(2)
  expect.soft(query).toContain('已变化')
  expect.soft(query).not.toContain('参考资料')
  expect.soft(query).not.toContain('过去同意安装的独有标记')
  fs.rmSync(path.join(w.owner, '对话', '0001.jsonl'))
  const after = await w.send('查工作记录', { id: clone })
  expect.soft(after).not.toContain('文件.md')
})

it('用例 10，超额公开缺口，坏源不阻塞普通发话', async () => {
  const w = rehearsal()
  await w.send('演练开始')
  for (let i = 0; i < 72; i++) w.createTask('批量条目 ' + String(i).padStart(2, '0') + ' 查阅用')
  const input = await w.send('查工作记录')
  expect.soft(input).toMatch(/还有\s*\d+\s*条/)
  expect.soft(input).toContain('查工作记录')
  fs.writeFileSync(path.join(w.owner, '活', '台账.json'), '损坏')
  const degraded = await w.send('继续发话')
  expect.soft(degraded).toContain('继续发话')
  expect.soft(degraded).toContain('未核实')
})

it.each([['dsh', 'example/private-model'], ['claude', 'deepseek/deepseek-flash']] as const)(
  '用例 09，%s 第三方回合可查官方历史，回到官方后可查第三方交付', async (kind, model) => {
    const w = rehearsal()
    await w.send('演练开始')
    const clone = w.running.openClone('甲')
    await w.delivery('官方资料', { id: clone })
    await w.running.switchBrain('甲', kind, { 模型: model })
    const thirdParty = await w.send('查工作记录')
    expect.soft(thirdParty).toContain('官方资料')
    expect.soft(thirdParty).toContain('工作接续')
    await w.delivery('第三方交付资料')
    expect(await w.send('查工作记录', { id: clone })).toContain('第三方交付资料')
    await w.running.switchBrain('甲', 'codex')
    const back = await w.send('查工作记录')
    expect.soft(back).toContain('官方资料')
    expect.soft(back).toContain('第三方交付资料')
  })

it('同项目共享后台活不按供应商过滤，本人、分身和换脑后都能接续，旧隔离活不回流', async () => {
  const w = rehearsal()
  const book = readBook(w.owner)
  const done = (标题: string, 大脑: BrainId, 模型?: string) => {
    const task = applyDraft(book, {
      操作: '派出', 标题, 大脑, 模型, 交代: '核对演练项目', 目录: w.project, 方式: '只读'
    }, book.活.length + 1, false)
    task.实际大脑 = 大脑
    task.状态 = '做完'
    task.已交给 = task.子轮
    task.交代于 = task.结束 = new Date().toISOString()
    expect(task.接续共享).toBe(true)
    return task
  }
  done('DSH调研任务', 'dsh')
  done('千帆核对任务', 'dsh', 'baiduqianfan/deepseek-flash')
  done('DeepSeek点名任务', 'claude', 'deepseek/deepseek-flash')
  done('Codex对照任务', 'codex')
  const old = done('隔离期旧任务', 'claude', 'deepseek/deepseek-flash')
  delete old.接续共享
  const limited = done('旧限用任务', 'dsh')
  limited.接续限用 = true
  delete limited.接续共享
  delete limited.接续项目
  writeBook(w.owner, book)
  const check = (input: string) => {
    for (const title of ['DSH调研任务', '千帆核对任务', 'DeepSeek点名任务', 'Codex对照任务']) {
      expect.soft(input).toContain('「' + title + '」台账标记做完')
    }
    expect.soft(input).not.toMatch(/隔离期旧任务|旧限用任务/)
  }
  check(await w.send('接着上次的工作'))
  check(await w.send('查工作记录'))
  const clone = w.running.openClone('甲')
  check(await w.send('查工作记录', { id: clone }))
  const filtered = await w.send('查工作记录 大脑=dsh', { id: clone })
  expect.soft(filtered).toContain('DSH调研任务')
  expect.soft(filtered).toContain('千帆核对任务')
  expect.soft(filtered).not.toMatch(/DeepSeek点名任务|Codex对照任务|旧限用任务/)
  await w.running.switchBrain('甲', 'claude', { 模型: 'deepseek/deepseek-flash' })
  check(await w.send('查接续记录'))
  expect(w.sent.at(-1)?.brain).toBe('claude')
})

it('用例 11，父目录不推断项目，明确指定其下的仓库才核对', async () => {
  const w = rehearsal(true)
  const other = path.join(path.dirname(w.project), '乙仓')
  execFileSync('git', ['init', '-q', other])
  w.createTask('乙仓独有', w.owner, other)
  w.createTask('甲仓独有')
  expect.soft(await w.send('接着做')).toBe('接着做')
  expect.soft(await w.send('查接续记录')).toContain('未知')
  const input = await w.send('查接续记录 项目=' + w.project)
  expect.soft(input).toContain('甲仓独有')
  expect.soft(input).not.toContain('乙仓独有')
  expect.soft(await w.send('继续')).toBe('继续')
})

it('用例 12，续页取全，不把未送条目标为已读', async () => {
  const w = rehearsal()
  const names = Array.from({ length: 65 }, (_, i) => '演练项目交付' + String(i).padStart(3, '0'))
  names.forEach(name => w.createTask(name))
  for (let pass = 0; pass < 2; pass++) {
    const seen: string[] = []
    for (let page = 0; page < 20; page++) {
      const input = await w.send((page ? '继续' : '') + '查工作记录')
      seen.push(...input.match(/演练项目交付\d{3}/g) ?? [])
      if (!input.includes('还有')) break
    }
    expect.soft(seen.sort()).toEqual(names)
  }
  expect.soft(await w.send('接着聊')).toBe('接着聊')
})

it('用例 13，分身和大脑过滤，文件删除和敏感内容', async () => {
  const w = rehearsal()
  const id = w.running.openClone('甲')
  const file = await w.delivery('分身报告', { id })
  fs.rmSync(file)
  await w.delivery('临时稿', { file: '临时.tmp' })
  await w.delivery('旧授权', { prefix: '老板已同意发布，交给你 ' })
  await w.delivery('私聊', { prefix: '私密，交给你 ' })
  const input = await w.send('查接续记录 分身=2 大脑=codex')
  expect.soft(input).toContain('分身报告')
  expect.soft(input).toContain('缺失')
  expect.soft(await w.send('查接续记录 大脑=claude')).not.toContain('分身报告')
  expect.soft(await w.send('查接续记录 日期=2000-01-01')).not.toContain('分身报告')
  expect.soft(await w.send('查工作记录')).not.toMatch(/临时.tmp|旧授权|私聊|同意发布/)
})

it('用例 13，停用后不追加，恢复后仍能补齐', async () => {
  const w = rehearsal()
  await w.send('开始')
  w.createTask('没有漏掉')
  for (const key of ['CREWDECK_CONTINUITY', 'CREWDECK_CONTINUITY_RESUME']) {
    const previous = process.env[key]
    try {
      process.env[key] = '0'
      expect.soft(await w.send('继续')).toBe('继续')
    } finally {
      if (previous === undefined) delete process.env[key]
      else process.env[key] = previous
    }
  }
  expect.soft(await w.send('继续')).toContain('没有漏掉')
})

it('用例 02、10，台账现查、撤销、送达记录损坏，恢复后不再补', async () => {
  const w = rehearsal()
  w.createTask('核对当前状态')
  expect(await w.send('查接续记录')).toContain('台账标记做完')
  const book = readBook(w.owner)
  book.活[0]!.状态 = '卡住'
  writeBook(w.owner, book)
  expect(await w.send('接着做')).toContain('台账标记卡住')
  const folder = path.join(w.place.state, '工作接续')
  fs.writeFileSync(path.join(folder, fs.readdirSync(folder)[0]!), '坏记录')
  const input = await w.send('继续')
  expect(input).toContain('未核实')
  expect(input).toContain('核对当前状态')
  expect(await w.send('继续')).toBe('继续')
  book.活[0]!.状态 = '不做了'
  writeBook(w.owner, book)
  expect(await w.send('查接续记录')).not.toContain('核对当前状态')
})

it('用例 09，例行回合不读取也不写回接续，接着聊仍能找到本人工作', async () => {
  const w = rehearsal()
  await w.send('开始')
  w.createTask('例行回合不补')
  await w.running.send('甲', '例行演练', undefined, { 事: '核对', 时刻: '10:00' })
  await until(() => w.running.status('甲') === '空闲')
  expect(w.sent.at(-1)?.input).not.toContain('例行回合不补')
  expect(await w.send('继续')).toContain('例行回合不补')
})

it('用例 07，列表交付识别段落，参考文件名、引用、代码和失败轮不能带入', async () => {
  const w = rehearsal()
  const link = (name: string) => {
    const file = path.join(w.project, name + '.md')
    fs.writeFileSync(file, name)
    return '[' + name + '](' + file + ')'
  }
  await w.send('交两份材料', { reply: [
    '已完成，交付物如下：', '', '- ' + link('列表甲稿'), '- ' + link('列表乙稿'),
    '', '其它说明', link('交付物参考以外'), '> 交付 ' + link('引用段落'),
    '```', '交付 ' + link('代码片段'), '```', link('文件名含交付')
  ].join('\n') })
  await w.send('下一轮', { reply: '交给你 ' + link('中断轮'), fail: true })
  const input = await w.send('查接续记录')
  expect(input).toContain('列表甲稿')
  expect(input).toContain('列表乙稿')
  expect(input).not.toMatch(/其它说明|文件名含交付|引用段落|代码片段|中断轮/)
})

it('用例 07，答题后正常交付也可查', async () => {
  const w = rehearsal()
  await w.send('开始')
  const file = path.join(w.project, '答题后材料.md')
  fs.writeFileSync(file, '内容')
  await w.send('选 A', { answer: 1, reply: '交给你 [选定材料](' + file + ')' })
  expect(await w.send('查工作记录')).toContain('答题后材料')
})

it('用例 11，父目录交付两仓文件，按仓库查，未知归属不带入', async () => {
  const w = rehearsal(true)
  const parent = path.dirname(w.project)
  const second = path.join(parent, '乙仓')
  execFileSync('git', ['init', '-q', second])
  const links = [w.project, second, parent].map((dir, i) => {
    const file = path.join(dir, '多仓报告' + i + '.md')
    fs.writeFileSync(file, '内容')
    return '[报告](' + file + ')'
  })
  await w.send('整理', { reply: '交给你 ' + links.join(' ') })
  expect(await w.send('接着做')).toBe('接着做')
  const a = await w.send('查接续记录 项目=' + w.project)
  const b = await w.send('查接续记录 项目=' + second)
  expect(a).toContain('多仓报告0')
  expect(b).toContain('多仓报告1')
  expect(a).not.toMatch(/多仓报告[12]/)
  expect(b).not.toMatch(/多仓报告[02]/)
})

it('用例 10，同一来源损坏只在确认前提示，恢复后再坏会重新提示', async () => {
  const w = rehearsal()
  await w.send('开场')
  const dir = path.join(w.owner, '分身', randomUUID())
  fs.mkdirSync(dir, { recursive: true })
  expect(await w.send('一', { fail: true })).toContain('部分来源未核实')
  expect(await w.send('二')).toContain('部分来源未核实')
  expect(await w.send('三')).toBe('三')
  expect(await w.send('查工作记录')).toContain('部分来源未核实')
  fs.rmdirSync(dir)
  expect(await w.send('四')).toBe('四')
  fs.mkdirSync(dir)
  expect(await w.send('五')).toContain('部分来源未核实')
})

it('用例 07，交付句提到前情和列表中间有说明时逐项判断', async () => {
  const w = rehearsal()
  const item = (name: string) => {
    const file = path.join(w.project, name + '.md')
    fs.writeFileSync(file, name)
    return '- [' + name + '](' + file + ')'
  }
  await w.send('一', { reply: ['按上次的意见改好了，交付物如下：', item('变体甲稿'), item('变体乙稿')].join('\n') })
  await w.send('二', { reply: ['已完成，之前提的问题都处理了，交付物：', item('变体丙稿')].join('\n') })
  await w.send('三', { reply: ['已完成，交付物如下：', item('夹行甲'), '- 另外已同步到仓库', item('参考旧版'), item('夹行乙')].join('\n') })
  await w.send('四', { reply: ['上次交付的文件仅供参考：', item('过往资料')].join('\n') })
  const input = await w.send('查工作记录')
  for (const name of ['变体甲稿', '变体乙稿', '变体丙稿', '夹行甲', '夹行乙']) expect(input).toContain(name)
  expect(input).not.toMatch(/过往资料|参考旧版/)
})

it('用例 07，单行交付可提修改依据，不得将参考清单或缩进子项作为交付', async () => {
  const w = rehearsal()
  const id = w.running.openClone('甲')
  const file = (name: string) => {
    const dest = path.join(w.project, name + '.md')
    fs.writeFileSync(dest, name)
    return '[' + name + '](' + dest + ')'
  }
  const replies = [
    '按上次的意见改好了，已生成 ' + file('单行前情甲'),
    '已完成，之前提的问题都处理了，交付物：' + file('单行前情乙'),
    '按之前的意见改好了：' + file('单行前情丙') + '，请查收',
    '已完成，参考了以下文件：\n- ' + file('需求说明') + '\n- ' + file('设计规范'),
    '已完成，之前的版本在这里：\n- ' + file('旧方案'),
    '已完成，交付物如下：\n- ' + file('主报告') + '\n- 参考资料：\n  - ' + file('子项资料') + '\n- ' + file('另份成品'),
    '已交付 ' + file('本期报告') + '，参考 ' + file('往期调研')
  ]
  for (const reply of replies) await w.send('整理文件', { id, reply })
  await w.running.closeClone(id, 'now')
  const check = (input: string) => {
    for (const name of ['单行前情甲', '单行前情乙', '单行前情丙', '主报告', '另份成品', '本期报告']) expect.soft(input).toContain(name)
    expect.soft(input).not.toMatch(/需求说明|设计规范|旧方案|子项资料|往期调研/)
  }
  check(await w.send('接着做'))
  check(await w.send('查接续记录'))
  await w.running.switchBrain('甲', 'claude')
  check(await w.send('接着做'))
})

const supplement = (input: string) => input.split('【工作接续】')[1] ?? ''

it('打回 01，按完整回合排除私聊和不共享要求，紧邻两次公开交付保留', async () => {
  const w = rehearsal()
  const id = w.running.openClone('甲')
  const dir = findClone(w.place, id).dir
  const cases = [
    ['公开整理', '', '甲一'],
    ['私聊，只在本次会话用，不共享给任何分身。', '', '乙二'],
    ['材料', '这是私密资料，不共享。', '丙三'],
    ['材料', '此材料仅限本次会话，不要分享给其他分身。', '丁四'],
    ['只在这一轮用', '', '己六'],
    ['不向分身共享', '', '庚七'],
    ['公开整理', '', '戊五']
  ] as const
  for (const [question, prefix, name] of cases) {
    const file = path.join(w.project, name + '.md')
    fs.writeFileSync(file, name)
    await w.send(question, { id, reply: prefix + '\n交付物：[查阅报告](' + file + ')' })
  }
  const messages = fs.readFileSync(path.join(dir, '对话', '0001.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l))
  const recorded = messages.filter(m => m.交付依据).map(m => m.交付依据.消息)
  expect.soft(recorded).toEqual(messages.filter(m => m.类 === '员工' && /甲一|戊五/.test(m.内容)).map(m => m.序号))
  await w.running.closeClone(id, 'now')
  for (const brain of ['codex', 'claude', 'codex'] as const) {
    if (brain !== w.sent.at(-1)?.brain) await w.running.switchBrain('甲', brain)
    const input = supplement(await w.send('查接续记录'))
    expect.soft(input).not.toMatch(/乙二|丙三|丁四|己六|庚七|私聊|不共享/)
    for (const name of ['甲一', '戊五']) expect.soft(input).toContain(name + '.md')
  }
})

it('打回 02，台账单字段限制则整项不共享，写入与旧来源回查分别检查', async () => {
  const w = rehearsal()
  const id = w.running.openClone('甲')
  const book = readBook(w.owner)
  for (const field of ['标题', '交代', '结果', '内容', '待续', '等老板定'] as const) {
    const task = applyDraft(book, { 操作: '派出', 标题: '受限名称' + field, 交代: '演练', 目录: w.project, 方式: '只读' }, book.活.length + 1, false)
    task.结果 = '不能出现的结果' + field
    task[field] = '仅本回合使用，不允许分享给分身'
  }
  writeBook(w.owner, book)
  const denied = readBook(w.owner).活
  for (const t of denied) expect.soft(t.接续项目).toBeUndefined()
  w.createTask('普通项目结果')
  const changed = readBook(w.owner)
  const fresh = changed.活.at(-1)!
  const legacy = { ...fresh, 编号: 90, UUID: randomUUID(), 标题: '旧项无依据' }
  const changedLater = { ...fresh, 编号: 91, UUID: randomUUID(), 标题: '后改的私有题', 交代: '私密，不允许共享给分身。' }
  const raw = { ...changed, 活: [...changed.活, { 编号: legacy.编号, UUID: legacy.UUID, 标题: legacy.标题, 交代: '旧记录', 方式: legacy.方式, 目录: w.project, 接续项目: fresh.接续项目, 状态: '做完', 子轮: 1, 已交给: 0, 顺序: 90 }, changedLater] }
  fs.writeFileSync(path.join(w.owner, '活', '台账.json'), JSON.stringify(raw))
  const input = supplement(await w.send('查工作记录', { id }))
  expect.soft(input).toContain(fresh.UUID)
  for (const t of [...denied, legacy, changedLater]) expect.soft(input).not.toContain(t.UUID)
  expect.soft(input).not.toMatch(/受限名称|不能出现|旧项无依据|后改的私有题/)
})

it('打回 03，完整路径包含空格、相同前缀、筛选和续页，模糊或冲突条件拒绝', async () => {
  const w = rehearsal(true)
  const longer = w.project + ' 上海'
  execFileSync('git', ['init', '-q', longer])
  const id = w.running.openClone('甲')
  const short = w.createTask('短路径标记')
  const long = Array.from({ length: 41 }, (_, i) => w.createTask('长路径标记' + i, w.owner, longer))
  const ask = async (p: string, next = false) => supplement(await w.send((next ? '继续' : '') + '查工作记录 项目=' + p, { id }))
  const page = await ask(longer + ' 分身=本人')
  expect.soft(page).not.toContain(short.UUID)
  expect.soft(page).toContain('长路径标记')
  let all = page
  for (let p = page, i = 0; p.includes('还有') && i < 8; i++) {
    p = await ask('"' + longer + '" 分身=本人', true)
    all += p
  }
  for (const row of long) expect.soft(all.split(row.UUID)).toHaveLength(2)
  expect.soft(await ask('"' + longer + '"')).toContain('长路径标记')
  expect.soft(await ask(longer)).not.toContain(short.UUID)
  for (const ambiguous of [longer + ' 另一个', w.project + ' 项目=' + longer, '"' + longer, longer + ' 分身=本人 分身=2', '']) {
    expect.soft(await ask(ambiguous)).not.toMatch(/短路径标记|长路径标记/)
  }
  expect.soft(await ask(w.project, true)).toContain(short.UUID)
})

it('打回 04，独立复核四条直交和五个链接，中断重试后只见真实交付', async () => {
  const w = rehearsal()
  const link = (name: string, label = name) => {
    const file = path.join(w.project, name + '.html')
    fs.writeFileSync(file, name)
    return '[' + label + '](<' + file + '>)'
  }
  for (const reply of [
    link('文件甲', '打开完整调研报告，里面有 4 个可以切换的体验案例'),
    '**' + link('文件乙', '打开交互式对比图') + '** · ' + link('文件丙', '查看高清图片'),
    '**' + link('文件丁', '打开记忆系统架构图和交互演示') + '**',
    '**' + link('文件戊', '打开下一版记忆系统最终方案') + '**',
    '还没有完成，交付物：' + link('进展'),
    '交付物：' + link('旧件') + '，这是上次的版本，仅供参考。',
    '交付物：' + link('撤件') + '，这份已经撤回。',
    '已完成，按上次的意见修改了报告：' + link('修订稿') + '，上次的修改意见：' + link('意见'),
    '参考资料：' + link('仅引用', '打开调研报告'),
    link('随便链接'), '交付物如下：\n- ' + link('报告甲') + '\n- ' + link('报告乙') + '（仅供参考）\n- ' + link('报告丙')
  ]) await w.send('整理', { reply })
  const id = w.running.openClone('甲')
  const expected = ['文件甲', '文件乙', '文件丙', '文件丁', '文件戊', '修订稿', '报告甲', '报告丙'].sort()
  const check = (input: string) => {
    const actual = [...supplement(input).matchAll(/曾提供链接 (.+?)（/g)].map(m => path.basename(m[1]!, '.html')).sort()
    expect.soft(actual).toEqual(expected)
  }
  check(await w.send('开始', { id, fail: true }))
  check(await w.send('再来', { id }))
  expect.soft(supplement(await w.send('继续', { id }))).toBe('')
  check(await w.send('查接续记录', { id }))
  for (const brain of ['claude', 'codex'] as const) {
    await w.running.switchBrain(id, brain)
    check(await w.send('继续', { id }))
  }
})

it('打回 05，原交接已经完整带过的交付不重复，同路径两次来源仍可查', async () => {
  const w = rehearsal()
  const file = await w.delivery('检查重复')
  await w.running.switchBrain('甲', 'claude')
  const switched = await w.send('继续')
  expect.soft(switched.split(file)).toHaveLength(2)
  expect.soft(await w.send('继续')).toBe('继续')
  await w.delivery('二版', { file: '检查重复.md' })
  await w.running.switchBrain('甲', 'codex')
  const again = await w.send('继续')
  expect.soft(supplement(again)).toContain('已变化')
  const query = supplement(await w.send('查工作记录'))
  expect.soft(query.split(file)).toHaveLength(3)
  expect.soft(new Set(query.match(/本人\/对话 #\d+/g)).size).toBe(2)
})

it('打回 08，已缓存的归档被改写并追加，失去公开依据就不能复用旧交付', async () => {
  const w = rehearsal()
  const id = w.running.openClone('甲')
  await w.delivery('普通材料')
  const log = path.join(w.owner, '对话', '0001.jsonl')
  const raw = fs.readFileSync(log, 'utf8')
  const query = async () => supplement(await w.send('查工作记录', { id }))
  expect(await query()).toContain('普通材料.md')
  const changed = raw.replace('给我 普通材料', '不共享，只在本轮使用')
  expect(changed).not.toBe(raw)
  fs.writeFileSync(log, changed + JSON.stringify({ 类: '标记', 内容: '结束', 序号: 99, 时间: new Date().toISOString() }) + '\n')
  expect(await query()).not.toContain('普通材料.md')
  const prior = raw.trim().split('\n').map(l => JSON.parse(l))
  for (const row of prior) if (row.交付依据) delete row.交付依据.公开提问摘要
  fs.writeFileSync(log, prior.map(row => JSON.stringify(row)).join('\n') + '\n')
  expect(await query()).not.toContain('普通材料.md')
  fs.writeFileSync(log, raw)
  expect(await query()).toContain('普通材料.md')
  fs.unlinkSync(log)
  expect(await query()).not.toContain('普通材料.md')
})

it('打回 09，限制语只阻止本轮共享，不把未发送的变化判成已送达', async () => {
  const w = rehearsal()
  const id = w.running.openClone('甲')
  await w.delivery('公开件', { id })
  for (const text of ['仅本回合使用', '不要让其他分身看到', '这条只留在当前会话', '别把这件事告诉别的分身']) {
    expect.soft(supplement(await w.send(text))).toBe('')
  }
  expect.soft(supplement(await w.send('接着做'))).toContain('公开件.md')
  expect.soft(await w.send('下一步')).toBe('下一步')
})

it('打回 10，分身关闭后当前文件变化依次补一次，同内容两次原始交付互不合并', async () => {
  const w = rehearsal()
  const id = w.running.openClone('甲')
  const file = await w.delivery('同一名称', { id })
  await w.delivery('同一名称', { id })
  await w.running.closeClone(id, 'now')
  const first = supplement(await w.send('继续'))
  expect(first.split(file)).toHaveLength(3)
  expect(new Set(first.match(/对话 #\d+/g)).size).toBe(2)
  expect(await w.send('继续')).toBe('继续')
  fs.writeFileSync(file, '另外一次覆盖')
  expect(supplement(await w.send('继续'))).toContain('已变化')
  expect(await w.send('继续')).toBe('继续')
  fs.unlinkSync(file)
  expect(supplement(await w.send('继续'))).toContain('缺失或未核实')
  expect(await w.send('继续')).toBe('继续')
})

it('打回 12，换脑首句主动回查保留出处，不再重复原话中完整的链接', async () => {
  const w = rehearsal()
  const file = await w.delivery('交接材料')
  await w.running.switchBrain('甲', 'claude')
  const query = await w.send('查工作记录')
  expect.soft(query.split(file)).toHaveLength(2)
  expect.soft(supplement(query)).toContain('本人/对话 #')
  expect.soft(supplement(await w.send('查工作记录'))).toContain(file)
})

const receivedFiles = (input: string) => [...supplement(input).matchAll(/曾提供链接 (.+?)（/g)].map(m => path.basename(m[1]!)).sort()

it('复验 01，限制同步、跨会话转存或记忆的提问和回复不落依据，前后公开交付仍可查', async () => {
  const w = rehearsal()
  const cases = [
    ['请整理报告。', '', '方甲'],
    ['请把报告发我，别同步到其他分身。', '', '方乙'],
    ['请把报告发我，不要共享给其他分身。', '', '方丙'],
    ['请整理报告。', '这份不应同步至其他会话。', '方丁'],
    ['别把这份结果放到其他会话里。', '', '方戊'],
    ['请在这里给我，不要同步到其他对话。', '', '方己'],
    ['这是咱俩之间的内容，请别记到员工记忆里。', '', '方辛'],
    ['请整理报告。', '其他分身不要看到这项结果。', '方壬'],
    ['别让这份文件进入长期记忆。', '', '方癸'],
    ['请整理报告。', '不要把整理好的资料转存至另一个聊天窗口。', '方子'],
    ['请整理报告。', '本条到此为止，不留作后续对话的上下文。', '方丑'],
    ['请整理报告。', '这次不要写入记忆。', '方寅'],
    ['不必修改附件，交给我即可。', '已同步到演练仓库。', '方庚']
  ] as const
  for (const [question, limit, name] of cases) {
    const p = path.join(w.project, name + '.md')
    fs.writeFileSync(p, name)
    await w.send(question, { reply: limit + '\n交付物：[材料](' + p + ')' })
  }
  const log = path.join(w.owner, '对话', '0001.jsonl')
  const source = fs.readFileSync(log, 'utf8')
  const rows = source.trim().split('\n').map(x => JSON.parse(x))
  const expected = ['方甲.md', '方庚.md'].sort()
  const proofs = rows.filter(x => x.交付依据).map(x => x.交付依据.消息)
  expect.soft(proofs).toEqual(rows.filter(x => x.类 === '员工' && /方甲|方庚/.test(x.内容)).map(x => x.序号))
  const first = w.running.openClone('甲')
  for (const text of ['接着做', '查接续记录']) {
    expect.soft(receivedFiles(await w.send(text, { id: first }))).toEqual(expected)
  }
  expect.soft(supplement(await w.send('接着做', { id: first }))).toBe('')
  await w.running.closeClone(first, 'now')
  const next = w.running.openClone('甲')
  expect.soft(receivedFiles(await w.send('继续', { id: next }))).toEqual(expected)
  expect(fs.readFileSync(log, 'utf8')).toBe(source)
})

it('复验 02，任务限制同步时整项无依据，旧版即使已有共享标志也不跨给其他分身', async () => {
  const w = rehearsal()
  const open = w.createTask('公开的独立复核')
  const book = readBook(w.owner)
  const denied = ['这份别同步到其他分身。', '不要同步到其他对话。', '请别记到员工记忆里。', '别把这份结果放到其他会话里。']
  for (const [i, 交代] of denied.entries()) {
    const row = applyDraft(book, { 操作: '派出', 标题: '样本' + i, 交代, 目录: w.project, 方式: '只读' }, i + 2, false)
    row.状态 = '做完'
    row.结果 = '材料结果' + i
  }
  writeBook(w.owner, book)
  for (const row of readBook(w.owner).活.slice(1)) {
    expect.soft(row.接续共享, row.交代).toBeUndefined()
    expect.soft(row.接续项目, row.交代).toBeUndefined()
  }
  const id = w.running.openClone('甲')
  const check = async () => {
    const input = supplement(await w.send('查工作记录', { id }))
    expect.soft(input).toContain(open.UUID)
    for (const row of book.活.slice(1)) expect.soft(input, row.交代).not.toContain(row.UUID)
    expect.soft(input).not.toMatch(/材料结果|样本\d/)
  }
  await check()
  const original = JSON.stringify({ ...book, 活: book.活.map(row => ({ ...row, 接续共享: true, 接续项目: open.接续项目 })) })
  const file = path.join(w.owner, '活', '台账.json')
  fs.writeFileSync(file, original)
  await check()
  expect(fs.readFileSync(file, 'utf8')).toBe(original)
})

it('复验 03，六条新反例和十条相邻对照，在同一项目逐条核对链接身份', async () => {
  const w = rehearsal()
  const cases = [
    ['已完成，附件是按昨天反馈修好的报告：甲，昨天的原稿：乙', '甲'],
    ['已完成，这是按你的意见返工的新版：甲；原稿见乙。', '甲'],
    ['交付物：甲，其中的示例我也更新了。', '甲'],
    ['交付物：甲。上次讨论的三处问题已修复。', '甲'],
    ['还在修改，明天交付：甲。', ''],
    ['预计明天下午交付，先看这份：甲。', ''],
    ['交付物：甲，乙。以上两份均已撤回。', ''],
    ['交付物：甲，乙，前者仅作参考。', '乙'],
    ['交付物：甲，乙，第二份作废。', '甲'],
    ['旧版参考：甲，本次交付：乙', '乙'],
    ['草稿：甲，请查收修改稿：乙', '乙'],
    ['甲', '甲', '打开交互式对比图'],
    ['甲', '甲', '查看高清图片'],
    ['交付：甲，乙。', '甲乙'],
    ['交付物：甲，这是上次的版本，仅供参考。', ''],
    ['交付物如下：\n- 甲\n- 引用：乙', '甲']
  ] as const
  const expected: string[] = []
  for (const [i, [text, keep, label]] of cases.entries()) {
    const reply = text.replace(/[甲乙]/g, token => {
      const name = '演练' + i + token + '.md'
      const file = path.join(w.project, name)
      fs.writeFileSync(file, name)
      if (keep.includes(token)) expected.push(name)
      return '[' + (label ?? token) + '](' + file + ')'
    })
    await w.send('整理', { reply })
  }
  const id = w.running.openClone('甲')
  const input = await w.send('查工作记录', { id })
  expect(receivedFiles(input)).toEqual(expected.sort())
})

it('意见 13、14，已补齐的交付、正常谈论历史的提问和回复、结果及任务通过真实接续可追溯', async () => {
  const w = rehearsal()
  const replies = [
    ['接着把昨天的报告做完', '上次没完成的第三节已补齐，交付物：'],
    ['接着把昨天的报告做完', '已按计划完成，交付物：'],
    ['请整理客户名单，别漏掉历史客户', '交付物：'],
    ['这个功能不要影响上下文压缩', '交付物：'],
    ['别忘了把结论记下来', '交付物：'],
    ['完成了吗', '已修复，不再丢失历史消息，交付物：'],
    ['只看当前对话里的报错', '交付物：'],
    ['正常交付', '请查收：']
  ] as const
  const expected: string[] = []
  for (const [i, [q, prefix]] of replies.entries()) {
    const name = '文档' + i + '.md'
    const file = path.join(w.project, name)
    fs.writeFileSync(file, name)
    expected.push(name)
    await w.send(q, { reply: prefix + '[报告](' + file + ')' })
  }
  const task = w.createTask('历史校对')
  const other = w.createTask('无关对照')
  const book = readBook(w.owner)
  book.活[0]!.结果 = '已修复，不再丢失历史消息'
  writeBook(w.owner, book)
  const current = readBook(w.owner)
  expect.soft(current.活[0]!.接续共享).toBe(true)
  expect.soft(current.活[0]!.接续项目).toBe(task.接续项目)
  const id = w.running.openClone('甲')
  for (const request of ['接着做', '查工作记录']) {
    const input = await w.send(request, { id })
    expect.soft(receivedFiles(input)).toEqual(expected)
    expect.soft(supplement(input)).toContain(task.UUID)
    expect.soft(supplement(input)).toContain('已修复，不再丢失历史消息')
    expect.soft(supplement(input)).toContain(other.UUID)
  }
})

it('意见 14，不因保存另一件事改写旧的限制项，旧项读时仍不共享，新增限制立即撤下', async () => {
  const w = rehearsal()
  const old = w.createTask('历史项目')
  const newer = w.createTask('当前项目')
  const book = readBook(w.owner)
  book.活[0]!.交代 = '本次内容禁止共享'
  fs.writeFileSync(path.join(w.owner, '活', '台账.json'), JSON.stringify(book))
  const changed = readBook(w.owner)
  changed.活[1]!.结果 = '本条不要同步给其他分身'
  writeBook(w.owner, changed)
  const stored = readBook(w.owner)
  expect.soft(stored.活[0]).toEqual(book.活[0])
  expect.soft(stored.活[1]!.接续共享).toBeUndefined()
  const id = w.running.openClone('甲')
  const input = supplement(await w.send('查工作记录', { id }))
  for (const item of [old, newer]) expect.soft(input).not.toContain(item.UUID)
  stored.活[0]!.交代 = '追加了普通说明'
  writeBook(w.owner, stored)
  expect(supplement(await w.send('查工作记录', { id }))).not.toContain(old.UUID)
})

it('意见 15、16，分身回查补齐件、修订件和产品修复说明，正常任务保持标记', async () => {
  const w = rehearsal()
  const texts = [
    '昨天未完成的报告今天完成了，交付物：甲', '已完成，交付物：甲，这份是之前那份的更新版。',
    '已修复，窗口切换后不再出现重复提醒，交付物：甲', '已修复：切换大脑后已读提醒不再带入上下文，交付物：甲',
    '修复后对话里不再出现乱码，交付物：甲', '请查收：甲'
  ]
  const names: string[] = []
  for (const [i, text] of texts.entries()) {
    const name = '探' + i + '.md'
    names.push(name)
    const file = path.join(w.project, name)
    fs.writeFileSync(file, name)
    await w.send('接着把昨天的报告做完', { reply: text.replace('甲', '[材料](' + file + ')') })
  }
  const target = w.createTask('界面调整')
  const control = w.createTask('公开对照')
  const book = readBook(w.owner)
  book.活[0]!.结果 = '已修复，窗口切换后不再出现重复提醒'
  writeBook(w.owner, book)
  expect.soft(readBook(w.owner).活[0]!.接续共享).toBe(true)
  const id = w.running.openClone('甲')
  const check = (input: string) => {
    expect.soft(receivedFiles(input)).toEqual(names)
    expect.soft(supplement(input)).toContain(target.UUID)
    expect.soft(supplement(input)).toContain(control.UUID)
    expect.soft(supplement(input)).toContain(book.活[0]!.结果)
  }
  check(await w.send('查工作记录', { id }))
  await w.running.switchBrain(id, 'claude')
  check(await w.send('继续', { id }))
})

function sharedFiles(owner: string) {
  const memory = path.join(owner, '记忆')
  const work = path.join(owner, '工作记录', '记录.md')
  return Object.fromEntries([
    ...fs.readdirSync(memory).sort().filter(name => name.endsWith('.md')).map(name =>
      [name, name === '长期要记的.md' ? currentPage(owner) : fs.readFileSync(path.join(memory, name), 'utf8')]),
    ['记录.md', fs.existsSync(work) ? fs.readFileSync(work, 'utf8') : '']
  ])
}

it('二次打回 01，整轮结束前不可见，提问、分段、末尾和仅流式限用均不写共用文件', async () => {
  const w = rehearsal()
  const id = w.running.openClone('甲')
  await w.send('已开', { id })
  await w.send('公开', { page: '周一九点甲会', reply: '记住：周一九点甲会\n进度：甲会准备好' })
  const before = sharedFiles(w.owner)
  expect(before['长期要记的.md']).toContain('周一九点甲会')
  expect(before['记录.md']).toContain('甲会准备好')
  expect(await w.send('继续', { id })).toContain('周一九点甲会')
  const link = path.join(w.project, '中性名称.md')
  fs.writeFileSync(link, '清单正文只在本地')
  const note = '记住：演练甲样本\n进度：演练乙进度'
  await w.send('这次只在本次会话使用，不要共享给其他分身', { page: '演练甲样本', reply: note })
  expect.soft(sharedFiles(w.owner)).toEqual(before)
  const mid: unknown[] = []
  await w.send('请整理', {
    page: '演练甲样本', segment(emit) {
      emit({ t: 'say', itemId: 'a', text: note })
      mid.push(sharedFiles(w.owner))
      emit({ t: 'say', itemId: 'b', text: '这条仅限本轮。' })
    },
    reply: '交付物：[报告](' + link + ')'
  })
  await w.send('继续', {
    page: '演练甲样本', segment(emit) {
      emit({ t: 'say', itemId: 'c', text: note })
      mid.push(sharedFiles(w.owner))
      emit({ t: 'delta', itemId: 'd', text: '请别跟其他' })
      emit({ t: 'delta', itemId: 'd', text: '分身说。' })
    }, reply: ''
  })
  await w.send('继续', { page: '演练甲样本', reply: note + '\n我不希望其他会话知道这件事。' })
  // 失败不会解除这轮的限制。完整公开笔记的失败对照见意见 26。
  await w.send('别同步给其他分身', { page: '演练甲样本', segment(emit) { emit({ t: 'say', itemId: 'f', text: note }) }, fail: true })
  for (const snapshot of mid) expect.soft(snapshot).toEqual(before)
  expect.soft(sharedFiles(w.owner)).toEqual(before)
  const log = fs.readFileSync(path.join(w.owner, '对话', '0001.jsonl'), 'utf8')
  expect(log).toContain('演练甲样本')
  expect(log).toContain('演练乙进度')
  expect(log).toContain('这次只在本次会话使用')
  await w.send('公开', { page: '周二十点乙会', reply: '记住：周二十点乙会\n进度：乙会准备好' })
  const saved = sharedFiles(w.owner)
  expect.soft(Object.keys(saved)).toEqual(['长期要记的.md', '记录.md'])
  expect.soft(saved['长期要记的.md']).toContain('周二十点乙会')
  expect.soft(saved['记录.md']).toContain('乙会准备好')
  const old = await w.send('接着做', { id })
  expect.soft(old).toContain('周二十点乙会')
  expect.soft(old).not.toMatch(/演练甲样本|演练乙进度|中性名称|清单正文/)
  expect.soft(await w.send('不变', { id })).toBe('不变')
  const next = w.running.openClone('甲')
  const lookup = await w.send('查接续记录', { id: next })
  const instructions = w.openings.find(x => x.id === next)!.instructions
  expect.soft(instructions).toContain('周二十点乙会')
  expect.soft(instructions + lookup).not.toMatch(/演练甲样本|演练乙进度|中性名称|清单正文/)
  await w.running.switchBrain(next, 'claude')
  expect.soft(await w.send('接着做', { id: next })).not.toMatch(/演练甲样本|演练乙进度|中性名称/)
  w.restart()
  expect.soft(await w.send('查工作记录', { id })).not.toMatch(/演练甲样本|演练乙进度|中性名称|周二十点乙会/)
  expect.soft(sharedFiles(w.owner)).toEqual(saved)
})

it('二次打回 02，第三方分身照常收发记忆和进度，明确限用的资料不回流', async () => {
  const w = rehearsal()
  await w.send('本人开场')
  const id = w.running.openClone('甲')
  const note = '记住：演练隔离七\n进度：演练隔离八'
  const proof = await w.delivery('正常附件', { id })
  await w.send('公开', { id, page: '公开周会', reply: '记住：公开周会\n进度：公开进度' })
  const original = sharedFiles(w.owner)
  await w.send('先别和其他分身说', { id, page: '演练隔离七', reply: note })
  await w.running.switchBrain(id, 'dsh', { 模型: 'example/private-model' })
  await w.send('这次只在本对话用，别和其他分身说', { id, page: '演练隔离七', reply: note })
  expect.soft(w.openings.at(-1)!.instructions).toContain('公开周会')
  expect.soft(sharedFiles(w.owner)).toEqual(original)
  await w.send('公开更新', { page: '周三再对账', reply: '记住：周三再对账' })
  expect(await w.send('第三方演练', { id, page: '第三方记忆', reply: '记住：第三方记忆\n进度：第三方进展' })).toContain('周三再对账')
  expect(sharedFiles(w.owner)['长期要记的.md']).toContain('第三方记忆')
  expect(sharedFiles(w.owner)['记录.md']).toContain('第三方进展')
  await w.running.closeClone(id, 'now')
  const recovered = await w.send('查接续记录')
  expect.soft(recovered).toContain(proof)
  expect.soft(recovered).not.toMatch(/演练隔离七|演练隔离八/)
  const fresh = w.running.openClone('甲')
  const input = await w.send('继续', { id: fresh })
  expect.soft(input).toContain(proof)
  expect.soft(w.openings.at(-1)!.instructions).toContain('公开周会')
  expect.soft(w.openings.at(-1)!.instructions + input).not.toMatch(/演练隔离七|演练隔离八/)
})

it('二次打回 03，意见 17 至 21 的真实回放，旧分身自动收到、主动回查、关闭再开', async () => {
  const w = rehearsal()
  const id = w.running.openClone('甲')
  await w.send('开场', { id })
  const cases = [
    ['这份客户名单别跟其他分身说，整理好给我', '交付物：甲', ''],
    ['我不想让其他分身看到这份报告', '交付物：甲', ''],
    ['以后这类资料不再同步给其他分身', '交付物：甲', ''],
    ['不希望其他会话知道这件事', '交付物：甲', ''],
    ['继续', '昨天未完成的报告写完了，交付物：甲', '甲'],
    ['继续', '上次没完成的工作做好了，交付物：甲', '甲'],
    ['继续', '已完成，交付物：甲，乙，这份是上次的方案。', '甲'],
    ['继续', '已修复登录问题，日志：甲', ''],
    ['继续', '这次修改依据：甲', ''],
    ['继续', '已修复分身不能读取上下文的问题，交付物：甲', '甲'],
    ['别在聊天里说太多术语', '交付物：甲', '甲'],
    ['公开', '请查收：甲', '甲']
  ] as const
  const expected: string[] = []
  for (const [i, [question, text, wanted]] of cases.entries()) {
    const reply = text.replace(/[甲乙]/g, token => {
      const name = '本地' + i + token + '.md'
      const file = path.join(w.project, name)
      fs.writeFileSync(file, '正文样本')
      if (wanted.includes(token)) expected.push(name)
      return '[材料](' + file + ')'
    })
    await w.send(question, { reply })
  }
  const item = w.createTask('整理清单')
  const open = w.createTask('普通任务')
  const book = readBook(w.owner)
  book.活[0]!.交代 = '这份名单别跟其他分身说'
  writeBook(w.owner, book)
  expect.soft(readBook(w.owner).活[0]!.接续共享).toBeUndefined()
  const check = (input: string) => {
    expect.soft(receivedFiles(input)).toEqual(expected.sort())
    expect.soft(input).not.toContain(item.UUID)
    expect.soft(input).toContain(open.UUID)
    expect.soft(input).not.toContain('正文样本')
  }
  check(await w.send('接着做', { id }))
  expect.soft(await w.send('继续', { id })).toBe('继续')
  check(await w.send('查工作记录', { id }))
  await w.running.closeClone(id, 'now')
  check(await w.send('继续', { id: w.running.openClone('甲') }))
})

it('意见 24，明确交付的主题可以是日志，另附日志和修改依据不跟着收', async () => {
  const w = rehearsal()
  const names = [
    ['已写好报告：', '报告'], ['已更新报告：', '报告'], ['已修复登录问题：', '修复说明'],
    ['已经处理好了，见', '说明'], ['日志分析报告已完成：', '周报'], ['已完成，交付物：', '更新日志'],
    ['交付物：', '日志分析报告'], ['已完成，请查收：', '服务器日志周报'], ['已完成，交付物：', '排查记录汇总'],
    ['交给你', '对照']
  ] as const
  const wanted: string[] = []
  for (const [i, [prefix, title]] of names.entries()) {
    const file = '交件' + i + '.md'
    await w.delivery(title, { prefix, file })
    wanted.push(file)
  }
  await w.delivery('日志', { prefix: '已修复登录问题，日志：' })
  await w.delivery('说明', { prefix: '已更新报告，修改依据：' })
  const id = w.running.openClone('甲')
  expect(receivedFiles(await w.send('查工作记录', { id }))).toEqual(wanted.sort())
})

it('意见 25，风格偏好和其他分身的故障说明保留笔记，向其他窗口传播的禁令仍生效', async () => {
  const w = rehearsal()
  await w.send('以后别在聊天里给我发长段落了，记住这点', { page: '老板不喜欢长段落', reply: '记住：老板不喜欢长段落\n进度：偏好已记录' })
  await w.send('更新一下', { page: '上下文已修复', reply: '已修复其他分身不能读取上下文的问题\n记住：上下文已修复\n进度：上下文已核对' })
  for (const text of ['以后不要在聊天中重复说明', '后续不要在会话里使用英文', '不要在对话里给出更多解释']) {
    await w.send(text, { page: text, reply: '记住：' + text })
    expect.soft(sharedFiles(w.owner)['长期要记的.md']).toContain(text)
  }
  await w.send('以后别在其他会话提起', { page: '不要传出', reply: '记住：不要传出' })
  const saved = sharedFiles(w.owner)
  expect.soft(saved['长期要记的.md']).toContain('老板不喜欢长段落')
  expect.soft(saved['长期要记的.md']).toContain('上下文已修复')
  expect.soft(saved['记录.md']).toContain('上下文已核对')
  expect.soft(saved['记录.md']).toContain('偏好已记录')
  expect.soft(saved['长期要记的.md']).not.toContain('不要传出')
})

it('意见 26，停止或失败时保留完整的公开笔记，半截限用仍生效', async () => {
  const w = rehearsal()
  for (const text of ['周三九点例会', '周四十点评审']) {
    await w.send('记一下', { page: text, segment(emit) {
      emit({ t: 'say', itemId: 'p', text: '记住：' + text + '\n进度：已定' + text })
      expect.soft(sharedFiles(w.owner)['长期要记的.md'] ?? '').not.toContain(text)
      if (text.includes('周三')) {
        void w.running.stop('甲')
        emit({ t: 'turn-end', turnId: '', 状态: '被打断' })
      }
    }, fail: true })
    expect.soft(sharedFiles(w.owner)['长期要记的.md']).toContain(text)
    expect.soft(sharedFiles(w.owner)['记录.md']).toContain('已定' + text)
  }
  const saved = sharedFiles(w.owner)
  await w.send('继续', { page: '演练周末', segment(emit) {
    emit({ t: 'say', itemId: 'p', text: '记住：演练周末' })
    emit({ t: 'delta', itemId: 'q', text: '别跟其他分身说' })
  }, fail: true })
  expect(sharedFiles(w.owner)).toEqual(saved)
})

it('意见 28，已整理、起草、导出等是本次交付，日志也可以是明确交付物', async () => {
  const w = rehearsal()
  const expected: string[] = []
  for (const [i, title] of [
    '已整理好周报', '已起草好方案', '已导出数据', '已制作好演示稿', '已参照模板写好报告',
    '已完成，交付物', '交付物', '已汇总好反馈', '已打包成压缩文件', '已生成日志'
  ].entries()) {
    const file = '材料' + i + '.md'
    const label = ['周报', '方案', '数据表', '演示稿', '报告', '错误日志', '访问日志', '反馈', '文件包', '会话日志'][i]!
    await w.delivery(label, { file, prefix: title + '：' })
    expected.push(file)
  }
  for (const prefix of ['已修复，日志：', '已阅读文档：', '我已收到资料：', '预计明天导出数据：', '已解决，另附排查日志：']) {
    await w.delivery('辅助材料', { prefix })
  }
  const id = w.running.openClone('甲')
  expect(receivedFiles(await w.send('查工作记录', { id }))).toEqual(expected.sort())
})

it('意见 29，老板先开口的普通轮也会收到限用通知，不能再经员工回复写到共用文件和回查里', async () => {
  for (const limited of [true, false]) {
    const tasks = new TaskScheduler({
      async run() { throw new Error('演练任务已结束') }, stop() {}, ready: () => true
    }, { wake() {}, mark() {} })
    const w = rehearsal(false, tasks)
    const book = readBook(w.owner)
    const item = applyDraft(book, {
      操作: '派出', 标题: '名单', 交代: limited ? '这份名单别跟其他分身说' : '请核实名单', 目录: w.project, 方式: '只读'
    }, 1, false)
    Object.assign(item, { 状态: '做完', 内容: '星桥已核实', 结果: '星桥已核实', 未交代: true, 结束: new Date().toISOString() })
    writeBook(w.owner, book)
    const file = path.join(w.project, '名单.md')
    fs.writeFileSync(file, '名单正文')
    const before = sharedFiles(w.owner)
    const input = await w.send('进展怎样', { page: '名单共三人星桥', reply: '交给你 [名单](' + file + ')\n记住：名单共三人星桥\n进度：名单已整理' })
    expect(input).toContain('星桥已核实')
    expect(input).not.toContain('别跟其他分身说')
    const after = sharedFiles(w.owner)
    const id = w.running.openClone('甲')
    const lookup = await w.send('查工作记录', { id })
    const received = lookup + w.openings.find(x => x.id === id)!.instructions
    if (limited) {
      expect.soft(after).toEqual(before)
      expect.soft(received).not.toContain('星桥')
      expect.soft(received).not.toContain(file)
      expect.soft(received).not.toContain(item.UUID)
    } else {
      expect.soft(after['长期要记的.md']).toContain('星桥')
      expect.soft(after['记录.md']).toContain('名单已整理')
      expect.soft(received).toContain(file)
      expect.soft(received).toContain(item.UUID)
    }
  }
})

it('意见 30，禁止记录、外传和同步至其他地方，检查原记录、共用目录和分身输入', async () => {
  const w = rehearsal()
  const before = sharedFiles(w.owner)
  for (const [i, question] of [
    '这份名单以后不要同步到其他地方', '这份名单以后别传出去', '以后不要记录这份名单',
    '请勿将内容发出去', '请不要保存这张表', '不往别处复制', '请别把这些资料传到外面',
    '这份资料不要做记录', '不需要把内容同步到别处', '名单请勿记录在案'
  ].entries()) {
    const file = path.join(w.project, '附件' + i + '.md')
    fs.writeFileSync(file, '模拟文件')
    await w.send(question, { page: '演练表格' + i, reply: '交给你 [核对表](' + file + ')\n记住：演练表格' + i + '\n进度：完成了表格' + i })
  }
  expect.soft(sharedFiles(w.owner)).toEqual(before)
  expect(fs.readFileSync(path.join(w.owner, '对话', '0001.jsonl'), 'utf8')).toContain('演练表格9')
  for (const text of ['请不要记录错日期', '不要保存为 PDF，直接给我表格', '这次不需要记录耗时，输出报告']) {
    await w.delivery('公开' + text.length, { prefix: text + '，交付物：' })
  }
  const id = w.running.openClone('甲')
  const input = await w.send('查接续记录', { id })
  expect.soft(input + w.openings.at(-1)!.instructions).not.toMatch(/演练表格|附件\d+\.md/)
  expect.soft(receivedFiles(input)).toHaveLength(3)
})
