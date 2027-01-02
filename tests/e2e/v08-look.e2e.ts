import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { BEFORE_FALLBACK, config, launch, seedEmployee, tmp, type Launched } from './helpers'

// 0.8 第 1 件：外观和框架（计划 v08-look 的 V1～V4）

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close()
  L = undefined
})

async function withEmployee(opts: { theme?: 'light' | 'dark' } = {}) {
  const root = tmp('root')
  const state = tmp('state')
  seedEmployee(root, '甲', config({ 名字: '甲员工', 头衔: '试做一件小事' }), '我是甲员工。')
  acceptGuard({ root, state }, '甲')
  L = await launch({ root, state, env: { CREWDECK_CHIEF: '1' }, ...(opts.theme ? { theme: opts.theme } : {}) })
  return L
}

test('V1 主窗口：总管在第一行；员工一行头像 + 名字；顶上胶囊；我说的是右边气泡，员工的话不加气泡、一串话前面一行小头像 + 名字', async () => {
  const { page } = await withEmployee()
  const side = page.getByRole('navigation', { name: '员工' })
  const chief = side.locator('.chief')
  await expect(chief).toContainText('总管')
  await expect(chief.locator('.av svg')).toHaveCount(1)
  expect(await chief.locator('.av').evaluate((el) => el.getBoundingClientRect().width)).toBe(28)
  const row = side.locator('.row[data-emp="甲"]')
  await expect(row.locator('.av svg')).toHaveCount(1)
  expect(await row.locator('.av').evaluate((el) => el.getBoundingClientRect().width)).toBe(28)
  // 带签名（头衔）的两行：44px（#104）
  await expect(row).toHaveCSS('height', '44px')
  for (const part of ['.name', '.av']) {
    expect((await chief.locator(part).boundingBox())!.x).toBe((await row.locator(part).boundingBox())!.x)
  }
  await expect(row.locator('.name')).toHaveText('甲员工')
  await row.click()
  await expect(page.locator('.pill')).toContainText('甲员工')
  await expect(page.locator('.pill .av svg')).toHaveCount(1)
  const box = page.getByLabel('输入框')
  await box.fill('你好')
  await box.press('Enter')
  await expect(page.locator('.say').last()).toHaveText('收到：你好')
  await expect(row).not.toContainText('收到：你好')
  // 我说的靠右、有底色；员工说的通栏、没有底色
  const me = page.locator('.me').last()
  const say = page.locator('.say').last()
  const log = page.locator('.log')
  const [meBox, sayBox, logBox] = await Promise.all([me.boundingBox(), say.boundingBox(), log.boundingBox()])
  expect(meBox!.x + meBox!.width).toBeGreaterThan(logBox!.x + logBox!.width - 40)
  expect(await say.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgba(0, 0, 0, 0)')
  expect(await me.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(15, 118, 110)')
  // 一串话前面一行「小头像 + 名字」：只有一行
  await expect(page.locator('.who')).toHaveCount(1)
  await expect(page.locator('.who')).toContainText('甲员工')
  await expect(page.locator('.who .av svg')).toHaveCount(1)
  await box.fill('再说一句')
  await box.press('Enter')
  await expect(page.locator('.say').last()).toHaveText('收到：再说一句')
  await expect(page.locator('.who')).toHaveCount(2)
  await expect(row).not.toContainText('收到：再说一句')
})

test('V2 忙时有时长，出错看头像，回问句和确认卡放进要你做的', async () => {
  const { page } = await withEmployee()
  const row = page.locator('.row[data-emp="甲"]')
  await row.click()
  const box = page.getByLabel('输入框')
  await box.fill('慢慢说')
  await box.press('Enter')
  await expect(row.locator('.busy-meta')).toBeVisible()
  await expect(row.locator('.doing')).toContainText('在做')
  await expect(row.locator('.av')).toHaveClass(/working/)
  await page.getByRole('button', { name: '停下' }).click()
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible(BEFORE_FALLBACK)
  await expect(row.locator('.busy-meta')).toHaveCount(0)

  // 一步跑得久：侧栏右边只写时长
  await box.fill('长命令')
  await box.press('Enter')
  await expect(row.locator('.busy-meta')).toHaveText('刚开始')
  await page.getByRole('button', { name: '停下' }).click()
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible({ timeout: 15000 })

  await box.fill('这次出错')
  await box.press('Enter')
  await expect(row).not.toContainText('找不到「笔记」文件夹')
  await expect(row.locator('.av')).toHaveClass(/error/)
  // #104：出错停住用浅红底「出错」标签，不是未读的红色数字
  await expect(row.locator('.row-err')).toHaveText('出错')
  await expect(row.locator('.dot')).toHaveCount(0)

  await box.fill('要什么颜色？')
  await box.press('Enter')
  await expect(page.locator('.todo-row')).toContainText('要什么颜色')
  await expect(row.locator('.av')).toHaveClass(/asking/)

  await box.fill('越界')
  await box.press('Enter')
  await expect(page.locator('.card-ask')).toBeVisible()
  await expect(page.locator('.todo-row')).toContainText('在工作目录以外')
})

test('V3 ⌘N：跳到总管，输入框预填「我想要一个新员工：」', async () => {
  const { page } = await withEmployee()
  await page.locator('.row[data-emp="甲"]').click()
  await expect(page.locator('.pill')).toContainText('甲员工')
  await expect(page.getByRole('button', { name: '要个新员工' })).toHaveCount(0)
  await page.keyboard.press('Meta+n')
  await expect(page.locator('.pill')).toContainText('总管')
  await expect(page.getByLabel('输入框')).toHaveValue('我想要一个新员工：')
})

test('V4 浅色、深色：窗口底和对话卡照规范', async () => {
  for (const theme of ['light', 'dark'] as const) {
    const run = await withEmployee({ theme })
    await run.page.emulateMedia({ colorScheme: theme })
    const win = await run.page.evaluate(() => getComputedStyle(document.body).backgroundColor)
    const card = await run.page.locator('.main').evaluate((el) => getComputedStyle(el).backgroundColor)
    expect([win, card]).toEqual(theme === 'light' ? ['rgb(245, 243, 238)', 'rgb(255, 255, 255)'] : ['rgb(23, 24, 26)', 'rgb(32, 33, 36)'])
    await run.app.close()
    L = undefined
  }
})
