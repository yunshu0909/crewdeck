import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { REPO, launch, tmp } from './helpers'

test('同一个 Claude 窗口换到第三方，短话直交，长对话由所选供应商压缩，限流后能恢复', async ({}, testInfo) => {
  test.setTimeout(90000)
  const previous = '这份订单要核对第二行金额，先确认税后金额'
  const log = path.join(tmp('model-swap'), 'launches.jsonl')
  const fault = path.join(path.dirname(log), '模拟限流')
  const drafts = path.join(path.dirname(log), 'drafts.jsonl')
  const summary = '## 手上的活\n核对客户报价\n\n## 最近委托和没定的事\n待核对\n\n## 最近几轮原话\n老板：复核。\n\n## 更多去哪看\n记录'
  const L = await launch({ env: {
    CREWDECK_BRAIN_CLAUDE: path.join(REPO, 'tests/fakes/fake-claude-provider.mjs'),
    FAKE_PROVIDER_ENV_LOG: log, FAKE_PROVIDER_DRAFT_LOG: drafts,
    FAKE_PROVIDER_DRAFT_ERROR_FILE: fault, FAKE_HANDOFF_BODY: summary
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
    await expect(handoff).toContainText(previous)
    await page.screenshot({ animations: 'disabled', path: testInfo.outputPath('换模型后查看交接.png') })
    const processes = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { baseUrl: string; args: string[] })
    const thirdParty = processes.find(({ baseUrl, args }) => baseUrl && args.includes('--session-id'))!
    expect(thirdParty.args).not.toContain('--resume')
    const prompt = thirdParty.args[thirdParty.args.indexOf('--append-system-prompt') + 1]
    expect(prompt).toContain(previous)
    expect(prompt).toContain('## 派活')
    await page.keyboard.press('Escape')
    await page.evaluate(() => window.crewdeck.providerSetKey('kimi-api', 'sk-' + crypto.randomUUID()))
    await expect.poll(async () => (await page.evaluate(() => window.crewdeck.providerList())).retesting.length).toBe(0)
    const quote = '第三方轮独有的客户报价细节甲乙丙'
    await say(quote + '核对单价。'.repeat(370))
    const kimi = 'kimi-api/kimi-k3'
    const deepseek = 'deepseek/deepseek-flash'
    for (const [index, model] of [kimi, deepseek, kimi, deepseek].entries()) {
      const fail = index % 2 === 1
      if (fail) fs.writeFileSync(fault, '429')
      else fs.rmSync(fault, { force: true })
      await page.evaluate(({ id, model }) => window.crewdeck.setBrainSetting(id, 'claude', { 模型: model, 思考: 'low' }), { id, model })
      await say('新一轮报价' + index + '逐笔核算。'.repeat(370))
      const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
      const writes = calls.filter(c => c.args.includes('-p') && c.args.includes('json'))
      expect(writes).toHaveLength(index + 1)
      const chat = calls.filter(c => c.args.includes('--session-id')).at(-1)
      const baseUrl = model === kimi ? 'https://api.moonshot.cn/anthropic' : 'https://api.deepseek.com/anthropic'
      expect(writes.at(-1)).toMatchObject({ baseUrl, model: model.split('/')[1], effort: 'low' })
      expect(chat.baseUrl).toBe(baseUrl)
      const input = JSON.parse(fs.readFileSync(drafts, 'utf8').trim().split('\n').at(-1)!).input
      expect(input).toContain(index ? '新一轮报价' + (index - 1) : quote)
      expect(input).not.toContain('新一轮报价' + index)
      expect(chat.args[chat.args.indexOf('--append-system-prompt') + 1]).toContain(fail ? '新一轮报价' + (index - 1) : summary)
      console.log('只读代写与主对话同一家', model, fail ? '限流，收到简版和原话' : '收到压缩稿')
    }
  } finally {
    await L.app.close().catch(() => undefined)
  }
})
