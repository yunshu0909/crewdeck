import type { Runtime } from '../shared/types'

/**
 * 问后台「现在什么情况」要等大脑接好才回，这期间后台推来的「在干活 / 空闲」更新。
 * 先问出去、后到的回答，干没干活按推来的算；不然停下以后又被旧回答盖回「在想」。
 */
export function latestStatus(ask: (id: string, now?: boolean) => Promise<Runtime>) {
  const seen = new Map<string, { n: number; 状态: Runtime['状态'] }>()
  return {
    pushed(id: string, 状态: Runtime['状态']): void {
      seen.set(id, { n: (seen.get(id)?.n ?? 0) + 1, 状态 })
    },
    async runtime(id: string, now?: boolean): Promise<Runtime> {
      const n = seen.get(id)?.n
      const r = await ask(id, now)
      const last = seen.get(id)
      // 要你确认的卡跟着回答一起来，以回答为准
      return last && last.n !== n && r.状态 !== '等你确认' ? { ...r, 状态: last.状态 } : r
    }
  }
}
