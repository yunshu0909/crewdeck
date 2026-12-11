import { expect, test, vi } from 'vitest'
import * as releases from '../../src/main/release-update'

const currentVersion = '0.9.22'
const nextVersion = '0.9.23'
const page = 'https://github.com/yunshu0909/crewdeck/releases/tag/v0.9.23'
const asset = (arch: string) => ({
  name: `Crewdeck-${nextVersion}-macOS-${arch}.zip`,
  browser_download_url: `${page.replace('/tag/', '/download/')}/Crewdeck-${nextVersion}-macOS-${arch}.zip`
})
const lookup = () => releases.createReleaseCheck(currentVersion, async () => Response.json({
  tag_name: `v${nextVersion}`, assets: ['x64', 'universal', 'arm64'].map(asset)
}))

type Release = { version: string; page: string; asset?: string }
type Options = {
  lookup: () => Promise<Release | undefined>
  prepare: (release: Release) => Promise<() => void>
  count: () => number
  quit: () => void
  relaunch: () => void
  openPage: (url: string) => void
  changed: () => void
}
type Updater = {
  start(): Promise<void>
  status(): unknown
  restart(count: number): void
  cancelRestart(): void
  installOnQuit(): void
  openPage(): void
}

// 在 #89 的实现上仍然运行真实的查版本、下载页行为，用来验证新期望确实会失败。
const createUpdate: (options: Options) => Updater = Reflect.get(releases, 'createAutoUpdate') ??
  ((options: Options) => {
    let release: Release | undefined
    return {
      async start() { release = await options.lookup() },
      status: () => release && { version: release.version, phase: 'manual' },
      restart() {},
      cancelRestart() {},
      installOnQuit() {},
      openPage() { if (release) options.openPage(release.page) }
    }
  })

function fixture() {
  const swap = vi.fn<() => void>()
  const options = {
    lookup: lookup(), prepare: vi.fn<Options['prepare']>().mockResolvedValue(swap),
    count: vi.fn(() => 0), quit: vi.fn(), relaunch: vi.fn(), openPage: vi.fn(), changed: vi.fn()
  }
  return { options, swap, update: createUpdate(options) }
}

test('1 后台只准备当前架构的 ZIP，多入口共用一次下载', async () => {
  const { options, swap, update } = fixture()
  await Promise.all([update.start(), update.start()])
  const expected = asset(process.arch === 'arm64' ? 'arm64' : 'x64').browser_download_url
  expect(options.prepare).toHaveBeenCalledExactlyOnceWith({ asset: expected, page, version: nextVersion })
  expect(update.status()).toEqual({ version: nextVersion, phase: 'ready', count: 0 })
  expect(swap).not.toHaveBeenCalled()
})

test('2 验签不通过时只打开原下载页', async () => {
  const { options, swap, update } = fixture()
  options.prepare.mockRejectedValue(new Error('无法验证新版签名或版本'))
  await update.start()
  expect(update.status()).toEqual({ version: nextVersion, phase: 'manual', reason: '无法验证新版签名或版本' })
  await update.openPage()
  update.installOnQuit()
  expect(options.openPage).toHaveBeenCalledExactlyOnceWith(page)
  expect(swap).not.toHaveBeenCalled()
})

test('3 普通退出交换一次，退出后不会自动重开', async () => {
  const { options, swap, update } = fixture()
  await update.start()
  expect(swap).not.toHaveBeenCalled()
  update.installOnQuit()
  update.installOnQuit()
  expect(swap).toHaveBeenCalledTimes(1)
  expect(options.relaunch).not.toHaveBeenCalled()
})

test('4 提示当前件数，件数变多先刷新，点击后随退出完成重开', async () => {
  const { options, swap, update } = fixture()
  options.count.mockReturnValue(2)
  await update.start()
  expect(update.status()).toEqual({ version: nextVersion, phase: 'ready', count: 2 })
  expect(options.quit).not.toHaveBeenCalled()
  update.restart(1)
  expect(options.quit).not.toHaveBeenCalled()
  update.restart(2)
  expect(options.quit).toHaveBeenCalledTimes(1)
  expect(swap).not.toHaveBeenCalled()
  update.installOnQuit()
  expect(swap).toHaveBeenCalledTimes(1)
  expect(options.relaunch).toHaveBeenCalledTimes(1)
})

test('5 下载中断、磁盘满和交换失败反馈各自原因', async () => {
  const disconnected = fixture()
  disconnected.options.prepare.mockRejectedValue(Error('新版下载失败'))
  await disconnected.update.start()
  expect(disconnected.update.status()).toMatchObject({ phase: 'manual', reason: '新版下载失败' })
  disconnected.update.installOnQuit()
  expect(disconnected.swap).not.toHaveBeenCalled()

  const noSpace = fixture()
  noSpace.options.prepare.mockRejectedValue(Error('磁盘空间不足'))
  await noSpace.update.start()
  expect(noSpace.update.status()).toMatchObject({ phase: 'manual', reason: '磁盘空间不足' })
  noSpace.update.installOnQuit()
  expect(noSpace.swap).not.toHaveBeenCalled()

  const notWritable = fixture()
  notWritable.swap.mockImplementation(() => { throw Error('无法替换新版，仍可使用当前版本') })
  await notWritable.update.start()
  notWritable.update.installOnQuit()
  expect(notWritable.update.status()).toMatchObject({ phase: 'manual', reason: '无法替换新版，仍可使用当前版本' })
})

test('取消手动重启后，下一次普通退出只换包', async () => {
  const { options, swap, update } = fixture()
  await update.start()
  update.restart(0)
  update.cancelRestart()
  update.installOnQuit()
  expect(swap).toHaveBeenCalledTimes(1)
  expect(options.relaunch).not.toHaveBeenCalled()
})

test('确认后有新工作则要求重新确认，件数为零时点一次即重启', async () => {
  const { options, swap } = fixture()
  const confirmRestart = vi.fn()
  const update = createUpdate({ ...options, confirmRestart } as Options)
  await update.start()
  options.count.mockReturnValue(3)
  update.restart(0)
  expect(confirmRestart).toHaveBeenLastCalledWith(3)
  options.count.mockReturnValue(4)
  update.restart(3)
  expect(confirmRestart).toHaveBeenLastCalledWith(4)
  expect(options.quit).not.toHaveBeenCalled()
  options.count.mockReturnValue(0)
  update.restart(0)
  expect(options.quit).toHaveBeenCalledTimes(1)
  update.installOnQuit()
  expect(swap).toHaveBeenCalledTimes(1)
  expect(options.relaunch).toHaveBeenCalledTimes(1)
})

const newest = { version: '0.9.24', page: releases.releasePage('v0.9.24'), asset: 'https://github.com/fake24.zip' }
const firstRelease = { version: nextVersion, page, asset: 'https://github.com/fake23.zip' }

test('下载失败按递增间隔重试，耗尽后保持灰条，点下载重新开始', async () => {
  vi.useFakeTimers()
  try {
    const { options } = fixture()
    const lookup = vi.fn(async () => firstRelease)
    options.prepare.mockRejectedValue(new releases.RetryableUpdateDownload())
    const update = releases.createAutoUpdate({ ...options, lookup, retryDelay: 10 })
    await update.start()
    expect(update.status()).toMatchObject({ phase: 'retrying' })
    for (const [wait, attempts] of [[10, 2], [20, 3], [40, 4]] as const) {
      await vi.advanceTimersByTimeAsync(wait - 1)
      expect(options.prepare).toHaveBeenCalledTimes(attempts - 1)
      await vi.advanceTimersByTimeAsync(1)
      expect(options.prepare).toHaveBeenCalledTimes(attempts)
    }
    expect(update.status()).toMatchObject({ phase: 'manual' })
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(options.prepare).toHaveBeenCalledTimes(4)
    await update.openPage()
    expect(options.openPage).toHaveBeenCalledExactlyOnceWith(page)
    expect(options.prepare).toHaveBeenCalledTimes(5)
    expect(update.status()).toMatchObject({ phase: 'retrying' })
    update.installOnQuit()
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(options.prepare).toHaveBeenCalledTimes(5)
  } finally {
    vi.useRealTimers()
  }
})

test('下载耗尽后，后台发现更高版本会自动重新准备', async () => {
  vi.useFakeTimers()
  try {
    const { options, swap } = fixture()
    const lookup = vi.fn<() => Promise<Release>>().mockResolvedValue(firstRelease)
    options.prepare.mockRejectedValue(new releases.RetryableUpdateDownload())
    const update = releases.createAutoUpdate({ ...options, lookup, retryDelay: 10 })
    await update.start()
    await vi.advanceTimersByTimeAsync(70)
    expect(update.status()).toMatchObject({ phase: 'manual' })
    lookup.mockResolvedValue(newest)
    options.prepare.mockResolvedValue(swap)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(update.status()).toMatchObject({ phase: 'ready', version: newest.version })
    expect(options.prepare).toHaveBeenLastCalledWith(newest)
  } finally {
    vi.useRealTimers()
  }
})

test('点击灰条时刷新 Release，打开更新的发布页并开始准备', async () => {
  const { options, swap } = fixture()
  const lookup = vi.fn<() => Promise<Release>>().mockResolvedValueOnce(firstRelease).mockResolvedValue(newest)
  options.prepare.mockRejectedValueOnce(new Error('无法验证新版签名或版本')).mockResolvedValue(swap)
  const update = releases.createAutoUpdate({ ...options, lookup })
  await update.start()
  expect(update.status()).toMatchObject({ phase: 'manual', version: nextVersion })
  await Promise.all([update.openPage(), update.openPage()])
  expect(options.openPage).toHaveBeenCalledExactlyOnceWith(newest.page)
  expect(options.prepare).toHaveBeenCalledTimes(2)
  expect(options.prepare).toHaveBeenLastCalledWith(newest)
  expect(update.status()).toMatchObject({ phase: 'ready', version: newest.version })
})
