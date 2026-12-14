import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { employeeIdentity } from '../../src/main/brains/current'
import { digest, projectAt } from '../../src/main/continuity/project'
import { proofFor, snapshot } from '../../src/main/continuity/records'
import { appendEntry } from '../../src/main/conversation/log'
import { applyDraft, readBook, writeBook } from '../../src/main/tasks/ledger'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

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
