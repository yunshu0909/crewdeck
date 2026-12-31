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

interface Pending<R> {
  timer: NodeJS.Timeout
  resolve(reply: R): void
  reject(error: Error): void
}

/** 按需启动一个只读进程；进程出错或超时时结束在途请求，下一次查询可重新启动。 */
export class ChildReader<Q extends object, R extends { id: number }> {
  private child: UtilityProcess | undefined
  private id = 0
  private readonly pending = new Map<number, Pending<R>>()

  constructor(private readonly entry: string, private readonly serviceName: string, private readonly what: string) {}

  ask(query: Q): Promise<R> {
    return new Promise((resolve, reject) => {
      const child = this.child ?? this.start()
      const id = ++this.id
      const timer = setTimeout(() => {
        this.disconnect(child, new Error(`读取${this.what}超时`))
        child.kill()
      }, 60_000)
      timer.unref()
      this.pending.set(id, { timer, resolve, reject })
      try {
        child.postMessage({ ...query, id })
      } catch (error) {
        this.disconnect(child, error as Error)
        child.kill()
      }
    })
  }

  stop(why = 'Crewdeck 正在退出'): void {
    const child = this.child
    if (!child) return
    this.disconnect(child, new Error(why))
    child.kill()
  }

  private start(): UtilityProcess {
    const child = utilityProcess.fork(this.entry, [], { serviceName: this.serviceName })
    this.child = child
    child.on('message', (reply: R) => {
      if (this.child !== child) return
      const request = this.pending.get(reply.id)
      if (!request) return
      clearTimeout(request.timer)
      this.pending.delete(reply.id)
      request.resolve(reply)
    })
    child.on('exit', () => this.disconnect(child, new Error(`${this.what}读取进程已退出`)))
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

export class UsagePageReader extends ChildReader<Omit<PageRequest, 'id'>, PageReply> {
  constructor(entry: string) { super(entry, 'Crewdeck Usage Page', '用量') }

  read(query: 用量查询, roster?: 名册结果): Promise<PageReply> {
    return this.ask({ query, roster })
  }
}
