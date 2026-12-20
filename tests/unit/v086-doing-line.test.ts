import { describe, expect, it } from 'vitest'
import { bareCommand, doingLine, doingParts, type LiveView } from '../../src/renderer/components/Timeline'
import { selfChecking, selfLive, selfTask } from '../../src/renderer/components/selfWork'
import type { SelfWork } from '../../src/shared/types'

// 0.8.6：干活那一行说清在干什么（两步之间显示刚做完的一步，长命令只露一行摘要）

const T = 1_700_000_000_000
const live = (over: Partial<LiveView> = {}): LiveView => ({ text: '', steps: [], ...over })
const step = (over: Record<string, unknown> = {}) => ({ itemId: 'a', 种类: '命令', 标题: 'npm test', 最后一行: '', 第: 3, ...over })

describe('命令摘要', () => {
  it('D1 摘掉外层 shell，现有行为不回归', () => {
    expect(bareCommand('/bin/zsh -lc "npm test"')).toBe('npm test')
    expect(bareCommand('/bin/bash -c "git status"')).toBe('git status')
    expect(bareCommand('npm test')).toBe('npm test')
  })

  it('D2 heredoc 写文件只露「写 文件名」', () => {
    const cmd = `/bin/zsh -lc "set -e\ncat > '/tmp/空间盘点.py' <<'PY'\nimport collections\nPY"`
    const got = bareCommand(cmd)
    expect(got).toBe('写 空间盘点.py')
    expect(got).not.toContain('import')
    expect(got).not.toContain('<<')
    expect(got).not.toContain('\n')
  })

  it('D3 heredoc 喂解释器只露「跑 解释器（一段脚本）」', () => {
    expect(bareCommand("python3 - <<'PY'\nprint(1)\nPY")).toBe('跑 python3（一段脚本）')
    expect(bareCommand("node <<'JS'\nconsole.log(1)\nJS")).toBe('跑 node（一段脚本）')
  })

  it('D10 常见 heredoc 写法：只认正文前的命令和重定向，不把正文当命令', () => {
    const cases: Array<[string, string]> = [
      ["cat <<'PY' > /tmp/a.py\nimport collections\nPY", '写 a.py'],
      ["cat >> 'a b.py' <<'PY'\nimport collections\nPY", '写 a b.py'],
      ["cd /tmp && cat > 文件.py <<'PY'\nimport collections\nPY", '写 文件.py'],
      ["cat > 文件.py <<'PY' # 注释\nimport collections\nPY", '写 文件.py'],
      ["cat <<'PY' | tee 文件.py\nimport collections\nPY", '写 文件.py'],
      ["cat > my\\ file.py <<'PY'\nimport collections\nPY", '写 my file.py'],
      ["tee >/dev/null 文件.py <<'PY'\nimport collections\nPY", '写 文件.py'],
      ["cat -n <<'EOF'\nimport collections\nEOF", 'cat -n（一段脚本）'],
      ["python3 - <<'PY'\ncat > example.txt <<'X'\nX\nPY", '跑 python3（一段脚本）'],
      ["# It's a test\ncat > a.py <<'PY'\nimport collections\nPY", '写 a.py'],
      ["cat <<'EOF' # example > README.md\nimport collections\nEOF", 'cat（一段脚本）'],
      ["cat > '#带井号的文件.py' <<'PY'\nimport collections\nPY", '写 #带井号的文件.py'],
      [`python3 -c 'print("示例 << WORD")'`, `python3 -c 'print("示例 << WORD")'`]
    ]
    for (const [cmd, want] of cases) {
      const got = bareCommand(cmd)
      expect(got, cmd).toBe(want)
      expect(got, cmd).not.toContain('import collections')
    }
  })

  it('D4 长命令和多行命令压成一行、截到 60 字', () => {
    const long = 'echo ' + '甲'.repeat(200)
    const got = bareCommand(long)
    expect(got.length).toBeLessThanOrEqual(60)
    expect(got.endsWith('…')).toBe(true)
    const multi = bareCommand('echo 甲\n\n   echo   乙')
    expect(multi).not.toContain('\n')
    expect(multi).not.toMatch(/\s{2,}/)
    expect(multi).toBe('echo 甲 echo 乙')
  })
})

describe('干活那一行', () => {
  it('D5 有正在跑的步骤：照旧「跑命令 … · 第 N 步」', () => {
    expect(doingLine(live({ n: 3, steps: [step()] }))).toBe('跑命令 npm test · 第 3 步')
  })

  it('D6 没有在跑、有刚做完的一步：写刚跑完什么、第几步、过了多久', () => {
    const l = live({ n: 66, last: { 种类: '命令', 标题: 'npm test', 结束: T } })
    expect(doingLine(l, T + 8000)).toBe('刚跑完命令 npm test · 第 66 步（已经 8 秒）')
    expect(doingLine(l, T + 500)).toBe('刚跑完命令 npm test · 第 66 步')
    expect(doingLine(l, T + 185000)).toBe('刚跑完命令 npm test · 第 66 步（已经 3 分钟）')
  })

  it('D7 员工写了新的「进度：」优先，不显示刚跑完', () => {
    const l = live({ n: 66, 进度: '在整理资料', 进度在第: 66, last: { 种类: '命令', 标题: 'npm test', 结束: T } })
    expect(doingLine(l, T + 8000)).toBe('在整理资料 · 第 66 步')
  })

  it('D8 只有步数、没有刚做完的步骤：仍是「第 N 步」', () => {
    expect(doingLine(live({ n: 66 }))).toBe('第 66 步')
    expect(doingLine(undefined)).toBe('在想')
  })

  it('D13 侧栏用短状态词 + 命令 + 步数耗时，命令和耗时都看得到', () => {
    const ok = live({ n: 2, last: { 种类: '命令', 标题: 'npm test', 结束: T, 结果: '做完了' } })
    expect(doingParts(ok, T + 2000, true)).toEqual({ st: '跑完', what: 'npm test', tail: '第 2 步 · 2 秒' })
    const no = live({ n: 2, last: { 种类: '命令', 标题: 'touch 标记', 结束: T, 结果: '没做（你拒绝了或作废了）' } })
    expect(doingParts(no, T + 2000, true)).toEqual({ st: '没跑', what: 'touch 标记', tail: '第 2 步 · 2 秒' })
    const running = live({ n: 1, steps: [step({ 第: 1 })] })
    expect(doingParts(running, T, true)).toEqual({ st: '正在干活', what: 'npm test', tail: '第 1 步' })
  })

  it('D12 写文件的摘要再长也截到 60 字，不露正文', () => {
    const name = '空间盘点'.repeat(20)
    const got = bareCommand(`cat > '/tmp/${name}.py' <<'PY'\nimport collections\nPY`)
    expect(got.length).toBeLessThanOrEqual(60)
    expect(got.endsWith('…')).toBe(true)
    expect(got.startsWith('写 空间盘点')).toBe(true)
    expect(got).not.toContain('import collections')
  })

  it('D11 失败、没做、拒绝不说成刚跑完/刚改完', () => {
    const failed = live({ n: 2, last: { 种类: '命令', 标题: 'npm test', 结束: T, 结果: '失败了' } })
    expect(doingLine(failed, T + 500)).toBe('命令没做成 npm test · 第 2 步')
    const skipped = live({ n: 2, last: { 种类: '命令', 标题: 'touch 标记', 结束: T, 结果: '没做（你拒绝了或作废了）' } })
    expect(doingLine(skipped, T + 500)).toBe('没跑命令 touch 标记 · 第 2 步')
    const fileBad = live({ n: 2, last: { 种类: '改文件', 标题: 'Timeline.tsx', 结束: T, 结果: '没做成' } })
    expect(doingLine(fileBad, T + 500)).toBe('改文件没做成 Timeline.tsx · 第 2 步')
  })

  it('D9 正在跑的长命令摘要不超过 60 字，不带 heredoc 正文', () => {
    const cmd = `/bin/zsh -lc "set -e\ncat > '/tmp/空间盘点.py' <<'PY'\n${'import collections\n'.repeat(20)}PY"`
    const line = doingLine(live({ n: 1, steps: [step({ 标题: cmd, 第: 1 })] }))
    const m = /^跑命令 (.*) · 第 1 步$/.exec(line)
    expect(m).not.toBeNull()
    expect(m![1]!.length).toBeLessThanOrEqual(60)
    expect(line).not.toContain('import collections')
  })
})
describe('#139 后台活交回后员工自己那一轮（定稿 S1/S2/R2/R3/R4）', () => {
  const work = (over: Partial<SelfWork> = {}): SelfWork => ({
    名字: '研发员工', 大脑: 'Claude', 开始: new Date(T - 18 * 60_000).toISOString(), 件数: 2, 显示: true, 步数: 0,
    记录: [{ 时间: new Date(T - 18 * 60_000).toISOString(), 一句: '在核对交回的 2 件' }], ...over
  })

  it('S1：不满 20 秒，或一步都没开始，写核对那句；没交回的件写在看后台的活', () => {
    expect(selfLive(work({ 显示: false, 在跑: { 种类: '命令', 标题: 'ls', 开始: T, 第: 1 } }))).toBeUndefined()
    expect(selfLive(work())).toBeUndefined()
    expect(selfChecking(work())).toBe('在核对交回的 2 件')
    expect(selfChecking(work({ 件数: 0 }))).toBe('在看后台的活')
  })

  it('S2/R2：满 20 秒照普通一轮写法：进度句优先，之后又开始新一步就写那一步，带第几步', () => {
    const running = { 种类: '命令', 标题: '/bin/zsh -lc "npm run test:e2e"', 开始: T - 3 * 60_000, 第: 46 }
    expect(doingLine(selfLive(work({ 步数: 46, 进度: '在跑窗口测试', 进度在第: 46, 在跑: running }))!, T)).toBe('在跑窗口测试 · 第 46 步')
    expect(doingLine(selfLive(work({ 步数: 47, 进度: '在跑窗口测试', 进度在第: 46, 在跑: { ...running, 第: 47 } }))!, T)).toBe('跑命令 npm run test:e2e · 第 47 步')
    expect(doingLine(selfLive(work({ 步数: 3, 刚做完: { 种类: '改文件', 标题: 'Profile.tsx', 结束: T - 5000, 第: 3 } }))!, T)).toBe('刚改完文件 Profile.tsx · 第 3 步（已经 5 秒）')
    expect(doingParts(selfLive(work({ 步数: 46, 进度: '在跑窗口测试', 进度在第: 46 }))!, T).what).toBe('在跑窗口测试')
  })

  it('R3/R4：托盘行名字「员工名 · 在干什么」，面板标题「员工名 · 帮手交回后接着干的活」，编号 0、在做、带记录', () => {
    const row = selfTask(work(), '在跑窗口测试')
    expect(row).toMatchObject({ 编号: 0, 标题: '研发员工 · 在跑窗口测试', 状态: '在做', 进度: '在跑窗口测试', 大脑: 'Claude' })
    expect(row.记录).toHaveLength(1)
    expect(selfTask(work(), '在跑窗口测试', true).标题).toBe('研发员工 · 帮手交回后接着干的活')
  })
})
