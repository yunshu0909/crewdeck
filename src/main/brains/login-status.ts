import type { BrainId } from '../../shared/types'

// 只复用接头、设置页已经查到的结果。打开资料不发起登录检查，也不读凭据。
const latest = new Map<BrainId, { at: number; offline: boolean }>()
export function noteLoginStatus(brain: BrainId, status?: string, at = Date.now()) {
  if (!status || status === '不知道' || status.startsWith('还没查')) return
  if ((latest.get(brain)?.at ?? 0) > at) return
  latest.set(brain, { at, offline: status === '没登录' || status === '未登录' })
}
export const loggedOut = (brain: BrainId) => latest.get(brain)?.offline === true
