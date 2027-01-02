import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { BEFORE_FALLBACK, config, launch, openSettings, seedEmployee, tmp, type Launched } from './helpers'

// 问题池 #87：设置窗口左栏去掉「键盘」页；快捷键本身照常能用。
// 这个文件只证明两件事：左栏没有键盘页、常用快捷键都还能用。

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

const SEEDS = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬']

async function setup() {
  const root = tmp('root')
  const state = tmp('state')
  for (const id of SEEDS) {
    seedEmployee(root, id, config({ 名字: `${id}员工`, 头衔: '试做一件小事', 能换成: ['dsh'] }), `我是${id}员工。`)
    acceptGuard({ root, state }, id)
  }
  L = await launch({ root, state, env: { CREWDECK_CHIEF: '1' } })
  return { ...L, root, state }
}

test('K1 设置左栏没有键盘页；⌘1～⌘9、⌘K、⌘N、⌘I、⌘,、⌘.、回车发送、⇧回车换行照常能用', async () => {
  const { page } = await setup()

  // ⌘1～⌘9：总管占第 1 位，其余照左栏从上到下。
  const rows = await page.locator('.row[data-emp]').evaluateAll((els) => els.map((el) => el.getAttribute('data-emp')!))
  expect(rows).toHaveLength(SEEDS.length)
  for (let n = 1; n <= 9; n++) {
    const want = n === 1 ? '总管' : rows[n - 2]!
    await page.keyboard.press(`Meta+${n}`)
    await expect(page.locator('.emp.sel')).toHaveCount(1)
    await expect(page.locator('.emp.sel')).toHaveAttribute('data-emp', want)
  }

  // ⌘K 找员工
  await page.keyboard.press('Meta+K')
  await expect(page.getByRole('dialog', { name: '找员工' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: '找员工' })).toHaveCount(0)

  // ⌘N 跳总管要新员工
  await page.keyboard.press('Meta+N')
  await expect(page.locator('.pill')).toContainText('总管')
  await expect(page.getByLabel('输入框')).toHaveValue('我想要一个新员工：')
  await page.getByLabel('输入框').fill('')

  // ⌘I 开关资料
  await page.keyboard.press('Meta+I')
  await expect(page.getByRole('complementary', { name: '员工资料' })).toBeVisible()
  await page.keyboard.press('Meta+I')
  await expect(page.getByRole('complementary', { name: '员工资料' })).toHaveCount(0)

  // ⌘, 打开设置：左栏没有键盘页，默认落用量
  const wait = L!.app.waitForEvent('window', { predicate: (p) => p.url().includes('settings.html') })
  await page.keyboard.down('Meta')
  await page.keyboard.press(',')
  await page.keyboard.up('Meta')
  const settings = await wait
  await settings.waitForSelector('.sw-win')
  await expect(settings.locator('.sw-nav button')).toHaveText(['用量', '员工', '额度', '大脑接入', '技能与插件', 'API 密钥', '通知', '关于'])
  await expect(settings.getByRole('button', { name: '键盘', exact: true })).toHaveCount(0)
  await expect(settings.locator('.sw-main')).toContainText('用量')
  await settings.close()

  // ⌘. 让它停下
  await page.getByLabel('输入框').fill('慢慢说')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.getByRole('button', { name: '停下' })).toBeVisible()
  await page.keyboard.press('Meta+.')
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible(BEFORE_FALLBACK)

  // 回车发送
  await page.getByLabel('输入框').fill('你好')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say').last()).toHaveText('收到：你好')

  // ⇧回车换行，不发送
  await page.getByLabel('输入框').fill('第一行')
  await page.getByLabel('输入框').press('Shift+Enter')
  await expect(page.getByLabel('输入框')).toHaveValue('第一行\n')
  await page.getByLabel('输入框').fill('')
})