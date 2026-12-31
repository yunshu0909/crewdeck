import { expect, test, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { acceptGuard } from '../../src/main/employees/guard'
import { BRAIN_UP, config, launch, openSettings, seedEmployee, tmp, type Launched } from './helpers'

let L: Launched
test.afterEach(async () => { await L?.app.close() })
const variable = 'VOICE_API_KEY'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
async function shot(page: Page, name: string) {
  if (process.env.KEY_SHOTS) await page.screenshot({ path: path.join(process.env.KEY_SHOTS, name + '.png') })
}
async function setup(brain = 'codex', stateOfKey: 'denied' | 'missing' | undefined = undefined, colleague = false) {
  const root = tmp('keys')
  const state = tmp('state')
  if (stateOfKey) fs.writeFileSync(path.join(state, 'API密钥.json'), JSON.stringify([{ name: '语音服务', variable, time: Date.now(), tail: '' }]))
  fs.mkdirSync(path.join(root, '演练项目'))
  seedEmployee(root, '小林', config({ 名字: '小林', 主脑: brain, 能换成: [] }), '我是小林')
  acceptGuard({ root, state }, '小林')
  if (colleague) {
    seedEmployee(root, '同事', config({ 名字: '同事' }), '我是同事')
    acceptGuard({ root, state }, '同事')
  }
  L = await launch({ root, state, env: stateOfKey === 'denied' ? { CREWDECK_TEST_KEY_DENIED: variable } : {} })
  await L.page.locator('[data-emp="小林"]').first().click()
  await expect(L.page.getByLabel('输入框')).toBeVisible()
  return L.page
}
async function tab() {
  const s = await openSettings(L)
  if (!await button(s, 'API 密钥').count()) await shot(s, '改前-设置')
  await expect(button(s, 'API 密钥')).toBeVisible()
  await button(s, 'API 密钥').click()
  return s
}
async function send(page: Page, text: string) {
  await page.getByLabel('输入框').fill(text)
  await page.getByLabel('输入框').press('Enter')
}
async function add(s: Page, value: string) {
  await button(s, '＋ 添加密钥').click()
  await s.getByLabel('名称', { exact: true }).fill('语音服务')
  await s.getByLabel('变量名', { exact: true }).fill(variable)
  await s.locator('input[type=password]').fill(value)
  await button(s, '保存').click()
  await expect(s.locator('input[type=password]')).toHaveCount(0)
}

test('设置校验、忙时换密钥、打码和确认删除', async () => {
  const page = await setup()
  const s = await tab()
  const secret = randomUUID()
  await add(s, secret)
  await expect(s.getByText('你加的')).toBeVisible()
  expect((await s.locator('.sw-main').innerText()).includes(secret.slice(-4))).toBe(true)
  await button(s, '＋ 添加密钥').click()
  await s.getByLabel('名称', { exact: true }).fill('另一把')
  for (const name of ['', '1ST', 'A B', 'PATH', 'HOME', 'NODE_OPTIONS', 'ANTHROPIC_API_KEY', variable]) {
    await s.getByLabel('变量名', { exact: true }).fill(name)
    await s.locator('input[type=password]').fill(randomUUID())
    await button(s, '保存').click()
    await expect(s.getByRole('alert')).toContainText(/变量名|已有/)
  }
  await button(s, '取消').click()
  await send(page, '演练密钥回声')
  await expect(page.locator('.say').last()).toContainText('••••（已打码）')
  await send(page, '演练等待换钥匙')
  await expect(button(page, '停下')).toBeVisible()
  await button(s, '换密钥').click()
  await expect(s.locator('input[type=password]')).toHaveValue('')
  await s.locator('input[type=password]').fill(randomUUID().slice(0, 4))
  await button(s, '保存').click()
  await expect(s.getByText('闲下来时接上')).toBeVisible()
  await shot(s, '改后-忙时换密钥')
  fs.writeFileSync(path.join(L.fake.mark, '允许收工'), '')
  await expect(page.locator('.say').last()).toContainText('带着旧环境收工')
  await send(page, '演练短值')
  await expect(page.locator('.say').last()).toHaveText('已切换')
  await expect(s.getByText('闲下来时接上')).toHaveCount(0)
  await expect(s.getByText('••••', { exact: true })).toBeVisible()
  await s.emulateMedia({ colorScheme: 'dark' })
  await button(s, '＋ 添加密钥').click()
  await shot(s, '改后-深色添加')
  await button(s, '取消').click()
  await button(s, '删除').click()
  await button(s, '取消').click()
  await button(s, '删除').click()
  await button(s, '确认删除').click()
  await expect(s.getByText(variable)).toHaveCount(0)
  await send(page, '演练密钥回声')
  await expect(page.locator('.say').last()).toHaveText('没有变量')
  for (const dir of [L.root, L.state]) {
    for (const file of fs.readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
      const p = path.join(dir, file)
      if (!file.startsWith('electron') && fs.statSync(p).isFile()) expect(fs.readFileSync(p).includes(secret)).toBe(false)
    }
  }
  expect(L.logs.join('').includes(secret)).toBe(false)
})

test('员工请存、替换提醒、不存和关窗续话', async () => {
  const page = await setup('codex', undefined, true)
  await send(page, '演练请存')
  const field = page.locator('input[type=password]')
  await expect(field).toBeVisible()
  const todo = page.locator('.todo-row', { hasText: '存密钥' })
  await expect(todo.locator('.todo-what')).toHaveText('语音服务 · VOICE_API_KEY')
  await page.locator('[data-emp="同事"]').click()
  await expect(field).toHaveCount(0)
  await todo.click()
  await expect(page.locator('.pill')).toHaveText('小林')
  await expect(field).toBeInViewport()
  await shot(page, '改后-请存')
  await field.fill(randomUUID().slice(0, 4))
  await button(page, '存好').click()
  await expect(page.getByText('已存：语音服务 · VOICE_API_KEY · •••• · 所有员工可用', { exact: true })).toBeVisible()
  await expect(page.locator('.say').last()).toHaveText('变量已接上')
  await expect(todo).toHaveCount(0)
  await shot(page, '改后-回执')
  const s = await tab()
  await expect(s.getByText('小林请你存的')).toBeVisible()
  await shot(s, '改后-设置')
  await s.close()
  await send(page, '演练请存')
  await expect(page.getByText('已有一把 语音服务，存好会替换')).toBeVisible()
  await expect(todo).toHaveCount(1)
  await button(page, '不存').click()
  await expect(todo).toHaveCount(0)
  await expect(page.locator('.say').last()).toHaveText('收到：老板没存')
  await send(page, '演练请存')
  await expect(field).toBeVisible()
  await expect(todo).toHaveCount(1)
  await L.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('index.html'))!.close())
  await expect(field).toHaveCount(0)
  await expect(todo).toHaveCount(0)
  await expect(page.locator('.say').filter({ hasText: '收到：老板没存' })).toHaveCount(2)
})

for (const brain of ['codex', 'dsh', 'claude', 'agy']) test(brain + ' 真起替身进程接上变量', async () => {
  const page = await setup(brain)
  const s = await tab()
  await add(s, randomUUID())
  await send(page, '你好')
  await expect.poll(() => L.fake.read().some(row => (Array.isArray(row.环境) ? row.环境 : Array.isArray(row.名字) ? row.名字 : []).includes(variable)), BRAIN_UP).toBe(true)
})

test('拒绝读取后可重试，员工照常干活', async () => {
  const page = await setup('codex', 'denied')
  const s = await tab()
  await button(s, '读不出，点重试').click()
  await expect(s.getByRole('alert')).toContainText('读不出')
  await expect(button(s, '换密钥')).toHaveCount(0)
  await expect(button(s, '移除失效登记')).toHaveCount(0)
  await shot(s, '改后-读不出')
  await send(page, '演练密钥回声')
  await expect(page.locator('.say').last()).toHaveText('没有变量')
})

test('失效登记可重存，再次丢失可取消或确认移除并重新添加', async () => {
  const page = await setup('codex', 'missing')
  let s = await tab()
  const notice = '钥匙串里已找不到这把密钥（登记已失效）'
  await expect(s.getByText(notice)).toBeVisible()
  await expect(button(s, '读不出，点重试')).toHaveCount(0)
  await shot(s, '登记失效')
  await button(s, '换密钥').click()
  await s.locator('input[type=password]').fill(randomUUID().slice(0, 4))
  await button(s, '保存').click()
  await expect(s.getByText(notice)).toHaveCount(0)
  await send(page, '演练短值')
  await expect(page.locator('.say').last()).toHaveText('已切换')
  await shot(s, '重存恢复')

  // 复用临时清单重启，内存钥匙串清空，模拟同一条目再次丢失。
  const { root, state } = L
  await L.app.close()
  L = await launch({ root, state })
  s = await tab()
  await expect(s.getByText(notice)).toBeVisible()
  await button(s, '移除失效登记').click()
  await button(s, '取消').click()
  await expect(s.getByText(notice)).toBeVisible()
  await button(s, '移除失效登记').click()
  await shot(s, '移除确认')
  await button(s, '确认移除').click()
  await expect(s.getByText(variable)).toHaveCount(0)
  await add(s, randomUUID())
  await expect(button(s, '删除')).toBeVisible()
  await expect(s.getByText(notice)).toHaveCount(0)
})
