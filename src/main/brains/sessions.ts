import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { isBrain } from '../employees/format'
import type { BrainId } from '../../shared/types'
import type { BrainSetting } from '../employees/brain-settings'

// 每个员工上次用的会话号：存在 Crewdeck 状态目录，按员工文件夹的真实路径记，不放进员工文件夹。
// 所以员工文件夹搬到别处，到了新地方一定走交接、不靠旧会话。

export const sessionFile = (state: string, dir: string) => {
  let real = dir
  try {
    real = fs.realpathSync(dir)
  } catch {
    // 用原路径
  }
  return path.join(state, '会话', `${crypto.createHash('sha256').update(real).digest('hex').slice(0, 32)}.json`)
}

export interface SavedSession {
  脑: BrainId
  会话: string
  /** 最近发话时实际使用的面板选择，换模型交接用它识别旧会话。 */
  设置?: BrainSetting
  /** Claude 已明确说找不到这段会话。留下来源信息，下一句不能再接回它。 */
  已失效?: true
  /** 开会话时的工作目录：改了就不接旧会话。 */
  工作目录?: string
  /** 开会话时那个员工文件夹的身份：同名换人后不接前任的会话。旧记录没有这一项时按旧版兼容。 */
  身份?: string
  /** 这个会话上次拿到的说明指纹（按节）。旧记录没有这一项时，下次接会话把当前由 Crewdeck/老板定的节完整点名一次。 */
  说明?: Record<string, string>
  /** 新会话的交接要点，确认送达前随下一次接回重送。 */
  待交接?: string
  /** 属于哪一段对话：那条「新开对话」分隔线的号；最早那段没有。不是现在这段的不能接。 */
  段?: string
}

/** 旧会话记录比现在这个员工文件夹还早：多半是同路径换人前留下的，不能接。 */
export function sessionOlderThanFolder(state: string, dir: string): boolean {
  try {
    return fs.statSync(sessionFile(state, dir)).mtimeMs < fs.statSync(dir).birthtimeMs
  } catch {
    return false
  }
}

export function loadSession(state: string, dir: string): SavedSession | undefined {
  try {
    return parseSession(fs.readFileSync(sessionFile(state, dir), 'utf8'))
  } catch {
    return undefined
  }
}

export function parseSession(text: string): SavedSession | undefined {
  try {
    const o = JSON.parse(text) as Record<string, unknown>
    const setting = o.设置 as Record<string, unknown> | undefined
    const 设置 = setting && typeof setting === 'object' ? {
      ...(typeof setting.模型 === 'string' ? { 模型: setting.模型 } : {}),
      ...(typeof setting.思考 === 'string' ? { 思考: setting.思考 } : {})
    } : undefined
    if (isBrain(o.脑) && typeof o.会话 === 'string' && o.会话)
      return { 脑: o.脑, 会话: o.会话, ...(设置 ? { 设置 } : {}), ...(o.已失效 === true ? { 已失效: true } : {}), ...(typeof o.工作目录 === 'string' ? { 工作目录: o.工作目录 } : {}), ...(typeof o.身份 === 'string' ? { 身份: o.身份 } : {}), ...(说明Of(o.说明) ? { 说明: 说明Of(o.说明)! } : {}), ...(typeof o.待交接 === 'string' && /^\d{4}-[^/\\]+\.md$/.test(o.待交接) ? { 待交接: o.待交接 } : {}), ...(typeof o.段 === 'string' ? { 段: o.段 } : {}) }
  } catch {
    // 没有或坏了
  }
  return undefined
}

const 说明Of = (v: unknown): Record<string, string> | undefined => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined
  const out: Record<string, string> = {}
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (typeof x === 'string') out[k] = x
  return Object.keys(out).length ? out : undefined
}

export function saveSession(state: string, dir: string, s: SavedSession): void {
  const f = sessionFile(state, dir)
  fs.mkdirSync(path.dirname(f), { recursive: true })
  const tmp = `${f}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(s))
  fs.renameSync(tmp, f)
}

/** 旧会话记录里是已下线的 ZCode：loadSession 会把它过滤成空，这里直接读原文认出来。 */
export function sessionWasZCode(state: string, dir: string): boolean {
  try {
    const o = JSON.parse(fs.readFileSync(sessionFile(state, dir), 'utf8')) as { 脑?: unknown }
    return o.脑 === 'zcode'
  } catch {
    return false
  }
}

/** 同名员工删了重建时清掉，免得新员工接上旧员工的会话。 */
export function clearSession(state: string, dir: string): void {
  fs.rmSync(sessionFile(state, dir), { force: true })
}
