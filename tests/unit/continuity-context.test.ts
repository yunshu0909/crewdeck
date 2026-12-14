import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { projectAt } from '../../src/main/continuity/project'
import { proofFor } from '../../src/main/continuity/records'
import { tempRoot } from './helpers'

it('意见 9，说明修改依据或临时文件已删除不改变前文交付用途', () => {
  const dir = tempRoot()
  try {
    execFileSync('git', ['init', '-q', dir])
    const project = projectAt(dir)!
    const file = path.join(dir, '报告.md')
    fs.writeFileSync(file, '合成样本')
    const recorded = (prefix: string) => !!proofFor({
      类: '员工', 内容: prefix + '[报告](' + file + ')', 序号: 1, 时间: '2026-12-12T00:00:00Z'
    }, project, '演练', 'codex', '会话')
    for (const prefix of [
      '已完成，按上次的意见修改：', '已生成，根据之前的反馈调整了：', '已生成，按上次的要求更新：',
      '已完成，按上次的意见修改如下：\n- ', '交付物如下，已按上次的意见修改：\n- ',
      '交付物如下，均按上次说的改了：\n- ', '以下是交付物，上次提到的三处都改了：\n- ',
      '已完成，交付物如下，临时文件已删：\n- '
    ]) expect.soft(recorded(prefix), prefix).toBe(true)
    for (const prefix of [
      '已完成，上次的文件：', '已生成，之前交付的版本：', '交付物如下，之前的版本供参考：\n- ',
      '已完成，临时文件如下：\n- ', '根据上次的意见修改：', '已完成，参考资料：\n- '
    ]) expect.soft(recorded(prefix), prefix).toBe(false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

it('意见 10，紧接新交付的历史文件和模板不继承交付用途', () => {
  const dir = tempRoot()
  try {
    execFileSync('git', ['init', '-q', dir])
    const project = projectAt(dir)!
    const makeLink = (name: string) => {
      const file = path.join(dir, name + '.md')
      fs.writeFileSync(file, name)
      return '[' + name + '](' + file + ')'
    }
    const current = makeLink('新报告')
    const older = makeLink('旧报告')
    const template = makeLink('竞品模板')
    const evidence = (内容: string) => proofFor({
      类: '员工', 内容, 序号: 1, 时间: '2026-12-12T00:00:00Z'
    }, project, '演练', 'codex', '会话')?.文件
    const expected = evidence('交给你 ' + current)
    expect(expected).toBeDefined()
    for (const reply of [
      '已完成，交付物如下：' + current + '，上次提到的旧报告在这里：' + older,
      '已完成，交付物：' + current + '，上次说的那份模板：' + template,
      '交付物如下：\n- ' + current + '\n- 上次提到的文件：' + older,
      '交付物如下：\n- ' + current + '\n- 之前说的模板：' + template,
      '已完成，新报告：' + current + '，按上次的文档对照：' + older,
      '交付物如下：\n- 之前讨论的版本：' + older + '\n- ' + current
    ]) expect.soft(evidence(reply), reply).toEqual(expected)
    for (const prefix of ['已完成，之前讨论的版本：', '已生成，按上次的方案对照：', '交付物如下：\n- 上次提到的那份稿：']) {
      expect.soft(evidence(prefix + older)).toBeUndefined()
    }
    for (const prefix of ['按上次的模板改好了：', '按上次的模板改好了，交付物如下：\n- ', '交付物如下，按之前讨论的方向更新：', '已完成，按上次说的调整：']) {
      expect.soft(evidence(prefix + current)).toEqual(expected)
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
