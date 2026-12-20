#!/usr/bin/env node
// 从源码安装：macOS 13 或更新版本，Node.js 22.12.0 或更新版本（含 npm）。
// 在源码目录运行 npm ci 和 npm run pack，打开 dist/Crewdeck.app。首次打包需要下载 Electron 应用壳。
// 要启用系统通知和程序坞数字，打包前先装 Xcode 命令行工具（xcode-select --install），
// 并使用带 Node-API 头文件的 Node.js，或把 CREWDECK_NODE_INCLUDE 指到头文件目录。
// 没有固定证书时使用临时签名，换新版后系统可能重新问授权。
// 从 GitHub Releases 安装：下载适合 Mac 芯片的 ZIP，解压后打开应用。无需 Node.js、开发工具或本机签名证书。
// 下载包的首次放行和升级步骤见随同发布的 Release.md。制作发布 ZIP 另需可用的 Git 和定版源码。
// 用法：node scripts/pack-app.mjs [--out 目录（默认 dist）] [--no-build] [--install [--restart] | --release]
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = fileURLToPath(new URL('..', import.meta.url))
const argv = process.argv.slice(2)
const flag = (n) => argv.includes(n)
const outIdx = argv.indexOf('--out')
const outDir = path.resolve(outIdx >= 0 ? argv[outIdx + 1] : path.join(REPO, 'dist'))
const release = flag('--release')
if (flag('--restart') && !flag('--install')) fail('--restart 只能和 --install 一起用。')
const version = fs.readFileSync(path.join(REPO, 'VERSION'), 'utf8').trim()
// 同名的新证书也会被 macOS 当成不同的签名身份。
const { bundleId, signingName, signingFingerprint } = JSON.parse(fs.readFileSync(path.join(REPO, 'src/shared/mac-signing.json'), 'utf8'))
const executableName = 'Crewdeck'

function fail(message) {
  console.error(`✗ ${message}`)
  process.exit(1)
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: REPO, encoding: 'utf8', ...opts })
  if (r.status !== 0) {
    console.error(`✗ ${cmd} ${args.join(' ')}\n${r.stdout ?? ''}${r.stderr ?? ''}`)
    process.exit(1)
  }
  return r.stdout
}

function chooseSigningIdentity() {
  const r = spawnSync('/usr/bin/security', ['find-identity', '-p', 'codesigning'], { encoding: 'utf8' })
  if (r.status !== 0) fail(`无法从钥匙串检查「${signingName}」代码签名身份。`)
  const matching = r.stdout.split('\n').some((line) => {
    const identity = /^\s*\d+\)\s+([0-9A-F]{40}) "([^"]+)"(?: \(([^)]+)\))?\s*$/i.exec(line)
    // 自签证书可以给本机应用签名，即使不受系统分发策略信任。
    return identity?.[1].toUpperCase() === signingFingerprint && identity[2] === signingName &&
      (!identity[3] || identity[3] === 'CSSMERR_TP_NOT_TRUSTED')
  })
  if (matching) return signingFingerprint
  console.warn(`⚠ 找不到原「${signingName}」，将使用临时签名。没有固定证书，换新版后系统可能重新问授权。`)
  return '-'
}

function hasDeveloperDirectory() {
  return spawnSync('/usr/bin/xcode-select', ['-p']).status === 0
}

function readReleaseNotes() {
  if (flag('--install') || flag('--no-build')) fail('发布打包必须重新构建，不能同时指定 --install 或 --no-build。')
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) fail('VERSION 必须是三段数字的定版版本号。')
  const found = spawnSync('/usr/bin/which', ['git'], { encoding: 'utf8' })
  const git = found.stdout?.trim()
  if (found.status !== 0 || !git || (fs.realpathSync(git) === '/usr/bin/git' && !hasDeveloperDirectory())) {
    fail('制作发布 ZIP 需要可用的 Git 来核对定版提交。请先安装 Git 或 Xcode 命令行工具。')
  }
  if (run(git, ['status', '--porcelain']).trim()) fail('请从干净的定版工作目录打包。')
  const finalized = run(git, ['log', '-1', '--format=%H', '--', 'VERSION']).trim()
  const diff = spawnSync(git, ['diff', '--quiet', finalized, 'HEAD', '--'], { cwd: REPO })
  if (!finalized || diff.status !== 0) fail(`当前文件和 ${version} 的定版提交不一致，请切到该版定版提交后打包。`)
  const changelog = fs.readFileSync(path.join(REPO, '更新日志.md'), 'utf8')
  const section = changelog.split(/^## /m).find((entry) => entry.startsWith(`${version} · `))
  const notes = section?.slice(section.indexOf('\n') + 1).trim()
  if (!notes) fail(`更新日志里缺少 ${version} 的定版说明。`)
  return notes
}

const releaseNotes = release ? readReleaseNotes() : undefined
const identity = chooseSigningIdentity()
if (!flag('--no-build')) run(process.execPath, [path.join(REPO, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js'), 'build'])
if (!fs.existsSync(path.join(REPO, 'out', 'main', 'index.js'))) {
  console.error('✗ 还没构建（out/ 不在）：去掉 --no-build 再跑')
  process.exit(1)
}

const final = path.join(outDir, 'Crewdeck.app')
fs.mkdirSync(outDir, { recursive: true })
// 先在旁边的临时位置打好、签好，最后一步才换上去：中途失败或被打断，原来那份不受影响
const work = fs.mkdtempSync(path.join(outDir, '.crewdeck-pack-'))
const app = path.join(work, 'Crewdeck.app')
const scratch = [work]
process.on('exit', () => scratch.forEach((d) => fs.rmSync(d, { recursive: true, force: true }))) // 不管成没成，临时的都收拾掉
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => process.exit(130)) // 按 Ctrl-C 取消也走上面的收拾
const electronDir = path.join(REPO, 'node_modules', 'electron')
const electronApp = path.join(electronDir, 'dist', 'Electron.app')
// npm ci 只装 Electron 的 npm 包，应用壳在首次使用时由 Electron 的安装器下载。
if (!fs.existsSync(path.join(electronApp, 'Contents', 'MacOS', 'Electron'))) {
  console.log('· 正在准备 Electron 应用壳，首次打包需要下载。')
  run(process.execPath, [path.join(electronDir, 'install.js')])
}
// ditto 保留应用壳里的链接和权限
run('/usr/bin/ditto', [electronApp, app])

// 程序：构建结果、模板、一份只写入口的 package.json（运行时不需要 node_modules，React 已打进页面里）
const res = path.join(app, 'Contents', 'Resources')
const appDir = path.join(res, 'app')
fs.mkdirSync(appDir, { recursive: true })
fs.cpSync(path.join(REPO, 'out'), path.join(appDir, 'out'), { recursive: true })
fs.cpSync(path.join(REPO, 'templates'), path.join(appDir, 'templates'), { recursive: true })
// 更新内容（#113）：更新后弹卡和设置「关于」都读这份，不另写一份
fs.cpSync(path.join(REPO, '更新日志.md'), path.join(appDir, '更新日志.md'))
// 复制的时候正好碰上别处在重新构建（会先清空 out/），包里就缺页面：缺了就停，不出一个打不开的包
for (const f of ['out/main/index.js', 'out/preload/index.cjs', 'out/renderer/index.html', 'out/renderer/settings.html'])
  if (!fs.existsSync(path.join(appDir, f))) {
    console.error(`✗ 包里缺 ${f}（复制时可能正赶上重新构建）：等构建完再打一次`)
    process.exit(1)
  }
fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ name: 'crewdeck', productName: 'Crewdeck', version, main: 'out/main/index.js' }, null, 2) + '\n')
fs.rmSync(path.join(res, 'default_app.asar'), { force: true })

// 图标：从 assets/crewdeck-icon.png 生成 .icns
const iconset = fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-icon-')) + '/crewdeck.iconset'
scratch.push(path.dirname(iconset))
fs.mkdirSync(iconset)
const src = path.join(REPO, 'assets', 'crewdeck-icon.png')
for (const s of [16, 32, 128, 256, 512]) {
  run(process.env.PACK_SIPS || '/usr/bin/sips', ['-z', String(s), String(s), src, '--out', path.join(iconset, `icon_${s}x${s}.png`)])
  run(process.env.PACK_SIPS || '/usr/bin/sips', ['-z', String(s * 2), String(s * 2), src, '--out', path.join(iconset, `icon_${s}x${s}@2x.png`)])
}
run('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', path.join(res, 'crewdeck.icns')])
fs.rmSync(path.dirname(iconset), { recursive: true, force: true })

// 名字、编号、版本、图标
const plist = path.join(app, 'Contents', 'Info.plist')
const set = (k, v) => run('/usr/bin/plutil', ['-replace', k, '-string', v, plist])
// Electron 把仍叫 Electron 的主程序当成开发壳，即使包里装了 Crewdeck。
const macOS = path.join(app, 'Contents', 'MacOS')
const executable = path.join(macOS, executableName)
fs.renameSync(path.join(macOS, 'Electron'), executable)
set('CFBundleExecutable', executableName)
set('CFBundleName', 'Crewdeck')
set('CFBundleDisplayName', 'Crewdeck')
set('CFBundleIdentifier', bundleId)
set('CFBundleShortVersionString', version)
set('CFBundleVersion', version)
set('CFBundleIconFile', 'crewdeck.icns')
const minimumMacOS = run('/usr/bin/plutil', ['-extract', 'LSMinimumSystemVersion', 'raw', plist]).trim()

// file 是 macOS 自带工具，lipo 则需要开发工具，不能用于缺工具时的打包。
const binary = run('/usr/bin/file', ['-b', executable])
const architectures = [...new Set(binary.match(/\b(?:arm64|x86_64)\b/g))].sort()
if (!architectures.length) fail('无法识别打包后的 Mac 架构。')

function buildNotificationAddon() {
  const include = process.env.CREWDECK_NODE_INCLUDE
    || path.resolve(path.dirname(fs.realpathSync(process.execPath)), '../include/node')
  const headers = ['node_api.h', 'node_api_types.h', 'js_native_api.h', 'js_native_api_types.h']
  const sdk = ['--sdk', 'macosx']
  // 未安装开发工具时先返回，避免直接运行 xcrun 跳出开发工具安装窗口。
  const hasTools = hasDeveloperDirectory()
    && spawnSync('/usr/bin/xcrun', [...sdk, '--find', 'clang++']).status === 0
    && spawnSync('/usr/bin/xcrun', [...sdk, '--show-sdk-path']).status === 0
  const hasHeaders = headers.every((header) => fs.existsSync(path.join(include, header)))
  if (!hasTools || !hasHeaders) {
    if (!hasTools) console.warn('⚠ 找不到 Xcode 命令行工具。')
    if (!hasHeaders) console.warn('⚠ 找不到完整的 Node-API 头文件，可用 CREWDECK_NODE_INCLUDE 指定头文件目录。')
    console.warn('⚠ 将跳过通知模块。装了 Xcode 命令行工具并提供 Node-API 头文件后重新打包，才有系统通知授权和程序坞数字。')
    return undefined
  }

  // 从主应用身份查询权限，所以原生模块随应用按当前架构编译。
  const addon = path.join(app, 'Contents', 'Frameworks', 'CrewdeckNotifications.node')
  run('/usr/bin/xcrun', [...sdk, 'clang++', '-std=c++17', '-shared', '-fobjc-arc', '-fblocks', '-undefined', 'dynamic_lookup',
    ...architectures.flatMap((arch) => ['-arch', arch]),
    `-mmacosx-version-min=${minimumMacOS}`, '-I', include, '-framework', 'AppKit', '-framework', 'UserNotifications',
    path.join(REPO, 'src/main/native/notification-permission.mm'), '-o', addon])
  return addon
}

const addon = buildNotificationAddon()
run('/usr/bin/codesign', ['--force', '--deep', '--sign', identity, ...(addon ? [addon] : []), app])
const requirement = `identifier "${bundleId}"` + (identity === '-' ? '' : ` and certificate leaf = H"${signingFingerprint}"`)
run('/usr/bin/codesign', ['--verify', '--deep', '--strict', `-R=${requirement}`, app])
if (identity !== '-') console.log(`· 用本机证书签名并核验：${signingName}`)

/** 把打好的包换到目标位置：先放到目标旁边，再整个换名字顶替；旧的最后才删。 */
function swapInto(source, target, beforeReplace) {
  const dir = path.dirname(target)
  const staged = fs.mkdtempSync(path.join(dir, '.crewdeck-new-'))
  scratch.push(staged)
  const old = path.join(staged, 'previous')
  const next = path.join(staged, path.basename(source))
  try {
    // 同一个文件夹里（打包的临时位置就在输出目录下）直接挪过去，不再复制一份占空间
    if (path.dirname(source) === work) fs.renameSync(source, next)
    else {
      run('/usr/bin/ditto', [source, next])
      run('/usr/bin/codesign', ['--verify', '--deep', '--strict', `-R=${requirement}`, next])
    }
    beforeReplace?.()
    if (fs.existsSync(target)) fs.renameSync(target, old)
    fs.renameSync(next, target)
  } catch (err) {
    if (!fs.existsSync(target) && fs.existsSync(old)) fs.renameSync(old, target) // 换的时候出错：把旧的放回去
    throw err
  } finally {
    fs.rmSync(staged, { recursive: true, force: true })
  }
}

if (releaseNotes) {
  const arch = { arm64: 'arm64', x86_64: 'x64', 'arm64 x86_64': 'universal' }[architectures.join(' ')]
  if (!arch) fail(`无法识别打包后的 Mac 架构：${architectures}`)
  const name = `Crewdeck-${version}-macOS-${arch}`
  const artifacts = path.join(work, name)
  fs.mkdirSync(artifacts)
  run('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, path.join(artifacts, `${name}.zip`)])
  fs.writeFileSync(path.join(artifacts, 'Release.md'), [
    `# Crewdeck ${version}`, '', '## 这版改了什么', '', releaseNotes, '', '## 安装或更新', '',
    `- 需要 macOS ${minimumMacOS} 或更新版本。下载好的应用无需 Node.js、Xcode 命令行工具或本机签名证书。`,
    `- 下载 ${name}.zip（${{ arm64: 'Apple 芯片', x64: 'Intel 芯片', universal: 'Apple 芯片或 Intel 芯片' }[arch]}），双击解压。`,
    '- 等手头的员工任务结束后退出 Crewdeck，把解出来的 Crewdeck.app 拖进「应用程序」。已有旧版时选「替换」，然后打开新版。',
    '- 若 macOS 拦住首次打开，确认 ZIP 来自本 Release 后，在「系统设置 → 隐私与安全性」里为 Crewdeck 点「仍要打开」。',
    ...(identity === '-' ? ['- 此包使用临时签名，换新版后系统可能重新问授权。'] : []),
    ...(addon ? [] : ['- 此包未包含系统通知和程序坞数字。应用内未读提醒照常。']), ''
  ].join('\n'))
  swapInto(artifacts, path.join(outDir, name))
  console.log(`✓ 发布包和说明已生成：${path.join(outDir, name)}`)
  process.exit(0)
}

const target = '/Applications/Crewdeck.app'
// 输出目录就是「应用程序」（不管写成大写小写、经不经过链接）：只放一次
const same = (() => {
  try {
    return fs.realpathSync.native(outDir) === fs.realpathSync.native('/Applications')
  } catch {
    fail('无法确认输出目录是否为「应用程序」，未替换旧版。请检查目录权限。')
  }
})()
// 旧进程还在时换掉可执行文件，会让 macOS 收回它读写文稿的权限。查不清也不换。
function processExists(match, pattern) {
  // 从员工或帮手运行时，Crewdeck 本身可能是祖先进程，macOS 默认会把它排除。
  const { status } = spawnSync('/usr/bin/pgrep', ['-a', match, pattern])
  if (status !== 0 && status !== 1) fail('查不到 Crewdeck 的运行状态，没装进去。请确认退出后重试。')
  return status === 0
}

function running() {
  // 主进程退出后包内的 Electron Helper 可能还在收尾。
  return processExists('-x', executableName) || processExists('-f', '^/Applications/Crewdeck\\.app/Contents/')
}

function requireStopped() {
  if (running()) fail('Crewdeck 还开着，没装进去。请先退出再安装，或在终端运行 npm run pack:install -- --restart 自动退出、换上并重新打开。')
}

if (!same) {
  swapInto(app, final)
  console.log(`✓ 打好了：${final}（Crewdeck ${version}）`)
}
if (same || flag('--install')) {
  if (flag('--restart') && running()) {
    // 只请求正常退出，取消退出或超时都保留旧版。
    run('/usr/bin/osascript', ['-e', `if application id "${bundleId}" is running then tell application id "${bundleId}" to quit`], { timeout: 30000 })
    const deadline = Date.now() + 30000
    while (running()) {
      if (Date.now() >= deadline) fail('Crewdeck 还没退出，没装进去。请退出后重试。')
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200)
    }
  } else requireStopped()
  // 复制期间可能又被打开，换名字前再查一次。输出目录就是「应用程序」时也走这道检查。
  swapInto(same ? app : final, target, requireStopped)
  console.log(`✓ 装进「应用程序」：${target}`)
  if (flag('--restart')) run('/usr/bin/open', [target])
}
