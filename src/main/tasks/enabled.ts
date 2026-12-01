import type { BrainId } from '../../shared/types'

/** beta：后台派活默认打开；CREWDECK_TASKS=0 关掉。 */
export function tasksOn(): boolean {
  return process.env.CREWDECK_TASKS !== '0'
}

/** 四家大脑都支持。 */
export function tasksEnabled(brain: BrainId): boolean {
  return tasksOn() && ['claude', 'codex', 'dsh', 'zcode'].includes(brain)
}
