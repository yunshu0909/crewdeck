import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { openClone } from '../../src/main/service'
import { config, launch, seedEmployee, tmp } from './helpers'

test('R3/R4/R5 两个分身同时工作，各自汇报，下一轮共享刚记下的资料', async () => {
  const root = tmp('clone-root')
  const state = tmp('clone-state')
  const place = { root, state }
  const dir = seedEmployee(root, '研发', config({ 名字: '研发员工' }), '我在临时项目中演练。')
  acceptGuard(place, '研发')
  const first = openClone(place, '研发')
  const second = openClone(place, '研发')
  const memoryFile = path.join(dir, '记忆', '长期要记的.md')
  const { page, app, fake } = await launch({ root, state, env: { FAKE_LONG_PAGE: memoryFile } })
  const evidence = process.env.CREWDECK_CLONE_EVIDENCE
  const screenshot = async (file: string) => {
    if (evidence) await page.screenshot({ path: path.join(evidence, file + '.png') })
  }
  try {
    if (evidence) await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.show())
    const row = (id: string) => page.locator(`[data-emp="${id}"]`)
    const box = page.getByLabel('输入框')
    const tell = async (id: string, number: number, text: string) => {
      await row(id).click()
      await expect(page.locator('.pill')).toHaveText(`研发员工 · ${number}`)
      await box.fill(text)
      await box.press('Enter')
    }
    await tell(first, 2, '分身核对 甲')
    await tell(second, 3, '分身核对 乙')
    const jobs = () => fake.read().filter((item) => item.类 === '分身已开工')
    await expect.poll(() => jobs().length).toBe(2)
    expect(new Set(jobs().map((item) => item.线程)).size).toBe(2)
    expect(new Set(jobs().map((item) => item.进程)).size).toBe(2)
    await expect(row(first)).toContainText(/刚开始|\d+ 分/) // 时长只到分钟（#104）
    await expect(row(second)).toContainText(/刚开始|\d+ 分/) // 时长只到分钟（#104）
    await screenshot('01-两个分身同时干活')

    fs.writeFileSync(path.join(fake.mark, '放行甲'), '')
    await row(first).click()
    await expect(page.locator('.say').last()).toHaveText('甲的材料已核完。')
    await expect(row(second)).toContainText(/刚开始|\d+ 分/) // 时长只到分钟（#104）
    await screenshot('02-甲汇报时乙仍在干活')

    fs.writeFileSync(path.join(fake.mark, '放行乙'), '')
    await row(second).click()
    await expect(page.locator('.say').last()).toHaveText('乙的材料已核完。')
    await expect(page.locator('.log').getByText('甲的材料已核完。', { exact: true })).toHaveCount(0)
    await screenshot('03-乙在自己的对话里汇报')

    const code = 'Deck-' + crypto.randomBytes(4).toString('hex')
    await tell(first, 2, '存一条演练资料 ' + code)
    await expect.poll(() => fs.existsSync(memoryFile) ? fs.readFileSync(memoryFile, 'utf8') : '').toContain(code)
    await expect(page.locator('.say').last()).toHaveText('已核对演练暗号。')
    await expect(page.locator('.mem')).toHaveCount(0)
    await screenshot('04-甲写入共享记忆')

    const question = '刚才共用的演练暗号是什么？'
    await tell(second, 3, question)
    await expect(page.locator('.say').last()).toHaveText('演练暗号是 ' + code)
    await expect(page.locator('.me').last()).toHaveText(question)
    const input = fake.read().find((item) => item.类 === '一轮' && String(item.内容).startsWith(question))
    expect(input?.内容).toContain('长期页刚被改了：')
    expect(input?.线程).toBe(jobs().find((item) => item.分工 === '乙')?.线程)
    await screenshot('05-乙在原会话答出暗号')
    if (evidence) fs.writeFileSync(path.join(evidence, '会话证据.json'), JSON.stringify({ 开工: jobs(), 问题: question, 暗号: code, 乙答题会话: input?.线程 }, null, 2) + '\n')
  } finally {
    await app.close()
  }
})
