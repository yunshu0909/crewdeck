import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { launch, openSettings, type Launched } from './helpers'

// 问题池 #84：Antigravity 卡片——后台还在查时旧数不标红、写「更新中」；Four Hour 认成 5 小时；
// 组名换中文并落盘、重启还分得清；刷新时间 1970 的那组当没开始计时，显示 100%。
// 问题池 #83：额度页 DeepSeek 那行按实际配置写（千帆套餐 / 千帆按量 / 官方按量 / 中性）。

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

const HOUR = 60 * 60 * 1000
const agyReset = () => new Date(Date.now() + 70 * HOUR).toISOString().replace(/\.\d+Z$/, 'Z')
const card = (s: Page, name: string) => s.locator('.quota-card').filter({ has: s.locator('.quota-name', { hasText: name }) })

async function openQuota(): Promise<Page> {
  const settings = await openSettings(L!)
  const nav = settings.locator('.sw-nav button')
  await expect(nav).toHaveText(['用量', '员工', '额度', '大脑接入', '技能与插件', 'API 密钥', '通知', '关于'])
  await settings.getByRole('button', { name: '额度', exact: true }).click()
  await expect(settings.locator('.sw-head h2')).toHaveText('额度')
  return settings
}

/** 假 agy usage 起了几次（这次运行的替身记录）。 */
const 数启动 = (): number => L!.fake.read().filter((r) => r.类 === '环境' && Array.isArray(r.参数) && (r.参数 as string[]).includes('usage')).length

/** 往状态目录放一份几小时前的 Antigravity 旧数（剩下的都放将来，别让它先过期）。 */
function 写旧数(state: string, at: number, left: number): void {
  fs.mkdirSync(path.join(state, '额度'), { recursive: true })
  fs.writeFileSync(
    path.join(state, '额度', 'agy.json'),
    JSON.stringify({
      时刻: at,
      窗口: [
        { 名: '5 小时', 剩: left, 刷新于: at + 6 * HOUR },
        { 名: '每周', 剩: left, 刷新于: at + 5 * 24 * HOUR }
      ]
    })
  )
}

const 四行中文名 = ['Gemini 模型 · 5 小时', 'Gemini 模型 · 每周', 'Claude 和 GPT 模型 · 5 小时', 'Claude 和 GPT 模型 · 每周']

test('E1 后台还在查时：几小时前的 0% 不标红，写「上次查于 … · 更新中」，查到新数才正常', async () => {
  L = await launch({ env: { FAKE_AGY_MULTI: '1', FAKE_AGY_LEFT: '62', FAKE_AGY_RESET: agyReset(), FAKE_AGY_USAGE_DELAY: '2500' } })
  写旧数(L.state, Date.now() - 4 * HOUR, 0)
  const s = await openQuota()
  const agy = card(s, 'Antigravity')

  // 先画的是 4 小时前的 0%：不按现状标红，卡底写明是上次查的、还在更新
  await expect(agy.locator('.quota-win-val').first()).toContainText('0%')
  await expect(agy.locator('.quota-src')).toHaveText(/^上次查于 .* · 更新中$/)
  await expect(agy.locator('.quota-win').first()).not.toHaveClass(/quota-out/)
  await expect(agy.locator('.quota-win').first()).not.toHaveClass(/quota-warn/)

  // 新数回来：换成中文组名的新数，不再写更新中
  await expect(agy.locator('.quota-win-lab')).toHaveText(['Gemini 模型 · 每周', 'Claude 模型 · 每天'], { timeout: 15000 })
  await expect(agy.locator('.quota-win-val').first()).toContainText('62%')
  await expect(agy.locator('.quota-src')).toHaveText(/^\d\d:\d\d 查的$/)
})

test('E2 四行：中文组名和 5 小时；1970 那行 100% 不写已过刷新时间；回到窗口不重查；重启后还分得清', async () => {
  L = await launch({ env: { FAKE_AGY_FOUR: '1', FAKE_AGY_RESET: agyReset() } })
  const s = await openQuota()
  const agy = card(s, 'Antigravity')
  await expect(agy.locator('.quota-win-lab')).toHaveText(四行中文名, { timeout: 15000 })
  await expect(agy.locator('.quota-win-val')).toHaveText(['剩 100%', '剩 100%', '剩 100%', '剩 100%'])
  await expect(agy).not.toContainText('已过刷新时间')

  // 1970 那行算新数：回到窗口不重新起 agy
  const n = 数启动()
  await s.waitForTimeout(1600)
  await s.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(agy.locator('.quota-win-lab')).toHaveText(四行中文名)
  expect(数启动()).toBe(n)

  // 重启 Crewdeck：同一份状态目录，四行名字还分得清
  const state = L.state
  await L.app.close()
  L = undefined
  L = await launch({ state, env: { FAKE_AGY_FOUR: '1', FAKE_AGY_RESET: agyReset() } })
  const s2 = await openQuota()
  const agy2 = card(s2, 'Antigravity')
  await expect(agy2.locator('.quota-win-lab')).toHaveText(四行中文名, { timeout: 15000 })
  await expect(agy2.locator('.quota-win-val').last()).toHaveText('剩 100%')
})

for (const [plan, endpoint] of [
  ['Token Plan', 'tokenplan/personal'],
  ['Coding Plan', 'coding']
]) {
  test(`E3 DeepSeek 那行：配置为千帆 ${plan} 时显示对应的套餐名`, async () => {
    L = await launch()
    const desktop = path.join(L.dshHome, 'profiles', 'desktop')
    fs.mkdirSync(desktop, { recursive: true })
    fs.writeFileSync(
      path.join(desktop, 'cordis.patch.yml'),
      [
        '- id: llm-pi-ai',
        '  config:',
        '    providers:',
        '      baiduqianfan:',
        '        displayName: 百度千帆',
        `        baseURL: https://qianfan.baidubce.com/v2/${endpoint}`,
        '- id: agent-default-model',
        '  config:',
        '    provider: baiduqianfan',
        '    model: deepseek-v4.1-flash-1017',
        ''
      ].join('\n')
    )
    const s = await openQuota()
    const payg = s.locator('.quota-payg')
    await expect(payg).toContainText('DeepSeek Harness')
    await expect(payg.locator('.quota-tier')).toHaveText('套餐')
    await expect(payg.locator('.quota-payg-right')).toHaveText(`默认走千帆 ${plan} 套餐，额度看千帆控制台`)
    await expect(payg).not.toContainText('按量付费')
    await expect(payg).not.toContainText('没有额度')
  })
}

test('E4 后台已查超过 10 秒时切页签回来：旧数仍写「更新中」、不标红', async () => {
  L = await launch({ env: { FAKE_AGY_MULTI: '1', FAKE_AGY_LEFT: '62', FAKE_AGY_RESET: agyReset(), FAKE_AGY_USAGE_DELAY: '12000' } })
  写旧数(L.state, Date.now() - 4 * HOUR, 0)
  const s = await openQuota()
  const agy = card(s, 'Antigravity')
  await expect(agy.locator('.quota-src')).toHaveText(/^上次查于 .* · 更新中$/)

  // 10 秒保底把进度条收掉，但查询还在后台跑：就停在原页面，旧数仍不能标红、仍写更新中
  await s.waitForTimeout(10_500)
  await expect(agy.locator('.quota-progress')).toHaveCount(0)
  await expect(agy.locator('.quota-src')).toHaveText(/^上次查于 .* · 更新中$/)
  await expect(agy.locator('.quota-win').first()).not.toHaveClass(/quota-out/)
  await expect(agy.locator('.quota-win').first()).not.toHaveClass(/quota-warn/)

  // 这时切走再回来，也不能退回「查的」和红色
  await s.getByRole('button', { name: '用量', exact: true }).click()
  await s.getByRole('button', { name: '额度', exact: true }).click()
  const back = card(s, 'Antigravity')
  await expect(back.locator('.quota-src')).toHaveText(/^上次查于 .* · 更新中$/)
  await expect(back.locator('.quota-win').first()).not.toHaveClass(/quota-out/)
  await expect(back.locator('.quota-win').first()).not.toHaveClass(/quota-warn/)

  // 后台查回来就换上新的
  await expect(back.locator('.quota-win-lab').first()).toHaveText('Gemini 模型 · 每周', { timeout: 15000 })
  await expect(back.locator('.quota-src')).toHaveText(/^\d\d:\d\d 查的$/)
})


test('E5 千帆通用端点（按量）：写按量付费，指引去千帆控制台而不是 DeepSeek', async () => {
  L = await launch()
  const desktop = path.join(L.dshHome, 'profiles', 'desktop')
  fs.mkdirSync(desktop, { recursive: true })
  fs.writeFileSync(
    path.join(desktop, 'cordis.patch.yml'),
    [
      '- id: llm-pi-ai',
      '  config:',
      '    providers:',
      '      corp-models:',
      '        baseURL: https://qianfan.baidubce.com/v2',
      '- id: agent-default-model',
      '  config:',
      '    provider: corp-models',
      '    model: deepseek-v4.1-flash-1017',
      ''
    ].join('\n')
  )
  const s = await openQuota()
  const payg = s.locator('.quota-payg')
  await expect(payg).toContainText('按量付费')
  await expect(payg).toContainText('余额看千帆控制台')
  await expect(payg).not.toContainText('千帆 Token Plan 套餐')
})


test('E6 刚升级就用旧缓存：窗口名重了不直接当新数，后台重查后四行分得清', async () => {
  L = await launch({ env: { FAKE_AGY_FOUR: '1', FAKE_AGY_RESET: agyReset() } })
  const future = Date.now() + 5 * 24 * HOUR
  fs.mkdirSync(path.join(L.state, '额度'), { recursive: true })
  fs.writeFileSync(
    path.join(L.state, '额度', 'agy.json'),
    JSON.stringify({
      时刻: Date.now() - 2 * 60_000,
      窗口: [
        { 名: '每周', 剩: 100, 刷新于: future },
        { 名: '5 小时', 剩: 100, 刷新于: future },
        { 名: '每周', 剩: 100, 刷新于: future },
        { 名: '5 小时', 剩: 100, 刷新于: future }
      ]
    })
  )
  const s = await openQuota()
  const agy = card(s, 'Antigravity')
  await expect(agy.locator('.quota-win-lab')).toHaveText(四行中文名, { timeout: 15000 })
  expect(数启动()).toBeGreaterThanOrEqual(1)
})
