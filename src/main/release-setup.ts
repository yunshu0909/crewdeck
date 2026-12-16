import fs from 'node:fs'
import type { Readable } from 'node:stream'
import { app, net, type BrowserWindow } from 'electron'
import { createMacInstaller } from './mac-app-update'
import type { ReleaseTransport } from './release-download'
import { createAutoUpdate, createReleaseCheck, releaseCheckInterval, type ReleaseRequest } from './release-update'

// 自动更新接线（#95、#115）：查新版、下载都走 Electron 网络（和浏览器一样读 Mac 系统代理），
// 启动查一次、开着每 2 小时查、睡醒 / 打开关于 / 点检查更新时当场查（睡醒和关于由 index.ts 调 check）。

/** net.request with manual redirects: every hop is checked by the caller before connecting. */
export const netTransport: ReleaseTransport = (url, { signal, redirect }) => new Promise((resolve, reject) => {
  const request = net.request({ url, redirect: 'manual', credentials: 'omit', cache: 'no-store' })
  const fail = (error: Error) => {
    signal.removeEventListener('abort', stop)
    reject(error)
  }
  const stop = () => {
    request.abort()
    fail(new Error('新版下载已中止'))
  }
  if (signal.aborted) return stop()
  signal.addEventListener('abort', stop, { once: true })
  request.on('redirect', (_status, _method, next) => {
    const refused = redirect(next)
    if (!refused) return request.followRedirect()
    request.abort()
    fail(refused)
  })
  request.on('response', (response) => {
    signal.removeEventListener('abort', stop)
    // Electron's IncomingMessage is a Node Readable at runtime; the typings only list its events.
    const body = response as unknown as Readable
    // Destroying the body alone leaves net.request receiving; abort the request too.
    signal.addEventListener('abort', () => {
      request.abort()
      body.destroy()
    }, { once: true })
    resolve({ status: response.statusCode, body })
  })
  request.on('error', fail)
  request.end()
})

/** Test mode never reaches GitHub unless a test routes Electron net through its own proxy ("net"). */
function testRequest(): ReleaseRequest {
  return async (url, init) => {
    let fixture = process.env.CREWDECK_TEST_RELEASE
    if (fixture === 'net') return net.fetch(url, init)
    if (fixture?.startsWith('file:')) {
      const file = fixture.slice(5)
      fs.appendFileSync(file + '.calls', 'check\n')
      fixture = fs.readFileSync(file, 'utf8').trim()
    }
    if (!fixture || /^\d{3}$/.test(fixture)) return new Response(null, { status: Number(fixture || 404) })
    if (fixture === 'offline') throw new Error('测试网络不可用')
    return new Response(fixture)
  }
}

type Setup = {
  version: string
  state: string
  test: boolean
  count: () => number
  confirmRestart: () => void
  openPage: (url: string) => unknown
  windows: () => (BrowserWindow | undefined)[]
}

export function setupReleaseUpdate(o: Setup) {
  const localFixture = o.test ? process.env.CREWDECK_TEST_UPDATE_ASSET : undefined
  const macInstaller = app.isPackaged && process.platform === 'darwin' &&
    (!o.test || (localFixture && process.execPath.startsWith('/private/tmp/')))
    ? createMacInstaller({
      executable: process.execPath, resources: process.resourcesPath, state: o.state,
      version: o.version, arch: process.arch, system: process.getSystemVersion(),
      localFixture, transport: netTransport
    }) : undefined
  // 测试模式不自己隔 2 小时查；要测的设 CREWDECK_RELEASE_CHECK_MS
  const testInterval = Number(process.env.CREWDECK_RELEASE_CHECK_MS) || undefined
  const updater = createAutoUpdate({
    lookup: createReleaseCheck(o.version, o.test ? testRequest() : (url, init) => net.fetch(url, init)),
    ...macInstaller,
    count: o.count,
    confirmRestart: o.confirmRestart,
    quit: () => app.quit(),
    relaunch: () => app.relaunch(),
    openPage: o.openPage,
    changed: broadcastUpdate,
    checkInterval: o.test ? testInterval : releaseCheckInterval
  })

  function broadcastUpdate() {
    const status = updater.status()
    for (const win of o.windows()) {
      if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send('crewdeck:release-status', status)
      }
    }
  }

  return { updater, broadcastUpdate }
}
