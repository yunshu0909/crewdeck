import type { ReleaseUpdateStatus } from '../shared/types'

const repo = 'yunshu0909/crewdeck'
const latestEndpoint = 'https://api.github.com/repos/' + repo + '/releases/latest'
const latestPage = `https://github.com/${repo}/releases/latest`
const failedCheckInterval = 10 * 60_000
const maxRetries = 3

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
export function createReleaseCheck(currentVersion: string, request: typeof fetch = fetch, arch: string = process.arch) {
  let pending: Promise<Release | undefined> | undefined
  let latest: Promise<Release | undefined> | undefined

  async function check(): Promise<Release | undefined> {
    try {
      if (!versionParts(currentVersion)) return
      const response = await request(latestEndpoint, {
        headers: { Accept: 'application/vnd.github+json' },
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(5000)
      })
      if (!response.ok) return
      const release = await response.json() as {
        tag_name?: unknown; draft?: unknown; prerelease?: unknown; assets?: unknown
      } | null
      if (!release || release.draft || release.prerelease || typeof release.tag_name !== 'string') return

      const tag = release.tag_name
      const version = tag.replace(/^v/, '')
      if (!isNewerVersion(version, currentVersion)) return
      const result = { version, page: releasePage(tag) }
      if (!Array.isArray(release.assets)) return result
      const asset = findAsset(release.assets, tag, version, arch)
      return asset ? { ...result, asset } : { ...result, noMatchingAsset: true }
    } catch {
      // Offline, timed out or unusable response: allow Crewdeck to carry on normally.
      return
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

type UpdateOptions = {
  lookup: (refresh?: boolean) => Promise<Release | undefined>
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
}

export function createAutoUpdate(options: UpdateOptions) {
  let started: Promise<void> | undefined
  let checking: Promise<Release | undefined> | undefined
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

  function lookup(refresh = false) {
    return checking ??= options.lookup(refresh).catch(() => undefined).finally(() => { checking = undefined })
  }

  function adopt(candidate: Release | undefined): boolean {
    if (!candidate || (release && !isNewerVersion(candidate.version, release.version))) return false
    if (previousFailure) {
      options.clearPreviousFailure?.()
      previousFailure = undefined
    }
    release = candidate
    retries = 0
    return true
  }

  function schedule(delay: number, retry: boolean) {
    clearTimeout(timer)
    retrying = retry
    timer = setTimeout(() => { void refreshAfterFailure(retry) }, delay)
    timer.unref?.()
  }

  async function refreshAfterFailure(retry: boolean) {
    const candidate = await lookup(true)
    if (ending || opening || downloading || apply) return
    if (adopt(candidate) || retry) await prepare()
    else schedule(failedCheckInterval, false)
  }

  async function start() {
    const candidate = await lookup()
    if (ending || opening) return
    if (adopt(candidate)) await prepare()
    else if (release) schedule(failedCheckInterval, false)
  }

  async function prepare(): Promise<void> {
    if (ending || downloading || apply || !release) return
    clearTimeout(timer)
    retrying = false
    reason = release.noMatchingAsset ? '没有适合这台 Mac 的新版安装包' : undefined
    if (!options.prepare || !release.asset) {
      schedule(failedCheckInterval, false)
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
      if (error instanceof RetryableUpdateDownload && retries < maxRetries) {
        schedule((options.retryDelay ?? 60_000) * 2 ** retries, true)
        retries++
      } else {
        schedule(failedCheckInterval, false)
      }
    } finally {
      downloading = false
      if (!ending) options.changed()
    }
  }

  async function openLatestPage() {
    const candidate = await lookup(true)
    if (ending) return
    // If the app is offline, let the browser resolve GitHub's current release.
    const opened = options.openPage(candidate?.page ?? latestPage)
    if (!downloading && !apply && release) {
      if (!adopt(candidate) && candidate?.version === release.version) release = candidate
      retries = 0
      void prepare()
    }
    return opened
  }

  function status(): ReleaseUpdateStatus | undefined {
    if (!release) return
    if (apply) return { version: release.version, phase: 'ready', count: options.count() }
    if (downloading) return { version: release.version, phase: 'downloading' }
    if (retrying) return { version: release.version, phase: 'retrying' }
    return { version: release.version, phase: 'manual', ...(reason && { reason }) }
  }

  return {
    start: () => started ??= start(),
    status,
    openPage: () => release && !ending && (opening ??= openLatestPage().finally(() => { opening = undefined })),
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
