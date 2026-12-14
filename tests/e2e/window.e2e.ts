import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, launch, logLines, PRELOAD, REPO, seedEmployee, tmp, type Launched } from './helpers'

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close()
  L = undefined
})

const EVIL = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script>'

test('E1 空根目录：还没有员工，建演练员工后侧栏出现、档案是模板的我是谁', async () => {
  L = await launch()
  const { page, app } = L
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isVisible())).toBe(false)
  await expect(page.getByText('还没有员工')).toBeVisible()
  await page.getByRole('button', { name: '建演练员工' }).click()
  await expect(page.locator('.emp[data-emp="演练员工"]')).toBeVisible()
  await expect(page.locator('.pill')).toHaveText('演练员工')
  await page.locator('.pill').click()
  await expect(page.locator('.panel .whoami')).toContainText('我是演练员工')
  expect(fs.existsSync(path.join(L.root, '演练项目', 'check.sh'))).toBe(true)
})

test('E2 对话、我是谁、名字、头衔里的网页代码都当文字显示，不运行', async () => {
  const root = (await import('./helpers')).tmp('root')
  const state = (await import('./helpers')).tmp('state')
  // 名字最多 40 字，留两段完整标签，避免截断后即使用网页方式渲染也碰不到问题。
  const name = '<img src=x><script>__pwned=3</script>'
  seedEmployee(root, '演练员工', config({ 名字: name, 头衔: EVIL }), `我是谁\n${EVIL}`, [
    { 序号: 1, 时间: '2026-11-27T15:00:00Z', 类: '你', 内容: '第一句' },
    { 序号: 2, 时间: '2026-11-27T15:00:05Z', 类: '员工', 内容: EVIL },
    { 序号: 3, 时间: '2026-11-27T15:00:09Z', 类: '你', 内容: '第三句' },
    { 序号: 4, 时间: '2026-11-27T15:00:10Z', 类: '以后才有的类', 内容: { 说明: '看不懂' } }
  ])
  acceptGuard({ root, state }, '演练员工')
  L = await launch({ root, state })
  const { page } = L
  await expect(page.locator('.me').first()).toHaveText('第一句')
  await expect(page.locator('.say').last()).toHaveText(EVIL)
  await expect(page.locator('.me').nth(1)).toHaveText('第三句')
  await expect(page.getByText('这一条记录这版不认识')).toBeVisible()
  await expect(page.locator('.pill')).toContainText(name)
  await page.locator('.pill').click()
  await expect(page.locator('.panel .nm')).toHaveText(name)
  await expect(page.locator('.panel .ti')).toHaveText(EVIL)
  await expect(page.locator('.panel .whoami')).toContainText(EVIL)
  await expect(page.getByRole('button', { name: '大脑', exact: true }).getByAltText('Codex').first()).toBeVisible()
  // 只查来自上述文字的图片、事件和脚本，即使浏览器拦住了执行也不能生成元素。
  await expect(page.locator('img[src="x"], [onerror*="__pwned"]')).toHaveCount(0)
  expect(await page.evaluate(() => Array.from(document.scripts).some(s => s.textContent?.includes('__pwned')))).toBe(false)
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined()
})

test('E3 打字回车存下；中文选字回车不发；空白不发；钥匙显示的是打码后的', async () => {
  L = await launch()
  const { page, root } = L
  await page.getByRole('button', { name: '建演练员工' }).click()
  const box = page.getByLabel('输入框')
  const dir = path.join(root, '员工', '演练员工')
  await box.fill('你好，演练员工')
  await box.press('Enter')
  await expect(page.locator('.me').last()).toHaveText('你好，演练员工')
  await expect(page.locator('.say').last()).toHaveText('收到：你好，演练员工')
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
  expect(JSON.parse(logLines(dir)[0]!).内容).toBe('你好，演练员工')
  const before = logLines(dir).length

  await box.fill('还在选字')
  await box.evaluate((el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true })))
  await page.waitForTimeout(300)
  await expect(box).toHaveValue('还在选字')
  expect(logLines(dir)).toHaveLength(before)

  await box.fill('   \n  ')
  await box.press('Enter')
  await page.waitForTimeout(300)
  expect(logLines(dir)).toHaveLength(before)

  await box.fill('钥匙 ghp_abcdefghijklmnopqrstuvwxyz0123456789 记一下')
  await box.press('Enter')
  await expect(page.locator('.me').last()).toHaveText('钥匙 ［已打码］ 记一下')
  await expect(page.locator('.say').last()).toHaveText('收到：钥匙 ［已打码］ 记一下')
  expect(logLines(dir).join('\n')).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789')
})

test('E4 只有你能改的文件被改过：横条、前后对照、用新的；不可用时发消息被主进程拒绝', async () => {
  L = await launch()
  const { page, root } = L
  await page.getByRole('button', { name: '建演练员工' }).click()
  const dir = path.join(root, '员工', '演练员工')
  fs.writeFileSync(path.join(dir, '我是谁.md'), '被别处改过的我是谁')
  await L.app.close()

  L = await launch({ root, state: L.state })
  const p2 = L.page
  await expect(p2.getByText('它的设定在 Crewdeck 以外被改了（我是谁.md）')).toBeVisible()
  await expect(p2.getByLabel('输入框')).toBeDisabled()
  const before = logLines(dir).length
  const r1 = await p2.evaluate(() => window.crewdeck.send('演练员工', '绕过界面').then(() => 'ok', (e: Error) => e.message))
  expect(r1).toMatch(/改过/)
  expect(logLines(dir).length).toBe(before)

  await p2.getByRole('button', { name: '看改了什么' }).click()
  await expect(p2.locator('[aria-label="设定"] pre').first()).toContainText('我是演练员工')
  await expect(p2.locator('[aria-label="设定"] pre').nth(1)).toHaveText('被别处改过的我是谁')
  await p2.getByRole('button', { name: '用新的' }).click()
  await expect(p2.locator('[aria-label="设定"]')).toHaveCount(0)
  await expect(p2.getByLabel('输入框')).toBeEnabled()

  fs.writeFileSync(path.join(dir, '员工.json'), '{ 坏了')
  const r2 = await p2.evaluate(() => window.crewdeck.send('演练员工', '格式坏了还发').then(() => 'ok', (e: Error) => e.message))
  expect(r2).toMatch(/设置有问题/)
  expect(logLines(dir).length).toBe(before)
})

test('E4b 新来的员工没过目时发消息被拒', async () => {
  const root = (await import('./helpers')).tmp('root')
  seedEmployee(root, '搬来的', config({ 名字: '搬来的员工' }), '我是从别处搬来的')
  L = await launch({ root })
  const { page } = L
  await expect(page.getByText('这是新来的员工，先看一眼它的设定')).toBeVisible()
  const r = await page.evaluate(() => window.crewdeck.send('搬来的', 'hi').then(() => 'ok', (e: Error) => e.message))
  expect(r).toMatch(/还没看过/)
  await page.getByRole('button', { name: '看一眼', exact: true }).click()
  await page.getByRole('button', { name: '用这些' }).click()
  await expect(page.getByLabel('输入框')).toBeEnabled()
})

test('E5 页面里调不到 Node；别的页面带同一个预载脚本来调，主进程不理', async () => {
  L = await launch()
  const { page, app, root } = L
  await page.getByRole('button', { name: '建演练员工' }).click()
  expect(await page.evaluate(() => typeof (window as unknown as { require?: unknown }).require)).toBe('undefined')
  expect(await page.evaluate(() => typeof (window as unknown as { process?: unknown }).process)).toBe('undefined')
  const dir = path.join(root, '员工', '演练员工')
  const before = logLines(dir).length
  const otherUrls = ['data:text/html,<p>别的页面</p>', `file://${path.join(root, '演练项目', 'README.md')}`]
  for (const url of otherUrls) {
    const result = await app.evaluate(async ({ BrowserWindow }, { url, preload }) => {
      const w = new BrowserWindow({ show: false, webPreferences: { preload, sandbox: true, contextIsolation: true } })
      await w.loadURL(url)
      const r = await w.webContents.executeJavaScript(
        `window.crewdeck ? window.crewdeck.send('演练员工','别的页面冒充').then(()=> 'ok', e => 'rejected:' + e.message) : 'no-api'`
      )
      w.destroy()
      return r
    }, { url, preload: PRELOAD })
    expect(result, url).toMatch(/^rejected:/)
  }
  expect(logLines(dir).length).toBe(before)
  expect(L.logs.join('')).toContain('丢弃一条不是 Crewdeck 窗口发来的消息')
})

test('E6 浅色、深色各截一张图', async () => {
  for (const theme of ['light', 'dark'] as const) {
    const root = (await import('./helpers')).tmp('root')
    const state = (await import('./helpers')).tmp('state')
    const run = await launch({ root, state, theme })
    // Playwright 默认按浅色模拟页面，要显式按主题模拟
    await run.page.emulateMedia({ colorScheme: theme })
    await run.page.getByRole('button', { name: '建演练员工' }).click()
    const box = run.page.getByLabel('输入框')
    await box.fill('把 todo.txt 里加一条「补船帆」')
    await box.press('Enter')
    await run.page.locator('.pill').click()
    await run.page.waitForTimeout(300)
    const out = process.env.CREWDECK_SHOTS ?? path.join(process.cwd(), 'test-results', '截图')
    fs.mkdirSync(out, { recursive: true })
    await run.page.screenshot({ path: path.join(out, `窗口-${theme === 'light' ? '浅色' : '深色'}.png`) })
    await run.app.close()
  }
})

test('R10 开着时设置被改：发不出去后马上出过目入口、草稿还在；切员工草稿留着；第一次过目看得到方法正文', async () => {
  const root = (await import('./helpers')).tmp('root')
  const state = (await import('./helpers')).tmp('state')
  const a = seedEmployee(root, '甲', config({ 名字: '甲员工' }), '我是甲')
  seedEmployee(root, '乙', config({ 名字: '乙员工' }), '我是乙')
  fs.mkdirSync(path.join(root, '员工', '乙', '方法'))
  fs.writeFileSync(path.join(root, '员工', '乙', '方法', '步骤.md'), '乙的做事步骤正文')
  acceptGuard({ root, state }, '甲')
  L = await launch({ root, state })
  const { page } = L
  await page.locator('.emp[data-emp="甲"]').click()
  const box = page.getByLabel('输入框')
  await box.fill('写到一半的草稿')
  await page.locator('.emp[data-emp="乙"]').click()
  await expect(page.getByText('这是新来的员工，先看一眼它的设定')).toBeVisible()
  await page.getByRole('button', { name: '看一眼', exact: true }).click()
  await expect(page.locator('[aria-label="设定"]')).toContainText('乙的做事步骤正文')
  await expect(page.locator('[aria-label="设定"]')).toContainText('"主脑": "codex"')
  await page.locator('.emp[data-emp="甲"]').click()
  await expect(box).toHaveValue('写到一半的草稿')

  fs.writeFileSync(path.join(a, '我是谁.md'), '开着的时候被改了')
  await box.press('Enter')
  await expect(page.getByText('它的设定在 Crewdeck 以外被改了（我是谁.md）')).toBeVisible()
  await expect(box).toHaveValue('写到一半的草稿')
  expect(logLines(a)).toHaveLength(0)
})

test('R11 窄窗口能打开档案；输入框随内容长高，最多八行', async () => {
  L = await launch()
  const { page, app } = L
  await page.getByRole('button', { name: '建演练员工' }).click()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(900, 640))
  await page.waitForTimeout(200)
  await page.locator('.pill').click()
  await expect(page.locator('.panel')).toBeVisible()
  await page.getByRole('button', { name: '关上资料' }).click()
  await expect(page.locator('.panel')).toHaveCount(0)
  const box = page.getByLabel('输入框')
  await box.fill('一行')
  const h1 = await box.evaluate((el) => el.getBoundingClientRect().height)
  await box.fill('一\n二\n三\n四')
  const h4 = await box.evaluate((el) => el.getBoundingClientRect().height)
  await box.fill(Array.from({ length: 20 }, (_, i) => String(i)).join('\n'))
  const h20 = await box.evaluate((el) => el.getBoundingClientRect().height)
  expect(h4).toBeGreaterThan(h1 * 2.5)
  expect(h20).toBeLessThanOrEqual(14 * 1.55 * 8 + 1)
})

test('R15 改了又改回来：点一下员工状态就跟着恢复；看完过目又被改，点「用这些」不算数', async () => {
  const root = (await import('./helpers')).tmp('root')
  const state = (await import('./helpers')).tmp('state')
  const a = seedEmployee(root, '甲', config({ 名字: '甲员工' }), '原样的我是谁')
  seedEmployee(root, '乙', config({ 名字: '乙员工' }), '我是乙')
  acceptGuard({ root, state }, '甲')
  L = await launch({ root, state })
  const { page } = L
  await page.locator('.emp[data-emp="甲"]').click()
  fs.writeFileSync(path.join(a, '我是谁.md'), '临时改一下')
  await page.locator('.emp[data-emp="甲"]').click()
  await expect(page.getByText('它的设定在 Crewdeck 以外被改了（我是谁.md）')).toBeVisible()
  fs.writeFileSync(path.join(a, '我是谁.md'), '原样的我是谁')
  await page.locator('.emp[data-emp="甲"]').click()
  await expect(page.locator('[aria-label="设定"]')).toHaveCount(0)
  await expect(page.getByLabel('输入框')).toBeEnabled()

  await page.locator('.emp[data-emp="乙"]').click()
  await page.getByRole('button', { name: '看一眼', exact: true }).click()
  await expect(page.locator('[aria-label="设定"]')).toContainText('我是乙')
  fs.writeFileSync(path.join(root, '员工', '乙', '我是谁.md'), '看完之后偷偷改的')
  await page.getByRole('button', { name: '用这些' }).click()
  await expect(page.getByText(/又被改过了/)).toBeVisible()
  await expect(page.getByLabel('输入框')).toBeDisabled()
})

test('Z5 第一次打开就有总管、排在最前、不用过目就能说话；档案里改名', async () => {
  L = await launch({ env: { CREWDECK_CHIEF: '1' } })
  const { page } = L
  await expect(page.locator('.emp').first()).toContainText('总管')
  await page.locator('.emp').first().click()
  await expect(page.getByText('先看一眼')).toHaveCount(0)
  await page.getByLabel('输入框').fill('你好')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say').last()).toHaveText('收到：你好')
  await page.locator('.pill').click()
  await page.getByRole('button', { name: '改名' }).click()
  await page.getByLabel('新名字').fill('小管家')
  await page.getByRole('button', { name: '保存名字' }).click()
  await expect(page.locator('.emp').first()).toContainText('小管家')
  await expect(page.getByText('先看一眼')).toHaveCount(0)
  // 0.8：侧栏底下不再有「+ 演练员工」（要员工跟总管说）
  await expect(page.getByRole('button', { name: '+ 演练员工' })).toHaveCount(0)
})

test('H4 总管对话里出它起草的员工的卡；「看一眼」看得到它管什么和问题；点「入职」后进名册、能说话', async () => {
  const root = tmp('root')
  const dir = path.join(root, '总管的桌面', '草稿', '笔记员')
  fs.cpSync(path.join(REPO, 'templates', '空白员工'), dir, { recursive: true })
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, '员工.json'), 'utf8'))
  fs.writeFileSync(path.join(dir, '员工.json'), JSON.stringify({ ...cfg, 名字: '笔记员', 头衔: '每周整理笔记', 主脑: 'codex', 工作目录: '{根}/笔记员的桌面' }))
  fs.writeFileSync(path.join(dir, '我是谁.md'), '我是笔记员，每周帮老板整理笔记。往外发东西先问老板。')
  L = await launch({ root, env: { CREWDECK_CHIEF: '1' } })
  const { page } = L
  await page.locator('.chief').click()
  const drafts = page.locator('.draft-card')
  await expect(drafts).toContainText('笔记员')
  await drafts.getByRole('button', { name: '看一眼' }).click()
  const view = page.getByRole('dialog', { name: '看一眼' })
  await expect(view).toContainText('每周帮老板整理笔记')
  await expect(view).toContainText('{根}/笔记员的桌面')
  await expect(view).toContainText('没查出问题')
  await view.getByRole('button', { name: '入职' }).click()
  await expect(page.locator('.emp[data-emp="笔记员"]')).toBeVisible()
  await expect(drafts).toContainText('已入职')
  await page.locator('.emp[data-emp="笔记员"]').click()
  await expect(page.getByText('先看一眼')).toHaveCount(0)
  await page.getByLabel('输入框').fill('你管什么')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say').last()).toHaveText('收到：你管什么')
})

test('H8 你正看着草稿时总管又改了：页面不悄悄换、提示看新的、入职先灰掉；看新的以后能入职', async () => {
  const root = tmp('root')
  const dir = path.join(root, '总管的桌面', '草稿', '笔记员')
  fs.cpSync(path.join(REPO, 'templates', '空白员工'), dir, { recursive: true })
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, '员工.json'), 'utf8'))
  fs.writeFileSync(path.join(dir, '员工.json'), JSON.stringify({ ...cfg, 名字: '笔记员', 主脑: 'codex', 工作目录: '{根}/笔记员的桌面' }))
  fs.writeFileSync(path.join(dir, '我是谁.md'), '第一版说明')
  L = await launch({ root, env: { CREWDECK_CHIEF: '1' } })
  const { page } = L
  await page.locator('.chief').click()
  await page.locator('.draft-card').getByRole('button', { name: '看一眼' }).click()
  const view = page.getByRole('dialog', { name: '看一眼' })
  await expect(view).toContainText('第一版说明')
  fs.writeFileSync(path.join(dir, '我是谁.md'), '第二版说明')
  await expect(view).toContainText('总管又改了它', { timeout: 10000 })
  await expect(view).toContainText('第一版说明')
  await expect(view.getByRole('button', { name: '入职' })).toBeDisabled()
  await view.getByRole('button', { name: '看新的' }).click()
  await expect(view).toContainText('第二版说明')
  await view.getByRole('button', { name: '入职' }).click()
  await expect(page.locator('.emp[data-emp="笔记员"]')).toBeVisible()
})

test('H11 草稿没过检查不出卡；在外面修好了工作目录（0.9.18 #57），下一次轮询卡才出来、能入职', async () => {
  const root = tmp('root')
  const work = path.join(tmp('work'), '笔记')
  const dir = path.join(root, '总管的桌面', '草稿', '笔记员')
  fs.cpSync(path.join(REPO, 'templates', '空白员工'), dir, { recursive: true })
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, '员工.json'), 'utf8'))
  fs.writeFileSync(path.join(dir, '员工.json'), JSON.stringify({ ...cfg, 名字: '笔记员', 主脑: 'codex', 工作目录: work }))
  fs.writeFileSync(path.join(dir, '我是谁.md'), '我是笔记员，每周帮老板整理笔记。')
  L = await launch({ root, env: { CREWDECK_CHIEF: '1' } })
  const { page } = L
  await page.locator('.chief').click()
  await page.waitForTimeout(1200)
  await expect(page.locator('.draft-card')).toHaveCount(0) // 检查没过：不先出点不了的灰卡
  fs.mkdirSync(work, { recursive: true })
  const card = page.locator('.draft-card')
  await expect(card).toContainText('笔记员', { timeout: 10000 })
  await card.getByRole('button', { name: '入职' }).click()
  await expect(page.locator('.emp[data-emp="笔记员"]')).toBeVisible()
})
