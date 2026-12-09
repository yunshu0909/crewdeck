import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { confirmBrainSwitch, REPO, launch, tmp, type Launched } from './helpers'

// 第三方接入：配 Key → 自动测通 → 大脑面板出现 → 发话走这家 → 换 Key 自动重测继续用。
// 全程用假 Claude，不联网、不碰真实 Key。

const FAKE_PROVIDER = path.join(REPO, 'tests', 'fakes', 'fake-claude-provider.mjs')

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

async function list(page: Launched['page']) {
  return page.evaluate(() => window.crewdeck.providerList())
}
async function waitIdle(page: Launched['page']) {
  await expect.poll(async () => (await list(page)).retesting.length, { timeout: 20000 }).toBe(0)
}

test('P1 配 Key 自动测通；面板只列测通的；发话走这家；换 Key 自动重测继续用', async () => {
  const envLog = path.join(tmp('provider-env'), 'env.jsonl')
  const controlLog = path.join(tmp('provider-control'), 'control.jsonl')
  L = await launch({ env: { CREWDECK_BRAIN_CLAUDE: FAKE_PROVIDER, FAKE_PROVIDER_ENV_LOG: envLog, FAKE_PROVIDER_CONTROL_LOG: controlLog } })
  const { page } = L
  page.on('dialog', (d) => void d.accept())

  // 配 Key → 主进程自动重测
  await page.evaluate(() => window.crewdeck.providerSetKey('deepseek', 'sk-demo-12345678'))
  await waitIdle(page)
  const first = await list(page)
  const deepseek = first.providers.find((p) => p.id === 'deepseek')!
  expect(deepseek.keyTail).toBe('5678')
  expect(deepseek.models.map((m) => m.name)).toEqual(['deepseek-flash'])
  expect(deepseek.lastResults['deepseek-flash']?.ok).toBe(true)
  // 只有测通的两家之外的模型还没配，不出现
  expect(first.providers.find((p) => p.id === 'zhipu-api')!.lastResults).toEqual({})

  // 建演练员工 → 换成 Claude Code → 模型下拉里出现 DeepSeek 分组
  await page.getByRole('button', { name: '建演练员工' }).click()
  await page.getByRole('button', { name: '大脑' }).click()
  await page.getByRole('button', { name: '换成 Claude Code' }).click()
  await confirmBrainSwitch(page)
  await expect(page.getByRole('button', { name: '大脑' })).toContainText('Claude Code')
  await page.getByRole('button', { name: '大脑' }).click()
  const model = page.getByLabel('模型', { exact: true })
  await expect(model.locator('optgroup[label="DeepSeek"] option')).toHaveCount(1)
  await model.selectOption('deepseek/deepseek-flash')
  // 第三方模型也有思考档位：照它自己的 + 这家报的几档
  const effort = page.getByLabel('思考等级', { exact: true })
  await expect(effort.locator('option')).toHaveText(['照它自己的设置', 'low', 'high', 'max'])
  await effort.selectOption('high')
  await page.getByRole('button', { name: '大脑' }).click()

  // 发一句：走第三方，环境只有这家的地址/Key/原生模型，没有官方 OAuth
  await page.getByLabel('输入框').fill('你好')
  await page.getByLabel('输入框').press('Enter')
  try {
    await expect(page.locator('.say').last()).toContainText('收到')
  } catch (e) {
    console.log('--- 主进程 stderr ---\n' + L.logs.join(''))
    console.log('--- 环境记录 ---\n' + (fs.existsSync(envLog) ? fs.readFileSync(envLog, 'utf8') : '(无)'))
    console.log('--- 页面文字 ---\n' + (await page.locator('body').innerText()).slice(-1500))
    throw e
  }
  const envs = fs.readFileSync(envLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
  const talk = envs.filter((e) => !(e.args as string[]).includes('--print')).pop()!
  expect(talk.baseUrl).toBe('https://api.deepseek.com/anthropic')
  expect(talk.model).toBe('deepseek-flash')
  expect(talk.authToken).toBe(true)
  expect(talk.oauth).toBe(false)
  expect(talk.effort).toBe('high')

  // 换 Key：旧结果作废、自动重测、测通后继续用
  const before = envs.length
  await page.evaluate(() => window.crewdeck.providerSetKey('deepseek', 'sk-demo-87654321'))
  await waitIdle(page)
  const second = await list(page)
  const ds2 = second.providers.find((p) => p.id === 'deepseek')!
  expect(ds2.keyTail).toBe('4321')
  expect(ds2.lastResults['deepseek-flash']?.ok).toBe(true)
  const after = fs.readFileSync(envLog, 'utf8').trim().split('\n').length
  expect(after).toBeGreaterThan(before)
  await page.getByLabel('输入框').fill('再说一句')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say').last()).toContainText('收到')

  // 会话中途换思考档位：走 Claude 的控制协议立即切，不用重开会话
  await page.getByRole('button', { name: '大脑' }).click()
  await page.getByLabel('思考等级', { exact: true }).selectOption('low')
  await page.getByRole('button', { name: '大脑' }).click()
  await page.getByLabel('输入框').fill('换档位再说')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say').last()).toContainText('收到')
  await expect.poll(() => fs.existsSync(controlLog)).toBe(true)
  const controls = fs.readFileSync(controlLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
  expect(controls.some((c) => (c.settings as Record<string, unknown> | undefined)?.effortLevel === 'low')).toBe(true)
})
