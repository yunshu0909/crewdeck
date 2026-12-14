import { expect, it } from 'vitest'
import { BrainAccess, newer } from '../../src/main/brains/access'
import { BrainRefresh } from '../../src/main/brains/refresh'

it.each([
  ['0.2.2-rc.10', '0.2.2-rc.5', true],
  ['0.2.2-rc.1', '0.2.2', false],
  ['0.2.2', '0.2.2-rc.5', true],
  ['1.0.9+another', '1.0.9+build', false],
  ['1.0.9', '1.0.10', false],
  ['error', '1.0.9', false],
  ['1.0.10 extra', '1.0.9', false]
])('新版 %s 对比已安装 %s', (next, current, expected) => {
  expect(newer(next, current)).toBe(expected)
})

it('升级只认四家，没查到新版不能直接启动', () => {
  const access = new BrainAccess(new BrainRefresh(), () => false)
  expect(() => access.snapshot('upgrade', '../bad')).toThrow()
  expect(access.snapshot('upgrade', 'dsh')).toEqual(access.snapshot())
  expect(access.snapshot().some(row => row.upgrading)).toBe(false)
})
