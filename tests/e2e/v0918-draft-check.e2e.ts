import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { REPO, launch, tmp, type Launched } from './helpers'

// 0.9.18（#57）：草稿没过检查不出「入职」卡；先让总管自己改，改好才出卡，连改 3 次还不过才用大白话告诉老板。

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

const draftCard = (page: Launched['page']) => page.locator('.draft-card')
const draftDir = (root: string, name: string) => path.join(root, '总管的桌面', '草稿', name)

function writeDraft(root: string, name = '笔记员', over: Record<string, unknown> = {}) {
  const dir = draftDir(root, name)
  fs.cpSync(path.join(REPO, 'templates', '空白员工'), dir, { recursive: true })
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, '员工.json'), 'utf8')) as Record<string, unknown>
  fs.writeFileSync(
    path.join(dir, '员工.json'),
    JSON.stringify({ ...cfg, 名字: name, 头衔: '每周整理笔记', 主脑: 'codex', 工作目录: `{根}/${name}的桌面`, ...over }, null, 2)
  )
  fs.writeFileSync(path.join(dir, '我是谁.md'), `我是${name}，每周帮老板整理笔记。`)
  return dir
}

async function setup(env: Record<string, string> = {}, root = tmp('root')) {
  const state = tmp('state')
  L = await launch({ root, state, env: { CREWDECK_CHIEF: '1', ...env } })
  await L.page.locator('.chief').click()
  return { ...L, root, state }
}

async function tick() {
  await L!.app.evaluate(async () => {
    const g = globalThis as unknown as { __crewdeckCheckDrafts: () => Promise<void> }
    await g.__crewdeckCheckDrafts()
  })
}

async function idle() {
  return L!.page.evaluate(async () => {
    const w = window as unknown as { crewdeck: { runtime: (id: string) => Promise<{ 状态: string } | undefined> } }
    const r = await w.crewdeck.runtime('总管')
    return r?.状态 === '空闲'
  })
}

/** 等总管这一轮停手再手动触发一次检查（测试模式不自动转）。 */
async function tickWhenIdle() {
  for (let i = 0; i < 40; i++) {
    if (await idle()) {
      await tick()
      await L!.page.waitForTimeout(400)
      return
    }
    await L!.page.waitForTimeout(150)
  }
  throw new Error('总管一直没停下来')
}

const autoTurns = () => L!.fake.read().filter((x) => x.类 === '收到草稿检查').length

test('A 草稿没过检查不出卡；交回总管改好后卡才出来、能入职', async () => {
  const work = path.join(tmp('work'), '笔记')
  const { page, root } = await setup({ FAKE_BRAIN_FIX_DRAFT: work })
  writeDraft(root, '笔记员', { 工作目录: work })
  await page.waitForTimeout(1200)
  await expect(draftCard(page)).toHaveCount(0) // 检查没过：不先出点不了的卡
  await tickWhenIdle()
  await expect.poll(autoTurns, { timeout: 10000 }).toBe(1)
  expect(fs.existsSync(work)).toBe(true) // 假总管照提醒把工作目录建好了
  const card = draftCard(page)
  await expect(card).toContainText('笔记员', { timeout: 15000 }) // 改好后的下一次轮询才出卡
  await expect(card.getByRole('button', { name: '入职' })).toBeEnabled()
})

test('总管选第三方且未登录官方，草稿没过照常返修，改好才出卡', async () => {
  const work = path.join(tmp('work'), '笔记')
  const { page, root } = await setup({
    CREWDECK_BRAIN_CLAUDE: path.join(REPO, 'tests/fakes/fake-claude-provider.mjs'),
    FAKE_CLAUDE_LOGIN: 'none', FAKE_BRAIN_FIX_DRAFT: work
  })
  page.on('dialog', d => void d.accept())
  await page.evaluate(() => window.crewdeck.providerSetKey('deepseek', 'sk-' + crypto.randomUUID()))
  await expect.poll(() => page.evaluate(async () => (await window.crewdeck.providerList()).retesting.length)).toBe(0)
  await page.locator('.comp .brain').click()
  await page.getByLabel('模型', { exact: true }).selectOption('deepseek/deepseek-flash')
  await page.locator('.comp .brain').click()
  await expect(page.locator('.brain-provider')).toHaveText('DeepSeek')
  writeDraft(root, '笔记员', { 工作目录: work })
  await expect(draftCard(page)).toHaveCount(0)
  await tickWhenIdle()
  await expect.poll(() => fs.existsSync(work)).toBe(true)
  await expect(draftCard(page)).toContainText('笔记员', { timeout: 15000 })
})

test('B 总管一轮没改成功：落一句大白话，不再自动叫，仍不出卡', async () => {
  const { page, root } = await setup()
  writeDraft(root, '笔记员', { 工作目录: path.join(root, '不在') })
  await page.waitForTimeout(1200)
  await expect(draftCard(page)).toHaveCount(0)
  await tickWhenIdle()
  await expect.poll(autoTurns, { timeout: 10000 }).toBe(1)
  // 自动返修这一轮要有 Crewdeck 自己的居中小字：界面和交接靠它认出「不是老板发的话」
  await expect(page.getByText('Crewdeck 检查草稿：')).toBeVisible({ timeout: 10000 })
  await tickWhenIdle() // 这一轮结束：发现没改动
  await expect(page.getByText('这一轮没改成功')).toBeVisible({ timeout: 10000 })
  await expect(draftCard(page)).toHaveCount(0)
  const n = autoTurns()
  await tickWhenIdle()
  await page.waitForTimeout(800)
  expect(autoTurns()).toBe(n) // 不再反复缠着总管
})

test('C 总管连改 3 次还没过：第三轮后落一句「改了 3 次」，仍不出卡', async () => {
  const root = tmp('root')
  const change = path.join(draftDir(root, '笔记员'), '我是谁.md')
  const { page } = await setup({ FAKE_BRAIN_CHANGE_DRAFT: change }, root)
  writeDraft(root, '笔记员', { 工作目录: path.join(root, '不在') })
  await page.waitForTimeout(1200)
  for (let i = 1; i <= 3; i++) {
    await tickWhenIdle()
    await expect.poll(autoTurns, { timeout: 10000 }).toBe(i)
  }
  await tickWhenIdle() // 第三次改完，这一轮结束
  await expect(page.getByText('总管改了 3 次')).toBeVisible({ timeout: 10000 })
  await expect(draftCard(page)).toHaveCount(0)
  expect(autoTurns()).toBe(3)
})

test('D 草稿先在隐藏目录里写：不出卡；写完改名交付才出卡', async () => {
  const { page, root } = await setup()
  const staging = draftDir(root, '.做-笔记员')
  fs.cpSync(path.join(REPO, 'templates', '空白员工'), staging, { recursive: true })
  const cfg = JSON.parse(fs.readFileSync(path.join(staging, '员工.json'), 'utf8')) as Record<string, unknown>
  fs.writeFileSync(path.join(staging, '员工.json'), JSON.stringify({ ...cfg, 名字: '笔记员', 头衔: '每周整理笔记', 主脑: 'codex', 工作目录: '{根}/笔记员的桌面' }, null, 2))
  fs.writeFileSync(path.join(staging, '我是谁.md'), '我是笔记员，每周帮老板整理笔记。')
  await page.waitForTimeout(1200)
  await expect(draftCard(page)).toHaveCount(0)
  fs.renameSync(staging, draftDir(root, '笔记员'))
  await expect(draftCard(page)).toContainText('笔记员', { timeout: 12000 })
})

test('E 自动返修这一轮坏了（断网）：不出「重试 / 接着做」，退避不连着叫', async () => {
  const { page, root } = await setup({ FAKE_BRAIN_ERROR_ON_DRAFT_CHECK: '1' })
  writeDraft(root, '笔记员', { 工作目录: path.join(root, '不在') })
  await page.waitForTimeout(1200)
  await tickWhenIdle()
  await expect.poll(autoTurns, { timeout: 10000 }).toBe(1)
  await expect(page.locator('.err')).toContainText('connection error', { timeout: 10000 })
  await expect(page.getByText('Crewdeck 检查草稿：')).toBeVisible()
  // 这一轮不是老板起的：不给「重试 / 接着做」，免得把更早那句老板的话再发一遍
  await expect(page.getByRole('button', { name: '重试' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '接着做' })).toHaveCount(0)
  const n = autoTurns()
  await tickWhenIdle()
  await page.waitForTimeout(800)
  expect(autoTurns()).toBe(n) // 断网退避 60 秒内不再叫
})

test('F 看着「看一眼」时草稿在外面坏掉：预览跟着显示新问题，入职禁用', async () => {
  const work = path.join(tmp('work'), '笔记')
  fs.mkdirSync(work, { recursive: true })
  const { page, root } = await setup()
  writeDraft(root, '笔记员', { 工作目录: work })
  const card = draftCard(page)
  await expect(card).toContainText('笔记员', { timeout: 12000 })
  await card.getByRole('button', { name: '看一眼' }).click()
  const view = page.getByRole('dialog', { name: '看一眼' })
  await expect(view).toContainText('没查出问题')
  fs.rmSync(work, { recursive: true })
  await expect(view).toContainText('不存在', { timeout: 12000 })
  await expect(view.getByRole('button', { name: '入职' })).toBeDisabled()
})

test('G 卡出来以后总管又把草稿交后台补材料：入职接口也拦住，不把草稿挪走', async () => {
  const { page, root } = await setup({ CREWDECK_TASKS: '1', FAKE_TASK_PILOT: '1' })
  writeDraft(root, '笔记员')
  await expect(draftCard(page)).toContainText('笔记员', { timeout: 12000 })
  const before = await page.evaluate(async () => {
    const w = window as unknown as { crewdeck: { listDrafts: () => Promise<Array<{ id: string; 凭据: string; 出卡?: boolean }>> } }
    return (await w.crewdeck.listDrafts()).find((d) => d.id === '笔记员')!
  })
  await page.getByLabel('输入框').fill('试派 写草稿')
  await page.getByLabel('输入框').press('Enter')
  await expect.poll(async () => {
    const w = await page.evaluate(() => (window as unknown as { crewdeck: { list: () => Promise<Array<{ 后台活?: number }>> } }).crewdeck.list())
    return w.reduce((n, e) => n + (e.后台活 ?? 0), 0)
  }, { timeout: 15000 }).toBeGreaterThan(0)
  // 后台活在做：列表把卡收起来，但已经打开的预览拿旧凭据点入职也要被主进程拦住
  const refused = await page.evaluate(async (d) => {
    const w = window as unknown as { crewdeck: { hire: (id: string, 凭据: string) => Promise<unknown> } }
    try {
      await w.crewdeck.hire(d.id, d.凭据)
      return 'ok'
    } catch (e) {
      return String((e as Error).message ?? e)
    }
  }, before)
  expect(refused).toContain('后台活在写草稿')
  expect(fs.existsSync(path.join(root, '员工', '笔记员'))).toBe(false)
  // 放行后台帮手，免得收尾等它
  fs.writeFileSync(path.join(L!.fake.mark, '放行-写草稿'), '')
})

test('H 自动返修被老板停下、又聊了别的：不把普通对话当返修结果，不再自动叫', async () => {
  const { page, root } = await setup({ FAKE_BRAIN_HANG_ON_DRAFT_CHECK: '1' })
  writeDraft(root, '笔记员', { 工作目录: path.join(root, '不在') })
  await page.waitForTimeout(1200)
  await tickWhenIdle()
  await expect.poll(autoTurns, { timeout: 10000 }).toBe(1)
  await expect(page.getByRole('button', { name: '停下' })).toBeVisible({ timeout: 8000 })
  await page.getByRole('button', { name: '停下' }).click()
  await expect.poll(idle, { timeout: 12000 }).toBe(true)
  // 老板叫停以后聊别的事：这一轮不是返修，不能被当成返修结果
  await page.getByLabel('输入框').fill('先确认笔记样式')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say').last()).toContainText('收到', { timeout: 12000 })
  await expect.poll(idle, { timeout: 12000 }).toBe(true)
  const n = autoTurns()
  await tickWhenIdle()
  await page.waitForTimeout(800)
  expect(autoTurns()).toBe(n) // 已经叫停的返修不再自动叫
  await expect(page.getByText('这一轮没改成功')).toHaveCount(0)
})

test('I 返修还没跑完就退出重开：不误当跑完停手，重开后重新提醒', async () => {
  const root = tmp('root')
  const state = tmp('state')
  L = await launch({ root, state, env: { CREWDECK_CHIEF: '1', FAKE_BRAIN_HANG_ON_DRAFT_CHECK: '1' } })
  await L.page.locator('.chief').click()
  writeDraft(root, '笔记员', { 工作目录: path.join(root, '不在') })
  await L.page.waitForTimeout(1200)
  await tickWhenIdle()
  await expect.poll(autoTurns, { timeout: 10000 }).toBe(1)
  await L.app.close().catch(() => undefined)
  // 同一份数据重开：启动流程会给没跑完的一轮补「被打断」，那不是老板叫停，不能当成跑完
  L = await launch({ root, state, env: { CREWDECK_CHIEF: '1', FAKE_BRAIN_HANG_ON_DRAFT_CHECK: '1' } })
  await L.page.locator('.chief').click()
  await expect.poll(autoTurns, { timeout: 15000 }).toBe(1) // 新的这次提醒
  expect(await L.page.getByText('这一轮没改成功').count()).toBe(0)
  await L.page.getByRole('button', { name: '停下' }).click().catch(() => undefined)
})

test('J 资料项目里的帮手被指回来补草稿（点名了草稿）：也不出卡、入职拦住', async () => {
  const proj = tmp('proj')
  const { page, root } = await setup({ CREWDECK_TASKS: '1', FAKE_TASK_PILOT: '1', FAKE_TASK_PILOT_DIR: proj })
  writeDraft(root, '笔记员')
  await expect(draftCard(page)).toContainText('笔记员', { timeout: 12000 })
  const before = await page.evaluate(async () => {
    const w = window as unknown as { crewdeck: { listDrafts: () => Promise<Array<{ id: string; 凭据: string }>> } }
    return (await w.crewdeck.listDrafts()).find((d) => d.id === '笔记员')!
  })
  await page.getByLabel('输入框').fill('试派 写笔记员的入职草稿')
  await page.getByLabel('输入框').press('Enter')
  await expect.poll(async () => {
    const all = await page.evaluate(() => (window as unknown as { crewdeck: { list: () => Promise<Array<{ 后台活?: number }>> } }).crewdeck.list())
    return all.reduce((n, e) => n + (e.后台活 ?? 0), 0)
  }, { timeout: 15000 }).toBeGreaterThan(0)
  const after = await page.evaluate(async () => {
    const w = window as unknown as { crewdeck: { listDrafts: () => Promise<Array<{ id: string; 出卡?: boolean }>> } }
    return (await w.crewdeck.listDrafts()).find((d) => d.id === '笔记员')!
  })
  expect(after.出卡).toBe(false) // 别的项目目录，但点名了草稿和那位员工
  await expect(draftCard(page)).toHaveCount(0) // 卡收起
  const refused = await page.evaluate(async (d) => {
    const w = window as unknown as { crewdeck: { hire: (id: string, 凭据: string) => Promise<unknown> } }
    try {
      await w.crewdeck.hire(d.id, d.凭据)
      return 'ok'
    } catch (e) {
      return String((e as Error).message ?? e)
    }
  }, before)
  expect(refused).toContain('后台活在写草稿')
  expect(fs.existsSync(path.join(root, '员工', '笔记员'))).toBe(false)
  fs.writeFileSync(path.join(L!.fake.mark, '放行-写笔记员的入职草稿'), '')
})

test('K 叫停后大脑停不下来、被强制关掉：也当老板叫停，不再自动叫', async () => {
  const { page, root } = await setup({ FAKE_BRAIN_HANG_ON_DRAFT_CHECK: '1', FAKE_BRAIN_IGNORE_INTERRUPT: '1' })
  writeDraft(root, '笔记员', { 工作目录: path.join(root, '不在') })
  await page.waitForTimeout(1200)
  await tickWhenIdle()
  await expect.poll(autoTurns, { timeout: 10000 }).toBe(1)
  await expect(page.getByRole('button', { name: '停下' })).toBeVisible({ timeout: 8000 })
  await page.getByRole('button', { name: '停下' }).click()
  await expect.poll(idle, { timeout: 20000 }).toBe(true) // 10 秒强制关掉之后
  const n = autoTurns()
  await tickWhenIdle()
  await page.waitForTimeout(800)
  expect(autoTurns()).toBe(n) // 老板叫停的返修不再自动叫
  await expect(page.getByText('这一轮没改成功')).toHaveCount(0)
  await expect(draftCard(page)).toHaveCount(0)
})
