import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { acceptGuard } from '../../src/main/employees/guard'
import { list } from '../../src/main/service'
import { goodConfig, tempPlace, tempRoot, writeEmployee } from './helpers'

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex')

describe('员工头像（0.8.1：一律色块加眼睛，设置里写的头像图不显示）', () => {
  it('A1 头像写成什么都行（好图、出去、链接、太大、不是图、找不到、空的、数字）：员工照常能用，没有问题，列表里不带图片数据也不带说明，员工文件夹里的图一个字节不动', () => {
    const place = tempPlace()
    const cases: Array<[string, unknown, (dir: string) => void]> = [
      ['好的', '头像.png', (d) => fs.writeFileSync(path.join(d, '头像.png'), PNG)],
      ['没写', undefined, () => undefined],
      ['出去', '../外面.png', () => undefined],
      ['链接', '头像.png', (d) => fs.symlinkSync(path.join(tempRoot(), 'x.png'), path.join(d, '头像.png'))],
      ['太大', '头像.png', (d) => fs.writeFileSync(path.join(d, '头像.png'), Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]))],
      ['不是图', '头像.png', (d) => fs.writeFileSync(path.join(d, '头像.png'), '<svg onload=alert(1)>')],
      ['找不到', '头像.png', () => undefined],
      ['空的', '  ', () => undefined],
      ['数字', 123, () => undefined]
    ]
    for (const [id, rel, setup] of cases) {
      const dir = writeEmployee(place.root, id, goodConfig({ 名字: id, ...(rel !== undefined ? { 头像: rel } : {}) }))
      setup(dir)
      acceptGuard(place, id)
    }
    const png = path.join(place.root, '员工', '好的', '头像.png')
    const before = fs.readFileSync(png)
    const all = new Map(list(place).map((e) => [e.id, e]))
    for (const [id] of cases) {
      const e = all.get(id)!
      expect(e.问题, id).toEqual([])
      expect(e, id).not.toHaveProperty('头像')
      expect(e, id).not.toHaveProperty('头像问题')
    }
    expect(fs.readFileSync(png).equals(before)).toBe(true)
  })
})
