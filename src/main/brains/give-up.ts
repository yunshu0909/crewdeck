import { SendRejected, type Brain } from './types'

/** 还没把话交给大脑、正在等它起来或接上会话：点停下时不等了。 */
export interface Waiting {
  brain?: Brain
  sessionId?: string
  giveUp?: (err: Error) => void
}

/** 你在它接上之前点了停下：这句一定没发出去。 */
export class Halted extends SendRejected {}

/** 等接头这一步；这期间点了停下就马上不等。接头自己晚到的结果不再有人用。 */
export function orStopped<T>(w: Waiting, step: Promise<T>): Promise<T> {
  let mine!: (err: Error) => void
  const stopped = new Promise<never>((_, reject) => { mine = reject })
  w.giveUp = mine
  return Promise.race([step, stopped]).finally(() => {
    if (w.giveUp === mine) w.giveUp = undefined
  })
}

/** 这会儿正等着就放手、关掉没接好的接头，返回 true；话已经交出去了返回 false，照旧叫大脑自己停。 */
export function stopWaiting(w: Waiting): boolean {
  if (!w.giveUp) return false
  const old = w.brain
  w.giveUp(new Halted('你停下了（还没发给大脑）'))
  w.brain = undefined // 先摘下来：它退出的动静不算「大脑退出了」
  w.sessionId = undefined
  old?.close()
  return true
}
