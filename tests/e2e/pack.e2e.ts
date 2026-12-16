import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, FAKE_CODEX, launch, openSettings, REPO, seedEmployee, tmp, type Launched } from './helpers'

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
  expect(key('CFBundleExecutable')).toBe('Crewdeck')
  expect(key('CFBundleIdentifier')).toBe('local.crewdeck.app')
  expect(key('CFBundleShortVersionString')).toBe(fs.readFileSync(path.join(REPO, 'VERSION'), 'utf8').trim())
  expect(fs.existsSync(path.join(app, 'Contents', 'Resources', key('CFBundleIconFile')))).toBe(true)
  expect(key('CFBundleIconFile')).toBe('crewdeck.icns')
  const res = path.join(app, 'Contents', 'Resources', 'app')
  expect(fs.existsSync(path.join(res, 'out', 'main', 'index.js'))).toBe(true)
  expect(fs.existsSync(path.join(res, 'templates', '演练员工', '员工', '员工.json'))).toBe(true)
  // 更新内容（#113）：更新日志原样带进应用，弹卡和设置「关于」都读它
  expect(fs.readFileSync(path.join(res, '更新日志.md'), 'utf8')).toBe(fs.readFileSync(path.join(REPO, '更新日志.md'), 'utf8'))
  // 签名照样有效（改了名字和图标后重新签过，系统才肯打开）
  expect(spawnSync('/usr/bin/codesign', ['--verify', '--deep', app]).status).toBe(0)
  // 临时打包的位置都收拾干净了，只留这一份
  expect(fs.readdirSync(out).filter((x) => !x.startsWith('.DS'))).toEqual(['Crewdeck.app'])

  L = await launch({ executablePath: path.join(app, 'Contents', 'MacOS', key('CFBundleExecutable')) })
  expect(await L.app.evaluate(({ app }) => app.isPackaged)).toBe(true)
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
  const exe = path.join(out, 'Crewdeck.app', 'Contents', 'MacOS', 'Crewdeck')
  expect(fs.existsSync(exe)).toBe(true)
  // 让生成图标那一步失败（找不到 sips）：打包中途失败
  const bad = pack(['--no-build'], { PACK_SIPS: '/nonexistent/sips' })
  expect(bad.status).not.toBe(0)
  expect(fs.existsSync(exe)).toBe(true)
  expect(spawnSync('/usr/bin/codesign', ['--verify', '--deep', path.join(out, 'Crewdeck.app')]).status).toBe(0)
  expect(fs.readdirSync(out).filter((x) => !x.startsWith('.DS'))).toEqual(['Crewdeck.app'])
})

test('A3 缺固定签名身份时用真实临时签名，打出的应用能启动', async () => {
  test.setTimeout(180000)
  out = tmp('pack-no-signing-identity')
  const signLog = path.join(tmp('sign'), 'signed-with.txt')
  const result = pack(['--no-build'], { PACK_TEST_IDENTITY: 'absent', PACK_TEST_SIGN_LOG: signLog })
  expect(result.status, result.stdout + result.stderr).toBe(0)
  expect(result.stderr).toContain('没有固定证书，换新版后系统可能重新问授权')
  const app = path.join(out, 'Crewdeck.app')
  const signature = spawnSync('/usr/bin/codesign', ['-dv', app], { encoding: 'utf8' })
  expect(signature.stderr).toContain('Signature=adhoc')
  expect(fs.readFileSync(signLog, 'utf8').trim()).toBe('-')
  expect(spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]).status).toBe(0)
  L = await launch({ executablePath: path.join(app, 'Contents', 'MacOS', 'Crewdeck') })
  await expect(L.page.getByRole('button', { name: '建演练员工' })).toBeVisible()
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
  expect(notes).toContain('无需 Node.js、Xcode 命令行工具或本机签名证书')

  const extract = path.join(out, 'unzip')
  const zip = path.join(folder, `${release}.zip`)
  expect(spawnSync('/usr/bin/ditto', ['-x', '-k', zip, extract]).status).toBe(0)
  const app = path.join(extract, 'Crewdeck.app')
  expect(spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]).status).toBe(0)
  const next = version.replace(/\d+$/, (patch) => String(Number(patch) + 1))
  L = await launch({
    executablePath: path.join(app, 'Contents', 'MacOS', 'Crewdeck'),
    env: { CREWDECK_TEST_RELEASE: JSON.stringify({ tag_name: 'v' + next }) }
  })
  await expect(L.page.getByRole('button', { name: '建演练员工' })).toBeVisible()
  await expect(L.page.getByRole('button', { name: '去下载' })).toBeVisible()
  const settings = await openSettings(L)
  await settings.getByRole('button', { name: '关于', exact: true }).click()
  await expect(settings.locator('.box').first().getByText(version, { exact: true })).toBeVisible()
  await expect(settings.getByRole('button', { name: '去下载' })).toBeVisible()
  // 打包后的应用读得到包里的更新日志：关于页列出当前版，带「当前版本」
  await expect(settings.locator('.wn-ver').first().locator('.wn-n')).toHaveText(version)
  await expect(settings.locator('.wn-ver').first().locator('.wn-now')).toHaveText('当前版本')
})

test('A5 发布模式拒绝未定版代码，不产出旧版 ZIP', () => {
  out = tmp('pack')
  const result = pack(['--release'], { PACK_TEST_RELEASE: 'pending' })
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('定版')
  expect(fs.readdirSync(out)).toEqual([])
})

test('A6 只有同名新证书时也用临时签名，避免换成另一张固定证书', () => {
  test.setTimeout(180000)
  out = tmp('pack')
  const signLog = path.join(tmp('sign'), 'signed-with.txt')
  const result = pack(['--no-build'], { PACK_TEST_IDENTITY: 'replacement', PACK_TEST_SIGN_LOG: signLog })
  expect(result.status, result.stdout + result.stderr).toBe(0)
  const signature = spawnSync('/usr/bin/codesign', ['-dv', path.join(out, 'Crewdeck.app')], { encoding: 'utf8' })
  expect(signature.stderr).toContain('Signature=adhoc')
  expect(fs.readFileSync(signLog, 'utf8').trim()).toBe('-')
})

for (const [name, fixture, warning] of [
  ['没有开发工具', { PACK_TEST_NO_TOOLS: '1' }, 'Xcode 命令行工具'],
  ['缺 Node 头文件', { CREWDECK_NODE_INCLUDE: '/nonexistent/include/node' }, 'Node-API 头文件']
] as const) {
  test(`A7 ${name}时正常打包，应用设置显示通知和程序坞数字不可用`, async () => {
    test.setTimeout(180000)
    out = tmp('pack-no-native')
    const result = pack([], { ...fixture })
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(result.stderr).toContain(warning)
    expect(result.stderr).toContain('系统通知授权和程序坞数字')
    const app = path.join(out, 'Crewdeck.app')
    expect(fs.existsSync(path.join(app, 'Contents', 'Frameworks', 'CrewdeckNotifications.node'))).toBe(false)
    expect(spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]).status).toBe(0)
    const root = tmp('root')
    const state = tmp('state')
    const bin = tmp('fake-bin')
    fs.symlinkSync(FAKE_CODEX, path.join(bin, 'codex'))
    fs.mkdirSync(path.join(root, '项目'))
    for (const name of ['甲', '乙']) {
      seedEmployee(root, name, config({ 名字: name, 工作目录: '{根}/项目' }), `我是${name}。`)
      acceptGuard({ root, state }, name)
    }
    // 正式模式下有员工、没记过版本会弹更新内容卡（#113）：这里测的是通知，先记成看过当前版
    fs.writeFileSync(path.join(state, '更新内容.json'), JSON.stringify({ 上次看过: fs.readFileSync(path.join(REPO, 'VERSION'), 'utf8').trim() }))
    L = await launch({
      root, state, executablePath: path.join(app, 'Contents', 'MacOS', 'Crewdeck'),
      env: { CREWDECK_TEST: '0', PATH: bin + path.delimiter + process.env.PATH }
    })
    const settings = await openSettings(L)
    await settings.getByRole('button', { name: '通知', exact: true }).click()
    await expect(settings.getByText('当前安装包不支持系统通知和程序坞数字')).toBeVisible()
    await expect(settings.getByRole('button', { name: '允许通知', exact: true })).toHaveCount(0)
    const dockBadge = settings.getByRole('switch', { name: '程序坞数字' })
    await expect(dockBadge).toBeDisabled()
    await expect(dockBadge).toHaveAttribute('aria-checked', 'false')
    await expect(settings.getByText('不可用', { exact: true })).toHaveCount(3)
    await L.page.locator('.row[data-emp="乙"]').click()
    await L.page.evaluate(() => window.crewdeck.send('甲', '你好'))
    await expect(L.page.locator('.wait-row[data-wait="甲"] .dot')).toHaveCount(1)
  })
}
