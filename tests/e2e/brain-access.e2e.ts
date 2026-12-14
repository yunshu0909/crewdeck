import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { FAKE_AGY, FAKE_CLAUDE, FAKE_CODEX, FAKE_DSH, launch, openSettings, tmp, type Launched } from './helpers'

const bundled = 'Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'
let app: Launched
test.afterEach(async () => { await app?.app.close() })

async function shot(s: Page, name: string) {
  if (process.env.ACCESS_SHOTS) await s.screenshot({ path: path.join(process.env.ACCESS_SHOTS, name + '.png') })
}

// 版本、更新命令用临时程序，正常对话照旧由测试大脑接。换版本时也改程序指纹。
async function setup(theme: 'light' | 'dark' = 'light', layout?: 'missing-agy' | 'manual') {
  const dir = tmp('access')
  const file = (name: string) => path.join(dir, name)
  const write = (name: string, value = '') => fs.writeFileSync(file(name), value)
  const releases = (data: object) => write('latest', JSON.stringify(data))
  const env: Record<string, string> = { CREWDECK_TEST_RELEASES: file('latest'), FAKE_ACCESS: dir }
  const binaries = { claude: FAKE_CLAUDE, codex: FAKE_CODEX, agy: FAKE_AGY, dsh: FAKE_DSH, npm: '' }
  for (const [id, bin] of Object.entries(binaries)) {
    env['CREWDECK_BRAIN_' + id.toUpperCase()] = file(id)
    if (layout === 'missing-agy' && id === 'agy') continue
    write(id + '.version', id === 'dsh' ? '0.2.2-rc.5' : '1.0.9')
    fs.writeFileSync(file(id), `#!/bin/sh
cd "$FAKE_ACCESS" || exit 1
case "$1" in
  --version) cat ${id}.version; exit ;;
  login) exit 0 ;;
  update|i)
    echo "${id} $*" >> attempts
    while test -f hold; do sleep .05; done
    if test -f fail; then echo "EACCES hidden-output" >&2; exit 1; fi
    if test -f offline; then echo "ECONNRESET" >&2; exit 1; fi
    if test -f unchanged; then exit 0; fi
    target=${id}
    case "$3" in @deepseek-ai/*) target=dsh ;; @openai/*) target=codex ;; esac
    cp "$target.next" "$target.version" || exit 1
    touch "$target"; exit ;;
esac
exec "${bin}" "$@"
`, { mode: 0o755 })
  }
  // dsh 的链接不在安装目录。另放一个先被 PATH 找到的 npm，误用它时能从记录认出来。
  const link = (id: 'codex' | 'dsh', real: string) => {
    const target = file(real)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.renameSync(file(id), target)
    fs.symlinkSync(target, file(id))
  }
  link('dsh', 'node prefix/lib/node_modules/@deepseek-ai/dsh/lib/bin.js')
  const prefix = fs.realpathSync(file('node prefix'))
  fs.mkdirSync(file('node prefix/bin'))
  fs.renameSync(file('npm'), file('node prefix/bin/npm'))
  fs.writeFileSync(file('npm'), '#!/bin/sh\necho wrong-npm >> "$FAKE_ACCESS/attempts"\nexit 1\n', { mode: 0o755 })
  env.PATH = dir + ':' + process.env.PATH
  releases({ claude: '1.0.10', codex: '1.0.9', dsh: '0.2.2-rc.12', agy: '0.9.99' })
  if (layout === 'manual') {
    link('codex', bundled)
    fs.unlinkSync(file('node prefix/bin/npm'))
    releases({ codex: '1.1.0', dsh: '0.2.2-rc.12' })
  }
  app = await launch({ env, theme })
  const s = await openSettings(app)
  await s.emulateMedia({ colorScheme: theme })
  expect(await s.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(theme === 'dark')
  await s.getByRole('button', { name: /大脑接入|模型接入/ }).click()
  const rows = s.locator('[data-brain]')
  await expect(rows).toHaveCount(4)
  const row = (id: string) => s.locator('[data-brain="' + id + '"]')
  const check = () => s.getByRole('button', { name: '检查更新' }).click()
  const attempts = () => fs.existsSync(file('attempts')) ? fs.readFileSync(file('attempts'), 'utf8').trim().split('\n') : []
  return { s, write, prefix, link, releases, row, rows, check, attempts, remove: (name: string) => fs.unlinkSync(file(name)) }
}

test('四家顺序、只显示高版本，窄窗深色，检查失败不丢当前版本，重新查四家', async () => {
  const { s, releases, rows, check, write } = await setup('dark')
  await app.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('settings.html'))!.setSize(820, 560))
  await expect(rows.locator('.ob-name')).toHaveText(['Claude Code', 'Codex', 'DeepSeek Harness', 'Antigravity'])
  await expect(rows.locator('.ob-version')).toHaveText(['1.0.9 → 1.0.10', '1.0.9', '0.2.2-rc.5 → 0.2.2-rc.12', '1.0.9'])
  await expect(s.getByRole('tab').first()).toContainText('2 家可升级')
  await expect(rows.getByRole('button')).toHaveCount(2)
  await expect(rows.getByText('已连接')).toHaveCount(4)
  await expect(s.getByRole('tab').last()).toHaveText('第三方模型')
  expect(await rows.evaluateAll(els => els.every(e => e.scrollWidth <= e.clientWidth && e.getBoundingClientRect().bottom < innerHeight))).toBe(true)
  await shot(s, '改后-窄窗深色')
  write('latest', 'offline')
  await check()
  await expect(rows.locator('.ob-version')).toHaveText(['1.0.9', '1.0.9', '0.2.2-rc.5', '1.0.9'])
  await expect(s.getByRole('tab').first()).toHaveText('官方大脑')
  await expect(s.locator('[role=dialog], [role=alert]')).toHaveCount(0)
  for (const id of ['claude', 'codex', 'dsh', 'agy']) write(id + '.version', '2.0.0')
  releases({ claude: '2.0.1', codex: '2.0.1', dsh: '2.0.1', agy: '2.0.1' })
  await check()
  await expect(rows.locator('.ob-version')).toHaveText(Array(4).fill('2.0.0 → 2.0.1'))
})

test('未安装给指引，升级失败原地重试，命令成功但没换版也不能报成功', async () => {
  const { s, row, write, remove, attempts, prefix } = await setup('light', 'missing-agy')
  await expect(row('agy')).toContainText('未安装')
  await expect(row('agy')).toContainText('antigravity.google/cli/install.sh')
  await expect(row('agy').getByText('升级')).toHaveCount(0)
  const dsh = row('dsh')
  write('fail')
  await dsh.getByText('升级').click()
  await expect(dsh).toContainText('权限')
  await expect(dsh).not.toContainText('hidden-output')
  await expect(dsh).toContainText('0.2.2-rc.5')
  await shot(s, '改后-失败与未安装')
  remove('fail')
  write('offline')
  await dsh.getByText('重试').click()
  await expect(dsh).toContainText('网络')
  remove('offline')
  write('unchanged')
  await dsh.getByText('重试').click()
  await expect(dsh).toContainText('版本没有变化')
  remove('unchanged')
  write('dsh.next', '0.2.2-rc.12')
  await dsh.getByText('重试').click()
  await expect(dsh.locator('.ob-version')).toHaveText('0.2.2-rc.12')
  expect(attempts()).toEqual(Array(4).fill('npm i -g @deepseek-ai/dsh@latest --prefix ' + prefix))
})

test('升级连点、关窗重开只跑一次，结束再读版本', async () => {
  const { s, row, write, remove, attempts } = await setup()
  write('hold')
  write('claude.next', '1.0.10')
  await expect(s.getByText('已连接')).toHaveCount(4)
  await shot(s, '改后-官方大脑')
  await row('claude').getByText('升级').evaluate(b => {
    const button = b as HTMLButtonElement
    button.click()
    button.click()
  })
  await expect(row('claude').getByRole('button', { name: /正在升级/ })).toBeDisabled()
  await s.close()
  const next = await openSettings(app)
  await next.getByText('大脑接入', { exact: true }).click()
  const claude = next.locator('[data-brain=claude]')
  await expect(claude).toContainText('正在升级')
  await expect(claude).toContainText('空闲后')
  await next.evaluate(() => window.crewdeck.brainAccess('upgrade', 'claude'))
  await shot(next, '改后-升级中重开')
  remove('hold')
  await expect(claude.locator('.ob-version')).toHaveText('1.0.10')
  expect(attempts()).toEqual(['claude update'])
  await expect(next.getByRole('tab').first()).toContainText('1 家可升级')
})

test('检查接入从面板跳到指定一家，已有设置窗口也能定位，保留草稿', async () => {
  app = await launch({ env: { FAKE_AGY_NO_LOGIN: '1' } })
  const { page } = app
  await page.getByRole('button', { name: '建演练员工' }).click()
  const s = await openSettings(app)
  await page.getByLabel('输入框').fill('原草稿')
  await page.locator('.comp .brain').click()
  await page.getByRole('button', { name: '换成 Antigravity' }).click()
  await page.getByText('检查接入').click()
  await expect(s.locator('[data-brain=agy]')).toBeFocused()
  await expect(s.locator('[data-brain=agy]')).toContainText('登录')
  await expect(page.getByLabel('输入框')).toHaveValue('原草稿')
  await page.evaluate(() => window.crewdeck.inspectBrain('claude', 'kimi-coding'))
  await expect(s.locator('.pv-card').filter({ hasText: 'Kimi Coding Plan' })).toBeFocused()
})

test('正在等确认时升级，原来的卡还能答，下一轮换新版，另一家也能单独升级', async () => {
  const { s, row, releases, write, check, attempts } = await setup()
  const { page } = app
  await page.getByRole('button', { name: '建演练员工' }).click()
  const input = page.getByLabel('输入框')
  await input.fill('越界')
  await input.press('Enter')
  const card = page.locator('.card-ask')
  await expect(card).toBeVisible()
  releases({ codex: '1.1.0', agy: '1.1.0' })
  write('codex.next', '1.1.0')
  write('agy.next', '1.1.0')
  await check()
  await row('codex').getByText('升级').click()
  await expect(row('codex').locator('.ob-version')).toHaveText('1.1.0')
  await expect(row('codex')).toContainText('空闲后')
  await shot(s, '改后-员工在忙')
  await card.getByRole('button', { name: '拒绝' }).click()
  await expect(page.locator('.say').last()).toHaveText('你拒绝了，没建。')
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
  await input.fill('下一句')
  await input.press('Enter')
  await expect(page.locator('.say').last()).toHaveText('收到：下一句')
  await expect(page.getByText(/Codex 升级到 1.1.0，已换上新版/)).toBeVisible()
  await row('agy').getByText('升级').click()
  await expect(row('agy').locator('.ob-version')).toHaveText('1.1.0')
  expect(attempts()).toEqual(['codex update', 'agy update'])
})

test('ChatGPT 随附的 Codex 只显示当前版，不能升级、不计数，入口换掉后也不误升级', async () => {
  const { s, row, releases, check, attempts, link } = await setup()
  const codex = row('codex')
  releases({ codex: '1.1.0' })
  await check()
  await expect(codex.getByText('升级')).toBeEnabled()
  await expect(s.getByRole('tab').first()).toContainText('1 家可升级')
  link('codex', bundled)
  // 页面仍是旧状态时切换了入口，主进程也必须拦下来。
  await codex.getByText('升级').click()
  await expect(codex).toContainText('随 ChatGPT 应用更新')
  await check()
  await expect(s.getByText('已连接')).toHaveCount(4)
  await expect(s.getByRole('button', { name: '检查更新' })).toBeEnabled()
  await expect(codex.locator('.ob-version')).toHaveText('1.0.9')
  await expect(codex).toContainText('随 ChatGPT 应用更新')
  await expect(codex.getByRole('button')).toHaveCount(0)
  await expect(s.getByRole('tab').first()).toHaveText('官方大脑')
  const rows = await s.evaluate(() => window.crewdeck.brainAccess('upgrade', 'codex'))
  expect(rows.find(r => r.id === 'codex')?.upgrading).toBeFalsy()
  expect(attempts()).toEqual([])
  await shot(s, '返修改后-随ChatGPT更新')
})

test('bun 等装法的 Codex 也交给自身 update，绝不调用 npm', async () => {
  const { row, releases, write, check, attempts, link } = await setup()
  link('codex', '.bun/install/global/node_modules/@openai/codex/bin/codex.js')
  releases({ codex: '1.1.0' })
  write('codex.next', '1.1.0')
  await check()
  await row('codex').getByText('升级').click()
  await expect.poll(attempts).toEqual(['codex update'])
  await expect(row('codex').locator('.ob-version')).toHaveText('1.1.0')
})

test('DSH 对应的 npm 缺失时提示手动升级，不能退到 PATH 里的另一份', async () => {
  const { s, row, remove, check, attempts } = await setup()
  const dsh = row('dsh')
  await expect(dsh.getByText('升级')).toBeEnabled()
  remove('node prefix/bin/npm')
  await dsh.getByText('升级').click()
  await expect(dsh).toContainText('手动升级')
  await check()
  await expect(s.getByRole('button', { name: '检查更新' })).toBeEnabled()
  await expect(dsh).toContainText('手动升级')
  await expect(dsh.getByRole('button')).toHaveCount(0)
  await expect(s.getByRole('tab').first()).toContainText('1 家可升级')
  expect(attempts()).toEqual([])
  await shot(s, '返修改后-DSH手动升级')
})

test('首次打开时，应用自带的 Codex 和只能手动升级的 DSH 都不提供一键升级', async () => {
  const { s, row, rows, attempts } = await setup('light', 'manual')
  await expect(s.getByText('已连接')).toHaveCount(4)
  await expect(row('codex')).toContainText('随 ChatGPT 应用更新')
  await expect(row('codex').locator('.ob-version')).toHaveText('1.0.9')
  await expect(row('dsh')).toContainText('手动升级')
  await expect(row('dsh').locator('.ob-version')).toHaveText('0.2.2-rc.5 → 0.2.2-rc.12')
  await expect(rows.getByRole('button')).toHaveCount(0)
  await expect(s.getByRole('tab').first()).toHaveText('官方大脑')
  const state = await s.evaluate(() => window.crewdeck.brainAccess('upgrade', 'dsh'))
  expect(state.find(r => r.id === 'dsh')?.upgrading).toBeFalsy()
  expect(attempts()).toEqual([])
  await shot(s, '返修改后-应用更新和手动升级')
})
