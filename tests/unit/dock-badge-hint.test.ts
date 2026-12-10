import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NotifyBadgeSetting } from '../../src/shared/types'

// 用替身站在原生模块的位置：通知允许，系统的「标记应用图标」关着。
const mac = vi.hoisted(() => ({
  status: 2,
  badgeSetting: 1,
  request: vi.fn<(reply: (error: string | null) => void) => void>()
}))

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, existsSync: () => true, default: { ...fs, existsSync: () => true } }
})
vi.mock('node:module', () => ({
  createRequire: () => () => ({
    status: (reply: (status: number) => void) => reply(mac.status),
    badgeSetting: (reply: (setting: number) => void) => reply(mac.badgeSetting),
    request: (reply: (error: string | null) => void) => {
      mac.request(reply)
      reply(null)
    },
    setDockBadge: () => undefined
  })
}))
vi.mock('electron', () => ({
  app: { isPackaged: true },
  shell: { openExternal: vi.fn() },
  Notification: class {}
}))

import { SystemNotify } from '../../src/main/system-notify'
import { NotifyCards } from '../../src/renderer/settings/NotifyCards'
import { dockBadgeHint } from '../../src/shared/notify-badge'

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('process', Object.assign(Object.create(process), { resourcesPath: '/tmp/Crewdeck/Resources' }))
  mac.status = 2
  mac.badgeSetting = 1
})

describe('设置页的程序坞标记提示', () => {
  it('通知允许但「标记应用图标」关着时，设置页拿到提示；读不到标记就不提示也不报错', async () => {
    const notify = new SystemNotify(false)
    await expect(notify.notifyStatus()).resolves.toEqual({ permission: 'allowed', badgeSetting: 'off' })
    expect(dockBadgeHint('allowed', 'off')).toBe('系统设置里 Crewdeck 的『标记应用图标』关着，打开后才会显示数字')
    expect(dockBadgeHint('allowed', 'on')).toBeUndefined()

    mac.badgeSetting = 0 // UNAuthorizationSettingNotSupported
    await expect(notify.notifyStatus()).resolves.toEqual({ permission: 'allowed', badgeSetting: 'unknown' })
    expect(dockBadgeHint('allowed', 'unknown')).toBeUndefined()
  })

  it('设置页实际渲染出提示和按钮；标记开着时不出现', () => {
    const html = (badgeSetting: NotifyBadgeSetting) => renderToStaticMarkup(createElement(NotifyCards, {
      value: { 问了你: true, 做完了: true, 程序坞: true },
      permission: 'allowed',
      badgeSetting,
      busy: false,
      onChange: () => undefined,
      onOpenSettings: () => undefined
    }))
    expect(html('off')).toContain('系统设置里 Crewdeck 的『标记应用图标』关着，打开后才会显示数字')
    expect(html('off')).toContain('去系统设置打开')
    expect(html('on')).not.toContain('标记应用图标')
  })
})
