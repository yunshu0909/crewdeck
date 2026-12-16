import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { promisify } from 'node:util'
import identity from '../shared/mac-signing.json'
import { downloadReleaseAsset, type ReleaseTransport } from './release-download'
import { IncompatibleUpdate, RetryableUpdateDownload, installFailed, isNewerVersion, releasePage, type Release } from './release-update'

const exec = promisify(execFile)
const requirement = `identifier "${identity.bundleId}" and certificate leaf = H"${identity.signingFingerprint}"`
const signatureFailed = '无法验证新版签名或版本'
const stagePrefix = '.crewdeck-update-'

type FileIdentity = { dev: number; ino: number }
type Receipt = {
  stage: string
  before: FileIdentity
  version: string
  page: string
  attempted: boolean
}
type Swap = (installed: string, replacement: string) => void
type Shell = (file: string, args: string[]) => Promise<{ stdout: string; stderr: string }>

function swapBridge(resources: string): Swap | undefined {
  try {
    const addon = path.join(resources, '../Frameworks/CrewdeckNotifications.node')
    const bridge = createRequire(import.meta.url)(addon) as { swapAppBundles?: Swap }
    return bridge.swapAppBundles
  } catch {
    return undefined
  }
}

function matches(file: string, expected: FileIdentity): boolean {
  const actual = fs.lstatSync(file, { throwIfNoEntry: false })
  return !!actual?.isDirectory() && actual.dev === expected.dev && actual.ino === expected.ino
}

function spaceError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return (error as NodeJS.ErrnoException).code === 'ENOSPC' || /no space left on device/i.test(error.message)
}

function systemVersionAtLeast(current: string, minimum: string): boolean {
  const parts = (s: string) => /^\d+(?:\.\d+){0,2}$/.test(s) ? s.split('.').map(Number) : undefined
  const installed = parts(current)
  const required = parts(minimum)
  if (!installed || !required) return false
  for (let i = 0; i < 3; i++) {
    const difference = (installed[i] ?? 0) - (required[i] ?? 0)
    if (difference !== 0) return difference > 0
  }
  return true
}

async function command(file: string, args: string[]) {
  return exec(file, args, { timeout: 90_000, env: { ...process.env, LC_ALL: 'C' } })
}

export async function verifyUpdate(
  installed: string, replacement: string, current: string, version: string,
  arch: string, system: string, run: Shell = command
): Promise<void> {
  const plist = (bundle: string, key: string) => run('/usr/bin/plutil', [
    '-extract', key, 'raw', path.join(bundle, 'Contents/Info.plist')
  ]).then(({ stdout }) => stdout.trim())
  async function verify(bundle: string) {
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', `-R=${requirement}`, bundle])
    if (await plist(bundle, 'CFBundleIdentifier') !== identity.bundleId) throw new Error(signatureFailed)
    const { stdout } = await run('/usr/bin/codesign', ['-d', '-r-', bundle])
    const requirementLine = stdout.split('\n').find((line) => line.startsWith('designated => '))
    if (!requirementLine) throw new Error(signatureFailed)
    return requirementLine
  }

  try {
    if (!isNewerVersion(version, current) ||
        await verify(installed) !== await verify(replacement) ||
        await plist(installed, 'CFBundleShortVersionString') !== current ||
        await plist(replacement, 'CFBundleShortVersionString') !== version ||
        await plist(replacement, 'CFBundleExecutable') !== 'Crewdeck') throw new Error(signatureFailed)
  } catch {
    throw new Error(signatureFailed)
  }

  const binary = path.join(replacement, 'Contents/MacOS/Crewdeck')
  try {
    const { stdout } = await run('/usr/bin/file', ['-b', binary])
    const expectedArch = arch === 'x64' ? 'x86_64' : arch === 'arm64' ? 'arm64' : undefined
    if (!expectedArch || !stdout.includes('Mach-O') || !stdout.match(/\b(?:arm64|x86_64)\b/g)?.includes(expectedArch) ||
        !systemVersionAtLeast(system, await plist(replacement, 'LSMinimumSystemVersion'))) throw new IncompatibleUpdate()
  } catch {
    throw new IncompatibleUpdate()
  }
}

type InstallerOptions = {
  executable: string
  resources: string
  state: string
  version: string
  arch: string
  system: string
  localFixture?: string
  /** Electron net in the app, so downloads follow the system proxy. */
  transport: ReleaseTransport
  swap?: Swap
  verify?: typeof verifyUpdate
}

/** Stage on the target volume. A receipt is used for cleanup and reporting, never to repeat an exchange. */
export function createMacInstaller(options: InstallerOptions) {
  const { state, version, arch, system } = options
  const installed = path.resolve(options.executable, '../../..')
  const parent = path.dirname(installed)
  if (!installed.endsWith('.app') || path.join(installed, 'Contents/MacOS/Crewdeck') !== options.executable ||
      installed.includes('/AppTranslocation/')) return
  const swap = options.swap ?? swapBridge(options.resources)
  const receiptPath = path.join(state, `update-${createHash('sha256').update(installed).digest('hex')}.json`)
  const replacementOf = (stage: string) => path.join(stage, 'extracted/Crewdeck.app')

  function clearStage(stage: string) {
    try { fs.rmSync(stage, { recursive: true, force: true }) } catch { /* Retain for later cleanup. */ }
  }

  function recover(): Release | undefined {
    try {
      const record = JSON.parse(fs.readFileSync(receiptPath, 'utf8')) as Receipt
      if (path.dirname(record.stage) !== parent || !/^\.crewdeck-update-[a-z0-9]{6}$/i.test(path.basename(record.stage))) return
      const oldStillInstalled = matches(installed, record.before)
      if (!record.attempted || oldStillInstalled ||
          (matches(replacementOf(record.stage), record.before) && !isNewerVersion(record.version, version))) {
        clearStage(record.stage)
      }
      if (record.attempted && oldStillInstalled && isNewerVersion(record.version, version) &&
          [releasePage(record.version), releasePage('v' + record.version)].includes(record.page)) {
        return { version: record.version, page: record.page }
      }
      fs.rmSync(receiptPath, { force: true })
    } catch {
      // A missing or unreadable record cannot authorize a replacement.
    }
  }

  async function prepare(release: Release): Promise<() => void> {
    if (!swap || !release.asset) throw new Error('这份安装无法自动替换')
    let stage: string | undefined
    let reason = '无法在现有应用旁准备新版'
    try {
      if (fs.realpathSync(installed) !== installed) throw new Error(reason)
      const { dev, ino } = fs.lstatSync(installed)
      const before = { dev, ino }
      stage = fs.mkdtempSync(path.join(parent, stagePrefix))
      const record: Receipt = { stage, before, version: release.version, page: release.page, attempted: false }
      fs.mkdirSync(state, { recursive: true })
      fs.writeFileSync(receiptPath, JSON.stringify(record), { mode: 0o600 })
      const zip = path.join(stage, 'release.zip')
      reason = '新版下载失败'
      await downloadReleaseAsset(release.asset, zip, options.transport, options.localFixture)
      reason = '无法解开新版安装包'
      const replacement = replacementOf(stage)
      fs.mkdirSync(path.dirname(replacement))
      await command('/usr/bin/tar', ['-xf', zip, '-C', path.dirname(replacement)])
      fs.unlinkSync(zip)

      reason = signatureFailed
      const stat = fs.lstatSync(replacement)
      if (!stat.isDirectory()) throw new Error(reason)
      try {
        await (options.verify ?? verifyUpdate)(installed, replacement, version, release.version, arch, system)
      } catch (error) {
        if (error instanceof Error) reason = error.message
        throw error
      }
      // Reserve the attempt record on the state volume before offering the update.
      const readyReceipt = receiptPath + '.next'
      fs.writeFileSync(readyReceipt, JSON.stringify({ ...record, attempted: true }), { mode: 0o600 })
      return () => {
        try {
          fs.renameSync(readyReceipt, receiptPath)
          if (!matches(installed, before) || !matches(replacement, stat)) throw new Error(installFailed)
          swap(installed, replacement)
        } catch (error) {
          console.warn('[crewdeck] 自动替换失败', error instanceof Error ? error.message : error)
          throw new Error(installFailed)
        }
      }
    } catch (error) {
      if (stage) clearStage(stage)
      if (error instanceof RetryableUpdateDownload || error instanceof IncompatibleUpdate) throw error
      throw new Error(spaceError(error) ? '磁盘空间不足，无法准备新版' : reason)
    }
  }

  return {
    previousFailure: recover(),
    clearPreviousFailure() {
      try { fs.rmSync(receiptPath, { force: true }) } catch { /* Recovery can retry on the next launch. */ }
    },
    prepare
  }
}
