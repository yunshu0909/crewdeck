import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, launch, REPO, seedEmployee, tmp, type Launched } from './helpers'

// 0.8.12 #30：ZCode 的模型下拉读用户自己的 provider 配置，选了就生成这个员工的配置副本、新开会话带交接。
// 用户配置只读、字节不变；副本 600，清空或删员工就删。

const FAKE_ZCODE = path.join(REPO, 'tests', 'fakes', 'fake-zcode.mjs')
const MODELS = ['deepseek-v4.1-flash-1017', 'deepseek-v4-pro', 'glm-5.3', 'ernie-5.5-flash-preview']
const KEY = (model: string) => `baiduqianfan/${model}`
const PRO = KEY('deepseek-v4-pro')
const GLM = KEY('glm-5.3')

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

const turns = () => L!.fake.read().filter((l) => l.类 === 'ZCode')

async function say(page: Page, text: string) {
  await page.getByLabel('输入框').fill(text)
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await expect(page.locator('.say').last()).toContainText('收到：' + text)
  await expect(page.getByRole('button', { name: '发送', exact: true })).toBeVisible()
}

function profileFile(models = MODELS) {
  return {
    config: {
      providerConfigRules: {
        // 和真实 ZCode 一样：modelOrder 优先于 personalModelIds，新会话先看它
      providerRules: [{ providerId: 'baiduqianfan', config: { personalModelIds: models, modelOrder: models } }]
      },
      defaultModelSelection: { providerId: 'baiduqianfan', modelId: models[0] }
    }
  }
}

/** 一个临时家目录（放用户 ZCode 配置）+ 一个只做 ZCode 的演练员工。 */
async function boot(models = MODELS) {
  const fakeDir = tmp('zcm-fake')
  const home = path.join(fakeDir, 'home')
  const providerFile = path.join(home, '.zcode', 'v2', 'provider_config.json')
  fs.mkdirSync(path.dirname(providerFile), { recursive: true })
  fs.writeFileSync(providerFile, JSON.stringify(profileFile(models), null, 2))
  const before = fs.readFileSync(providerFile)
  const mtime = fs.statSync(providerFile).mtimeMs
  const root = tmp('zcm-root')
  const state = tmp('zcm-state')
  const trash = tmp('zcm-trash')
  seedEmployee(root, '甲', config({ 名字: '甲员工', 主脑: 'zcode' }), '只做测试。')
  acceptGuard({ root, state }, '甲')
  L = await launch({ root, state, fakeDir, env: { CREWDECK_TRASH_DIR: trash, CREWDECK_BRAIN_ZCODE: FAKE_ZCODE } })
  const { page } = L
  await page.locator('.row[data-emp="甲"]').click()
  await expect(page.getByRole('button', { name: '大脑', exact: true })).toContainText('ZCode', { timeout: 3000 })
  const copy = path.join(state, 'zcode', '配置', `${crypto.createHash('sha256').update('甲').digest('hex').slice(0, 32)}.json`)
  return { page, providerFile, before, mtime, copy, state }
}

test('X1-X4 下拉按供应商分组；选模型真的换、连说续聊、再换新开会话带交接；用户配置不动', async () => {
  const s = await boot()
  const { page } = s
  const menu = page.getByRole('button', { name: '大脑', exact: true })
  const dlg = page.getByRole('dialog', { name: '大脑详情' })
  const select = page.getByLabel('模型', { exact: true })
  const open = async () => {
    if (!(await dlg.isVisible())) await menu.click()
    await expect(dlg).toBeVisible()
  }

  // X1：5 个选项（含空项），按「百度千帆」分组，没有思考等级
  await open()
  await expect(select).toBeVisible()
  await expect(select.locator('option')).toHaveCount(MODELS.length + 1)
  await expect(select.locator('optgroup')).toHaveAttribute('label', '百度千帆')
  await expect(page.getByLabel('思考等级', { exact: true })).toHaveCount(0)
  await expect(dlg).toContainText('换模型会开一段新会话')

  // X2：选 deepseek-v4-pro，下一句真的走它；副本 600；用户配置字节不变
  await select.selectOption(PRO)
  await expect(select).toHaveValue(PRO)
  await menu.click()
  await say(page, '换到专业模型')
  const pro = turns().find((l) => l.text === '换到专业模型')!
  expect(pro.modelId).toBe('deepseek-v4-pro')
  expect(fs.realpathSync(String(pro.provider))).toBe(fs.realpathSync(s.copy))
  expect(fs.existsSync(s.copy)).toBe(true)
  expect(fs.statSync(s.copy).mode & 0o777).toBe(0o600)
  await expect(menu).toContainText('deepseek-v4-pro')
  await expect(page.getByText('换成了 ZCode · deepseek-v4-pro')).toBeVisible()
  expect(fs.readFileSync(s.providerFile).equals(s.before)).toBe(true)
  expect(fs.statSync(s.providerFile).mtimeMs).toBe(s.mtime)

  // X3：选择没变，接回同一会话
  await say(page, '再用专业模型说一句')
  const second = turns().find((l) => l.text === '再用专业模型说一句')!
  expect(second.resume).toBe(pro.sessionId)

  // X4：再选 glm-5.3：没有 --resume、新会话、首句带上一句原话，副本里 glm 排第一
  await open()
  await select.selectOption(GLM)
  await expect(select).toHaveValue(GLM)
  await menu.click()
  await say(page, '换个 GLM 试试')
  const glm = turns().find((l) => l.text === '换个 GLM 试试')!
  expect(glm.resume).toBeUndefined()
  expect(glm.sessionId).not.toBe(pro.sessionId)
  expect(glm.prompt).toContain('换到专业模型')
  expect(glm.modelId).toBe('glm-5.3')
  const saved = JSON.parse(fs.readFileSync(s.copy, 'utf8'))
  expect(saved.config.providerConfigRules.providerRules[0].config.personalModelIds[0]).toBe('glm-5.3')
  expect(fs.readFileSync(s.providerFile).equals(s.before)).toBe(true)
})

test('X5 清空回照它自己的设置：用真配置、新会话、副本删掉；再选后删员工，副本一起删', async () => {
  const s = await boot()
  const { page } = s
  const menu = page.getByRole('button', { name: '大脑', exact: true })
  const dlg = page.getByRole('dialog', { name: '大脑详情' })
  const select = page.getByLabel('模型', { exact: true })
  const open = async () => {
    if (!(await dlg.isVisible())) await menu.click()
    await expect(dlg).toBeVisible()
  }

  await open()
  await select.selectOption(PRO)
  await expect(select).toHaveValue(PRO)
  await menu.click()
  await say(page, '先用专业模型')
  expect(fs.existsSync(s.copy)).toBe(true)
  const first = turns().find((l) => l.text === '先用专业模型')!

  // 把 ZCode 里的模型删空：旧选择还在，面板必须还能清空它（不能连下拉一起消失）
  fs.writeFileSync(s.providerFile, JSON.stringify(profileFile([]), null, 2))
  await open()
  await expect(select).toBeVisible()
  await expect(select.locator('option')).toHaveCount(2)
  await expect(page.getByText('这段对话用不了已选的设置')).toBeVisible()
  await select.selectOption('')
  await expect(select).toHaveCount(0)
  // 恢复用户配置再发：清空后用的是用户真配置
  fs.writeFileSync(s.providerFile, s.before)
  await say(page, '换回默认')
  const back = turns().find((l) => l.text === '换回默认')!
  expect(back.resume).toBeUndefined()
  expect(back.sessionId).not.toBe(first.sessionId)
  expect(fs.realpathSync(String(back.provider))).toBe(fs.realpathSync(s.providerFile))
  expect(back.modelId).toBe('deepseek-v4.1-flash-1017')
  expect(fs.existsSync(s.copy)).toBe(false)
  await expect(page.getByText('换回了 ZCode 自己的设置')).toBeVisible()

  // 再选一次：副本回来；删员工时一起删
  await open()
  await select.selectOption(PRO)
  await expect(select).toHaveValue(PRO)
  await menu.click()
  await say(page, '再选专业')
  expect(fs.existsSync(s.copy)).toBe(true)
  await page.locator('.pill').click()
  const panel = page.getByRole('complementary', { name: '员工资料' })
  await panel.getByRole('button', { name: '删除这个员工' }).click()
  const dialog = page.getByRole('dialog', { name: '删除员工' })
  await dialog.getByRole('button', { name: '删除', exact: true }).click()
  await expect(page.locator('.row[data-emp="甲"]')).toHaveCount(0)
  expect(fs.existsSync(s.copy)).toBe(false)
})

test('X6 没选模型时，带 / 的实际模型名照原样显示；刷新模型列表也不丢它', async () => {
  const s = await boot(['deepseek/deepseek-v4-pro'])
  const { page } = s
  const menu = page.getByRole('button', { name: '大脑', exact: true })
  await say(page, '用默认模型')
  await expect(menu).toContainText('deepseek/deepseek-v4-pro')
  expect(turns().find((l) => l.text === '用默认模型')?.modelId).toBe('deepseek/deepseek-v4-pro')

  // ZCode 里加了一个模型：重开面板读到新列表，但这段会话实际在用的模型名不能丢
  fs.writeFileSync(s.providerFile, JSON.stringify(profileFile(['deepseek/deepseek-v4-pro', 'new-added']), null, 2))
  await menu.click()
  let select = page.getByLabel('模型', { exact: true })
  await expect(select.locator('option')).toHaveCount(3)
  await expect(menu).toContainText('deepseek/deepseek-v4-pro')

  // 再连刷一次（中间不发话）：第二次刷新也要留住实际模型名
  await menu.click()
  fs.writeFileSync(s.providerFile, JSON.stringify(profileFile(['deepseek/deepseek-v4-pro', 'new-added', 'new-added-2']), null, 2))
  await menu.click()
  select = page.getByLabel('模型', { exact: true })
  await expect(select.locator('option')).toHaveCount(4)
  await expect(menu).toContainText('deepseek/deepseek-v4-pro')
})
