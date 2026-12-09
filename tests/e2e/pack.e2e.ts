import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { launch, openSettings, REPO, tmp, type Launched } from './helpers'

let L: Launched | undefined
let out: string | undefined

function pack(args: string[] = ['--no-build'], env: Record<string, string> = {}) {
  return spawnSync(process.execPath, [
    '--import', path.join(REPO, 'tests', 'fakes', 'pack-signing.mjs'),
    path.join(REPO, 'scripts', 'pack-app.mjs'), '--out', out!, ...args
  ], { cwd: REPO, encoding: 'utf8', env: { ...process.env, ...env } })
}
test.afterEach(async () => {
  await L?.app.close()
  L = undefined
  if (out) fs.rmSync(out, { recursive: true, force: true }) // 包有 250 MB，跑完就删
  out = undefined
})

test('A1 一条命令打出 Crewdeck.app：名字、图标、包里带着程序和模板；双击打开的就是它（起得来、建演练员工能说话）', async () => {
  test.setTimeout(180000)
  out = tmp('pack')
  const signLog = path.join(tmp('sign'), 'signed-with.txt')
  const r = pack(['--no-build'], { PACK_TEST_SIGN_LOG: signLog, CREWDECK_SIGN_IDENTITY: '不要用这个身份' })
  expect(r.status, r.stdout + r.stderr).toBe(0)
  const app = path.join(out, 'Crewdeck.app')
  const plist = path.join(app, 'Contents', 'Info.plist')
  const key = (k: string) => spawnSync('/usr/bin/plutil', ['-extract', k, 'raw', plist], { encoding: 'utf8' }).stdout.trim()
  expect(key('CFBundleName')).toBe('Crewdeck')
  expect(key('CFBundleDisplayName')).toBe('Crewdeck')
  expect(key('CFBundleIdentifier')).toBe('local.crewdeck.app')
  expect(key('CFBundleShortVersionString')).toBe(fs.readFileSync(path.join(REPO, 'VERSION'), 'utf8').trim())
  expect(fs.existsSync(path.join(app, 'Contents', 'Resources', key('CFBundleIconFile')))).toBe(true)
  expect(key('CFBundleIconFile')).toBe('crewdeck.icns')
  const res = path.join(app, 'Contents', 'Resources', 'app')
  expect(fs.existsSync(path.join(res, 'out', 'main', 'index.js'))).toBe(true)
  expect(fs.existsSync(path.join(res, 'templates', '演练员工', '员工', '员工.json'))).toBe(true)
  // 签名照样有效（改了名字和图标后重新签过，系统才肯打开）
  expect(spawnSync('/usr/bin/codesign', ['--verify', '--deep', app]).status).toBe(0)
  // 临时打包的位置都收拾干净了，只留这一份
  expect(fs.readdirSync(out).filter((x) => !x.startsWith('.DS'))).toEqual(['Crewdeck.app'])

  L = await launch({ executablePath: path.join(app, 'Contents', 'MacOS', 'Electron') })
  expect(fs.readFileSync(signLog, 'utf8').trim()).toBe('694CB8BE0F4B90B1CCD8747FD99314619A33EE10')
  const { page } = L
  await page.getByRole('button', { name: '建演练员工' }).click()
  await page.getByLabel('输入框').fill('你好')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say').last()).toHaveText('收到：你好')
})

test('A2 重打时打包中途失败：原来那份照样能用', async () => {
  test.setTimeout(180000)
  out = tmp('pack')
  expect(pack().status).toBe(0)
  const exe = path.join(out, 'Crewdeck.app', 'Contents', 'MacOS', 'Electron')
  expect(fs.existsSync(exe)).toBe(true)
  // 让生成图标那一步失败（找不到 sips）：打包中途失败
  const bad = pack(['--no-build'], { PACK_SIPS: '/nonexistent/sips' })
  expect(bad.status).not.toBe(0)
  expect(fs.existsSync(exe)).toBe(true)
  expect(spawnSync('/usr/bin/codesign', ['--verify', '--deep', path.join(out, 'Crewdeck.app')]).status).toBe(0)
  expect(fs.readdirSync(out).filter((x) => !x.startsWith('.DS'))).toEqual(['Crewdeck.app'])
})

test('A3 签名身份缺失时立即停止，保留原包', () => {
  out = tmp('pack')
  const prior = path.join(out, 'Crewdeck.app')
  fs.mkdirSync(prior)
  fs.writeFileSync(path.join(prior, '旧包'), '保留')
  const bad = pack(['--no-build'], { PACK_TEST_IDENTITY: 'absent' })
  expect(bad.status).not.toBe(0)
  expect(bad.stderr).toContain('Crewdeck Local Signing')
  expect(fs.readFileSync(path.join(prior, '旧包'), 'utf8')).toBe('保留')
})

test('A4 发布 ZIP 和同版说明可用，解压后签名仍可验证', async () => {
  test.setTimeout(180000)
  out = tmp('pack-release')
  const result = pack(['--release'], { PACK_TEST_RELEASE: 'finalized' })
  expect(result.status, result.stdout + result.stderr).toBe(0)

  const version = fs.readFileSync(path.join(REPO, 'VERSION'), 'utf8').trim()
  const entries = fs.readdirSync(out)
  const release = entries.find((entry) => entry.startsWith(`Crewdeck-${version}-macOS-`))
  expect(release).toBeDefined()
  const folder = path.join(out, release!)
  const notes = fs.readFileSync(path.join(folder, 'Release.md'), 'utf8')
  expect(notes).toContain(`# Crewdeck ${version}`)
  const changelog = fs.readFileSync(path.join(REPO, '更新日志.md'), 'utf8')
  const released = changelog.split(/^## /m).find((section) => section.startsWith(`${version} ·`))!
  const firstChange = released.split('\n').find((line) => line.startsWith('- '))!
  expect(notes).toContain(firstChange)

  const extract = path.join(out, 'unzip')
  const zip = path.join(folder, `${release}.zip`)
  expect(spawnSync('/usr/bin/ditto', ['-x', '-k', zip, extract]).status).toBe(0)
  const app = path.join(extract, 'Crewdeck.app')
  expect(spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]).status).toBe(0)
  const next = version.replace(/\d+$/, (patch) => String(Number(patch) + 1))
  L = await launch({
    executablePath: path.join(app, 'Contents', 'MacOS', 'Electron'),
    env: { CREWDECK_TEST_RELEASE: JSON.stringify({ tag_name: 'v' + next }) }
  })
  await expect(L.page.getByRole('button', { name: '建演练员工' })).toBeVisible()
  await expect(L.page.getByRole('button', { name: '有新版 ' + next })).toBeVisible()
  const settings = await openSettings(L)
  await settings.getByRole('button', { name: '关于', exact: true }).click()
  await expect(settings.getByText(version, { exact: true })).toBeVisible()
  await expect(settings.getByRole('button', { name: '有新版 ' + next })).toBeVisible()
})

test('A5 发布模式拒绝未定版代码，不产出旧版 ZIP', () => {
  out = tmp('pack')
  const result = pack(['--release'], { PACK_TEST_RELEASE: 'pending' })
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('定版')
  expect(fs.readdirSync(out)).toEqual([])
})

test('A6 只有一张同名新证书时拒绝换签', () => {
  out = tmp('pack')
  const result = pack(['--no-build'], { PACK_TEST_IDENTITY: 'replacement' })
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('Crewdeck Local Signing')
  expect(fs.readdirSync(out)).toEqual([])
})
