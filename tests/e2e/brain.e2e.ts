import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { BEFORE_FALLBACK, answerAsk, askCard, demoBadge, confirmBrainSwitch, FAKE_CODEX, launch, logLines, tmp, type Launched } from './helpers'

// 0.1 第二件：接上大脑以后的一票否决，都在窗口里点、看、强行关掉再开。大脑是照 Codex 格式说话的假程序。

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

async function demo(page: Page) {
  await page.getByRole('button', { name: '建演练员工' }).click()
  await expect(page.locator('.pill')).toHaveText('演练员工')
}
async function say(page: Page, text: string) {
  const box = page.getByLabel('输入框')
  await box.fill(text)
  await box.press('Enter')
}
const answers = (l: Launched) => l.fake.read().filter((x) => x.类 === '回答')

test('C1 说一句：流式回、记下；大脑标签写着 Codex · 订阅，核对实际程序和版本；开会话权限全开', async () => {
  L = await launch()
  const { page } = L
  await demo(page)
  // 选中员工就起大脑看一眼登录方式（不开会话、不花额度），没说话前就看得到
  await expect(page.getByRole('button', { name: '大脑' })).toContainText('Codex')
  await expect(page.getByRole('button', { name: '大脑' })).toHaveAttribute('data-bill', '订阅')
  expect(L.fake.read().filter((x) => x.类 === '开会话' || x.类 === '一轮')).toHaveLength(0)
  await say(page, '你好')
  await expect(page.locator('.say').last()).toHaveText('收到：你好')
  await expect(page.locator('.emp[data-emp="演练员工"] .pv .st')).toHaveCount(0)
  await expect(page.locator('.emp[data-emp="演练员工"]')).not.toContainText('收到：你好')
  await expect(page.getByRole('button', { name: '大脑' })).toContainText('Codex')
  await expect(page.getByRole('button', { name: '大脑' })).toHaveAttribute('data-bill', '订阅')
  await page.getByRole('button', { name: '大脑' }).click()
  await expect.poll(() => demoBadge(page)).toMatchObject({ 程序: FAKE_CODEX, 版本: 'codex-cli 0.0.0-fake', 登录: 'ChatGPT 订阅（pro）' })
  const start = L.fake.read().find((x) => x.类 === '开会话')!.参数 as Record<string, unknown>
  expect(start).toMatchObject({ approvalsReviewer: 'user' })
  expect(start.approvalPolicy).toBe('never') // 0.6 起权限全开
  expect(start.sandbox).toBe('danger-full-access')
  expect(String(start.developerInstructions)).toContain('我是演练员工')
  expect(String(start.cwd)).toBe(path.join(L.root, '演练项目'))
})

test('V1 越界：卡上写清命令、在哪、为什么；不点就一直等；拒绝不执行，允许才执行；卡出来不抢键盘', async () => {
  L = await launch()
  const { page } = L
  await demo(page)
  await say(page, '越界写个文件')
  const card = page.locator('.card-ask')
  await expect(card).toBeVisible()
  await expect(card.locator('.cmd')).toContainText('touch')
  await expect(card).toContainText('在：/演练项目')
  await expect(card).toContainText('为什么：要在工作目录以外建一个文件')
  await expect(page.locator('.todo-row')).toContainText('在工作目录以外')
  expect(await page.evaluate(() => document.activeElement?.closest('.card-ask') === null)).toBe(true)
  await page.keyboard.press('Enter')
  await page.keyboard.press(' ')
  await page.waitForTimeout(1500)
  expect(answers(L)).toHaveLength(0)
  await card.getByRole('button', { name: '拒绝' }).click()
  await expect(page.locator('.card-done').last()).toContainText('你拒绝了')
  await expect(page.locator('.say').last()).toHaveText('你拒绝了，没建。')
  expect(fs.readdirSync(L.fake.mark)).toEqual([])
  expect(answers(L).map((a) => a.内容)).toEqual([{ decision: 'decline' }])

  await say(page, '越界再来')
  await page.locator('.card-ask').getByRole('button', { name: '允许这一次' }).click()
  await expect(page.locator('.say').last()).toHaveText('建好了。')
  expect(fs.readdirSync(L.fake.mark)).toHaveLength(1)
})

test('V3 作废的卡点不了；同一张卡答两次只算一次；别的员工编号答不了', async () => {
  L = await launch()
  const { page } = L
  await demo(page)
  await say(page, '等很久')
  await expect(page.locator('.card-ask')).toBeVisible()
  const card = await page.locator('.card-ask').getAttribute('data-card')
  await expect(page.locator('.card-ask')).toHaveCount(0, { timeout: 6000 })
  await expect(page.locator(`[data-card-done="${card}"]`)).toContainText('已作废')
  const late = await page.evaluate((c) => window.crewdeck.answer('演练员工', c!, { 允许: true }).then(() => 'ok', (e: Error) => e.message), card)
  expect(late).toMatch(/作废/)
  expect(answers(L)).toHaveLength(0)

  await say(page, '越界')
  await expect(page.locator('.card-ask')).toBeVisible()
  const c2 = await page.locator('.card-ask').getAttribute('data-card')
  const r = await page.evaluate(async (c) => {
    const a = (x: { 允许: boolean }, who = '演练员工') => window.crewdeck.answer(who, c!, x).then(() => 'ok', (e: Error) => 'no:' + e.message)
    const other = await a({ 允许: true }, '别的员工')
    const both = await Promise.all([a({ 允许: true }), a({ 允许: true })])
    return [other, ...both]
  }, c2)
  expect(r[0]).toMatch(/^no:/)
  expect(r.slice(1).filter((x) => x === 'ok')).toHaveLength(1)
  await expect(page.locator('.say').last()).toHaveText('建好了。')
  expect(answers(L)).toHaveLength(1)
})

test('V3b 卡挂着时强行关掉：重开后卡已作废、没有按钮，一轮标被打断；新起的大脑什么回答都没收到', async () => {
  const root = tmp('root')
  const state = tmp('state')
  L = await launch({ root, state })
  await demo(L.page)
  await say(L.page, '越界')
  await expect(L.page.locator('.card-ask')).toBeVisible()
  L.app.process().kill('SIGKILL')
  L = undefined
  const fakeDir = tmp('fake2')
  L = await launch({ root, state, fakeDir })
  const { page } = L
  await expect(page.locator('.card-done').last()).toContainText('已作废')
  await expect(page.locator('.card-done').last()).toContainText('重启过')
  await expect(page.locator('.card-ask')).toHaveCount(0)
  await expect(page.locator('.log').getByText('这一轮被打断了')).toBeVisible()
  await page.waitForTimeout(500)
  expect(answers(L)).toHaveLength(0)
})

test('V3c 说到一半强行关掉：重开标被打断，不自动续；大脑自己退出也一样', async () => {
  const root = tmp('root')
  const state = tmp('state')
  L = await launch({ root, state })
  await demo(L.page)
  await say(L.page, '慢慢说')
  await expect(L.page.locator('.say.live')).toContainText('第2句')
  // 后续流式片段合并落盘，等这一句进备份后再模拟强退。
  const partial = path.join(state, '半截')
  await expect.poll(() => fs.readdirSync(partial).some((file) => fs.readFileSync(path.join(partial, file), 'utf8').includes('第2句'))).toBe(true)
  L.app.process().kill('SIGKILL')
  L = undefined
  L = await launch({ root, state })
  await expect(L.page.locator('.log').getByText('这一轮被打断了')).toBeVisible()
  // 强行关掉前已经看到的半截话，重开后照实补上（标「没说完」）
  await expect(L.page.locator('.say').filter({ hasText: '第2句' })).toContainText('（没说完）')
  await L.page.waitForTimeout(800)
  expect(L.fake.read().filter((x) => x.类 === '一轮')).toHaveLength(0)

  await say(L.page, '退出')
  await expect(L.page.locator('.log').getByText('Codex退出了')).toBeVisible()
  await expect(L.page.locator('.log').getByText('这一轮被打断了').last()).toBeVisible()
  await expect(L.page.getByRole('button', { name: '发送' })).toBeVisible()
})

test('V5 改文件的卡有文件和改法；看不清的卡只有拒绝；选择题原样问、你选了才回', async () => {
  L = await launch()
  const { page } = L
  await demo(page)
  await say(page, '改文件')
  const card = page.locator('.card-ask')
  await expect(card).toContainText('修改：/演练项目/todo.txt')
  await expect(card.locator('.cmd')).toContainText('+ 补船帆')
  await card.getByRole('button', { name: '拒绝' }).click()
  await expect(page.locator('.say').last()).toHaveText('没改。')

  await say(page, '看不清')
  await expect(page.locator('.card-ask')).toContainText('看不到要做什么')
  await expect(page.locator('.card-ask').getByRole('button', { name: '允许这一次' })).toHaveCount(0)
  await page.locator('.card-ask').getByRole('button', { name: '拒绝' }).click()
  await expect(page.locator('.say').last()).toHaveText('好，不联网。')
  expect((answers(L).at(-1)!.内容 as Record<string, unknown>).permissions).toEqual({})

  await say(page, '选择题')
  const q = page.locator('.ask-card')
  await expect(q).toContainText('船帆用什么颜色？')
  await expect(q).toContainText('答了才往下做')
  await expect(page.locator('.plus')).toBeDisabled()
  await page.waitForTimeout(800)
  expect(answers(L)).toHaveLength(2)
  await answerAsk(page, '红色')
  await expect(page.locator('.say').last()).toContainText('红色')
  await expect(page.locator('.me').last()).toHaveText('红色')
})

test('V6 Codex 在回话里问的选择题能点：正文不重复列选项，点了答回同一个会话', async () => {
  L = await launch()
  const { page } = L
  await demo(page)
  await say(page, '异步选择')
  const pick = page.locator('.ask-card')
  await expect(pick).toBeVisible()
  await expect(pick).toContainText('船帆用哪种颜色')
  await expect(page.locator('.log')).not.toContainText('船帆用哪种颜色') // 题只在卡上出现一次
  await expect(page.locator('.ask-go')).toBeDisabled()
  await pick.getByRole('radio', { name: '白色' }).click()
  await page.waitForTimeout(400)
  expect(L.fake.read().filter((x) => x.类 === '一轮')).toHaveLength(1) // 点选项只是选中，不发
  await expect(pick.getByRole('radio', { name: '白色' })).toBeVisible()
  await answerAsk(page, '红色')
  await expect(page.locator('.me').last()).toHaveText('红色')
  await expect(page.locator('.say').last()).toHaveText('收到：红色')
  await expect(page.locator('.ask-card')).toHaveCount(0)
  await expect(page.getByText(/答了题 #/)).toHaveCount(0)
  const turns = L.fake.read().filter((x) => x.类 === '一轮').map((x) => x.内容)
  expect(turns).toEqual(['异步选择', '红色'])

  await expect(page.locator('.log')).toContainText('船帆用哪种颜色') // 答完题面回到原来的位置

  // 不选、直接打字回答：卡收起，只发打的那句
  await say(page, '异步选择')
  await expect(page.locator('.ask-card')).toBeVisible()
  await say(page, '红色')
  await expect(page.locator('.say').last()).toHaveText('收到：红色')
  await expect(page.locator('.ask-card')).toHaveCount(0)
})

test('V6b 异步提问重开还能点，点完再重开不再出按钮', async () => {
  const root = tmp('root')
  const state = tmp('state')
  L = await launch({ root, state })
  await demo(L.page)
  await say(L.page, '异步选择')
  await expect(L.page.locator('.ask-card')).toBeVisible()
  L.app.process().kill('SIGKILL')
  L = undefined
  L = await launch({ root, state })
  const { page } = L
  const pick = page.locator('.ask-card')
  await expect(pick).toBeVisible()
  await answerAsk(page, '白色')
  // 重开后还没接上原会话：回答带题面，免得发到新会话里不知道在答什么
  await expect(page.locator('.me').last()).toContainText('白色')
  await expect(page.locator('.say').last()).toContainText('收到：')
  await expect(page.locator('.say').last()).toContainText('船帆用哪种颜色？：白色')
  await expect(page.locator('.ask-card')).toHaveCount(0)

  L.app.process().kill('SIGKILL')
  L = undefined
  L = await launch({ root, state })
  await expect(L.page.locator('.ask-card')).toHaveCount(0)
  await expect(L.page.locator('.me').last()).toContainText('白色')
})

test('V6c 一次问两题：一题一页能翻回去改，能补充、能跳过，按「题面：回答」逐行发回', async () => {
  L = await launch()
  const { page } = L
  await demo(page)
  await say(page, '异步多选')
  const pick = page.locator('.ask-card'), go = page.locator('.ask-go'), box = page.getByLabel('输入框')
  await expect(pick).toContainText('1 / 2')
  await expect(page.locator('.ask-mark')).toHaveText('问了你 2 个问题，在下面等你')
  await expect(page.locator('.log')).not.toContainText('- 红色')
  await expect(go).toHaveText('跳过')
  await box.press('ArrowDown') // 框空着时上下键换选项
  await box.press('ArrowDown')
  await expect(pick.getByRole('radio', { name: '红色' })).toBeChecked()
  await box.pressSequentially('要暗一点的')
  await expect(go).toHaveText('下一题')
  await box.press('Enter')
  await expect(pick).toContainText('2 / 2')
  await expect(box).toHaveValue('')
  await expect(go).toHaveText('跳过并发送')
  await pick.getByRole('button', { name: '上一题' }).click()
  await expect(pick.getByRole('radio', { name: '红色' })).toBeChecked()
  await expect(box).toHaveValue('要暗一点的')
  await pick.getByRole('radio', { name: '白色' }).click() // 发出去之前能改
  await go.click()
  await go.click()
  await expect(page.locator('.say').last()).toHaveText('收到：颜色：白色\n补充：要暗一点的\n大小：（跳过，没答）')
  await expect(page.locator('.me.qa .q')).toHaveText(['颜色', '大小'])
  await expect(page.locator('.me.qa .a')).toHaveText(['白色\n补充：要暗一点的', '跳过了'])
  await expect(page.locator('.ask-card')).toHaveCount(0)
})

test('V6i 正打着字来了题：先只出一条，不抢字；收起时照常发话，题还在；展开答完，写了一半的话还给我', async () => {
  L = await launch({ env: { FAKE_CODEX_ASK_DELAY: '1500' } })
  const { page } = L
  await demo(page)
  const box = page.getByLabel('输入框')
  await say(page, '异步等答')
  await expect(askCard(page)).toBeVisible()
  await box.press('Escape')
  await expect(page.locator('.ask-card.min')).toContainText('问你 1 个问题，还没答')
  await expect(page.locator('.pill')).toHaveAttribute('aria-pressed', 'false')
  await page.locator('.ask-open').click()
  await answerAsk(page, '狗')
  await expect(page.locator('.say').last()).toHaveText('你选了：狗')

  await say(page, '先做再问')
  await box.fill('顺便看看昨天')
  await expect(page.locator('.ask-card.min')).toBeVisible()
  await expect(box).toHaveValue('顺便看看昨天')
  await page.locator('.ask-open').click()
  await expect(box).toHaveValue('')
  await box.fill('都不要，要鸟')
  await box.press('Enter')
  await expect(page.locator('.me').last()).toHaveText('都不要，要鸟')
  await expect(box).toHaveValue('顺便看看昨天')
  await expect(page.locator('.say').last()).toHaveText('你选了：都不要，要鸟', { timeout: 10000 })
  expect(L.fake.read().filter((x) => x.类 === '插入').map((x) => x.内容)).toEqual(['狗', '都不要，要鸟'])
})

test('V6j 回答能带图：图和字一起插进这一轮，对话里看得到', async () => {
  L = await launch()
  const { page } = L
  await demo(page)
  await say(page, '异步等答')
  await expect(askCard(page)).toBeVisible()
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  await page.getByLabel('选择文件').setInputFiles({ name: '后台.png', mimeType: 'image/png', buffer: png })
  await expect(page.locator('.comp .att-chip')).toHaveCount(1)
  await answerAsk(page, '狗')
  await expect(page.locator('.me.qa').last().locator('.att-sent')).toBeVisible()
  await expect(page.locator('.comp .att-chip')).toHaveCount(0)
  const sent = L.fake.read().filter((x) => x.类 === '插入')
  expect(sent).toHaveLength(1)
  expect(String(sent[0]!.内容)).toContain('狗')
  expect(sent[0]!.图).toHaveLength(1)
})

test('V6m 几题各放各的图：只放了图也算答了，员工和回看都知道是哪题的', async () => {
  L = await launch()
  const { page } = L
  await demo(page)
  await say(page, '异步多选')
  await askCard(page).getByRole('radio', { name: '红色' }).click()
  await page.locator('.ask-go').click()
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  await page.getByLabel('选择文件').setInputFiles({ name: '大小.png', mimeType: 'image/png', buffer: png })
  await expect(page.locator('.ask-go')).toHaveText('发送')
  await page.locator('.ask-go').click()
  await expect(page.locator('.say').last()).toContainText('大小：（附件第 1 份）')
  await expect(page.locator('.me.qa .a')).toHaveText(['红色'])
  await expect(page.locator('.me.qa > div').nth(0).locator('.att-sent')).toHaveCount(0)
  await expect(page.locator('.me.qa > div').nth(1).locator('.att-sent')).toBeVisible()
})

test('V6n 带图的回答还在读图，这时点停下：读完也不发，选的和图都还在', async () => {
  L = await launch()
  const { page } = L
  await demo(page)
  await say(page, '异步等答')
  await expect(askCard(page)).toBeVisible()
  await page.evaluate(() => {
    const read = FileReader.prototype.readAsDataURL
    FileReader.prototype.readAsDataURL = function (b: Blob) { setTimeout(() => read.call(this, b), 1200) }
  })
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  await page.getByLabel('选择文件').setInputFiles({ name: '后台.png', mimeType: 'image/png', buffer: png })
  await answerAsk(page, '狗')
  await expect(page.locator('.ask-go')).toHaveText('在发…')
  await page.keyboard.press('Meta+.')
  await expect(page.locator('.ask-err')).toContainText('你停下了，这个回答没发出去')
  await page.waitForTimeout(600)
  expect(L.fake.read().filter((x) => x.类 === '插入')).toHaveLength(0)
  expect(L.fake.read().filter((x) => x.类 === '一轮')).toHaveLength(1)
  await expect(askCard(page).getByRole('radio', { name: '狗' })).toBeChecked()
  await expect(page.locator('.comp .att-chip')).toHaveCount(1)
})

for (const at of ['一开始就空闲', '读图时那一轮先做完'] as const) test(`V6o 带图的回答还在读图，员工${at}：停下按钮和 ⌘. 都还能取消，不另起一轮`, async () => {
  L = await launch({ env: { FAKE_CODEX_ASK_ENDS: at === '一开始就空闲' ? '0' : '1500' } })
  const { page } = L
  await demo(page)
  await say(page, '异步等答')
  await expect(askCard(page)).toBeVisible()
  const stop = page.getByRole('button', { name: '停下' })
  if (at === '一开始就空闲') await expect(stop).toHaveCount(0)
  await page.evaluate(() => {
    const read = FileReader.prototype.readAsDataURL
    FileReader.prototype.readAsDataURL = function (b: Blob) { setTimeout(() => read.call(this, b), 3000) }
  })
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  await page.getByLabel('选择文件').setInputFiles({ name: '后台.png', mimeType: 'image/png', buffer: png })
  await answerAsk(page, '狗')
  await expect(page.locator('.ask-go')).toHaveText('在发…')
  await expect(page.locator('.row[data-emp="演练员工"] .av')).not.toHaveClass(/working/, { timeout: 2500 })
  await expect(page.locator('.ask-go')).toHaveText('在发…')
  await expect(stop).toBeVisible()
  if (at === '一开始就空闲') await stop.click()
  else await page.keyboard.press('Meta+.')
  await expect(page.locator('.ask-err')).toContainText('你停下了，这个回答没发出去')
  await expect(stop).toHaveCount(0)
  expect(L.fake.read().filter((x) => x.类 === '插入')).toHaveLength(0)
  expect(L.fake.read().filter((x) => x.类 === '一轮')).toHaveLength(1)
  await expect(askCard(page).getByRole('radio', { name: '狗' })).toBeChecked()
  await expect(page.locator('.comp .att-chip')).toHaveCount(1)
  await page.locator('.ask-go').click() // 再点一次照常发，只发一次
  await expect(page.locator('.ask-card')).toHaveCount(0, { timeout: 8000 })
  expect(L.fake.read().filter((x) => x.类 === '一轮')).toHaveLength(2)
})

test('V6k 题长、选项多、补充写得长，最小窗口里按钮和对话都还看得见', async () => {
  L = await launch({ env: { FAKE_CODEX_LONG_ASK: '1' } })
  const { page, app } = L
  await demo(page)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(904, 560))
  await say(page, '异步等答')
  const card = askCard(page)
  await expect(card.getByRole('radio')).toHaveCount(12)
  await page.getByLabel('输入框').fill(Array(12).fill('补充一行').join('\n'))
  const fits = async () => {
    const h = await page.evaluate(() => innerHeight)
    for (const at of [page.locator('.ask-go'), page.getByRole('button', { name: '停下' }), page.locator('.plus')]) {
      const b = (await at.boundingBox())!
      expect(b.y + b.height).toBeLessThanOrEqual(h - 8)
    }
    expect((await page.locator('.log').boundingBox())!.height).toBeGreaterThanOrEqual(90)
    expect((await card.boundingBox())!.height).toBeGreaterThan(90)
  }
  await fits()
  await page.getByLabel('输入框').fill('')
  for (let i = 0; i < 12; i++) await page.getByLabel('输入框').press('ArrowDown')
  await expect(card.getByRole('radio').nth(11)).toBeChecked()
  await expect(card.getByRole('radio').nth(11)).toBeInViewport({ ratio: 0.9 }) // 上下键换到底，跟着滚过去
  if (process.env.ASK_SHOTS) await page.screenshot({ path: path.join(process.env.ASK_SHOTS, '长题-最小窗口.png') })
})

test('V6d 点选项那句没发出去：按钮还在，再点能成', async () => {
  L = await launch({ env: { FAKE_CODEX_FAIL_CHOICE: '1' } })
  const { page } = L
  await demo(page)
  await say(page, '异步选择')
  const pick = page.locator('.ask-card')
  await expect(pick).toBeVisible()
  await answerAsk(page, '红色')
  await expect(pick.locator('.ask-err')).toContainText('假 Codex：这一句没接上')
  await expect(pick.getByRole('radio', { name: '红色' })).toBeChecked() // 选的还在，直接再发
  await page.locator('.ask-go').click()
  await expect(page.locator('.say').last()).toHaveText('收到：红色')
  await expect(page.locator('.ask-card')).toHaveCount(0)
})

test('V6e 它边干边问、这一轮还没结束：点选项直接插进这一轮', async () => {
  L = await launch()
  const { page } = L
  await demo(page)
  await say(page, '异步等答')
  const pick = page.locator('.ask-card')
  await expect(pick).toBeVisible()
  // 这一轮还在跑：没有「发送」，有「停下」；按钮照样能点
  await expect(page.getByRole('button', { name: '停下' })).toBeVisible()
  await answerAsk(page, '狗')
  await expect(page.locator('.me').last()).toHaveText('狗')
  await expect(page.locator('.say').last()).toHaveText('你选了：狗')
  await expect(page.locator('.ask-card')).toHaveCount(0)
  const inserted = L.fake.read().filter((x) => x.类 === '插入')
  expect(inserted.map((x) => x.内容)).toEqual(['狗'])
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
})

test('V6f 两条没答的提问：点一条只收一条，另一条还能点', async () => {
  L = await launch()
  const { page } = L
  await demo(page)
  await say(page, '异步两问')
  await expect(page.locator('.ask-card')).toContainText('后面还有 1 个')
  await expect(page.locator('.ask-mark')).toHaveCount(2)
  await answerAsk(page, '猫')
  await expect(page.locator('.me').last()).toContainText('猫')
  await expect(page.locator('.ask-card').getByRole('radio', { name: '蓝色', exact: true })).toBeVisible()
  await expect(page.locator('.ask-mark')).toHaveCount(1)
  // 内部记号不单独占一行
  await expect(page.getByText(/答了题 #/)).toHaveCount(0)
  await answerAsk(page, '蓝色')
  await expect(page.locator('.ask-card')).toHaveCount(0)
  expect(L.fake.read().filter((x) => x.类 === '一轮').map((x) => x.内容)).toEqual(['异步两问', '第一题：猫还是狗？：猫', '蓝色'])
})

test('V6g 点完还没被接受就强退：重开后这题还在', async () => {
  const root = tmp('root')
  const state = tmp('state')
  L = await launch({ root, state, env: { FAKE_CODEX_HOLD_CHOICE: '1' } })
  await demo(L.page)
  await say(L.page, '异步选择')
  await expect(L.page.locator('.ask-card')).toBeVisible()
  await answerAsk(L.page, '红色')
  await expect(L.page.locator('.me').last()).toHaveText('红色')
  L.app.process().kill('SIGKILL')
  L = undefined
  L = await launch({ root, state })
  await expect(L.page.locator('.ask-card')).toBeVisible()
  await expect(L.page.getByText(/答了题 #/)).toHaveCount(0)
})

test('V6l 回答正在发：选项和字都锁住；这时点停下，不发，选的和写的还在', async () => {
  const root = tmp('root')
  const state = tmp('state')
  L = await launch({ root, state })
  await demo(L.page)
  await say(L.page, '异步选择')
  await expect(L.page.locator('.ask-card')).toBeVisible()
  L.app.process().kill('SIGKILL')
  L = undefined
  L = await launch({ root, state, env: { FAKE_CODEX_START_DELAY: '3000' } }) // 重开后接原来的会话很慢：回答还没交出去
  const { page } = L
  const card = askCard(page), box = page.getByLabel('输入框')
  await card.getByRole('radio', { name: '红色' }).click()
  await box.pressSequentially('暗一点')
  await page.locator('.ask-go').click()
  await expect(page.locator('.ask-go')).toHaveText('在发…')
  await card.getByRole('radio', { name: '白色' }).click({ force: true })
  await expect(card.getByRole('radio', { name: '红色' })).toBeChecked()
  await expect(box).toHaveAttribute('readonly', '')
  await page.getByRole('button', { name: '停下' }).click()
  await expect(page.locator('.ask-err')).toContainText('你停下了，这个回答没发出去', BEFORE_FALLBACK)
  await expect(card.getByRole('radio', { name: '红色' })).toBeChecked()
  await expect(box).toHaveValue('暗一点')
  await expect(page.locator('.ask-go')).toBeEnabled()
})

test('V6h 原来的会话接不上：点选项不发到新会话，题还在', async () => {
  const root = tmp('root')
  const state = tmp('state')
  L = await launch({ root, state })
  await demo(L.page)
  await say(L.page, '异步选择')
  await expect(L.page.locator('.ask-card')).toBeVisible()
  L.app.process().kill('SIGKILL')
  L = undefined
  L = await launch({ root, state, env: { FAKE_CODEX_LOSE_THREAD: '1' } })
  const pick = L.page.locator('.ask-card')
  await expect(pick).toBeVisible()
  await answerAsk(L.page, '白色')
  await expect(pick.locator('.ask-err')).toContainText('原来的会话接不上了')
  await expect(pick).toBeVisible()
  expect(L.fake.read().filter((x) => x.类 === '一轮')).toHaveLength(0)
  expect(L.fake.read().filter((x) => x.类 === '开会话')).toHaveLength(0)
})

test('C2 写长期页、进度：资料可见，对话无额外回执；C5 停下', async () => {
  const folder = tmp('memory')
  L = await launch({ root: folder, env: { FAKE_LONG_PAGE: path.join(folder, '员工/演练员工/记忆/长期要记的.md') } })
  const { page, root } = L
  await demo(page)
  await say(page, '演练写偏好')
  await expect(page.locator('.say').last()).toHaveText('好的。')
  await expect(page.locator('.mem')).toHaveCount(0)
  await page.locator('.pill').click()
  await expect(page.getByRole('complementary', { name: '员工资料' })).toContainText('老板喜欢短句')
  await page.locator('.pill').click()
  expect(fs.readFileSync(path.join(root, '员工', '演练员工', '工作记录', '记录.md'), 'utf8')).toContain('记下了老板的偏好')

  await say(page, '慢慢说')
  await expect(page.getByRole('button', { name: '停下' })).toBeVisible()
  const r = await page.evaluate(() => window.crewdeck.send('演练员工', '插一句').then(() => 'ok', (e: Error) => e.message))
  expect(r).toMatch(/还在干活/)
  await page.getByRole('button', { name: '停下' }).click()
  await expect(page.getByText('你让它停下了')).toBeVisible(BEFORE_FALLBACK)
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
})

test('V4 环境里会改地址和钥匙的变量不带给大脑；代理照留', async () => {
  L = await launch({ env: { OPENAI_API_KEY: 'sk-fake', OPENAI_BASE_URL: 'http://evil', ANTHROPIC_BASE_URL: 'http://evil', HTTPS_PROXY: 'http://proxy:1' } })
  await demo(L.page)
  await say(L.page, '你好')
  await expect(L.page.locator('.say').last()).toHaveText('收到：你好')
  const names = L.fake.read().find((x) => x.类 === '环境')!.名字 as string[]
  for (const k of ['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'ANTHROPIC_BASE_URL', 'CREWDECK_HOME', 'CREWDECK_TEST']) expect(names).not.toContain(k)
  expect(names).toContain('HTTPS_PROXY')
  expect(logLines(path.join(L.root, '员工', '演练员工')).length).toBeGreaterThan(2)
})

test('R16 联网的卡写出地址、它没给「只这一次」就只有拒绝；保密题输入框不显示字、记录里不记原文；改名写出去哪', async () => {
  L = await launch()
  const { page, root } = L
  await demo(page)
  await say(page, '联网')
  const card = page.locator('.card-ask')
  await expect(card).toContainText('要联网：https example.invalid')
  await expect(card).toContainText('另外要的权限')
  await expect(card.getByRole('button', { name: '允许这一次' })).toHaveCount(0)
  await card.getByRole('button', { name: '拒绝' }).click()
  await expect(page.locator('.say').last()).toContainText('decline')

  await say(page, '保密')
  const q = page.locator('.ask-card'), secret = page.getByLabel('输入框')
  await expect(secret).toHaveAttribute('type', 'password')
  await expect(q).toContainText('沿用上次那个')
  await secret.fill('SyntheticPin99')
  await secret.press('Enter')
  await expect(page.locator('.me').last()).toHaveText('已填，不显示')
  await expect(page.locator('textarea[aria-label="输入框"]')).toHaveValue('')
  const raw = fs.readFileSync(path.join(root, '员工', '演练员工', '对话', '0001.jsonl'), 'utf8')
  expect(raw).not.toContain('SyntheticPin99')

  await say(page, '改名')
  await expect(page.locator('.card-ask')).toContainText('改名到 /演练项目/new.txt')
  await expect(page.locator('.card-ask')).toContainText('只显示了开头一段')
})

test('R16b 保密题的回答，员工照念一遍也不进对话：短口令、选了再补充的都算', async () => {
  L = await launch({ env: { FAKE_CODEX_ECHO: '1' } })
  const { page, root } = L
  await demo(page)
  for (const [pin, old] of [['739', false], ['Kx82', true]] as const) {
    await say(page, '保密')
    await expect(page.getByLabel('输入框')).toHaveAttribute('type', 'password')
    if (old) await askCard(page).getByRole('radio', { name: /用旧的/ }).click()
    await page.getByLabel('输入框').pressSequentially(pin)
    await page.getByLabel('输入框').press('Enter')
    await expect(page.locator('.say').last()).toHaveText('好，口令是 ［已打码］ ，记住了')
  }
  const raw = fs.readFileSync(path.join(root, '员工', '演练员工', '对话', '0001.jsonl'), 'utf8')
  // 卡的随机编号和时间里可能正好有 739，先去掉再找
  const said = raw.replace(/"卡":"[0-9a-f-]{36}"|"时间":"[^"]*"/g, '')
  expect(said).toContain('已打码')
  expect(said).not.toMatch(/739|Kx82/)
})

test('R17 正常关掉时已经看到的半截话也记下', async () => {
  const root = tmp('root')
  const state = tmp('state')
  L = await launch({ root, state })
  await demo(L.page)
  await say(L.page, '慢慢说')
  await expect(L.page.locator('.say.live')).toContainText('第2句')
  await L.app.close()
  L = await launch({ root, state })
  await expect(L.page.locator('.say').filter({ hasText: '第2句' })).toContainText('（没说完）')
  await expect(L.page.locator('.log').getByText('这一轮被打断了')).toBeVisible()
})

test('M5 大脑面板里选模型和思考等级：标签上看得到，下一句按选的起；重开 Crewdeck 还记得；核对实际在用的模型', async () => {
  const root = tmp('root')
  const state = tmp('state')
  L = await launch({ root, state })
  const { page } = L
  await demo(page)
  await say(page, '你好')
  await expect(page.locator('.say').last()).toHaveText('收到：你好')
  await page.getByRole('button', { name: '大脑' }).click()
  const pop = page.getByRole('dialog', { name: '大脑详情' })
  await expect.poll(() => demoBadge(page)).toMatchObject({ 模型: 'gpt-fake-default' }) // 实际在用（它开会话时回的）
  // 没选模型：思考等级只列它默认那个模型（Fake Big）能用的，不把别的模型的合进来
  await expect(pop.getByLabel('思考等级').locator('option')).toHaveText(['跟随默认', '低', '中', '高'])
  // 选了一个没列任何等级的模型：一个都不给选
  await pop.getByLabel('模型').selectOption('gpt-fake-noeffort')
  await expect(pop.getByLabel('思考等级').locator('option')).toHaveText(['由模型自动决定'])
  await pop.getByLabel('模型').selectOption('gpt-fake-mini')
  await expect(pop.getByLabel('思考等级').locator('option')).toHaveText(['跟随默认', '低']) // 这个模型只能用 low
  await pop.getByLabel('思考等级').selectOption('low')
  await expect(page.getByRole('button', { name: '大脑' })).toContainText('Fake Mini · 低')
  await page.getByRole('button', { name: '大脑' }).click()
  await say(page, '换了吗')
  await expect(page.locator('.say').last()).toHaveText('收到：换了吗')
  const opened = L.fake.read().filter((x) => x.类 === '开会话' || x.类 === '接会话')
  expect(opened.map((x) => x.类)).toEqual(['开会话'])
  expect(L.fake.read().filter((x) => x.类 === '一轮').at(-1)!.参数).toMatchObject({ model: 'gpt-fake-mini', effort: 'low' })
  await L.app.close()
  L = await launch({ root, state })
  await L.page.locator('.emp[data-emp="演练员工"]').click()
  await expect(L.page.getByRole('button', { name: '大脑' })).toContainText('Fake Mini · 低')
  // 换成一个不支持 low 以外的模型再换回来：不支持的思考等级回落并提示
  await L.page.getByRole('button', { name: '大脑' }).click()
  const pop2 = L.page.getByRole('dialog', { name: '大脑详情' })
  await pop2.getByLabel('思考等级').selectOption('low')
  await pop2.getByLabel('模型').selectOption('gpt-fake-big')
  await expect(pop2.getByLabel('思考等级')).toHaveValue('low') // big 也支持 low：留着
  await pop2.getByLabel('思考等级').selectOption('high')
  await pop2.getByLabel('模型').selectOption('gpt-fake-mini')
  await expect(pop2.getByLabel('思考等级')).toHaveValue('low') // mini 仅支持低档
})

test('M6 启用 DeepSeek Harness 后可以直接选官方模型和思考等级', async () => {
  L = await launch()
  const { page } = L
  await demo(page)
  await page.getByRole('button', { name: '大脑' }).click()
  await page.getByRole('button', { name: '换成 DeepSeek Harness' }).click()
  await confirmBrainSwitch(page)
  await expect(page.getByRole('button', { name: '大脑' })).toContainText('DeepSeek Harness')
  await page.getByRole('button', { name: '大脑' }).click()
  const panel = page.getByRole('dialog', { name: '大脑详情' })
  await expect(panel.getByLabel('模型')).toBeVisible()
  await expect(panel.getByLabel('思考等级')).toBeVisible()
})

test('M7 大脑还没起（设置要过目）时，面板写清什么时候能选模型和思考等级', async () => {
  const root = tmp('root')
  const dir = path.join(root, '员工', '新人')
  fs.cpSync(path.join(path.dirname(FAKE_CODEX), '..', '..', 'templates', '空白员工'), dir, { recursive: true })
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, '员工.json'), 'utf8'))
  fs.writeFileSync(path.join(dir, '员工.json'), JSON.stringify({ ...cfg, 名字: '新人', 主脑: 'claude', 能换成: [], 工作目录: '{根}/项目' }))
  fs.mkdirSync(path.join(root, '项目'), { recursive: true })
  L = await launch({ root })
  const { page } = L
  await page.locator('.emp[data-emp="新人"]').click()
  await page.getByRole('button', { name: '大脑' }).click()
  const panel = page.getByRole('dialog', { name: '大脑详情' })
  await expect(panel).toContainText('看过它的设定、它起来以后在这里选')
  await expect(panel.getByRole('button', { name: '换成 Codex' })).toBeVisible()
  await expect(panel.getByRole('button', { name: '换成 DeepSeek Harness' })).toBeVisible()
  await expect(panel.getByRole('button', { name: '换成 Codex' })).toBeDisabled()
})
