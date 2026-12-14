import { Menu, Tray, nativeImage } from 'electron'
import iconPath from '../../assets/crewdeck-icon.png?asset'

// Windows / Linux 没有程序坞：关窗口只是藏起来，得靠托盘图标找回窗口、真正退出。
// macOS 有程序坞和 ⌘Q，不放托盘。
let tray: Tray | undefined

export function createTray(actions: { show: () => void; quit: () => void }): Tray {
  if (tray && !tray.isDestroyed()) return tray
  const icon = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16, quality: 'best' })
  tray = new Tray(icon)
  tray.setToolTip('Crewdeck')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '显示 Crewdeck', click: actions.show },
    { type: 'separator' },
    { label: '退出 Crewdeck', click: actions.quit }
  ]))
  // 单击图标直接把窗口叫回来（右键出菜单）
  tray.on('click', actions.show)
  return tray
}
