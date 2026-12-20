import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, launch, seedEmployee, tmp, type Launched, profileTab } from './helpers'

// 定稿 specs/分身关闭确认/定稿.md：空闲分身点关掉也先问一句，三处入口都一样；在干活的三按钮框不变。

let run: Launched | undefined
test.afterEach(async () => {
  await run?.app.close()
  run = undefined
})

const row = (page: Page, who: string) =>
  page.getByRole('navigation', { name: '员工' }).locator('.row').filter({ has: page.locator('.name', { hasText: new RegExp('^' + who + '$') }) })

async function start() {
  const place = { root: tmp('clone-close'), state: tmp('state') }
  seedEmployee(place.root, '研发', config({ 名字: '研发员工', 头衔: '打理演练项目' }), '我是研发员工。')
  acceptGuard(place, '研发')
  run = await launch({ ...place, env: { CREWDECK_CHIEF: '1' } })
  const { page } = run
  const profile = page.getByRole('complementary', { name: '员工资料' })
  const openClone = async () => {
    await row(page, '研发员工').locator('.name').click()
    await page.locator('.pill').click()
    await profileTab(page, '设置')
    await profile.getByRole('region', { name: '分身' }).getByRole('button', { name: '开分身' }).click()
  }
  return { ...run, profile, openClone }
}

test('空闲分身点侧栏 × 先问一句：先不关、Esc 都不关，点关掉才关', async () => {
  const { page, openClone } = await start()
  await openClone()
  await expect(page.locator('.pill')).toContainText('研发员工 · 2')
  const clone = row(page, '研发员工 · 2')
  const x = clone.locator('..').getByRole('button', { name: '关掉 研发员工 · 2' })

  await clone.locator('..').hover()
  await x.click()
  const dialog = page.getByRole('dialog', { name: '关掉 研发员工 · 2？' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('它记下的东西会留在研发员工的记忆里。')
  await expect(dialog.getByRole('button', { name: '先不关' })).toBeFocused()
  await dialog.getByRole('button', { name: '先不关' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(clone).toBeVisible()

  await clone.locator('..').hover()
  await x.click()
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(clone).toBeVisible()

  // 审核意见 1：点框外收起，光标回到原来的 ×
  await clone.locator('..').hover()
  await x.click()
  await expect(dialog).toBeVisible()
  await page.mouse.click(700, 120)
  await expect(dialog).toHaveCount(0)
  await expect(x).toBeFocused()
  await expect(clone).toBeVisible()

  await clone.locator('..').hover()
  await x.click()
  await dialog.getByRole('button', { name: '关掉', exact: true }).click()
  await expect(clone).toHaveCount(0)
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.pill')).toHaveText('研发员工')
})

test('本人和分身资料里的「关掉」都先问一句', async () => {
  const { page, profile, openClone } = await start()
  await openClone()
  await openClone()
  await expect(page.locator('.pill')).toContainText('研发员工 · 3')

  // 分身自己的资料：关掉这个分身
  await page.locator('.pill').click()
  await profileTab(page, '设置')
  await profile.getByRole('button', { name: '关掉 研发员工 · 3' }).click()
  const three = page.getByRole('dialog', { name: '关掉 研发员工 · 3？' })
  await expect(three).toBeVisible()
  await three.getByRole('button', { name: '关掉', exact: true }).click()
  await expect(row(page, '研发员工 · 3')).toHaveCount(0)

  // 本人的资料：分身那一行的「关掉」（关掉 3 号后资料面板可能还开着，开着就不再点）
  await row(page, '研发员工').locator('.name').click()
  await expect(page.locator('.pill')).toHaveText('研发员工')
  if (!(await profile.isVisible())) await page.locator('.pill').click()
  await profileTab(page, '设置')
  await profile.getByRole('region', { name: '分身' }).getByRole('button', { name: '关掉 研发员工 · 2' }).click()
  const two = page.getByRole('dialog', { name: '关掉 研发员工 · 2？' })
  await expect(two).toBeVisible()
  await expect(row(page, '研发员工 · 2')).toBeVisible()
  // 审核意见 2、4：框开着时资料收起了（点出框的按钮没了），框留在原地，窗口变大也不跳到角上
  await page.waitForTimeout(400) // 等弹出动画放完再量位置
  const before = await two.boundingBox()
  await page.keyboard.press('Meta+i')
  await expect(profile).not.toBeVisible()
  await expect(two).toBeVisible()
  await run!.app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]!
    const [w, h] = win.getSize()
    win.setSize(w! + 30, h!)
  })
  await page.waitForTimeout(300)
  expect(await two.boundingBox()).toEqual(before)
  await two.getByRole('button', { name: '关掉', exact: true }).click()
  await expect(row(page, '研发员工 · 2')).toHaveCount(0)
})

test('框开着时分身开始干活：点关掉不关，换成现在的三按钮框', async () => {
  const { page, fake, openClone } = await start()
  await openClone()
  const clone = row(page, '研发员工 · 2')
  await clone.locator('..').hover()
  await clone.locator('..').getByRole('button', { name: '关掉 研发员工 · 2' }).click()
  const ask = page.getByRole('dialog', { name: '关掉 研发员工 · 2？' })
  await expect(ask).toBeVisible()

  const id = await clone.getAttribute('data-emp')
  await page.evaluate((who) => window.crewdeck.submit(who!, '分身核对 甲'), id)
  await expect.poll(() => fake.read().some((event) => event.类 === '分身已开工' && event.分工 === '甲')).toBe(true)

  await ask.getByRole('button', { name: '关掉', exact: true }).click()
  const busy = page.getByRole('dialog', { name: '研发员工 · 2 还在干活' })
  await expect(busy).toBeVisible()
  await expect(busy.getByRole('button', { name: '等它做完再关' })).toBeVisible()
  await expect(clone).toBeVisible()
  // 审核意见 3：从侧栏点出的框开着时，⌘I 照常打开资料
  await page.keyboard.press('Meta+i')
  await expect(page.getByRole('complementary', { name: '员工资料' })).toBeVisible()
  await expect(busy).toBeVisible()
  await busy.getByRole('button', { name: '先不关' }).click()
  await expect(clone).toBeVisible()
  fs.writeFileSync(path.join(fake.mark, '放行甲'), '')
})
