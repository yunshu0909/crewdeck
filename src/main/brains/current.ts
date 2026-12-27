import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { BRAIN_IDS, type BrainId, type EmployeeConfig } from '../../shared/types'
import { clearSession } from './sessions'
import { writeBrainSetting, type BrainSetting } from '../employees/brain-settings'

// 现在用哪个大脑：你在窗口上换的，记在 Crewdeck 本机状态里（不改员工.json：主脑是你定的默认）。
// 所有大脑对所有员工都开放；用哪一家由用户点选，默认还是员工的主脑。

type SavedBrain = {
  脑?: unknown
  待交接?: unknown
  默认入口员工?: unknown
  待说明ZCode?: unknown
  自动回落?: unknown
  切换设置?: BrainSetting
  外发交接?: { 收件模型: string; 校验: string }
  /** 待交接那份写的是哪一段对话（新开对话的号；最早那段没有）。 */
  段?: string
}

const fileOf = (state: string, dir: string) => {
  let real = dir
  try {
    real = fs.realpathSync(dir)
  } catch {
    // 用原路径
  }
  return path.join(state, '当前大脑', `${crypto.createHash('sha256').update(real).digest('hex').slice(0, 32)}.json`)
}

export function allowedBrains(_cfg: EmployeeConfig): BrainId[] {
  return [...BRAIN_IDS]
}

/** 文件比员工文件夹还早：多半是同路径换人前留下的旧记录，不能算到新人头上。 */
function olderThanFolder(file: string, dir: string): boolean {
  try {
    return fs.statSync(file).mtimeMs < fs.statSync(dir).birthtimeMs
  } catch {
    return false
  }
}

/** 文件夹同名重建时身份不同，原地更新员工设置时身份不变。 */
function employeeIdentityOf(dir: string): string {
  try {
    const stat = fs.statSync(dir, { bigint: true })
    return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`
  } catch {
    // 文件夹正好被移走：给一个不会和任何真实身份相同的值
    return `missing:${dir}`
  }
}

export function employeeIdentity(dir: string): string {
  return employeeIdentityOf(dir)
}

/** 部门记的身份（#147）：不带卷号，重启后卷号变了也还是同一个文件夹。读不出就是 undefined，不猜。 */
export function folderMark(dir: string): string | undefined {
  try {
    const stat = fs.lstatSync(dir, { bigint: true })
    return stat.isDirectory() ? `${stat.ino}:${stat.birthtimeNs}` : undefined
  } catch {
    return undefined
  }
}

/**
 * 只看不动：往外发之前认准现在用的是谁。下面的 currentBrain 碰到旧记录、没补完的会顺手改写，问一句不该有这种动静。
 * 说不准（读不出、认不得、不是这个文件夹的、换到一半）返回 undefined；「自动」是 Crewdeck 替他回落的，不是老板点的。
 */
export function peekBrain(state: string, dir: string, cfg: EmployeeConfig): { 脑: BrainId; 自动: boolean } | undefined {
  const file = fileOf(state, dir)
  let o: SavedBrain | undefined
  try {
    o = JSON.parse(fs.readFileSync(file, 'utf8')) as SavedBrain
  } catch (err) {
    const never = (err as NodeJS.ErrnoException).code === 'ENOENT' && !(cfg.旧ZCode ?? []).includes('主脑')
    return never ? { 脑: cfg.主脑, 自动: false } : undefined
  }
  const saved = BRAIN_IDS.find(b => b === o?.脑)
  if (!o || !saved || o.切换设置) return undefined
  const his = typeof o.默认入口员工 === 'string' ? o.默认入口员工 === employeeIdentityOf(dir) : !olderThanFolder(file, dir)
  const 自动 = o.自动回落 === true
  return his && !(自动 && cfg.主脑 !== saved) ? { 脑: saved, 自动 } : undefined
}

/** 旧版兼容用：以前只有不在名单里的 DeepSeek 选择才记身份。 */
export function defaultDeepSeekIdentity(dir: string, _cfg: EmployeeConfig): string | undefined {
  return employeeIdentityOf(dir)
}

/** 现在用的大脑，以及「ZCode 下线」要不要在对话里说明一次（记号跟着状态落盘，说完才清）。 */
export function currentBrainInfo(state: string, dir: string, cfg: EmployeeConfig): { 脑: BrainId; 说明ZCode: boolean } {
  const file = fileOf(state, dir)
  const identity = employeeIdentityOf(dir)
  const legacyMain = (cfg.旧ZCode ?? []).includes('主脑')
  // 自动回落写的状态：换成员工.json 现在的主脑，并留「待说明」记号。
  const fallback = (说明: boolean) => {
    try {
      setCurrentBrain(state, dir, cfg.主脑, undefined, identity, 说明, true)
    } catch {
      // 记不下也先用回落后的大脑
    }
    return { 脑: cfg.主脑, 说明ZCode: 说明 }
  }
  let o: SavedBrain | undefined
  try {
    o = JSON.parse(fs.readFileSync(file, 'utf8')) as SavedBrain
  } catch {
    // 没换过，或者读不出来
  }
  if (!o || typeof o !== 'object') return legacyMain ? fallback(true) : { 脑: cfg.主脑, 说明ZCode: false }
  // 记的是别的不在名单里的旧值：回落到员工.json 的主脑，记下是自动回落的（往外发之前要认得出不是老板点的）。
  if (o.脑 !== 'zcode' && !BRAIN_IDS.some((b) => b === o.脑)) return fallback(legacyMain)
  // 新记录都带员工文件夹身份：同一个文件夹才认，同名换人不继承；旧记录比文件夹还早就是前任的。
  const hasIdentity = typeof o.默认入口员工 === 'string'
  if (hasIdentity ? o.默认入口员工 !== identity : olderThanFolder(file, dir)) {
    clearSession(state, dir)
    fs.rmSync(file, { force: true })
    return legacyMain ? fallback(true) : { 脑: cfg.主脑, 说明ZCode: false }
  }
  if (o.脑 === 'zcode') return fallback(true)
  const saved = o.脑 as BrainId
  const 说明 = o.待说明ZCode === true
  const 自动 = o.自动回落 === true
  // 自动回落写的状态不是老板点的：老板之后改员工.json 的「主脑」，就跟着改，别把默认钉死。
  if (自动 && cfg.主脑 !== saved) return fallback(说明)
  // 旧记录照旧认，补记身份；新记录不动，免得每次读都写盘。
  if (!hasIdentity) {
    const 待交接 = typeof o.待交接 === 'string' && /^\d{4}-[^/\\]+\.md$/.test(o.待交接) ? o.待交接 : undefined
    try {
      setCurrentBrain(state, dir, saved, 待交接, identity, 说明, 自动)
    } catch {
      // 读到了就先用
    }
  }
  if (o.切换设置) finishSwitchSettings(state, dir, saved)
  return { 脑: saved, 说明ZCode: 说明 }
}

export function currentBrain(state: string, dir: string, cfg: EmployeeConfig): BrainId {
  return currentBrainInfo(state, dir, cfg).脑
}

/** 记下现在用的大脑；换大脑时连同「还没交给新大脑的交接要点」文件名一起记（重启后照样交）。 */
export function setCurrentBrain(
  state: string, dir: string, b: BrainId, 待交接?: string, 默认入口员工?: string, 待说明ZCode?: boolean, 自动回落?: boolean,
  transfer?: Pick<SavedBrain, '切换设置' | '外发交接' | '段'>
): void {
  save(fileOf(state, dir), { 脑: b, 待交接, 默认入口员工, ...(待说明ZCode ? { 待说明ZCode: true } : {}), ...(自动回落 ? { 自动回落: true } : {}), ...transfer })
}

function save(file: string, state: SavedBrain): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  try {
    fs.writeFileSync(temp, JSON.stringify(state))
    fs.renameSync(temp, file)
  } catch (err) {
    fs.rmSync(temp, { force: true })
    throw err
  }
}

/** 先提交换脑状态；若在同步便携设置前退出，下次读当前大脑会先补齐设置。 */
export function finishSwitchSettings(state: string, dir: string, brain: BrainId): void {
  const file = fileOf(state, dir)
  const value = JSON.parse(fs.readFileSync(file, 'utf8')) as SavedBrain
  if (value.脑 !== brain || !value.切换设置) return
  writeBrainSetting(dir, brain, value.切换设置)
  delete value.切换设置
  save(file, value)
}

export function verifiedExternalHandoff(state: string, dir: string, model: string, body: string): boolean {
  try {
    const o = JSON.parse(fs.readFileSync(fileOf(state, dir), 'utf8')) as SavedBrain
    return o.外发交接?.收件模型 === model &&
      o.外发交接?.校验 === crypto.createHash('sha256').update(body).digest('hex')
  } catch {
    return false
  }
}

/** 「ZCode 下线」这句已经写进对话：清掉记号，下次启动不再说明。 */
export function clearZCodeNotice(state: string, dir: string): void {
  const f = fileOf(state, dir)
  try {
    const o = JSON.parse(fs.readFileSync(f, 'utf8')) as SavedBrain
    if (o.待说明ZCode !== true) return
    const tmp = `${f}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify({ ...o, 待说明ZCode: undefined }))
    fs.renameSync(tmp, f)
  } catch {
    // 没记过
  }
}

/** 换大脑时写的、还没交出去的交接文件名；只有现在用的还是它写给的那个大脑、写的也是现在这段对话才算。 */
export function pendingHandoff(state: string, dir: string, now: BrainId, 段?: string): string | undefined {
  try {
    const o = JSON.parse(fs.readFileSync(fileOf(state, dir), 'utf8')) as SavedBrain
    if (o.脑 !== now || o.段 !== 段) return undefined
    return typeof o.待交接 === 'string' && /^\d{4}-[^/\\]+\.md$/.test(o.待交接) ? o.待交接 : undefined
  } catch {
    return undefined
  }
}

/** 交接要点交出去了：去掉待交接，大脑照旧。 */
export function clearPendingHandoff(state: string, dir: string): void {
  const f = fileOf(state, dir)
  try {
    const o = JSON.parse(fs.readFileSync(f, 'utf8')) as SavedBrain
    if (o.待交接 === undefined) return
    const tmp = `${f}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify({ ...o, 待交接: undefined, 外发交接: undefined }))
    fs.renameSync(tmp, f)
  } catch {
    // 没记过
  }
}

/** 员工删了：它的「现在用哪个大脑」（含待交接）不留。dir 用删之前算好的真实路径。 */
export function forgetCurrentBrain(state: string, dir: string): void {
  fs.rmSync(fileOf(state, dir), { force: true })
}
