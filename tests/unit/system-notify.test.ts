import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Shown } from '../../src/main/notify'

const mac = vi.hoisted(() => ({
  status: 0,
  request: vi.fn<(reply: (error: string | null) => void) => void>(),
  shown: vi.fn(),
  badge: vi.fn(),
  openExternal: vi.fn()
}))

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, existsSync: () => true, default: { ...fs, existsSync: () => true } }
})
vi.mock('node:module', () => ({
  createRequire: () => () => {
    return {
      status: (reply: (status: number) => void) => reply(mac.status),
      request: mac.request,
      setDockBadge: mac.badge
    }
  }
}))
vi.mock('electron', () => ({
  app: { isPackaged: true },
  shell: { openExternal: mac.openExternal },
  Notification: class extends EventEmitter {
    static isSupported() { return true }
    constructor(private options: { title: string; body: string; silent: boolean }) { super() }
    show() {
      mac.shown(this.options)
      this.emit('show')
    }
    close() { this.emit('close') }
  }
}))

import { SystemNotify } from '../../src/main/system-notify'

const notice: Shown = { 员工: '甲', 种类: '等你定', 标题: '甲员工 · 等你定', 正文: '要什么颜色？', 静音: false }
const shouldDeliver = () => true
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('process', Object.assign(Object.create(process), { resourcesPath: '/tmp/Crewdeck/Resources' }))
  mac.status = 0
})

afterEach(() => vi.unstubAllGlobals())

describe('通知授权', () => {
  it.each([notice, { ...notice, 种类: '做完了' as const, 静音: true }])('未询问时，第一次真实通知触发授权并在允许后送达（$种类）', async (first) => {
    const notify = new SystemNotify(false)
    expect(await notify.permission()).toBe('unknown')
    expect(mac.request).not.toHaveBeenCalled()

    notify.show(first, 'employee', () => {}, shouldDeliver)
    await settle()
    expect(mac.request).toHaveBeenCalledTimes(1)
    expect(mac.shown).not.toHaveBeenCalled()

    mac.status = 2
    mac.request.mock.calls[0]![0](null)
    await settle()
    expect(mac.shown).toHaveBeenCalledWith(expect.objectContaining({
      title: first.标题, body: first.正文, silent: first.静音
    }))
  })

  it('自动与手动共用一次请求，等待期间按员工合并并略过正在看的消息', async () => {
    const notify = new SystemNotify(false)
    notify.show(notice, 'employee', () => {}, shouldDeliver)
    notify.show({ ...notice, 正文: '最新的问题' }, 'employee', () => {}, shouldDeliver)
    notify.show({ ...notice, 员工: '乙', 正文: '乙也有一个问题' }, 'other-employee', () => {}, shouldDeliver)
    let watching = false
    notify.show({ ...notice, 员工: '丙', 正文: '正在看的消息' }, 'watched-employee', () => {}, () => !watching)
    const manual = notify.action('request')
    await settle()
    expect(mac.request).toHaveBeenCalledTimes(1)
    expect(mac.shown).not.toHaveBeenCalled()

    watching = true
    mac.status = 2
    mac.request.mock.calls[0]![0](null)
    await expect(manual).resolves.toBe('allowed')
    await settle()
    expect(mac.shown).toHaveBeenCalledTimes(2)
    expect(mac.shown).toHaveBeenCalledWith(expect.objectContaining({ body: '最新的问题' }))
    expect(mac.shown).toHaveBeenCalledWith(expect.objectContaining({ body: '乙也有一个问题' }))
  })

  it('系统授权调用出错后，下一次真实通知可以再请求', async () => {
    const notify = new SystemNotify(false)
    const manual = notify.action('request')
    const error = expect(manual).rejects.toThrow('测试授权错误')
    await settle()
    mac.request.mock.calls[0]![0]('测试授权错误')
    await error

    notify.show(notice, 'employee', () => {}, shouldDeliver)
    await settle()
    expect(mac.request).toHaveBeenCalledTimes(2)
    mac.status = 2
    mac.request.mock.calls[1]![0](null)
    await settle()
    expect(mac.shown).toHaveBeenCalledTimes(1)
  })

  it('拒绝后系统保留决定，再次有事时不重问，系统设置允许后恢复发送', async () => {
    const notify = new SystemNotify(false)
    notify.show(notice, 'employee', () => {}, shouldDeliver)
    await settle()
    expect(mac.request).toHaveBeenCalledTimes(1)
    mac.status = 1
    mac.request.mock.calls[0]![0](null)
    await settle()

    notify.show(notice, 'employee', () => {}, shouldDeliver)
    await expect(notify.action('request')).resolves.toBe('denied')
    expect(mac.request).toHaveBeenCalledTimes(1)
    expect(mac.shown).not.toHaveBeenCalled()
    await notify.action('settings')
    expect(mac.openExternal).toHaveBeenCalledWith('x-apple.systempreferences:com.apple.Notifications-Settings.extension')

    mac.status = 2
    notify.show(notice, 'employee', () => {}, shouldDeliver)
    await settle()
    expect(mac.shown).toHaveBeenCalledTimes(1)
    expect(mac.request).toHaveBeenCalledTimes(1)
  })
})
