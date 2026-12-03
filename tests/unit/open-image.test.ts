import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { appendEntry, readLog } from '../../src/main/conversation/log'
import { imageTarget } from '../../src/main/open-image'
import { goodConfig, tempRoot, writeEmployee } from './helpers'

// 对话里「你」那条的图片点开看原图：先从记录里认出这张图现在在哪
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000008000000080806000000c40fbe8b0000001249444154789c63b8e829ff1f1f6618190a00314f8e01917720690000000049454e44ae426082', 'hex')

test('从对话记录里认出「你」那条第几个附件对应的图片原文件；不是图片、找不到、路径被打码各有结果', () => {
  const root = tempRoot()
  const dir = writeEmployee(root, '甲', goodConfig())
  const outside = path.join(tempRoot(), '截图.png')
  fs.writeFileSync(outside, PNG)
  const rel = '附件/2026-12-03/粘贴-1.png'
  fs.mkdirSync(path.join(dir, '附件', '2026-12-03'), { recursive: true })
  fs.writeFileSync(path.join(dir, rel), PNG)
  const note = path.join(tempRoot(), '说明.txt')
  fs.writeFileSync(note, '里面写着蓝鲸')

  appendEntry(dir, '你', '看这几张', new Date('2026-12-03T12:00:00Z'), {
    附件: [
      { 名字: '截图.png', 路径: outside, 种类: '图片' },
      { 名字: '粘贴-1.png', 路径: rel, 种类: '图片', 在文件夹里: true },
      { 名字: '说明.txt', 路径: note, 种类: '文件' }
    ]
  })
  appendEntry(dir, '员工', '看到了')
  appendEntry(dir, '你', '这张路径打码了', new Date('2026-12-03T12:01:00Z'), {
    附件: [{ 名字: '打码.png', 路径: '［已打码］/打码.png', 种类: '图片' }]
  })
  const entries = readLog(dir).entries
  const seq = entries.find((e) => e.类 === '你')!.序号
  const 打码 = entries.filter((e) => e.类 === '你')[1]!.序号

  expect(imageTarget(entries, dir, seq, 0)).toEqual({ file: outside })
  expect(imageTarget(entries, dir, seq, 1)).toEqual({ file: path.join(fs.realpathSync(dir), rel) })
  expect(imageTarget(entries, dir, seq, 2)).toBeUndefined() // 文件类附件不归这里开
  expect(imageTarget(entries, dir, seq, 9)).toBeUndefined() // 第几个附件不存在
  expect(imageTarget(entries, dir, seq + 100, 0)).toBeUndefined() // 没有这条消息
  expect(imageTarget(entries, dir, 打码, 0)).toBeUndefined() // 路径被打码：只说文件名，不当成原图丢了

  fs.writeFileSync(outside, '不是图片了') // 同一路径被换成别的文件（导出失败留的空文件、同名覆盖）
  expect(imageTarget(entries, dir, seq, 0)).toEqual({ 没了: true })

  fs.rmSync(outside)
  expect(imageTarget(entries, dir, seq, 0)).toEqual({ 没了: true }) // 原图被删/挪走
})