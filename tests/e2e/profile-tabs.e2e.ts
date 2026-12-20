import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { addMemory } from '../../src/main/memory/store'
import { config, launch, profileTab, seedEmployee, tmp, type Launched } from './helpers'

// 员工资料面板三页分流（#138，定稿 specs/员工资料面板/定稿/）：页签、上下文汇总、资料库、设置。
let run: Launched | undefined
test.afterEach(async () => { await run?.app.close(); run = undefined })

function office() {
  const root = tmp('tabs'), state = tmp('state')
  const dir = seedEmployee(root, '研发', config({ 名字: '研发员工', 头衔: '用 Shipwright 帮你开发' }), '我是研发员工，负责演练。')
  fs.mkdirSync(path.join(dir, '方法'), { recursive: true })
  fs.writeFileSync(path.join(dir, '方法', '怎么干活.md'), '先看清再动手。'.repeat(20))
  fs.writeFileSync(path.join(dir, '帮手名单.md'), '- 自己 · 写代码\n')
  fs.writeFileSync(path.join(dir, '例行任务.md'), '- 每天 9:00 看一眼进度\n')
  fs.writeFileSync(path.join(dir, '记忆', '长期要记的.md'), '### 老板的规矩和偏好\n- **大白话**：先说结论（老板 2026-11-17）\n\n### 项目里定下的\n\n### 还生效的委托\n\n### 东西在哪\n')
  acceptGuard({ root, state }, '研发')
  // 老员工：还没用上长期页，只有旧记忆
  const old = seedEmployee(root, '老', config({ 名字: '老员工', 头衔: '记旧账' }), '我是老员工。')
  addMemory(old, '老板说周报周五发')
  acceptGuard({ root, state }, '老')
  return { root, state, dir }
}

test('DP-TB-01 DP-CTX-01/07/09 三个页签、方向键切换；上下文汇总各项加起来等于总数，固定说明默认折叠', async () => {
  const o = office()
  run = await launch({ root: o.root, state: o.state })
  const { page } = run
  await page.locator('.row[data-emp="研发"] .name').click()
  await page.locator('.pill').click()
  const panel = page.getByRole('complementary', { name: '员工资料' })
  const tabs = panel.getByRole('tab')
  await expect(tabs).toHaveText(['上下文', '资料库', '设置'])
  await expect(panel.getByRole('tab', { name: '上下文' })).toHaveAttribute('aria-selected', 'true')
  const sum = panel.getByRole('region', { name: '开场说明字数' })
  await expect(sum).toContainText('按当前设置新开对话会带入')
  await expect(sum.locator('.ctx-top b')).toHaveText(/^[\d,]+ 字$/)
  const total = Number((await sum.locator('.ctx-top b').innerText()).replace(/[^\d]/g, ''))
  const parts = await sum.locator('.ctx-legend span').allInnerTexts()
  expect(parts.reduce((a, t) => a + Number(t.replace(/^\D+/, '').replace(/,/g, '')), 0)).toBe(total)
  await expect(sum).toContainText(/每轮另附 · 帮手名单\s*[\d,]+ 字/)
  await expect(sum).toContainText('大脑自带不算在内')
  await expect(panel.getByRole('region', { name: '做事方法' })).toContainText('怎么干活.md')
  const fixed = panel.getByRole('region', { name: '固定说明' })
  await expect(fixed.getByText('怎么派活给帮手')).toHaveCount(0)
  await fixed.getByRole('button', { name: '展开 ▾' }).click()
  await expect(fixed).toContainText('怎么派活给帮手')
  // 方向键在页签之间走
  await panel.getByRole('tab', { name: '上下文' }).focus()
  await page.keyboard.press('ArrowRight')
  await expect(panel.getByRole('tab', { name: '资料库' })).toHaveAttribute('aria-selected', 'true')
  await expect(panel.getByRole('region', { name: '例行任务' })).toBeVisible()
  await expect(panel.getByRole('region', { name: '手上的活' })).toContainText('当前员工这段对话的托盘里没有活')
  await page.keyboard.press('ArrowRight')
  await expect(panel.getByRole('tab', { name: '设置' })).toHaveAttribute('aria-selected', 'true')
  await expect(panel.getByRole('region', { name: '能用的密钥' })).toContainText('所有员工共用，去设置里的 API 密钥管理')
  await expect(panel.getByRole('region', { name: '协作' })).toBeVisible()
  await page.keyboard.press('ArrowRight')
  await expect(panel.getByRole('tab', { name: '上下文' })).toHaveAttribute('aria-selected', 'true')
})

test('DP-LP-03 DP-LIB-05 还没用上长期页的老员工：标题写旧记忆（过渡），资料库说明开场带最近的旧记忆', async () => {
  const o = office()
  run = await launch({ root: o.root, state: o.state })
  const { page } = run
  await page.locator('.row[data-emp="老"] .name').click()
  await page.locator('.pill').click()
  const panel = page.getByRole('complementary', { name: '员工资料' })
  await expect(panel.getByRole('region', { name: '开场说明字数' })).toContainText('旧记忆')
  await profileTab(page, '资料库')
  await expect(panel.getByRole('region', { name: '旧记忆' })).toContainText(/还没用上长期页：开场带最近 1 条（最多 20 条）/)
})
