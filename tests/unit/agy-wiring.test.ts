import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { tempRoot } from './helpers'
import { BRAIN_IDS, BRAIN_NAMES, type BrainId } from '../../src/shared/types'
import { PICKABLE, readBrainSettings, writeBrainSetting } from '../../src/main/employees/brain-settings'
import { tasksEnabled } from '../../src/main/tasks/enabled'
import { dispatchInstructions } from '../../src/main/tasks/instructions'
import { POSTS, readPosts } from '../../src/main/tasks/protocol'
import { friendlyBrainError } from '../../src/shared/outcome'

// 用例 U1、U2、U7、U9：Antigravity 和另外三家一样能选、能存设置、能派后台活；报错说中文、说清怎么办。

type Friendly = (message: string, opts?: { 别的大脑?: string[]; 脑?: BrainId }) => string
const friendly = friendlyBrainError as Friendly

describe('Antigravity 接进各处', () => {
  it('W1 第四个大脑：名单里有它，显示名 Antigravity，面板能给它选模型和思考等级', () => {
    expect(BRAIN_IDS).toContain('agy')
    expect((BRAIN_NAMES as Record<string, string>).agy).toBe('Antigravity')
    expect(PICKABLE).toContain('agy')
  })

  it('W2 员工的 agy 设置能存能读；名字只收安全字符（列表是 agy 报的，不写死）', () => {
    const dir = tempRoot()
    writeBrainSetting(dir, 'agy' as BrainId, { 模型: 'gemini-5-helium', 思考: 'xhigh' })
    expect(readBrainSettings(dir)['agy' as BrainId]).toEqual({ 模型: 'gemini-5-helium', 思考: 'xhigh' })
    expect(() => writeBrainSetting(dir, 'agy' as BrainId, { 模型: '../x' })).toThrow()
  })

  it('W3 后台派活认 agy：能开、派出稿能写「大脑":"agy"」、交代里列得出', () => {
    expect(tasksEnabled('agy' as BrainId)).toBe(true)
    const dir = tempRoot()
    fs.mkdirSync(path.join(dir, POSTS), { recursive: true })
    fs.writeFileSync(path.join(dir, POSTS, 'a.json'), JSON.stringify({ 版本: 1, 操作: '派出', 标题: '查一下', 交代: '看看', 方式: '只读', 大脑: 'agy' }))
    const [got] = readPosts(dir)
    expect(got).toMatchObject({ draft: { 大脑: 'agy' } })
    writeBrainSetting(dir, 'agy' as BrainId, { 模型: 'gemini-4-hydrogen' })
    const text = dispatchInstructions(dir, 'claude')
    expect(text).toContain('claude、codex、dsh、agy 之一')
    expect(text).toMatch(/可派：claude、agy/)
  })

  it('W4 登录失效：说在终端里运行一次 agy、用 Google 账号登录', () => {
    expect(friendly('Authentication required', { 脑: 'agy' as BrainId })).toBe('大脑登录失效了，在终端里运行一次 agy，用 Google 账号登录')
  })

  it('W5 额度用完：用 agy usage 报的刷新日期和时间；还有剩余像是限流；查不到直说没给刷新时间', () => {
    const agy = { 脑: 'agy' as BrainId }
    const raw = 'RESOURCE_EXHAUSTED: You have exhausted your weekly quota.'
    expect(friendly(`${raw}（agy usage：Gemini Models  Weekly Limit Remaining  0%  2026-12-13 16:29 CST）`, agy)).toBe('额度用完了，2026-12-13 16:29 刷新（Antigravity 报的）')
    expect(friendly(`${raw}（agy usage：Gemini Models  Weekly Limit Remaining  64%  2026-12-13 16:29 CST）`, agy)).toBe(`Antigravity 暂时限流（额度还剩 64%），稍后再试：${raw}`)
    expect(friendly(raw, agy)).toBe(`额度用完了，它没给刷新时间：${raw}`)
    // 另外三家的说法不变
    expect(friendly("You've hit your 5-hour limit", { 脑: 'claude' })).toBe('额度用完了，等它恢复再接着干')
  })
})
