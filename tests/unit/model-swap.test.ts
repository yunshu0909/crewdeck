import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ClaudeBrain } from '../../src/main/brains/claude'
import type { BrainEvent, BrainInfo } from '../../src/main/brains/types'
import { shortName } from '../../src/renderer/components/brainChoice'
import { fakeEnv, until } from './brain-helpers'
import { tempRoot } from './helpers'

const FAKE_CLAUDE = fileURLToPath(new URL('../fakes/fake-claude.mjs', import.meta.url))

// 模型被安全检查自动换掉：当场报一声、记着原来那个；自己换的、小帮手换的不算（需求 动-01、规-01、规-02）

async function start(swap: string) {
  const fake = fakeEnv({ FAKE_CLAUDE_SWAP: swap })
  const brain = new ClaudeBrain(FAKE_CLAUDE, fake.env)
  const events: BrainEvent[] = []
  brain.onEvent((e) => events.push(e))
  await brain.start({ cwd: tempRoot(), instructions: '演练' })
  const say = async (text: string, 模型 = 'claude-opus-5-6') => {
    const turns = () => events.filter((e) => e.t === 'turn-end').length
    const before = turns()
    await brain.setTurnSettings({ 模型 }, () => false)
    await brain.send(text)
    await until(() => turns() > before)
  }
  const info = () => events.findLast((e): e is { t: 'info'; info: BrainInfo } => e.t === 'info')?.info
  return { brain, events, say, info, swaps: () => events.filter((e) => e.t === 'model-swap') }
}

describe('模型被自动换掉', () => {
  it('换的那一刻报一声，在它的回答之前；之后一直记着你选的是哪个', async () => {
    const { brain, events, say, info, swaps } = await start('claude-opus-5-6>claude-opus-5-5')
    try {
      await say('你好')
      expect(info()?.换过).toBeUndefined()
      await say('触发拦截')
      expect(swaps()).toEqual([{ t: 'model-swap', 从: 'claude-opus-5-6', 到: 'claude-opus-5-5' }])
      const at = events.findIndex((e) => e.t === 'model-swap')
      expect(events.slice(at).some((e) => e.t === 'say')).toBe(true)
      expect(events.slice(0, at).some((e) => e.t === 'say' && e.text.includes('触发拦截'))).toBe(false)
      expect(info()).toMatchObject({ 模型: 'claude-opus-5-5', 换过: { 从: 'claude-opus-5-6', 到: 'claude-opus-5-5' } })
      await say('再说一句')
      expect(swaps()).toHaveLength(1)
      expect(info()?.换过).toEqual({ 从: 'claude-opus-5-6', 到: 'claude-opus-5-5' })
    } finally { brain.close() }
  })

  it('又往下降一次：再报一声，但你选的还是最初那个', async () => {
    const { brain, say, info, swaps } = await start('claude-opus-5-6>claude-opus-5-5,claude-opus-5-5>claude-opus-5')
    try {
      await say('触发拦截')
      await say('触发拦截')
      expect(swaps().at(-1)).toEqual({ t: 'model-swap', 从: 'claude-opus-5-5', 到: 'claude-opus-5' })
      expect(info()).toMatchObject({ 模型: 'claude-opus-5', 换过: { 从: 'claude-opus-5-6', 到: 'claude-opus-5' } })
    } finally { brain.close() }
  })

  it('它临时叫的小帮手被换：这段对话没变，不报', async () => {
    const { brain, say, info, swaps } = await start('claude-opus-5-6>claude-opus-5-5')
    try {
      await say('小帮手被拦')
      expect(swaps()).toEqual([])
      expect(info()).toMatchObject({ 模型: 'claude-opus-5-6' })
      expect(info()?.换过).toBeUndefined()
    } finally { brain.close() }
  })

  it('被换以后你自己改选别的：不再算被换', async () => {
    const { brain, say, info } = await start('claude-opus-5-6>claude-opus-5-5')
    try {
      await say('触发拦截')
      await say('换一个聊', 'claude-fable-5-2')
      expect(info()?.模型).toBe('claude-fable-5-2')
      expect(info()?.换过).toBeUndefined()
    } finally { brain.close() }
  })
})

it('模型名：只有一段数字的、带日期的都认得', () => {
  const name = (id: string) => shortName({ id, 名字: id })
  expect(name('claude-opus-5')).toBe('Opus 5')
  expect(name('claude-opus-5-20260101')).toBe('Opus 5')
  expect(name('claude-opus-5-5')).toBe('Opus 5.5')
  expect(name('claude-opus-5-5-20260101')).toBe('Opus 5.5')
  expect(name('gpt-5.5')).toBe('gpt-5.5')
})
