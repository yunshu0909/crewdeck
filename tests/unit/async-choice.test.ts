import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { turnOutcome } from '../../src/shared/outcome'
import type { EntryKind, LogEntry } from '../../src/shared/types'
import { appendEntry, readLog } from '../../src/main/conversation/log'
import { MASK } from '../../src/main/conversation/redact'
import { goodConfig, tempRoot, writeEmployee } from './helpers'

const emp = () => writeEmployee(tempRoot(), '演练员工', goodConfig())

describe('回话选择题写进对话', () => {
  it('选项和正文一样先打码：选项里带钥匙，落盘也不能是明文', () => {
    const dir = emp()
    const key = 'sk-proj-abcdefghijklmnopqrstuvwxyz012345'
    appendEntry(dir, '员工', `用哪个 key？\n- ${key}`, undefined, { 选择: [{ 标题: '用哪个 key？', 选项: [key, '换成新的'] }] })
    const raw = fs.readFileSync(path.join(dir, '对话', '0001.jsonl'), 'utf8')
    expect(raw).not.toContain(key)
    expect(raw).toContain(MASK)
    expect(readLog(dir).entries[0]!.选择).toEqual([{ 标题: '用哪个 key？', 选项: [MASK, '换成新的'] }])
  })

  it('正文里因为有上下文才打掉的值，脱离上下文放进选项也要打掉', () => {
    const dir = emp()
    appendEntry(dir, '员工', '密码是 password=假密码值', undefined, { 选择: [{ 标题: '用哪个密码？', 选项: ['假密码值', '换成新的'] }] })
    expect(readLog(dir).entries[0]!.选择).toEqual([{ 标题: '用哪个密码？', 选项: [MASK, '换成新的'] }])
  })

  it('正文里打掉的值嵌在题面或选项里，也把那一整段打掉', () => {
    const dir = emp()
    appendEntry(dir, '员工', '密码是 password=DemoOnly473', undefined, { 选择: [{ 标题: '是否继续使用 DemoOnly473？', 选项: ['继续使用 DemoOnly473', '换新的'] }] })
    expect(readLog(dir).entries[0]!.选择).toEqual([{ 标题: '是否继续使用 ［已打码］？', 选项: ['继续使用 ［已打码］', '换新的'] }])
  })

  it('同一段正文里两处凭证，两个值都跟着打掉', () => {
    const dir = emp()
    appendEntry(dir, '员工', '旧配置：password=DemoOnly473，另一个 token=DemoOnly889', undefined, { 选择: [{ 标题: '继续用 DemoOnly473 还是 DemoOnly889？', 选项: ['DemoOnly473', 'DemoOnly889'] }] })
    expect(readLog(dir).entries[0]!.选择).toEqual([{ 标题: '继续用 ［已打码］ 还是 ［已打码］？', 选项: [MASK, MASK] }])
  })

  it('只是被打码值一部分的正常选项不误打', () => {
    const dir = emp()
    appendEntry(dir, '员工', '密码是 password=staging-temporary-db', undefined, { 选择: [{ 标题: '选环境', 选项: ['staging', 'production'] }] })
    expect(readLog(dir).entries[0]!.选择).toEqual([{ 标题: '选环境', 选项: ['staging', 'production'] }])
  })
})

const e = (序号: number, 类: EntryKind, 内容: unknown, extra: Partial<LogEntry> = {}) => ({ 序号, 时间: '2026-11-29T00:00:00.000Z', 类, 内容, ...extra }) as LogEntry

describe('一轮里有选择题时算不算「问了你」', () => {
  const ask = e(3, '员工', '船帆选猫还是狗？\n- 猫\n- 狗', { 选择: [{ 标题: '船帆选猫还是狗？', 选项: ['猫', '狗'] }] })
  it('没答就收尾：问了你', () => {
    expect(turnOutcome([e(1, '你', '问'), e(2, '标记', '开始'), ask, e(4, '员工', '已经问了。'), e(5, '标记', '结束')])).toEqual({ 结果: '问了你' })
  })
  it('当场答了、它没再补话就结束：算做完了', () => {
    expect(turnOutcome([e(1, '你', '问'), e(2, '标记', '开始'), ask, e(4, '你', '狗', { 答题: 3 }), e(5, '标记', '答了题 #3'), e(6, '标记', '结束')])).toEqual({ 结果: '做完了' })
  })

  it('答题标记晚到、写在结束后面：也算答了，不算问了你', () => {
    expect(
      turnOutcome([e(1, '你', '问'), e(2, '标记', '开始'), ask, e(4, '你', '狗', { 答题: 3 }), e(5, '员工', '你选了狗'), e(6, '标记', '结束'), e(7, '标记', '答了题 #3')])
    ).toEqual({ 结果: '做完了' })
  })
  it('当场点选项答了再收尾：做完了，不再算问了你', () => {
    expect(
      turnOutcome([e(1, '你', '问'), e(2, '标记', '开始'), ask, e(4, '你', '狗', { 答题: 3 }), e(5, '标记', '答了题 #3'), e(6, '员工', '你选了狗'), e(7, '标记', '结束')])
    ).toEqual({ 结果: '做完了' })
  })
})
