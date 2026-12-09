import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { REPO, launch, tmp } from './helpers'

test('同一个 Claude 窗口换到第三方，第一句接手，交接要点能打开', async ({}, testInfo) => {
  test.setTimeout(90000)
  const previous = '这份订单要核对第二行金额，原话留在官方会话'
  const summary = '目前在复核订单第二行的合计。'
  const draft = `## 手上的活
${summary}

## 最近委托和没定的事
确认税后金额。

## 最近几轮原话
仅交接要点。

## 更多去哪看
本机记录。`
  const log = path.join(tmp('model-swap'), 'launches.jsonl')
  const L = await launch({ env: {
    CREWDECK_BRAIN_CLAUDE: path.join(REPO, 'tests/fakes/fake-claude-provider.mjs'),
    FAKE_PROVIDER_ENV_LOG: log,
    FAKE_HANDOFF_BODY: draft
  } })
  try {
    const { page } = L
    page.on('dialog', (d) => void d.accept())
    await page.evaluate(() => window.crewdeck.providerSetKey('deepseek', 'sk-demo-12345678'))
    await expect.poll(async () => (await page.evaluate(() => window.crewdeck.providerList())).retesting.length).toBe(0)
    await page.getByRole('button', { name: '建演练员工' }).click()
    const id = (await page.evaluate(() => window.crewdeck.list())).find((e) => e.名字.includes('演练'))!.id
    await page.evaluate((id) => window.crewdeck.switchBrain(id, 'claude'), id)
    const say = async (text: string) => {
      const replies = page.locator('.say')
      const count = await replies.count()
      await page.getByLabel('输入框').fill(text)
      await page.getByLabel('输入框').press('Enter')
      await expect(replies).toHaveCount(count + 1, { timeout: 20000 })
      await expect(replies.last()).toContainText('收到')
      await expect.poll(async () => (await page.evaluate((id) => window.crewdeck.runtime(id), id)).状态).toBe('空闲')
    }
    await say(previous)
    await expect(page.locator('.say').last()).toContainText('收到')
    await page.evaluate((id) => window.crewdeck.setBrainSetting(id, 'claude', { 模型: 'deepseek/deepseek-flash' }), id)
    await say('接着算')
    await expect(page.getByRole('button', { name: '大脑', exact: true })).toContainText('Claude Code')
    const entry = page.getByRole('button', { name: /新开了一段.*交接要点/ })
    await entry.click()
    const handoff = page.getByRole('dialog', { name: '交接要点' })
    await expect(handoff).toContainText(summary)
    await page.screenshot({ animations: 'disabled', path: testInfo.outputPath('换模型后查看交接.png') })
    const processes = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { baseUrl: string; args: string[] })
    const thirdParty = processes.find(({ baseUrl, args }) => baseUrl && args.includes('--session-id'))!
    expect(thirdParty.args).not.toContain('--resume')
    const prompt = thirdParty.args[thirdParty.args.indexOf('--append-system-prompt') + 1]
    expect(prompt).toContain(summary)
    expect(prompt).not.toContain(previous)
  } finally {
    await L.app.close().catch(() => undefined)
  }
})
