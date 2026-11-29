import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, launch, seedEmployee, tmp, type Launched } from './helpers'

// 0.8.6：干活那一行说清在干什么——长 heredoc 只露摘要；两步之间写刚做完的一步和过了多久

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

async function setup(brain: 'dsh' | 'codex' = 'dsh') {
  const root = tmp('root')
  const state = tmp('state')
  seedEmployee(root, '甲', config({ 名字: '甲员工', 主脑: brain, 能换成: brain === 'dsh' ? ['codex'] : ['dsh'], 工作目录: '{根}/项目' }), '我是甲员工。')
  fs.mkdirSync(path.join(root, '项目'), { recursive: true })
  acceptGuard({ root, state }, '甲')
  L = await launch({ root, state })
  await L.page.locator('.row[data-emp="甲"]').click()
  return L
}

async function say(page: Page, text: string) {
  await page.getByLabel('输入框').fill(text)
  await page.getByLabel('输入框').press('Enter')
}

test('E1 窄窗口 + 几十行 heredoc 写长文件名：那一行最多两行、不露脚本正文，原始记录里是全文', async () => {
  const { page, app } = await setup()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(860, 640))
  await say(page, '写脚本')
  const typing = page.locator('.typing')
  await expect(typing).toContainText('写 空间')
  await expect(typing).toContainText('第 1 步')
  await expect(typing).not.toContainText('import collections')
  await expect(typing).not.toContainText('<<')
  const lines = await page.locator('.typing .what').evaluate((el) => {
    const lh = parseFloat(getComputedStyle(el).lineHeight)
    return { h: el.getBoundingClientRect().height, lh }
  })
  expect(lines.lh).toBeGreaterThan(0)
  expect(lines.h).toBeLessThanOrEqual(lines.lh * 2 + 1)
  await expect(page.locator('.say').last()).toHaveText('脚本写完了。', { timeout: 10000 })
  await page.locator('.steps summary').click()
  await page.getByRole('button', { name: '看原始记录' }).click()
  const raw = page.getByRole('dialog', { name: '原始记录' })
  await expect(raw).toContainText('空间盘点')
  await expect(raw).toContainText('import collections')
})

test('E2 一步做完停一会儿再开下一步：对话写「刚跑完…（已经 N 秒）」，侧栏也留出步数和耗时', async () => {
  const { page, app } = await setup()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(860, 640))
  await say(page, '两步')
  const typing = page.locator('.typing')
  await expect(typing).toContainText('刚跑完命令 npm test · 第 1 步')
  await expect(typing).toContainText(/已经 [1-9]\d* 秒/)
  const row = page.locator('.row[data-emp="甲"] .pv')
  await expect(row.locator('.st')).toHaveText('跑完')
  await expect(row).toContainText('npm test')
  await expect(row).toContainText('第 1 步')
  await expect(row).toContainText(/[1-9]\d* 秒/)
  const visible = await row.evaluate((el) => {
    const tail = el.querySelector('.tail')
    if (!tail) return false
    const a = el.getBoundingClientRect()
    const b = tail.getBoundingClientRect()
    return b.width > 0 && b.left >= a.left && b.right <= a.right + 0.5
  })
  expect(visible).toBe(true)
  await expect(page.locator('.say').last()).toHaveText('两步做完了。', { timeout: 10000 })
  await expect(typing).toHaveCount(0)
})

test('E3 同轮点选项不算开新的一轮：答题后仍写着刚跑完的那一步', async () => {
  const { page } = await setup('codex')
  await say(page, '先做再问')
  const typing = page.locator('.typing')
  await expect(typing).toContainText('刚跑完命令 npm test · 第 1 步')
  await page.locator('.msg-choice').getByRole('button', { name: '狗', exact: true }).click()
  await expect(typing).toContainText('刚跑完命令 npm test · 第 1 步')
  await expect(page.locator('.say').last()).toHaveText('你选了：狗', { timeout: 10000 })
})