#!/usr/bin/env node
// 从 Electron 应用壳打包，用 Crewdeck 固定的本机签名身份签名。
// 用法：node scripts/pack-app.mjs [--out 目录（默认 dist）] [--no-build] [--install | --release]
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
const version = fs.readFileSync(path.join(REPO, 'VERSION'), 'utf8').trim()
const bundleId = 'local.crewdeck.app'
const signingName = 'Crewdeck Local Signing'
// 现有安装包指定的公开证书指纹。同名的新证书也会被 macOS 当成不同的签名身份。
const signingFingerprint = '694CB8BE0F4B90B1CCD8747FD99314619A33EE10'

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

function requireSigningIdentity() {
  const r = spawnSync('/usr/bin/security', ['find-identity', '-p', 'codesigning'], { encoding: 'utf8' })
  if (r.status !== 0) fail(`无法从钥匙串检查「${signingName}」代码签名身份。`)
  const matching = r.stdout.split('\n').some((line) => {
    const identity = /^\s*\d+\)\s+([0-9A-F]{40}) "([^"]+)"(?: \(([^)]+)\))?\s*$/i.exec(line)
    // 自签证书可以给本机应用签名，即使不受系统分发策略信任。
    return identity?.[1].toUpperCase() === signingFingerprint && identity[2] === signingName &&
      (!identity[3] || identity[3] === 'CSSMERR_TP_NOT_TRUSTED')
  })
  if (!matching) fail(`找不到原来的「${signingName}」代码签名身份。请检查本机钥匙串中的原证书和私钥，同名新证书不能代用。`)
}

function readReleaseNotes() {
  if (flag('--install') || flag('--no-build')) fail('发布打包必须重新构建，不能同时指定 --install 或 --no-build。')
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) fail('VERSION 必须是三段数字的定版版本号。')
  if (run('/usr/bin/git', ['status', '--porcelain']).trim()) fail('请从干净的定版工作目录打包。')
  const finalized = run('/usr/bin/git', ['log', '-1', '--format=%H', '--', 'VERSION']).trim()
  const diff = spawnSync('/usr/bin/git', ['diff', '--quiet', finalized, 'HEAD', '--'], { cwd: REPO })
  if (!finalized || diff.status !== 0) fail(`当前文件和 ${version} 的定版提交不一致，请切到该版定版提交后打包。`)
  const changelog = fs.readFileSync(path.join(REPO, '更新日志.md'), 'utf8')
  const section = changelog.split(/^## /m).find((entry) => entry.startsWith(`${version} · `))
  const notes = section?.slice(section.indexOf('\n') + 1).trim()
  if (!notes) fail(`更新日志里缺少 ${version} 的定版说明。`)
  return notes
}

const releaseNotes = release ? readReleaseNotes() : undefined
requireSigningIdentity()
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
// ditto 保留应用壳里的链接和权限
run('/usr/bin/ditto', [path.join(REPO, 'node_modules', 'electron', 'dist', 'Electron.app'), app])

// 程序：构建结果、模板、一份只写入口的 package.json（运行时不需要 node_modules，React 已打进页面里）
const res = path.join(app, 'Contents', 'Resources')
const appDir = path.join(res, 'app')
fs.mkdirSync(appDir, { recursive: true })
fs.cpSync(path.join(REPO, 'out'), path.join(appDir, 'out'), { recursive: true })
fs.cpSync(path.join(REPO, 'templates'), path.join(appDir, 'templates'), { recursive: true })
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
set('CFBundleName', 'Crewdeck')
set('CFBundleDisplayName', 'Crewdeck')
set('CFBundleIdentifier', bundleId)
set('CFBundleShortVersionString', version)
set('CFBundleVersion', version)
set('CFBundleIconFile', 'crewdeck.icns')

// 权限查询必须从主应用身份发起。只在打包时用系统 SDK 编译 Node-API 模块。
const include = process.env.CREWDECK_NODE_INCLUDE
  || path.resolve(path.dirname(fs.realpathSync(process.execPath)), '../include/node')
if (!fs.existsSync(path.join(include, 'node_api.h'))) {
  console.error('✗ 找不到 Node-API 头文件，请把 CREWDECK_NODE_INCLUDE 指向包含 node_api.h 的目录')
  process.exit(1)
}
const architectures = run('/usr/bin/lipo', ['-archs', path.join(app, 'Contents', 'MacOS', 'Electron')]).trim().split(/\s+/).sort()
const addon = path.join(app, 'Contents', 'Frameworks', 'CrewdeckNotifications.node')
run('/usr/bin/xcrun', ['clang++', '-std=c++17', '-shared', '-fobjc-arc', '-fblocks', '-undefined', 'dynamic_lookup',
  ...architectures.flatMap((arch) => ['-arch', arch]),
  '-I', include, '-framework', 'AppKit', '-framework', 'UserNotifications',
  path.join(REPO, 'src/main/native/notification-permission.mm'), '-o', addon])
run('/usr/bin/codesign', ['--force', '--deep', '--sign', signingFingerprint, addon, app])
const requirement = `identifier "${bundleId}" and certificate leaf = H"${signingFingerprint}"`
run('/usr/bin/codesign', ['--verify', '--deep', '--strict', `-R=${requirement}`, app])
console.log(`· 用本机证书签名并核验：${signingName}`)

/** 把打好的包换到目标位置：先放到目标旁边，再整个换名字顶替；旧的最后才删。 */
function swapInto(source, target) {
  const dir = path.dirname(target)
  const staged = fs.mkdtempSync(path.join(dir, '.crewdeck-new-'))
  scratch.push(staged)
  const old = path.join(staged, 'previous')
  const next = path.join(staged, path.basename(source))
  try {
    // 同一个文件夹里（打包的临时位置就在输出目录下）直接挪过去，不再复制一份占空间
    if (path.dirname(path.dirname(source)) === dir) fs.renameSync(source, next)
    else run('/usr/bin/ditto', [source, next])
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
    `- 下载 ${name}.zip（${{ arm64: 'Apple 芯片', x64: 'Intel 芯片', universal: 'Apple 芯片或 Intel 芯片' }[arch]}），双击解压。`,
    '- 等手头的员工任务结束后退出 Crewdeck，把解出来的 Crewdeck.app 拖进「应用程序」。已有旧版时选「替换」，然后打开新版。',
    '- 若 macOS 拦住首次打开，确认 ZIP 来自本 Release 后，在「系统设置 → 隐私与安全性」里为 Crewdeck 点「仍要打开」。', ''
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
    return false
  }
})()
if (flag('--install') && !same) {
  // 先装进「应用程序」（从打好的那份复制），再把打好的挪到输出目录
  swapInto(app, target)
}
swapInto(app, final)
console.log(`✓ 打好了：${final}（Crewdeck ${version}）`)

if (flag('--install')) {
  console.log(`✓ 装进「应用程序」：${target}`)
}
