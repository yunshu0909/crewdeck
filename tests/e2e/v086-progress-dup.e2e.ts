import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, launch, seedEmployee, tmp, type Launched } from './helpers'

// 0.8.7 第 5 件（#3）：员工话里的「进度：」和下面灰色那行重复，只留一处。

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

const T = (min: number) => new Date(Date.now() - min * 60000).toISOString()

async function setup(lines: unknown[] = []) {
  const root = tmp('root')
  const state = tmp('state')
  const dir = seedEmployee(root, '甲', config({ 名字: '甲员工', 工作目录: '{根}/项目' }), '我是甲员工。', lines)
  acceptGuard({ root, state }, '甲')
  L = await launch({ root, state })
  await L.page.locator('.row[data-emp="甲"]').click()
  return { ...L, root, state, dir }
}

const logText = (page: Launched['page']) => page.locator('.log').innerText()
const times = (text: string, needle: string) => text.split(needle).length - 1

test('P1 用过的一轮：员工话里只留正文，进度句在过程清单里', async () => {
  const { page } = await setup([
    { 序号: 1, 时间: T(5), 类: '你', 内容: '跑一下' },
    { 序号: 2, 时间: T(5), 类: '标记', 内容: '开始' },
    { 序号: 3, 时间: T(5), 类: '过程', 内容: { 种类: '进度', 标题: '读了首页的代码' } },
    { 序号: 4, 时间: T(4), 类: '员工', 内容: '做完了。\n进度：读了首页的代码' },
    { 序号: 5, 时间: T(4), 类: '标记', 内容: '结束' }
  ])
  await expect(page.locator('.log .say').last()).toHaveText('做完了。')
  expect(await logText(page)).not.toContain('进度：')
  const steps = page.locator('.steps')
  await expect(steps.locator('summary')).toContainText('记了 1 句进度')
  await steps.locator('summary').click()
  await expect(steps.locator('li')).toContainText(['读了首页的代码'])
})

test('P2 不误删「记住：」；同一条里的进度句不见，记住那条还在', async () => {
  const { page } = await setup()
  await page.getByLabel('输入框').fill('记住')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.log .say').last()).toHaveText('好的。\n记住：老板喜欢短句', { timeout: 10000 })
  expect(await logText(page)).not.toContain('进度：')
  await expect(page.locator('.mem').last()).toContainText('记住了：老板喜欢短句')
})

test('P3 干活中间只留一处：员工那段话只有正文，进度句在灰色那行；停下后过程清单里还有', async () => {
  const { page } = await setup()
  await page.getByLabel('输入框').fill('进度慢')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.typing')).toContainText('读了首页的代码')
  await expect(page.locator('.log .say').last()).toHaveText('先看完了。')
  expect(times(await logText(page), '读了首页的代码')).toBe(1)
  await page.getByRole('button', { name: '停下' }).click()
  const steps = page.locator('.steps')
  await expect(steps.locator('summary')).toContainText('记了 1 句进度')
  await steps.locator('summary').click()
  await expect(steps.locator('li')).toContainText(['读了首页的代码'])
})

test('P8 进度行里写的报告链接：气泡里不显示这句，但交付卡照旧出、能打开', async () => {
  const root = tmp('root')
  const state = tmp('state')
  const report = path.join(root, '报告.md')
  fs.writeFileSync(report, '# 报告\n\n一切正常\n')
  const dir = seedEmployee(
    root,
    '甲',
    config({ 名字: '甲员工', 工作目录: '{根}/项目' }),
    '我是甲员工。',
    [
      { 序号: 1, 时间: T(5), 类: '你', 内容: '报告呢' },
      { 序号: 2, 时间: T(5), 类: '标记', 内容: '开始' },
      { 序号: 3, 时间: T(5), 类: '过程', 内容: { 种类: '进度', 标题: `[打开报告](${report})` } },
      { 序号: 4, 时间: T(4), 类: '员工', 内容: `做完了。\n进度：[打开报告](${report})` },
      { 序号: 5, 时间: T(4), 类: '标记', 内容: '结束' }
    ]
  )
  void dir
  acceptGuard({ root, state }, '甲')
  L = await launch({ root, state })
  await L.page.locator('.row[data-emp="甲"]').click()
  await expect(L.page.locator('.log .say').last()).toHaveText('做完了。')
  const card = L.page.locator('.card.deliver')
  await expect(card).toHaveCount(1)
  await expect(card).toContainText('打开报告')
  await card.getByRole('button', { name: '打开 打开报告' }).click()
  await expect(L.page.getByRole('complementary', { name: '文件卡' })).toContainText('一切正常')
})

test('P5 进度句还没归档就停下：气泡里留着这句和「没说完」，不会丢', async () => {
  const { page } = await setup()
  await page.getByLabel('输入框').fill('进度半')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say.live')).toContainText('读了首页的代码')
  await expect(page.locator('.typing')).not.toContainText('读了首页的代码')
  expect(times(await logText(page), '读了首页的代码')).toBe(1)
  await page.getByRole('button', { name: '停下' }).click()
  await expect(page.locator('.log .say').last()).toContainText('读了首页的代码（没说完）')
  expect(times(await logText(page), '读了首页的代码')).toBe(1)
})

test('P6 只有「进度：」标题、后面跟列表：标题和列表都照留，不拆散', async () => {
  const { page } = await setup([
    { 序号: 1, 时间: T(5), 类: '你', 内容: '怎么样了' },
    { 序号: 2, 时间: T(5), 类: '标记', 内容: '开始' },
    { 序号: 3, 时间: T(4), 类: '员工', 内容: '进度：\n- 已做完检查\n- 等待确认' },
    { 序号: 4, 时间: T(4), 类: '标记', 内容: '结束' }
  ])
  const say = page.locator('.log .say').last()
  await expect(say).toContainText('进度：')
  await expect(say).toContainText('已做完检查')
  await expect(say).toContainText('等待确认')
})

test('P7 等你确认时：灰色那行收起了，最新进度在确认卡旁边还看得到；结束后进过程清单', async () => {
  const { page } = await setup()
  await page.getByLabel('输入框').fill('进度等')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.getByRole('button', { name: '拒绝', exact: true })).toBeVisible()
  await expect(page.locator('.progress-now')).toContainText('进度：找到需要改的配置')
  expect(times(await logText(page), '找到需要改的配置')).toBe(1)
  await page.getByRole('button', { name: '拒绝', exact: true }).click()
  await expect(page.locator('.progress-now')).toHaveCount(0)
  const steps = page.locator('.steps')
  await steps.locator('summary').click()
  await expect(steps.locator('li')).toContainText(['找到需要改的配置'])
})

test('P4 只有进度的一条：不出空气泡，过程清单照记一句', async () => {
  const { page } = await setup([
    { 序号: 1, 时间: T(5), 类: '你', 内容: '记一下' },
    { 序号: 2, 时间: T(5), 类: '标记', 内容: '开始' },
    { 序号: 3, 时间: T(5), 类: '过程', 内容: { 种类: '进度', 标题: '记下了偏好' } },
    { 序号: 4, 时间: T(4), 类: '员工', 内容: '进度：记下了偏好' },
    { 序号: 5, 时间: T(4), 类: '标记', 内容: '结束' }
  ])
  await expect(page.locator('.log .say')).toHaveCount(0)
  const steps = page.locator('.steps')
  await expect(steps.locator('summary')).toContainText('记了 1 句进度')
  await steps.locator('summary').click()
  await expect(steps.locator('li')).toContainText(['记下了偏好'])
})