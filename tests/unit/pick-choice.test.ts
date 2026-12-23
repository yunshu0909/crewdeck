import { describe, expect, it } from 'vitest'
import { readPick } from '../../src/main/pick-choice'
import { MASK } from '../../src/main/conversation/redact'
import type { LogEntry, MessageChoice } from '../../src/shared/types'

const ask = (序号: number, 选择: MessageChoice[], 会话 = 's1') => ({ 序号, 时间: '2026-12-23T00:00:00.000Z', 类: '员工', 内容: '问', 选择, 会话 }) as LogEntry
const pet: MessageChoice = { 标题: '猫还是狗？', 选项: ['猫', '狗'] }
const size: MessageChoice = { 标题: '多大？', 选项: ['大', '小'] }
const text = (entries: LogEntry[], answers: unknown, session: string | undefined = 's1', files = 0) => readPick(entries, 1, answers, session, files).text

describe('回答提问：核对，写成发回去的那句话', () => {
  it('只有这一题、还是同一段会话：只发回答；选了再补充的分两行', () => {
    expect(text([ask(1, [pet])], [{ 选: ['狗'], 写: '' }])).toBe('狗')
    expect(text([ask(1, [pet])], [{ 选: ['狗'], 写: '小一点' }])).toBe('狗\n补充：小一点')
    expect(text([ask(1, [pet])], [{ 选: [], 写: '养鱼' }])).toBe('养鱼')
  })

  it('还有别的题没答，或者换过会话：带上题面，免得答错题', () => {
    expect(text([ask(1, [pet]), ask(2, [size])], [{ 选: ['狗'], 写: '' }])).toBe('猫还是狗？：狗')
    expect(text([ask(1, [pet])], [{ 选: ['狗'], 写: '' }], 's2')).toBe('猫还是狗？：狗')
  })

  it('几题里有跳过的：写明跳过；全空的不发，只放了图可以发', () => {
    const two = [ask(1, [pet, size])]
    const none = { 选: [], 写: ' ' }
    expect(text(two, [{ 选: ['狗'], 写: '' }, none])).toBe('猫还是狗？：狗\n多大？：（跳过，没答）')
    expect(() => text(two, [none, none])).toThrow('还没选，也没写')
  })

  it('只放了图也算答了，写明第几份是答哪题的；和实际份数对不上的不发', () => {
    const two = [ask(1, [pet, size])]
    const say = (选: string[], 件: number) => ({ 选, 写: '', 件 })
    expect(text(two, [say(['狗'], 1), say([], 2)], 's1', 3)).toBe('猫还是狗？：狗\n（附件第 1 份）\n多大？：（附件第 2、3 份）')
    expect(text([ask(1, [pet])], [say([], 1)], 's1', 1)).toBe('')
    expect(text([ask(1, [pet]), ask(2, [size])], [say([], 1)], 's1', 1)).toBe('猫还是狗？：（附件第 1 份）')
    expect(() => text(two, [say(['狗'], 0), say([], 0)], 's1', 1)).toThrow('附件和题对不上')
    expect(() => text(two, [say(['狗'], -1), say([], 1)], 's1', 0)).toThrow('附件和题对不上')
  })

  it('不在选项里的、单选给了两个的、题数不对的、打了码的：都不发', () => {
    const one = [ask(1, [pet])]
    expect(() => text(one, [{ 选: ['鱼'], 写: '' }])).toThrow('选项不对')
    expect(() => text(one, [{ 选: ['猫', '狗'], 写: '' }])).toThrow('选项不对')
    expect(() => text(one, [])).toThrow('题数对不上')
    expect(() => text([ask(1, [{ 标题: '哪把？', 选项: [MASK, '新的'] }])], [{ 选: [MASK], 写: '' }])).toThrow('打码')
  })
})
