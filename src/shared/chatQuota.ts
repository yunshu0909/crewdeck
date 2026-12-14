import { 刷新文案, type 额度卡 } from './quota'

export interface ChatQuota {
  level: 'low' | 'out'
  reset?: number
}

/** 同时受几个窗口限制时，要等用完的窗口全恢复。未知的刷新时间不猜。 */
export function chatQuota(card: 额度卡 | undefined, now: number): ChatQuota | undefined {
  if (card?.状态 !== '有数') return
  const current = card.窗口.filter(w => Number.isFinite(w.剩) && (w.刷新于 === undefined || w.刷新于 > now))
  const empty = current.filter(w => w.剩 <= 0)
  if (empty.length) {
    const reset = Math.max(...empty.map(w => w.刷新于 ?? NaN))
    return { level: 'out', reset: Number.isFinite(new Date(reset).getTime()) ? reset : undefined }
  }
  if (current.some(w => w.剩 < 15)) return { level: 'low' }
}

export function resetSuffix(reset: number | undefined, now: number) {
  if (!reset || !Number.isFinite(new Date(reset).getTime()) || !Number.isFinite(now)) return ''
  return ' · ' + 刷新文案(reset, now).replace(/^今天 /, '').replace(/ 周. /, ' ') + ' 刷新'
}
