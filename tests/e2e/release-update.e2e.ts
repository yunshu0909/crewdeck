import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { launch, openSettings, REPO, tmp, type Launched } from './helpers'

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close()
  L = undefined
})

const version = fs.readFileSync(path.join(REPO, 'VERSION'), 'utf8').trim()
const newer = version.replace(/\d+$/, (patch) => String(Number(patch) + 1))

test('较新正式版在启动后和关于页都可点，打开同一个下载页', async () => {
  const log = path.join(tmp('release-open'), 'opened.jsonl')
  L = await launch({ env: {
    CREWDECK_TEST_RELEASE: JSON.stringify({ tag_name: `v${newer}`, html_url: 'https://example.com/irrelevant' }),
    CREWDECK_OPEN_LOG: log
  } })
  const buttonName = `有新版 ${newer}`
  const mainButton = L.page.getByRole('button', { name: buttonName, exact: true })
  await expect(mainButton).toBeVisible()
  await mainButton.click()

  const settings = await openSettings(L)
  await settings.getByRole('button', { name: '关于', exact: true }).click()
  await expect(settings.getByText(version, { exact: true })).toBeVisible()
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
    await expect(settings.getByText(version, { exact: true })).toBeVisible()
    await expect(settings.getByRole('button', { name: /^有新版 / })).toHaveCount(0)
    await expect(L.page.getByRole('button', { name: /^有新版 / })).toHaveCount(0)
  })
}
