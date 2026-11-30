import type { BrainId } from '../../shared/types'

/** Codex 等真实接头完成退出回收复测后才开放。 */
export function tasksEnabled(brain: BrainId): boolean {
  return process.env.CREWDECK_TASKS === '1' && brain === 'claude'
}
