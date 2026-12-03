#!/usr/bin/env node
// 打一个本机用的 Crewdeck.app：拿 Electron 自带的应用壳，换上 Crewdeck 的名字、图标，把构建好的程序和模板放进去，重新签名（本机自签，不公证）。
// 用法：node scripts/pack-app.mjs [--out 目录（默认 dist）] [--no-build] [--install（装进「应用程序」）]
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

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: REPO, encoding: 'utf8', ...opts })
  if (r.status !== 0) {
    console.error(`✗ ${cmd} ${args.join(' ')}\n${r.stdout ?? ''}${r.stderr ?? ''}`)
    process.exit(1)
  }
  return r.stdout
}

if (!flag('--no-build')) run(process.execPath, [path.join(REPO, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js'), 'build'])
if (!fs.existsSync(path.join(REPO, 'out', 'main', 'index.js'))) {
  console.error('✗ 还没构建（out/ 不在）：去掉 --no-build 再跑')
  process.exit(1)
}

const version = fs.readFileSync(path.join(REPO, 'VERSION'), 'utf8').trim()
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
set('CFBundleIdentifier', 'local.crewdeck.app')
set('CFBundleShortVersionString', version)
set('CFBundleVersion', version)
set('CFBundleIconFile', 'crewdeck.icns')

// 改了内容要重新签名，不然系统不肯打开。
// 钥匙串里有「Crewdeck Local Signing」这张本机代码签名证书（或 CREWDECK_SIGN_IDENTITY 指了别的名字）就用它签：
// 系统按「这个名字 + 这张证书」认 Crewdeck，装新版后完全磁盘访问这些权限还在。没有就照旧临时签名（每次打包系统都当成新应用）。
function signIdentity() {
  const want = process.env.CREWDECK_SIGN_IDENTITY || 'Crewdeck Local Signing'
  const r = spawnSync('/usr/bin/security', ['find-identity', '-p', 'codesigning'], { encoding: 'utf8' })
  return r.status === 0 && r.stdout.includes(`"${want}"`) ? want : '-'
}
const identity = signIdentity()
run('/usr/bin/codesign', ['--force', '--deep', '--sign', identity, app])
console.log(identity === '-' ? '· 用临时签名（钥匙串里没有「Crewdeck Local Signing」证书；装新版后要重新给磁盘权限）' : `· 用本机证书签名：${identity}`)

/** 把打好的包换到目标位置：先放到目标旁边，再整个换名字顶替；旧的最后才删。 */
function swapInto(target) {
  const dir = path.dirname(target)
  const staged = fs.mkdtempSync(path.join(dir, '.crewdeck-new-'))
  scratch.push(staged)
  const old = path.join(staged, 'old.app')
  try {
    // 同一个文件夹里（打包的临时位置就在输出目录下）直接挪过去，不再复制一份占空间
    if (path.dirname(path.dirname(app)) === dir) fs.renameSync(app, path.join(staged, 'Crewdeck.app'))
    else run('/usr/bin/ditto', [app, path.join(staged, 'Crewdeck.app')])
    if (fs.existsSync(target)) fs.renameSync(target, old)
    fs.renameSync(path.join(staged, 'Crewdeck.app'), target)
  } catch (err) {
    if (!fs.existsSync(target) && fs.existsSync(old)) fs.renameSync(old, target) // 换的时候出错：把旧的放回去
    throw err
  } finally {
    fs.rmSync(staged, { recursive: true, force: true })
  }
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
  swapInto(target)
}
swapInto(final)
console.log(`✓ 打好了：${final}（Crewdeck ${version}）`)

if (flag('--install')) {
  console.log(`✓ 装进「应用程序」：${target}`)
}
