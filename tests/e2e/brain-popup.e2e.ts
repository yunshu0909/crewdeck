import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { clearSession, loadSession } from '../../src/main/brains/sessions'
import { acceptGuard } from '../../src/main/employees/guard'
import { BRAIN_UP, config, seedEmployee, launch, tmp, type Launched } from './helpers'

let app: Launched
test.afterEach(async () => { await app?.app.close() })
const shot = async (page: Page, name: string) => {
  if (process.env.POPUP_SHOTS) await page.screenshot({ path: path.join(process.env.POPUP_SHOTS, name + '.png') })
}

async function start(env: Record<string, string> = {}) {
  app = await launch({ env })
  const { page } = app
  const menu = page.locator('.comp .brain')
  const pop = page.locator('.brain-pop')
  const input = page.getByLabel('输入框')
  await page.getByRole('button', { name: '建演练员工' }).click()
  await expect(menu).toHaveAttribute('data-bill', '订阅')
  await input.fill('这是一段草稿')
  await input.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(2, 2))
  await menu.click()
  await expect(pop).toBeVisible()
  const button = (name: string) => pop.getByRole('button', { name, exact: true })
  const layout = () => pop.evaluate(el => {
    const { width, height, top, right, bottom, left } = el.getBoundingClientRect()
    const buttons = Array.from(el.querySelectorAll('.seg button'), b => {
      const r = b.getBoundingClientRect()
      return [r.x, r.y, r.width, r.height]
    })
    const visible = Array.from(el.querySelectorAll('button,select')).every(b => {
      const r = b.getBoundingClientRect()
      return r.left >= left && r.right <= right && r.top >= top && r.bottom <= bottom &&
        b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
    })
    return { width, height, buttons, visible: visible && top >= 0 && left >= 0 && right <= innerWidth && bottom <= document.querySelector('.comp')!.getBoundingClientRect().top }
  })
  return { menu, pop, input, page, button, layout }
}

for (const [width, height] of [[1100, 720], [904, 560]] as const) {
  test('四家固定，加载、连接、取消、登录失败和重试不移动 ' + width, async () => {
    const flag = path.join(tmp('login'), 'off')
    fs.writeFileSync(flag, '1')
    const { page, pop, button, menu, input, layout } = await start({ FAKE_DSH_NEW_DELAY: '750', FAKE_AGY_NO_LOGIN_FILE: flag })
    const file = path.join(app.root, '交接草稿.txt')
    fs.writeFileSync(file, '演练')
    await page.getByLabel('选择文件').setInputFiles(file)
    await expect(page.locator('.att-chip')).toContainText('交接草稿.txt')
    await app.app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setSize(...size), [width, height] as [number, number])
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
    await shot(page, width + '-打开')
    const base = await layout()
    console.log(width, base)
    await button('换成 DeepSeek Harness').click()
    await shot(page, width + '-加载')
    expect(base).toMatchObject({ width: 376, height: 324, visible: true })
    expect(await layout()).toEqual(base)
    await expect(pop).toContainText('正在更新模型')
    await expect(button('现在用 Codex')).toContainText('在用')
    await expect(button('换成 DeepSeek Harness')).toHaveAttribute('aria-pressed', 'true')
    await expect(pop).not.toContainText(/管理接入|详情/)
    await expect(button('切换到 DeepSeek')).toBeEnabled(BRAIN_UP)
    await shot(page, width + '-预选')
    expect(await layout()).toEqual(base)
    await button('切换到 DeepSeek').click()
    await expect(button('正在连接…')).toBeDisabled()
    expect(await layout()).toEqual(base)
    await shot(page, width + '-连接')
    await button('取消').click()
    await expect(pop).toBeHidden()
    await expect(page.locator('.att-chip')).toContainText('交接草稿.txt')
    await expect(input).toHaveValue('这是一段草稿')
    await menu.click()
    await button('换成 Antigravity').click()
    await expect(button('重新登录')).toBeVisible()
    await expect(page.locator('.att-chip')).toContainText('交接草稿.txt')
    await expect(pop).toContainText('草稿已保留')
    await expect(button('检查接入')).toBeVisible()
    await shot(page, width + '-登录')
    expect(await layout()).toEqual(base)
    await button('重新登录').click()
    await expect(pop).toContainText('Google 账号登录')
    fs.unlinkSync(flag)
    await button('重试').click()
    await expect(button('切换到 Antigravity')).toBeEnabled()
    await expect(menu).toContainText('Codex')
    await page.keyboard.press('Escape')
    await expect(pop).toBeHidden()
    await expect(input).toHaveValue('这是一段草稿')
    await expect(page.locator('.handoff-card')).toHaveCount(0)
  })
}

test('同家改档、四家往返、慢结果不盖新选择、草稿光标与上次有效选择', async () => {
  const { page, menu, input, pop, button } = await start({ FAKE_DSH_NEW_DELAY: '650' })
  const model = pop.getByLabel('模型', { exact: true })
  const effort = pop.getByLabel('思考等级', { exact: true })
  await model.selectOption('gpt-fake-big')
  await effort.selectOption('high')
  await model.selectOption('gpt-fake-mini')
  await expect(effort).toHaveValue('low')
  await expect(pop).toContainText('没有「高」这一档，先用「低」')
  await model.selectOption('gpt-fake-big')
  await expect(effort).toHaveValue('low')
  await expect(effort.locator('option:checked')).toHaveText('低')
  await expect(model.locator('option:checked')).toHaveText('Fake Big')
  await button('完成').click()
  await menu.click()
  await button('换成 DeepSeek Harness').click()
  await button('换成 Claude Code').click()
  await pop.getByLabel('切换模型').selectOption('opus')
  await page.waitForTimeout(900)
  await expect(pop.getByLabel('切换模型')).toHaveValue('opus')
  await input.click()
  await expect(pop).toBeHidden()
  await expect(menu).toContainText('Codex')
  await input.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(2, 2))
  for (const name of ['Claude Code', 'Antigravity', 'DeepSeek Harness', 'Codex']) {
    await menu.click()
    await button('换成 ' + name).click()
    const go = button('切换到 ' + name.replace(' Harness', ''))
    await expect(go).toBeEnabled(BRAIN_UP)
    if (name === 'Codex') {
      await expect(pop.getByLabel('切换模型')).toHaveValue('gpt-fake-big')
      await expect(pop.getByLabel('切换思考等级')).toHaveValue('low')
      await pop.getByLabel('切换模型').selectOption('gpt-fake-mini')
      await expect(pop.getByLabel('切换思考等级')).toHaveValue('low')
      await pop.getByLabel('切换模型').selectOption('gpt-fake-noeffort')
      await expect(pop.getByLabel('切换思考等级')).toBeDisabled()
      await expect(pop).toContainText('由模型自动决定')
    }
    await go.click()
    await expect(pop).toBeHidden({ timeout: 15000 })
    await expect(menu).toContainText(name)
    await expect(input).toBeFocused()
    await expect(input).toHaveValue('这是一段草稿')
    expect(await input.evaluate(el => (el as HTMLTextAreaElement).selectionStart)).toBe(2)
  }
  await menu.click()
  await expect(button('现在用 Codex')).toContainText('在用')
  await button('换成 DeepSeek Harness').click()
  await expect(pop).toContainText('正在更新模型')
  await pop.getByLabel('切换模型').selectOption('deepseek-v4-pro')
  await expect(pop).toContainText('已更新模型列表', BRAIN_UP)
  await expect(pop.getByLabel('切换模型')).toHaveValue('deepseek-v4-pro')
})

test('确认时连接失败，重试沿用预选，只有一次交接', async () => {
  const flag = path.join(tmp('fault'), 'fail')
  const { page, menu, input, pop, button, layout } = await start({ FAKE_AGY_ERROR_FILE: flag })
  const base = await layout()
  await button('换成 Antigravity').click()
  await pop.getByLabel('切换模型').selectOption('gemini-4-hydrogen')
  fs.writeFileSync(flag, '1')
  await button('切换到 Antigravity').click()
  await expect(pop).toContainText('无法连接 Antigravity')
  expect(await layout()).toEqual(base)
  await shot(page, '连接失败')
  await expect(menu).toContainText('Codex')
  await expect(input).toHaveValue('这是一段草稿')
  fs.unlinkSync(flag)
  await button('重试').click()
  await expect(pop).toBeHidden({ timeout: 15000 })
  await expect(menu).toContainText('Gemini 4 Hydrogen')
  await expect(page.locator('.handoff-card')).toHaveCount(1)
})

const handoffBody = '## 手上的活\n演练。\n\n## 最近委托和没定的事\n继续演练。\n\n## 最近几轮原话\n交接演练。\n\n## 更多去哪看\n本机资料'

async function longConversation(page: Page) {
  const input = page.getByLabel('输入框')
  await input.fill('长对话'.repeat(700))
  await input.press('Enter')
  await expect(page.locator('.say').last()).toContainText('收到：长对话')
  await expect(page.getByRole('button', { name: '发送', exact: true })).toBeVisible()
  await input.fill('这是一段草稿')
}

test('Codex 没有旧会话号，长对话换到 Antigravity 时通知并交本机简版', async () => {
  const { page, pop, menu, button, input } = await start({ FAKE_HANDOFF_BODY: handoffBody, FAKE_CODEX_THREAD_ID: randomUUID() })
  await menu.click()
  await longConversation(page)
  clearSession(app.state, path.join(app.root, '员工', '演练员工'))
  // 本机交接可能在一帧内完成，直接核对窗口收到的通知与交接内容。
  const handovers = await page.evaluateHandle(() => {
    const received: string[] = []
    window.crewdeck.onLive(event => {
      // #118：点切换时先推一次「连接」阶段的路线，交接阶段再推一次；这里只数交接阶段
      if (event.t === 'handover' && event.路线?.阶段 !== 'connecting') received.push(`${event.员工}:${event.路线?.中间}`)
    })
    return received
  })
  await menu.click()
  await button('换成 Antigravity').click()
  await button('切换到 Antigravity').click()
  await expect(pop).toBeHidden()
  await expect(menu).toContainText('Antigravity')
  expect(await handovers.jsonValue()).toEqual(['演练员工:整理交接摘要'])
  expect(app.fake.read().filter(e => e.类 === '交接代写')).toHaveLength(0)
  await expect(input).toHaveValue('这是一段草稿')
  await expect(page.locator('.handoff-card')).toContainText('这次用的是简版交接')
  await page.getByRole('button', { name: '查看交接要点' }).click()
  await expect(page.getByRole('dialog', { name: '交接要点' })).toContainText('老板：长对话')
})

test('交接已开始，只能收起，重开仍在原位，焦点移出后不抢回', async () => {
  const session = randomUUID()
  const wait = path.join(tmp('handoff'), '等待代写')
  const { page, pop, menu, button, input, layout } = await start({
    FAKE_CODEX_THREAD_ID: session, FAKE_HANDOFF_BODY: handoffBody, FAKE_HANDOFF_WAIT: wait
  })
  // 目标没有代写能力，等待来源 Codex 用刚才的会话压缩。
  await menu.click()
  await longConversation(page)
  expect(loadSession(app.state, path.join(app.root, '员工', '演练员工'))?.会话).toBe(session)
  await menu.click()
  const base = await layout()
  await button('换成 Antigravity').click()
  const settings = page.getByRole('button', { name: '设置', exact: true })
  fs.writeFileSync(wait, '')
  try {
    await button('切换到 Antigravity').click()
    await expect.poll(() => app.fake.read().filter(e => e.类 === '交接代写').map(e => e.会话)).toEqual([session])
    await expect(button('正在交接…')).toBeDisabled()
    expect(await layout()).toEqual(base)
    await shot(page, '交接')
    await expect(button('取消')).toHaveCount(0)
    await button('收起').click()
    await expect(menu).toContainText('正在切到 Antigravity…')
    await shot(page, '收起交接')
    await menu.click()
    await expect(button('正在交接…')).toBeDisabled()
    await expect(button('取消')).toHaveCount(0)
    expect(await layout()).toEqual(base)
    await button('收起').click()
    await input.click()
    await settings.focus()
    await expect(settings).toBeFocused()
  } finally {
    fs.rmSync(wait, { force: true })
  }
  await expect(page.locator('.handoff-card')).toHaveCount(1)
  await expect(menu).not.toContainText('正在切到')
  await expect(menu).toContainText('Antigravity')
  await expect(pop).toBeHidden()
  await expect(settings).toBeFocused()
  await expect(input).toHaveValue('这是一段草稿')
  await menu.click()
  await expect(button('现在用 Antigravity')).toContainText('在用')
  await shot(page, '成功重开')
  await menu.click()
  await page.getByRole('button', { name: '查看交接要点' }).click()
  await expect(page.getByRole('dialog', { name: '交接要点' })).toContainText('交接演练。')
})

test('重开窗口先展示已存目录和本员工选择，核实前禁止提交', async () => {
  await start()
  const { state, root } = app
  await app.app.close()
  fs.writeFileSync(path.join(root, '员工', '演练员工', '大脑设置.json'), JSON.stringify({ dsh: { 模型: 'deepseek-flash', 思考: 'low' } }))
  fs.writeFileSync(path.join(state, '大脑可选模型.json'), JSON.stringify({ dsh: { 模型: [
    { id: 'deepseek-flash', 思考: ['low'] }, { id: 'old', 思考: [] }
  ] } }))
  app = await launch({ root, state, env: { FAKE_DSH_NEW_DELAY: '1000' } })
  const { page } = app
  await page.locator('.row[data-emp="演练员工"]').click()
  await page.locator('.comp .brain').click()
  await page.getByRole('button', { name: '换成 DeepSeek Harness' }).click()
  const go = page.getByRole('button', { name: '切换到 DeepSeek' })
  await expect(page.getByLabel('切换思考等级')).toHaveValue('low')
  await expect(go).toBeDisabled()
  await page.getByLabel('切换模型').selectOption('old')
  await expect(page.locator('.brain-pop')).toContainText('请重选', BRAIN_UP)
  await expect(go).toBeDisabled()
  await page.getByLabel('切换模型').selectOption('deepseek-flash')
  await expect(go).toBeEnabled()
})

test('切走员工后连接失败，仅在原员工的弹窗重开时看到，切回仍能重试', async () => {
  const root = tmp('employees')
  const state = tmp('state')
  const flag = path.join(root, 'fault')
  for (const name of ['甲', '乙']) {
    seedEmployee(root, name, config({ 名字: name }), '临时员工')
    acceptGuard({ root, state }, name)
  }
  app = await launch({ root, state, env: { FAKE_AGY_ERROR_FILE: flag } })
  const { page } = app
  const menu = page.locator('.comp .brain')
  await page.locator('.row[data-emp="甲"]').click()
  await menu.click()
  await page.getByRole('button', { name: '换成 Antigravity' }).click()
  const go = page.getByRole('button', { name: '切换到 Antigravity' })
  await expect(go).toBeEnabled()
  // 先扣着不回，切走以后才放它失败：不然电脑慢时还没切走就失败了，提示当场看过，重开自然没有
  fs.writeFileSync(flag, '等')
  await go.click()
  await expect(page.getByRole('button', { name: '正在连接…' })).toBeDisabled()
  await page.locator('.row[data-emp="乙"]').click()
  await menu.click()
  const status = () => page.evaluate(async () => (await window.crewdeck.runtime('甲')).状态)
  expect(await status()).not.toBe('空闲')
  fs.writeFileSync(flag, '1')
  await expect.poll(status).toBe('空闲')
  await expect(page.locator('.brain-pop')).not.toContainText('无法连接')
  await page.locator('.row[data-emp="甲"]').click()
  await menu.click()
  await expect(page.locator('.brain-pop')).toContainText('无法连接 Antigravity')
  fs.unlinkSync(flag)
  await page.getByRole('button', { name: '重试' }).click()
  await expect(menu).toContainText('Antigravity')
})

test('第三方提醒和档位提示同处可见，按钮不移动', async () => {
  const { pop, layout, button } = await start()
  const base = await layout()
  await button('换成 DeepSeek Harness').click()
  await pop.getByLabel('切换思考等级').selectOption('high')
  await pop.getByLabel('切换模型').selectOption('other-vendor/other-model')
  await expect(pop).toContainText('会收到记忆、共享进展和交接原话。长对话用本机简版。')
  await expect(pop).toContainText('由模型自动决定', BRAIN_UP)
  await expect(button('切换到 DeepSeek')).toBeEnabled(BRAIN_UP)
  expect(await layout()).toEqual(base)
})

test('连接迟迟不回，取消立即释放员工且不提交', async () => {
  const { page, button, pop, input } = await start({ FAKE_DSH_NEW_DELAY: '8000' })
  await button('换成 DeepSeek Harness').click()
  await button('切换到 DeepSeek').click()
  await expect(button('正在连接…')).toBeDisabled()
  await button('取消').click()
  await expect(pop).toBeHidden({ timeout: 1500 })
  const rt = await page.evaluate(() => window.crewdeck.runtime('演练员工'))
  expect(rt).toMatchObject({ 状态: '空闲', 现在: 'codex' })
  await expect(input).toHaveValue('这是一段草稿')
  await expect(page.locator('.handoff-card')).toHaveCount(0)
})

test('员工存过的官方模型下架后必须重选，不清空设置，兼容等级能带过去', async () => {
  const { button, pop } = await start()
  const file = path.join(app.root, '员工', '演练员工', '大脑设置.json')
  const original = JSON.stringify({ dsh: { 模型: 'deepseek-gone', 思考: 'high' } })
  fs.writeFileSync(file, original)
  await button('换成 DeepSeek Harness').click()
  await expect(pop).toContainText('已更新模型列表', BRAIN_UP)
  await expect(pop).toContainText('请重选')
  await expect(pop.getByLabel('切换模型')).toHaveValue('')
  await expect(button('切换到 DeepSeek')).toBeDisabled()
  await pop.getByLabel('切换模型').selectOption('deepseek-flash')
  await expect(pop.getByLabel('切换思考等级')).toHaveValue('high')
  await button('取消').click()
  expect(fs.readFileSync(file, 'utf8')).toBe(original)
})
