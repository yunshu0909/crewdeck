import { execFileSync } from 'node:child_process'

/** 等一个进程真退出（最多 5 秒，3 秒后强杀）；退出了返回 true。 */
export async function waitGone(pid: number | undefined, stillOwned = () => true): Promise<boolean> {
  if (!pid) return true
  const alive = () => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  for (let i = 0; i < 100 && alive(); i++) {
    if (i === 60 && stillOwned()) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // 已经没了
      }
    }
    await new Promise((r) => setTimeout(r, 50))
  }
  return !alive()
}

export function startTime(pid: number): string {
  try {
    return execFileSync('ps', ['-p', String(pid), '-o', 'lstart='], { encoding: 'utf8' }).trim()
  } catch {
    return ''
  }
}

/** 旧 ZCode 进程按进程组 SIGKILL：Bash 可能在自己建的进程组里，只杀 -pid 会漏掉。 */
export function signalZCode(pid: number, signal: 'SIGTERM' | 'SIGKILL'): void {
  const groups = new Set([pid])
  if (signal === 'SIGKILL') {
    try {
      const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,pgid='], { encoding: 'utf8' }).trim().split('\n')
      const children = new Map<number, Array<{ child: number; group: number }>>()
      for (const row of rows) {
        const [child, parent, group] = row.trim().split(/\s+/).map(Number)
        if (!child || !parent || !group) continue
        const list = children.get(parent) ?? []
        list.push({ child, group })
        children.set(parent, list)
      }
      const pending = [pid]
      for (const parent of pending) {
        for (const { child, group } of children.get(parent) ?? []) {
          pending.push(child)
          groups.add(group)
        }
      }
    } catch {
      // 主进程组仍可清掉。
    }
  }
  for (const group of groups) {
    try {
      process.kill(-group, signal)
    } catch {
      // 这一组已经退出。
    }
  }
}

// 取消只打断候选连接的等待。由 switchBrain 的 finally 关闭候选，旧大脑继续工作。
export async function waitConnection<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending
  let abort: () => void
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  })
  try {
    return await Promise.race([pending, cancelled])
  } finally {
    signal.removeEventListener('abort', abort!)
  }
}

export function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(msg)), ms)
    p.then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      (e) => {
        clearTimeout(t)
        reject(e)
      }
    )
  })
}
