import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, launch, seedEmployee, tmp, type Launched } from './helpers'

// #51：对话里「你」发给员工的图片，点缩略图用系统默认程序打开原图；原图没了或同路径被换成别的文件，
// 回「原文件已找不到」、页面不报错。窗口不显示，测试模式只把要打开的路径记进 CREWDECK_OPEN_LOG，不真打开系统看图程序。

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000008000000080806000000c40fbe8b0000001249444154789c63b8e829ff1f1f6618190a00314f8e01917720690000000049454e44ae426082', 'hex')

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

test('D1 点「你」那条的图片缩略图：打开的是记录里那张原图；鼠标是手型；原图删掉、换路径或换成别的文件再点都不出错；文件附件不触发', async () => {
  const root = tmp('root')
  const state = tmp('state')
  const imageA = path.join(tmp('image'), '截图.png')
  const imageB = path.join(tmp('image'), '另一张.png')
  fs.writeFileSync(imageA, PNG)
  fs.writeFileSync(imageB, PNG)
  const note = path.join(tmp('note'), '说明.txt')
  fs.writeFileSync(note, '里面写着蓝鲸')
  const dir = seedEmployee(root, '甲', config({ 名字: '甲员工' }), '我是甲员工。', [
    {
      序号: 1,
      时间: new Date().toISOString(),
      类: '你',
      内容: '看第一张',
      附件: [
        { 名字: '截图.png', 路径: imageA, 种类: '图片' },
        { 名字: '说明.txt', 路径: note, 种类: '文件' }
      ]
    },
    { 序号: 2, 时间: new Date().toISOString(), 类: '员工', 内容: '收到第一张' },
    {
      序号: 3,
      时间: new Date().toISOString(),
      类: '你',
      内容: '看第二张',
      附件: [{ 名字: '另一张.png', 路径: imageB, 种类: '图片' }]
    },
    { 序号: 4, 时间: new Date().toISOString(), 类: '员工', 内容: '收到第二张' }
  ])
  acceptGuard({ root, state }, '甲')
  const openLog = path.join(tmp('log'), 'opened.jsonl')
  L = await launch({ root, state, env: { CREWDECK_OPEN_LOG: openLog } })
  const { page } = L
  const pageErrors: string[] = []
  page.on('pageerror', (e) => pageErrors.push(String(e)))
  await page.locator('.row[data-emp="甲"]').click()

  const first = page.locator('.me').filter({ hasText: '看第一张' })
  const second = page.locator('.me').filter({ hasText: '看第二张' })
  const thumbA = first.locator('.att-open img.att-img')
  const thumbB = second.locator('.att-open img.att-img')
  await expect(thumbA).toBeVisible()
  await expect(thumbA).toHaveAttribute('alt', '截图.png')
  await expect(thumbB).toBeVisible()
  await expect(thumbB).toHaveAttribute('alt', '另一张.png')
  expect(await first.locator('.att-open').evaluate((el) => getComputedStyle(el).cursor)).toBe('pointer')

  // 点图片：主进程照记录认出原图并走系统打开（测试模式只记路径）
  await thumbA.click()
  await expect.poll(() => read(openLog)).toEqual([{ 种类: '图片', 目标: imageA }])

  // 文件类附件还是原来的名字，点了不开图、也不多记
  await first.locator('.att-file', { hasText: '说明.txt' }).click()
  await page.waitForTimeout(200)
  expect(read(openLog)).toEqual([{ 种类: '图片', 目标: imageA }])

  // 同一路径后来被换成别的文件：点旧缩略图也不把那个文件交出去，缩略图处写「原文件已找不到」
  fs.writeFileSync(imageA, '不是图片了')
  await thumbA.click()
  await expect(first.locator('.att-file.lost')).toContainText('原文件已找不到')
  expect(read(openLog)).toEqual([{ 种类: '图片', 目标: imageA }])

  // 第二张照常打开
  await thumbB.click()
  await expect.poll(() => read(openLog)).toEqual([
    { 种类: '图片', 目标: imageA },
    { 种类: '图片', 目标: imageB }
  ])

  // 原图被删或挪走：再点不报错，缩略图处换回「原文件已找不到」
  fs.rmSync(imageB)
  await thumbB.click()
  await expect(second.locator('.att-file.lost')).toContainText('原文件已找不到')
  expect(read(openLog)).toEqual([
    { 种类: '图片', 目标: imageA },
    { 种类: '图片', 目标: imageB }
  ])
  expect(pageErrors).toEqual([])
  expect(fs.existsSync(path.join(dir, '对话', '0001.jsonl'))).toBe(true)
})

function read(file: string): unknown[] {
  return fs.existsSync(file)
    ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as unknown)
    : []
}