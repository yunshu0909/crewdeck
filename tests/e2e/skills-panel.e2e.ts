import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { addMemory } from '../../src/main/memory/store'
import { config, launch, openSettings, seedEmployee, tmp, type Launched, profileTab } from './helpers'

let run: Launched
test.afterEach(async () => { await run?.app.close() })

async function shot(page: Page, label: string) {
  const dir = process.env.SKILLS_SHOTS
  if (dir) await page.screenshot({ path: path.join(dir, label + '.png'), animations: 'disabled' })
}

async function start(theme: 'light' | 'dark', missing = false) {
  const place = { root: tmp('skills'), state: tmp('state') }
  const home = tmp('home')
  const put = (file: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(home, file)), { recursive: true })
    fs.writeFileSync(path.join(home, file), body)
  }
  const skill = (dir: string, name: string, desc = '整理文稿') =>
    put(dir + '/SKILL.md', ['---', 'name: ' + name, 'description: ' + desc, '---', name + ' 的说明正文'].join('\n'))
  put('.claude/skills/shipwright/.claude-plugin/plugin.json', '{"name":"shipwright","description":"从需求到交付"}')
  for (const mod of ['start', 'code']) {
    skill('.claude/skills/shipwright/skills/' + mod, 'shipwright-' + mod)
    for (const root of ['.codex', '.agents', '.gemini/config']) skill(root + '/skills/shipwright-' + mod, 'shipwright-' + mod)
  }
  skill('.claude/skills/readable-output', 'readable-output', '让文档更好读')
  for (const name of ['文稿', '海报']) skill('.claude/skills/' + name, name)
  put('.codex/skills/文稿/SKILL.md', '正文没有文件头')
  put('.dsh/skills/海报/说明.md', '没有技能文件')
  fs.symlinkSync(path.join(home, 'gone'), path.join(home, '.codex/skills/readable-output'))
  for (let i = 0; i < 38; i++) skill('.codex/skills/zoom-' + i, 'zoom-' + i + '-long'.repeat(18), '很长的用途'.repeat(40))
  put('.codex/config.toml', '[mcp_servers.Playwright]\ncommand="secret_value"\n[plugins."closed@market"]\nenabled=false')
  put('.gemini/config/mcp_config.json', '{"mcpServers":{"Playwright":{"env":{"KEY":"secret_value"}}}}')
  const dir = seedEmployee(place.root, '研发', config({ 名字: '研发员工', 头衔: '帮你开发和整理文档' }),
    '用 Shipwright 帮你做开发。\n从需求到测试，一步一步来。\n先在副本里改。\n发版前问老板。')
  fs.mkdirSync(path.join(dir, '方法'))
  fs.writeFileSync(path.join(dir, '方法', '写稿.md'), '使用 readable-output 技能，插件：Playwright。技能：missing-demo。')
  for (let i = 1; i <= 12; i++) addMemory(dir, '第 ' + i + ' 条约定，交付前先检查。')
  acceptGuard(place, '研发')
  run = await launch({ ...place, theme, env: {
    HOME: home, CODEX_HOME: path.join(home, '.codex'), CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    CREWDECK_DSH_HOME: path.join(home, '.dsh'), CREWDECK_CHIEF: '1', CREWDECK_OPEN_LOG: path.join(home, 'opened'),
    ...(missing ? { CREWDECK_BRAIN_AGY: '' } : {})
  } })
  const { page } = run
  await page.emulateMedia({ colorScheme: theme })
  await page.locator('.row[data-emp="研发"]').click()
  await page.locator('.pill').click()
  const panel = page.getByLabel('员工资料', { exact: true })
  await expect(panel.locator('.whoami')).toBeVisible()
  // 三页分流（#138）：技能与插件在「设置」页
  await profileTab(page, '设置')
  return { page, panel, home }
}

test('资料只列点名的技能插件，展开记忆和说明，预填给总管，分身和总管共用布局', async () => {
  const { page, panel } = await start('light')
  await expect(panel).not.toContainText(/全局共用|可选大脑|要装的软件|不在它文件夹里|交接要点/)
  const tags = panel.getByRole('region', { name: '技能与插件' })
  await expect(tags).toContainText(/Shipwright/i)
  await expect(tags).toContainText('readable-output当前大脑没装')
  await expect(tags).toContainText('missing-demo本机没有')
  await expect(tags).toContainText('Playwright')
  // 老板 2026-12-17（#122）：加了「协作」以后小窗口里资料可以往下滚，「后续员工页面还会大改」，不再要求一屏看全
  await shot(page, '资料')
  await expect(tags).not.toContainText('zoom-')
  await profileTab(page, '上下文')
  await expect(panel.locator('.whoami')).toHaveCSS('-webkit-line-clamp', '3')
  await panel.getByText('展开全文', { exact: false }).click()
  await expect(panel.locator('.whoami')).toHaveCSS('-webkit-line-clamp', 'none')
  await expect(panel).toContainText('长期要记的')
  await expect(panel).not.toContainText('条约定，交付前先检查。')
  await profileTab(page, '设置')
  await tags.getByText(/想加减/).click()
  await expect(page.getByLabel('输入框')).toHaveValue('给研发员工加减技能：')
  await page.locator('.pill').click()
  await profileTab(page, '设置')
  await expect(tags.getByText('插件', { exact: true })).toBeVisible()
  await expect(tags).not.toContainText('正在查')
  await shot(page, '总管')
  await panel.getByLabel('关上资料').click()
  await page.locator('.row[data-emp="研发"]').click()
  await page.locator('.pill').click()
  await profileTab(page, '设置')
  await panel.getByText('＋ 开分身').click()
  await expect(page.locator('.pill')).toContainText('研发员工 · 2')
  await page.locator('.pill').click()
  await profileTab(page, '设置')
  await expect(tags).toContainText('Playwright')
  await expect(panel.getByRole('button', { name: /关掉/ })).toHaveCount(1)
  await shot(page, '分身')
  expect(JSON.stringify(run.fake.read())).not.toMatch(/加减技能|补装到/)
})

test('设置能滚动，能定位、查模块原文、打开访达和补齐，配置值不显示', async () => {
  const { page, panel, home } = await start('dark')
  const settings = await openSettings(run)
  await settings.emulateMedia({ colorScheme: 'dark' })
  await shot(settings, '设置')
  await expect(settings.locator('.sw-nav')).toContainText('技能与插件')
  await panel.getByText(/去设置查看/).click()
  const body = settings.locator('.sw-main')
  await expect(body).toContainText('四家都装好')
  await shot(page, '深色资料')
  await shot(settings, '清单')
  const list = settings.getByRole('list', { name: '技能' })
  expect(await list.evaluate(el => el.scrollHeight > el.clientHeight && el.scrollWidth === el.clientWidth)).toBe(true)
  await body.getByText('Shipwright', { exact: true }).click()
  await expect(body).toContainText('研发员工')
  await body.getByRole('button', { name: 'start', exact: true }).click()
  await expect(body).toContainText('shipwright-start 的说明正文')
  await body.getByRole('button', { name: 'code', exact: true }).click()
  await expect(body).toContainText('shipwright-code 的说明正文')
  await body.getByRole('button', { name: '在访达中打开' }).click()
  await expect.poll(() => fs.existsSync(path.join(home, 'opened'))).toBe(true)
  await shot(settings, '模块')
  await body.getByRole('button', { name: /返回/ }).click()
  await body.getByRole('button', { name: '插件', exact: true }).click()
  await expect(body).not.toContainText('closed')
  await body.getByText('Playwright', { exact: true }).click()
  await expect(body).toContainText('真实点击走查')
  await expect(body).not.toContainText('secret_value')
  await expect(body.getByText('装好了', { exact: true })).toHaveCount(2)
  await shot(settings, '插件')
  await body.getByText('跟总管说补齐', { exact: true }).click()
  await expect(page.locator('.pill')).toContainText('总管')
  await expect(page.getByLabel('输入框')).toHaveValue('把Playwright补装到Claude Code、DeepSeek Harness')
  await shot(page, '预填')
  await page.getByLabel('输入框').fill('原有的草稿')
  await body.getByRole('button', { name: /返回/ }).click()
  const request = body.getByText('跟总管说补齐', { exact: true })
  await request.click()
  await request.click()
  await expect(page.getByLabel('输入框')).toHaveValue('原有的草稿\n把Playwright补装到Claude Code、DeepSeek Harness')
  expect(JSON.stringify(run.fake.read())).not.toMatch(/加减技能|补装到/)
})

test('撞名、坏文件、缺文件、断链、没装大脑分开显示', async () => {
  await start('light', true)
  const settings = await openSettings(run)
  await settings.getByRole('button', { name: '技能与插件' }).click()
  const body = settings.locator('.sw-main')
  await expect(body).toContainText('readable-output')
  await expect(body).not.toContainText(/缺[^\n]*Antigravity/)
  for (const name of ['文稿', '海报', 'readable-output']) {
    await body.getByText(name, { exact: true }).click()
    await expect(body).toContainText('这家没装')
    if (name === 'readable-output') {
      await expect(body.getByText('没装', { exact: true })).toHaveCount(2)
    } else {
      await expect(body).toContainText('认不全（撞名）')
      await expect(body).toContainText('装了但读不出')
    }
    await shot(settings, name)
    await body.getByRole('button', { name: /返回/ }).click()
  }
})

test('整包和单模块在设置和资料都只有一行，补齐只列真正缺的模块', async () => {
  const { home, page, panel } = await start('light')
  await expect(panel).toContainText('missing-demo')
  const bundle = path.join(home, 'bundle')
  fs.mkdirSync(path.join(bundle, '.claude-plugin'), { recursive: true })
  fs.writeFileSync(path.join(bundle, '.claude-plugin/plugin.json'), '{"name":"github-steward"}')
  for (const mod of ['steward', 'publish']) {
    const dir = path.join(bundle, 'skills', mod)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: ' + mod + '\ndescription: 协作项目管理\n---\n模块 ' + mod)
  }
  fs.symlinkSync(bundle, path.join(home, '.claude/skills/github-steward'))
  fs.symlinkSync(path.join(bundle, 'skills/steward'), path.join(home, '.codex/skills/github-steward'))
  fs.mkdirSync(path.join(home, '.codex/skills/codex-primary-runtime'))
  fs.writeFileSync(path.join(run.root, '员工/研发/方法/写稿.md'), '技能：github-steward。插件：没有。技能：先读说明再动手。')
  await panel.getByLabel('关上资料').click()
  await page.locator('.pill').click()
  await profileTab(page, '设置')
  const tags = panel.getByRole('region', { name: '技能与插件' })
  await expect(tags).toContainText('github-steward')
  await shot(page, '单模块资料')
  await expect(tags.locator('.chip')).toHaveCount(2)
  await expect(tags).toContainText('只装了 steward')
  await expect(tags).not.toContainText(/当前大脑没装|本机没有/)
  const settings = await openSettings(run)
  await settings.getByRole('button', { name: '技能与插件' }).click()
  const body = settings.locator('.sw-main')
  await expect(body.getByText('github-steward', { exact: true })).toBeVisible()
  await expect(body.getByText('steward', { exact: true })).toHaveCount(0)
  await expect(body).not.toContainText('codex-primary-runtime')
  await shot(settings, '单模块清单')
  await body.getByText('github-steward', { exact: true }).click()
  await expect(body.getByText('Codex', { exact: true }).locator('..')).toContainText('已装 steward，缺 publish')
  await shot(settings, '单模块详情')
  await body.getByText('跟总管说补齐', { exact: true }).click()
  await expect(page.getByLabel('输入框')).toHaveValue('把github-steward补装到Codex（只缺 publish）、DeepSeek Harness、Antigravity')
  await shot(page, '单模块预填')
})
