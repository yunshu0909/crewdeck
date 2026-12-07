// 第三方接入 · 每次发送前的核对。
// 员工选的 `供应商/模型` 只是 Crewdeck 的标识；发给 CLI 的是该家的原生模型名。
// 待测、失败、Key 换过、模型删过、读坏了，都要保留可解释的阻塞状态，不删选择、不偷偷用官方默认继续发。

import type { ProviderStore } from './store'
import { isProviderId, type ProviderId } from './presets'

export interface Pick {
  providerId: ProviderId
  modelName: string
}

export class PickBlocked extends Error {
  readonly code = 'provider_blocked'
}

/** 目标模型要换一家（官方↔第三方、A↔B）：这组进程得停掉重开干净会话。 */
export class ProviderSwitch extends Error {
  readonly code = 'provider_switch'
}

/** 把设置里的模型值解析成第三方项；官方简称返回 undefined。 */
export function parsePick(model: unknown): Pick | undefined {
  if (typeof model !== 'string') return undefined
  const cut = model.indexOf('/')
  if (cut <= 0 || cut === model.length - 1) return undefined
  const providerId = model.slice(0, cut)
  const modelName = model.slice(cut + 1)
  if (!isProviderId(providerId) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(modelName)) return undefined
  return { providerId, modelName }
}

/** 这个第三方项现在能不能用；不能用就给一句能直接展示的原因。 */
export function checkPick(store: ProviderStore, pick: Pick): { ok: true } | { ok: false; reason: string } {
  const state = store.keyState(pick.providerId)
  if (!state.keyReadable) return { ok: false, reason: '这家的 Key 读不出，先停住' }
  const view = store.providerView(pick.providerId)
  const model = view.models.find((m) => m.name === pick.modelName)
  if (!model) return { ok: false, reason: '这个模型已经不在这家的列表里，先停住' }
  if (store.usable(pick.providerId, pick.modelName)) return { ok: true }
  const last = view.lastResults[model.id]
  if (last && !last.ok && last.reason === 'balance') return { ok: false, reason: '余额不足，充值后重试' }
  if (last && !last.ok && last.reason === 'key') return { ok: false, reason: 'Key 无效，换一把再试' }
  if (last && !last.ok && last.reason === 'model') return { ok: false, reason: '这家没有这个模型' }
  return { ok: false, reason: '这个模型在重测，先停住' }
}
