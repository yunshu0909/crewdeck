import type { CommandProgress, TrayStatus } from './types'

/** 「42 分钟」「1 小时 5 分」；没开工的排着写「—」。 */
export function took(start: string | undefined, end: string | undefined, now: number): string {
  if (!start) return '—'
  const from = new Date(start).getTime()
  if (Number.isNaN(from)) return '—'
  const to = end ? new Date(end).getTime() : now
  const s = Math.max(0, Math.round((to - from) / 1000))
  if (s < 60) return `${s} 秒`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} 分钟`
  return `${Math.floor(m / 60)} 小时 ${m % 60} 分`
}


/** 托盘、卡片和递话用同一份结果。 */
export function commandResult(status: TrayStatus, info: CommandProgress, time: string): string {
  switch (status) {
    case '跑完': return '通过'
    case '没过': return info.没过 ? `${info.没过} 项没过` : `退出码 ${info.退出码}`
    case '没跑起来': return info.原因 ?? '开不了命令'
    case '被打断':
    case '停掉': return info.总数 ? `跑到 ${info.已过} / ${info.总数} 项` : `跑了 ${time}`
    default: return info.总数 ? `${info.已过} / ${info.总数} 项` : ''
  }
}
