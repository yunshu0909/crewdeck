import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { REPO, launch, tmp, type Launched } from './helpers'

// 0.8.7 第 4 件（#17）：总管这一轮干完、停手了，才出草稿的「看一眼 / 入职」卡。

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

async function setup(now?: string) {
  const root = tmp('root')
  const state = tmp('state')
  L = await launch({ root, state, env: { CREWDECK_CHIEF: '1', ...(now ? { CREWDECK_NOW: now } : {}) } })
  await L.page.locator('.chief').click()
  return { ...L, root, state }
}

/** 总管起草好的员工：一份改好名字/头衔的空白员工模板，放在总管的桌面/草稿 下。 */
function writeDraft(root: string, name = '笔记员') {
  const dir = path.join(root, '总管的桌面', '草稿', name)
  fs.cpSync(path.join(REPO, 'templates', '空白员工'), dir, { recursive: true })
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, '员工.json'), 'utf8')) as Record<string, unknown>
  fs.writeFileSync(path.join(dir, '员工.json'), JSON.stringify({ ...cfg, 名字: name, 头衔: '每周整理笔记', 主脑: 'codex', 工作目录: `{根}/${name}的桌面` }))
  fs.writeFileSync(path.join(dir, '我是谁.md'), `我是${name}，每周帮老板整理笔记。`)
  return dir
}

const draftCard = (page: Launched['page']) => page.locator('.draft-card')

test('Q1 总管在干活时草稿卡不出现；点停下一轮结束后马上出卡，能看一眼、入职', async () => {
  const { page, root } = await setup()
  await page.getByLabel('输入框').fill('慢')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.getByRole('button', { name: '停下' })).toBeVisible()
  writeDraft(root)
  await page.waitForTimeout(6000) // 轮询跑过一轮，卡也不该出
  await expect(draftCard(page)).toHaveCount(0)
  await page.getByRole('button', { name: '停下' }).click()
  const card = draftCard(page)
  await expect(card).toContainText('笔记员', { timeout: 2500 })
  await expect(card).toContainText('每周整理笔记')
  await expect(card.getByRole('button', { name: '看一眼' })).toBeVisible()
  await expect(card.getByRole('button', { name: '入职' })).toBeVisible()
  await card.getByRole('button', { name: '入职' }).click()
  await expect(page.locator('.row[data-emp="笔记员"]')).toBeVisible()
})

test('Q2 总管挂着确认卡等你时也不出草稿卡；拒绝、这一轮结束后才出', async () => {
  const { page, root } = await setup()
  await page.getByLabel('输入框').fill('越界')
  await page.getByLabel('输入框').press('Enter')
  const deny = page.getByRole('button', { name: '拒绝', exact: true })
  await expect(deny).toBeVisible()
  writeDraft(root)
  await page.waitForTimeout(6000)
  await expect(draftCard(page)).toHaveCount(0)
  await deny.click()
  await expect(draftCard(page)).toContainText('笔记员', { timeout: 2500 })
  await draftCard(page).getByRole('button', { name: '看一眼' }).click()
  await expect(page.getByRole('dialog', { name: '看一眼' })).toContainText('每周帮老板整理笔记')
})

test('Q4 刚起草就停手：不等下一次轮询，卡当场出来（最后一次轮询后才写的草稿）', async () => {
  const { page, root } = await setup()
  await page.getByLabel('输入框').fill('慢')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.getByRole('button', { name: '停下' })).toBeVisible()
  await page.waitForTimeout(5200) // 让 5 秒轮询先跑过一次（这一轮还没草稿），下一次在 ~5 秒后
  writeDraft(root)
  await page.getByRole('button', { name: '停下' }).click()
  await expect(draftCard(page)).toContainText('笔记员', { timeout: 2000 })
})

test('Q5 预览开着时总管开工：预览里的入职也禁掉，写清等它停手', async () => {
  const { page, root, app } = await setup('2026-11-29T10:00:00')
  writeDraft(root)
  const card = draftCard(page)
  await expect(card).toContainText('笔记员', { timeout: 8000 })
  await card.getByRole('button', { name: '看一眼' }).click()
  const dlg = page.getByRole('dialog', { name: '看一眼' })
  const hire = dlg.getByRole('button', { name: '入职' })
  await expect(hire).toBeEnabled()
  const routine = path.join(root, '员工', '总管', '例行任务.md')
  fs.writeFileSync(routine, '- 每天 11:05 慢\n')
  // 这条测试把应用时间拨回固定的 11:05；文件若是刚写的（真实时间晚于 11:05），
  // 调度器会当成「计划之后才新增」跳过。把修改时间设到计划时点之前，测的才是开工。
  const beforeSchedule = new Date('2026-11-29T10:00:00')
  fs.utimesSync(routine, beforeSchedule, beforeSchedule)
  await app.evaluate(async (_e, n) => {
    const g = globalThis as unknown as { __crewdeckSetNow: (s: string) => void; __crewdeckTickRoutines: () => Promise<void> }
    g.__crewdeckSetNow(n)
    await g.__crewdeckTickRoutines()
  }, '2026-11-30T11:05:00')
  await expect(hire).toBeDisabled({ timeout: 8000 })
  await expect(dlg).toContainText('总管这一轮还在干')
  // 就算窗口状态还没跟上，主进程也不让入职（草稿可能还在改）
  const refused = await page.evaluate(async () => {
    const w = window as unknown as { crewdeck: { listDrafts: () => Promise<Array<{ id: string; 凭据: string; 名字: string }>>; hire: (id: string, 凭据: string) => Promise<unknown> } }
    const d = (await w.crewdeck.listDrafts()).find((x) => x.名字 === '笔记员')
    if (!d) return '没找到草稿'
    try {
      await w.crewdeck.hire(d.id, d.凭据)
      return 'ok'
    } catch (e) {
      return String((e as Error).message ?? e)
    }
  })
  expect(refused).toContain('还在干')
  expect(fs.existsSync(path.join(root, '员工', '笔记员'))).toBe(false)
})

test('Q3 总管空闲时照旧：放一份草稿，下一次轮询就出卡', async () => {
  const { page, root } = await setup()
  writeDraft(root)
  await expect(draftCard(page)).toContainText('笔记员', { timeout: 8000 })
  await expect(draftCard(page).getByRole('button', { name: '入职' })).toBeVisible()
})