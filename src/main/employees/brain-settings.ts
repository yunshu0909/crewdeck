import fs from 'node:fs'
import path from 'node:path'
import { isBrain } from './format'
import type { BrainId } from '../../shared/types'
import { isProviderId } from '../provider/presets'

// 每个员工给每个大脑选的模型和思考等级：你在大脑面板里点着选，Crewdeck 记进员工文件夹的「大脑设置.json」，
// 带走文件夹就跟着走。没选的就是「照它自己的设置」。

export interface BrainSetting {
  模型?: string
  思考?: string
}
export type BrainSettings = Partial<Record<BrainId, BrainSetting>>

export const SETTINGS_FILE = '大脑设置.json'

/** DeepSeek Harness 起步模型：它的自动化入口要求配置里写一个起步模型（不写目录就空了，2026-12-06 真机 0.2.2-rc.5 实测）。 */
export const DSH_DEFAULT_MODEL = 'deepseek-flash'
/** DeepSeek 官方这家供应商的编号：它的模型在设置里用裸名字存（以前存的 `deepseek-flash` 照样认）。 */
export const DSH_OFFICIAL = 'deepseek-official'

export const PICKABLE: BrainId[] = ['claude', 'codex', 'dsh', 'agy']

// 模型、思考等级名字（列表都是各家大脑自己报的）：只收字母数字和 . _ - （会原样交给它，不能夹带别的）
const SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
// DSH 的别家模型键是「编码后的 route / 编码后的模型」：两段各自 encodeURIComponent，
// 所以 route 或模型里有 / : 甚至空格也不会拼出同样的键。官方的用裸名字。
const SAFE_KEY_PART = /^[A-Za-z0-9._~!*'()%+-]+$/

function dshModel(v: string): boolean {
  if (!v.includes('/')) return SAFE.test(v)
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

/** 以前存成「deepseek-official/型号」的官方模型：读出来换成裸名字，和目录里的对得上。 */
function dshKey(v: string): string {
  const parts = v.split('/')
  if (parts.length !== 2) return v
  try {
    const model = decodeURIComponent(parts[1]!)
    return decodeURIComponent(parts[0]!) === DSH_OFFICIAL && SAFE.test(model) ? model : v
  } catch {
    return v
  }
}

/** Claude 的第三方模型：供应商/模型，两段各自是已知供应商和安全名字；官方简称照旧。 */
function claudeModel(v: string): boolean {
  if (!v.includes('/')) return SAFE.test(v)
  const parts = v.split('/')
  if (parts.length !== 2) return false
  const [provider, model] = parts
  return !!provider && !!model && isProviderId(provider) && SAFE.test(model)
}

function ok(brain: BrainId, key: '模型' | '思考', v: string): boolean {
  if (brain === 'dsh' && key === '模型') return dshModel(v)
  if (brain === 'claude' && key === '模型') return claudeModel(v)
  return PICKABLE.includes(brain) && SAFE.test(v)
}

function clean(brain: BrainId, s: unknown): BrainSetting {
  if (!s || typeof s !== 'object') return {}
  const o = s as Record<string, unknown>
  const out: BrainSetting = {}
  for (const key of ['模型', '思考'] as const) {
    const v = o[key]
    if (typeof v === 'string' && ok(brain, key, v)) out[key] = brain === 'dsh' && key === '模型' ? dshKey(v) : v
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

/** 往外发之前用的严格核对：这个大脑选了什么说不准（读不出、是个链接、写了认不得的项）就算坏了。
 *  平时说话不用它：那边认不得的项照旧当没选，不能因为这个让员工发不了话。 */
export function brainChoiceUnclear(dir: string, brain: BrainId): boolean {
  const file = path.join(dir, SETTINGS_FILE)
  try {
    if (!fs.lstatSync(file).isFile()) return true
    const raw: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return true
    const mine = (raw as Record<string, unknown>)[brain]
    if (mine === undefined) return false
    if (!mine || typeof mine !== 'object' || Array.isArray(mine)) return true
    return (['模型', '思考'] as const).some(key => {
      const v = (mine as Record<string, unknown>)[key]
      return v !== undefined && (typeof v !== 'string' || !ok(brain, key, v))
    })
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ENOENT'
  }
}

/** 设置文件本身读不出/形状不对：返回给人看的原因；没有就是好的。
 *  读坏时不能当成「没写、照官方默认」——那会把第三方选择悄悄抹掉。 */
export function brainSettingsProblem(dir: string): string | undefined {
  const file = path.join(dir, SETTINGS_FILE)
  try {
    if (!fs.existsSync(file)) return undefined
    // 链接/别的：沿用旧行为当没写（这是安全边界，不是坏选择）
    if (!fs.lstatSync(file).isFile()) return undefined
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return '大脑设置.json 格式不对'
    // 合法 JSON 里的非法选择也算读坏：不能清洗成空、再当成「官方默认」发出去。
    const claude = raw.claude
    if (claude !== undefined && (typeof claude !== 'object' || claude === null || Array.isArray(claude))) return '大脑设置.json 里的 Claude 设置格式不对'
    if (claude && typeof claude === 'object' && '模型' in (claude as Record<string, unknown>)) {
      const model = (claude as Record<string, unknown>).模型
      if (typeof model !== 'string' || !ok('claude', '模型', model)) return '大脑设置.json 里的 Claude 模型读不出'
    }
    return undefined
  } catch {
    return '大脑设置.json 读不出'
  }
}

export function validateBrainSetting(brain: BrainId, s: BrainSetting): void {
  if (!PICKABLE.includes(brain) && (s.模型 || s.思考)) throw new Error('这一版还不能给这个大脑选模型和思考等级')
  for (const key of ['模型', '思考'] as const) {
    const v = s[key]
    if (v !== undefined && !ok(brain, key, v)) throw new Error(`${key}「${v}」这个大脑不认`)
  }
}

/** 记下这个员工给某个大脑选的模型、思考等级（undefined 是「照它自己的设置」）。认不得的名字不收。 */
export function writeBrainSetting(dir: string, brain: BrainId, s: BrainSetting): void {
  validateBrainSetting(brain, s)
  const problem = brainSettingsProblem(dir)
  if (problem) throw new Error(`${problem}；先修好再改`)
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
