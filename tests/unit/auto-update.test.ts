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

type Release = { version: string; page: string; asset?: string; noMatchingAsset?: boolean }
type Options = {
  lookup: () => Promise<releases.CheckResult>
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
      async start() { release = await options.lookup() as Release | undefined },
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
    const update = releases.createAutoUpdate({ ...options, lookup, retryDelay: 10, checkInterval: 2 * 60 * 60_000 })
    await update.start()
    await vi.advanceTimersByTimeAsync(70)
    expect(update.status()).toMatchObject({ phase: 'manual' })
    // 安装包重试只重下，不额外查发布接口
    expect(lookup).toHaveBeenCalledTimes(1)
    lookup.mockResolvedValue(newest)
    options.prepare.mockResolvedValue(swap)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(lookup).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000 - 10 * 60_000)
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

// #115 开着也会查新版；关于页看得到最后一次查的结果。
const hour = 60 * 60_000
type Result = Release | { failure: 'offline' | 'limited' } | undefined
function checking(results: Result[], extra: Partial<Parameters<typeof releases.createAutoUpdate>[0]> = {}) {
  const { options, swap } = fixture()
  let at = Date.parse('2026-12-16T10:05:00+08:00')
  const lookup = vi.fn(async (): Promise<Result> => results.length > 1 ? results.shift() : results[0])
  const update = releases.createAutoUpdate({
    ...options, lookup, checkInterval: 2 * hour, now: () => at, ...extra
  } as Parameters<typeof releases.createAutoUpdate>[0])
  return { options, swap, lookup, update, tick: (ms: number) => { at += ms } }
}

test('C1 启动没新版记「已是最新」和时刻；2 小时后自己再查，出了新版不重启也开始下载', async () => {
  vi.useFakeTimers()
  try {
    const { options, lookup, update, tick } = checking([undefined, firstRelease])
    const started = update.start()
    expect(update.status()).toEqual({ phase: 'checking' })
    await started
    const at = Date.parse('2026-12-16T10:05:00+08:00')
    expect(update.status()).toEqual({ phase: 'latest', at })
    expect(options.prepare).not.toHaveBeenCalled()
    tick(2 * hour)
    await vi.advanceTimersByTimeAsync(2 * hour - 1)
    expect(lookup).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(lookup).toHaveBeenCalledTimes(2)
    expect(options.prepare).toHaveBeenCalledExactlyOnceWith(firstRelease)
    expect(update.status()).toEqual({ version: nextVersion, phase: 'ready', count: 0 })
    await vi.advanceTimersByTimeAsync(6 * hour)
    expect(lookup).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})

test('C2 没连上 10 分钟后再查；限流不加查，等下一个 2 小时', async () => {
  vi.useFakeTimers()
  try {
    const offline = checking([{ failure: 'offline' }, { failure: 'offline' }, undefined])
    await offline.update.start()
    expect(offline.update.status()).toMatchObject({ phase: 'offline', at: expect.any(Number) })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(offline.lookup).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(offline.lookup).toHaveBeenCalledTimes(3)
    expect(offline.update.status()).toMatchObject({ phase: 'latest' })
    await vi.advanceTimersByTimeAsync(hour)
    expect(offline.lookup).toHaveBeenCalledTimes(3)
    offline.update.installOnQuit()

    const limited = checking([{ failure: 'limited' }])
    await limited.update.start()
    expect(limited.update.status()).toMatchObject({ phase: 'limited' })
    await vi.advanceTimersByTimeAsync(2 * hour - 1)
    expect(limited.lookup).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(limited.lookup).toHaveBeenCalledTimes(2)
    limited.update.installOnQuit()
    await vi.advanceTimersByTimeAsync(10 * hour)
    expect(limited.lookup).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})

test('C3 睡醒、打开关于、点检查更新都当场查，连点只发一次请求，查完时刻跟着变', async () => {
  const { lookup, update, tick } = checking([undefined])
  await update.start()
  tick(30 * 60_000)
  let finish!: (value: Result) => void
  lookup.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
  const clicks = [update.check(), update.check(), update.check()]
  expect(lookup).toHaveBeenCalledTimes(2)
  expect(update.status()).toEqual({ phase: 'checking' })
  finish(undefined)
  await Promise.all(clicks)
  expect(update.status()).toEqual({ phase: 'latest', at: Date.parse('2026-12-16T10:35:00+08:00') })
  await update.check()
  expect(lookup).toHaveBeenCalledTimes(3)
  expect(lookup).toHaveBeenLastCalledWith(true)
})

test('C4 正在下载、已下好、正在重启或退出时不重复查', async () => {
  let release!: (value: () => void) => void
  const { options, lookup, update } = checking([firstRelease])
  options.prepare.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
  const started = update.start()
  await vi.waitFor(() => expect(update.status()).toMatchObject({ phase: 'downloading', version: nextVersion }))
  await update.check()
  expect(lookup).toHaveBeenCalledTimes(1)
  release(() => undefined)
  await started
  await update.check()
  expect(lookup).toHaveBeenCalledTimes(1)
  update.restart(0)
  await update.check()
  update.installOnQuit()
  await update.check()
  expect(lookup).toHaveBeenCalledTimes(1)
})

test('C5 下载中断待重试、已知新版时再查不切回「正在检查」', async () => {
  vi.useFakeTimers()
  try {
    const { options, lookup, update } = checking([firstRelease], { retryDelay: 1000 })
    options.prepare.mockRejectedValue(new releases.RetryableUpdateDownload())
    await update.start()
    expect(update.status()).toEqual({ version: nextVersion, phase: 'retrying' })
    lookup.mockImplementationOnce(() => new Promise(() => undefined))
    void update.check()
    expect(update.status()).toEqual({ version: nextVersion, phase: 'retrying' })
    update.installOnQuit()
  } finally {
    vi.useRealTimers()
  }
})

test('C6 没有适合这台 Mac 的包或系统版本不够记成「暂不支持」，查看说明只开页面不重下', async () => {
  const noAsset = checking([{ version: nextVersion, page, noMatchingAsset: true }])
  await noAsset.update.start()
  expect(noAsset.update.status()).toEqual({ version: nextVersion, phase: 'unsupported' })

  const tooOld = checking([firstRelease])
  tooOld.options.prepare.mockRejectedValue(new releases.IncompatibleUpdate())
  await tooOld.update.start()
  expect(tooOld.update.status()).toEqual({ version: nextVersion, phase: 'unsupported' })
  await tooOld.update.openPage(true)
  expect(tooOld.options.openPage).toHaveBeenCalledExactlyOnceWith(page)
  expect(tooOld.options.prepare).toHaveBeenCalledTimes(1)
  expect(tooOld.update.status()).toEqual({ version: nextVersion, phase: 'unsupported' })
})

test('R2 发布接口只有一个排期：没匹配包、关于里断网、再遇限流交错，旧的失败重查不再插队；退出全清', async () => {
  vi.useFakeTimers()
  try {
    const minute = 60_000
    const noAsset = { version: nextVersion, page, noMatchingAsset: true }
    const { lookup, update } = checking([noAsset])
    await update.start()
    expect(update.status()).toEqual({ version: nextVersion, phase: 'unsupported' })
    await vi.advanceTimersByTimeAsync(8 * minute)
    lookup.mockResolvedValueOnce({ failure: 'offline' })
    await update.check()
    expect(lookup).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(2 * minute) // 第 10 分钟：原来旧 timer 在这里再查
    expect(lookup).toHaveBeenCalledTimes(2)
    lookup.mockResolvedValueOnce({ failure: 'limited' })
    await vi.advanceTimersByTimeAsync(8 * minute) // 第 18 分钟：没连上的 10 分钟到了
    expect(lookup).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(119 * minute) // 限流后整整等 2 小时
    expect(lookup).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(minute)
    expect(lookup).toHaveBeenCalledTimes(4)
    update.installOnQuit()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

test('R2 安装包递增重试保留，但重试只重下，不碰发布接口（限流期间也一样）', async () => {
  vi.useFakeTimers()
  try {
    const { options, lookup, update } = checking([firstRelease], { retryDelay: 1000 })
    options.prepare.mockRejectedValue(new releases.RetryableUpdateDownload())
    await update.start()
    await vi.advanceTimersByTimeAsync(1000 + 2000 + 4000)
    expect(options.prepare).toHaveBeenCalledTimes(4)
    expect(lookup).toHaveBeenCalledTimes(1)
    expect(update.status()).toMatchObject({ phase: 'manual' })
    update.installOnQuit()
  } finally {
    vi.useRealTimers()
  }
})

test('R2 正在下载时排到的查询顺延，下载失败后排期还在', async () => {
  vi.useFakeTimers()
  try {
    let fail!: (error: Error) => void
    const { options, lookup, update } = checking([firstRelease])
    options.prepare.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
    void update.start()
    await vi.advanceTimersByTimeAsync(2 * hour)
    expect(lookup).toHaveBeenCalledTimes(1)
    fail(new Error('无法验证新版签名或版本'))
    await vi.advanceTimersByTimeAsync(2 * hour)
    expect(lookup).toHaveBeenCalledTimes(2)
    update.installOnQuit()
  } finally {
    vi.useRealTimers()
  }
})

test('R3 当时没有包、后来同一版补上匹配包：后台再查就恢复下载', async () => {
  const { options, lookup, update } = checking([{ version: nextVersion, page, noMatchingAsset: true }])
  await update.start()
  expect(update.status()).toEqual({ version: nextVersion, phase: 'unsupported' })
  lookup.mockResolvedValueOnce(firstRelease)
  await update.check()
  expect(options.prepare).toHaveBeenCalledExactlyOnceWith(firstRelease)
  expect(update.status()).toEqual({ version: nextVersion, phase: 'ready', count: 0 })
})

test('R3 已核实这台 Mac 跑不了：同版再查不重下；侧栏「去下载」照原来重新准备，关于「查看说明」只开网页', async () => {
  const tooOld = checking([firstRelease])
  tooOld.options.prepare.mockRejectedValueOnce(new releases.IncompatibleUpdate())
  await tooOld.update.start()
  await tooOld.update.check()
  expect(tooOld.options.prepare).toHaveBeenCalledTimes(1)
  await tooOld.update.openPage(true)
  expect(tooOld.options.prepare).toHaveBeenCalledTimes(1)
  expect(tooOld.update.status()).toEqual({ version: nextVersion, phase: 'unsupported' })

  const noAsset = checking([{ version: nextVersion, page, noMatchingAsset: true }])
  await noAsset.update.start()
  await noAsset.update.openPage(true)
  expect(noAsset.options.prepare).not.toHaveBeenCalled()
  noAsset.lookup.mockResolvedValue(firstRelease)
  await noAsset.update.openPage()
  expect(noAsset.options.openPage).toHaveBeenLastCalledWith(page)
  expect(noAsset.options.prepare).toHaveBeenCalledExactlyOnceWith(firstRelease)
  expect(noAsset.update.status()).toEqual({ version: nextVersion, phase: 'ready', count: 0 })
})

test('2-1 停在「暂不支持」时同一版刚补上包，点「查看说明」只开网页、不准备；随后正常检查才准备一次', async () => {
  const { options, lookup, update } = checking([{ version: nextVersion, page, noMatchingAsset: true }])
  await update.start()
  expect(update.status()).toEqual({ version: nextVersion, phase: 'unsupported' })
  lookup.mockResolvedValue(firstRelease)
  await update.openPage(true)
  expect(options.openPage).toHaveBeenCalledExactlyOnceWith(page)
  expect(options.prepare).not.toHaveBeenCalled()
  expect(update.status()).toEqual({ version: nextVersion, phase: 'unsupported' })
  await update.check()
  expect(options.prepare).toHaveBeenCalledExactlyOnceWith(firstRelease)
  expect(update.status()).toEqual({ version: nextVersion, phase: 'ready', count: 0 })
})

test('2-1 「查看说明」遇到更新的版本也只开网页，交给正常检查去下载', async () => {
  const newer = { version: '0.9.24', page: releases.releasePage('v0.9.24'), asset: 'https://github.com/fake24.zip' }
  const { options, lookup, update } = checking([{ version: nextVersion, page, noMatchingAsset: true }])
  await update.start()
  lookup.mockResolvedValue(newer)
  await update.openPage(true)
  expect(options.openPage).toHaveBeenCalledExactlyOnceWith(newer.page)
  expect(options.prepare).not.toHaveBeenCalled()
  await update.check()
  expect(options.prepare).toHaveBeenCalledExactlyOnceWith(newer)
})
