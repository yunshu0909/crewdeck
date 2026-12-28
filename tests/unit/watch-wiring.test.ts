import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { changedInstructionNotice, employeeSections, fingerprintsOfSections } from '../../src/main/brains/instructions'
import { appendEntry } from '../../src/main/conversation/log'
import { readEmployee } from '../../src/main/employees/store'
import { Notifier, type Shown } from '../../src/main/notify'
import { routineFinished, watchTold } from '../../src/main/routines/progress'
import { list } from '../../src/main/service'
import { WAIT_CHAT } from '../../src/shared/outcome'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// 出事就叫你：接到通知、员工说明、侧栏和对话记录上的那几处。

const AT = '2026-11-20T00:00:00.000Z'
const wake = (dir: string, 盯 = '07:35 金价跌满 2%') => appendEntry(dir, '你', '【盯到了】给员工看的话', new Date(), { 例行任务: { 事: '金价今天跌了 2.5%', 时刻: AT, 盯 } })

describe('说没说出去，看对话记录', () => {
  const place = tempPlace()
  const mk = (id: string) => writeEmployee(place.root, id, goodConfig())
  const told = (id: string, ...rest: Array<['标记' | '员工' | '你', string]>) => {
    const dir = mk(id)
    wake(dir)
    for (const [k, x] of rest) appendEntry(dir, k, x)
    return watchTold(place, id, AT).态
  }
  it('没发出去、还在说、没说成、说完了，各认各的；半截话不算说完', () => {
    mk('甲')
    expect(watchTold(place, '甲', AT).态).toBe('没发')
    expect(told('甲1', ['标记', '开始'], ['员工', '我先查一下原因。'])).toBe('在说')
    expect(told('甲2', ['标记', '开始'], ['员工', '我先查一下原因。'], ['标记', '你停下了'], ['标记', '结束'])).toBe('没说')
    expect(told('甲3', ['标记', '开始'], ['员工', '我先查'], ['标记', '这一轮没做成：额度用完了'], ['标记', '结束'])).toBe('没说')
    expect(told('甲4', ['标记', '开始'], ['标记', '结束'], ['你', '在吗'], ['标记', '开始'], ['员工', '在'], ['标记', '结束'])).toBe('没说')
    expect(told('甲5', ['标记', '开始'], ['员工', '金价跌了'], ['标记', '结束'], ['你', '停'], ['标记', '开始'], ['标记', '你停下了'], ['标记', '结束'])).toBe('说了')
    expect(told('甲6', ['标记', '开始'], ['员工', '先查'], ['标记', WAIT_CHAT], ['标记', '结束'])).toBe('在说')
    expect(told('甲7', ['标记', '开始'], ['员工', '进度：查找原因'], ['标记', '结束'])).toBe('没说')
    // 断网前说过半句，接着做的那轮只写了进度：不算；说全了才算，带上那句话
    const cut = [['标记', '开始'], ['员工', '我先查看'], ['标记', WAIT_CHAT], ['标记', '结束'], ['标记', '系统代发：接着做'], ['标记', '开始']] as Array<['标记' | '员工', string]>
    expect(told('甲8', ...cut, ['员工', '进度：还在查'], ['标记', '结束'])).toBe('没说')
    expect(told('甲9', ...cut, ['员工', '**金价跌到 3,594。**\n进度：查完'], ['标记', '结束'])).toBe('说了')
    expect(watchTold(place, '甲9', AT).话).toBe('金价跌到 3,594。')
  })
  it('对话记录读不出：照实说读不出', () => {
    const dir = mk('戊')
    wake(dir)
    const file = path.join(dir, '对话', '0001.jsonl')
    fs.chmodSync(file, 0)
    try { expect(watchTold(place, '戊', AT).态).toBe('读不出') } finally { fs.chmodSync(file, 0o600) }
  })
  it('例行任务照旧：没找到、做完、被打断', () => {
    const dir = mk('丙')
    const run = () => routineFinished(place, '丙', AT, '日报', () => false)
    expect(run()).toBe('none')
    appendEntry(dir, '你', '到点了', new Date(), { 例行任务: { 事: '日报', 时刻: AT } })
    expect(run()).toBe('cut')
    appendEntry(dir, '标记', '结束')
    expect(run()).toBe('done')
  })
  it('侧栏那句只说出了什么事，不露给员工看的那段话', () => {
    wake(mk('丁'))
    expect(list(place).find(e => e.id === '丁')!.最后).toEqual({ 谁: '你', 一句: '盯到了：金价今天跌了 2.5%' })
  })
})

describe('通知', () => {
  const make = (on = true, 做完了 = false) => {
    const shown: Shown[] = []
    const n = new Notifier({ place: tempPlace(), settings: () => ({ 问了你: on, 做完了, 程序坞: true }), nameOf: id => id, show: x => shown.push(x), badge: () => undefined, changed: () => undefined, open: () => undefined })
    n.setViewing('乙', true)
    return { n, shown }
  }
  it('盯盘那一轮说完：弹不弹由盯盘定，这里不再另外弹；它还问了一句的，没弹过事才算两样', () => {
    const { n, shown } = make()
    let how: '弹了' | '弹过' | undefined
    const asked: unknown[] = []
    n.watchEnded = (...x) => { asked.push(x); return how }
    n.turnEnded('甲', { 结果: '做完了' }, '跟盯盘无关的一轮', { seq: 1 })
    expect(asked).toEqual([])
    how = '弹过'
    n.turnEnded('甲', { 结果: '做完了' }, '金价跌到 3,594。', { routine: '金价今天跌了 2.5%', seq: 2 })
    expect(asked).toEqual([['甲', '金价今天跌了 2.5%', '金价跌到 3,594。', 2]])
    const all = make(true, true) // 「做完了」开着也不多弹一条；别的例行任务照弹
    all.n.watchEnded = (_id, 事) => (事 === '日报' ? undefined : '弹过')
    all.n.turnEnded('甲', { 结果: '做完了' }, '金价跌到 3,594。', { routine: '金价今天跌了 2.5%', seq: 1 })
    expect(all.shown).toEqual([])
    all.n.turnEnded('甲', { 结果: '做完了' }, '写好了', { routine: '日报', seq: 2 })
    expect(all.shown).toMatchObject([{ 种类: '例行' }])
    how = '弹了'
    n.turnEnded('甲', { 结果: '问了你' }, '要不要留着？', { routine: '金价今天跌了 2.5%', seq: 3 })
    expect(shown).toEqual([])
    how = '弹过'
    n.turnEnded('甲', { 结果: '问了你' }, '要不要留着？', { routine: '金价今天跌了 2.5%', seq: 4 })
    expect(shown).toMatchObject([{ 种类: '等你定' }])
  })
  it('你正看着它、或关了「要你回的事」：不弹', () => {
    const a = make()
    a.n.watchHit('乙', '金价碰到 3,620', '在忙')
    const b = make(false)
    b.n.watchHit('甲', '金价碰到 3,620', '在忙')
    expect([a.shown, b.shown]).toEqual([[], []])
  })
})

describe('员工说明', () => {
  it('没有「在盯.md」一个字不变；有了才带一节，并在接旧对话时说明', () => {
    const place = tempPlace()
    const dir = writeEmployee(place.root, '甲', goodConfig())
    const of = () => employeeSections(readEmployee('甲', dir), place.root, place.state, 'codex', { 记忆: [] })
    const before = of()
    expect(JSON.stringify(before)).not.toContain('在盯')
    fs.writeFileSync(path.join(dir, '在盯.md'), '行情：金价\n')
    const after = of()
    expect(after.map(s => s.名).filter(n => !before.some(s => s.名 === n))).toEqual(['在盯'])
    expect(after.find(s => s.名 === '在哪干活')!.文).toContain('「在盯.md」')
    expect(changedInstructionNotice(fingerprintsOfSections(before), after)).toContain('【在盯】')
  })
})
