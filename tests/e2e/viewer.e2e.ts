import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { launch, tmp, type Launched } from './helpers'

// 0.5 第一件：在 Crewdeck 窗口里看验收页

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

test('W16 点员工话里的本机验收页：在 Crewdeck 的查看窗口里打开，标题写这一版的指纹；对话里记一笔；里面的网页链接交给浏览器、窗口不跳走', async () => {
  const fakeDir = tmp('fake')
  const openLog = path.join(fakeDir, 'opened.jsonl')
  const page = path.join(fakeDir, '验收 页.html')
  const secret = path.join(tmp('elsewhere'), '别处.txt')
  fs.writeFileSync(secret, '别处的东西')
  fs.writeFileSync(path.join(fakeDir, '处理.md'), '# 处理')
  fs.writeFileSync(
    page,
    `<!doctype html><meta charset="utf-8"><title>页内标题</title><h1>这是验收页</h1><a id="out" href="https://example.test/pr">PR</a> <a id="local" href="${path.join(fakeDir, '处理.md')}">处理</a>` +
      `<iframe id="peek" src="file://${secret}"></iframe><script>window.open('https://example.test/auto'); document.title='脚本跑了'</script>`
  )
  L = await launch({ fakeDir, env: { CREWDECK_OPEN_LOG: openLog } })
  const { app, page: win } = L
  await win.getByRole('button', { name: '建演练员工' }).click()
  await win.getByLabel('输入框').fill(`[看验收页](<${page}>)`)
  await win.getByLabel('输入框').press('Enter')
  const [viewer] = await Promise.all([app.waitForEvent('window'), win.locator('.say').last().getByRole('link', { name: '看验收页' }).click()])
  await viewer.waitForLoadState()
  await expect(viewer.locator('h1')).toHaveText('这是验收页')
  const title = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.getTitle()))
  expect(title.some((t) => /验收 页\.html · 这一版 [0-9a-f]{8}/.test(t))).toBe(true)
  await expect(win.getByText(/你打开了 .*验收 页\.html（这一版指纹 [0-9a-f]{8}）/)).toBeVisible()
  // 脚本不跑（没自己开浏览器、没改标题）；别处的文件读不到
  const peek = viewer.frameLocator('#peek').locator('body')
  await expect(peek).not.toContainText('别处的东西')
  expect(fs.existsSync(openLog) ? fs.readFileSync(openLog, 'utf8') : '').not.toContain('example.test/auto')
  // 重出一版、再点：标题和记录换成新的指纹，还是同一个窗口
  const titles = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.getTitle()))
  const before = (await titles()).find((t) => t.includes('这一版'))!
  fs.appendFileSync(page, '<p>第二版</p>')
  const chatLink = () => win.locator('.say').last().getByRole('link', { name: '看验收页' })
  await chatLink().click()
  await expect.poll(async () => (await titles()).find((t) => t.includes('这一版'))).not.toBe(before)
  await expect(win.getByText(/你打开了 .*验收 页\.html（这一版指纹/)).toHaveCount(2)
  expect(app.windows().length).toBe(2)
  // 页面里的本机文件链接：在访达里定位（被拦下的跳转会让测试工具一直等，点完从对话里再开一次让它重新加载）
  await viewer.locator('#local').click({ noWaitAfter: true })
  await expect.poll(() => fs.readFileSync(openLog, 'utf8')).toContain('处理.md')
  await chatLink().click()
  await viewer.waitForLoadState()
  // 页面里的网页链接交给浏览器，窗口不跳走
  await viewer.locator('#out').click({ noWaitAfter: true })
  await expect.poll(() => fs.readFileSync(openLog, 'utf8')).toContain('"目标":"https://example.test/pr"')
  expect(viewer.url()).not.toMatch(/^https?:/)
})

test('W17 依次点开 A、B、A：最后一条记录是 A；页面自己跳去网页（自动刷新）不交给浏览器', async () => {
  const fakeDir = tmp('fake')
  const openLog = path.join(fakeDir, 'opened.jsonl')
  const a = path.join(fakeDir, 'A.html')
  const b = path.join(fakeDir, 'B.html')
  fs.writeFileSync(a, '<!doctype html><meta charset="utf-8"><h1>A</h1>')
  fs.writeFileSync(b, '<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=https://example.test/auto"><h1>B</h1>')
  L = await launch({ fakeDir, env: { CREWDECK_OPEN_LOG: openLog } })
  const { app, page: win } = L
  await win.getByRole('button', { name: '建演练员工' }).click()
  await win.getByLabel('输入框').fill(`[看A](<${a}>) [看B](<${b}>)`)
  await win.getByLabel('输入框').press('Enter')
  const say = win.locator('.say').last()
  await say.getByRole('link', { name: '看A' }).click()
  await expect(win.getByText(/你打开了 .*A\.html/)).toHaveCount(1)
  await say.getByRole('link', { name: '看B' }).click()
  await expect(win.getByText(/你打开了 .*B\.html/)).toHaveCount(1)
  await say.getByRole('link', { name: '看A' }).click()
  await expect(win.getByText(/你打开了 .*A\.html/)).toHaveCount(2)
  const marks = await win.locator('.marker').allTextContents()
  expect(marks.filter((m) => m.includes('你打开了')).at(-1)).toContain('A.html')
  await new Promise((r) => setTimeout(r, 1500))
  expect(fs.readFileSync(openLog, 'utf8')).not.toContain('example.test/auto')
  void app
})


test('W18 带大截图的验收页（几 MB）照样打开；重出后在查看窗口里重新载入，看到的和标题都是新版', async () => {
  const fakeDir = tmp('fake')
  const page = path.join(fakeDir, '大页.html')
  const img = Buffer.alloc(3_000_000, 7).toString('base64')
  fs.writeFileSync(page, `<!doctype html><meta charset="utf-8"><h1 id="v">第一版</h1><img src="data:image/png;base64,${img}">`)
  L = await launch({ fakeDir })
  const { app, page: win } = L
  await win.getByRole('button', { name: '建演练员工' }).click()
  await win.getByLabel('输入框').fill(`[看大页](<${page}>)`)
  await win.getByLabel('输入框').press('Enter')
  await win.locator('.say').last().getByRole('link', { name: '看大页' }).click()
  await expect.poll(() => app.windows().length).toBe(2)
  const viewer = app.windows().find((w) => w !== win)!
  await expect(viewer.locator('#v')).toHaveText('第一版')
  const titles = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.getTitle()))
  await expect.poll(async () => (await titles()).join('|')).toMatch(/大页\.html · 这一版 [0-9a-f]{8}/)
  const before = (await titles()).find((t) => t.includes('这一版'))!
  fs.writeFileSync(page, `<!doctype html><meta charset="utf-8"><h1 id="v">第二版</h1>`)
  await viewer.reload()
  await expect(viewer.locator('#v')).toHaveText('第二版')
  await expect.poll(async () => (await titles()).find((t) => t.includes('这一版'))).not.toBe(before)
  await expect(win.getByText(/你打开了 .*大页\.html/)).toHaveCount(2)
})

test('W19 员工把验收页写成行内代码里的路径、或者单独一行路径：都能点开查看窗口；表格排成表格', async () => {
  const fakeDir = tmp('fake')
  const openLog = path.join(fakeDir, 'opened.jsonl')
  const page = path.join(fakeDir, '验收页.html')
  fs.writeFileSync(page, '<!doctype html><meta charset="utf-8"><h1>验收</h1>')
  L = await launch({ fakeDir, env: { CREWDECK_OPEN_LOG: openLog } })
  const { app, page: win } = L
  await win.getByRole('button', { name: '建演练员工' }).click()
  await win.getByLabel('输入框').fill(`**验收页：** \`${page}\`\n\n| 情况 | 改前 | 改后 |\n|---|---|---|\n| 甲 | 1 | 2 |`)
  await win.getByLabel('输入框').press('Enter')
  const say = win.locator('.say').last()
  await expect(say.locator('table td')).toHaveCount(3)
  await say.getByRole('link', { name: page }).click()
  await expect.poll(() => app.windows().length).toBe(2)
  await expect.poll(() => (fs.existsSync(openLog) ? fs.readFileSync(openLog, 'utf8') : '')).toContain('"种类":"查看"')
})
