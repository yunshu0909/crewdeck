// 从 assets/crewdeck-icon.svg 出 1024 × 1024 的 assets/crewdeck-icon.png（透明底）。打包时再缩成各个尺寸。
// 用法（在代码仓根目录）：npx electron scripts/make-icon.mjs
import fs from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow } from 'electron'

const svg = fs.readFileSync(path.resolve('assets/crewdeck-icon.svg'), 'utf8')
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 1024, height: 1024, show: false, transparent: true, frame: false, useContentSize: true, webPreferences: { offscreen: true } })
  await w.loadURL(`data:text/html,<html><body style="margin:0;background:transparent">${encodeURIComponent(svg)}</body></html>`)
  await new Promise((r) => setTimeout(r, 300))
  const img = await w.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 })
  const png = img.resize({ width: 1024, height: 1024 }).toPNG()
  fs.writeFileSync(path.resolve('assets/crewdeck-icon.png'), png)
  console.log(`出好了：${img.getSize().width}×${img.getSize().height}`)
  app.quit()
})
