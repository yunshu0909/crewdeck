import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { isViewable, versionOf } from '../../src/main/viewer'

describe('在 Crewdeck 里看验收页', () => {
  it('V1 只看本机的 .html 文件（不是链接、是普通文件）', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'view-'))
    const page = path.join(d, '验收页.html')
    fs.writeFileSync(page, '<h1>验收页</h1>')
    fs.writeFileSync(path.join(d, 'a.md'), '# x')
    fs.symlinkSync(page, path.join(d, 'link.html'))
    expect(isViewable(page)).toBe(true)
    expect(isViewable(path.join(d, 'a.md'))).toBe(false)
    expect(isViewable(path.join(d, 'link.html'))).toBe(false)
    expect(isViewable(path.join(d, 'nope.html'))).toBe(false)
  })

  it('V2 这一版的指纹跟着内容变', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'view-'))
    const page = path.join(d, '验收页.html')
    fs.writeFileSync(page, '<h1>第一版</h1>')
    const a = versionOf(page)!
    fs.writeFileSync(page, '<h1>第二版</h1>')
    const b = versionOf(page)!
    expect(a.指纹).toMatch(/^[0-9a-f]{8}$/)
    expect(a.指纹).not.toBe(b.指纹)
  })
})
