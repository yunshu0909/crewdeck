import { useEffect, useState } from 'react'
import { chatQuota, type ChatQuota } from '../../shared/chatQuota'
import type { BrainId } from '../../shared/types'

/** 复用额度页的查询和主进程缓存。只在打开面板时查其他家，切换员工后不接收旧结果。 */
export function useChatQuota(now: BrainId | undefined, open: boolean, idle: boolean, employee?: string) {
  const [levels, setLevels] = useState<Partial<Record<BrainId, ChatQuota>>>({})
  useEffect(() => {
    let generation = 0
    const expiry = new Map<BrainId, number>()
    const clear = (brain: BrainId) => {
      window.clearTimeout(expiry.get(brain))
      setLevels(old => ({ ...old, [brain]: undefined }))
    }
    const query = () => {
      const seq = ++generation
      for (const brain of ['claude', 'codex', 'agy'] as const) {
        if (!open && brain !== now) continue
        void window.crewdeck.quota(brain).then(card => {
          if (seq !== generation) return
          const at = Date.now()
          const level = chatQuota(card, at)
          window.clearTimeout(expiry.get(brain))
          setLevels(old => ({ ...old, [brain]: level }))
          if (card.状态 !== '有数') return
          // 到点先撤掉旧点，不等下一次查询返回。
          const next = Math.min(...card.窗口.map(w => w.刷新于 ?? Infinity).filter(t => t > at))
          if (next - at <= 60_000) {
            expiry.set(brain, window.setTimeout(() => {
              setLevels(old => ({ ...old, [brain]: chatQuota(card, next) }))
            }, next - at))
          }
          if (employee && idle && brain === now) {
            // 记录写不进去也保留胶囊的色点，下次刷新再试。
            void window.crewdeck.noteQuota(employee, brain).catch(() => undefined)
          }
        }, () => {
          if (seq === generation) clear(brain)
        })
      }
    }
    query()
    const timer = window.setInterval(query, 60_000)
    window.addEventListener('focus', query)
    const stop = window.crewdeck.onQuotaInvalid(clear)
    return () => {
      generation++
      stop()
      window.clearInterval(timer)
      for (const id of expiry.values()) window.clearTimeout(id)
      window.removeEventListener('focus', query)
    }
  }, [now, open, idle, employee])
  return levels
}
