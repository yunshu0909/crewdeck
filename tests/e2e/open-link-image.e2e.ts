import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, launch, seedEmployee, tmp, type Launched } from './helpers'

// #80：员工话里给的本机图片链接，点了直接用系统默认程序打开看图，不再只在访达里定位。
// 本机网页、其他本机文件照旧；测试模式只把要打开的路径和种类记进 CREWDECK_OPEN_LOG，不真开系统程序。

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000008000000080806000000c40fbe8b0000001249444154789c63b8e829ff1f1f6618190a00314f8e01917720690000000049454e44ae426082', 'hex')

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

test('D1 点员工话里的本机图片链接：交给系统默认程序打开这张图；pdf 照旧在访达里定位；网页照旧；不存在的链接不理', async () => {
  const root = tmp('root')
  const state = tmp('state')
  const files = tmp('files')
  const png = path.join(files, '验收截图.png')
  const pdf = path.join(files, '报告.pdf')
  const web = 'https://example.test/pr'
  fs.writeFileSync(png, PNG)
  fs.writeFileSync(pdf, '# 不是真的 pdf，只验打开方式')
  seedEmployee(root, '甲', config({ 名字: '甲员工' }), '我是甲员工。', [
    { 序号: 1, 时间: new Date().toISOString(), 类: '员工', 内容: `图在这里：[验收截图](<${png}>)` },
    { 序号: 2, 时间: new Date().toISOString(), 类: '员工', 内容: `报告：[报告](<${pdf}>) [网页](${web}) [不存在的图](</nope/丢图.png>)` }
  ])
  acceptGuard({ root, state }, '甲')
  const openLog = path.join(tmp('log'), 'opened.jsonl')
  L = await launch({ root, state, env: { CREWDECK_OPEN_LOG: openLog } })
  const { page, app } = L
  const pageErrors: string[] = []
  page.on('pageerror', (e) => pageErrors.push(String(e)))
  await page.locator('.row[data-emp="甲"]').click()

  const say = page.locator('.say.md').filter({ hasText: '图在这里' })
  await say.getByRole('link', { name: '验收截图' }).click()
  // 图片：种类记成「图片」，交给系统默认程序打开（预览），不再只记「本机」去访达定位
  await expect.poll(() => read(openLog)).toEqual([{ 种类: '图片', 目标: png }])

  const say2 = page.locator('.say.md').filter({ hasText: '报告：' })
  await say2.getByRole('link', { name: '报告' }).click()
  await say2.getByRole('link', { name: '网页' }).click()
  await say2.getByRole('link', { name: '不存在的图' }).click()
  await expect.poll(() => read(openLog)).toEqual([
    { 种类: '图片', 目标: png },
    { 种类: '本机', 目标: pdf },
    { 种类: '网页', 目标: web }
  ])
  await page.waitForTimeout(400)
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1) // 没另开查看窗口
  expect(pageErrors).toEqual([])
})

function read(file: string): unknown[] {
  return fs.existsSync(file)
    ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as unknown)
    : []
}