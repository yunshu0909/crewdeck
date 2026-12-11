import { createWriteStream } from 'node:fs'
import { get as getHttp, type IncomingMessage } from 'node:http'
import { get as getHttps } from 'node:https'
import { pipeline } from 'node:stream/promises'
import { RetryableUpdateDownload } from './release-update'

const releaseHosts = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'])

/** Downloads an anonymous GitHub Release asset. Every redirected URL is checked before connecting. */
export async function downloadReleaseAsset(asset: string, file: string, localFixture?: string): Promise<void> {
  const first = new URL(localFixture ?? asset)
  let url = first
  for (let hop = 0; hop < 6; hop++) {
    const local = !!localFixture && url.origin === first.origin && url.protocol === 'http:' && url.hostname === '127.0.0.1'
    const official = !localFixture && url.protocol === 'https:' && !url.port && releaseHosts.has(url.hostname)
    if ((!local && !official) || url.username || url.password) throw new Error('无效的新版下载地址')
    const get = local ? getHttp : getHttps
    const controller = new AbortController()
    // Each received chunk renews the deadline, including on a slow but active connection.
    const idle = setTimeout(() => controller.abort(), 30_000)
    try {
      const response = await new Promise<IncomingMessage>((resolve, reject) => {
        const request = get(url, { signal: controller.signal }, resolve)
        request.on('error', reject)
      })
      const status = response.statusCode ?? 0
      if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
        response.destroy()
        url = new URL(response.headers.location, url)
        continue
      }
      if (status !== 200) {
        response.destroy()
        throw new RetryableUpdateDownload()
      }
      idle.refresh()
      response.on('data', () => idle.refresh())
      await pipeline(response, createWriteStream(file, { flags: 'wx', mode: 0o600 }), { signal: controller.signal })
      return
    } catch (error) {
      // Errors on the open file descriptor can report a write syscall without a path.
      const failure = error as NodeJS.ErrnoException | undefined
      if (failure?.path === file || failure?.syscall === 'write' || failure?.syscall === 'writev') throw error
      throw new RetryableUpdateDownload()
    } finally {
      clearTimeout(idle)
    }
  }
  throw new Error('新版下载地址跳转过多')
}
