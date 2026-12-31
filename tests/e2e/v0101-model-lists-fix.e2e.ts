import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { BRAIN_UP, config, launch, seedEmployee, tmp, type Launched } from './helpers'

// cd-model-lists 收尾（意见 23）：接头建好时桌面版还没配千帆；之后第一次配好，打开面板那次刷新就要带上它，
// 不重开 Crewdeck，下一句就走千帆；重开的 ACP 进程也带上桌面层，同一段会话只多一条请求。

let app: Launched | undefined
test.afterEach(async () => {
  await app?.app.close().catch(() => undefined)
  app = undefined
})

const brain = (page: Page) => page.getByRole('button', { name: '大脑', exact: true })
const panel = (page: Page) => page.getByRole('dialog', { name: '大脑详情' })

test('M27 DeepSeek 第一次新增桌面配置：刷新带上它，已开的 Crewdeck 下一句走千帆', async () => {
  const root = tmp('root')
  const state = tmp('state')
  const fakeDir = tmp('fake')
  const dshHome = path.join(fakeDir, 'dsh-yours')
  const desktopPatch = path.join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml')
  const defaultFile = path.join(fakeDir, 'dsh-default.json')
  // 桌面版那层写的默认：千帆 · medium。没带这一层时假程序只认官方（和真机旧进程一样）
  fs.writeFileSync(defaultFile, JSON.stringify({ provider: 'baiduqianfan', model: 'deepseek-v4.1-flash-1017', reasoningEffort: 'medium' }))
  fs.mkdirSync(path.join(root, '项目'), { recursive: true })
  seedEmployee(root, '甲', config({ 名字: '甲员工', 主脑: 'dsh', 能换成: [], 工作目录: '{根}/项目' }), '我是测试员工。')
  acceptGuard({ root, state }, '甲')
  app = await launch({
    root,
    state,
    fakeDir,
    env: { FAKE_DSH_DEFAULT_FILE: defaultFile, FAKE_DSH_DESKTOP_ONLY: desktopPatch }
  })
  const { page, fake } = app
  const turns = () => fake.read().filter((row) => row.类 === '一轮')

  await page.locator('.row[data-emp="甲"]').click()
  const input = page.getByLabel('输入框')
  await input.fill('一')
  await input.press('Enter')
  await expect(page.locator('.say').last()).toHaveText('收到：一', BRAIN_UP)
  expect(turns()).toHaveLength(1)
  expect(turns()[0]).toMatchObject({ 供应商: 'deepseek-official', 模型: 'deepseek-flash' })
  // 等主进程真的回到空闲再开面板：面板打开那次刷新只在空闲时才跑（说了话和回到空闲之间有一小段收尾）
  await expect.poll(() => page.evaluate(() => window.crewdeck.runtime('甲').then((r: { 状态?: string }) => r.状态))).toBe('空闲')

  // 第一次在 DeepSeek 桌面版配千帆并设成默认（Crewdeck 和接头都还开着）
  fs.mkdirSync(path.dirname(desktopPatch), { recursive: true })
  fs.writeFileSync(desktopPatch, '# 桌面版那层配置\n')

  // 打开大脑面板：这一次刷新命令就要带上桌面层（等这一轮真回到空闲，面板的刷新才不会被「正在干」挡掉）
  await expect(page.locator('.typing')).toHaveCount(0)
  await brain(page).click()
  await expect(panel(page)).toBeVisible()
  await expect.poll(() => fake.read().some((row) => row.类 === '读配置' && (row.参数 as string[]).includes(desktopPatch))).toBe(true)
  await brain(page).click()
  await expect(panel(page)).toBeHidden()

  await input.fill('二')
  await input.press('Enter')
  await expect(page.locator('.say').last()).toHaveText('收到：二', BRAIN_UP)
  expect(turns()).toHaveLength(2)
  expect(turns()[1]).toMatchObject({ 供应商: 'baiduqianfan', 模型: 'deepseek-v4.1-flash-1017', 思考: 'medium' })
  // 接回同一段会话
  expect(turns()[1]!.会话).toBe(turns()[0]!.会话)

  // 重开的 ACP 进程也带上了桌面层；第一次起的那个没带
  const spawns = fake.read().filter((row) => row.类 === '环境')
  expect(spawns.length).toBeGreaterThanOrEqual(2)
  expect(spawns[0]!.参数).not.toEqual(expect.arrayContaining([desktopPatch]))
  expect(spawns.at(-1)!.参数).toEqual(expect.arrayContaining(['--patch', desktopPatch]))
})
