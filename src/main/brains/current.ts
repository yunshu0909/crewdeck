import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { BRAIN_IDS, type BrainId, type EmployeeConfig } from '../../shared/types'
import { clearSession } from './sessions'

// 现在用哪个大脑：你在窗口上换的，记在 Crewdeck 本机状态里（不改员工.json：主脑是你定的默认）。
// 三家大脑对所有员工都开放；用哪一家由用户点选，默认还是员工的主脑。

type SavedBrain = { 脑?: unknown; 待交接?: unknown; 默认入口员工?: unknown }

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

/** 旧版兼容用：以前只有不在名单里的 DeepSeek 选择才记身份。 */
export function defaultDeepSeekIdentity(dir: string, _cfg: EmployeeConfig): string | undefined {
  return employeeIdentityOf(dir)
}

export function currentBrain(state: string, dir: string, cfg: EmployeeConfig): BrainId {
  const file = fileOf(state, dir)
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf8')) as SavedBrain
    const saved = BRAIN_IDS.find((b) => b === o.脑)
    if (!saved) {
      fs.rmSync(file, { force: true })
      return cfg.主脑
    }
    // 新记录都带员工文件夹身份：同一个文件夹才认，同名换人不继承。
    if (typeof o.默认入口员工 === 'string') {
      if (o.默认入口员工 === employeeIdentityOf(dir)) return saved
      clearSession(state, dir)
      fs.rmSync(file, { force: true })
      return cfg.主脑
    }
    // 旧记录没有身份：文件比现在这个文件夹还早，就是前任留下的，不能认。
    if (olderThanFolder(file, dir)) {
      clearSession(state, dir)
      fs.rmSync(file, { force: true })
      return cfg.主脑
    }
    // 同一个文件夹留下的旧记录：三家都开放，照旧认；补记身份，之后改名单、重开都不丢。
    // 补记失败（状态目录写不进去）也先用读到的这个，不把员工正在用的大脑弄丢。
    const 待交接 = typeof o.待交接 === 'string' && /^\d{4}-[^/\\]+\.md$/.test(o.待交接) ? o.待交接 : undefined
    try {
      setCurrentBrain(state, dir, saved, 待交接, employeeIdentityOf(dir))
    } catch {
      // 读到了就先用
    }
    return saved
  } catch {
    // 没换过，或者读不出来
  }
  return cfg.主脑
}

/** 记下现在用的大脑；换大脑时连同「还没交给新大脑的交接要点」文件名一起记（重启后照样交）。 */
export function setCurrentBrain(state: string, dir: string, b: BrainId, 待交接?: string, 默认入口员工?: string): void {
  const f = fileOf(state, dir)
  fs.mkdirSync(path.dirname(f), { recursive: true })
  // 先写临时文件再换名：写到一半失败也不会把原来的选择弄坏
  const tmp = `${f}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify({ 脑: b, 待交接, 默认入口员工 }))
    fs.renameSync(tmp, f)
  } catch (err) {
    fs.rmSync(tmp, { force: true })
    throw err
  }
}

/** 换大脑时写的、还没交出去的交接文件名；只有现在用的还是它写给的那个大脑才算。 */
export function pendingHandoff(state: string, dir: string, now: BrainId): string | undefined {
  try {
    const o = JSON.parse(fs.readFileSync(fileOf(state, dir), 'utf8')) as SavedBrain
    if (o.脑 !== now) return undefined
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
    fs.writeFileSync(tmp, JSON.stringify({ 脑: o.脑, 默认入口员工: o.默认入口员工 }))
    fs.renameSync(tmp, f)
  } catch {
    // 没记过
  }
}

/** 员工删了：它的「现在用哪个大脑」（含待交接）不留。dir 用删之前算好的真实路径。 */
export function forgetCurrentBrain(state: string, dir: string): void {
  fs.rmSync(fileOf(state, dir), { force: true })
}
