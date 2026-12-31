import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { BRAIN_UP, config, launch, seedEmployee, tmp } from './helpers'

test('DeepSeek 后台轮不说话时托盘跟上工具步骤，主动进度优先，结案照旧', async () => {
  const root = tmp('dsh-task-progress')
  const state = tmp('state')
  fs.mkdirSync(path.join(root, '演练项目'))
  const dir = seedEmployee(root, '甲', config({ 主脑: 'claude', 能换成: ['dsh'] }), '只做演练。')
  fs.writeFileSync(path.join(dir, '大脑设置.json'), JSON.stringify({ dsh: { 模型: 'deepseek-flash' } }))
  acceptGuard({ root, state }, '甲')
  const evidence = process.env.CREWDECK_DSH_PROGRESS_EVIDENCE
  const before = process.env.CREWDECK_DSH_PROGRESS_BASELINE === '1'
  const hold = Number(process.env.CREWDECK_DSH_PROGRESS_HOLD_MS) || 0
  if (hold) test.setTimeout(2 * hold + 60_000)
  const { app, page, fake } = await launch({
    root, state, env: { FAKE_TASK_PILOT: '1', FAKE_TASK_PILOT_BRAIN: 'dsh' }
  })
  try {
    await page.locator('.row[data-emp="甲"]').click()
    const input = page.getByLabel('输入框')
    await input.fill('试派 后台步骤演练')
    await input.press('Enter')
    const tray = page.getByLabel('手上的活')
    const row = tray.locator('.t-row', { hasText: '后台步骤演练' })
    await row.locator('.t-head').click()
    const panel = page.getByRole('complementary', { name: '进度记录' })
    const progress = panel.locator('.t-prog')
    const step = async (name: string) => {
      fs.writeFileSync(path.join(fake.mark, '后台步骤-' + name), '')
      await expect.poll(() => fake.read().some((event) => event.类 === '后台步骤' && event.阶段 === name)).toBe(true)
    }
    const status = async (text: string, file?: string, wait = 0) => {
      await expect(progress).toHaveText(before ? '在干活（没报进度）' : text)
      await expect(panel).not.toContainText(/npm test|review\.py|演练项目\/说明|演练思考文字/)
      if (evidence && file) await panel.screenshot({ animations: 'disabled', path: path.join(evidence, file) })
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait))
    }

    await expect.poll(() => fake.read().find((event) => event.类 === '一轮' && /\n---\n\s*后台步骤演练$/.test(String(event.内容)))?.内容, BRAIN_UP)
      .toContain('做完一段，单独写一行「进度：……」')
    await status('在核对资料', '01-读资料.png')
    await step('测试')
    await status('在跑全套测试', '02-跑测试.png', hold)
    await step('读完')
    await expect(progress).toHaveText(before ? '在干活（没报进度）' : '在跑全套测试')
    await step('测试转后台')
    await status('在等全套测试结果', '03-测试转后台.png')
    await step('接着读资料')
    await status('在核对资料')
    await step('资料核对完')
    await status('在等帮手继续')
    await step('查看测试')
    await status('在等全套测试结果', undefined, hold / 10)
    await step('审核')
    await status('在等检查结果', '04-等检查.png', hold / 10)
    await step('等待')
    await expect(progress).toHaveText(before ? '在干活（没报进度）' : '在等帮手继续')
    await step('主动报')
    await expect(progress).toHaveText('已核对检查结果，正在改代码')
    await expect(panel.locator('.tl-item').first()).toContainText('已核对检查结果，正在改代码')
    // 拨主进程时钟后让帮手安静停在同一个编辑步骤，验证无需新事件也会自动更新。
    await app.evaluate((_, at) => {
      const hooks = globalThis as unknown as { __crewdeckSetNow: (time: string) => void }
      hooks.__crewdeckSetNow(at)
    }, new Date(Date.now() + 90_000).toISOString())
    await expect(progress).toHaveText(before ? '已核对检查结果，正在改代码' : '在改文件')
    if (evidence) await panel.screenshot({ animations: 'disabled', path: path.join(evidence, '05-旧进度过期.png') })
    const history = panel.locator('.tl-box')
    await expect(history).toContainText('已核对检查结果，正在改代码')
    await expect(history).not.toContainText(/演练思考文字|在跑全套测试|npm test|review\.py/)
    await step('结束')
    await expect(progress).toHaveText('演练核对完成', { timeout: 10_000 })
  } finally {
    await app.close()
  }
})
