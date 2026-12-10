import type { NotifyBadgeSetting, NotifyPermission } from './types'

/** 通知允许、系统「标记应用图标」关着时，程序坞不会显示数字；设置页把原因和入口一起给出。 */
export const DOCK_BADGE_HINT = '系统设置里 Crewdeck 的『标记应用图标』关着，打开后才会显示数字'

/**
 * 设置「通知」页程序坞卡片要不要加提示。
 * 只认「通知允许 + 明确读到标记关着」；权限没允许、读不到标记时保持原来的显示，不报错也不猜。
 */
export function dockBadgeHint(
  permission: NotifyPermission | undefined,
  badgeSetting: NotifyBadgeSetting | undefined
): string | undefined {
  return permission === 'allowed' && badgeSetting === 'off' ? DOCK_BADGE_HINT : undefined
}