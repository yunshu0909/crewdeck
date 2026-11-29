import { describe, expect, it } from 'vitest'
import { Broker } from '../../src/main/approvals/broker'

const ask = { 种类: '命令' as const, 命令: 'rm -rf build', 目录: '/p' }

describe('确认中转', () => {
  it('B1 每张卡编号随机、不重复；只能答一次', () => {
    const b = new Broker()
    const c1 = b.open({ 员工: '甲', 会话: 's1', 轮: 't1', 大脑请求: '1:100', ask })
    const c2 = b.open({ 员工: '甲', 会话: 's1', 轮: 't1', 大脑请求: '1:101', ask })
    expect(c1.卡).toMatch(/^[0-9a-f-]{36}$/)
    expect(c1.卡).not.toBe(c2.卡)
    expect(b.pending('甲')).toHaveLength(2)
    expect(b.take(c1.卡, '甲').大脑请求).toBe('1:100')
    expect(() => b.take(c1.卡, '甲')).toThrow(/作废|答过/)
    expect(b.pending('甲').map((c) => c.卡)).toEqual([c2.卡])
  })

  it('B2 别的员工、不存在的卡、作废的卡都答不了', () => {
    const b = new Broker()
    const c = b.open({ 员工: '甲', 会话: 's1', 轮: 't1', 大脑请求: '1:1', ask })
    expect(() => b.take(c.卡, '乙')).toThrow()
    expect(() => b.take('不存在', '甲')).toThrow()
    const gone = b.expire((x) => x.轮 === 't1')
    expect(gone.map((x) => x.卡)).toEqual([c.卡])
    expect(() => b.take(c.卡, '甲')).toThrow(/作废/)
    expect(b.expire((x) => x.轮 === 't1')).toEqual([])
  })
})
