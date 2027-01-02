import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { BEFORE_FALLBACK, config, launch, logLines, seedEmployee, tmp, type Launched } from './helpers'

// 同一个员工原地新开对话（被换掉当场知道那半在 model-swap.e2e.ts；定稿 specs/模型提示与新开对话/定稿/）

let app: Launched | undefined
test.afterEach(async () => {
  await app?.app.close().catch(() => undefined)
  app = undefined
})
const pill = (page: Page) => page.getByRole('button', { name: '大脑', exact: true })
const box = (page: Page) => page.getByLabel('输入框')
const top = (page: Page) => page.locator('.top').getByRole('button', { name: '新开对话' })
const line = (page: Page) => page.locator('.new-chat-line')
const SHOTS = process.env.CREWDECK_SHOTS
const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }) }

async function start(over: { root?: string; state?: string; fakeDir?: string; name?: string } = {}) {
  const root = over.root ?? tmp('root')
  const state = over.state ?? tmp('state')
  const dir = path.join(root, '员工', '演练员工')
  if (!over.root) {
    seedEmployee(root, '演练员工', config({ 名字: over.name ?? '演练员工', 主脑: 'claude', 能换成: ['codex'] }), '我是演练员工，负责试做一件小事。')
    fs.writeFileSync(path.join(dir, '大脑设置.json'), JSON.stringify({ claude: { 模型: 'opus' } }))
    acceptGuard({ root, state }, '演练员工')
  }
  app = await launch({ root, state, ...(over.fakeDir ? { fakeDir: over.fakeDir } : {}), env: {
    CLAUDE_CONFIG_DIR: tmp('claude-config'), FAKE_CLAUDE_REPORT_MODEL: 'claude-opus-5-6',
    FAKE_CLAUDE_SWAP: 'claude-opus-5-6>claude-opus-5-5,claude-opus-5-5>claude-opus-5'
  } })
  return { ...app, dir }
}
async function say(page: Page, text: string) {
  await box(page).fill(text)
  await box(page).press('Enter')
  await expect(page.locator('.say').last()).toHaveText(`收到：${text}`)
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
}

test('动-01 被换掉后，从大脑面板里也能新开：新的一段用回你选的', async () => {
  const { page } = await start()
  await say(page, '触发拦截')
  await expect(pill(page)).toContainText('已降级')
  await pill(page).click()
  const panel = page.getByRole('dialog', { name: '大脑详情' })
  await panel.getByRole('button', { name: '新开对话' }).click()
  await expect(panel).toBeHidden()
  await expect(line(page)).toHaveText('新对话 · 上面聊的它不再记得，记录都还在 · 撤回')
  await expect(pill(page)).toContainText('Opus 5.6')
  await expect(pill(page)).not.toContainText('已降级')
})

test('动-02 新开、撤回、再新开、发第一句：草稿还在，撤回接回原来那段，新的一段从头聊', async () => {
  const { page, fake, dir } = await start()
  await expect(box(page)).toBeVisible()
  await expect(top(page)).toHaveCount(0)
  await say(page, '暗号是蓝鲸，触发拦截')
  await box(page).fill('没发的半句话')
  await page.locator('.marker', { hasText: '被安全检查拦下' }).getByRole('button', { name: '新开对话' }).click()
  await expect(line(page)).toContainText('撤回')
  await expect(box(page)).toHaveValue('没发的半句话')
  await expect(top(page)).toBeDisabled()
  await expect(top(page)).toHaveAttribute('title', '已经是新对话了')
  await shot(page, '新开待发')
  await line(page).getByRole('button', { name: '撤回' }).click()
  await expect(line(page)).toHaveCount(0)
  await expect(box(page)).toHaveValue('没发的半句话')
  // 回到被换过的那段：胶囊和小字里的入口都回来，等预热报过模型也不变
  const back = async () => {
    await expect(pill(page)).toContainText('Opus 5.5')
    await expect(pill(page)).toContainText('已降级')
    await expect(page.locator('.marker', { hasText: '被安全检查拦下' }).getByRole('button', { name: '新开对话' })).toHaveCount(1)
  }
  await back()
  await page.waitForTimeout(1500)
  await back()
  await say(page, '接着原来的')
  const turns = () => fake.read().filter((x) => x.类 === '一轮')
  expect(turns().at(-1)!.会话).toBe(turns()[0]!.会话)
  await top(page).click()
  await expect(line(page)).toContainText('撤回')
  await say(page, '从头聊')
  await expect(line(page)).toHaveText('新对话 · 上面聊的它不再记得，记录都还在')
  await expect(top(page)).toBeEnabled()
  const last = turns().at(-1)!
  expect(last.会话).not.toBe(turns()[0]!.会话)
  expect(JSON.stringify(last)).not.toContain('蓝鲸')
  expect(logLines(dir).join('')).toContain('蓝鲸')
  await say(page, '触发拦截')
  await expect(page.locator('.marker', { hasText: '被安全检查拦下' })).toHaveCount(2)
  await expect(page.locator('.marker', { hasText: '被安全检查拦下' }).getByRole('button')).toHaveCount(1)
  await shot(page, '新对话里又被换')
})

test('动-02 1a 在干活时不能新开；窗口最小时不和名字打架', async () => {
  const { page, app: electron } = await start({ name: '名字特别特别长的一位演练员工同事' })
  await say(page, '你好')
  await box(page).fill('慢慢做')
  await box(page).press('Enter')
  await expect(page.locator('.say').last()).toContainText('第1句')
  await expect(top(page)).toBeDisabled()
  await expect(top(page)).toHaveAttribute('title', '这一轮结束后才能新开')
  await page.getByRole('button', { name: '停下' }).click()
  await expect(top(page)).toBeEnabled(BEFORE_FALLBACK)
  const b = (await top(page).boundingBox())!
  const bar = (await page.locator('.top').boundingBox())!
  expect(b.height).toBe(28)
  expect(Math.round(bar.x + bar.width - b.x - b.width)).toBe(16)
  // 缩到最小的窗口：按钮和名字不重叠
  await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(904, 620))
  await expect.poll(async () => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(904)
  const name = (await page.locator('.top .pill').boundingBox())!
  const small = (await top(page).boundingBox())!
  expect(small.x - name.x - name.width).toBeGreaterThan(8)
  await shot(page, '窄窗')
})

test('规-04 点了新开就关软件：再开还能撤回，撤回后接着原来那段', async () => {
  const first = await start()
  await say(first.page, '暗号是蓝鲸')
  await top(first.page).click()
  await expect(line(first.page)).toContainText('撤回')
  const { root, state } = first
  const fakeDir = path.dirname(first.fake.log)
  await first.app.close()
  const { page, fake } = await start({ root, state, fakeDir })
  await expect(line(page)).toContainText('撤回')
  await expect(top(page)).toBeDisabled()
  await line(page).getByRole('button', { name: '撤回' }).click()
  await expect(line(page)).toHaveCount(0)
  await say(page, '接着聊')
  const turns = fake.read().filter((x) => x.类 === '一轮')
  expect(turns.at(-1)!.会话).toBe(turns[0]!.会话)
})

test('上一段没发成的那句新开后没有「重试」；没答的两道题收起时程序坞数字也收，撤回都回来', async () => {
  const root = tmp('root'), state = tmp('state'), log = path.join(tmp('notify'), 'log.jsonl')
  seedEmployee(root, '演练员工', config({ 名字: '演练员工', 主脑: 'codex', 工作目录: '{根}/项目' }), '我是演练员工。')
  fs.mkdirSync(path.join(root, '项目'), { recursive: true })
  acceptGuard({ root, state }, '演练员工')
  app = await launch({ root, state, env: { CREWDECK_NOTIFY_LOG: log } })
  const { page, fake } = app
  const dock = () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { 程序坞?: number }).filter((x) => x.程序坞 !== undefined).at(-1)?.程序坞
  await box(page).fill('蓝鲸旧段方案')
  await box(page).press('Enter')
  await expect(page.locator('.say').last()).toContainText('蓝鲸旧段方案')
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
  await box(page).fill('接着说 通知接不上')
  await box(page).press('Enter')
  const retry = page.getByRole('button', { name: '重试' })
  await expect(retry).toHaveCount(1)
  await top(page).click()
  await expect(line(page)).toContainText('撤回')
  await expect(retry).toHaveCount(0)
  await expect(page.evaluate(() => window.crewdeck.retry('演练员工'))).rejects.toThrow('另一段对话')
  // 反过来：新段没发成的那句，自己这段里能重试，撤回后不能重试进原来那段
  await box(page).fill('乙项目方案 通知接不上')
  await box(page).press('Enter')
  await expect(retry).toHaveCount(1)
  await line(page).getByRole('button', { name: '撤回' }).click()
  await expect(line(page)).toHaveCount(0)
  await expect(retry).toHaveCount(0)
  await top(page).click()
  await expect(line(page)).toContainText('撤回')
  await box(page).fill('现在从头来')
  await box(page).press('Enter')
  await expect(line(page)).not.toContainText('撤回')
  await expect(page.locator('.say').last()).toContainText('现在从头来')
  expect(JSON.stringify(fake.read().at(-1))).not.toContain('蓝鲸')
  await box(page).fill('异步两问')
  await box(page).press('Enter')
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
  await expect.poll(dock).toBe(2)
  await top(page).click()
  await expect(line(page).last()).toContainText('撤回')
  await expect.poll(dock).toBe(0)
  await line(page).last().getByRole('button', { name: '撤回' }).click()
  await expect.poll(dock).toBe(2)
})
