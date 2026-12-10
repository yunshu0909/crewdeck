import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// 用替身站在原生模块的位置：记下什么时候把数字交给系统角标、交了多少。
const mac = vi.hoisted(() => ({
  status: 0,
  badgeSetting: 2, // UNAuthorizationSettingEnabled
  deferred: null as null | Array<(status: number) => void>,
  deferRequest: false,
  deferredRequest: null as null | ((error: string | null) => void),
  request: vi.fn<(reply: (error: string | null) => void) => void>(),
  badge: vi.fn()
}))

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, existsSync: () => true, default: { ...fs, existsSync: () => true } }
})
vi.mock('node:module', () => ({
  createRequire: () => () => ({
    status: (reply: (status: number) => void) => {
      if (mac.deferred) mac.deferred.push(reply)
      else reply(mac.status)
    },
    badgeSetting: (reply: (setting: number) => void) => reply(mac.badgeSetting),
    request: (reply: (error: string | null) => void) => {
      mac.request(reply)
      if (mac.deferRequest) mac.deferredRequest = reply
      else reply(null)
    },
    setDockBadge: mac.badge
  })
}))
vi.mock('electron', () => ({
  app: { isPackaged: true },
  shell: { openExternal: vi.fn() },
  Notification: class {}
}))

import { SystemNotify } from '../../src/main/system-notify'

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('process', Object.assign(Object.create(process), { resourcesPath: '/tmp/Crewdeck/Resources' }))
  mac.status = 2 // UNAuthorizationStatusAuthorized
  mac.badgeSetting = 2 // UNAuthorizationSettingEnabled
  mac.deferred = null
  mac.deferRequest = false
  mac.deferredRequest = null
})

afterEach(() => vi.unstubAllGlobals())

describe('程序坞数字用系统角标', () => {
  it('有通知权限时把数字交给系统角标', async () => {
    const notify = new SystemNotify(false)
    notify.setDockBadge(3)
    await settle()
    expect(mac.badge).toHaveBeenLastCalledWith(3)
  })

  it('没有通知权限时不显示数字', async () => {
    mac.status = 1 // UNAuthorizationStatusDenied
    const notify = new SystemNotify(false)
    notify.setDockBadge(2)
    await settle()
    expect(mac.badge).toHaveBeenLastCalledWith(0)
  })

  it('还没申请通知权限时也不显示数字', async () => {
    mac.status = 0 // UNAuthorizationStatusNotDetermined
    const notify = new SystemNotify(false)
    notify.setDockBadge(2)
    await settle()
    expect(mac.badge).toHaveBeenLastCalledWith(0)
  })

  it('计数归零清空角标', async () => {
    const notify = new SystemNotify(false)
    notify.setDockBadge(4)
    await settle()
    expect(mac.badge).toHaveBeenLastCalledWith(4)
    notify.setDockBadge(0)
    await settle()
    expect(mac.badge).toHaveBeenLastCalledWith(0)
  })

  it('权限在系统设置里改了，回到前面刷新后角标跟着消失和出现', async () => {
    const notify = new SystemNotify(false)
    notify.setDockBadge(2)
    await settle()
    expect(mac.badge).toHaveBeenLastCalledWith(2)

    mac.status = 1
    await expect(notify.permission()).resolves.toBe('denied')
    expect(mac.badge).toHaveBeenLastCalledWith(0)

    mac.status = 2
    await expect(notify.permission()).resolves.toBe('allowed')
    expect(mac.badge).toHaveBeenLastCalledWith(2)
  })

  it('窗口不在前面时，后台也定期跟上权限变化', async () => {
    vi.useFakeTimers()
    try {
      mac.status = 1
      const notify = new SystemNotify(false)
      notify.setDockBadge(2)
      await vi.advanceTimersByTimeAsync(0)
      expect(mac.badge).toHaveBeenLastCalledWith(0)

      mac.status = 2
      await vi.advanceTimersByTimeAsync(5000)
      expect(mac.badge).toHaveBeenLastCalledWith(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('权限查询重叠时，只让最新一次查询写角标', async () => {
    const notify = new SystemNotify(false)
    notify.setDockBadge(2)
    await settle()
    expect(mac.badge).toHaveBeenLastCalledWith(2)
    const calls = mac.badge.mock.calls.length

    const replies: Array<(status: number) => void> = []
    mac.deferred = replies
    const older = notify.permission()
    const newer = notify.permission()
    mac.deferred = null
    replies[1]!(2)
    await settle()
    replies[0]!(1)
    await settle()
    await Promise.all([older, newer])
    expect(mac.badge).toHaveBeenLastCalledWith(2)
    expect(mac.badge).toHaveBeenCalledTimes(calls)
  })

  it('已经允许通知时，启动补申请一次角标权限', async () => {
    mac.status = 2
    new SystemNotify(false)
    await settle()
    expect(mac.request).toHaveBeenCalledTimes(1)
  })

  it('还没申请或已经拒绝时，启动不补申请', async () => {
    mac.status = 0
    new SystemNotify(false)
    await settle()
    expect(mac.request).not.toHaveBeenCalled()

    mac.status = 1
    new SystemNotify(false)
    await settle()
    expect(mac.request).not.toHaveBeenCalled()
  })

  it('后台看到权限从没允许变成允许时，补申请一次角标，之后不再补', async () => {
    vi.useFakeTimers()
    try {
      mac.status = 1
      const notify = new SystemNotify(false)
      notify.setDockBadge(2)
      await vi.advanceTimersByTimeAsync(0)
      expect(mac.request).not.toHaveBeenCalled()

      mac.status = 2
      await vi.advanceTimersByTimeAsync(5000)
      expect(mac.request).toHaveBeenCalledTimes(1)
      expect(mac.badge).toHaveBeenLastCalledWith(2)

      await vi.advanceTimersByTimeAsync(10000)
      expect(mac.request).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('补申请结束后，数字没变也重新写一次角标', async () => {
    mac.status = 2
    mac.deferRequest = true
    const notify = new SystemNotify(false)
    notify.setDockBadge(2)
    await settle()
    expect(mac.badge).toHaveBeenLastCalledWith(2)
    expect(mac.deferredRequest).toBeTypeOf('function')
    const calls = mac.badge.mock.calls.length

    mac.deferredRequest!(null)
    await settle()
    await settle()
    expect(mac.badge).toHaveBeenCalledTimes(calls + 1)
    expect(mac.badge).toHaveBeenLastCalledWith(2)
  })

  it('启动和设置页同时查询权限时，只补申请一次', async () => {
    mac.status = 2
    const replies: Array<(status: number) => void> = []
    mac.deferred = replies
    const notify = new SystemNotify(false)
    const status = notify.notifyStatus()
    expect(replies).toHaveLength(2)

    // 后发的设置页查询先返回：它先看到「允许」并补申请；启动那次晚回来不能再申请一遍。
    replies[1]!(2)
    mac.deferred = null
    await settle()
    replies[0]!(2)
    await settle()
    await expect(status).resolves.toEqual({ permission: 'allowed', badgeSetting: 'on' })
    expect(mac.request).toHaveBeenCalledTimes(1)
  })

  it('补申请后的强制重写被别的查询顶掉时，交给下一次查询写', async () => {
    mac.status = 2
    mac.deferRequest = true
    const notify = new SystemNotify(false)
    notify.setDockBadge(2)
    await settle()
    expect(mac.badge).toHaveBeenLastCalledWith(2)
    const before = mac.badge.mock.calls.length

    const replies: Array<(status: number) => void> = []
    mac.deferred = replies
    mac.deferredRequest!(null)
    await settle()
    expect(replies).toHaveLength(1) // 补申请结束后的强制重写正在读权限

    const later = notify.permission()
    expect(replies).toHaveLength(2)
    replies[1]!(2)
    await settle()
    expect(mac.badge).toHaveBeenCalledTimes(before + 1)
    expect(mac.badge).toHaveBeenLastCalledWith(2)

    mac.deferred = null
    replies[0]!(2)
    await settle()
    await expect(later).resolves.toBe('allowed')
    expect(mac.badge).toHaveBeenCalledTimes(before + 1)
  })
})
