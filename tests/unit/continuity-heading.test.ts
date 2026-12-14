import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { projectAt } from '../../src/main/continuity/project'
import { proofFor } from '../../src/main/continuity/records'
import { tempRoot } from './helpers'

it('意见 8，前情分句不遮住交付标题，参考标题和旧版本不继承前面的完成字样', () => {
  const dir = tempRoot()
  try {
    execFileSync('git', ['init', '-q', dir])
    const project = projectAt(dir)!
    const file = path.join(dir, '报告.md')
    fs.writeFileSync(file, '合成样本')
    const link = '[报告](' + file + ')'
    const recorded = (内容: string) => !!proofFor({
      类: '员工', 内容, 序号: 1, 时间: '2026-12-12T00:00:00Z'
    }, project, '演练', 'codex', '会话')
    for (const heading of [
      '按上次说的改好了，交付物如下：',
      '已完成，上次提到的三处都改了，交付物如下：',
      '按之前讨论的方向改好了，交付物如下：',
      '根据上次的修改意见改好了，交付物如下：',
      '已完成，临时文件已清理，交付物如下：'
    ]) expect.soft(recorded(heading + '\n- ' + link), heading).toBe(true)
    for (const text of ['根据上次的修改意见改好了：', '已按上次评审意见改好 ']) {
      expect.soft(recorded(text + link), text).toBe(true)
    }
    for (const heading of [
      '已完成，参考了以下文件：', '已完成，之前的版本在这里：', '上次交付的文件仅供参考：',
      '已完成，交付物如下：\n- 参考资料：\n  ', '上次交付物如下：', '之前的版本改好了，仅作参考：'
    ]) expect.soft(recorded(heading + '\n  - ' + link), heading).toBe(false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
