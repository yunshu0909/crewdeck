import { describe, it } from 'vitest'

// 给「没过的单独重跑」用的样本：重跑命令要正好选中这几项里的一项。平常的单测不收这个文件夹。
describe('分组', () => {
  it('这一项(1)', () => { throw new Error('等不到') })
  it('这一项(1) 的邻居', () => undefined)
})
it.skip('主动跳过的', () => undefined)
