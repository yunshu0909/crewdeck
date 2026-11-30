import fs from 'node:fs'
import path from 'node:path'
import { isBrain } from './format'
import type { BrainId } from '../../shared/types'

// 每个员工给每个大脑选的模型和思考等级：你在大脑面板里点着选，Crewdeck 记进员工文件夹的「大脑设置.json」，
// 带走文件夹就跟着走。没选的就是「照它自己的设置」。

export interface BrainSetting {
  模型?: string
  思考?: string
}
export type BrainSettings = Partial<Record<BrainId, BrainSetting>>

export const SETTINGS_FILE = '大脑设置.json'

/** Claude Code 认的名字（Codex 的从它自己那里列）。 */
export const FIXED_CHOICES: Record<'claude', { 模型: string[]; 思考: string[] }> = {
  claude: { 模型: ['fable', 'opus', 'sonnet', 'haiku'], 思考: ['low', 'medium', 'high', 'xhigh', 'max'] }
}

/** 这一版能在面板里选模型、思考等级的大脑。 */
export const DSH_DEFAULT_MODEL = 'deepseek-flash'
export const DSH_MODELS = [
  { id: DSH_DEFAULT_MODEL, 名字: 'DeepSeek V4.1 Flash', 默认: true },
  { id: 'deepseek-v4-pro', 名字: 'DeepSeek V4 Pro' }
]
export const DSH_EFFORTS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

export const PICKABLE: BrainId[] = ['codex', 'claude', 'dsh', 'zcode']

// Codex 的模型、思考等级名字：只收字母数字和 . _ - （会原样交给它，不能夹带别的）
const SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
// DSH 的别家模型键是「编码后的 route / 编码后的模型」：两段各自 encodeURIComponent，
// 所以 route 或模型里有 / : 甚至空格也不会拼出同样的键。
const SAFE_KEY_PART = /^[A-Za-z0-9._~!*'()%+-]+$/

function dshModel(v: string): boolean {
  if (DSH_MODELS.some((m) => m.id === v)) return true
  const parts = v.split('/')
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false
  if (!parts.every((x) => SAFE_KEY_PART.test(x))) return false
  try {
    const provider = decodeURIComponent(parts[0])
    const model = decodeURIComponent(parts[1])
    const bad = (x: string) => !x || /\s/.test(x) || x.split('/').some((seg) => !seg || seg === '.' || seg === '..')
    return !bad(provider) && !bad(model)
  } catch {
    return false
  }
}

function ok(brain: BrainId, key: '模型' | '思考', v: string): boolean {
  if (brain === 'claude') return FIXED_CHOICES.claude[key].includes(v)
  if (brain === 'codex') return SAFE.test(v)
  if (brain === 'dsh') return key === '模型' ? dshModel(v) : DSH_EFFORTS.includes(v)
  if (brain === 'zcode') return key === '模型' ? dshModel(v) : false
  return false
}

function clean(brain: BrainId, s: unknown): BrainSetting {
  if (!s || typeof s !== 'object') return {}
  const o = s as Record<string, unknown>
  const out: BrainSetting = {}
  for (const key of ['模型', '思考'] as const) {
    const v = o[key]
    if (typeof v === 'string' && ok(brain, key, v)) out[key] = v
  }
  return out
}

/** 读员工的大脑设置。坏文件、乱写的项都当没写（照它自己的设置）。 */
export function readBrainSettings(dir: string): BrainSettings {
  let raw: unknown
  try {
    const file = path.join(dir, SETTINGS_FILE)
    if (!fs.lstatSync(file).isFile()) return {} // 是个链接（或别的）：当没写，不顺着去读别处的文件
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return {}
  }
  if (!raw || typeof raw !== 'object') return {}
  const out: BrainSettings = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!isBrain(k) || !PICKABLE.includes(k)) continue
    const s = clean(k, v)
    if (Object.keys(s).length) out[k] = s
  }
  return out
}

/** 记下这个员工给某个大脑选的模型、思考等级（undefined 是「照它自己的设置」）。认不得的名字不收。 */
export function writeBrainSetting(dir: string, brain: BrainId, s: BrainSetting): void {
  if (!PICKABLE.includes(brain) && (s.模型 || s.思考)) throw new Error('这一版还不能给这个大脑选模型和思考等级')
  for (const key of ['模型', '思考'] as const) {
    const v = s[key]
    if (v !== undefined && !ok(brain, key, v)) throw new Error(`${key}「${v}」这个大脑不认`)
  }
  const all = readBrainSettings(dir)
  const next: BrainSetting = {}
  if (s.模型) next.模型 = s.模型
  if (s.思考) next.思考 = s.思考
  if (Object.keys(next).length) all[brain] = next
  else delete all[brain]
  const file = path.join(dir, SETTINGS_FILE)
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  // 只新建、不顺着已有的同名链接写；换名字顶替（换的是链接本身，不碰它指向的文件）
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2) + '\n', { flag: 'wx' })
  fs.renameSync(tmp, file)
}
