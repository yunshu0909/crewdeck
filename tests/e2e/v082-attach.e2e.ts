import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, launch, seedEmployee, tmp, type Launched } from './helpers'

// 0.8.2 第 1 件：发图片和文件。加号选、拖进来、粘贴；发之前输入框上面看得到、能去掉；发出去后气泡里有小图和文件名；
// 假大脑收到图和位置；只发附件；原文件被挪走有提示；干活时附件留在框里；切走再回来还在。

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000008000000080806000000c40fbe8b0000001249444154789c63b8e829ff1f1f6618190a00314f8e01917720690000000049454e44ae426082', 'hex')

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

function files() {
  const d = tmp('files')
  const png = path.join(d, '截图.png')
  const txt = path.join(d, '说明.txt')
  fs.writeFileSync(png, PNG)
  fs.writeFileSync(txt, '里面写着蓝鲸')
  return { d, png, txt }
}

async function open(brain: 'claude' | 'codex' | 'dsh' = 'claude', names = ['甲'], env: Record<string, string> = {}) {
  const root = tmp('root')
  const state = tmp('state')
  const dirs: Record<string, string> = {}
  for (const n of names) {
    dirs[n] = seedEmployee(root, n, config({ 名字: `${n}员工`, 主脑: brain, 能换成: [] }), `我是${n}员工。`)
    acceptGuard({ root, state }, n)
  }
  L = await launch({ root, state, env })
  await L.page.locator(`.row[data-emp="${names[0]}"]`).click()
  return { root, state, dirs }
}

const pick = (page: Page, paths: string[]) => page.getByLabel('选择文件').setInputFiles(paths)
const send = async (page: Page, text = '') => {
  const box = page.getByLabel('输入框')
  if (text) await box.fill(text)
  await page.getByRole('button', { name: '发送' }).click()
}

test('A1 加号选一图一文：输入框上面出两个小块，能去掉一个；发出去后气泡里有小图和文件名，Claude Code 收到图和位置', async () => {
  const { dirs } = await open('claude')
  const { page } = L!
  const a = files()
  await pick(page, [a.png, a.txt])
  const row = page.getByLabel('要发的附件')
  await expect(row.locator('.att-chip')).toHaveCount(2)
  await expect(row.locator('.att-chip img')).toHaveCount(1)
  await expect(row.getByText('说明.txt')).toBeVisible()
  await row.getByRole('button', { name: '去掉 说明.txt' }).click()
  await expect(row.locator('.att-chip')).toHaveCount(1)
  await pick(page, [a.txt]) // 去掉后还能再选回来
  await expect(row.locator('.att-chip')).toHaveCount(2)
  await send(page, '看这两个')
  await expect(page.locator('.me').last().locator('img.att-img')).toBeVisible()
  await expect(page.locator('.me').last()).toContainText('说明.txt')
  await expect(page.locator('.me').last()).toContainText('看这两个')
  await expect(page.getByLabel('要发的附件')).toHaveCount(0) // 发出去后清掉
  await expect(page.locator('.say').last()).toContainText('收到：看这两个')
  const turn = L!.fake.read().find((l) => l.类 === '一轮')!
  const blocks = turn.块 as Array<{ type: string; media_type?: string }>
  expect(blocks.filter((b) => b.type === 'image')).toEqual([expect.objectContaining({ media_type: 'image/png' })])
  expect(String(turn.内容)).toContain(a.txt)
  expect(fs.existsSync(path.join(dirs['甲']!, '附件'))).toBe(false) // 选进来的不复制
})

test('A2 粘贴一张截图：出一个小块；发出去存进员工文件夹的 附件/日期/；Codex 收到本地图片', async () => {
  const { dirs } = await open('codex')
  const { page } = L!
  await page.getByLabel('输入框').focus()
  await page.evaluate((b64) => {
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
    const dt = new DataTransfer()
    dt.items.add(new File([bin], 'image.png', { type: 'image/png' }))
    document.querySelector('textarea')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, PNG.toString('base64'))
  await expect(page.getByLabel('要发的附件').locator('.att-chip img')).toHaveCount(1)
  await send(page) // 只发附件，没打字
  await expect(page.locator('.me').last().locator('img.att-img')).toBeVisible()
  const saved = fs.readdirSync(path.join(dirs['甲']!, '附件'))
  expect(saved).toHaveLength(1)
  expect(saved[0]).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  await expect(page.locator('.say').last()).toContainText('收到')
  const turn = L!.fake.read().find((l) => l.类 === '一轮')!
  const input = turn.输入 as Array<{ type: string; path?: string }>
  expect(input.find((i) => i.type === 'localImage')!.path).toContain(path.join('附件', saved[0]!))
})

test('A3 拖进输入框：出小块；原文件发前被删了：发的时候提示、什么都没记、附件还在框里', async () => {
  const { dirs } = await open('claude')
  const { page } = L!
  const a = files()
  await page.evaluate(() => {
    const dt = new DataTransfer()
    dt.items.add(new File(['hello'], '拖来的.txt', { type: 'text/plain' }))
    const comp = document.querySelector('.comp')!
    comp.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }))
    comp.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
  })
  await expect(page.getByLabel('要发的附件').getByText('拖来的.txt')).toBeVisible()
  await page.getByLabel('要发的附件').getByRole('button', { name: '去掉 拖来的.txt' }).click()
  await pick(page, [a.txt])
  fs.rmSync(a.txt)
  await send(page, '看')
  await expect(page.locator('.input-note.bad')).toContainText('找不到了')
  await expect(page.getByLabel('要发的附件').locator('.att-chip')).toHaveCount(1)
  await expect(page.getByLabel('输入框')).toHaveValue('看')
  expect(fs.readdirSync(path.join(dirs['甲']!, '对话')).length === 0 || fs.readFileSync(path.join(dirs['甲']!, '对话', '0001.jsonl'), 'utf8').trim() === '').toBe(true)
})

test('A4 切到别的员工再回来，没发的附件还在；它在干活时附件留在框里、停下钮在、不能发', async () => {
  await open('codex', ['甲', '乙'])
  const { page } = L!
  const a = files()
  await pick(page, [a.txt])
  await expect(page.getByLabel('要发的附件').locator('.att-chip')).toHaveCount(1)
  await page.locator('.row[data-emp="乙"]').click()
  await expect(page.getByLabel('要发的附件')).toHaveCount(0)
  await page.locator('.row[data-emp="甲"]').click()
  await expect(page.getByLabel('要发的附件').locator('.att-chip')).toHaveCount(1)
  await send(page, '慢慢来')
  await expect(page.getByRole('button', { name: '停下' })).toBeVisible()
  // 等这一句真的发给 Codex（这一轮记下）再往下走，免得停下抢在发出去之前、测成「没发出去再放回」
  await expect.poll(() => L!.fake.read().filter((l) => l.类 === '一轮').length).toBe(1)
  await pick(page, [a.png])
  await expect(page.getByLabel('要发的附件').locator('.att-chip')).toHaveCount(1)
  await expect(page.getByRole('button', { name: '发送' })).toHaveCount(0)
  await page.getByRole('button', { name: '停下' }).click()
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
  await expect(page.getByLabel('要发的附件').locator('.att-chip')).toHaveCount(1) // 附件还在，等它停了再发
})

test('A5 它在干活时按回车：带着附件也发不出去，停下后附件还在框里、假大脑只收到一轮', async () => {
  await open('codex')
  const { page } = L!
  const a = files()
  await send(page, '慢慢来')
  await expect(page.getByRole('button', { name: '停下' })).toBeVisible()
  await page.waitForTimeout(400) // 等第一句发完
  await pick(page, [a.png])
  await page.getByLabel('输入框').fill('下一句')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.input-note.bad')).toContainText('还在干活')
  await page.getByRole('button', { name: '停下' }).click()
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
  await page.waitForTimeout(500)
  expect(L!.fake.read().filter((l) => l.类 === '一轮')).toHaveLength(1)
  await expect(page.getByLabel('要发的附件').locator('.att-chip')).toHaveCount(1)
  await expect(page.getByLabel('输入框')).toHaveValue('下一句')
})

test('A6 对话里的小图：原文件删了、切走再回来显示「原文件已找不到」；GIF 这类系统读不出缩略图的也照样显示小图', async () => {
  await open('claude', ['甲', '乙'])
  const { page } = L!
  const a = files()
  const gif = path.join(a.d, '动.gif')
  fs.writeFileSync(gif, Buffer.from('R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==', 'base64'))
  await pick(page, [a.png])
  await send(page, '看')
  await expect(page.locator('.me').last().locator('img.att-img')).toBeVisible()
  await page.waitForTimeout(300)
  await pick(page, [gif])
  await send(page, '再看一个')
  await expect(page.locator('.me').last().locator('img.att-img')).toBeVisible() // GIF 照样有小图，没有误报
  fs.rmSync(a.png)
  await page.locator('.row[data-emp="乙"]').click()
  await page.locator('.row[data-emp="甲"]').click()
  await expect(page.locator('.me').first()).toContainText('原文件已找不到')
  await expect(page.locator('.me').last().locator('img.att-img')).toBeVisible()
})


test('DeepSeek Flash 可收到图，切到只收文字的 Pro 后只交文件位置', async () => {
  await open('dsh', ['甲'], { FAKE_DSH_IMAGE: '1' })
  const { page, fake } = L!
  const a = files()
  await pick(page, [a.png])
  await send(page, 'Flash 看附件')
  await expect(page.locator('.say').last()).toContainText('Flash 看附件')
  const brain = page.getByRole('button', { name: '大脑', exact: true })
  await brain.click()
  await page.getByRole('dialog', { name: '大脑详情' }).getByLabel('模型').selectOption('deepseek-v4-pro')
  await brain.click()
  await pick(page, [a.png])
  await send(page, 'Pro 看附件')
  await expect(page.locator('.say').last()).toContainText('Pro 看附件')
  const [flash, pro] = fake.read().filter((l) => l.类 === '一轮')
  expect(flash).toMatchObject({ 模型: 'deepseek-flash', 块: [expect.objectContaining({type: 'text'}), expect.objectContaining({type: 'image'})] })
  expect(pro).toMatchObject({ 模型: 'deepseek-v4-pro', 块: [expect.objectContaining({type: 'text'})] })
  expect(String(pro!.内容)).toContain(a.png)
})
