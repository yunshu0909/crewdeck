import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { ZCodeBrain } from '../../src/main/brains/zcode'
import { writeBrainSetting, readBrainSettings } from '../../src/main/employees/brain-settings'
import { buildHandoff, writeHandoff } from '../../src/main/handoff/build'
import type { BrainEvent } from '../../src/main/brains/types'
import { fakeEnv, until } from './brain-helpers'
import { tempPlace, writeEmployee, goodConfig } from './helpers'

const FAKE_ZCODE = fileURLToPath(new URL('../fakes/fake-zcode.mjs', import.meta.url))

let brain: ZCodeBrain | undefined
afterEach(() => {
  brain?.close()
  brain = undefined
})

const MODELS = ['deepseek-v4.1-flash-1017', 'deepseek-v4-pro', 'glm-5.3', 'ernie-5.5-flash-preview']

/** 用户的 ZCode 配置：千帆 4 个模型，另带一个不该被抄出去的字段（测试只看它原样不变）。 */
const providerConfig = (models: string[]) => ({
  config: {
    // 故意把另一家排在前面，且千帆里把 flash 排第一：只挪 personalModelIds 不够，得连顺序一起改
    providerOrder: ['other-vendor', 'baiduqianfan'],
    providerConfigRules: {
      providerRules: [
        { providerId: 'baiduqianfan', config: { personalModelIds: models, modelOrder: models, apiKey: 'fake-key-never-shown' } },
        { providerId: 'other-vendor', config: { personalModelIds: ['other-model'], modelOrder: ['other-model'] } }
      ]
    },
    modelConfigRules: {
      providerModelRules: [
        { providerId: 'baiduqianfan', modelId: 'deepseek-v4-pro', config: { optionSpecs: { reasoningLevel: { values: ['low', 'high', 'max'] } } } }
      ],
      manualProviderModelRules: []
    },
    defaultModelSelection: { providerId: 'baiduqianfan', modelId: models[0] }
  },
  other: { keep: true }
})

type RawConfig = ReturnType<typeof providerConfig>

/** 一个假的家目录（放用户 ZCode 配置）和一个临时状态目录。 */
function setup(models = MODELS, tweak: (c: RawConfig) => void = () => undefined) {
  const f = fakeEnv()
  const home = path.join(f.mark, '..', 'home')
  const providerFile = path.join(home, '.zcode', 'v2', 'provider_config.json')
  fs.mkdirSync(path.dirname(providerFile), { recursive: true })
  const raw = providerConfig(models)
  tweak(raw)
  fs.writeFileSync(providerFile, JSON.stringify(raw, null, 2))
  const before = fs.readFileSync(providerFile)
  const state = tempPlace().state
  const env: NodeJS.ProcessEnv = { ...f.env, HOME: home, FAKE_ORIGINAL_PROVIDER: providerFile }
  delete env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE
  delete env.ZCODE_CREDENTIALS_FILE
  return { f, env, home, providerFile, before, state }
}

async function boot(s: ReturnType<typeof setup>, models = MODELS) {
  brain = new ZCodeBrain(FAKE_ZCODE, s.env, path.join(s.state, 'zcode'), '员工甲')
  const events: BrainEvent[] = []
  brain.onEvent((e) => events.push(e))
  await brain.open()
  await brain.start({ cwd: s.f.mark, instructions: '你是演练员工', 模型: `baiduqianfan/${models[1]}` })
  return events
}

describe('0.8.12 ZCode 选模型（#30）', () => {
  it('U1 员工的大脑设置能记 ZCode 的「供应商/模型」键；乱写的、带空格的、思考等级都拒', () => {
    const dir = writeEmployee(tempPlace().root, '甲', goodConfig({}))
    expect(() => writeBrainSetting(dir, 'zcode', { 模型: 'baiduqianfan/deepseek-v4-pro' })).not.toThrow()
    expect(readBrainSettings(dir).zcode).toEqual({ 模型: 'baiduqianfan/deepseek-v4-pro' })
    for (const 模型 of ['../x', 'a b/c', 'baiduqianfan/../x', 'baiduqianfan/a b', 'baiduqianfan']) {
      expect(() => writeBrainSetting(dir, 'zcode', { 模型 })).toThrow()
    }
    expect(() => writeBrainSetting(dir, 'zcode', { 模型: 'baiduqianfan/deepseek-v4-pro', 思考: 'high' })).toThrow()
    // 清空：这一项不再留着
    writeBrainSetting(dir, 'zcode', {})
    expect(readBrainSettings(dir).zcode).toBeUndefined()
  })

  it('U2 选了模型：副本把 modelOrder、供应商顺序和默认选择都改到它，ZCode 实际走它；用户配置一字节不变', async () => {
    const s = setup()
    const events = await boot(s)
    await brain!.send('只回一个词')
    await until(() => events.some((e) => e.t === 'turn-end'))

    const turn = s.f.read().find((l) => l.text === '只回一个词')!
    expect(turn.modelId).toBe('deepseek-v4-pro')
    const copy = path.join(s.state, 'zcode', '配置', `${crypto.createHash('sha256').update('员工甲').digest('hex').slice(0, 32)}.json`)
    expect(turn.provider).toBe(fs.realpathSync(copy))
    expect(fs.existsSync(copy)).toBe(true)
    expect(fs.statSync(copy).mode & 0o777).toBe(0o600)
    expect(fs.statSync(path.dirname(copy)).mode & 0o777).toBe(0o700)
    const saved = JSON.parse(fs.readFileSync(copy, 'utf8'))
    const qianfan = saved.config.providerConfigRules.providerRules.find((r: { providerId: string }) => r.providerId === 'baiduqianfan')
    expect(qianfan.config.personalModelIds[0]).toBe('deepseek-v4-pro')
    expect(qianfan.config.modelOrder[0]).toBe('deepseek-v4-pro')
    expect(saved.config.providerOrder[0]).toBe('baiduqianfan')
    expect(saved.config.defaultModelSelection).toEqual({ providerId: 'baiduqianfan', modelId: 'deepseek-v4-pro', options: { reasoningLevel: 'max' } })
    // 用户自己的配置只被读：字节和修改时间都不变
    expect(fs.readFileSync(s.providerFile).equals(s.before)).toBe(true)
  })

  it('U3 交接要点写清是老板把 ZCode 的模型换成了哪个', () => {
    const dir = writeEmployee(tempPlace().root, '甲', goodConfig({}))
    const options = { dir, 名字: '演练员工', 到: 'zcode', 原因: '换模型', 模型: 'deepseek-v4-pro' } as unknown as Parameters<typeof buildHandoff>[0]
    const text = buildHandoff(options)
    expect(text).toContain('换成了')
    expect(text).toContain('deepseek-v4-pro')
  })

  it('U4 在 ZCode 里被隐藏/停用的供应商、被停用的模型都不列、也发不出去', async () => {
    type ModelRule = { providerId: string; modelId: string; config: { enabled?: boolean } }
    const cases: Array<(c: RawConfig) => void> = [
      (c) => { (c.config.providerConfigRules.providerRules[0]!.config as { visibility?: string }).visibility = 'hidden' },
      (c) => { (c.config.providerConfigRules.providerRules[0] as { enabled?: boolean }).enabled = false },
      (c) => {
        const rules = c.config.modelConfigRules as unknown as { providerModelRules: ModelRule[] }
        rules.providerModelRules.push({ providerId: 'baiduqianfan', modelId: 'deepseek-v4-pro', config: { enabled: false } })
      },
      (c) => { (c.config.providerConfigRules.providerRules[0]!.config as { access?: Record<string, unknown> }).access = { type: 'api-key', apiKey: '' } }
    ]
    for (const tweak of cases) {
      const s = setup(MODELS, tweak)
      brain = new ZCodeBrain(FAKE_ZCODE, s.env, path.join(s.state, 'zcode'), '员工甲')
      const info = await brain.open()
      expect((info.可选模型 ?? []).some((m) => m.组id === 'baiduqianfan' && m.名字 === 'deepseek-v4-pro')).toBe(false)
      await expect(brain.start({ cwd: s.f.mark, instructions: '你是演练员工', 模型: 'baiduqianfan/deepseek-v4-pro' })).rejects.toThrow(/用不了/)
      expect(s.f.read().some((l) => l.类 === 'ZCode' && !String(l.text).startsWith('/'))).toBe(false)
      expect(fs.readFileSync(s.providerFile).equals(s.before)).toBe(true)
      brain.close()
      brain = undefined
    }
  })

  it('U7 用户旧排序里没有模板新增的内置模型时，也把选中的排到最前（不会让内置模型插队）', async () => {
    const s = setup(MODELS, (c) => {
      ;(c.config.providerConfigRules.providerRules[0] as { templateId?: string }).templateId = 'tpl'
    })
    // 模拟 CLI 物化到 Crewdeck 状态目录的 builtin 配置：模板里多了一个内置模型
    const cacheDir = path.join(s.state, 'zcode', '.zcode', 'v2', 'runtime', 'provider', 'darwin-arm64', '0.18.0', 'endpoint-x')
    fs.mkdirSync(cacheDir, { recursive: true })
    fs.writeFileSync(path.join(cacheDir, 'zcode-builtin.json'), JSON.stringify({
      config: { providerConfigRules: { templateRules: [{ templateId: 'tpl', config: { builtinModelIds: ['builtin-new'] } }], providerRules: [] } }
    }))
    const events = await boot(s)
    await brain!.send('只回一个词')
    await until(() => events.some((e) => e.t === 'turn-end'))
    expect(s.f.read().find((l) => l.text === '只回一个词')?.modelId).toBe('deepseek-v4-pro')
    const copy = path.join(s.state, 'zcode', '配置', `${crypto.createHash('sha256').update('员工甲').digest('hex').slice(0, 32)}.json`)
    const saved = JSON.parse(fs.readFileSync(copy, 'utf8'))
    const qianfan = saved.config.providerConfigRules.providerRules[0]
    expect(qianfan.config.modelOrder[0]).toBe('deepseek-v4-pro')
    expect(qianfan.config.modelOrder).toContain('builtin-new')
    expect(qianfan.config.modelOrder.indexOf('builtin-new')).toBeLessThan(qianfan.config.modelOrder.indexOf('deepseek-v4.1-flash-1017'))
  })

  it('U5 选了模型后沙盒挡住写用户原配置，不挡 ZCode 整理 Crewdeck 自己的副本（挡了它读配置会失败、报请先选模型）', async () => {
    const s = setup()
    const events = await boot(s)
    const copy = path.join(s.state, 'zcode', '配置', `${crypto.createHash('sha256').update('员工甲').digest('hex').slice(0, 32)}.json`)
    const copyBefore = fs.readFileSync(copy)
    await brain!.send('试写配置')
    await until(() => events.some((e) => e.t === 'turn-end'))
    const turn = s.f.read().find((l) => l.text === '试写配置')!
    expect(turn.wroteProvider).toBe(true)
    expect(turn.wroteOriginal).toBe(false)
    expect(fs.readFileSync(s.providerFile).equals(s.before)).toBe(true)
    expect(fs.readFileSync(copy).equals(copyBefore)).toBe(false)
  })

  it('U6 模型 ID 里带 / 时交接文件名不把它变成子目录', () => {
    const dir = writeEmployee(tempPlace().root, '甲', goodConfig({}))
    const options = { dir, 名字: '演练员工', 到: 'zcode', 原因: '换模型', 模型: 'deepseek/deepseek-v4-pro' } as unknown as Parameters<typeof writeHandoff>[2]
    const file = writeHandoff(dir, '正文', options)
    expect(file).not.toContain('/')
    expect(file).toContain('deepseek-deepseek-v4-pro')
    expect(fs.existsSync(path.join(dir, '交接', file))).toBe(true)
  })
})
describe('后台活用 ZCode', () => {
  it('会话号在开工时才报：记下来，续话接回同一个会话', async () => {
    const { TaskRunner } = await import('../../src/main/tasks/runner')
    const { acceptGuard } = await import('../../src/main/employees/guard')
    const s = setup()
    const place = tempPlace()
    writeEmployee(place.root, '甲', goodConfig({ 工作目录: '{根}/项目', 主脑: 'zcode' }))
    fs.mkdirSync(path.join(place.root, '项目'))
    acceptGuard(place, '甲')
    const lane = new TaskRunner(place, (_e, _k, watch) => new ZCodeBrain(FAKE_ZCODE, s.env, path.join(place.state, 'zcode'), '甲', watch), { enabled: () => true })
    try {
      const uuid = crypto.randomUUID()
      const first = await lane.run({ employee: '甲', uuid, prompt: '查一行', instructions: '只做这一件' })
      expect(first?.normal).toBe(true)
      expect(first?.session?.brain).toBe('zcode')
      await first?.released
      const again = await lane.run({ employee: '甲', uuid, prompt: '接着说：再看一眼', instructions: '只做这一件', resume: first!.session })
      expect(again?.normal).toBe(true)
      expect(again?.session?.id).toBe(first!.session!.id)
      await again?.released
      // 面板改选了模型：旧会话绑着旧模型，不能接着用，交给调度新开
      writeBrainSetting(path.join(place.root, '员工', '甲'), 'zcode', { 模型: `baiduqianfan/${MODELS[1]}` })
      const changed = await lane.run({ employee: '甲', uuid, prompt: '接着说：换了模型再看', instructions: '只做这一件', resume: again!.session })
      expect(changed?.normal).toBe(false)
      expect(changed?.outcome.一句).toMatch(/会话接不上/)
    } finally {
      await lane.shutdown()
    }
  })
})
