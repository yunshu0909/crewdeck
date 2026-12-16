import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { launch, openSettings, REPO, tmp, type Launched } from './helpers'

import type { ReleaseUpdateStatus } from '../../src/shared/types'

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

const version = fs.readFileSync(path.join(REPO, 'VERSION'), 'utf8').trim()
const newer = version.replace(/\d+$/, (patch) => String(Number(patch) + 1))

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

for (const [name, fixture] of [
  ['同版', JSON.stringify({ tag_name: `v${version}` })],
  ['预览版', JSON.stringify({ tag_name: `v${newer}-rc.1`, prerelease: true })],
  ['没有 Release', '404'],
  ['网络错误', 'offline']
] as const) {
  test(`${name}时不显示提示，关于仍显示当前版本`, async () => {
    L = await launch({ env: { CREWDECK_TEST_RELEASE: fixture } })
    const settings = await openSettings(L)
    await settings.getByRole('button', { name: '关于', exact: true }).click()
    await expect(settings.locator('.box').first().getByText(version, { exact: true })).toBeVisible()
    await expect(settings.getByRole('button', { name: /新版|重启更新|去下载/ })).toHaveCount(0)
    await expect(L.page.getByRole('button', { name: /新版|重启更新|去下载/ })).toHaveCount(0)
  })
}

type Status = ReleaseUpdateStatus | { version: string; phase: 'retrying' }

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

test('后台下载及等待重试时，侧栏和关于不显示更新提示', async () => {
  L = await launch()
  const settings = await openSettings(L)
  await settings.getByRole('button', { name: '关于', exact: true }).click()
  for (const phase of ['downloading', 'retrying'] as const) {
    for (const page of [L.page, settings]) {
      await sendStatus(page, ready(0))
      await expect(page.getByText(readyText, { exact: page === L.page })).toBeVisible()
      await sendStatus(page, { version: newer, phase })
      await expect(page.getByText(/新版|去下载|重启更新/)).toHaveCount(0)
    }
  }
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
