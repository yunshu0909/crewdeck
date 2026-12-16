import type { ReleaseUpdateStatus } from '../shared/types'

const repo = 'yunshu0909/crewdeck'
const latestEndpoint = 'https://api.github.com/repos/' + repo + '/releases/latest'
const latestPage = `https://github.com/${repo}/releases/latest`
const failedCheckInterval = 10 * 60_000
const maxRetries = 3
/** Ordinary background check while Crewdeck stays open (#115). */
export const releaseCheckInterval = 2 * 60 * 60_000

function versionParts(value: string): bigint[] | undefined {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)) return
  return value.split('.').map((part) => BigInt(part))
}

export function isNewerVersion(value: string, currentVersion: string): boolean {
  const next = versionParts(value)
  const current = versionParts(currentVersion)
  if (!next || !current) return false
  const changed = next.findIndex((part, index) => part !== current[index])
  return changed >= 0 && next[changed]! > current[changed]!
}

export function releasePage(tag: string): string {
  return `https://github.com/${repo}/releases/tag/${tag}`
}

export type Release = { version: string; page: string; asset?: string; noMatchingAsset?: boolean }
/** Could not learn whether there is a newer release: no connection (incl. timeouts, 5xx) or rate limited (403/429). */
export type CheckFailure = { failure: 'offline' | 'limited' }
/** `undefined` means the current version is the latest one. */
export type CheckResult = Release | CheckFailure | undefined
/** One anonymous GET; Crewdeck passes Electron net so the system proxy applies. */
export type ReleaseRequest = (url: string, init: RequestInit) => Promise<Response>

const asRelease = (result: CheckResult): Release | undefined => result && 'version' in result ? result : undefined

function findAsset(assets: unknown[], tag: string, version: string, arch: string): string | undefined {
  if (arch !== 'arm64' && arch !== 'x64') return
  for (const kind of [arch, 'universal']) {
    const name = `Crewdeck-${version}-macOS-${kind}.zip`
    const url = `https://github.com/${repo}/releases/download/${tag}/${name}`
    if (assets.some((asset) => {
      if (!asset || typeof asset !== 'object') return false
      const item = asset as { name?: unknown; browser_download_url?: unknown }
      return item.name === name && item.browser_download_url === url
    })) return url
  }
}

/** Share in-flight lookups. Explicit refreshes bypass the last result. */
export function createReleaseCheck(currentVersion: string, request: ReleaseRequest, arch: string = process.arch) {
  let pending: Promise<CheckResult> | undefined
  let latest: Promise<CheckResult> | undefined

  async function check(): Promise<CheckResult> {
    if (!versionParts(currentVersion)) return
    try {
      const response = await request(latestEndpoint, {
        headers: { Accept: 'application/vnd.github+json' },
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000)
      })
      if (response.status === 403 || response.status === 429) return { failure: 'limited' }
      // A repository without any release answers 404: nothing newer to offer.
      if (response.status === 404) return
      if (!response.ok) return { failure: 'offline' }
      const release = await response.json() as {
        tag_name?: unknown; draft?: unknown; prerelease?: unknown; assets?: unknown
      } | null
      // 200 without the release fields (null, {}, an error message from a proxy) is not an answer: could not connect.
      if (!release || typeof release !== 'object' || typeof release.tag_name !== 'string') return { failure: 'offline' }
      if (release.draft || release.prerelease) return

      const tag = release.tag_name
      const version = tag.replace(/^v/, '')
      if (!isNewerVersion(version, currentVersion)) return
      const result = { version, page: releasePage(tag) }
      if (!Array.isArray(release.assets)) return result
      const asset = findAsset(release.assets, tag, version, arch)
      return asset ? { ...result, asset } : { ...result, noMatchingAsset: true }
    } catch {
      // Offline, timed out or unusable response: Crewdeck carries on and About says it could not connect.
      return { failure: 'offline' }
    }
  }

  return (refresh = false) => {
    if (pending) return pending
    if (latest && !refresh) return latest
    pending = check().finally(() => { pending = undefined })
    latest = pending
    return pending
  }
}

export const installFailed = '自动替换失败，仍可使用当前版本'

export class RetryableUpdateDownload extends Error {
  constructor() { super('新版下载失败') }
}

/** The new build cannot run on this Mac (chip or macOS version). */
export class IncompatibleUpdate extends Error {
  constructor() { super('新版不支持这台 Mac 的芯片或 macOS 版本') }
}

type UpdateOptions = {
  lookup: (refresh?: boolean) => Promise<CheckResult>
  prepare?: (release: Release) => Promise<() => void>
  previousFailure?: Release
  clearPreviousFailure?: () => void
  count: () => number
  confirmRestart?: (count: number) => void
  retryDelay?: number
  quit: () => void
  relaunch: () => void
  openPage: (url: string) => unknown
  changed: () => void
  /** Check again this long after every check; omitted means no background checks. */
  checkInterval?: number
  now?: () => number
}

export function createAutoUpdate(options: UpdateOptions) {
  let started: Promise<void> | undefined
  let checking: Promise<CheckResult> | undefined
  let checked: { phase: 'latest' | 'offline' | 'limited'; at: number } | undefined
  let nextCheck: NodeJS.Timeout | undefined
  let unsupported = false
  let opening: Promise<unknown> | undefined
  let previousFailure = options.previousFailure
  let release = previousFailure
  let reason = release && installFailed
  let apply: (() => void) | undefined
  let downloading = false
  let retrying = false
  let retries = 0
  let timer: NodeJS.Timeout | undefined
  let restarting = false
  let ending = false

  function lookup(refresh = false): Promise<CheckResult> {
    if (checking) return checking
    checking = options.lookup(refresh).catch((): CheckResult => ({ failure: 'offline' })).then((result) => {
      checking = undefined
      const failure = result && 'failure' in result ? result.failure : undefined
      if (!asRelease(result)) checked = { phase: failure ?? 'latest', at: (options.now ?? Date.now)() }
      planNextCheck(failure === 'offline' ? failedCheckInterval : options.checkInterval)
      options.changed()
      return result
    })
    options.changed()
    return checking
  }

  /** The only schedule for automatic release lookups: 2 hours, 10 minutes after "offline", 2 hours after "limited". */
  function planNextCheck(delay = options.checkInterval) {
    clearTimeout(nextCheck)
    if (!options.checkInterval || !delay || ending) return
    nextCheck = setTimeout(() => {
      // Ready, restarting or quitting: nothing left to look for. Busy downloading or opening: try again later.
      if (ending || restarting || apply) return
      if (downloading || opening) planNextCheck()
      else void check()
    }, Math.min(delay, options.checkInterval))
    nextCheck.unref?.()
  }

  /** Background, About and the check button: skipped while a download, restart or exit is under way. */
  async function check() {
    if (ending || restarting || downloading || apply || opening) return
    const candidate = asRelease(await lookup(true))
    if (ending || opening || downloading || apply) return
    if (adopt(candidate)) await prepare()
  }

  /** A newer release, or the same one once a package for this Mac has been published. */
  function adopt(candidate: Release | undefined): boolean {
    const completed = !!candidate?.asset && !!release?.noMatchingAsset && candidate.version === release.version
    if (!candidate || (release && !completed && !isNewerVersion(candidate.version, release.version))) return false
    if (previousFailure) {
      options.clearPreviousFailure?.()
      previousFailure = undefined
    }
    release = candidate
    retries = 0
    return true
  }

  /** Increasing download retries for the known package; they never query the release API. */
  function retryDownload(delay: number) {
    clearTimeout(timer)
    retrying = true
    timer = setTimeout(() => {
      if (ending || opening || downloading || apply) return
      void prepare()
    }, delay)
    timer.unref?.()
  }

  async function start() {
    const candidate = asRelease(await lookup())
    if (ending || opening) return
    if (adopt(candidate)) await prepare()
  }

  async function prepare(): Promise<void> {
    if (ending || downloading || apply || !release) return
    clearTimeout(timer)
    retrying = false
    unsupported = !!release.noMatchingAsset
    reason = release.noMatchingAsset ? '没有适合这台 Mac 的新版安装包' : undefined
    if (!options.prepare || !release.asset) {
      options.changed()
      return
    }
    downloading = true
    options.changed()
    try {
      const prepared = await options.prepare(release)
      if (!ending) apply = prepared
    } catch (error) {
      if (ending) return
      reason = error instanceof Error ? error.message : '自动更新准备失败'
      unsupported = error instanceof IncompatibleUpdate
      if (error instanceof RetryableUpdateDownload && retries < maxRetries) {
        retryDownload((options.retryDelay ?? 60_000) * 2 ** retries)
        retries++
      }
    } finally {
      downloading = false
      if (!ending) options.changed()
    }
  }

  /** Sidebar「去下载」opens the page and prepares again; About「查看说明」(onlyPage) only opens the page. */
  async function openLatestPage(onlyPage: boolean) {
    const candidate = asRelease(await lookup(true))
    if (ending) return
    // If the app is offline, let the browser resolve GitHub's current release.
    const opened = options.openPage(candidate?.page ?? latestPage)
    // 「查看说明」只开网页：不采纳、不准备；同版补包或更新的版本交给正常检查或侧栏「去下载」。
    if (onlyPage) return opened
    if (!downloading && !apply && release) {
      if (!adopt(candidate) && candidate?.version === release.version) release = candidate
      retries = 0
      void prepare()
    }
    return opened
  }

  function status(): ReleaseUpdateStatus | undefined {
    // Until the first answer arrives (startup always checks) About says it is checking.
    if (!release) return checking || !checked ? { phase: 'checking' } : { ...checked }
    if (apply) return { version: release.version, phase: 'ready', count: options.count() }
    if (downloading) return { version: release.version, phase: 'downloading' }
    if (retrying) return { version: release.version, phase: 'retrying' }
    if (unsupported) return { version: release.version, phase: 'unsupported' }
    return { version: release.version, phase: 'manual', ...(reason && { reason }) }
  }

  return {
    start: () => started ??= start(),
    check,
    status,
    openPage: (onlyPage = false) => release && !ending && (opening ??= openLatestPage(onlyPage).finally(() => { opening = undefined })),
    restart(visibleCount: number) {
      if (!apply || restarting || ending) return
      const count = options.count()
      if (count > visibleCount) {
        options.changed()
        options.confirmRestart?.(count)
        return
      }
      restarting = true
      options.quit()
    },
    isRestarting: () => restarting,
    cancelRestart() { restarting = false },
    installOnQuit() {
      if (ending) return
      ending = true
      clearTimeout(timer)
      clearTimeout(nextCheck)
      retrying = false
      const swap = apply
      apply = undefined
      if (!swap) return
      try {
        swap()
      } catch (error) {
        reason = error instanceof Error ? error.message : installFailed
      }
      // On failure reopen the intact version so About can explain the fallback.
      if (restarting) options.relaunch()
    }
  }
}
