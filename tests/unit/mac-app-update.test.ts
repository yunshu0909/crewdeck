import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs, { createWriteStream } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Readable, Writable } from 'node:stream'
import { afterEach, expect, test, vi } from 'vitest'
import cert from '../../src/shared/mac-signing.json'
import { downloadReleaseAsset, type ReleaseTransport } from '../../src/main/release-download'
import { createMacInstaller, verifyUpdate } from '../../src/main/mac-app-update'
import { createAutoUpdate, IncompatibleUpdate, installFailed, RetryableUpdateDownload } from '../../src/main/release-update'

// 替身：照 Electron net.request 的 redirect: 'manual' 办——每次跳转先问 redirect()，它回错就不连。
const transport = vi.fn<ReleaseTransport>(function open(url, { signal, redirect }) {
  return new Promise((resolve, reject) => {
    const request = http.get(url, { signal }, (response) => {
      const location = response.headers.location
      if ([301, 302, 303, 307, 308].includes(response.statusCode ?? 0) && location) {
        response.destroy()
        const next = new URL(location, url).href
        const refused = redirect(next)
        if (refused) reject(refused)
        else open(next, { signal, redirect }).then(resolve, reject)
        return
      }
      resolve({ status: response.statusCode ?? 0, body: response })
    })
    request.on('error', reject)
  })
})

// 照 Electron net.request 的样子做一个替身：记下 abort 有没有被叫到。
const netRequests: Array<EventEmitter & { abort: ReturnType<typeof vi.fn>; followRedirect: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> }> = []
vi.mock('electron', () => ({
  app: {},
  net: {
    request: vi.fn(() => {
      const request = Object.assign(new EventEmitter(), { abort: vi.fn(), followRedirect: vi.fn(), end: vi.fn() })
      netRequests.push(request)
      return request
    })
  }
}))

vi.mock('node:fs', async (original) => {
  const module = await original<typeof import('node:fs')>()
  return { ...module, createWriteStream: vi.fn(module.createWriteStream) }
})

const oldApp = '/old/Crewdeck.app'
const newApp = '/new/Crewdeck.app'
const release = {
  version: '0.9.23', asset: 'https://github.com/bundle.zip',
  page: 'https://github.com/yunshu0909/crewdeck/releases/tag/v0.9.23'
}
const oldVersion = '0.9.22'
const requirement = `identifier "${cert.bundleId}" and certificate leaf = H"${cert.signingFingerprint}"`

function fakeCommands(params: { error?: boolean; identity?: string; version?: string; arch?: string; minimum?: string } = {}) {
  return vi.fn(async (file: string, args: string[]) => {
    const next = args.at(-1)?.startsWith(newApp)
    if (file === '/usr/bin/codesign') {
      if (args[0] === '--verify') {
        if (next && params.error) throw Error('a sealed resource is missing or invalid')
        expect(args).toEqual(['--verify', '--deep', '--strict', `-R=${requirement}`, next ? newApp : oldApp])
      }
      // codesign -d -r- writes the requested requirement to stdout and the executable path to stderr.
      return {
        stdout: 'designated => ' + (next ? params.identity ?? requirement : requirement) + '\n',
        stderr: 'Executable=' + args.at(-1) + '/Contents/MacOS/Crewdeck\n'
      }
    }
    if (file === '/usr/bin/file') return { stdout: `Mach-O 64-bit executable ${params.arch ?? 'arm64'}`, stderr: '' }
    const value = {
      CFBundleIdentifier: cert.bundleId,
      CFBundleExecutable: 'Crewdeck',
      CFBundleShortVersionString: next ? params.version ?? release.version : oldVersion,
      LSMinimumSystemVersion: params.minimum ?? '12.0'
    }[args[1]!]
    if (!value) throw Error('Unexpected property: ' + args[1])
    return { stdout: value, stderr: '' }
  })
}

test('验签逐个检查整包和同一证书，通用包和最低系统版本均核对', async () => {
  await expect(verifyUpdate(oldApp, newApp, oldVersion, release.version, 'arm64', '26.2',
    fakeCommands({ arch: 'arm64 x86_64', minimum: '26.2.0' }))).resolves.toBeUndefined()
})

test.each([
  [{ error: true }, '无法验证新版签名或版本'],
  [{ identity: 'identifier "local.crewdeck.app"' }, '无法验证新版签名或版本'],
  [{ version: '0.9.20' }, '无法验证新版签名或版本'],
  [{ arch: 'x86_64' }, '新版不支持这台 Mac 的芯片或 macOS 版本'],
  [{ minimum: '26.3' }, '新版不支持这台 Mac 的芯片或 macOS 版本']
] as const)('拒绝不安全或不兼容的安装包 %j', async (fields, message) => {
  await expect(verifyUpdate(oldApp, newApp, oldVersion, release.version, 'arm64', '26.2', fakeCommands(fields)))
    .rejects.toThrow(message)
})

test('临时签名、同版本及降级不能准备更新', async () => {
  const signature = fakeCommands({ error: true })
  await expect(verifyUpdate(oldApp, newApp, oldVersion, release.version, 'arm64', '26.2', signature))
    .rejects.toThrow('无法验证新版签名或版本')
  for (const version of [oldVersion, '0.9.21']) {
    const unused = fakeCommands()
    await expect(verifyUpdate(oldApp, newApp, oldVersion, version, 'arm64', '26.2', unused))
      .rejects.toThrow('无法验证新版签名或版本')
    expect(unused).not.toHaveBeenCalled()
  }
})

let root: string | undefined
let server: http.Server | undefined
afterEach(async () => {
  server?.closeAllConnections()
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()))
  server = undefined
  if (root) fs.rmSync(root, { recursive: true, force: true })
  root = undefined
})

async function installFixture(mode: 'success' | 'interrupted' | 'retry' | 'slow' | 'idle' = 'success') {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-install-')))
  const installed = path.join(root, 'Installed.app')
  const archiveApp = path.join(root, 'Crewdeck.app')
  const zip = path.join(root, 'release.zip')
  for (const [bundle, version] of [[installed, oldVersion], [archiveApp, release.version]] as const) {
    fs.mkdirSync(bundle)
    fs.writeFileSync(path.join(bundle, 'version'), version)
  }
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', archiveApp, zip])
  const archive = fs.readFileSync(zip)
  let downloads = 0
  server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Length': archive.length })
    downloads++
    if (mode === 'interrupted' || (mode === 'retry' && downloads === 1)) {
      res.write(archive.subarray(0, 32), () => res.destroy())
      return
    }
    if (mode === 'idle') {
      res.flushHeaders()
      return
    }
    if (mode === 'slow') {
      let offset = 0
      const chunks = setInterval(() => {
        res.write(archive.subarray(offset, offset + 8))
        offset += 8
        if (offset === 40) res.end(archive.subarray(offset))
      }, 25)
      res.once('close', () => clearInterval(chunks))
      return
    }
    res.end(archive)
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('The fixture server has no port')
  return {
    installed, root, downloads: () => downloads, options: {
      version: oldVersion, executable: path.join(installed, 'Contents/MacOS/Crewdeck'),
      resources: '', state: path.join(root, 'state'), arch: 'arm64', system: '26.2',
      localFixture: `http://127.0.0.1:${address.port}/release.zip`,
      verify: vi.fn<typeof verifyUpdate>().mockResolvedValue(), transport,
      swap: vi.fn<(old: string, next: string) => void>()
    }
  }
}

test('连接中断保留整个旧包并清理空出的暂存目录', async () => {
  const { installed, options, root } = await installFixture('interrupted')
  const install = createMacInstaller(options)!
  await expect(install.prepare(release)).rejects.toThrow('新版下载失败')
  expect(options.verify).not.toHaveBeenCalled()
  expect(fs.readFileSync(path.join(installed, 'version'), 'utf8')).toBe(oldVersion)
  expect(fs.readdirSync(root).some((name) => name.startsWith('.crewdeck-update-'))).toBe(false)
})

test('原子换包失败后离线启动仍显示失败，下载交给浏览器解析最新版', async () => {
  const { installed, options } = await installFixture()
  options.swap.mockImplementation(() => { throw Error('Permission denied') })
  const install = createMacInstaller(options)!
  const apply = await install.prepare(release)
  expect(() => apply()).toThrow(installFailed)
  expect(fs.readFileSync(path.join(installed, 'version'), 'utf8')).toBe(oldVersion)
  const openPage = vi.fn()
  const update = createAutoUpdate({
    ...createMacInstaller(options)!,
    lookup: async () => undefined, openPage, count: () => 0, quit() {}, relaunch() {}, changed() {}
  })
  await update.start()
  expect(update.status()).toEqual({ version: release.version, phase: 'manual', reason: installFailed })
  await update.openPage()
  expect(openPage).toHaveBeenCalledExactlyOnceWith('https://github.com/yunshu0909/crewdeck/releases/latest')
})

test('新开的一份应用不能接管另一安装的待更新；手动移动旧包后取消交换', async () => {
  const { installed, options, root } = await installFixture()
  const install = createMacInstaller(options)!
  const apply = await install.prepare(release)
  const other = createMacInstaller({ ...options, executable: path.join(root, 'Other.app/Contents/MacOS/Crewdeck') })!
  expect(other.previousFailure).toBeUndefined()
  fs.renameSync(installed, installed + '.old-copy')
  fs.mkdirSync(installed)
  fs.writeFileSync(path.join(installed, 'version'), '0.9.24')
  expect(() => apply()).toThrow(installFailed)
  expect(options.swap).not.toHaveBeenCalled()
  expect(fs.readFileSync(path.join(installed, 'version'), 'utf8')).toBe('0.9.24')
})

test('准备好后意外退出，重开只清理残件，旧版本保留', async () => {
  const { installed, options, root } = await installFixture()
  await createMacInstaller(options)!.prepare(release)
  expect(createMacInstaller(options)!.previousFailure).toBeUndefined()
  expect(options.swap).not.toHaveBeenCalled()
  expect(fs.readFileSync(path.join(installed, 'version'), 'utf8')).toBe(oldVersion)
  expect(fs.readdirSync(root).some((name) => name.startsWith('.crewdeck-update-'))).toBe(false)
})

test('下载中断后自动再取同一个包，只有核验完成才准备换版', async () => {
  const { options, downloads } = await installFixture('retry')
  const calls = {
    ...createMacInstaller(options)!, lookup: async () => release,
    openPage: vi.fn(), count: () => 0, quit: vi.fn(), relaunch: vi.fn(), changed: vi.fn(),
    retryDelay: 20
  }
  const update = createAutoUpdate(calls)
  await update.start()
  expect(update.status()).toMatchObject({ phase: 'retrying' })
  expect(options.verify).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(update.status()).toMatchObject({ phase: 'ready' }))
  expect(downloads()).toBe(2)
  expect(options.verify).toHaveBeenCalledTimes(1)
  expect(options.swap).not.toHaveBeenCalled()
})

test('写 ZIP 时磁盘空间不足，显示下载退路且不再静默重试', async () => {
  const { options, downloads } = await installFixture()
  const diskFull = Object.assign(new Error('ENOSPC: no space left on device, write'), {
    code: 'ENOSPC', syscall: 'write'
  })
  vi.mocked(createWriteStream).mockImplementationOnce(() =>
    new Writable({ write(_chunk, _encoding, done) { done(diskFull) } }) as ReturnType<typeof createWriteStream>)
  const openPage = vi.fn()
  const update = createAutoUpdate({
    ...createMacInstaller(options)!, lookup: async () => release,
    openPage, count: () => 0, quit: vi.fn(), relaunch: vi.fn(), changed: vi.fn()
  })
  await update.start()
  try {
    expect(update.status()).toMatchObject({ phase: 'manual', reason: '磁盘空间不足，无法准备新版' })
    expect(downloads()).toBe(1)
    expect(options.verify).not.toHaveBeenCalled()
    await update.openPage()
    expect(openPage).toHaveBeenCalledExactlyOnceWith(release.page)
  } finally {
    update.installOnQuit()
  }
})

test('慢速下载超过过去的总时限但仍有进度，可以完成验签准备', async () => {
  const { options } = await installFixture('slow')
  const realTimeout = globalThis.setTimeout
  const idle = vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, ms, ...args) =>
    realTimeout(callback, ms === 30_000 ? 100 : ms, ...args))
  try {
    await expect(createMacInstaller(options)!.prepare(release)).resolves.toEqual(expect.any(Function))
    expect(options.verify).toHaveBeenCalledTimes(1)
  } finally {
    idle.mockRestore()
  }
})

test('下载长时间没有收到数据会超时', async () => {
  const { options, root } = await installFixture('idle')
  const realTimeout = globalThis.setTimeout
  const idle = vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, ms, ...args) =>
    realTimeout(callback, ms === 30_000 ? 50 : ms, ...args))
  try {
    await expect(downloadReleaseAsset(release.asset, path.join(root, 'idle.zip'), transport, options.localFixture))
      .rejects.toThrow('新版下载失败')
  } finally {
    idle.mockRestore()
  }
})

test('查到比换包失败更新的 Release 后清除旧失败记录', async () => {
  const { options } = await installFixture()
  options.swap.mockImplementation(() => { throw Error('Permission denied') })
  const apply = await createMacInstaller(options)!.prepare(release)
  expect(() => apply()).toThrow(installFailed)
  const afterFailure = createMacInstaller(options)!
  expect(afterFailure.previousFailure?.version).toBe(release.version)
  const newer = { version: '0.9.24', page: 'https://github.com/yunshu0909/crewdeck/releases/tag/v0.9.24', noMatchingAsset: true }
  const openPage = vi.fn()
  const update = createAutoUpdate({
    ...afterFailure, lookup: async () => newer, openPage, count: () => 0, quit() {}, relaunch() {}, changed() {}
  })
  await update.start()
  expect(update.status()).toMatchObject({ version: newer.version, phase: 'unsupported' })
  expect(createMacInstaller(options)!.previousFailure).toBeUndefined()
  await update.openPage()
  expect(openPage).toHaveBeenCalledExactlyOnceWith(newer.page)
})

test('下载经注入的网络入口取包，每一跳先核对地址：只认 GitHub 的官方主机', async () => {
  const hops = (chain: string[]): ReleaseTransport => async (url, { redirect }) => {
    expect(url).toBe(chain[0])
    for (const next of chain.slice(1)) {
      const refused = redirect(next)
      if (refused) throw refused
    }
    return { status: 200, body: Readable.from([Buffer.from('zip')]) }
  }
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-download-')))
  const asset = 'https://github.com/yunshu0909/crewdeck/releases/download/v0.9.23/Crewdeck-0.9.23-macOS-arm64.zip'
  const official = [asset, 'https://objects.githubusercontent.com/a?sig=1', 'https://release-assets.githubusercontent.com/b']
  await downloadReleaseAsset(asset, path.join(root, 'ok.zip'), hops(official))
  expect(fs.readFileSync(path.join(root, 'ok.zip'), 'utf8')).toBe('zip')
  for (const bad of ['https://evil.example/x.zip', 'http://objects.githubusercontent.com/a', 'https://objects.githubusercontent.com:444/a', 'https://u:p@github.com/a']) {
    const attempt = downloadReleaseAsset(asset, path.join(root, 'bad.zip'), hops([asset, bad]))
    await expect(attempt).rejects.toThrow('无效的新版下载地址')
    await expect(attempt).rejects.not.toBeInstanceOf(RetryableUpdateDownload)
  }
  await expect(downloadReleaseAsset(asset, path.join(root, 'loop.zip'), hops([asset, ...Array(6).fill(asset)])))
    .rejects.toThrow('新版下载地址跳转过多')
  await expect(downloadReleaseAsset('https://evil.example/a.zip', path.join(root, 'x.zip'), hops(['never'])))
    .rejects.toThrow('无效的新版下载地址')
  expect(fs.existsSync(path.join(root, 'bad.zip'))).toBe(false)
})

test('安装包核对不出能在这台 Mac 上跑，交给自动更新记成「暂不支持」而不是没装上', async () => {
  for (const fields of [{ arch: 'x86_64' }, { minimum: '26.3' }]) {
    await expect(verifyUpdate(oldApp, newApp, oldVersion, release.version, 'arm64', '26.2', fakeCommands(fields)))
      .rejects.toBeInstanceOf(IncompatibleUpdate)
  }
  const { options } = await installFixture()
  options.verify.mockRejectedValue(new IncompatibleUpdate())
  const update = createAutoUpdate({
    ...createMacInstaller(options)!, lookup: async () => release,
    openPage: vi.fn(), count: () => 0, quit: vi.fn(), relaunch: vi.fn(), changed: vi.fn()
  })
  await update.start()
  expect(update.status()).toEqual({ version: release.version, phase: 'unsupported' })
  update.installOnQuit()
})

test('1-1 下载失败（非 200、长时间没数据、写盘失败）都会中止底层请求，不只关读取流', async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-abort-')))
  const asset = 'https://github.com/yunshu0909/crewdeck/releases/download/v0.9.23/a.zip'
  const signals: AbortSignal[] = []
  const answer = (status: number, body: Readable): ReleaseTransport => async (_url, { signal }) => {
    signals.push(signal)
    return { status, body }
  }
  await expect(downloadReleaseAsset(asset, path.join(root, 'a.zip'), answer(500, Readable.from([]))))
    .rejects.toBeInstanceOf(RetryableUpdateDownload)
  expect(signals.at(-1)!.aborted).toBe(true)

  const realTimeout = globalThis.setTimeout
  const idle = vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, ms, ...args) =>
    realTimeout(callback, ms === 30_000 ? 30 : ms, ...args))
  try {
    const stalled = new Readable({ read() {} })
    stalled.push(Buffer.alloc(8))
    await expect(downloadReleaseAsset(asset, path.join(root, 'b.zip'), answer(200, stalled))).rejects.toBeInstanceOf(RetryableUpdateDownload)
    expect(signals.at(-1)!.aborted).toBe(true)
  } finally {
    idle.mockRestore()
  }

  const diskFull = Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC', syscall: 'write' })
  vi.mocked(createWriteStream).mockImplementationOnce(() =>
    new Writable({ write(_chunk, _encoding, done) { done(diskFull) } }) as ReturnType<typeof createWriteStream>)
  const flowing = new Readable({ read() {} })
  flowing.push(Buffer.alloc(8))
  await expect(downloadReleaseAsset(asset, path.join(root, 'c.zip'), answer(200, flowing))).rejects.toThrow('ENOSPC')
  expect(signals.at(-1)!.aborted).toBe(true)
})

test('1-1 Electron 下载入口：收到响应头以后中止，仍然 abort 底层 net.request', async () => {
  const { netTransport } = await import('../../src/main/release-setup')
  const controller = new AbortController()
  const opened = netTransport('https://github.com/a.zip', { signal: controller.signal, redirect: () => undefined })
  const request = netRequests.at(-1)!
  const body = new Readable({ read() {} })
  request.emit('response', Object.assign(body, { statusCode: 200 }))
  await expect(opened).resolves.toMatchObject({ status: 200 })
  expect(request.abort).not.toHaveBeenCalled()
  controller.abort()
  expect(request.abort).toHaveBeenCalledTimes(1)
  expect(body.destroyed).toBe(true)
})
