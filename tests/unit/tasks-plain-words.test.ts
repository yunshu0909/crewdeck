import { describe, expect, it } from 'vitest'
import { dispatchInstructions } from '../../src/main/tasks/instructions'

describe('派活说明：对老板只说大白话', () => {
  const text = dispatchInstructions('/tmp/员工')
  it('不再要求员工说内部说法', () => {
    expect(text).not.toContain('已投稿，等台账接单')
  })
  it('明令派完只用一句大白话交代，不提内部说法', () => {
    expect(text).toMatch(/对老板只用一句大白话/)
    expect(text).toMatch(/不提.*稿.*台账.*字段/)
  })
})
