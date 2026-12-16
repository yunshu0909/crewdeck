import { createWriteStream } from 'node:fs'
import type { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { RetryableUpdateDownload } from './release-update'

const releaseHosts = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'])
const maxRedirects = 5

/**
 * Opens one download. Before following any redirect it must call `redirect(next)` and give up
 * with the returned error instead of connecting. Aborting `signal` at any time, also after the
 * response headers, must cancel the underlying request. Crewdeck passes Electron's net (system proxy).
 */
export type ReleaseTransport = (url: string, options: {
  signal: AbortSignal
  redirect: (next: string) => Error | undefined
}) => Promise<{ status: number; body: Readable }>

/** Downloads an anonymous GitHub Release asset. Every redirected URL is checked before connecting. */
export async function downloadReleaseAsset(
  asset: string, file: string, transport: ReleaseTransport, localFixture?: string
): Promise<void> {
  const first = new URL(localFixture ?? asset)
  const invalid = (url: URL) => {
    const local = !!localFixture && url.origin === first.origin && url.protocol === 'http:' && url.hostname === '127.0.0.1'
    const official = !localFixture && url.protocol === 'https:' && !url.port && releaseHosts.has(url.hostname)
    return (!local && !official) || !!url.username || !!url.password
  }
  if (invalid(first)) throw new Error('无效的新版下载地址')
  let refused: Error | undefined
  let hops = 0
  const redirect = (next: string) => {
    let url: URL | undefined
    try { url = new URL(next) } catch { /* Refused below. */ }
    if (!url || invalid(url)) refused = new Error('无效的新版下载地址')
    else if (++hops > maxRedirects) refused = new Error('新版下载地址跳转过多')
    return refused
  }
  const controller = new AbortController()
  // Each received chunk renews the deadline, including on a slow but active connection.
  const idle = setTimeout(() => controller.abort(), 30_000)
  try {
    const response = await transport(first.href, { signal: controller.signal, redirect })
    if (response.status !== 200) {
      response.body.destroy()
      throw new RetryableUpdateDownload()
    }
    idle.refresh()
    response.body.on('data', () => idle.refresh())
    await pipeline(response.body, createWriteStream(file, { flags: 'wx', mode: 0o600 }), { signal: controller.signal })
  } catch (error) {
    // Timeout, non-200 or a failed write: cancel the connection itself, not only our reader.
    controller.abort()
    if (refused) throw refused
    // Errors on the open file descriptor can report a write syscall without a path.
    const failure = error as NodeJS.ErrnoException | undefined
    if (failure?.path === file || failure?.syscall === 'write' || failure?.syscall === 'writev') throw error
    throw new RetryableUpdateDownload()
  } finally {
    clearTimeout(idle)
  }
}
