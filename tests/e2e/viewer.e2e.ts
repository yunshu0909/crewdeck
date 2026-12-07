import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { launch, tmp, type Launched } from './helpers'

// 0.5 第一件：员工话里的本机网页交给系统默认程序，在 Crewdeck 里不再开查看窗口

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

const opened = (openLog: string) => (fs.existsSync(openLog) ? fs.readFileSync(openLog, 'utf8') : '')

test('W16 点员工话里的本机验收页：交给系统默认程序（测试只记路径不开窗口）；对话里记一笔这一版的指纹；网上的链接照旧给浏览器', async () => {
  const fakeDir = tmp('fake')
  const openLog = path.join(fakeDir, 'opened.jsonl')
  const page = path.join(fakeDir, '验收 页.html')
  fs.writeFileSync(page, '<!doctype html><meta charset="utf-8"><title>页内标题</title><h1>这是验收页</h1><a id="out" href="https://example.test/pr">PR</a>')
  const web = 'https://example.test/pr'
  L = await launch({ fakeDir, env: { CREWDECK_OPEN_LOG: openLog } })
  const { app, page: win } = L
  await win.getByRole('button', { name: '建演练员工' }).click()
  await win.getByLabel('输入框').fill(`[看验收页](<${page}>) [网页](${web})`)
  await win.getByLabel('输入框').press('Enter')
  const say = win.locator('.say').last()
  await say.getByRole('link', { name: '看验收页' }).click()
  // 交给系统默认程序：测试模式只把要打开的路径记进记录，不开查看窗口
  await expect.poll(() => opened(openLog)).toContain(page)
  await expect(win.getByText(/你打开了 .*验收 页\.html（这一版指纹 [0-9a-f]{8}/)).toBeVisible()
  await win.waitForTimeout(400)
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
  // 重出一版、再点：对话里记新的指纹
  fs.appendFileSync(page, '<p>第二版</p>')
  await say.getByRole('link', { name: '看验收页' }).click()
  await expect(win.getByText(/你打开了 .*验收 页\.html（这一版指纹/)).toHaveCount(2)
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
  // 网上的链接照旧交给浏览器
  await say.getByRole('link', { name: '网页' }).click()
  await expect.poll(() => opened(openLog)).toContain(`"目标":"${web}"`)
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
})

test('W17 同一份同一版点两次只记一笔；改了内容再点记新指纹；全程不开查看窗口', async () => {
  const fakeDir = tmp('fake')
  const openLog = path.join(fakeDir, 'opened.jsonl')
  const a = path.join(fakeDir, 'A.html')
  const b = path.join(fakeDir, 'B.html')
  fs.writeFileSync(a, '<!doctype html><meta charset="utf-8"><h1>A</h1>')
  fs.writeFileSync(b, '<!doctype html><meta charset="utf-8"><h1>B</h1>')
  L = await launch({ fakeDir, env: { CREWDECK_OPEN_LOG: openLog } })
  const { app, page: win } = L
  await win.getByRole('button', { name: '建演练员工' }).click()
  await win.getByLabel('输入框').fill(`[看A](<${a}>) [看B](<${b}>)`)
  await win.getByLabel('输入框').press('Enter')
  const say = win.locator('.say').last()
  const openedLines = () => (fs.existsSync(openLog) ? fs.readFileSync(openLog, 'utf8').split('\n').filter(Boolean).length : 0)
  await say.getByRole('link', { name: '看A' }).click()
  await expect(win.getByText(/你打开了 .*A\.html/)).toHaveCount(1)
  // 再点同一份、内容没变：照常打开，但对话里同一版只记一次
  await say.getByRole('link', { name: '看A' }).click()
  await expect.poll(openedLines).toBe(2)
  await win.waitForTimeout(300)
  await expect(win.getByText(/你打开了 .*A\.html/)).toHaveCount(1)
  // 改了内容再点：记新的指纹
  fs.appendFileSync(a, '<p>第二版</p>')
  await say.getByRole('link', { name: '看A' }).click()
  await expect.poll(openedLines).toBe(3)
  await expect(win.getByText(/你打开了 .*A\.html/)).toHaveCount(2)
  // 恢复到看过的旧版：不重复记那一版
  fs.writeFileSync(a, '<!doctype html><meta charset="utf-8"><h1>A</h1>')
  await say.getByRole('link', { name: '看A' }).click()
  await expect.poll(openedLines).toBe(4)
  await win.waitForTimeout(300)
  await expect(win.getByText(/你打开了 .*A\.html/)).toHaveCount(2)
  // 换一份文件照旧记一笔
  await say.getByRole('link', { name: '看B' }).click()
  await expect(win.getByText(/你打开了 .*B\.html/)).toHaveCount(1)
  const marks = await win.locator('.marker').allTextContents()
  expect(marks.filter((m) => m.includes('你打开了')).at(-1)).toContain('B.html')
  expect(opened(openLog)).toContain(a)
  expect(opened(openLog)).toContain(b)
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
})

test('W18 带大截图的验收页（几 MB）照样交给系统默认程序：只记路径，不开窗口', async () => {
  const fakeDir = tmp('fake')
  const openLog = path.join(fakeDir, 'opened.jsonl')
  const page = path.join(fakeDir, '大页.html')
  const img = Buffer.alloc(3_000_000, 7).toString('base64')
  fs.writeFileSync(page, `<!doctype html><meta charset="utf-8"><h1>大页</h1><img src="data:image/png;base64,${img}">`)
  L = await launch({ fakeDir, env: { CREWDECK_OPEN_LOG: openLog } })
  const { app, page: win } = L
  await win.getByRole('button', { name: '建演练员工' }).click()
  await win.getByLabel('输入框').fill(`[看大页](<${page}>)`)
  await win.getByLabel('输入框').press('Enter')
  await win.locator('.say').last().getByRole('link', { name: '看大页' }).click()
  await expect.poll(() => opened(openLog)).toContain(page)
  await expect(win.getByText(/你打开了 .*大页\.html（这一版指纹 [0-9a-f]{8}/)).toBeVisible()
  await win.waitForTimeout(400)
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
})

test('W19 员工把验收页写成行内代码里的路径：点开照旧交给系统默认程序；表格排成表格', async () => {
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
  await expect.poll(() => opened(openLog)).toContain(page)
  await win.waitForTimeout(400)
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
})
