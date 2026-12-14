import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { confirmBrainSwitch, REPO, launch, tmp } from './helpers'

// P3：同一次运行里连发两条，必须复用同一段第三方会话；不能每条消息都新起一个进程。
const FAKE_PROVIDER = path.join(REPO, 'tests', 'fakes', 'fake-claude-provider.mjs')

test('P3 从 Codex 一步切到第三方 Claude 模型，只给摘要，连发沿用一段会话', async () => {
  const oldText = '这段完整的演练对话只允许旧的官方大脑收到'
  const draft = '## 手上的活\n临时员工在核对交接。\n\n## 最近委托和没定的事\n继续核对当前工作。\n\n## 最近几轮原话\n仅交接要点。\n\n## 更多去哪看\n本机资料'
  const envLog = path.join(tmp('provider-ctx'), 'env.jsonl')
  const L = await launch({ env: { CREWDECK_BRAIN_CLAUDE: FAKE_PROVIDER, FAKE_PROVIDER_ENV_LOG: envLog, FAKE_CLAUDE_LOGIN: 'none', FAKE_HANDOFF_BODY: draft } })
  try {
    const { page } = L
    page.on('dialog', (d) => void d.accept())
    await page.evaluate(() => window.crewdeck.providerSetKey('deepseek', 'sk-demo-12345678'))
    await expect.poll(async () => (await page.evaluate(() => window.crewdeck.providerList())).retesting.length, { timeout: 20000 }).toBe(0)
    await page.getByRole('button', { name: '建演练员工' }).click()
    const say = async (t: string) => {
      await page.getByLabel('输入框').fill(t)
      await page.getByLabel('输入框').press('Enter')
      await expect(page.locator('.say').last()).toContainText('收到')
    }
    await say(oldText)
    await page.getByRole('button', { name: '大脑', exact: true }).click()
    await page.getByRole('button', { name: '换成 Claude Code' }).click()
    await page.getByLabel('切换模型').selectOption('deepseek/deepseek-flash')
    await expect(page.locator('.brain-pop')).toContainText(/单独计费.*只交接对话摘要/)
    await confirmBrainSwitch(page, 'deepseek/deepseek-flash')
    await expect(page.locator('.brain-provider')).toHaveText('DeepSeek')
    await expect(page.getByRole('button', { name: '大脑', exact: true })).toContainText('Claude Code')
    await expect(page.locator('.handoff-card')).toHaveAttribute('title', /DeepSeek · deepseek-flash/)
    await expect(page.getByRole('dialog', { name: '大脑详情' })).toHaveCount(0)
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
    const args = third[0]!.args as string[]
    const instructions = args[args.indexOf('--append-system-prompt') + 1]
    expect(instructions).toContain('临时员工在核对交接。')
    expect(instructions).not.toContain(oldText)
    expect(instructions).not.toContain('{员工文件夹}')
  } finally {
    await L.app.close().catch(() => undefined)
  }
})
