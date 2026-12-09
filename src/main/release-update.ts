const repo = 'yunshu0909/crewdeck'
const latestEndpoint = 'https://api.github.com/repos/' + repo + '/releases/latest'

function versionParts(value: string): bigint[] | undefined {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)) return
  return value.split('.').map((part) => BigInt(part))
}

/** One public lookup per process, shared by the startup window and About. */
export function createReleaseCheck(currentVersion: string, request: typeof fetch = fetch) {
  let pending: Promise<{ version: string; page: string } | undefined>

  async function check() {
    try {
      const current = versionParts(currentVersion)
      if (!current) return
      const response = await request(latestEndpoint, {
        headers: { Accept: 'application/vnd.github+json' },
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(5000)
      })
      if (!response.ok) return
      const release = await response.json() as { tag_name?: unknown; draft?: unknown; prerelease?: unknown } | null
      if (!release || release.draft || release.prerelease || typeof release.tag_name !== 'string') return

      const tag = release.tag_name
      const version = tag.replace(/^v/, '')
      const next = versionParts(version)
      if (!next) return
      const changed = next.findIndex((part, index) => part !== current[index])
      if (changed < 0 || next[changed]! < current[changed]!) return
      return { version, page: 'https://github.com/' + repo + '/releases/tag/' + tag }
    } catch {
      // Offline, timed out or unusable response: allow Crewdeck to carry on normally.
      return
    }
  }

  return () => pending ??= check()
}
