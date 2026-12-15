import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { launch, type Launched } from './helpers'

// 0.8.12 第 31 件：Codex 写锁被占时，红块用人话说清，并给「重试 / 换大脑」。

const ZH = '这个对话正被另一个 Codex 程序（比如 ChatGPT App）占着，退出它或换个大脑'

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

async function say(text: string) {
  const box = L!.page.getByLabel('输入框')
  await box.fill(text)
  await box.press('Enter')
}

async function demo() {
  await L!.page.getByRole('button', { name: '建演练员工' }).click()
  await expect(L!.page.locator('.pill')).toHaveText('演练员工')
}

/** 先正常发一句、关掉，再带写锁回到同一个数据根。 */
async function reopenWithLock(text: string, env: Record<string, string> = {}) {
  L = await launch()
  await demo()
  await say(text)
  await expect(L!.page.locator('.say').last()).toHaveText(`收到：${text}`)
  const { root, state } = L
  await L.app.close()
  L = undefined
  L = await launch({ root, state, env: { FAKE_CODEX_ACTIVE_WRITER: 'once', ...env } })
  await L.page.locator('.row[data-emp="演练员工"]').click()
}

test('L1 写锁：红块说中文，给「重试」「换大脑」；点换大脑打开面板', async () => {
  await reopenWithLock('第一句')
  await say('再来一句')

  const err = L!.page.locator('.err').last()
  await expect(err).toContainText('出错停住了。')
  await expect(err).toContainText(ZH)
  await expect(err).not.toContainText('already has an active writer')
  expect(L!.fake.read().some((x) => x.类 === '接会话')).toBe(true) // 重开后的第一句就是接上次会话，被锁住
  await expect(L!.page.getByRole('button', { name: '重试' })).toHaveCount(1)
  await expect(L!.page.getByRole('button', { name: '换大脑' })).toHaveCount(1)
  await expect(L!.page.getByRole('button', { name: '接着做' })).toHaveCount(0)

  await L!.page.getByRole('button', { name: '换大脑' }).click()
  await expect(L!.page.getByRole('dialog', { name: '大脑详情' })).toBeVisible()
})

test('L2 写锁后点「重试」：原话和附件再发一次，输入框里的草稿和附件原封不动', async () => {
  await reopenWithLock('第一句')
  const file = path.join(L!.root, '附件示例.txt')
  fs.writeFileSync(file, '附件内容')
  await L!.page.getByLabel('选择文件').setInputFiles(file)
  await expect(L!.page.locator('.att-chip')).toHaveCount(1)

  await say('再来一次  \n')
  const err = L!.page.locator('.err').last()
  await expect(err).toContainText(ZH)
  // 原话和附件已经记进对话，输入框不再还原。
  await expect(L!.page.getByLabel('输入框')).toHaveValue('')
  await expect(L!.page.locator('.att-chip')).toHaveCount(0)
  await expect(L!.page.locator('.comp-wrap')).toContainText('已记下，没发出去：' + ZH)
  await expect(L!.page.locator('.me').filter({ hasText: '再来一次' })).toHaveCount(1)

  await L!.page.getByLabel('输入框').fill('新草稿')
  await L!.page.getByLabel('选择文件').setInputFiles(file)
  await L!.page.getByRole('button', { name: '重试' }).click()
  await expect(L!.page.locator('.say').last()).toContainText('收到：再来一次')
  await expect(L!.page.locator('.me').filter({ hasText: '再来一次' })).toHaveCount(1)
  await expect(L!.page.getByRole('button', { name: '重试' })).toHaveCount(0)

  // 重试只发记录里那一句：框里的草稿、附件一个没动
  await L!.page.waitForTimeout(500)
  await expect(L!.page.locator('.me').filter({ hasText: '再来一次' })).toHaveCount(1)
  await expect(L!.page.getByLabel('输入框')).toHaveValue('新草稿')
  await expect(L!.page.locator('.att-chip')).toHaveCount(1)
  await expect(L!.page.locator('.att-chip')).toContainText('附件示例.txt')
  await expect(L!.page.locator('.input-note.bad')).toHaveCount(0)

  const turns = L!.fake.read().filter((x) => x.类 === '一轮' && String(x.内容).includes('再来一次'))
  expect(turns).toHaveLength(1)
})

test('L3 重试中停下：等接话时新写的草稿和附件原封不动，不混回旧附件', async () => {
  await reopenWithLock('第一句', { FAKE_CODEX_SLOW_RESUME: '1' })
  // 先叫回总管，等会儿用普通侧栏切换核对（「+ 总管」会主动清窗口提示）
  await L!.page.getByRole('button', { name: '+ 总管' }).click()
  await L!.page.locator('.row[data-emp="演练员工"]').click()
  const oldFile = path.join(L!.root, '重试附件.txt')
  fs.writeFileSync(oldFile, '附件内容')
  await L!.page.getByLabel('选择文件').setInputFiles(oldFile)
  await say('再来一次')
  await expect(L!.page.locator('.err').last()).toContainText(ZH)

  await expect(L!.page.getByLabel('输入框')).toHaveValue('')
  await expect(L!.page.locator('.att-chip')).toHaveCount(0)

  await L!.page.getByRole('button', { name: '重试', exact: true }).click()
  const stop = L!.page.getByRole('button', { name: '停下' })
  await expect(stop).toBeVisible()
  // 等接话的时候写新草稿、加新附件，再停下
  await L!.page.getByLabel('输入框').fill('接话时写的新草稿')
  const midFile = path.join(L!.root, '中途附件.txt')
  fs.writeFileSync(midFile, '中途附件')
  await L!.page.getByLabel('选择文件').setInputFiles(midFile)
  await expect(L!.page.locator('.att-chip')).toContainText('中途附件.txt')
  await L!.page.getByLabel('输入框').press('Meta+.')

  await expect(L!.page.locator('.marker').filter({ hasText: '你让它停下了（还没发给大脑）' })).toHaveCount(1)
  await L!.page.waitForTimeout(1000)

  // 停下就是普通停下：新草稿、新附件原封不动，旧附件不混回来，也没有还原提示
  await expect(L!.page.getByLabel('输入框')).toHaveValue('接话时写的新草稿')
  await expect(L!.page.locator('.att-chip')).toHaveCount(1)
  await expect(L!.page.locator('.att-chip')).toContainText('中途附件.txt')
  await expect(L!.page.locator('.att-chip')).not.toContainText('重试附件.txt')
  await expect(L!.page.locator('.banner.bad')).toHaveCount(0)
  await expect(L!.page.locator('.comp-wrap')).not.toContainText('已经放回')

  // 从普通侧栏切去总管：窗口上方也没留下还原提示
  await L!.page.locator('.chief').click()
  await expect(L!.page.locator('.banner.bad')).toHaveCount(0)
})

test('L4 重试前已写好新草稿和新附件：停下后还是原样', async () => {
  await reopenWithLock('第一句', { FAKE_CODEX_SLOW_RESUME: '1' })
  const oldFile = path.join(L!.root, '重试附件.txt')
  fs.writeFileSync(oldFile, '附件内容')
  await L!.page.getByLabel('选择文件').setInputFiles(oldFile)
  await say('写锁失败的原话')
  await expect(L!.page.locator('.err').last()).toContainText(ZH)

  // 换成自己先写好的草稿和附件，再点旧红块的重试
  await L!.page.getByLabel('输入框').fill('先写好的新草稿')
  await expect(L!.page.locator('.att-chip')).toHaveCount(0)
  const mine = path.join(L!.root, '先写好的附件.txt')
  fs.writeFileSync(mine, '先写好的附件')
  await L!.page.getByLabel('选择文件').setInputFiles(mine)
  await expect(L!.page.locator('.att-chip')).toContainText('先写好的附件.txt')

  await L!.page.getByRole('button', { name: '重试', exact: true }).click()
  await expect(L!.page.locator('.row[data-emp="演练员工"] .busy-meta')).toBeVisible()
  await L!.page.getByLabel('输入框').press('Meta+.')
  await expect(L!.page.locator('.marker').filter({ hasText: '你让它停下了（还没发给大脑）' })).toHaveCount(1)
  await L!.page.waitForTimeout(1000)

  await expect(L!.page.getByLabel('输入框')).toHaveValue('先写好的新草稿')
  await expect(L!.page.locator('.att-chip')).toHaveCount(1)
  await expect(L!.page.locator('.att-chip')).toContainText('先写好的附件.txt')
  await expect(L!.page.locator('.att-chip')).not.toContainText('重试附件.txt')
  await expect(L!.page.locator('.banner.bad')).toHaveCount(0)
})

test('L5 空框直接点重试再停下：输入框还是空的，不把原话和附件放回', async () => {
  await reopenWithLock('第一句', { FAKE_CODEX_SLOW_RESUME: '1' })
  const oldFile = path.join(L!.root, '重试附件.txt')
  fs.writeFileSync(oldFile, '附件内容')
  await L!.page.getByLabel('选择文件').setInputFiles(oldFile)
  await say('再来一次')
  await expect(L!.page.locator('.err').last()).toContainText(ZH)

  await expect(L!.page.getByLabel('输入框')).toHaveValue('')
  await expect(L!.page.locator('.att-chip')).toHaveCount(0)
  await L!.page.getByRole('button', { name: '重试', exact: true }).click()
  const stop = L!.page.getByRole('button', { name: '停下' })
  await expect(stop).toBeVisible()
  await stop.click()
  await expect(L!.page.locator('.marker').filter({ hasText: '你让它停下了（还没发给大脑）' })).toHaveCount(1)
  await L!.page.waitForTimeout(1000)

  await expect(L!.page.getByLabel('输入框')).toHaveValue('')
  await expect(L!.page.locator('.att-chip')).toHaveCount(0)
  await expect(L!.page.locator('.banner.bad')).toHaveCount(0)
  await expect(L!.page.locator('.comp-wrap')).not.toContainText('已经放回')
})

test('L6 重试时只换附件、文字不动：成功后文字和新附件都在，重发的是原附件', async () => {
  await reopenWithLock('第一句', { FAKE_CODEX_SLOW_RESUME: '1' })
  const oldFile = path.join(L!.root, '旧附件.txt')
  fs.writeFileSync(oldFile, '旧附件')
  await L!.page.getByLabel('选择文件').setInputFiles(oldFile)
  await say('总结这份附件')
  await expect(L!.page.locator('.err').last()).toContainText(ZH)
  await expect(L!.page.getByLabel('输入框')).toHaveValue('')
  await L!.page.getByLabel('输入框').fill('总结这份附件')
  await L!.page.getByLabel('选择文件').setInputFiles(oldFile)

  await L!.page.getByRole('button', { name: '重试', exact: true }).click()
  await expect(L!.page.locator('.row[data-emp="演练员工"] .busy-meta')).toBeVisible()
  // 趁接话，只把附件换掉，配套的文字不动
  await L!.page.locator('.att-chip .att-x').click()
  const newFile = path.join(L!.root, '换上的附件.txt')
  fs.writeFileSync(newFile, '换上的附件')
  await L!.page.getByLabel('选择文件').setInputFiles(newFile)
  await expect(L!.page.locator('.att-chip')).toContainText('换上的附件.txt')

  await expect(L!.page.locator('.say').last()).toContainText('收到：总结这份附件')
  // 输入框里的文字和新附件都还在，没被重试清掉
  await expect(L!.page.getByLabel('输入框')).toHaveValue('总结这份附件')
  await expect(L!.page.locator('.att-chip')).toHaveCount(1)
  await expect(L!.page.locator('.att-chip')).toContainText('换上的附件.txt')
  // 重发的是记录里的原附件，不是刚换上的这个
  const turns = L!.fake.read().filter((x) => x.类 === '一轮' && String(x.内容).includes('总结这份附件'))
  expect(turns).toHaveLength(1)
  expect(String(turns[0]!.内容)).toContain('旧附件.txt')
  expect(String(turns[0]!.内容)).not.toContain('换上的附件.txt')
})

test('L7 普通 Codex 报错：照旧只有「接着做」，不误出「重试 / 换大脑」', async () => {
  L = await launch()
  await demo()
  await say('出错')
  const err = L!.page.locator('.err').last()
  await expect(err).toContainText('找不到「笔记」文件夹')
  await expect(L!.page.getByRole('button', { name: '接着做' })).toHaveCount(1)
  await expect(L!.page.getByRole('button', { name: '重试' })).toHaveCount(0)
  await expect(L!.page.getByRole('button', { name: '换大脑' })).toHaveCount(0)
})