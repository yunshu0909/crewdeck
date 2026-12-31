import { execFileSync, spawn, type ChildProcess } from 'node:child_process'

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
/** 原来的取消之外，再加一个最多等多久。 */
export const capped = (signal: AbortSignal, ms: number) => AbortSignal.any([signal, AbortSignal.timeout(ms)])

/** 换大脑时，旧的那家最多用这么久写交接，写不完由新的那家写（规-02）。 */
export const OLD_WRITER = { ms: 30000 }

/** 换大脑时，等新的那家开空会话、报模型列表最多这么久。 */
export const LIST_WAIT = { ms: 25000 }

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

/** 仅供独立进程组的日报会话。命令行启动器退出时也要收掉它拉起的实际程序。 */
export function killDraft(...pids: Array<number | undefined>) {
  for (const pid of pids) {
    if (!pid || pid <= 1) continue
    try { process.kill(-pid, 'SIGKILL') } catch { /* 进程组已退出 */ }
  }
}

// macOS 的整组探测看不到已退出但还没被 Node 回收的组长，两个条件都要等。
export async function draftGone(pid: number) {
  const gone = await Promise.all([pid, -pid].map(id => waitGone(id, () => false)))
  return gone.every(Boolean)
}

export function reapDraft(child: ChildProcess, signal?: AbortSignal) {
  const pid = child.pid
  if (!pid) return
  const stop = () => killDraft(pid)
  signal?.addEventListener('abort', stop, { once: true })
  child.once('exit', () => {
    signal?.removeEventListener('abort', stop)
    stop()
  })
}

/** 日报启动前查版本或读默认配置也可能经过启动器，跟正式起草一样独立成组。 */
export function draftProbe(program: string, args: string[], options: {
  env: NodeJS.ProcessEnv; timeout: number; maxBuffer: number; signal?: AbortSignal
}, done: (error: Error | null, output: string) => void): ChildProcess {
  const child = spawn(program, args, { detached: true, env: options.env, stdio: ['ignore', 'pipe', 'ignore'] })
  reapDraft(child, options.signal)
  const chunks: Buffer[] = []
  let bytes = 0
  const timer = setTimeout(() => killDraft(child.pid), options.timeout)
  child.stdout.on('data', (chunk: Buffer) => {
    bytes += chunk.length
    if (bytes > options.maxBuffer) killDraft(child.pid)
    else chunks.push(chunk)
  })
  child.on('error', () => { /* 起不来时 close 也会到，统一在那里收尾 */ })
  child.once('close', code => {
    clearTimeout(timer)
    if (code === 0 && bytes <= options.maxBuffer) done(null, Buffer.concat(chunks).toString())
    else done(new Error('日报准备失败'), '')
  })
  return child
}
