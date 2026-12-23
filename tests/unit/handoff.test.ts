import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { appendEntry } from '../../src/main/conversation/log'
import { HANDOFF_LIMIT, buildHandoff, writeHandoff } from '../../src/main/handoff/build'
import { addMemory } from '../../src/main/memory/store'
import { goodConfig, tempRoot, writeEmployee } from './helpers'

function convo() {
  const dir = writeEmployee(tempRoot(), '演练员工', goodConfig())
  appendEntry(dir, '你', '暗号是蓝鲸，记着')
  for (let i = 1; i <= 6; i++) appendEntry(dir, '你', `早先第 ${i} 句`)
  appendEntry(dir, '确认', { 卡: 'c1', 状态: '等你', 种类: '命令', 命令: 'rm -rf build', 目录: '/p' })
  appendEntry(dir, '确认', { 卡: 'c1', 状态: '你拒绝了' })
  appendEntry(dir, '过程', { 种类: '命令', 标题: 'npm test', 结果: '做完了', 输出: '命令输出里的秘密行 SyntheticOutput99' })
  for (let i = 1; i <= 30; i++) {
    appendEntry(dir, '你', `中间第 ${i} 句 ${'很长'.repeat(i === 30 ? 1000 : 1)}`)
    appendEntry(dir, '员工', `中间回第 ${i} 句`)
  }
  appendEntry(dir, '你', '最后一句：把 todo 改了')
  appendEntry(dir, '标记', '开始')
  appendEntry(dir, '员工', '我改到一半（没说完）')
  appendEntry(dir, '标记', '被打断')
  addMemory(dir, '老板喜欢短句')
  return dir
}

describe('交接要点', () => {
  it('被打断那一步不拿没确认送达的选项当老板说的话', () => {
    const dir = writeEmployee(tempRoot(), '演练员工', goodConfig())
    appendEntry(dir, '你', '请先选一个')
    appendEntry(dir, '员工', '船帆选猫还是狗？', undefined, { 选择: [{ 标题: '船帆选猫还是狗？', 选项: ['猫', '狗'] }] })
    appendEntry(dir, '你', '红色', undefined, { 答题: 2 })
    appendEntry(dir, '标记', '开始')
    appendEntry(dir, '标记', '被打断')
    const text = buildHandoff({ dir, 名字: '演练员工', 从: 'codex', 到: 'dsh', now: new Date('2026-11-29T03:10:00Z'), 原因: '新开会话' })
    expect(text).not.toContain('红色')
    expect(text).toContain('请先选一个')
  })

  it('点选项但没被确认收下的那句，不进交接；确认收下的才进', () => {
    const dir = writeEmployee(tempRoot(), '演练员工', goodConfig())
    appendEntry(dir, '员工', '船帆用哪种颜色？', undefined, { 选择: [{ 标题: '船帆用哪种颜色？', 选项: ['白色', '红色'] }] })
    appendEntry(dir, '你', '船帆用哪种颜色？：白色', undefined, { 答题: 1 })
    appendEntry(dir, '你', '红色', undefined, { 答题: 1 })
    appendEntry(dir, '标记', '答了题 #1')
    const text = buildHandoff({ dir, 名字: '演练员工', 从: 'codex', 到: 'dsh', now: new Date('2026-11-29T03:10:00Z'), 原因: '新开会话' })
    expect(text).not.toContain('白色')
    expect(text).toContain('红色')
  })

  it.each(['你停下了（还没发给大脑）', '大脑没接上：没登录'])('没发给大脑的普通话不进交接（%s），重试送达后才算说过', (mark) => {
    const dir = writeEmployee(tempRoot(), '演练员工', goodConfig())
    appendEntry(dir, '你', '早先聊过的')
    appendEntry(dir, '员工', '好')
    const held = appendEntry(dir, '你', '先取消的这句', undefined, { 附件: [{ 名字: '粘贴图片.png', 路径: '附件/粘贴图片.png', 种类: '图片' }] })
    for (const m of ['开始', mark, '结束']) appendEntry(dir, '标记', m)
    const make = () => buildHandoff({ dir, 名字: '演练员工', 到: 'codex', now: new Date('2026-11-29T03:10:00Z'), 原因: '新开会话' })
    expect(make()).toContain('早先聊过的')
    expect(make()).not.toMatch(/先取消的这句|粘贴图片/)
    for (const m of ['开始', `重试已送达 #${held.序号}`, '结束']) appendEntry(dir, '标记', m)
    expect(make()).toContain('先取消的这句')
  })

  it('X1 换大脑的简版保留近期原话与中断，去掉早年的原话、整段记忆和命令输出', () => {
    const dir = convo()
    const text = buildHandoff({ dir, 名字: '演练员工', 从: 'codex', 到: 'dsh', now: new Date('2026-11-28T03:10:00Z'), 原因: '换大脑' })
    expect(text).toContain('Codex → DeepSeek Harness')
    expect(text).not.toContain('暗号是蓝鲸，记着')
    expect(text).not.toContain('早先第 4 句')
    expect(text).not.toContain('早先第 6 句') // 最早 5 句之外、也不在最近里
    expect(text).toContain('最后一句：把 todo 改了')
    expect(text).toContain('中间回第 30 句')
    expect(text).not.toContain('rm -rf build')
    expect(text).toMatch(/被打断/)
    expect(text).not.toContain('老板喜欢短句')
    expect(text).toContain('{员工文件夹}/对话/')
    expect(text).not.toContain(dir) // 不写死本机路径
    expect(text).not.toContain('SyntheticOutput99')
    expect(text.length).toBeLessThanOrEqual(HANDOFF_LIMIT)
    const file = writeHandoff(dir, text, { dir, 名字: '演练员工', 从: 'codex', 到: 'dsh', 原因: '换大脑' })
    expect(file).toMatch(/^\d{4}-.*\.md$/)
    expect(fs.readFileSync(path.join(dir, '交接', file), 'utf8')).toBe(text)
  })

  it('X1b 交接要点里的钥匙打码', () => {
    const dir = writeEmployee(tempRoot(), '演练员工', goodConfig())
    fs.mkdirSync(path.join(dir, '对话'), { recursive: true })
    fs.writeFileSync(path.join(dir, '对话', '0001.jsonl'), JSON.stringify({ 序号: 1, 时间: 't', 类: '你', 内容: '钥匙 ghp_abcdefghijklmnopqrstuvwxyz0123456789' }) + '\n')
    const text = buildHandoff({ dir, 名字: '演练员工', 到: 'codex', 原因: '新开会话' })
    const file = writeHandoff(dir, text, { dir, 名字: '演练员工', 到: 'codex', 原因: '新开会话' })
    expect(fs.readFileSync(path.join(dir, '交接', file), 'utf8')).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789')
  })

  it('X1c 被打断只看最后一轮（后面跟着「结束」也认得）；早先被打断、后来做完的不写', () => {
    const dir = writeEmployee(tempRoot(), '演练员工', goodConfig())
    appendEntry(dir, '你', '第一件')
    appendEntry(dir, '标记', '开始')
    appendEntry(dir, '标记', '被打断')
    appendEntry(dir, '标记', '结束')
    appendEntry(dir, '你', '第二件')
    appendEntry(dir, '标记', '开始')
    appendEntry(dir, '员工', '做完了')
    appendEntry(dir, '标记', '结束')
    expect(buildHandoff({ dir, 名字: '演练员工', 到: 'codex', 原因: '新开会话' })).not.toContain('被打断的那一步')
    appendEntry(dir, '你', '第三件')
    appendEntry(dir, '标记', '开始')
    appendEntry(dir, '标记', '被打断')
    appendEntry(dir, '标记', '结束')
    const t = buildHandoff({ dir, 名字: '演练员工', 到: 'codex', 原因: '新开会话' })
    expect(t).toContain('被打断的那一步')
    expect(t).toContain('老板说「第三件」')
  })

  it('X1d 每块都很长时也不超上限，拒绝过的事和记得的事还在；卡上的数据根路径写成 {根}', () => {
    const root = tempRoot()
    const dir = writeEmployee(root, '演练员工', goodConfig())
    for (let i = 1; i <= 5; i++) appendEntry(dir, '你', `早 ${i} ${'长'.repeat(19000)}`)
    for (let i = 1; i <= 30; i++) {
      appendEntry(dir, '确认', { 卡: `c${i}`, 状态: '等你', 种类: '命令', 命令: `rm -rf x${i} ${'y'.repeat(5000)}`, 目录: path.join(root, '演练项目') })
      appendEntry(dir, '确认', { 卡: `c${i}`, 状态: '你拒绝了' })
    }
    for (let i = 1; i <= 20; i++) appendEntry(dir, '员工', `回 ${i} ${'话'.repeat(19000)}`)
    fs.writeFileSync(path.join(dir, '记忆/长期要记的.md'), '### 老板的规矩和偏好\n- **汇报**：老板喜欢短句')
    const t = buildHandoff({ dir, root, 名字: '演练员工', 到: 'codex', 原因: '新开会话' })
    expect(t.length).toBeLessThanOrEqual(12000)
    expect(t).toContain('rm -rf x30')
    expect(t).toContain('老板喜欢短句')
    expect(t).toContain('{根}/演练项目')
    expect(t).not.toContain(root)
  })

  it('X1e 最近往来的普通短句完整保留；拒绝过的改名、联网写清去哪；卡上目录的真实路径（去掉链接后）也不写死', () => {
    const root = tempRoot()
    const dir = writeEmployee(root, '演练员工', goodConfig())
    for (let i = 1; i <= 9; i++) {
      appendEntry(dir, '你', `问题${i}：预算表第 ${i} 行怎么填`)
      appendEntry(dir, '员工', `回复${i}：收到，会整理成表格`)
    }
    const real = fs.realpathSync(root)
    appendEntry(dir, '确认', { 卡: 'm', 状态: '等你', 种类: '改文件', 文件: [{ 路径: 'report.md', 改法: '改名到 archive.md' }], 目录: path.join(real, '演练项目') })
    appendEntry(dir, '确认', { 卡: 'm', 状态: '你拒绝了' })
    appendEntry(dir, '确认', { 卡: 'n', 状态: '等你', 种类: '命令', 命令: 'curl x', 网络: 'example.test' })
    appendEntry(dir, '确认', { 卡: 'n', 状态: '你拒绝了' })
    const t = buildHandoff({ dir, root, 名字: '演练员工', 到: 'codex', 原因: '新开会话' })
    expect(t).toContain('回复8：收到，会整理成表格')
    expect(t).toContain('问题9：预算表第 9 行怎么填')
    expect(t).toContain('改名到 archive.md')
    expect(t).toContain('example.test')
    expect(t).not.toContain(real)
    expect(t).not.toContain(root)
  })

  it('X1f 深目录里的改名留得住目的地；被打断那一步写出没跑完的步骤；原话里的数据根路径先换再截', () => {
    const root = path.join(tempRoot(), 'a'.repeat(120), 'b'.repeat(120))
    fs.mkdirSync(root, { recursive: true })
    const dir = writeEmployee(root, '演练员工', goodConfig())
    appendEntry(dir, '你', `看一下 ${path.join(root, '演练项目', 'x.txt')} ${'很长'.repeat(400)}`)
    const deep = path.join(root, '演练项目', 'c'.repeat(150))
    appendEntry(dir, '确认', { 卡: 'm', 状态: '等你', 种类: '改文件', 文件: [{ 路径: path.join(deep, 'report.md'), 改法: `改名到 ${path.join(deep, 'archive.md')}` }] })
    appendEntry(dir, '确认', { 卡: 'm', 状态: '你拒绝了' })
    appendEntry(dir, '你', '跑一下检查')
    appendEntry(dir, '标记', '开始')
    appendEntry(dir, '过程', { 种类: '命令', 标题: 'sh check.sh', 结果: '没跑完' })
    appendEntry(dir, '标记', '你停下了')
    appendEntry(dir, '标记', '结束')
    const t = buildHandoff({ dir, root, 名字: '演练员工', 到: 'codex', 原因: '新开会话' })
    expect(t).toContain('archive.md')
    expect(t).toContain('停在：sh check.sh（没跑完）')
    expect(t).not.toContain(root.slice(0, 60))
  })
})
