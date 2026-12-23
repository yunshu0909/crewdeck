import { describe, expect, it } from 'vitest'
import { repliesText, replyText, SKIPPED, splitFiles, splitReplies, withoutAsk } from '../../src/shared/ask'
import { choiceState } from '../../src/shared/choice'
import { openAsks } from '../../src/renderer/useAsk'
import type { EntryKind, LogEntry } from '../../src/shared/types'

const e = (序号: number, 类: EntryKind, 内容: unknown, extra: Partial<LogEntry> = {}) => ({ 序号, 时间: '2026-11-29T00:00:00.000Z', 类, 内容, ...extra }) as LogEntry
const ask = (序号: number, extra: Partial<LogEntry> = {}) => e(序号, '员工', '船帆选猫还是狗？\n- 猫\n- 狗', { 选择: [{ 标题: '船帆选猫还是狗？', 选项: ['猫', '狗'] }], ...extra })

describe('回话里的选择题：算不算答过', () => {
  it('后面真发出去的「你」算答过', () => {
    const state = choiceState([e(1, '你', '开始'), ask(2), e(3, '你', '猫')])
    expect(state.answered.has(2)).toBe(true)
    expect(state.unanswered).toEqual([])
  })

  it('那一句没发出去（大脑没接上、还没发就停下）不算答过', () => {
    for (const why of ['大脑没接上：连接被拒绝', '你停下了（还没发给大脑）']) {
      const state = choiceState([ask(1), e(2, '你', '猫'), e(3, '标记', '开始'), e(4, '标记', why), e(5, '标记', '结束')])
      expect(state.answered.has(1), why).toBe(false)
      expect(state.unanswered).toEqual([1])
    }
  })

  it('例行任务自动发的那句不算答过', () => {
    const state = choiceState([ask(1), { ...e(2, '你', '到点了：整理'), 例行任务: { 事: '整理' } }])
    expect(state.unanswered).toEqual([1])
  })

  it('答案插进去后连接断了（没确认送到）：题算过去，不再出按钮', () => {
    const state = choiceState([ask(1), e(2, '标记', '答题没确认 #1')])
    expect(state.stale.has(1)).toBe(true)
    expect(state.unanswered).toEqual([])
  })

  it('主进程记的「答了题 #序号」算答过；换过大脑的题算过去', () => {
    expect(choiceState([ask(1), e(2, '标记', '答了题 #1')]).answered.has(1)).toBe(true)
    const switched = choiceState([ask(1), e(2, '标记', '换成了 Claude Code · 交接要点：交接/a.md')])
    expect(switched.stale.has(1)).toBe(true)
    expect(switched.unanswered).toEqual([])
    // 换过大脑之后新问的题不受影响
    const later = choiceState([e(1, '标记', '换成了 Claude Code'), ask(2)])
    expect(later.stale.has(2)).toBe(false)
    expect(later.unanswered).toEqual([2])
  })

  it('点选时记的「你」只算它答的那一条；自己打字的「你」才算答过之前所有', () => {
    const picked = choiceState([ask(1), ask(2), e(3, '你', '第一题：猫', { 答题: 2 }), e(4, '标记', '答了题 #2')])
    expect(picked.answered.has(2)).toBe(true)
    expect(picked.unanswered).toEqual([1])
    const typed = choiceState([ask(1), ask(2), e(3, '你', '猫')])
    expect(typed.answered.has(2)).toBe(true)
    expect(typed.unanswered).toEqual([1])
    const clarify = choiceState([ask(1), ask(2), e(3, '你', '先说明各个选项的区别')])
    expect(clarify.unanswered).toEqual([1, 2])
  })

  it('两条都没答：都还在；答一条只收一条', () => {
    const state = choiceState([ask(1), ask(2), e(3, '标记', '答了题 #1')])
    expect(state.answered.has(1)).toBe(true)
    expect(state.unanswered).toEqual([2])
  })
})

describe('原话里和卡上重复的题面、选项', () => {
  it('只删最后那一段选项；前面清单里同样的词不动', () => {
    const text = '交付清单：\n- 生产\n- 测试\n\n发布到哪个环境？\n- 生产\n- 预发'
    expect(withoutAsk(text, [{ 标题: '发布到哪个环境？', 选项: ['生产', '预发'] }])).toBe('交付清单：\n- 生产\n- 测试')
  })

  it('代码块里的连续空行不压缩', () => {
    const text = '模板：\n```yaml\ntext: |\n  一\n\n\n  二\n```\n- 猫\n- 狗'
    expect(withoutAsk(text, [{ 标题: '选哪个？', 选项: ['猫', '狗'] }])).toBe('模板：\n```yaml\ntext: |\n  一\n\n\n  二\n```')
  })

  it('外层反引号里展示 ~~~ 不算结束：混着写的代码块也不缺行', () => {
    const text = '看这个：\n```md\n~~~yaml\n- 猫\n~~~\n- 别的\n```\n- 猫\n- 狗'
    expect(withoutAsk(text, [{ 标题: '选哪个？', 选项: ['猫', '狗'] }])).toBe('看这个：\n```md\n~~~yaml\n- 猫\n~~~\n- 别的\n```')
  })

  it('代码块里的同样几行不删：那是在举例，不是在列选项', () => {
    const text = '看这个配置：\n```yaml\n- 猫\n- 别的\n```\n- 猫\n- 狗'
    expect(withoutAsk(text, [{ 标题: '选哪个？', 选项: ['猫', '狗'] }])).toBe('看这个配置：\n```yaml\n- 猫\n- 别的\n```')
  })

  it('一次问两题：两题的题面和各自的选项都收；答完题面留着、只收选项', () => {
    const two = [{ 标题: '哪天换的？', 选项: ['上旬', '记不清了'] }, { 标题: '换的哪种？', 选项: ['新账号', '不确定'] }]
    const text = '查到两件事。\n\n哪天换的？\n\n- 上旬\n- 记不清了\n\n换的哪种？\n\n1. 新账号\n2. 不确定'
    expect(withoutAsk(text, two)).toBe('查到两件事。')
    expect(withoutAsk(text, two, true)).toBe('查到两件事。\n\n哪天换的？\n\n换的哪种？')
  })

  it('原文只有题：对话里不剩字（那里只留一行「问了你」）；题面写在句子里的不动', () => {
    expect(withoutAsk('选哪个？\n- 猫\n- 狗', [{ 标题: '选哪个？', 选项: ['猫', '狗'] }])).toBe('')
    expect(withoutAsk('先看看，选哪个？我接着查', [{ 标题: '选哪个？', 选项: ['猫', '狗'] }])).toBe('先看看，选哪个？我接着查')
  })
})

describe('回答写成一句、再拆回来', () => {
  it('选的、写的、都有、都没有', () => {
    expect(replyText({ 选: ['狗'], 写: ' ' })).toBe('狗')
    expect(replyText({ 选: [], 写: ' 要鸟 ' })).toBe('要鸟')
    expect(replyText({ 选: ['狗', '猫'], 写: '各一只' })).toBe('狗、猫\n补充：各一只')
    expect(replyText({ 选: [], 写: '' })).toBe('')
  })
  it('几题一起发，带补充、带跳过，拆回来一样；对不上的不硬拆', () => {
    const text = repliesText(['哪天？', '哪种？', '还有吗？'], ['上旬\n补充：大概 8 号', '', '没有'])
    expect(text).toContain(`哪种？：${SKIPPED}`)
    expect(splitReplies(text, ['哪天？', '哪种？', '还有吗？'])).toEqual([{ 题: '哪天？', 答: '上旬\n补充：大概 8 号' }, { 题: '哪种？', 答: '' }, { 题: '还有吗？', 答: '没有' }])
    expect(splitReplies('狗', ['哪天？'])).toBeUndefined()
  })
  it('附件说明拆成第几份；份数不够的（自己打的字）照原话显示', () => {
    expect(splitFiles('狗\n（附件第 1、2 份）', 2)).toEqual({ 答: '狗', 件: [0, 1] })
    expect(splitFiles('（附件第 2 份）', 2)).toEqual({ 答: '', 件: [1] })
    expect(splitFiles('狗（附件第 3 份）', 2)).toEqual({ 答: '狗（附件第 3 份）', 件: [] })
  })
})

describe('窗口认题', () => {
  it('没有选项的题一定能自己写，哪怕它标着「只能选」', () => {
    const card = (选项: string[]) => openAsks([e(1, '确认', { 卡: 'k', 状态: '等你', 种类: '选择题', 问题: [{ id: 'a', 标题: '', 问题: '说说看', 选项, 可自填: false }] })], { 待答: ['k'] } as never)[0]!.题[0]!
    expect(card([]).只选).toBeUndefined()
    expect(card(['行']).只选).toBe(true)
  })
})
