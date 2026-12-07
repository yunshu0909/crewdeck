import type { ChildProcess } from 'node:child_process'

// 额度查询起的官方程序（codex app-server、agy usage）登记在这里：拿到结果、到点超时、退出 Crewdeck 都要收干净。
// 先请它自己退（SIGTERM），300 毫秒还不走就强制收掉；退出应用时直接 SIGKILL，不把进程留在机器上。

const live = new Set<ChildProcess>()

/** 收整个进程组：Codex 的 npm 启动器会再派一个原生进程，只杀启动器收不干净。 */
function signal(p: ChildProcess, sig: NodeJS.Signals): void {
  try {
    if (p.pid && process.platform !== 'win32') {
      process.kill(-p.pid, sig)
      return
    }
  } catch {
    // 不是进程组长（或已经没了）：退回只杀它自己
  }
  try {
    p.kill(sig)
  } catch {
    // 已经没了
  }
}

export function trackQuotaChild(p: ChildProcess): void {
  live.add(p)
  p.once('exit', () => live.delete(p))
}

export function killQuotaChild(p: ChildProcess | undefined): void {
  if (!p) return
  try {
    p.stdin?.end()
  } catch {
    // 已经关了
  }
  signal(p, 'SIGTERM')
  const hard = setTimeout(() => signal(p, 'SIGKILL'), 300)
  hard.unref?.()
}

/** 退出 Crewdeck：还在查的直接强制收掉。 */
export function stopQuotaChildren(): void {
  for (const p of live) signal(p, 'SIGKILL')
  live.clear()
}
