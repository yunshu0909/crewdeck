import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { app, Notification, shell } from 'electron'
import type { NotifyPermission } from '../shared/types'
import type { Shown } from './notify'

type PermissionBridge = {
  status(callback: (status: number) => void): void
  request(callback: (error: string | null) => void): void
  setDockBadge(count: number): void
}

export class SystemNotify {
  private bridge?: PermissionBridge
  private notes = new Map<string, { note?: Notification }>()
  private asking?: Promise<NotifyPermission>

  constructor(private test: boolean) {
    if (!test && app.isPackaged && process.platform === 'darwin') {
      const addon = path.join(process.resourcesPath, '..', 'Frameworks', 'CrewdeckNotifications.node')
      if (!existsSync(addon)) return // 打包时可能没有开发工具或 Node-API 头文件。
      try {
        this.bridge = createRequire(import.meta.url)(addon) as PermissionBridge
      } catch (error) {
        console.warn('[crewdeck] macOS 通知权限模块加载失败', (error as Error).message)
      }
    }
  }

  setDockBadge(count: number): void {
    this.bridge?.setDockBadge(count)
  }

  async permission(): Promise<NotifyPermission> {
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
