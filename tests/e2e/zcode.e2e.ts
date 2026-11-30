import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, FAKE_CODEX, launch, logLines, REPO, seedEmployee, tmp, type Launched } from './helpers'

const fakeZCode = path.join(REPO, 'tests', 'fakes', 'fake-zcode.mjs')
const fakeOption = { CREWDECK_BRAIN_ZCODE: fakeZCode }
let app: Launched | undefined
test.afterEach(async () => { await app?.app.close(); app = undefined })

async function send(page: Page, text: string) {
  const box = page.getByLabel('输入框')
  await box.fill(text)
  await page.getByRole('button', { name: '发送', exact: true }).click()
}

async function say(page: Page, text: string) {
  await send(page, text)
  await expect(page.locator('.say').last()).toContainText('收到：' + text)
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
}

async function choose(page: Page, name: string) {
  const menu = page.getByRole('button', { name: '大脑', exact: true })
  await menu.click()
  const pick = page.getByRole('button', { name: '换成 ' + name, exact: true })
  await expect(pick).toBeVisible({ timeout: 3000 })
  await pick.click()
  await expect(menu).toContainText(name, { timeout: 3000 })
}

const turns = (app: Launched) => app.fake.read().filter((l) => l.类 === 'ZCode')

test('旧员工换到 ZCode，读到实际模型，带交接并用同一会话续聊，换回 Codex 仍交接', async () => {
  app = await launch({ env: fakeOption })
  const { page, state } = app
  await page.getByRole('button', { name: '建演练员工' }).click()
  await say(page, '换脑前的原话')
  await choose(page, 'ZCode')
  const menu = page.getByRole('button', { name: '大脑', exact: true })
  await expect(menu).toHaveText('ZCode ▾')
  await menu.click()
  await expect(page.getByRole('dialog', { name: '大脑详情' })).toContainText('照 ZCode 自己的设置')
  await expect(page.getByLabel('模型', { exact: true })).toHaveCount(0)
  await expect(page.getByLabel('思考等级', { exact: true })).toHaveCount(0)
  await menu.click()
  const attachment = path.join(tmp('zcode-attachment'), '样本.txt')
  fs.writeFileSync(attachment, '临时样本')
  await page.getByLabel('选择文件').setInputFiles(attachment)
  await send(page, '两个内部回合')
  await expect(page.locator('.say').last()).toHaveText('第二段收尾')
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
  await expect(page.locator('.say').getByText('第二段收尾', { exact: true })).toHaveCount(1)
  await expect(menu).toContainText('deepseek-v4.1-flash-1017')
  const first = turns(app)[0]!
  expect(first.prompt).toContain('换脑前的原话')
  expect(first.prompt).toContain(attachment)
  const args = first.args as string[]
  expect(args).toEqual(expect.arrayContaining(['--cwd', expect.any(String), '--mode', 'yolo', '--output-format', 'stream-json']))
  expect(fs.realpathSync(args[args.indexOf('--cwd') + 1]!)).toBe(first.cwd)
  expect(String(first.data).startsWith(state + path.sep)).toBe(true)
  expect(first.db).toBe(path.join(String(first.data), '会话.sqlite'))
  expect(first.databaseAlias).toBe(first.db)
  expect(first.provider).toMatch(/home\/\.zcode\/v2\/provider_config\.json$/)
  await say(page, '--version')
  await say(page, '/help')
  await say(page, '无模型')
  await expect(menu).toHaveText('ZCode ▾')
  const second = turns(app)[1]!
  expect(second.resume).toBe(first.sessionId)
  expect(second.pid).not.toBe(first.pid)
  expect(second.prompt).not.toContain('换脑前的原话')
  await expect(page.locator('.say').getByText('收到：两个内部回合', { exact: true })).toHaveCount(1)
  await expect(page.getByText('这段不显示')).toHaveCount(0)
  await choose(page, 'Codex')
  await say(page, '换回来')
  const returned = app.fake.read().findLast((l) => l.类 === '开会话' && !(l.参数 as { ephemeral?: boolean }).ephemeral)
  expect((returned?.参数 as { developerInstructions?: string })?.developerInstructions).toContain('ZCode → Codex')
})

test('首轮有会话号后停止，重启接回，临时故障保留会话，缺失才新开交接', async () => {
  const root = tmp('zcode-root')
  const state = tmp('zcode-state')
  const fakeDir = tmp('zcode-fake')
  const dir = seedEmployee(root, '员工甲', config({ 名字: '员工甲', 主脑: 'zcode' }), '只做测试。')
  acceptGuard({ root, state }, '员工甲')
  const options = { root, state, fakeDir, env: fakeOption }
  app = await launch(options)
  let page = app.page
  await page.getByRole('button', { name: /员工甲/ }).first().click()
  const menu = page.getByRole('button', { name: '大脑', exact: true })
  await expect(menu).toContainText('ZCode', { timeout: 3000 })
  const attachment = path.join(tmp('zcode-unsent'), '未发附件.txt')
  fs.writeFileSync(attachment, '临时样本')
  await page.getByLabel('选择文件').setInputFiles(attachment)
  await send(page, '没选模型')
  await expect(page.locator('.input-note.bad')).toContainText('请在终端检查 ZCode 的模型设置和登录')
  await expect(page.getByLabel('输入框')).toHaveValue('没选模型')
  await expect(page.getByLabel('要发的附件').getByText('未发附件.txt')).toBeVisible()
  expect(fs.existsSync(path.join(state, '会话'))).toBe(false)
  await page.getByRole('button', { name: '去掉 未发附件.txt' }).click()
  await send(page, '首轮停下')
  await expect(page.getByText('收到：', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '停下', exact: true }).click()
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
  expect(logLines(dir).filter((line) => line.includes('收到：'))).toHaveLength(1)
  const first = turns(app).find((turn) => turn.text === '首轮停下')!
  await app.app.close()
  app = undefined

  app = await launch(options)
  page = app.page
  await page.getByRole('button', { name: /员工甲/ }).first().click()
  await say(page, '重启以后')
  expect(turns(app).at(-1)?.resume).toBe(first.sessionId)
  await send(page, '临时故障')
  await expect(page.getByText(/没有确认是否收到这句/).last()).toBeVisible()
  await expect(page.getByLabel('输入框')).toHaveValue('')
  await expect(page.getByText(/fake-secret-should-never-appear/)).toHaveCount(0)
  await say(page, '故障以后')
  expect(turns(app).at(-1)?.resume).toBe(first.sessionId)

  fs.unlinkSync(path.join(String(first.data), String(first.sessionId)))
  await send(page, '找不到旧会话')
  await expect(page.locator('.input-note.bad')).toContainText('接不上上次的会话')
  await expect(page.getByLabel('输入框')).toHaveValue('找不到旧会话')
  expect(turns(app).filter((l) => l.text === '找不到旧会话')).toHaveLength(1)
  await say(page, '手动再发')
  const next = turns(app).at(-1)!
  expect(next.resume).toBeUndefined()
  expect(next.prompt).toContain('故障以后')
})

test('未接上就停保留草稿，两个同目录员工各自续聊，超时停止强杀进程', async () => {
  const root = tmp('zcode-shared')
  const state = tmp('zcode-state')
  for (const id of ['甲', '乙']) {
    seedEmployee(root, id, config({ 名字: id, 主脑: 'zcode' }), '只做测试。')
    acceptGuard({ root, state }, id)
  }
  app = await launch({ root, state, env: fakeOption })
  const { page } = app
  const rows = (text: string) => turns(app!).find((l) => l.text === text)
  await page.locator('.row[data-emp="甲"]').click()
  await expect(page.getByRole('button', { name: '大脑', exact: true })).toContainText('ZCode', { timeout: 3000 })
  await send(page, '没接上就停')
  await expect.poll(() => rows('没接上就停')).toBeDefined()
  await page.getByRole('button', { name: '停下', exact: true }).click()
  await expect(page.getByLabel('输入框')).toHaveValue('没接上就停')
  await say(page, '甲开始')
  const first = rows('甲开始')!
  expect(first.resume).toBeUndefined()

  await page.locator('.row[data-emp="乙"]').click()
  await say(page, '乙开始')
  const second = rows('乙开始')!
  expect(second.cwd).toBe(first.cwd)
  expect(second.sessionId).not.toBe(first.sessionId)
  expect(second.resume).toBeUndefined()
  await send(page, '不理停止')
  await expect(page.getByRole('button', { name: '停下', exact: true })).toBeVisible()
  await expect(page.getByText('收到：', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '停下', exact: true }).click()
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible({ timeout: 15000 })
  await expect.poll(() => {
    try {
      process.kill(Number(rows('不理停止')?.pid), 0)
      return true
    } catch {
      return false
    }
  }).toBe(false)
  await say(page, '乙接着说')
  expect(rows('乙接着说')?.resume).toBe(second.sessionId)
  await page.locator('.row[data-emp="甲"]').click()
  await say(page, '甲接着说')
  expect(rows('甲接着说')?.resume).toBe(first.sessionId)
  await send(page, '缺结束帧')
  await expect(page.getByRole('group', { name: '出错停住了' }).last()).toContainText('ZCode 没能完成这一轮')
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
})

test('测试指定的 ZCode 找不到时，换脑面板提示并保持在原大脑', async () => {
  app = await launch({ env: { ...fakeOption, CREWDECK_BRAIN_ZCODE: FAKE_CODEX + '.missing' } })
  const { page } = app
  await page.getByRole('button', { name: '建演练员工' }).click()
  await say(page, '先用原来的')
  const menu = page.getByRole('button', { name: '大脑', exact: true })
  await menu.click()
  await page.getByRole('button', { name: '换成 ZCode', exact: true }).click({ timeout: 3000 })
  await expect(page.getByRole('dialog', { name: '大脑详情' })).toContainText('测试指定的大脑程序不能用')
  await expect(menu).toContainText('Codex')
})
