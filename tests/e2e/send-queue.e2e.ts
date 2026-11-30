import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, launch, seedEmployee, tmp, type Launched } from './helpers'

let opened: Launched | undefined
test.afterEach(async () => {
  await opened?.app.close().catch(() => undefined)
  opened = undefined
})

async function start() {
  const root = tmp('queue-root')
  const state = tmp('queue-state')
  const dir = seedEmployee(root, '甲', config({ 名字: '甲员工' }), '我是甲员工。')
  acceptGuard({ root, state }, '甲')
  opened = await launch({ root, state })
  await opened.page.locator('.row[data-emp="甲"]').click()
  return { ...opened, dir }
}

async function say(page: Page, text: string) {
  const input = page.getByLabel('输入框')
  await input.fill(text)
  await input.press('Enter')
}

test('先排的被新问题冻住，看到问题后打的回答在收轮后送出', async () => {
  const { page, fake } = await start()
  const queue = page.getByLabel('待发消息')
  await say(page, '准备排队问话')
  await expect(page.getByRole('button', { name: '停下' })).toBeVisible()
  await say(page, '还有一件要查')
  await expect(queue.getByText('排队中')).toBeVisible()
  fs.writeFileSync(path.join(fake.mark, '提出问题'), '')
  await expect(page.locator('.say').last()).toHaveText('用 A 还是 B？')
  await say(page, '用 A')
  await expect(queue.getByText('排队中')).toHaveCount(2)
  fs.writeFileSync(path.join(fake.mark, '结束提问'), '')
  await expect(page.locator('.say').last()).toHaveText('收到：用 A')
  await expect(queue.getByText('还没发', { exact: true })).toBeVisible()
  await expect(queue).toContainText('还有一件要查')
  await expect(page.locator('.me').filter({ hasText: '还有一件要查' })).toHaveCount(0)
  await queue.getByRole('button', { name: '发出去' }).click()
  await expect(page.locator('.say').last()).toHaveText('收到：还有一件要查')
  await expect(page.locator('.me').filter({ hasText: '还有一件要查' })).toHaveCount(1)
  await expect(queue).toHaveCount(0)
})

test('强退后保留待人工处理的附件和话，切回同一个员工可手动送出', async () => {
  const { app, page, root, state, fake } = await start()
  const queue = page.getByLabel('待发消息')
  await say(page, '准备排队问话')
  await expect(page.getByRole('button', { name: '停下' })).toBeVisible()

  const file = path.join(root, '排队稿子.txt')
  fs.writeFileSync(file, '内容')
  await page.getByLabel('选择文件').setInputFiles(file)
  await page.getByRole('button', { name: '发送' }).click()
  await expect(queue).toContainText('排队稿子.txt')
  await say(page, '再补一句')
  await expect(queue.getByText('排队中')).toHaveCount(2)
  await expect.poll(() => fake.read().filter((row) => row.类 === '一轮').length).toBe(1)
  await new Promise<void>((resolve) => {
    const proc = app.process()
    proc.once('exit', () => resolve())
    proc.kill('SIGKILL')
  })

  opened = await launch({ root, state })
  const reopened = opened.page
  await reopened.locator('.row[data-emp="甲"]').click()
  const restored = reopened.getByLabel('待发消息')
  await expect(restored.getByText('还没发', { exact: true })).toHaveCount(2)
  expect(fake.read().filter((row) => row.类 === '一轮')).toHaveLength(1)
  expect(opened.fake.read().filter((row) => row.类 === '一轮')).toHaveLength(0)
  await restored.getByRole('button', { name: '发出去' }).first().click()
  await expect(reopened.locator('.me').last()).toContainText('排队稿子.txt')
  await restored.getByRole('button', { name: '撤回' }).click()
  await expect(restored).toHaveCount(0)
  await expect(reopened.locator('.me').filter({ hasText: '再补一句' })).toHaveCount(0)
})
