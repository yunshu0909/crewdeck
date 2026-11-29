import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { launch, REPO, tmp, type Launched } from './helpers'

let L: Launched | undefined
let out: string | undefined
test.afterEach(async () => {
  await L?.app.close()
  L = undefined
  if (out) fs.rmSync(out, { recursive: true, force: true }) // 包有 250 MB，跑完就删
  out = undefined
})

test('A1 一条命令打出 Crewdeck.app：名字、图标、包里带着程序和模板；双击打开的就是它（起得来、建演练员工能说话）', async () => {
  test.setTimeout(180000)
  out = tmp('pack')
  const r = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'pack-app.mjs'), '--out', out, '--no-build'], { cwd: REPO, encoding: 'utf8' })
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
  const { page } = L
  await page.getByRole('button', { name: '建演练员工' }).click()
  await page.getByLabel('输入框').fill('你好')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say').last()).toHaveText('收到：你好')
})

test('A2 重打时打包中途失败：原来那份照样能用', async () => {
  test.setTimeout(180000)
  out = tmp('pack')
  const pack = (env: Record<string, string> = {}) =>
    spawnSync(process.execPath, [path.join(REPO, 'scripts', 'pack-app.mjs'), '--out', out!, '--no-build'], { cwd: REPO, encoding: 'utf8', env: { ...process.env, ...env } })
  expect(pack().status).toBe(0)
  const exe = path.join(out, 'Crewdeck.app', 'Contents', 'MacOS', 'Electron')
  expect(fs.existsSync(exe)).toBe(true)
  // 让生成图标那一步失败（找不到 sips）：打包中途失败
  const bad = pack({ PACK_SIPS: '/nonexistent/sips' })
  expect(bad.status).not.toBe(0)
  expect(fs.existsSync(exe)).toBe(true)
  expect(spawnSync('/usr/bin/codesign', ['--verify', '--deep', path.join(out, 'Crewdeck.app')]).status).toBe(0)
  expect(fs.readdirSync(out).filter((x) => !x.startsWith('.DS'))).toEqual(['Crewdeck.app'])
})
