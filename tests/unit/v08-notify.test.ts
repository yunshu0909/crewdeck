import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { Notifier, type Shown } from '../../src/main/notify'
import { tempPlace } from './helpers'

// 0.8 第 4 件：没看的记录、该不该弹（U1、U2）

function make(place = tempPlace(), s = { 问了你: true, 做完了: true, 出错: true, 程序坞: true }) {
  const shown: Shown[] = []
  const badges: number[] = []
  const n = new Notifier({ place, settings: () => s, nameOf: (id) => `${id}员工`, show: (x) => shown.push(x), badge: (b) => badges.push(b), changed: () => undefined, open: () => undefined })
  return { n, shown, badges, place, s }
}

describe('0.8 通知和没看的点', () => {
  it('U1 没看的：没在看它时记下、看着它清掉；重开还在；按数据目录分开；坏文件当空', () => {
    const { n, place } = make()
    n.setViewing('乙', true)
    n.touched('甲')
    expect(n.list()).toEqual(['甲'])
    expect(make(place).n.list()).toEqual(['甲'])
    expect(make({ root: tempPlace().root, state: place.state }).n.list()).toEqual([])
    n.setViewing('甲', true)
    expect(n.list()).toEqual([])
    fs.writeFileSync(path.join(place.state, '没看.json'), '{ 坏了')
    expect(make(place).n.list()).toEqual([])
  })

  it('U2 弹什么：做完了、问了你、出错照开关；你停下的不弹；正看着它不弹；程序坞关了数字是 0', () => {
    const { n, shown, badges, s } = make()
    n.setViewing('乙', true)
    n.turnEnded('甲', { 结果: '做完了' }, '改好了')
    n.turnEnded('甲', { 结果: '问了你' }, '要合到本地吗？')
    n.turnEnded('甲', { 结果: '出错停住', 一句: '找不到文件夹' }, undefined)
    n.turnEnded('甲', { 结果: '被你停下' }, undefined)
    n.turnEnded('乙', { 结果: '做完了' }, '好了')
    expect(shown.map((x) => [x.种类, x.标题, x.正文])).toEqual([
      ['做完了', '甲员工', '改好了'],
      ['问了你', '甲员工', '要合到本地吗？'],
      ['出错', '甲员工', '出错停住了：找不到文件夹']
    ])
    expect(badges.at(-1)).toBe(1)
    s.做完了 = false
    n.turnEnded('甲', { 结果: '做完了' }, '又好了')
    expect(shown).toHaveLength(3)
    s.程序坞 = false
    n.settingsChanged()
    expect(badges.at(-1)).toBe(0)
  })
  it('U3 名册里没有的不算（数字、名单都不算）', () => {
    const place = tempPlace()
    const badges: number[] = []
    const n = new Notifier({ place, exists: (id) => id !== '走了的', settings: () => ({ 问了你: true, 做完了: true, 出错: true, 程序坞: true }), nameOf: (id) => id, show: () => undefined, badge: (b) => badges.push(b), changed: () => undefined, open: () => undefined })
    n.touched('走了的')
    n.touched('甲')
    expect(n.list()).toEqual(['甲'])
    expect(badges.at(-1)).toBe(1)
  })
})
