import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { DshBrain, dshPatch } from '../../src/main/brains/dsh'
import type { BrainEvent } from '../../src/main/brains/types'
import { readBrainSettings, writeBrainSetting } from '../../src/main/employees/brain-settings'
import { fakeEnv, until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

const FAKE_DSH = fileURLToPath(new URL('../fakes/fake-dsh.mjs', import.meta.url))
let brain: DshBrain | undefined
afterEach(() => brain?.close())

async function setup(desktop = false, extra: Record<string, string> = {}) {
  const f = fakeEnv(extra)
  const home = path.join(f.mark, '..', 'dsh-home')
  const creds = path.join(f.mark, '..', 'creds.yaml')
  fs.writeFileSync(creds, 'x') // 只为「有没有」；接头不读它
  const patch = path.join(f.mark, '..', 'patch.yml')
  fs.writeFileSync(patch, dshPatch(creds))
  let desktopPatch: string | undefined
  if (desktop) {
    desktopPatch = path.join(f.mark, '..', 'desktop.yml')
    fs.writeFileSync(desktopPatch, '[]\n')
  }
  brain = new DshBrain(FAKE_DSH, f.env, { home, patch, credentials: creds, ...(desktopPatch ? { desktopPatch } : {}) })
  const events: BrainEvent[] = []
  brain.onEvent((e) => events.push(e))
  const info = await brain.open()
  return { f, events, info, home, patch, desktopPatch }
}

async function boot(desktop = false, extra: Record<string, string> = {}) {
  const base = await setup(desktop, extra)
  const s = await brain!.start({ cwd: base.f.mark, instructions: '你是演练员工' })
  return { ...base, s }
}
const lastInfo = (events: BrainEvent[]) => events.filter((e): e is Extract<BrainEvent, { t: 'info' }> => e.t === 'info').at(-1)!.info

describe('0.8.8 DeepSeek Harness 按供应商列模型、原会话切（假程序）', () => {
  it('P1 分组列全：官方、别的供应商、百度千帆（名字去掉前导空格）；实际模型照旧', async () => {
    const { events } = await boot()
    const info = lastInfo(events)
    expect(info.模型).toBe('deepseek-flash')
    expect(info.可选模型?.map((m) => [m.id, m.组, m.名字])).toEqual([
      ['deepseek-flash', 'DeepSeek', 'DeepSeek V4.1 Flash'],
      ['deepseek-v4-pro', 'DeepSeek', 'DeepSeek V4 Pro'],
      ['other-vendor/other-model', 'Other Vendor', 'Other Model'],
      ['baiduqianfan/deepseek-v4.1-flash-1017', '百度千帆', 'DeepSeek-V4.1-Flash-1017']
    ])
    expect(info.可选模型?.[0]?.默认).toBe(true)
  })

  it('P2 原会话切千帆 + 中等思考：先 model 后 reasoning_effort，会话不变，计费变订阅', async () => {
    const { f, events, s } = await boot()
    await brain!.setTurnSettings({ 模型: 'baiduqianfan/deepseek-v4.1-flash-1017', 思考: 'medium' }, () => false)
    await brain!.send('走千帆')
    await until(() => events.some((e) => e.t === 'turn-end'))
    const sets = f.read().filter((l) => l.类 === '设选项')
    expect(sets.map((l) => (l.参数 as Record<string, unknown>).configId)).toEqual(['model', 'reasoning_effort'])
    const turn = f.read().find((l) => l.类 === '一轮')!
    expect(turn).toMatchObject({ 供应商: 'baiduqianfan', 模型: 'deepseek-v4.1-flash-1017', 思考: 'medium', 会话: s.sessionId })
    const info = lastInfo(events)
    expect(info).toMatchObject({ 计费: '订阅', 供应商: '百度千帆', 模型: 'deepseek-v4.1-flash-1017' })
  })

  it('P3 起进程：桌面层在前、Crewdeck 覆盖层在后；覆盖层里没有供应商和钥匙', async () => {
    const { f, patch, desktopPatch } = await boot(true)
    const env = f.read().find((l) => l.类 === '环境')!
    expect(env.参数).toEqual(['--profile', 'acp', '--patch', desktopPatch, '--patch', patch])
    const text = fs.readFileSync(patch, 'utf8')
    expect(text).not.toMatch(/api[_-]?key|sk-/i)
    expect(text).not.toMatch(/baiduqianfan|zhipu|kimi|zai/i)
  })

  it('P4 大脑设置：组合模型键和 medium 能存能读，旧的官方裸 id 照认，乱写的仍拒', () => {
    const place = tempPlace()
    const dir = writeEmployee(place.root, '甲', goodConfig({}))
    writeBrainSetting(dir, 'dsh', { 模型: 'baiduqianfan/deepseek-v4.1-flash-1017', 思考: 'medium' })
    expect(readBrainSettings(dir).dsh).toEqual({ 模型: 'baiduqianfan/deepseek-v4.1-flash-1017', 思考: 'medium' })
    writeBrainSetting(dir, 'dsh', { 模型: 'openai/gpt-5', 思考: 'xhigh' })
    expect(readBrainSettings(dir).dsh).toEqual({ 模型: 'openai/gpt-5', 思考: 'xhigh' })
    writeBrainSetting(dir, 'dsh', { 模型: 'deepseek-v4-pro', 思考: 'off' })
    expect(readBrainSettings(dir).dsh).toEqual({ 模型: 'deepseek-v4-pro', 思考: 'off' })
    for (const 模型 of ['gpt-6', 'a b/c', '../x', 'baiduqianfan/../x']) {
      expect(() => writeBrainSetting(dir, 'dsh', { 模型 })).toThrow(/不认/)
    }
    // 模型 ID 含 / 和 : 时内部键是编码过的，也存得下
    writeBrainSetting(dir, 'dsh', { 模型: 'openrouter-review/qwen%2Fqwen3-235b-a22b%3Afree' })
    expect(readBrainSettings(dir).dsh).toEqual({ 模型: 'openrouter-review/qwen%2Fqwen3-235b-a22b%3Afree' })
  })

  it('P5 探测会话晚回也不抢真实会话：start 等探测完，只开一个会话', async () => {
    const { f, events } = await setup(false, { FAKE_DSH_NEW_DELAY: '200' })
    const probing = brain!.probe(f.mark)
    const s = await brain!.start({ cwd: f.mark, instructions: '你是演练员工' })
    await probing
    const news = f.read().filter((l) => l.类 === '开会话')
    expect(news).toHaveLength(1)
    expect(s.resumed).toBe(false)
    expect(lastInfo(events).模型).toBe('deepseek-flash')
  })

  it('P7 千帆路线附图片仍然内联（官方和千帆是已知支持图片的两条路线）', async () => {
    const { f, events } = await boot(false, { FAKE_DSH_IMAGE: '1' })
    await brain!.setTurnSettings({ 模型: 'baiduqianfan/deepseek-v4.1-flash-1017' }, () => false)
    const image = path.join(f.mark, 'x.png')
    fs.writeFileSync(image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'))
    await brain!.send('看图', [{ 名字: 'x.png', 路径: image, 种类: '图片' }])
    await until(() => events.some((e) => e.t === 'turn-end'))
    const turn = f.read().find((l) => l.类 === '一轮')!
    expect(turn.块).toEqual([
      expect.objectContaining({ type: 'text' }),
      expect.objectContaining({ type: 'image' })
    ])
  })

  it('P6 设值超时后改回官方：不凭旧缓存跳过，下一句仍走官方', async () => {
    const { f, events } = await boot(false, { FAKE_DSH_CONTROL_DELAY: '6500', FAKE_DSH_CONTROL_DELAY_ONCE: '1' })
    await expect(brain!.setTurnSettings({ 模型: 'baiduqianfan/deepseek-v4.1-flash-1017', 思考: 'high' }, () => false)).rejects.toThrow(/超时|未确认|没有返回/)
    await brain!.setTurnSettings({ 模型: 'deepseek-flash', 思考: 'high' }, () => false)
    await brain!.send('回官方')
    await until(() => events.some((e) => e.t === 'turn-end'))
    const turn = f.read().filter((l) => l.类 === '一轮').at(-1)!
    expect(turn).toMatchObject({ 供应商: 'deepseek-official', 模型: 'deepseek-flash', 思考: 'high' })
  })
})
