import { utilityProcess, type UtilityProcess } from 'electron'
import type { 名册结果, 用量查询, 用量页 } from '../../shared/usage'

export interface PageRequest {
  id: number
  query: 用量查询
  roster?: 名册结果
}

export type PageReply =
  | { id: number; page: 用量页; version: string }
  | { id: number; error: string }

interface PendingPage {
  timer: NodeJS.Timeout
  resolve(reply: PageReply): void
  reject(error: Error): void
}

/** 按需启动一个用量页进程；进程出错或超时时结束在途请求，下一次查询可重新启动。 */
export class UsagePageReader {
  private child: UtilityProcess | undefined
  private id = 0
  private readonly pending = new Map<number, PendingPage>()

  constructor(private readonly entry: string) {}

  read(query: 用量查询, roster?: 名册结果): Promise<PageReply> {
    return new Promise((resolve, reject) => {
      const child = this.child ?? this.start()
      const id = ++this.id
      const timer = setTimeout(() => {
        this.disconnect(child, new Error('读取用量超时'))
        child.kill()
      }, 60_000)
      timer.unref()
      this.pending.set(id, { timer, resolve, reject })
      try {
        child.postMessage({ id, query, roster } satisfies PageRequest)
      } catch (error) {
        this.disconnect(child, error as Error)
        child.kill()
      }
    })
  }

  stop(): void {
    const child = this.child
    if (!child) return
    this.disconnect(child, new Error('Crewdeck 正在退出'))
    child.kill()
  }

  private start(): UtilityProcess {
    const child = utilityProcess.fork(this.entry, [], { serviceName: 'Crewdeck Usage Page' })
    this.child = child
    child.on('message', (reply: PageReply) => {
      if (this.child !== child) return
      const request = this.pending.get(reply.id)
      if (!request) return
      clearTimeout(request.timer)
      this.pending.delete(reply.id)
      request.resolve(reply)
    })
    child.on('exit', () => this.disconnect(child, new Error('用量读取进程已退出')))
    return child
  }

  private disconnect(child: UtilityProcess, error: Error): void {
    if (this.child !== child) return
    this.child = undefined
    for (const request of this.pending.values()) {
      clearTimeout(request.timer)
      request.reject(error)
    }
    this.pending.clear()
  }
}
