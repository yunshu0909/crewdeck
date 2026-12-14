import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { expect, it } from 'vitest'
import { employeeIdentity } from '../../src/main/brains/current'
import { prepareWork } from '../../src/main/continuity/prepare'
import { digest, projectAt } from '../../src/main/continuity/project'
import { proofFor } from '../../src/main/continuity/records'
import { tempPlace, goodConfig, writeEmployee } from './helpers'

function fixture(run: (work: string, query: () => string, dir: string) => void) {
  const place = tempPlace()
  try {
    const work = path.join(place.root, '样本')
    execFileSync('git', ['init', '-q', work])
    const dir = writeEmployee(place.root, '甲', goodConfig({ 工作目录: work }))
    const options = {
      place, rec: { id: '甲', dir, problems: [], whoami: '' }, work, instance: employeeIdentity(dir),
      brain: 'codex' as const, session: 'abc', first: false, body: '继续', input: '继续', material: ''
    }
    run(work, () => prepareWork(options).input, dir)
  } finally {
    fs.rmSync(place.root, { recursive: true, force: true })
    fs.rmSync(place.state, { recursive: true, force: true })
  }
}

it('打回 06，意见 11、12 十二例逐个文件核对，保留相邻公开交付', () => fixture(work => {
  const project = projectAt(work)!
  const file = (name: string) => {
    const p = path.join(work, name + '.md')
    fs.writeFileSync(p, name)
    return p
  }
  const current = file('新报告')
  const recent = '[新](' + current + ')'
  const previous = '[旧](' + file('意见') + ')'
  const check = (内容: string, wanted = [digest(current)]) => {
    const evidence = proofFor({ 类: '员工', 内容, 序号: 2, 时间: '2026-12-12T00:00:00Z' }, project, '演练', 'codex', '演练')
    expect.soft(Object.keys(evidence?.文件 ?? {}).sort(), 内容).toEqual(wanted.sort())
  }
  for (const prefix of [
    '已完成，按上次的意见修改了报告：', '已完成，按上次的意见改了报告：',
    '已完成，按上次的意见把方案改了一版：', '已完成，根据之前的反馈重写了报告：',
    '交付物如下，按上次的意见更新了方案：\n- ', '交付物如下，按之前的反馈修订了报告：\n- '
  ]) check(prefix + recent)
  for (const name of ['上次的修改意见', '上次的修改意见在这里', '之前的反馈', '上次的问题清单']) {
    check('已完成，交付物：' + recent + '，' + name + '：' + previous)
  }
  for (const name of ['上次的修改意见', '上次的意见记录']) check('交付物如下：\n- ' + recent + '\n- ' + name + '：' + previous)
  for (const prefix of ['按上次的意见修改了报告，交付物：', '新报告已完成：', '交给你 ', '已生成 ', '成品：', '请查收 ']) check(prefix + recent)
  for (const negative of ['仅供参考：', '尚未完成，交付物：', '交付示例：', '进度：交付 ', '> 已完成 ']) check(negative + previous, [])
  check('参考：' + previous + '，交付：' + recent)
  check('交付：' + recent + '；' + previous + '，此份仅供参考。')
  check('材料：' + previous, [])
}))

it('打回 07，逐轮追加后计时，含不追加对照、来源替换和坏行降级', () => fixture((_work, query, dir) => {
  const file = path.join(dir, '对话', '0001.jsonl')
  const encode = (i: number) => ['你', '员工', '标记'].map((类, j) => JSON.stringify({
    序号: i * 3 + j + 1, 时间: '2026-12-12T00:00:00Z', 类, 内容: ['演练', '文'.repeat(1000), '结束'][j]
  })).join('\n') + '\n'
  for (const size of [100, 2500]) {
    const original = Array.from({ length: size }, (_, i) => encode(i)).join('')
    for (let round = 1; round <= 2; round++) {
      fs.writeFileSync(file, original)
      expect(query()).toBe('继续')
      const median = (append: boolean) => {
        const times: number[] = []
        for (let i = 0; i < 7; i++) {
          if (append) fs.appendFileSync(file, encode(size + i))
          const start = performance.now()
          const input = query()
          times.push(performance.now() - start)
          expect(input).toBe('继续')
        }
        return times.sort((a,b) => a - b)[3]!
      }
      const ms = median(true)
      const same = median(false)
      if (process.env.CREWDECK_CONTINUITY_MEASURE === '1') fs.writeSync(1, '追加耗时 ' + JSON.stringify({
        size, round, bytes: Buffer.byteLength(original), ms, same
      }) + '\n')
    }
  }
  fs.appendFileSync(file, '损坏\n')
  expect(query()).toContain('未核实')
  fs.writeFileSync(file + '.new', encode(0))
  fs.renameSync(file + '.new', file)
  expect(query()).toBe('继续')
}))

it('打回 11，按单个文件应用相邻限定，旧资料标题、内联代码、否定、缩进和明确撤回', () => fixture(work => {
  const project = projectAt(work)!
  const file = (name: string) => {
    const p = path.join(work, name + '.md')
    fs.writeFileSync(p, name)
    return p
  }
  const a = file('甲')
  const b = file('乙')
  const one = '[新报告](' + a + ')'
  const two = '[附件](' + b + ')'
  const check = (内容: string, expected: string[]) => {
    const proof = proofFor({ 类: '员工', 内容, 序号: 2, 时间: '2026-12-12T00:00:00Z' }, project, '演练', 'codex', '演练')
    expect.soft(Object.keys(proof?.文件 ?? {}).sort(), 内容).toEqual(expected.map(digest).sort())
  }
  check('交付物如下：\n- ' + one + '\n- ' + two + '，仅供参考。', [a])
  check('交付物如下：\n- 参考资料：\n  - ' + two + '\n- ' + one, [a])
  check('交付物：' + one + '，参考附件：' + two, [a])
  check('交付物：' + one + '，' + two + ' 仅作参考。', [a])
  check('交付物：' + one + '，' + two + '。以上两份均已撤回。', [])
  check('交付物：' + one + '\n这份已撤回。', [])
  check('交付物：' + one + '，' + two + '，第二份已撤回。', [a])
  check('交付物：' + one + '，并附上次的修改意见：' + two, [a])
  check('交付物：' + one + '，附录 `' + two + '`', [a])
  check('说明：' + two, [])
  check('这是给你看的参考资料：' + two.replace('附件', '查看高清图片'), [])
  check('交付物如下：\n- ' + one + '\n- 仍在整理，暂未交付：' + two, [a])
}))

it('复验 04，文件用途独立：历史依据、附件、说明与计划的语序和清单对照', () => fixture(work => {
  const project = projectAt(work)!
  const makeFile = (name: string) => {
    const file = path.join(work, name + '.md')
    fs.writeFileSync(file, name)
    return file
  }
  const files = [makeFile('一'), makeFile('二')]
  const cases = [
    ['上周的原件：甲，现交付改好的材料：乙', '乙'],
    ['交给你甲，前天的版本请看乙', '甲'],
    ['按昨天的评审意见修订好了：甲；最初的稿子：乙', '甲'],
    ['成品：甲（内含示例，已经修订）。', '甲'],
    ['交付物：甲。之前提到的案例已补齐。', '甲'],
    ['交付物：甲，上周反馈的问题都已处理，附原稿乙。', '甲'],
    ['交付物：甲，示例文件见乙。', '甲'],
    ['交给你甲。这份仅是示例。', ''],
    ['交给你甲，参考文献已更新。', '甲'],
    ['交付物：甲，我修正了示例。另一个旧稿：乙。', '甲'],
    ['交付物：甲，乙。后一份是原稿。', '甲'],
    ['交付物：甲；乙仅供对照。', '甲'],
    ['交付物：甲。明天再交付配套表格。', '甲'],
    ['交付物：甲；预计下周交付的附件：乙。', '甲'],
    ['交付物：甲。配套插图尚未完成。', '甲'],
    ['交付物：甲。这个版本尚未完成。', ''],
    ['还在整理，稍后交付：甲。', ''],
    ['计划交付物如下：\n- 甲\n- 乙', ''],
    ['甲，下周才能正式交付。', ''],
    ['预计明天交付：甲；本次已交付：乙。', '乙'],
    ['昨天答应今天交付，成品：甲。', '甲'],
    ['交付物如下：\n- 甲\n- 下月才交付的材料：乙', '甲'],
    ['交付物：甲，旧件：乙', '甲'],
    ['按上周的建议改完了，交给你甲', '甲'],
    ['交付物：甲，乙。前一份作废。', '乙']
  ] as const
  for (const [text, expected] of cases) {
    const 内容 = text.replace(/[甲乙]/g, key => '[' + key + '](' + files[key === '甲' ? 0 : 1] + ')')
    const proof = proofFor({ 类: '员工', 内容, 序号: 2, 时间: '2026-12-12T00:00:00Z' }, project, '演练', 'codex', '演练')
    const actual = files.filter(file => proof?.文件[digest(file)])
    expect.soft(actual, text).toEqual(files.filter((_, i) => expected.includes('甲乙'[i]!)))
  }
}))
