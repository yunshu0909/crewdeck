import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, launch, seedEmployee, tmp, type Launched, profileTab } from './helpers'

let run: Launched | undefined
test.afterEach(async () => {
  await run?.app.close()
  run = undefined
})

for (const theme of ['light', 'dark'] as const) {
  test(`U1–U9 资料、侧栏和关闭（${theme}）`, async () => {
    const place = { root: tmp('clone-ui'), state: tmp('state') }
    seedEmployee(place.root, '研发', config({ 名字: '研发员工', 头衔: '打理演练项目' }), '我是研发员工。')
    seedEmployee(place.root, '记录', config({ 名字: '记录员工' }), '我是记录员工。')
    acceptGuard(place, '研发')
    acceptGuard(place, '记录')
    const { app, page, fake } = run = await launch({ ...place, theme, env: { CREWDECK_CHIEF: '1' } })
    await page.emulateMedia({ colorScheme: theme })
    const dir = process.env.CREWDECK_CLONE_UI_EVIDENCE
    const screenshot = async (label: string) => {
      if (dir) await page.screenshot({ animations: 'disabled', path: path.join(dir, theme + '-' + label + '.png') })
    }
    if (dir) await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.show())
    if (theme === 'dark') await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(900, 640))

    const profileButton = page.locator('.pill')
    const profile = page.getByRole('complementary', { name: '员工资料' })
    const row = (who: string) => page.getByRole('navigation', { name: '员工' }).locator('.row').filter({ has: page.locator('.name', { hasText: new RegExp('^' + who + '$') }) })
    await profileButton.click()
    await profileTab(page, '设置')
    await expect(profile.getByRole('heading', { name: '分身' })).toHaveCount(0)
    await profile.getByRole('button', { name: '关上资料' }).click()
    const owner = row('研发员工')
    await owner.locator('.name').click() // 折叠钮跟在名字后面，点名字选人（#104）
    await profileButton.click()
    await profileTab(page, '设置')
    const section = profile.getByRole('region', { name: '分身' })
    const open = section.getByRole('button', { name: '开分身' })
    await expect(section.getByText('分身和它共用记忆和做事方法，忙完关掉就行。')).toHaveCount(0)
    await open.click()
    await expect(page.locator('.pill')).toContainText('研发员工 · 2')
    await expect(page.getByLabel('输入框')).toBeFocused()
    await expect(page.locator('.log .marker').first()).toHaveText(/从「研发员工」开出来的分身 · 记忆、做事方法和本人是同一份 · 今天 \d/)
    await profileButton.click()
    await profileTab(page, '设置')
    await expect(section.getByText(/当前/)).toBeVisible()
    await expect(section.getByRole('button', { name: '开分身' })).toHaveCount(0)
    await expect(profile.getByRole('button', { name: '关掉这个分身' })).toHaveCount(0)
    await expect(profile.getByRole('button', { name: '删除这个员工' })).toHaveCount(0)
    await profile.getByRole('button', { name: '关上资料' }).click()

    await owner.locator('.name').click() // 折叠钮跟在名字后面，点名字选人（#104）
    await profileButton.click()
    await profileTab(page, '设置')
    await open.click()
    await expect(page.locator('.pill')).toContainText('研发员工 · 3')
    const a = row('研发员工 · 2')
    const b = row('研发员工 · 3')
    await expect(a.locator('.av')).toHaveCSS('width', '22px') // 分身头像 22（#104）
    expect(await a.locator('.av .shape').innerHTML()).toBe(await owner.locator('.av .shape').innerHTML())
    const shortcut = await row('记录员工').getAttribute('data-emp')
    const number = (await page.evaluate(() => window.crewdeck.list())).filter((item) => !item.分身).findIndex((item) => item.id === shortcut) + 1
    await page.keyboard.press('Meta+' + number)
    await expect(page.locator('.pill')).toHaveText('记录员工')
    await page.keyboard.press('Meta+k')
    await page.getByRole('dialog', { name: '找员工' }).getByLabel('找员工').fill('研发员工 · 2')
    await page.keyboard.press('Enter')
    await expect(page.locator('.pill')).toHaveText('研发员工 · 2')

    const text = page.getByLabel('输入框')
    await text.fill('分身核对 甲')
    await text.press('Enter')
    // 侧栏先变为忙碌，步骤来自稍后到达的接头事件。弹窗取打开时的快照。
    await expect(page.locator('.typing')).toContainText('第 1 步', { timeout: 20_000 })
    await expect(a).toContainText(/刚开始|\d+ 分/) // 时长只到分钟（#104）
    await owner.locator('.name').click() // 折叠钮跟在名字后面，点名字选人（#104）
    await profileButton.click()
    await profileTab(page, '设置')
    await expect(section.locator('.profile-clone')).toHaveCount(2)
    await expect(section.locator('.profile-clone').first()).toContainText('正在干活')
    await screenshot('01-资料里开分身')
    await profile.getByRole('button', { name: '关上资料' }).click()
    await a.click()
    await screenshot('02-侧栏和分身对话')
    const wrapper = a.locator('..')
    await wrapper.hover()
    const close = wrapper.getByRole('button', { name: '关掉 研发员工 · 2' })
    await close.click()
    const dialog = page.getByRole('dialog', { name: '研发员工 · 2 还在干活' })
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('第 1 步')
    await screenshot('03-关闭正在干活的分身')
    await dialog.getByRole('button', { name: '先不关' }).click()
    await expect(a).toContainText(/刚开始|\d+ 分/) // 时长只到分钟（#104）
    await wrapper.hover() // 「×」只在悬停或键盘走到时出现，鼠标点过留下的焦点不算（#104）
    await close.click()
    await dialog.getByRole('button', { name: '等它做完再关' }).click()
    await expect(a).toHaveAttribute('title', /做完就关/)
    fs.writeFileSync(path.join(fake.mark, '放行甲'), '')
    await expect(a).toHaveCount(0)
    await expect(page.locator('.pill')).toHaveText('研发员工')
    await expect(b).toBeVisible()

    await profileButton.click()
    await profileTab(page, '设置')
    await profile.getByRole('button', { name: '删除这个员工' }).click()
    await expect(page.getByRole('dialog', { name: '删除员工' })).toContainText('还有 1 个分身，会一起关掉。')
    await page.keyboard.press('Escape')
    await section.getByRole('button', { name: '关掉 研发员工 · 3' }).click()
    await page.getByRole('dialog', { name: '关掉 研发员工 · 3？' }).getByRole('button', { name: '关掉', exact: true }).click()
    await expect(b).toHaveCount(0)
  })
}
