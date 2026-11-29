import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// 0.8 去掉了侧栏的草稿区：总管模板里不再叫老板去「侧栏的草稿」，改成对话里那张卡

const TEMPLATES = path.join(fileURLToPath(new URL('../..', import.meta.url)), 'templates')

describe('0.8 总管模板的说法', () => {
  it('W1 模板里不再提侧栏的草稿；说的是对话里那张卡、「看一眼」「入职」', () => {
    const files = ['怎么加员工.md', '总管/员工/我是谁.md', '总管/员工/方法/怎么招员工.md', '总管/员工/方法/员工文件夹怎么写.md']
    for (const f of files) {
      const t = fs.readFileSync(path.join(TEMPLATES, f), 'utf8')
      expect(t, f).not.toContain('侧栏')
      expect(t, f).toContain('看一眼')
    }
  })
})
