import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { employeeIdentity } from '../../src/main/brains/current'
import { digest, projectAt } from '../../src/main/continuity/project'
import { proofFor, snapshot } from '../../src/main/continuity/records'
import { appendEntry, startSegment } from '../../src/main/conversation/log'
import { applyDraft, readBook, writeBook } from '../../src/main/tasks/ledger'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

it.each(['同一段', '失败后读过', '换大脑后'])('%s重试交付，按原话核验且重新检查共享限制', (when) => {
  const place = tempPlace()
  const root = path.join(place.root, '样例仓')
  execFileSync('git', ['init', '-q', root])
  const project = projectAt(root)!
  const dir = writeEmployee(place.root, '甲', goodConfig({ 工作目录: root }))
  const instance = employeeIdentity(dir)
  const query = () => snapshot(place, '甲', dir, '演练分身', project)
  for (const name of ['公开', '限用', '例行', '外部', '再公开']) {
    const file = path.join(root, name + '.md')
    fs.writeFileSync(file, name)
    const question = appendEntry(dir, '你', name === '限用' ? '不要共享这份报告' : '给我报告', undefined,
      name === '例行' ? { 例行任务: { 事: '日报' } } : name === '外部' ? { 外部模型: true } : {})
    appendEntry(dir, '标记', '开始')
    appendEntry(dir, '标记', '大脑没接上：没登录')
    appendEntry(dir, '标记', '结束')
    if (when !== '同一段') query()
    if (when === '换大脑后') {
      startSegment(dir)
      appendEntry(dir, '标记', '换成了 Codex')
    }
    appendEntry(dir, '标记', '开始')
    appendEntry(dir, '标记', '重试已送达 #' + question.序号)
    const msg = appendEntry(dir, '员工', '交给你 [报告](' + file + ')')
    // 旧档即便带有摘要匹配的依据，也要按原话重新核查共享范围。
    const proof = proofFor(msg, project, instance, 'codex', '演练', question)
    expect(!!proof).toBe(name.endsWith('公开'))
    const evidence = proof ?? { ...proofFor(msg, project, instance, 'codex', '演练')!,
      公开提问摘要: digest([question.序号, question.时间, question.内容]) }
    appendEntry(dir, '标记', '结束', undefined, { 交付依据: evidence })
  }
  const result = query()
  expect(result.gap).toBe(false)
  expect(result.facts.map(f => f.line.split(' 曾提供链接 ')[1])).toEqual(
    ['公开', '再公开'].map(name => path.join(root, name + '.md') + '（元数据相符）'))
  expect(query()).toEqual(result)
  if (when === '换大脑后') {
    const log = path.join(dir, '对话', '0001.jsonl')
    // 只改限用标志，摘要仍相符。后一段不能继续沿用先前的公开判断。
    const original = fs.readFileSync(log, 'utf8')
    fs.writeFileSync(log, original.replace('"类":"你"', '"类":"你","外部模型":true'))
    expect(query().facts.map(f => f.line)).toEqual([result.facts[1]!.line])
    fs.writeFileSync(log, original)
    expect(query()).toEqual(result)
  }
})

it('离线逐项核对十件来源和状态，归档缺行后不得恢复', () => {
  const place = tempPlace()
  try {
    const root = path.join(place.root, '样例仓')
    execFileSync('git', ['init', '-q', root])
    const project = projectAt(root)!
    const dir = writeEmployee(place.root, '甲', goodConfig({ 工作目录: root }))
    const instance = employeeIdentity(dir)
    const titles = ['独立校核', '证据汇总', '补录来源', '核对进度', '整理清单', '检查归档', '复核产物']
    const book = readBook(dir)
    for (const 标题 of titles) {
      const task = applyDraft(book, { 操作: '派出', 标题, 交代: '演练', 方式: '只读', 目录: root }, book.活.length, false)
      task.状态 = '做完'
    }
    writeBook(dir, book)
    const files = ['流程校核单', '对比图稿', '演示页稿']
    for (const name of files) {
      const file = path.join(root, name + '.md')
      fs.writeFileSync(file, name)
      const msg = appendEntry(dir, '员工', '交给你 [成品](' + file + ')')
      appendEntry(dir, '标记', '结束', new Date(), { 交付依据: proofFor(msg, project, instance, 'codex', '演练会话') })
    }
    const query = () => snapshot(place, '甲', dir, instance, project)
    const { facts, gap } = query()
    expect(gap).toBe(false)
    expect(new Set(facts.map(f => f.id)).size).toBe(10)
    expect(facts).toHaveLength(10)
    for (const name of [...titles, ...files]) expect(facts.filter(f => f.line.includes(name))).toHaveLength(1)
    for (const t of book.活) expect(facts.find(f => f.line.includes(t.UUID))?.line).toContain('台账标记做完')
    expect(facts.filter(f => f.line.includes('曾提供链接'))).toHaveLength(3)
    const log = path.join(dir, '对话', '0001.jsonl')
    fs.writeFileSync(log, fs.readFileSync(log, 'utf8').split('\n').slice(1).join('\n'))
    expect(query().facts).toHaveLength(9)
    fs.appendFileSync(log, '损坏\n')
    expect(query().gap).toBe(true)
  } finally {
    fs.rmSync(place.root, { recursive: true, force: true })
    fs.rmSync(place.state, { recursive: true, force: true })
  }
})

it('关联副本按公共仓库识别，满预算、既有提醒和未确认批次不误推进', async () => {
  const { prepareWork } = await import('../../src/main/continuity/prepare')
  const place = tempPlace()
  try {
    const work = path.join(place.root, '主仓库')
    const copy = path.join(place.root, '工作副本')
    execFileSync('git', ['init', '-q', work])
    execFileSync('git', ['-C', work, '-c', 'user.name=fixture', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'fixture'])
    execFileSync('git', ['-C', work, 'worktree', 'add', '-q', '--detach', copy])
    expect(projectAt(copy)?.key).toBe(projectAt(work)?.key)
    const dir = writeEmployee(place.root, '甲', goodConfig({ 工作目录: work }))
    const book = readBook(dir)
    const task = applyDraft(book, { 操作: '派出', 标题: '本轮提醒', 交代: '检查', 方式: '只读', 目录: copy }, 1, false)
    task.状态 = '在做'
    writeBook(dir, book)
    const base = {
      place, rec: { id: '甲', dir, problems: [], whoami: '' }, work, instance: employeeIdentity(dir),
      brain: 'codex' as const, session: 'abc', first: false, body: '继续', input: '继续', material: ''
    }
    const opening = { ...base, first: true, handoff: '字'.repeat(11998) }
    expect(prepareWork(opening).input).toContain('还有 1 条')
    expect(prepareWork(base).input).toContain('本轮提醒')
    const material = '「本轮提醒」在做（编号 1，只在稿件里用，对老板说事名）'
    const combined = prepareWork({ ...base, material, input: base.input + material })
    expect(combined.input.match(/本轮提醒/g)).toHaveLength(1)
    expect(prepareWork(base).input).toContain('本轮提醒')
    combined.confirm!('abc')
    expect(prepareWork(base).input).toBe('继续')
    const previous = process.env.CREWDECK_CONTINUITY_HANDOFF
    try {
      process.env.CREWDECK_CONTINUITY_HANDOFF = '0'
      expect(prepareWork({ ...opening, session: '新会话' }).input).toBe('继续')
    } finally {
      if (previous === undefined) delete process.env.CREWDECK_CONTINUITY_HANDOFF
      else process.env.CREWDECK_CONTINUITY_HANDOFF = previous
    }
  } finally {
    fs.rmSync(place.root, { recursive: true, force: true })
    fs.rmSync(place.state, { recursive: true, force: true })
  }
})

it('复验 05，旧依据和原消息摘要相符也要重新检查限制，重建后保持原档不变', () => {
  const place = tempPlace()
  try {
    const root = path.join(place.root, '样本')
    execFileSync('git', ['init', '-q', root])
    const project = projectAt(root)!
    const dir = writeEmployee(place.root, '甲', goodConfig({ 工作目录: root }))
    const instance = employeeIdentity(dir)
    const files = ['一', '二', '三', '四']
    for (const name of files) {
      const file = path.join(root, name + '.md')
      fs.writeFileSync(file, name)
      const question = appendEntry(dir, '你', name === '二' ? '请别记到员工记忆里。' : '给我报告')
      const msg = appendEntry(dir, '员工', (name === '三' ? '别同步到其他分身。\n' : '') + '交给你 [报告](' + file + ')')
      // 用旧版可生成的完整凭据模拟历史数据，不依赖新入口允许受限内容落盘。
      const proof = proofFor({ ...msg, 内容: '交给你 [报告](' + file + ')' }, project, instance, 'codex', '演练')!
      proof.公开提问摘要 = digest([question.序号, question.时间, question.内容])
      proof.原文摘要 = digest([msg.时间, msg.内容])
      appendEntry(dir, '标记', '结束', new Date(), { 交付依据: proof })
    }
    const log = path.join(dir, '对话', '0001.jsonl')
    const before = fs.readFileSync(log)
    const expected = [files[0], files[3]]
    for (const read of ['首次', '缓存', '重建']) {
      if (read === '重建') {
        fs.writeFileSync(log + '.new', before)
        fs.renameSync(log + '.new', log)
      }
      const data = snapshot(place, '甲', dir, '演练分身', project)
      expect.soft(data.facts.map(f => path.basename(f.line.split(' 曾提供链接 ')[1]!).split('.')[0]), read).toEqual(expected)
      expect(fs.readFileSync(log)).toEqual(before)
    }
  } finally {
    fs.rmSync(place.root, { recursive: true, force: true })
    fs.rmSync(place.state, { recursive: true, force: true })
  }
})
