import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { confirmBrainSwitch, REPO, launch, tmp, type Launched } from './helpers'

// #106：员工当前用的是第三方模型时，例行任务照它选的模型跑（老板 2026-12-14 选 A「照员工当前选的模型跑」）。
// 全程用假 Claude 和假 Key，不联网、不碰真实 Key。

const FAKE_PROVIDER = path.join(REPO, 'tests', 'fakes', 'fake-claude-provider.mjs')

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

type Entry = { 类: string; 内容: unknown; 例行任务?: { 事: string } }
const entries = (dir: string): Entry[] => {
  const f = path.join(dir, '对话', '0001.jsonl')
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Entry) : []
}

test('员工选了第三方模型：例行任务到点照样发给这家模型，员工做了，不记「没跑成」', async () => {
  const envLog = path.join(tmp('provider-env'), 'env.jsonl')
  L = await launch({ env: { CREWDECK_BRAIN_CLAUDE: FAKE_PROVIDER, FAKE_PROVIDER_ENV_LOG: envLog, CREWDECK_NOW: '2026-12-14T08:59:00' } })
  const { page, app } = L
  page.on('dialog', (d) => void d.accept())

  await page.evaluate(() => window.crewdeck.providerSetKey('deepseek', 'sk-demo-12345678'))
  await expect.poll(async () => (await page.evaluate(() => window.crewdeck.providerList())).retesting.length, { timeout: 20000 }).toBe(0)

  await page.getByRole('button', { name: '建演练员工' }).click()
  await page.getByRole('button', { name: '大脑' }).click()
  await page.getByRole('button', { name: '换成 Claude Code' }).click()
  await confirmBrainSwitch(page)
  await page.getByRole('button', { name: '大脑' }).click()
  await page.getByLabel('模型', { exact: true }).selectOption('deepseek/deepseek-flash')
  await page.getByRole('button', { name: '大脑' }).click()

  const dir = path.join(L.root, '员工', '演练员工')
  expect(fs.existsSync(dir)).toBe(true)
  fs.writeFileSync(path.join(dir, '例行任务.md'), '- 每天 9:00 查一遍报价\n')
  // 切走，让它不在眼前
  await app.evaluate(() => (globalThis as unknown as { __crewdeckSetFront: (v: boolean) => void }).__crewdeckSetFront(false))
  const tick = (now: string) => app.evaluate(async (_e, n) => {
    const g = globalThis as unknown as { __crewdeckSetNow: (s: string) => void; __crewdeckTickRoutines: () => Promise<void> }
    g.__crewdeckSetNow(n)
    await g.__crewdeckTickRoutines()
  }, now)
  await tick('2026-12-14T08:59:50')
  await tick('2026-12-14T09:00:20')

  await expect.poll(() => entries(dir).filter((e) => e.类 === '员工').length, { timeout: 20000 }).toBeGreaterThan(0)
  const runs = entries(dir).filter((e) => e.类 === '你' && e.例行任务)
  expect(runs).toHaveLength(1)
  expect(runs[0]!.例行任务).toMatchObject({ 事: '查一遍报价' })
  expect(JSON.stringify(entries(dir))).not.toContain('没跑成')
  // 这一轮走的是第三方：环境里是这家的地址和模型，没有官方登录
  const envs = fs.readFileSync(envLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
  const talk = envs.filter((e) => !(e.args as string[]).includes('--print')).pop()!
  expect(talk.baseUrl).toBe('https://api.deepseek.com/anthropic')
  expect(talk.model).toBe('deepseek-flash')
  expect(talk.oauth).toBe(false)
})
