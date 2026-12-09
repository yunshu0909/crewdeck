import { expect, test, type Page } from '@playwright/test'
import { confirmBrainSwitch, launch, type Launched } from './helpers'

// Claude Code 的模型在输入框那一行和面板里，除了简称也写出它开会话时报的实际版本

let app: Launched | undefined
test.afterEach(async () => {
  await app?.app.close().catch(() => undefined)
  app = undefined
})
const brain = (page: Page) => page.getByRole('button', { name: '大脑', exact: true })
const panel = (page: Page) => page.getByRole('dialog', { name: '大脑详情' })

async function setup(env: Record<string, string> = {}) {
  app = await launch({ env })
  const { page } = app
  await page.getByRole('button', { name: '建演练员工' }).click()
  await brain(page).click()
  await page.getByRole('button', { name: '换成 Claude Code' }).click()
  await confirmBrainSwitch(page)
  await expect(brain(page)).toContainText('Claude Code')
  return app
}

async function pick(page: Page, value: string) {
  if (!(await panel(page).isVisible())) await brain(page).click()
  await panel(page).getByLabel('模型', { exact: true }).selectOption(value)
  await expect(panel(page).getByLabel('模型', { exact: true })).toHaveValue(value)
}

async function say(page: Page, text: string) {
  if (await panel(page).isVisible()) await brain(page).click()
  await page.getByLabel('输入框').fill(text)
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say').last()).toHaveText('收到：' + text)
}

test('P1 选着简称也看得到全名，实际选的还是简称', async () => {
  const { page, fake } = await setup({ FAKE_CLAUDE_REPORT_MODEL: 'claude-fable-5-2' })
  await pick(page, 'fable')
  await say(page, '你好')
  await expect(brain(page)).toContainText('Claude Code · fable（claude-fable-5-2）')
  await brain(page).click()
  const select = panel(page).getByLabel('模型', { exact: true })
  await expect(select).toHaveValue('fable')
  await expect(select.locator('option[value="fable"]')).toHaveText('fable（claude-fable-5-2）')
  await expect(panel(page)).toContainText('实际在用 claude-fable-5-2')
  const turn = fake.read().filter((row) => row.类 === '一轮').at(-1)
  expect(turn?.模型).toBe('fable')
})

test('P2 没选模型也先简称后全名，下拉选中项也看得到', async () => {
  const { page } = await setup({ FAKE_CLAUDE_REPORT_MODEL: 'claude-fable-5-2' })
  await say(page, '你好')
  await expect(brain(page)).toContainText('Claude Code · fable（claude-fable-5-2）')
  await brain(page).click()
  const select = panel(page).getByLabel('模型', { exact: true })
  await expect(select).toHaveValue('')
  await expect(select.locator('option[value=""]')).toHaveText('照它自己的设置 · fable（claude-fable-5-2）')
})

test('P3 它还没报过实际模型时不编版本号', async () => {
  const { page } = await setup()
  await pick(page, 'fable')
  await expect(brain(page)).toContainText('Claude Code · fable')
  await expect(brain(page)).not.toContainText('（')
})
test('P4 带日期的官方型号在默认窗口和窄窗口都完整显示，不截掉版本', async () => {
  const l = await setup({ FAKE_CLAUDE_REPORT_MODEL: 'claude-haiku-4-5-20251001' })
  app = l
  const { page } = l
  await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1100, 760))
  await pick(page, 'haiku')
  await say(page, '你好')
  await expect(brain(page)).toContainText('haiku（claude-haiku-4-5-20251001）')
  // 输入的标签在框里要能看全：没有横向溢出
  const overflow = async () => page.evaluate(() => {
    const el = document.querySelector('.brain') as HTMLElement
    return { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }
  })
  const wide = await overflow()
  expect(wide.scrollWidth).toBeLessThanOrEqual(wide.clientWidth + 1)
  await brain(page).click()
  const selectFit = async () => page.evaluate(() => {
    const sel = document.querySelector('.pop.brain-pop select[aria-label="模型"]') as HTMLSelectElement
    const cs = getComputedStyle(sel)
    const ctx = document.createElement('canvas').getContext('2d')!
    ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
    const needed = ctx.measureText(sel.selectedOptions[0]?.textContent ?? '').width
    const inner = sel.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
    return { needed, inner }
  })
  const fit1 = await selectFit()
  expect(fit1.needed).toBeLessThanOrEqual(fit1.inner)
  // 窄窗口并排打开员工资料：输入标签和下拉都还看得到完整版本
  await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1005, 760))
  await page.locator('.top .pill').click()
  await expect(page.getByRole('complementary', { name: '员工资料' })).toBeVisible()
  const narrow = await overflow()
  expect(narrow.scrollWidth).toBeLessThanOrEqual(narrow.clientWidth + 1)
  await brain(page).click()
  const fit2 = await selectFit()
  expect(fit2.needed).toBeLessThanOrEqual(fit2.inner)
})
