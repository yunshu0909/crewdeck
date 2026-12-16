import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import http from 'node:http'
import { launch, openSettings, REPO, tmp, type Launched } from './helpers'

import type { ReleaseUpdateStatus } from '../../src/shared/types'

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

const version = fs.readFileSync(path.join(REPO, 'VERSION'), 'utf8').trim()
const newer = version.replace(/\d+$/, (patch) => String(Number(patch) + 1))
// 北京时间：同一天写 HH:MM，跨天写 M/D HH:MM（照额度页）
const beijing = (ms: number) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
}).formatToParts(ms).map((part) => [part.type, part.value]))
const 时刻文案 = (ms: number, now: number) => {
  const t = beijing(ms), today = beijing(now)
  const day = (p: Record<string, string>) => `${p.year}-${p.month}-${p.day}`
  return `${day(t) === day(today) ? '' : `${Number(t.month)}/${Number(t.day)} `}${t.hour}:${t.minute}`
}
const aboutVersionLine = (page: Page) => page.locator('.box').first().locator('.line').first()
const aboutState = (page: Page) => aboutVersionLine(page).locator('.about-release-state')
const proxyNote = '旧版照常用，稍后会自动再查；如果平时要开代理才能上 GitHub，请先打开系统代理。'
const downloadNote = '新版在后台自动下载，下次退出 Crewdeck 时自动换上。'

test('自动更新无法安装时，侧栏和关于显示同一句并打开同一个下载页', async () => {
  const log = path.join(tmp('release-open'), 'opened.jsonl')
  L = await launch({ env: {
    CREWDECK_TEST_RELEASE: JSON.stringify({ tag_name: `v${newer}`, html_url: 'https://example.com/irrelevant' }),
    CREWDECK_OPEN_LOG: log
  } })
  const buttonName = '去下载'
  const mainButton = L.page.getByRole('button', { name: buttonName, exact: true })
  await expect(mainButton).toBeVisible()
  await expect(L.page.locator('.top').getByText(/有新版|新版没装上/)).toHaveCount(0)
  await expect(L.page.getByRole('navigation', { name: '员工' }).getByText('新版没装上，旧版照常用')).toBeVisible()
  await mainButton.click()

  const settings = await openSettings(L)
  await settings.getByRole('button', { name: '关于', exact: true }).click()
  await expect(settings.locator('.box').first().getByText(version, { exact: true })).toBeVisible()
  await expect(settings.getByText('新版没装上，旧版照常用')).toBeVisible()
  await settings.getByRole('button', { name: buttonName, exact: true }).click()

  const target = `https://github.com/yunshu0909/crewdeck/releases/tag/v${newer}`
  await expect.poll(() => fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line))).toEqual([
    { 种类: '网页', 目标: target },
    { 种类: '网页', 目标: target }
  ])
})

for (const [name, fixture, state] of [
  ['同版', JSON.stringify({ tag_name: `v${version}` }), /^已是最新 · \d{2}:\d{2} 查过检查更新$/],
  ['预览版', JSON.stringify({ tag_name: `v${newer}-rc.1`, prerelease: true }), /^已是最新 · \d{2}:\d{2} 查过检查更新$/],
  ['没有 Release', '404', /^已是最新 · \d{2}:\d{2} 查过检查更新$/],
  ['网络错误', 'offline', /^没连上 GitHub · \d{2}:\d{2}重试$/]
] as const) {
  test(`${name}时侧栏不提示，关于显示当前版本和检查结果`, async () => {
    L = await launch({ env: { CREWDECK_TEST_RELEASE: fixture } })
    const settings = await openSettings(L)
    await settings.getByRole('button', { name: '关于', exact: true }).click()
    await expect(settings.locator('.box').first().getByText(version, { exact: true })).toBeVisible()
    await expect(aboutState(settings)).toHaveText(state)
    await expect(settings.getByRole('button', { name: /新版|重启更新|去下载/ })).toHaveCount(0)
    await expect(L.page.getByRole('button', { name: /新版|重启更新|去下载/ })).toHaveCount(0)
  })
}

type Status = ReleaseUpdateStatus

async function sendStatus(page: Page, status: Status) {
  await L!.app.evaluate(({ BrowserWindow }, { settings, status }) => {
    const win = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL().includes('settings.html') === settings)
    win?.webContents.send('crewdeck:release-status', status)
  }, { settings: page.url().includes('settings.html'), status })
}

async function fakeRestart(count: number) {
  const app = L!.app
  await app.evaluate(({ ipcMain, BrowserWindow }, count) => {
    const calls: number[] = []
    Object.assign(globalThis, { __updateRestartCalls: calls })
    ipcMain.removeHandler('crewdeck:restart-for-update')
    ipcMain.handle('crewdeck:restart-for-update', (_event, shown: number) => {
      if (shown < count) {
        const main = BrowserWindow.getAllWindows().find((win) => !win.webContents.getURL().includes('settings.html'))
        main?.webContents.send('crewdeck:confirm-update-restart', count)
        return
      }
      calls.push(shown)
    })
  }, count)
  return () => app.evaluate(() => (globalThis as unknown as { __updateRestartCalls: number[] }).__updateRestartCalls)
}

const ready = (count: number): Status => ({ version: newer, phase: 'ready', count })
const readyText = `新版 ${newer} 已下好`
const tip = '下次退出时自动换上；点一下现在重启更新'

test('后台下载及等待重试时侧栏不打扰；关于写正在下载、下载中断和正在检查', async () => {
  L = await launch()
  const settings = await openSettings(L)
  await settings.getByRole('button', { name: '关于', exact: true }).click()
  for (const phase of ['downloading', 'retrying'] as const) {
    await sendStatus(L.page, ready(0))
    await expect(L.page.getByText(readyText, { exact: true })).toBeVisible()
    await sendStatus(L.page, { version: newer, phase })
    await expect(L.page.getByText(/新版|去下载|重启更新/)).toHaveCount(0)
  }
  await sendStatus(settings, { version: newer, phase: 'downloading' })
  await expect(aboutState(settings)).toHaveText(`新版 ${newer} 正在下载…`)
  await expect(aboutVersionLine(settings).getByRole('button')).toHaveCount(0)
  await expect(settings.locator('.about-release-note')).toHaveText(downloadNote)
  await sendStatus(settings, { version: newer, phase: 'retrying' })
  await expect(aboutState(settings)).toHaveText(`新版 ${newer} 下载中断，稍后自动重试去下载`)
  await expect(aboutState(settings).getByRole('button', { name: '去下载', exact: true })).toBeVisible()
  await expect(settings.locator('.about-release-note')).toHaveCount(0)
  await sendStatus(settings, { phase: 'checking' })
  await expect(aboutState(settings)).toHaveText('正在检查…')
  await expect(aboutVersionLine(settings).getByRole('button')).toHaveCount(0)
})

test('下好后侧栏窄条在设置上方，悬停显示提示，关于版本后能直接重启', async () => {
  L = await launch()
  const settings = await openSettings(L)
  await settings.getByRole('button', { name: '关于', exact: true }).click()
  const calls = await fakeRestart(0)
  await sendStatus(L.page, ready(0))
  await sendStatus(settings, ready(0))
  const sidebar = L.page.getByRole('navigation', { name: '员工' })
  const restart = sidebar.getByRole('button', { name: '重启更新', exact: true })
  await expect(sidebar.getByText(readyText, { exact: true })).toBeVisible()
  await expect(L.page.locator('.top').getByText(/新版|重启更新/)).toHaveCount(0)
  expect((await restart.boundingBox())!.y).toBeLessThan((await sidebar.getByRole('button', { name: '设置' }).boundingBox())!.y)
  await restart.hover()
  await expect(sidebar.getByRole('tooltip')).toHaveText(tip)
  await expect(sidebar.getByRole('tooltip')).toBeVisible()
  const aboutRestart = settings.getByRole('button', { name: `${readyText} · 重启更新`, exact: true })
  await expect(aboutRestart).toBeVisible()
  await expect(settings.getByText('新版在后台自动下载，下次退出 Crewdeck 时自动换上。', { exact: true })).toBeVisible()
  await aboutRestart.click()
  await expect.poll(calls).toEqual([0])
  await expect(sidebar.getByRole('dialog')).toHaveCount(0)
})

test('点重启才按最新件数弹框，先不重启保留页面，确认只送出当前件数', async () => {
  L = await launch()
  const calls = await fakeRestart(3)
  const sidebar = L.page.getByRole('navigation', { name: '员工' })
  await sendStatus(L.page, ready(3))
  const restart = sidebar.getByRole('button', { name: '重启更新', exact: true })
  const dialog = sidebar.getByRole('dialog')
  await expect(dialog).toHaveCount(0)
  await restart.click()
  await expect(dialog).toHaveAccessibleName('现在重启会打断 3 件活')
  await expect(dialog.getByText('不重启也行，下次退出 Crewdeck 时自动换上。', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: '先不重启' })).toHaveClass(/\bpri\b/)
  await dialog.getByRole('button', { name: '先不重启' }).click()
  await expect(dialog).toHaveCount(0)
  expect(await calls()).toEqual([])
  await restart.click()
  await sendStatus(L.page, ready(2))
  await expect(dialog).toHaveAccessibleName('现在重启会打断 2 件活')
  await sendStatus(L.page, ready(3))
  await expect(dialog).toHaveAccessibleName('现在重启会打断 3 件活')
  await dialog.getByRole('button', { name: '打断并重启' }).click()
  await expect.poll(calls).toEqual([3])
})

// #115 开着也会查新版、查更新走系统代理、关于看得到检查状态。
function fixtureFile(body: string) {
  const file = path.join(tmp('release-fixture'), 'release.json')
  fs.writeFileSync(file, body)
  const calls = () => fs.existsSync(file + '.calls') ? fs.readFileSync(file + '.calls', 'utf8').trim().split('\n').length : 0
  return { file, calls, write: (next: string) => fs.writeFileSync(file, next) }
}
const sameVersion = JSON.stringify({ tag_name: `v${version}` })
const newerRelease = JSON.stringify({ tag_name: `v${newer}` })
const latestText = /^已是最新 · \d{2}:\d{2} 查过检查更新$/

test('U1 打开关于、点检查更新、电脑睡醒都会查；GitHub 出了新版不用重启就提示', async () => {
  const fixture = fixtureFile(sameVersion)
  L = await launch({ env: { CREWDECK_TEST_RELEASE: `file:${fixture.file}` } })
  await expect.poll(fixture.calls).toBe(1)
  const settings = await openSettings(L)
  await settings.getByRole('button', { name: '关于', exact: true }).click()
  await expect.poll(fixture.calls).toBe(2)
  await expect(aboutState(settings)).toHaveText(latestText)
  await expect(settings.locator('.about-release-note')).toHaveCount(0)
  await aboutState(settings).getByRole('button', { name: '检查更新', exact: true }).click()
  await expect.poll(fixture.calls).toBe(3)
  await L.app.evaluate(({ powerMonitor }) => { powerMonitor.emit('resume') })
  await expect.poll(fixture.calls).toBe(4)
  await expect(aboutState(settings)).toHaveText(latestText)

  fixture.write(newerRelease)
  await aboutState(settings).getByRole('button', { name: '检查更新', exact: true }).click()
  await expect(L.page.getByRole('navigation', { name: '员工' }).getByText('新版没装上，旧版照常用')).toBeVisible()
  await expect(aboutState(settings)).toHaveText('新版没装上，旧版照常用去下载')
  expect(fixture.calls()).toBe(5)
})

test('U2 开着每隔一阵自己再查（测试调短），出了新版侧栏自己冒出来', async () => {
  const fixture = fixtureFile(sameVersion)
  L = await launch({ env: { CREWDECK_TEST_RELEASE: `file:${fixture.file}`, CREWDECK_RELEASE_CHECK_MS: '400' } })
  await expect.poll(fixture.calls).toBeGreaterThanOrEqual(2)
  fixture.write(newerRelease)
  await expect(L.page.getByRole('navigation', { name: '员工' }).getByText('新版没装上，旧版照常用')).toBeVisible()
})

test('U3 查新版走 Electron 网络和系统代理；连不上写没连上 GitHub、重试和代理提示，灰字不用红', async () => {
  const seen: string[] = []
  const proxy = http.createServer((req, res) => { seen.push(`${req.method} ${req.url}`); res.writeHead(502).end() })
  proxy.on('connect', (req, socket) => { seen.push(`CONNECT ${req.url}`); socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n') })
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve))
  try {
    const port = (proxy.address() as { port: number }).port
    L = await launch({ env: { CREWDECK_TEST_RELEASE: 'net' }, args: [`--proxy-server=http://127.0.0.1:${port}`] })
    await expect.poll(() => seen).toContain('CONNECT api.github.com:443')
    const settings = await openSettings(L)
    await settings.getByRole('button', { name: '关于', exact: true }).click()
    await expect(aboutState(settings)).toHaveText(/^没连上 GitHub · \d{2}:\d{2}重试$/)
    await expect(settings.locator('.about-release-note')).toHaveText(proxyNote)
    expect(await aboutState(settings).evaluate((node) => getComputedStyle(node).color)).toBe('rgb(89, 96, 110)')
    const before = seen.length
    await aboutState(settings).getByRole('button', { name: '重试', exact: true }).click()
    await expect.poll(() => seen.length).toBeGreaterThan(before)
    expect(new Set(seen)).toEqual(new Set(['CONNECT api.github.com:443']))
    await expect(L.page.getByRole('button', { name: /新版|重启更新|去下载/ })).toHaveCount(0)
  } finally {
    await L?.app.close().catch(() => undefined)
    L = undefined
    proxy.closeAllConnections()
    await new Promise((resolve) => proxy.close(resolve))
  }
})

for (const status of ['403', '429']) {
  test(`U4 GitHub 回 ${status}：写查询太频繁，不出按钮和代理提示`, async () => {
    L = await launch({ env: { CREWDECK_TEST_RELEASE: status } })
    const settings = await openSettings(L)
    await settings.getByRole('button', { name: '关于', exact: true }).click()
    await expect(aboutState(settings)).toHaveText(/^查询太频繁，稍后再试 · \d{2}:\d{2}$/)
    await expect(aboutVersionLine(settings).getByRole('button')).toHaveCount(0)
    await expect(settings.locator('.about-release-note')).toHaveCount(0)
  })
}

test('U5 有新版但没有适合这台 Mac 的包：关于写暂不支持并能查看说明，侧栏照旧', async () => {
  const log = path.join(tmp('release-open'), 'opened.jsonl')
  const other = `Crewdeck-${newer}-macOS-ppc.zip`
  L = await launch({ env: {
    CREWDECK_TEST_RELEASE: JSON.stringify({ tag_name: `v${newer}`, assets: [{ name: other, browser_download_url: `https://github.com/yunshu0909/crewdeck/releases/download/v${newer}/${other}` }] }),
    CREWDECK_OPEN_LOG: log
  } })
  await expect(L.page.getByRole('navigation', { name: '员工' }).getByText('新版没装上，旧版照常用')).toBeVisible()
  const settings = await openSettings(L)
  await settings.getByRole('button', { name: '关于', exact: true }).click()
  await expect(aboutState(settings)).toHaveText(`新版 ${newer} 暂不支持这台 Mac查看说明`)
  await aboutState(settings).getByRole('button', { name: '查看说明', exact: true }).click()
  await expect.poll(() => fs.existsSync(log) && fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)))
    .toEqual([{ 种类: '网页', 目标: `https://github.com/yunshu0909/crewdeck/releases/tag/v${newer}` }])
  await expect(aboutState(settings)).toHaveText(`新版 ${newer} 暂不支持这台 Mac查看说明`)
})

test('U6 跨天的检查时刻写月/日；样子照定稿：距版本号 14px、按钮左距 14px、13px 等宽数字（浅色、深色）', async () => {
  L = await launch()
  const settings = await openSettings(L)
  await settings.getByRole('button', { name: '关于', exact: true }).click()
  for (const theme of ['light', 'dark'] as const) {
    await settings.emulateMedia({ colorScheme: theme })
    const at = Date.now() - 26 * 60 * 60_000
    await sendStatus(settings, { phase: 'offline', at })
    const when = 时刻文案(at, Date.now())
    expect(when).toMatch(/^\d{1,2}\/\d{1,2} \d{2}:\d{2}$/)
    await expect(aboutState(settings)).toHaveText(`没连上 GitHub · ${when}重试`)
    const look = await aboutVersionLine(settings).evaluate((line) => {
      const version = line.querySelector('.s')!.getBoundingClientRect()
      const state = line.querySelector('.about-release-state')!
      const button = state.querySelector('button')!
      const text = document.createRange()
      text.selectNodeContents(state.firstChild!)
      const s = getComputedStyle(state)
      const b = getComputedStyle(button)
      return {
        gap: Math.round(state.getBoundingClientRect().left - version.right),
        buttonGap: Math.round(button.getBoundingClientRect().left - text.getBoundingClientRect().right),
        size: s.fontSize, numeric: s.fontVariantNumeric, color: s.color,
        button: [b.color, b.fontWeight, b.fontSize]
      }
    })
    expect(look).toEqual({
      gap: 14, buttonGap: 14, size: '13px', numeric: 'tabular-nums',
      color: theme === 'light' ? 'rgb(89, 96, 110)' : 'rgb(168, 169, 173)',
      button: [theme === 'light' ? 'rgb(15, 118, 110)' : 'rgb(45, 212, 191)', '600', '13px']
    })
  }
})

// 审核-1 返修
test('1-4 GitHub 回 200 但没有发布信息（只有 message）：关于写没连上，不说已是最新', async () => {
  L = await launch({ env: { CREWDECK_TEST_RELEASE: JSON.stringify({ message: 'Not Found' }) } })
  const settings = await openSettings(L)
  await settings.getByRole('button', { name: '关于', exact: true }).click()
  await expect(aboutState(settings)).toHaveText(/^没连上 GitHub · \d{2}:\d{2}重试$/)
  await expect(settings.locator('.about-release-note')).toHaveText(proxyNote)
})

test('1-5 关于页停着跨过北京时间零点：时间自己补上日期，不多发请求', async () => {
  const fixture = fixtureFile(sameVersion)
  L = await launch({ env: { CREWDECK_TEST_RELEASE: `file:${fixture.file}` } })
  const settings = await openSettings(L)
  await settings.clock.install({ time: new Date('2026-12-16T23:59:00+08:00') })
  await settings.reload()
  await settings.getByRole('button', { name: '关于', exact: true }).click()
  // 主进程真去查用的是真实时间，和页面里装的假时钟不一定同一天：这里只认「已是最新」，可能带日期
  await expect(aboutState(settings)).toHaveText(/^已是最新 · (\d{1,2}\/\d{1,2} )?\d{2}:\d{2} 查过检查更新$/)
  const calls = fixture.calls()
  await sendStatus(settings, { phase: 'latest', at: Date.parse('2026-12-16T23:59:00+08:00') })
  await expect(aboutState(settings)).toHaveText('已是最新 · 23:59 查过检查更新')
  await settings.clock.fastForward('20:00')
  await expect(aboutState(settings)).toHaveText('已是最新 · 12/16 23:59 查过检查更新')
  expect(fixture.calls()).toBe(calls)
})

test('1-6 从更新卡直达「设置 › 关于」新开窗口只查一次', async () => {
  const fixture = fixtureFile(sameVersion)
  L = await launch({ env: { CREWDECK_TEST_RELEASE: `file:${fixture.file}` } })
  await expect.poll(fixture.calls).toBe(1)
  for (const expected of [2, 3]) {
    const next = L.app.waitForEvent('window', { predicate: (p) => p.url().includes('settings.html') })
    await L.page.evaluate(() => window.crewdeck.openSettings('about'))
    const settings = await next
    await expect(aboutState(settings)).toHaveText(latestText)
    await settings.waitForTimeout(500)
    expect(fixture.calls()).toBe(expected)
    await settings.close()
  }
})
