import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, launch, seedEmployee, tmp, type Launched } from './helpers'

// 模型被自动换掉当场知道（定稿 specs/模型提示与新开对话/定稿/；新开对话那半在 new-chat.e2e.ts）

let app: Launched | undefined
test.afterEach(async () => {
  await app?.app.close().catch(() => undefined)
  app = undefined
})
const pill = (page: Page) => page.getByRole('button', { name: '大脑', exact: true })
const box = (page: Page) => page.getByLabel('输入框')
const swapped = (page: Page) => page.locator('.marker', { hasText: '被安全检查拦下' })
const SHOTS = process.env.CREWDECK_SHOTS
const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }) }

async function start(over: { root?: string; state?: string; fakeDir?: string; pick?: { 模型?: string; 思考?: string }; models?: unknown[] } = {}) {
  const root = over.root ?? tmp('root')
  const state = over.state ?? tmp('state')
  if (!over.root) {
    seedEmployee(root, '演练员工', config({ 名字: '演练员工', 主脑: 'claude', 能换成: ['codex'] }), '我是演练员工，负责试做一件小事。')
    fs.writeFileSync(path.join(root, '员工', '演练员工', '大脑设置.json'), JSON.stringify({ claude: over.pick ?? { 模型: 'opus' } }))
    acceptGuard({ root, state }, '演练员工')
  }
  const list = path.join(state, '假列表.json')
  if (over.models) fs.writeFileSync(list, JSON.stringify(over.models))
  app = await launch({ root, state, ...(over.fakeDir ? { fakeDir: over.fakeDir } : {}), env: {
    CLAUDE_CONFIG_DIR: tmp('claude-config'), FAKE_CLAUDE_REPORT_MODEL: 'claude-opus-5-6',
    FAKE_CLAUDE_SWAP: 'claude-opus-5-6>claude-opus-5-5,claude-opus-5-5>claude-opus-5',
    ...(over.models ? { FAKE_CLAUDE_LIST: '1', FAKE_CLAUDE_MODELS_FILE: list } : {})
  } })
  return app
}
async function say(page: Page, text: string) {
  await box(page).fill(text)
  await box(page).press('Enter')
  await expect(page.locator('.say').last()).toHaveText(`收到：${text}`)
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
}

test('聊着聊着被换掉：对话里当场说，胶囊标已降级，面板还是你选的；关掉再开，那行小字还在', async () => {
  const first = await start()
  const { page } = first
  await say(page, '你好')
  await expect(pill(page)).toContainText('Opus 5.6')
  await expect(pill(page)).not.toContainText('已降级')
  await say(page, '小帮手被拦')
  await expect(swapped(page)).toHaveCount(0)
  await say(page, '触发拦截')
  await expect(swapped(page)).toHaveText('Opus 5.6 被安全检查拦下，从这里起换成 Opus 5.5 回答 · 新开对话')
  // 小字在你那句之后、它的回答之前
  const order = await page.locator('[data-seq]').evaluateAll((els) => els.map((e) => e.textContent ?? ''))
  const at = order.findIndex((x) => x.includes('被安全检查拦下'))
  expect(order.slice(0, at).some((x) => x.includes('触发拦截') && !x.includes('收到'))).toBe(true)
  expect(order.slice(at).some((x) => x.includes('收到：触发拦截'))).toBe(true)
  await expect(pill(page)).toContainText('Opus 5.5')
  await expect(pill(page)).toContainText('已降级')
  await shot(page, '被换以后')
  await pill(page).click()
  const panel = page.getByRole('dialog', { name: '大脑详情' })
  await expect(panel.getByLabel('模型', { exact: true })).toHaveValue('opus')
  await expect(panel.getByLabel('模型', { exact: true }).locator('option:checked')).toHaveText('Opus 5.6')
  await expect(panel.locator('.brain-slot')).toHaveText('你选的 Opus 5.6 被安全检查拦下，这段对话现在用 Opus 5.5。新开对话会从 Opus 5.6 开始。')
  await expect(panel.getByText('下一句起生效')).toHaveCount(0)
  await shot(page, '面板')
  // 「Opus」这个简称记着的仍是你选的那版，不被降级带歪（别的员工也照它显示）
  expect(JSON.parse(fs.readFileSync(path.join(first.state, 'Claude模型版本.json'), 'utf8')).版本.opus).toBe('claude-opus-5-6')
  await page.keyboard.press('Escape')
  await say(page, '再触发拦截')
  await expect(swapped(page)).toHaveCount(2)
  await expect(swapped(page).last()).toHaveText('Opus 5.5 被安全检查拦下，从这里起换成 Opus 5 回答 · 新开对话')
  await expect(pill(page)).toContainText('Opus 5')
  await expect(pill(page)).toContainText('已降级')
  // 自己改选别的：不再算被换
  await pill(page).click()
  await panel.getByLabel('模型', { exact: true }).selectOption('sonnet')
  await page.keyboard.press('Escape')
  await expect(pill(page)).toContainText('Sonnet')
  await expect(pill(page)).not.toContainText('已降级')
  // 还没发下一句，列表里那一项仍写它自己的版本
  await pill(page).click()
  await expect(panel.getByLabel('模型', { exact: true }).locator('option[value="opus"]')).toHaveText('Opus 5.6')
  await page.keyboard.press('Escape')
  const { root, state } = first, fakeDir = path.dirname(first.fake.log)
  await first.app.close()
  const again = await start({ root, state, fakeDir })
  await expect(swapped(again.page)).toHaveCount(2)
})

const model = (value: string, resolvedModel: string, levels = ['low', 'medium', 'high']) =>
  ({ value, resolvedModel, displayName: resolvedModel, supportsEffort: true, supportedEffortLevels: levels })

for (const [what, pick, levels, text] of [
  ['模型', { 模型: 'fable' }, undefined, '这个模型已下架，先用默认的 Opus 5.6，它被安全检查拦下，这段对话现在用 Opus 5.5。'],
  ['思考等级', { 模型: 'opus', 思考: 'high' }, ['low'], '这个思考等级已下架，先用默认的。你选的 Opus 5.6 被安全检查拦下，这段对话现在用 Opus 5.5。'],
  ['没选模型', {}, undefined, '默认的 Opus 5.6 被安全检查拦下，这段对话现在用 Opus 5.5。新开对话会从 Opus 5.6 开始。']
] as const) {
  test(`${what}：${what === '没选模型' ? '跟随默认时' : '原来选的已下架，又'}被换掉，胶囊和面板都说清实际用哪个`, async () => {
    const { page } = await start({ pick, models: [model('default', 'claude-opus-5-6', levels as string[] | undefined), model('opus', 'claude-opus-5-6', levels as string[] | undefined), model('sonnet', 'claude-sonnet-5-2')] })
    await say(page, '触发拦截')
    await expect(swapped(page)).toHaveText('Opus 5.6 被安全检查拦下，从这里起换成 Opus 5.5 回答 · 新开对话')
    await expect(pill(page)).toContainText('Opus 5.5')
    await expect(pill(page)).toContainText('已降级')
    await pill(page).click()
    const slot = page.getByRole('dialog', { name: '大脑详情' }).locator('.brain-slot')
    await expect(slot).toHaveText(text)
    // 两行放得下，不用滚
    expect(await slot.evaluate((e) => e.scrollHeight - e.clientHeight)).toBeLessThanOrEqual(0)
    await shot(page, `面板-${what}`)
  })
}
