import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { addMemory } from '../../src/main/memory/store'
import { blankPage } from '../../src/shared/long-page'
import { config, launch, seedEmployee, tmp } from './helpers'

const pageBody = blankPage.replace('偏好\n', '偏好\n- **边角不修**：只修常见问题（老板 2025-12-13）\n- **发布许可**：每批单独确认（老板 2025-12-13）\n') +
  '- **位置**：演练项目\n'

test('整-05/06/07 测-03/07 资料过目与改动卡不挡对话，侧栏直达，失败可重试，处理后消失', async () => {
  const root = tmp('page-root'), state = tmp('page-state')
  const old = seedEmployee(root, '旧', config({ 名字: '老员工' }), '演练旧资料')
  const dir = seedEmployee(root, '甲', config({ 名字: '研发员工' }), '演练新资料')
  const file = path.join(dir, '记忆/长期要记的.md')
  fs.writeFileSync(file, pageBody)
  fs.utimesSync(file, 1, 1)
  addMemory(old, '原来的底档')
  for (const id of ['旧', '甲']) acceptGuard({ root, state }, id)
  const { app, page } = await launch({ root, state, env: { FAKE_HANDOFF_BODY: pageBody, FAKE_LONG_PAGE: file } })
  try {
    const row = (id: string) => page.locator('.row[data-emp="' + id + '"]')
    const send = async (text: string) => {
      const box = page.getByLabel('输入框')
      await box.fill(text)
      await box.press('Enter')
    }
    const todo = page.locator('.todo-row').filter({ hasText: '看一眼长期页' })
    const card = page.locator('.card.long-page')
    await row('旧').click()
    await send('看看')
    await expect(todo).toHaveCount(1)
    await expect(card).toHaveCount(0)
    await send('继续')
    await expect(page.locator('.say').last()).toContainText('收到：继续')
    await row('甲').click()
    await todo.click()
    const panel = page.getByLabel('员工资料', { exact: true })
    const section = panel.getByRole('region', { name: '长期要记的' })
    await expect(section).toBeInViewport()
    await section.getByText('看一眼', { exact: true }).click()
    await expect(section.getByRole('dialog')).toContainText('发布许可')
    await section.getByText('收起', { exact: true }).click()
    await section.getByText('看一眼', { exact: true }).click()
    await section.getByText('用新的', { exact: true }).click()
    await expect(todo).toHaveCount(0)
    await expect(panel).not.toContainText('原来的底档')
    await panel.getByText('看全部 ›').click()
    await expect(page.getByRole('dialog')).toContainText('还生效的委托')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(panel).toBeVisible()
    await panel.getByText('看全部 ›').click()
    await page.getByText('‹ 收起').click()
    await panel.getByLabel('关上资料').click()
    await row('甲').click()
    for (const use of [false, true]) {
      await send('演练改动')
      await expect(card).toContainText('动了你定的 2 条规矩')
      await expect(todo).toHaveCount(1)
      await card.getByText('看改了什么').click()
      await expect(card).toContainText('删了')
      await expect(card).toContainText('也修会写坏数据的问题')
      expect(fs.readFileSync(file, 'utf8')).toBe(pageBody)
      if (use) {
        const memory = path.dirname(file)
        fs.chmodSync(memory, 0o555)
        try {
          await card.getByText('用新的', { exact: true }).click()
          await expect(card.getByRole('alert')).toContainText('没换上')
        } finally { fs.chmodSync(memory, 0o755) }
      }
      await card.getByText(use ? '用新的' : '不用', { exact: true }).click()
      await expect(todo).toHaveCount(0)
      await expect(card).toHaveCount(0)
      expect(fs.readFileSync(file, 'utf8').includes('发布许可')).toBe(!use)
    }
  } finally { await app.close() }
})

test('测-02/03/05/07 缺一条旧文仍能过目，确认当天改规矩被拦，重改有内容，口头记住不出回执', async () => {
  const root = tmp('page-root'), state = tmp('page-state')
  const dir = seedEmployee(root, '甲', config({ 名字: '研发员工' }), '仅用演练资料')
  const file = path.join(dir, '记忆/长期要记的.md')
  const missing = addMemory(dir, '原来只修常见问题')
  addMemory(dir, '每批单独确认')
  fs.unlinkSync(path.join(dir, '记忆', missing.文件))
  acceptGuard({ root, state }, '甲')
  const { app, page, fake } = await launch({ root, state, env: { FAKE_HANDOFF_BODY: pageBody, FAKE_LONG_PAGE: file } })
  try {
    const card = page.locator('.card.long-page')
    const todo = page.locator('.todo-row').filter({ hasText: '看一眼长期页' })
    const send = async (text: string) => {
      const box = page.getByLabel('输入框')
      await box.fill(text)
      await box.press('Enter')
    }
    await page.locator('.row[data-emp="甲"]').click()
    await send('记住这句')
    await expect(todo).toHaveCount(1)
    await expect(card).toHaveCount(0)
    await expect(page.locator('.say').last()).toContainText('记住：老板喜欢短句')
    await expect(page.locator('.mem')).toHaveCount(0)
    expect(fs.existsSync(file)).toBe(false)
    await todo.click()
    await page.locator('.panel .long-page').getByText('看一眼', { exact: true }).click()
    await page.getByRole('dialog').getByText('用新的', { exact: true }).click()
    await page.getByLabel('关上资料').click()
    await expect(todo).toHaveCount(0)
    await send('演练改动')
    await expect(card).toContainText('动了你定的 2 条规矩')
    await expect(todo).toHaveCount(1)
    expect(fs.readFileSync(file, 'utf8')).toBe(pageBody)
    const newer = pageBody + '- **库房**：二楼\n'
    fs.writeFileSync(file, newer)
    await card.getByText('用新的', { exact: true }).click()
    await expect(page.locator('.page-done')).toContainText('已请它照最新的重改')
    await expect(todo).toHaveCount(0)
    await send('继续核对')
    const next = () => fake.read().find(row => row.类 === '一轮' && String(row.内容).startsWith('继续核对'))
    await expect.poll(() => next()?.内容).toContain('也修会写坏数据的问题')
    expect(next()?.内容).toMatch(/删[^\n]*发布许可/)
    expect(fs.readFileSync(file, 'utf8')).toBe(newer)
    await send('不许记录，记住这句')
    await expect(page.locator('.say').last()).toHaveText('好的。\n记住：老板喜欢短句')
    await expect(page.locator('.mem')).toHaveCount(0)
    expect(fs.readFileSync(file, 'utf8')).toBe(newer)
  } finally { await app.close() }
})

test('测-01/02/03 强退重开补核，坏记录重建后可看可改', async () => {
  test.setTimeout(95000)
  const root = tmp('page-root'), state = tmp('page-state')
  const dir = seedEmployee(root, '甲', config({ 名字: '研发员工' }), '临时演练')
  acceptGuard({ root, state }, '甲')
  const file = path.join(dir, '记忆/长期要记的.md')
  const history = path.join(dir, '记忆/长期页历史')
  fs.writeFileSync(file, pageBody)
  fs.utimesSync(file, 1, 1)
  const open = () => launch({ root, state, fakeDir: tmp('page-fake'), env: { FAKE_LONG_PAGE: file } })
  let l = await open()
  const send = async (text: string) => {
    const box = l.page.getByLabel('输入框')
    await box.fill(text)
    await box.press('Enter')
  }
  const interrupt = async (text: string, changed: string) => {
    await send(text)
    await expect(l.page.locator('.card-ask')).toBeVisible()
    fs.writeFileSync(file, changed)
    l.app.process().kill('SIGKILL')
    l = await open()
  }
  const evidence = process.env.CREWDECK_PAGE_EVIDENCE
  try {
    await l.page.locator('.row[data-emp="甲"]').click()
    await interrupt('越界', pageBody.replace('只修常见问题', '需要重看'))
    await l.page.locator('.todo-row').filter({ hasText: '看一眼长期页' }).click()
    const card = l.page.locator('.card.long-page')
    await expect(card).toContainText('动了你定的 1 条规矩')
    await card.getByText('看改了什么').click()
    await expect(card).toContainText('需要重看')
    expect(fs.readFileSync(file, 'utf8')).toBe(pageBody)
    expect(fs.readdirSync(history)).toHaveLength(1)
    if (evidence) await l.page.screenshot({ path: path.join(evidence, '重开补卡.png') })
    await card.getByText('不用', { exact: true }).click()
    await expect(card).toHaveCount(0)
    await interrupt('不许记录，越界', pageBody + '- **计划**：不该留下\n')
    await l.page.locator('.row[data-emp="甲"]').click()
    await expect(l.page.locator('.card.long-page')).toHaveCount(0)
    expect(fs.readFileSync(file, 'utf8')).toBe(pageBody)
    expect(fs.readdirSync(history).map(name => fs.readFileSync(path.join(history, name), 'utf8'))).toEqual([pageBody, pageBody])
    await l.page.locator('.pill').click()
    await l.page.getByText('看全部 ›').click()
    await expect(l.page.getByRole('dialog')).toContainText('只修常见问题')
    await expect(l.page.getByRole('dialog')).not.toContainText('不该留下')
    if (evidence) await l.page.screenshot({ path: path.join(evidence, '限用退回.png') })
    await l.app.close()
    const folder = path.join(state, '长期页')
    const review = fs.readdirSync(folder).find(name => name.endsWith('.json'))!
    fs.writeFileSync(path.join(folder, review), '')
    l = await open()
    await l.page.locator('.row[data-emp="甲"]').click()
    await l.page.locator('.pill').click()
    const panel = l.page.getByLabel('员工资料', { exact: true })
    const notice = panel.getByText('长期页核对记录坏了，已重建。')
    await notice.scrollIntoViewIfNeeded()
    await expect(notice).toBeInViewport()
    expect(fs.readdirSync(folder).filter(name => name.endsWith('.bad'))).toHaveLength(1)
    if (evidence) await l.page.screenshot({ path: path.join(evidence, '重建提示.png') })
    await panel.getByLabel('关上资料').click()
    await send('演练写偏好')
    await expect.poll(() => fs.readdirSync(history).length).toBe(3)
    await l.page.locator('.pill').click()
    await panel.getByText('看全部 ›').click()
    await expect(l.page.getByRole('dialog')).toContainText('老板喜欢短句')
  } finally { await l.app.close() }
})
