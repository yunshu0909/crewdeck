import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

// 搬来的员工：员工文件夹里已经有对话，但这台机器的 Crewdeck 从没见过它（第一次跟它说话时判断）。
// 搬来的先按「只读」干活，你在档案里点「恢复原样权限」才照员工.json 来。

const fileOf = (state: string, kind: '见过' | '搬来的', dir: string) => {
  let real = dir
  try {
    real = fs.realpathSync(dir)
  } catch {
    // 用原路径
  }
  return path.join(state, kind, `${crypto.createHash('sha256').update(real).digest('hex').slice(0, 32)}`)
}

export function isMoved(state: string, dir: string): boolean {
  return fs.existsSync(fileOf(state, '搬来的', dir))
}

export function markMoved(state: string, dir: string): void {
  const f = fileOf(state, '搬来的', dir)
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, '')
}

export function clearMoved(state: string, dir: string): void {
  fs.rmSync(fileOf(state, '搬来的', dir), { force: true })
}

/** 第一次跟这个员工说话前调：没见过、但已经有对话的，记为搬来的。返回是不是搬来的。 */
export function noticeEmployee(state: string, dir: string, hasHistory: boolean, usedHere = false): boolean {
  const seen = fileOf(state, '见过', dir)
  if (!fs.existsSync(seen)) {
    // 升级前在这台机器上用过的（Crewdeck 状态里有它的会话号）不算搬来的
    if (hasHistory && !usedHere) markMoved(state, dir)
    fs.mkdirSync(path.dirname(seen), { recursive: true })
    fs.writeFileSync(seen, '')
  }
  return isMoved(state, dir)
}

/** 员工删了：「见过」「搬来的」两个记号不留。dir 用删之前算好的真实路径。 */
export function forgetNotice(state: string, dir: string): void {
  fs.rmSync(fileOf(state, '见过', dir), { force: true })
  fs.rmSync(fileOf(state, '搬来的', dir), { force: true })
}

/** 员工文件夹里有没有过往：对话里有东西（读不出、有坏行的也算）、或者有交接要点。只有记忆的不算（多半是你预先放的）。 */
export function hasHistory(dir: string): boolean {
  // 读不出的、有坏行的都算有过往（宁可先只读）；只有文件夹确实是空的才算没有
  const some = (sub: string, ok: (f: string) => boolean) => {
    try {
      return fs.readdirSync(path.join(dir, sub)).some(ok)
    } catch (err) {
      return (err as NodeJS.ErrnoException).code !== 'ENOENT'
    }
  }
  const nonEmpty = (f: string) => {
    try {
      return fs.statSync(path.join(dir, '对话', f)).size > 0
    } catch {
      return true
    }
  }
  // 只看对话和交接要点：记忆常是你自己预先放进去的（比如把你的记忆复制给新员工），不算它在别处干过活
  return some('对话', (f) => f.endsWith('.jsonl') && nonEmpty(f)) || some('交接', (f) => /^\d{4}-.*\.md$/.test(f))
}

