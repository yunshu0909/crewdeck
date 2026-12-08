import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { REPO, launch, tmp } from './helpers'

// P3：同一次运行里连发两条，必须复用同一段第三方会话；不能每条消息都新起一个进程。
const FAKE_PROVIDER = path.join(REPO, 'tests', 'fakes', 'fake-claude-provider.mjs')

test('P3 第三方模型连发两条：同一段会话，不每条新开', async () => {
  const envLog = path.join(tmp('provider-ctx'), 'env.jsonl')
  const L = await launch({ env: { CREWDECK_BRAIN_CLAUDE: FAKE_PROVIDER, FAKE_PROVIDER_ENV_LOG: envLog, FAKE_CLAUDE_LOGIN: 'none' } })
  try {
    const { page } = L
    page.on('dialog', (d) => void d.accept())
    await page.evaluate(() => window.crewdeck.providerSetKey('deepseek', 'sk-demo-12345678'))
    await expect.poll(async () => (await page.evaluate(() => window.crewdeck.providerList())).retesting.length, { timeout: 20000 }).toBe(0)
    await page.getByRole('button', { name: '建演练员工' }).click()
    await page.getByRole('button', { name: '大脑' }).click()
    await page.getByRole('button', { name: '换成 Claude Code' }).click()
    await expect(page.getByRole('button', { name: '大脑' })).toContainText('Claude Code')
    // 等换完真正收起面板再打开：换大脑的最后一步也会收面板，太早点会把它又关回去（这个测试原来就有时序不稳）
    await expect(page.getByRole('dialog', { name: '大脑详情' })).toHaveCount(0)
    await page.getByRole('button', { name: '大脑' }).click()
    await page.getByLabel('模型', { exact: true }).selectOption('deepseek/deepseek-flash')
    await page.getByRole('button', { name: '大脑' }).click()
    const say = async (t: string) => {
      await page.getByLabel('输入框').fill(t)
      await page.getByLabel('输入框').press('Enter')
      await expect(page.locator('.say').last()).toContainText('收到')
    }
    const id = (await page.evaluate(() => window.crewdeck.list())).find((x) => x.名字.includes('演练'))!.id
    await say('第一句')
    // 模拟「每轮回到空闲、界面刷新运行状态」：这一下不能把第三方会话关掉
    await expect.poll(async () => (await page.evaluate((x) => window.crewdeck.runtime(x), id)).状态, { timeout: 10000 }).toBe('空闲')
    const before = await page.evaluate((x) => window.crewdeck.runtime(x), id)
    console.log('状态查询时的大脑登录：', before.大脑?.登录)
    await page.evaluate((x) => window.crewdeck.runtime(x), id)
    await page.waitForTimeout(300)
    await say('第二句')
    const envs = fs.readFileSync(envLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
    const third = envs.filter((e) => !(e.args as string[]).includes('--print') && e.baseUrl === 'https://api.deepseek.com/anthropic')
    console.log('第三方交互启动次数', third.length)
    expect(third.length).toBe(1)
  } finally {
    await L.app.close().catch(() => undefined)
  }
})
