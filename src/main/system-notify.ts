import { createHash } from 'node:crypto'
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
      try {
        this.bridge = createRequire(import.meta.url)(path.join(process.resourcesPath, '..', 'Frameworks', 'CrewdeckNotifications.node')) as PermissionBridge
      } catch (error) {
        console.error('[crewdeck] macOS 通知权限模块加载失败', (error as Error).message)
      }
    }
  }

  setDockBadge(count: number): void {
    if (this.test) return
    if (this.bridge) this.bridge.setDockBadge(count)
    else app.dock?.setBadge(count > 0 ? String(count) : '')
  }

  async permission(): Promise<NotifyPermission> {
    if (this.test) return 'allowed'
    if (!this.bridge) throw new Error('请在打包的 Crewdeck 中检查系统通知权限')
    const native = await new Promise<number>((resolve) => this.bridge!.status(resolve))
    if (native === 0) return 'unknown' // UNAuthorizationStatusNotDetermined
    if (native === 2 || native === 3 || native === 4) return 'allowed'
    return 'denied'
  }

  private async request(): Promise<NotifyPermission> {
    if (!this.bridge) return this.permission()
    try {
      await new Promise<void>((resolve, reject) => this.bridge!.request((error) => error ? reject(new Error(error)) : resolve()))
      return await this.permission()
    } finally {
      this.asking = undefined
    }
  }

  async action(action: unknown): Promise<NotifyPermission> {
    const state = await this.permission()
    if (action === 'request' && state === 'unknown') return (this.asking ??= this.request())
    if (action === 'settings' && !this.test) await shell.openExternal('x-apple.systempreferences:com.apple.Notifications-Settings.extension')
    if (action === 'test' && state === 'allowed' && !this.test) {
      await this.deliver(undefined, 'Crewdeck', '你收到 Crewdeck 的测试通知了', true)
    }
    return state
  }

  show(n: Shown, identity: string | undefined, click: () => void): void {
    if (this.test) return
    const id = createHash('sha256').update(JSON.stringify([n.员工, identity])).digest('hex')
    void this.deliver(id, n.标题, n.正文, n.静音, click).catch((error: Error) => {
      console.error('[crewdeck] macOS 通知发送失败', error.message)
    })
  }

  private async deliver(id: string | undefined, title: string, body: string, silent: boolean, click?: () => void): Promise<void> {
    // 授权查询还没回来时，同一员工可能又发了消息。最新一条接过上一条横幅的引用。
    const previous = id === undefined ? undefined : this.notes.get(id)
    const current: { note?: Notification } = { note: previous?.note }
    if (id !== undefined) this.notes.set(id, current)
    const forget = () => {
      if (id !== undefined && this.notes.get(id) === current) this.notes.delete(id)
    }
    try {
      if (await this.permission() !== 'allowed' || (id !== undefined && this.notes.get(id) !== current)) {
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
