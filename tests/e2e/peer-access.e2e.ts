import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { openClone } from '../../src/main/service'
import { config, launch, seedEmployee, tmp } from './helpers'

async function setup() {
  const place = { root: tmp('root'), state: tmp('state') }
  const dir = seedEmployee(place.root, '甲', config({ 名字: '研发员工' }), '我是研发员工。')
  fs.mkdirSync(path.join(place.root, '演练项目'))
  acceptGuard(place, '甲')
  const clone = openClone(place, '甲')
  const app = await launch({ ...place, env: { CREWDECK_CHIEF: '1' } })
  const { page } = app
  const panel = page.getByRole('complementary', { name: '员工资料' })
  const block = panel.getByRole('region', { name: '协作' })
  const view = block.getByRole('switch', { name: '能看别的员工' })
  const edit = block.getByRole('switch', { name: '能改别的员工' })
  const show = async (id: string) => {
    if (await panel.isVisible()) await panel.getByRole('button', { name: '关上资料' }).click()
    const expand = page.getByRole('button', { name: '展开分身' })
    if (id === clone && await expand.isVisible()) await expand.click()
    const row = page.locator(`[data-emp="${id}"]`)
    await row.locator('.name').click()
    await expect(row).toHaveClass(/\bsel\b/)
    await page.locator('.pill').click()
    await expect(panel).toBeVisible()
  }
  return { ...app, file: path.join(dir, '员工.json'), clone, show, panel, block, view, edit }
}

test('协作 P1～P5 确认、取消、联动、写失败重试和重开', async () => {
  const { app, page, file, show, block, view, edit } = await setup()
  try {
    await show('甲')
    const old = fs.readFileSync(file, 'utf8')
    await expect(view).toBeChecked()
    await expect(edit).not.toBeChecked()
    const dialog = page.getByRole('dialog', { name: '让研发员工能改别的员工？' })
    const cancel = dialog.getByText('先不打开')
    for (const how of ['按键', '框外', '按钮']) {
      await edit.click()
      await expect(cancel).toBeFocused()
      await expect(cancel).toHaveCSS('outline-style', 'solid')
      await expect.poll(async () => {
        const box = (await dialog.boundingBox())!
        const trigger = (await edit.boundingBox())!
        return box.y >= trigger.y + trigger.height || box.y + box.height <= trigger.y
      }).toBe(true)
      if (how === '按键') {
        await page.keyboard.press('Tab')
        await expect(dialog.getByText('让它能改', { exact: true })).toBeFocused()
        await page.keyboard.press('Shift+Tab')
        await expect(cancel).toBeFocused()
        await dialog.getByText(/打开后它能改/).click()
        await page.keyboard.press('Escape')
      } else if (how === '框外') await page.mouse.click(20, 100)
      else await cancel.click()
      await expect(dialog).toHaveCount(0)
      await expect(edit).toBeFocused()
      await expect(edit).not.toBeChecked()
    }
    expect(fs.readFileSync(file, 'utf8')).toBe(old)
    fs.chmodSync(file, 0o444)
    await view.click()
    await expect(block.getByRole('alert')).toContainText('没存上：员工.json 写不进去。再点一次试试。')
    await expect(view).toBeChecked()
    expect(fs.readFileSync(file, 'utf8')).toBe(old)
    fs.chmodSync(file, 0o644)
    await view.click()
    await expect(edit).toBeDisabled()
    await expect(block.getByRole('alert')).toHaveCount(0)
    await view.click()
    await expect(edit).toBeEnabled()
    await edit.click()
    await dialog.getByText('让它能改', { exact: true }).click()
    await expect(edit).toBeChecked()
    await page.keyboard.press('Escape')
    await page.locator('.pill').click()
    await expect(edit).toBeChecked()
    await view.click()
    await expect(edit).toBeDisabled()
    await expect(edit).not.toBeChecked()
    await expect(block).toContainText('先打开「能看」')
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).协作).toEqual({ 能看: false, 能改: false })
    await view.click()
    await expect(edit).toBeEnabled()
    await expect(edit).not.toBeChecked()
  } finally { await app.close() }
})

test('协作 P6 总管可设置，分身只跟本人，开工说明沿用本人的开关', async () => {
  const { app, page, fake, clone, show, panel, block, view, edit } = await setup()
  try {
    await show('总管')
    await expect(view).toBeChecked()
    await edit.click()
    await page.getByRole('dialog', { name: '让总管能改别的员工？' }).getByText('让它能改', { exact: true }).click()
    await expect(edit).toBeChecked()
    await edit.click()
    await expect(edit).not.toBeChecked()
    await show('甲')
    await view.click()
    await expect(edit).toBeDisabled()
    await show(clone)
    await expect(panel).toContainText('当前分身')
    await expect(block).toHaveCount(0)
    await page.getByLabel('输入框').fill('你好')
    await page.getByLabel('输入框').press('Enter')
    await expect(page.locator('.say').last()).toContainText('收到：你好')
    const rules = fake.read().map(e => String((e.参数 as { developerInstructions?: string })?.developerInstructions))
      .find(text => text.includes('你是临时分身'))
    expect(rules).toContain('不要去读，也不要去改')
  } finally { await app.close() }
})
