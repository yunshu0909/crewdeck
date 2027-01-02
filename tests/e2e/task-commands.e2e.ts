import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { BEFORE_FALLBACK, config, launch, seedEmployee, tmp, type Launched, profileTab } from './helpers'

let run: Launched
test.afterEach(async () => { await run?.app.close().catch(() => undefined) })
const evidence = process.env.CREWDECK_COMMAND_SHOTS
const cmd = (命令: string, 种类 = '全部测试', 标题 = '0.9.25 定版') => ({ 版本: 1, 操作: '跑命令', 种类, 标题, 命令 })
const counted = (n: number, total: number) => `echo "Running ${total} tests"; repeat ${n}; do echo "✓ 示例"; done`
const button = (name: string) => run.page.getByRole('button', { name, exact: true })
const panel = () => run.page.getByRole('complementary', { name: '进度记录' })
const tag = () => run.page.locator('.tray .st-tag')
const marker = () => run.page.locator('.command-note').last()
const internal = () => run.fake.read().filter(r => r.类 === '一轮' && String(r.内容).startsWith('【Crewdeck 内部轮】')).map(r => r.内容)
const alive = (pid: number) => {
  try { process.kill(pid, 0); return true } catch { return false }
}

async function start(previous?: Launched) {
  const root = previous?.root ?? tmp('commands')
  const state = previous?.state ?? tmp('state')
  if (!previous) {
    seedEmployee(root, '研发', config({ 主脑: 'claude', 名字: '研发员工' }), '我是研发员工。')
    acceptGuard({ root, state }, '研发')
  }
  run = await launch({ root, state, fakeDir: path.join(state, 'fake'), env: {
    CREWDECK_TASKS: '1', FAKE_TASK_PILOT: '1', CREWDECK_QUIT_ANSWER: '退出', CREWDECK_OPEN_LOG: path.join(state, 'open')
  } })
  await run.page.locator('.row[data-emp="研发"]').click()
  await expect(run.page.getByLabel('输入框')).toBeVisible()
  return run
}

async function post(...drafts: unknown[]) {
  fs.writeFileSync(path.join(run.fake.mark, '试跑.json'), JSON.stringify(drafts))
  const input = run.page.getByLabel('输入框')
  await input.fill('试跑命令')
  await input.press('Enter')
}

async function open(label: string) {
  await expect(tag()).toHaveText(label, { timeout: 10000 })
  const row = run.page.locator('.tray .t-head')
  await row.focus()
  await row.press('Enter')
  await expect(panel()).toBeVisible()
}

async function capture(state: string) {
  if (!evidence && !['long', 'cut'].includes(state)) return
  const { page, app } = run
  for (const width of [1100, 904]) {
    await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0]!.setSize(w, 700), width)
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width)
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      const name = [state, colorScheme === 'dark' ? '深色' : '浅色', width === 904 ? '最小窗' : '标准窗'].join('-')
      if (evidence) await page.screenshot({ path: path.join(evidence, name + '.png'), animations: 'disabled' })
      const metrics = await page.evaluate(() => {
        const selectors = ['.tray','.t-head','.st-tag','.t-name','.t-kind','.t-meta','.progress-panel','.progress-head','.tl-box','.tl-item','.command-meter','.command-actions button','.command-confirm','.command-output','.command-note','.command-note b']
        return Object.fromEntries(selectors.map(s => {
          const el = document.querySelector<HTMLElement>(s)
          if (!el) return [s, null]
          const c = getComputedStyle(el)
          return [s, { width: c.width, height: c.height, pad: c.padding, radius: c.borderRadius, gap: c.gap, min: c.minWidth,
            size: c.fontSize, weight: c.fontWeight, line: c.lineHeight, color: c.color, margin: c.marginTop, font: c.fontFamily,
            bg: c.backgroundColor, shadow: c.boxShadow, max: c.maxWidth, left: el.getBoundingClientRect().x }]
        }))
      })
      if (evidence) fs.appendFileSync(path.join(evidence, '尺寸.jsonl'), JSON.stringify({ name, metrics }) + '\n')
      expect(await page.locator('.t-head').evaluateAll(els => els.every(el => el.scrollWidth <= el.clientWidth + 1))).toBe(true)
      if (state === 'long' || state === 'cut' || state === 'stop') {
        expect(await page.locator('.t-meta').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
      }
      if (state === 'long') {
        expect(await page.locator('.t-name').evaluate(el =>
          el.clientWidth - el.querySelector('.t-kind')!.getBoundingClientRect().width >= 87)).toBe(true)
        expect(metrics['.t-head']).toMatchObject({ pad: '7px 12px', gap: '9px' })
        expect(metrics['.command-meter']).toMatchObject({ height: '4px', radius: '2px', margin: '10px' })
        expect(metrics['.st-tag']).toMatchObject({ size: '11.5px', weight: '600', pad: '1.5px 8px' })
        expect(await page.locator('.t-name').evaluate(el => el.scrollWidth > el.clientWidth && el.clientWidth >= 81)).toBe(true)
        await expect(page.locator('.t-meta')).toHaveCSS('font-variant-numeric', 'tabular-nums')
        if (width === 904) await expect(page.locator('.t-meta')).toHaveText(/1277 \/ 1702 项/)
        if (width === 904) await expect(page.locator('.t-time')).toBeHidden()
      }
    }
  }
}

test('R1 R5 R9 R10 S1 S2 S8 空盘、项数、确认与取消、重跑留原行', async () => {
  const { page } = await start()
  await expect(tag()).toHaveCount(0)
  await capture('idle')
  await post(cmd(counted(312, 425) + '; sleep 90'))
  await open('在跑')
  await expect(page.locator('.t-meta')).toContainText('312 / 425 项')
  await expect(page.locator('.doing')).toContainText('全部测试 · 0.9.25 定版')
  await capture('run')
  await button('停掉这次').click()
  await expect(button('接着跑')).toBeFocused()
  await expect(panel()).toContainText('已跑的 312 / 425 项不算')
  await capture('confirm')
  await page.keyboard.press('Escape')
  await button('停掉这次').click()
  await button('接着跑').click()
  await button('停掉这次').click()
  await button('停掉').click()
  await expect(tag()).toHaveText('你停掉了')
  await expect(marker()).toContainText('你停掉了全部测试（跑到 312 / 425 项）')
  await capture('stop')
  await expect.poll(internal, { timeout: 10000 }).toContainEqual(expect.stringContaining('先别重跑，等老板说'))
  await button('从头重跑').click()
  await expect(tag()).toHaveText(['在跑', '你停掉了'])
})

test('R2 R4 R7 R12 S3 S4 无项数、假密钥、对话结束后叫员工和打开日志', async () => {
  const { page, state, root } = await start()
  const value = randomUUID()
  await page.evaluate(async secret => { await window.crewdeck.apiKeys({ action: 'save', name: '演练', variable: 'DEMO_API_KEY', secret }) }, value)
  await post(cmd('echo "signing $DEMO_API_KEY"; while [[ ! -f finish ]]; do sleep .1; done; echo "done $DEMO_API_KEY"', '打包', '0.9.25 安装包'))
  await open('在跑')
  await expect(panel()).toContainText('最后一行输出')
  await expect(panel()).toContainText('signing ••••（已打码）')
  await capture('nocount')
  // 更新演练用的假值会重启员工大脑，正在跑的命令保留自己的环境和打码。
  await page.evaluate(async secret => {
    const [key] = await window.crewdeck.apiKeys({ action: 'list' })
    await window.crewdeck.apiKeys({ action: 'save', variable: key!.variable, name: key!.name, expected: key!.time, secret })
  }, randomUUID())
  await expect(tag()).toHaveText('在跑')
  fs.writeFileSync(path.join(root, '演练项目/finish'), '')
  await expect(tag()).toHaveText('跑完')
  await expect(marker()).toContainText(/打包跑完：通过 · .* · 已叫研发员工接着干/)
  await capture('pass')
  await button('在访达中打开日志').click()
  expect(fs.readFileSync(path.join(state, 'open'), 'utf8')).toContain('活/命令/1/输出.log')
  await expect.poll(internal, { timeout: 10000 }).toContainEqual(expect.stringContaining('跑完：通过'))
  expect(JSON.stringify(internal())).not.toContain(value)
  const logged = fs.readFileSync(path.join(root, '员工/研发/活/命令/1/输出.log'), 'utf8')
  expect(logged).toContain('signing ••••（已打码）')
  expect(logged).toContain('done ••••（已打码）')
  expect(logged).not.toContain(value)
})

test('R6 R7 S5 S7 失败项、没跑起来和原因递话', async () => {
  const { page, root } = await start()
  await post(cmd('echo "Running 3 tests"; echo "✘ 空闲分身"; echo "✘ 关闭确认"; echo "✘ 深色"; exit 1'))
  await open('没过')
  await expect(panel()).toContainText('没过的 3 项')
  await expect(panel()).toContainText('关闭确认')
  await expect(marker()).toContainText('全部测试跑完：3 项没过')
  await capture('fail')
  await expect.poll(internal, { timeout: 10000 }).toContainEqual(expect.stringContaining('关闭确认'))
  await expect(page.getByRole('button', { name: '停下', exact: true })).toHaveCount(0)
  await post({ ...cmd('true', '命令', 'npm run pack:install'), 目录: path.join(root, '不存在') })
  await open('没跑起来')
  await expect(panel()).toContainText('为什么')
  await expect(marker()).toContainText('没跑起来：找不到这个文件夹')
  await capture('nostart')
  await expect.poll(internal, { timeout: 10000 }).toContainEqual(expect.stringContaining('找不到这个文件夹'))
})

test('R8 R10 S6 真退出重开不重跑，提醒一次后手动重跑', async () => {
  const first = await start()
  await post(cmd(counted(212, 425) + '; echo $$ >>runs; sleep 90'))
  await open('在跑')
  await expect(panel()).toContainText('212 / 425 项')
  const runs = path.join(first.root, '演练项目/runs')
  await first.app.close()
  expect(alive(Number(fs.readFileSync(runs, 'utf8')))).toBe(false)
  await start(first)
  await open('重启打断')
  await expect(marker()).toContainText('Crewdeck 重启打断了全部测试（跑到 212 / 425 项）')
  await capture('cut')
  await expect.poll(internal, { timeout: 10000 }).toContainEqual(expect.stringContaining('要不要重跑你定'))
  expect(fs.readFileSync(runs, 'utf8').trim().split('\n')).toHaveLength(1)
  await button('从头重跑').click()
  await expect(tag()).toHaveText(['在跑', '重启打断'])
  await expect.poll(() => fs.readFileSync(runs, 'utf8').trim().split('\n')).toHaveLength(2)
})

test('R3 R13 S9 S10 四位数、窄窗和帮手同盘', async () => {
  const { page } = await start()
  const title = '侧栏紧凑清单返修后合并前最后一次完整回归（含打包和签名检查）'
  await post(cmd(counted(1277, 1702) + '; sleep 90', '全部测试', title))
  await open('在跑')
  await expect(panel().getByRole('heading')).toContainText(title)
  await expect(panel()).toContainText('1277 / 1702 项')
  await capture('long')
  await button('关闭进度记录').click()
  await post({ 版本: 1, 操作: '派出', 标题: '审核：侧栏紧凑清单', 交代: '审核', 方式: '只读' }, cmd('sleep 90', '打包', '0.9.25 安装包'))
  await expect(tag()).toHaveText(['在跑', '在做', '在跑'])
  await expect(page.locator('.doing')).toContainText('等 3 件')
  await capture('stack')
})

test('R11 分身单独记账，确认现在关连命令一起停', async () => {
  const { page, root } = await start()
  await page.locator('.pill').click()
  await profileTab(page, '设置')
  await button('＋ 开分身').click()
  await expect(page.locator('.pill')).toContainText('研发员工 · 2')
  await post(cmd('echo $$ >pid; sleep 90'))
  await expect(tag()).toHaveText('在跑')
  await expect.poll(() => fs.existsSync(path.join(root, '演练项目/pid'))).toBe(true)
  const pid = Number(fs.readFileSync(path.join(root, '演练项目/pid'), 'utf8'))
  expect(alive(pid)).toBe(true)
  await page.locator('.clone-slot').hover()
  await button('关掉 研发员工 · 2').click()
  await expect(page.getByRole('dialog')).toContainText('还在干活')
  await button('现在停下并关掉').click()
  await expect(page.locator('.clone-slot')).toHaveCount(0, BEFORE_FALLBACK)
  await expect(tag()).toHaveCount(0)
  expect(alive(pid)).toBe(false)
  expect(internal()).toEqual([])
})

test('R3 R7 忙时等收轮，没过后从内部轮再交，通过后再失败仍各递一次', async () => {
  const { page, fake, root } = await start()
  await post(cmd('while [[ ! -f go ]]; do sleep .1; done; exit 9'))
  await open('在跑')
  const input = page.getByLabel('输入框')
  await input.fill('先等我收轮')
  await input.press('Enter')
  await expect(button('停下')).toBeVisible()
  fs.writeFileSync(path.join(fake.mark, '接力.json'), JSON.stringify(cmd('echo retry-success', '复验')))
  fs.writeFileSync(path.join(root, '演练项目/go'), '')
  await expect(tag()).toHaveText('没过')
  await expect(marker()).toContainText('跑完：退出码 9')
  expect(internal()).toHaveLength(0)
  fs.writeFileSync(path.join(fake.mark, '收轮'), '')
  await expect.poll(internal, { timeout: 15000 }).toEqual([
    expect.stringContaining('退出码 9'), expect.stringContaining('retry-success')
  ])
  await expect(tag()).toHaveText(['没过', '跑完'])
  await post(cmd('exit 8', '打包'))
  await expect.poll(internal, { timeout: 15000 }).toHaveLength(3)
  expect(internal()[2]).toContain('打包 · 0.9.25 定版』跑完：退出码 8')
  await expect(page.locator('.command-note')).toHaveCount(3)
  await expect(page.getByRole('region', { name: '等你的' })).toContainText('没有')
})

test('R2 R8 应用退出收整组，组长和忽略 TERM 的子进程都消失', async () => {
  const { root, app } = await start()
  await post(cmd(`echo $$ >leader; /bin/zsh -c 'trap "" TERM; echo $$ >child; exec /bin/sleep 60' & wait`))
  const pid = (file: string) => Number(fs.readFileSync(path.join(root, '演练项目', file), 'utf8'))
  await expect(tag()).toHaveText('在跑')
  await expect.poll(() => fs.existsSync(path.join(root, '演练项目/child')) && pid('child') > 0).toBe(true)
  const group = pid('leader')
  const child = pid('child')
  expect(alive(-group)).toBe(true)
  const startAt = Date.now()
  await app.close()
  expect(Date.now() - startAt).toBeGreaterThanOrEqual(4900)
  for (const id of [group, child, -group]) expect(alive(id)).toBe(false)
})

test('R2 交给应用的命令能找到家目录的工具，不继承应用专用变量', async () => {
  const { state } = await start()
  const bin = path.join(state, 'fake/home/.volta/bin')
  fs.mkdirSync(bin, { recursive: true })
  fs.writeFileSync(path.join(bin, 'crewdeck-demo-tool'), '#!/bin/sh\necho 找到了工具\n', { mode: 0o700 })
  await post(cmd('crewdeck-demo-tool && [[ -z "$CREWDECK_STATE" ]]'))
  await expect(tag()).toHaveText('跑完')
  await expect.poll(internal, { timeout: 10000 }).toContainEqual(expect.stringContaining('找到了工具'))
})

test('R8 强退重开先收掉静默命令组再递话，重跑后再强退，收尾期间退出也等整组消失', async () => {
  const first = await start()
  // 只用临时内存库，让短值与进程启动时间里的年份撞上。
  await first.page.evaluate(async year => {
    await window.crewdeck.apiKeys({ action: 'save', name: '短值演练', variable: 'DEMO_YEAR', secret: year })
  }, String(new Date().getFullYear()))
  const crash = async () => {
    const exited = once(run.app.process(), 'exit')
    run.app.process().kill('SIGKILL')
    await exited
  }
  const work = path.join(first.root, '演练项目')
  const ids = (file: string) => {
    const target = path.join(work, file)
    return fs.existsSync(target) ? fs.readFileSync(target, 'utf8').trim().split('\n').map(Number).filter(n => n > 1) : []
  }
  await post(cmd(`echo $$ >>leaders; /bin/zsh -c 'trap "" TERM; echo $$ >>children; exec /bin/sleep 60' & wait`))
  for (let i = 0; i < 2; i++) {
    await expect.poll(() => ids('children')).toHaveLength(i + 1)
    const group = ids('leaders')[i]!
    const child = ids('children')[i]!
    expect(alive(-group)).toBe(true)
    try {
      await crash()
      expect(alive(-group)).toBe(true)
      const before = Date.now()
      await start(first)
      await expect.poll(() => alive(group), { timeout: 4000 }).toBe(false)
      expect(alive(child)).toBe(true)
      await expect(tag().first()).toHaveText('在跑')
      expect(internal().filter(s => String(s).includes('要不要重跑你定'))).toHaveLength(i)
      if (i === 0) {
        // 组长已退，仍在宽限期内。此时再次崩溃，重开要凭登记的组员认回原组。
        await crash()
        expect(alive(child)).toBe(true)
        await start(first)
        await open('重启打断')
        expect(alive(-group)).toBe(false)
        await expect.poll(internal, { timeout: 10000 }).toContainEqual(expect.stringContaining('要不要重跑你定'))
      } else {
        await run.app.close()
      }
      expect(Date.now() - before).toBeGreaterThanOrEqual(4900)
      for (const pid of [group, child, -group]) expect(alive(pid)).toBe(false)
      expect(ids('leaders')).toHaveLength(i + 1)
      if (i === 0) await button('从头重跑').click()
    } finally {
      if (group > 1 && alive(-group)) process.kill(-group, 'SIGKILL')
    }
  }
})

test('R10 启动后才可用的员工，过目前不能重跑，过目后不发话就能重跑', async () => {
  const { root, state, page } = await start()
  const dir = seedEmployee(root, '补入', config({ 主脑: 'claude', 名字: '补入员工' }), '我是补入的员工。')
  const time = new Date().toISOString()
  fs.mkdirSync(path.join(dir, '活'), { recursive: true })
  fs.writeFileSync(path.join(dir, '活/台账.json'), JSON.stringify({
    版本: 1, 内部已接: 0, 已纠正: false, 活: [], 命令: [{
      类型: '命令', 编号: 1, 种类: '打包', 标题: '补跑', 命令: 'echo started > reran; sleep 10', 目录: state,
      开始: time, 结束: time, 日志路径: path.join(dir, '活/命令/1/输出.log'), 状态: '停掉', 已过: 0, 没过: 0, 失败项: [], 记录: []
    }]
  }))
  const retry = () => page.evaluate(() => window.crewdeck.command('补入', 1, '重跑'))
  await expect(retry()).rejects.toThrow(/先看一眼/)
  expect(fs.existsSync(path.join(state, 'reran'))).toBe(false)
  acceptGuard({ root, state }, '补入')
  const tray = () => page.evaluate(async () => (await window.crewdeck.progress('补入')).任务.map(t => t.状态))
  expect(await tray()).toEqual(['停掉'])
  expect(await retry()).toBe(2)
  await expect.poll(() => fs.existsSync(path.join(state, 'reran'))).toBe(true)
  expect(await tray()).toEqual(['在跑', '停掉'])
  expect(internal()).toHaveLength(0)
})
