// Claude Code 的安全检查把整段对话换成别的模型时，它会发一条 model_refusal_fallback。

export interface ModelSwap { 从: string; 到: string }

/** 去掉「[1m]」这类后缀，两边报法不同也比得上。 */
export const plainModel = (model: string) => model.replace(/\[[^\]]*\]$/, '')

/** 这条通知说的是从哪个换到哪个。只有小帮手那一次被换（local）、或者换回原来的（revert），这段对话都不算被换。 */
export function readSwap(m: Record<string, unknown>): ModelSwap | undefined {
  if (m.subtype !== 'model_refusal_fallback' || m.scope === 'local' || m.direction === 'revert' || m.parent_tool_use_id) return undefined
  if (typeof m.original_model !== 'string' || typeof m.fallback_model !== 'string') return undefined
  const 从 = plainModel(m.original_model), 到 = plainModel(m.fallback_model)
  return 从 && 到 && 从 !== 到 ? { 从, 到 } : undefined
}
