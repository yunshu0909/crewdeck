import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BRAIN_IDS, type BrainId, type EmployeeConfig } from '../../shared/types'

// 员工.json 里两样可选的：按大脑带的环境变量（只收路径）、要装的软件。

export type BrainEnv = Partial<Record<BrainId, Record<string, string>>>

// 只收点名的几个「指一个位置」的变量：员工的工具（Shipwright、GitHub 管理员工）放个人设置和记录的地方。
// 别的一律不收：哪怕名字像目录，也可能改掉别的工具用哪个账号（比如 GH_CONFIG_DIR）、往哪发请求。
export const ALLOWED_ENV = ['SHIPWRIGHT_HOME', 'GITHUB_STEWARD_HOME']
const NAME_OK = new RegExp(`^(${ALLOWED_ENV.join('|')})$`)
const NAME_BAD = /$^/
const VALUE_OK = (v: string) => (v.startsWith('/') || v.startsWith('~/')) && v.length <= 500 && !/[\n\r\0]/.test(v)

export function parseBrainEnv(raw: unknown): { 值?: BrainEnv; 问题: string[] } {
  if (raw === undefined) return { 问题: [] }
  const bad = (why: string) => ({ 问题: [`「环境变量」${why}`] })
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad('要写成按大脑分的对象，比如 {"codex": {"SHIPWRIGHT_HOME": "~/.shipwright-codex"}}')
  const out: BrainEnv = {}
  for (const [brain, vars] of Object.entries(raw as Record<string, unknown>)) {
    if (brain === 'zcode') continue // 下线了：旧员工.json 里那一项当没写，不报错
    if (!BRAIN_IDS.some((id) => id === brain)) return bad(`里的「${brain}」不是认得的大脑（${BRAIN_IDS.join('、')}）`)
    if (!vars || typeof vars !== 'object' || Array.isArray(vars)) return bad(`里「${brain}」要写成 {"名字": "路径"}`)
    const one: Record<string, string> = {}
    for (const [name, value] of Object.entries(vars as Record<string, unknown>)) {
      if (!NAME_OK.test(name) || NAME_BAD.test(name)) return bad(`只收这几个指位置的变量：${ALLOWED_ENV.join('、')}；「${name}」不收`)
      if (typeof value !== 'string' || !VALUE_OK(value)) return bad(`「${name}」的值要是 / 或 ~/ 开头的路径`)
      one[name] = value
    }
    out[brain as BrainId] = one
  }
  return { 值: out, 问题: [] }
}

/** 起这个大脑时的环境：在 base 上加上员工.json 给这个大脑写的那几个（~ 换成家目录）。 */
export function envFor(cfg: EmployeeConfig, brain: BrainId, base: NodeJS.ProcessEnv, home = os.homedir()): NodeJS.ProcessEnv {
  const vars = cfg.环境变量?.[brain] ?? {}
  // 员工.json 管着的变量：给哪个大脑写了就带哪个；没给这个大脑写的清掉（免得从你打开 Crewdeck 的那个终端里带进来）
  const managed = new Set(Object.values(cfg.环境变量 ?? {}).flatMap((v) => Object.keys(v ?? {})))
  if (!managed.size) return base
  const out = { ...base }
  for (const k of managed) if (!(k in vars)) delete out[k]
  for (const [k, v] of Object.entries(vars)) out[k] = v.startsWith('~/') ? path.join(home, v.slice(2)) : v
  return out
}

export interface Software {
  名字: string
  在哪: string
}

export function parseSoftware(raw: unknown): { 值?: Software[]; 问题: string[] } {
  if (raw === undefined) return { 问题: [] }
  const bad = { 问题: ['「要装的软件」要写成 [{"名字": "Shipwright", "在哪": "~/.claude/skills/shipwright"}]（位置要以 / 或 ~/ 开头）'] }
  if (!Array.isArray(raw)) return bad
  const out: Software[] = []
  for (const x of raw) {
    const o = x as { 名字?: unknown; 在哪?: unknown }
    if (!o || typeof o.名字 !== 'string' || !o.名字.trim() || typeof o.在哪 !== 'string' || !/^(\/|~\/)/.test(o.在哪.trim())) return bad
    out.push({ 名字: o.名字.trim(), 在哪: o.在哪.trim() })
  }
  return { 值: out, 问题: [] }
}

/** 档案里：每样要装的软件装没装（看那个位置在不在）。 */
export function softwareStatus(list: Software[] | undefined, home = os.homedir()): Array<Software & { 装了: boolean }> | undefined {
  if (!list) return undefined
  return list.map((s) => {
    const where = s.在哪.startsWith('~/') ? path.join(home, s.在哪.slice(2)) : s.在哪
    return { ...s, 装了: path.isAbsolute(where) && fs.existsSync(where) }
  })
}
