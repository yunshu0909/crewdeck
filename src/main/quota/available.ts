import { noteLoginStatus } from '../brains/login-status'
import { 数都还新, type 额度卡, type 额度脑 } from '../../shared/quota'
import type { ProviderId } from '../provider/presets'
import { readQuotaFile, writeQuotaFile } from './store'

// 额度在各个对话间共用。只留最近一次确认还有余量的时刻，下一张用完的卡覆盖旧数、
// 或应用重开后，仍能区分两次用完。查不到额度时，成功完成一轮也是可用的证据。
type Source = 额度脑 | ProviderId
const file = (source: Source) => `可用-${source}.json`

export function lastAvailable(source: Source): number {
  const value = readQuotaFile<number>(file(source))
  return typeof value === 'number' && value > 0 && value <= Date.now() ? value : 0
}

export function noteAvailable(source: Source, at: number): void {
  // 先发出的查询可能晚于成功的对话返回，不能把已经确认的时刻往回拨。
  if (at > lastAvailable(source)) writeQuotaFile(file(source), at)
}

export function noteAvailableCard(brain: 额度脑, card: 额度卡, started: number): void {
  if (card.状态 === '没登录' || card.状态 === '有数') noteLoginStatus(brain, card.状态, started)
  // 只认新取到的数。用起查时间比较，免得报错前发出的查询迟到，反把这次报错清掉。
  if (card.状态 === '有数' && 数都还新(card, card.时刻) && card.窗口.length &&
      card.窗口.every(w => Number.isFinite(w.剩) && w.剩 > 0)) {
    noteAvailable(brain, started)
  }
}
