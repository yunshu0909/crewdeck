import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { DshBrain, dshPatch } from '../../src/main/brains/dsh'
import type { BrainEvent } from '../../src/main/brains/types'
import { fakeEnv, until } from './brain-helpers'

// 0.8.12 #32：DeepSeek Harness 的第三方模型也要能选思考等级。
// 档位靠一条单独的临时会话问（不切正在聊的那条）；问不到要记住，不反复起会话。

const FAKE_DSH = fileURLToPath(new URL('../fakes/fake-dsh.mjs', import.meta.url))
const QIANFAN = 'baiduqianfan/deepseek-v4.1-flash-1017'
const OTHER = 'other-vendor/other-model'
let brain: DshBrain | undefined
afterEach(() => {
  brain?.close()
  brain = undefined
})

async function boot(extra: Record<string, string> = {}) {
  const f = fakeEnv(extra)
  const home = path.join(f.mark, '..', 'dsh-home')
  const creds = path.join(f.mark, '..', 'creds.yaml')
  fs.writeFileSync(creds, 'x') // 只为「有没有」；接头不读它
  const patch = path.join(f.mark, '..', 'patch.yml')
  fs.writeFileSync(patch, dshPatch(creds))
  brain = new DshBrain(FAKE_DSH, f.env, { home, patch, credentials: creds })
  const events: BrainEvent[] = []
  brain.onEvent((e) => events.push(e))
  await brain.open()
  const s = await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
  return { f, events, s }
}

const lastInfo = (events: BrainEvent[]) => events.filter((e): e is Extract<BrainEvent, { t: 'info' }> => e.t === 'info').at(-1)!.info
const itemOf = (events: BrainEvent[], id: string) => lastInfo(events).可选模型?.find((m) => m.id === id)

/** 接头还没写这个接口时返回 undefined，红灯的失败原因是档位没出来，不是「函数不存在」。 */
const effortsOf = async (model: string, cwd: string): Promise<string[] | undefined> => {
  const fn = (brain as unknown as { effortsFor?: (m: string, c?: string) => Promise<string[] | undefined> }).effortsFor
  return fn ? fn.call(brain, model, cwd) : undefined
}

describe('0.8.12 #32 DeepSeek Harness 第三方模型的思考档位（假程序）', () => {
  it('E1 千帆模型问出它自己的四个档位；问档位不碰正在聊的会话、不发话', async () => {
    const { f, events, s } = await boot()
    const news = f.read().filter((l) => l.类 === '开会话').length
    expect(await effortsOf(QIANFAN, f.mark)).toEqual(['off', 'low', 'medium', 'high'])
    const item = itemOf(events, QIANFAN)!
    expect(item.档位).toBe('有')
    expect(item.思考).toEqual(['off', 'low', 'medium', 'high'])
    expect(f.read().filter((l) => l.类 === '开会话').length).toBe(news + 1)
    const sets = f.read().filter((l) => l.类 === '设选项')
    expect(sets.map((l) => (l.参数 as Record<string, unknown>).configId)).toEqual(['model'])
    expect((sets[0]!.参数 as Record<string, unknown>).sessionId).not.toBe(s.sessionId)
    expect(f.read().filter((l) => l.类 === '一轮')).toHaveLength(0)
  })

  it('E2 报不出档位的模型给空列表、记「无」，再问不再起会话', async () => {
    const { f, events } = await boot()
    expect(await effortsOf(OTHER, f.mark)).toEqual([])
    const item = itemOf(events, OTHER)!
    expect(item.档位).toBe('无')
    expect(item.思考).toEqual([])
    const news = f.read().filter((l) => l.类 === '开会话').length
    expect(await effortsOf(OTHER, f.mark)).toEqual([])
    expect(f.read().filter((l) => l.类 === '开会话').length).toBe(news)
  })

  it('E3 官方模型的档位也问它（不写死）：用一条临时会话问一次，同一个只问一次', async () => {
    const { f } = await boot()
    const news = f.read().filter((l) => l.类 === '开会话').length
    expect(await effortsOf('deepseek-v4-pro', f.mark)).toEqual(['off', 'low', 'high', 'max'])
    expect(await effortsOf('deepseek-v4-pro', f.mark)).toEqual(['off', 'low', 'high', 'max'])
    expect(f.read().filter((l) => l.类 === '开会话').length).toBe(news + 1)
  })

  it('E4 选千帆发一句：实际在用和实际档位都跟着换；选回官方又跟着回来', async () => {
    const { f, events } = await boot()
    await brain!.setTurnSettings({ 模型: QIANFAN, 思考: 'medium' }, () => false)
    await brain!.send('走千帆')
    await until(() => events.some((e) => e.t === 'turn-end'))
    let info = lastInfo(events)
    expect(info.模型).toBe('deepseek-v4.1-flash-1017')
    expect(info.思考).toBe('medium')
    expect(f.read().filter((l) => l.类 === '一轮').at(-1)).toMatchObject({ 供应商: 'baiduqianfan', 模型: 'deepseek-v4.1-flash-1017', 思考: 'medium' })

    await brain!.setTurnSettings({ 模型: 'deepseek-flash' }, () => false)
    await brain!.send('回官方')
    await until(() => events.filter((e) => e.t === 'turn-end').length >= 2)
    info = lastInfo(events)
    expect(info.模型).toBe('deepseek-flash')
    expect(info.思考).toBe('high')
  })

  it('E5 问档位报错：记「没问到」，不抛错，之后照常发话', async () => {
    const { f, events } = await boot({ FAKE_DSH_EFFORT_ERROR: QIANFAN })
    await expect(effortsOf(QIANFAN, f.mark)).resolves.toBeUndefined()
    const item = itemOf(events, QIANFAN)!
    expect(item.档位).toBe('没问到')
    expect(item.思考).toEqual([])
    await brain!.send('照常发话')
    await until(() => events.some((e) => e.t === 'turn-end'))
    expect(f.read().filter((l) => l.类 === '一轮')).toHaveLength(1)
  })
})