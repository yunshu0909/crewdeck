import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { app, Notification, shell } from 'electron'
import type { NotifyBadgeSetting, NotifyPermission, NotifyStatus } from '../shared/types'
import type { Shown } from './notify'

type PermissionBridge = {
  status(callback: (status: number) => void): void
  badgeSetting(callback: (setting: number) => void): void
  request(callback: (error: string | null) => void): void
  setDockBadge(count: number): void
}

export class SystemNotify {
  private bridge?: PermissionBridge
  private notes = new Map<string, { note?: Notification }>()
  private asking?: Promise<NotifyPermission>
  private badgeCount = 0
  private badgeQuery = 0
  private appliedBadge?: number
  private badgeRequested = false
  private badgeAsk?: Promise<void>
  private badgeForce = false

  constructor(private test: boolean) {
    if (!test && app.isPackaged && process.platform === 'darwin') {
      const addon = path.join(process.resourcesPath, '..', 'Frameworks', 'CrewdeckNotifications.node')
      if (!existsSync(addon)) return // 打包时可能没有开发工具或 Node-API 头文件。
      try {
        this.bridge = createRequire(import.meta.url)(addon) as PermissionBridge
      } catch (error) {
        console.warn('[crewdeck] macOS 通知权限模块加载失败', (error as Error).message)
      }
      // 在系统设置里开关通知不会叫醒 Crewdeck：后台定期问一次，角标自己跟上，不用切回窗口。
      if (this.bridge) {
        const timer = setInterval(() => { void this.permission() }, 5000)
        timer.unref()
        // 旧版只申请过横幅和声音：通知允许后补申请一次角标；启动时还没允许的，后台看到允许后再补。
        void this.ensureBadgeAuthorization()
      }
    }
  }

  /** 同一次运行只补申请一次，之后后台每 5 秒的查询不会再反复叫系统。 */
  private async ensureBadgeAuthorization(state?: NotifyPermission): Promise<void> {
    const bridge = this.bridge
    if (!bridge) return
    if (this.badgeAsk) return this.badgeAsk
    if (this.badgeRequested) return
    if ((state ?? await this.readPermission()) !== 'allowed') return
    // 等权限结果这段时间里，别的查询可能已经申请过：再看一眼，别在同一次运行里申请两次。
    if (this.badgeAsk) return this.badgeAsk
    if (this.badgeRequested) return
    this.badgeRequested = true
    this.badgeAsk = (async () => {
      try {
        await new Promise<void>((resolve, reject) => bridge.request((error) => error ? reject(new Error(error)) : resolve()))
      } catch (error) {
        console.warn('[crewdeck] 补申请程序坞角标权限失败', (error as Error).message)
        return
      }
      await this.refreshBadge(true)
    })()
    return this.badgeAsk
  }

  setDockBadge(count: number): void {
    this.badgeCount = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0
    void this.refreshBadge()
  }

  async permission(): Promise<NotifyPermission> {
    const state = await this.refreshBadge()
    if (state === 'allowed') void this.ensureBadgeAuthorization(state)
    return state
  }

  /** 设置页要的权限和「标记应用图标」开关，一次读回来；补申请正在跑时等它结束再读。 */
  async notifyStatus(): Promise<NotifyStatus> {
    const permission = await this.permission()
    if (permission === 'allowed') await this.ensureBadgeAuthorization(permission)
    return { permission, badgeSetting: await this.readBadgeSetting(permission) }
  }

  /** 每次查询在发起时定序：只有最新一次查询的结果能写角标，重叠的旧结果丢掉。 */
  private async refreshBadge(force = false): Promise<NotifyPermission> {
    if (force) this.badgeForce = true // 被后面的查询顶掉时，留给下一次真正写角标的查询
    const query = ++this.badgeQuery
    const state = await this.readPermission()
    if (query === this.badgeQuery && this.applyBadge(state, this.badgeForce)) this.badgeForce = false
    return state
  }

  /** 角标跟通知权限走：允许时显示数字，没允许或还没申请时清掉。补申请结束后强制重写一次。 */
  private applyBadge(state: NotifyPermission, force = false): boolean {
    if (!this.bridge) return false
    const value = state === 'allowed' ? this.badgeCount : 0
    if (!force && value === this.appliedBadge) return false
    this.appliedBadge = value
    this.bridge.setDockBadge(value)
    return true
  }

  /** 读系统「标记应用图标」：2 是开、1 是关，别的值或读失败都当读不到，照原来显示。 */
  private async readBadgeSetting(permission: NotifyPermission): Promise<NotifyBadgeSetting> {
    if (permission !== 'allowed') return 'unknown'
    if (this.test) return process.env.CREWDECK_TEST_BADGE_SETTING === 'off' ? 'off' : 'on'
    const bridge = this.bridge
    if (!bridge || typeof bridge.badgeSetting !== 'function') return 'unknown'
    try {
      const setting = await new Promise<number>((resolve) => bridge.badgeSetting(resolve))
      if (setting === 2) return 'on' // UNAuthorizationSettingEnabled
      if (setting === 1) return 'off' // UNAuthorizationSettingDisabled
      return 'unknown'
    } catch (error) {
      console.warn('[crewdeck] 读取程序坞标记开关失败', (error as Error).message)
      return 'unknown'
    }
  }

  private async readPermission(): Promise<NotifyPermission> {
    if (this.test) return 'allowed'
    if (!this.bridge) return 'unavailable'
    const native = await new Promise<number>((resolve) => this.bridge!.status(resolve))
    if (native === 0) return 'unknown' // UNAuthorizationStatusNotDetermined
    if (native === 2 || native === 3 || native === 4) return 'allowed'
    return 'denied'
  }

  private async requestIfUnknown(): Promise<NotifyPermission> {
    try {
      const state = await this.permission()
      const bridge = this.bridge
      if (state !== 'unknown' || !bridge) return state
      this.badgeRequested = true // 这次申请已经带上角标，后台不用再补
      await new Promise<void>((resolve, reject) => bridge.request((error) => error ? reject(new Error(error)) : resolve()))
      return await this.permission()
    } finally {
      this.asking = undefined
    }
  }

  async action(action: unknown): Promise<NotifyPermission> {
    if (action === 'request') return (this.asking ??= this.requestIfUnknown())
    const state = await this.permission()
    if (state === 'unavailable') return state
    if (action === 'settings' && !this.test) await shell.openExternal('x-apple.systempreferences:com.apple.Notifications-Settings.extension')
    if (action === 'test' && state === 'allowed' && !this.test) {
      await this.deliver(undefined, 'Crewdeck', '你收到 Crewdeck 的测试通知了', true)
    }
    return state
  }

  show(n: Shown, identity: string | undefined, click: () => void, shouldDeliver: () => boolean): void {
    if (!this.bridge) return
    const id = createHash('sha256').update(JSON.stringify([n.员工, identity])).digest('hex')
    void this.deliver(id, n.标题, n.正文, n.静音, click, shouldDeliver).catch((error: Error) => {
      console.error('[crewdeck] macOS 通知发送失败', error.message)
    })
  }

  private async deliver(id: string | undefined, title: string, body: string, silent: boolean, click?: () => void, shouldDeliver?: () => boolean): Promise<void> {
    // 授权查询还没回来时，同一员工可能又发了消息。最新一条接过上一条横幅的引用。
    const previous = id === undefined ? undefined : this.notes.get(id)
    const current: { note?: Notification } = { note: previous?.note }
    if (id !== undefined) this.notes.set(id, current)
    const forget = () => {
      if (id !== undefined && this.notes.get(id) === current) this.notes.delete(id)
    }
    try {
      const permission = id === undefined
        ? await this.permission()
        : await (this.asking ??= this.requestIfUnknown())
      if (permission !== 'allowed' || (id !== undefined && this.notes.get(id) !== current) || shouldDeliver?.() === false) {
        forget()
        return
      }
      if (!Notification.isSupported()) throw new Error('macOS 通知服务不可用')
      current.note?.close()
      const note = new Notification({ id, title, body, silent })
      current.note = note
      const shown = new Promise<void>((resolve, reject) => {
        note.once('show', () => resolve())
        note.once('close', () => {
          forget()
          resolve()
        })
        note.once('failed', (_event, reason) => reject(new Error(reason)))
      })
      note.on('click', () => {
        forget()
        click?.()
      })
      note.show()
      await shown
    } catch (error) {
      forget()
      throw error
    }
  }
}
