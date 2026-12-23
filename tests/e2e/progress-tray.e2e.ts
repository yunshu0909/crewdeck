import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, launch, seedEmployee, tmp, type Launched, profileTab } from './helpers'

let run: Launched | undefined
test.afterEach(async () => {
  await run?.app.close()
  run = undefined
})

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 6, 10, minutes, 0)).toISOString()

function task(n: number, over: Record<string, unknown> = {}) {
  return {
    编号: n, UUID: uuid(n), 标题: `第 ${n} 件`, 交代: '做这件事', 方式: '会改',
    状态: '在做', 子轮: 1, 已交给: 1, 顺序: n, ...over
  }
}

test('对话页输入框上方显示手上的活：等你回答/卡住/做完、展开进度、点验收页、收起', async () => {
  const place = { root: tmp('tray'), state: tmp('state') }
  const dir = seedEmployee(place.root, '甲', config({ 名字: '临时甲', 头衔: '盯进度', 主脑: 'claude' }), '我是临时甲。')
  acceptGuard(place, '甲')
  const longModel = 'unlisted-' + 'model-'.repeat(8)
  const longTitle = '大脑模型列表跟着各家更新，' + '对照新版模型可用范围和升级后的显示效果'.repeat(3)
  const pageFile = path.join(place.root, '验收页.html')
  fs.writeFileSync(pageFile, '<html><head><title>这件活的验收页</title></head><body>验收</body></html>')
  // 正文里故意放一个旧结果和旧链接：做完那行和按钮要照结案里明写的「结果」「验收页」，不照正文猜
  const oldPage = path.join(place.root, '正文里的旧页.html')
  fs.writeFileSync(oldPage, '<html><head><title>正文里的旧页</title></head><body>旧</body></html>')
  fs.mkdirSync(path.join(dir, '活'), { recursive: true })
  fs.writeFileSync(path.join(dir, '活', '台账.json'), JSON.stringify({
    版本: 1, 内部已接: 0, 已纠正: false, 活: [
      task(1, { 标题: '修导出少一页', 状态: '卡住', 内容: '导出要不要带封面？', 等老板定: '导出要不要带封面？', 经过: [{ 时间: at(0), 状态: '排队' }, { 时间: at(1), 状态: '在做' }, { 时间: at(2), 状态: '等老板定', 文本: '导出要不要带封面？' }] }),
      task(2, { 标题: '核对 Antigravity', 状态: '卡住', 内容: '命令卡住了', 经过: [{ 时间: at(3), 状态: '排队' }, { 时间: at(4), 状态: '在做' }, { 时间: at(5), 状态: '卡住', 文本: '命令卡住了' }] }),
      task(3, {
        标题: longTitle, 模型: longModel, 思考: 'plus', 状态: '做完', 内容: `正文里的旧结果\n验收页：${oldPage}`, 结果: '结果一句话', 验收页: pageFile, 结束: at(9),
        经过: [{ 时间: at(6), 状态: '排队' }, { 时间: at(7), 状态: '在做' }, { 时间: at(9), 状态: '做完', 文本: '验收页：' + pageFile }],
        进度记录: Array.from({ length: 48 }, (_, i) => ({ 时间: at(10 + i), 一句: `第 ${i + 1} 步` }))
      }),
      task(4, {
        标题: '重启打断的活', 状态: '被打断', 结束: at(8), 内容: '被重启打断：接着说，或核对后投「做完」稿自己收尾',
        经过: [{ 时间: at(7), 状态: '被打断', 文本: '被重启打断：接着说，或核对后投「做完」稿自己收尾' }]
      }),
      task(5, { 标题: '撤掉的活', 状态: '不做了' })
    ]
  }, null, 2))
  const log = (n: number, lines: Array<Record<string, unknown>>) => {
    const d = path.join(dir, '活', uuid(n), '对话')
    fs.mkdirSync(d, { recursive: true })
    fs.writeFileSync(path.join(d, '0001.jsonl'), lines.map((e, i) => JSON.stringify({ 序号: i + 1, 时间: at(i), 类: '员工', 内容: '', ...e })).join('\n') + '\n')
  }
  log(1, [{ 类: '员工', 内容: '进度：等你回答导出要不要带封面' }])
  log(3, [{ 类: '员工', 内容: '进度：等 6.2 sol 审代码' }])

  const theme = process.env.CREWDECK_TRAY_THEME === 'dark' ? 'dark' as const : undefined
  const openLog = path.join(place.root, 'opened.jsonl')
  const { app, page, page: _, ...rest } = await launch({ ...place, ...(theme ? { theme } : {}), env: { CREWDECK_TASKS: '1', CREWDECK_OPEN_LOG: openLog } })
  if (theme) await page.emulateMedia({ colorScheme: theme })
  run = { app, page, ...rest, ...place } as Launched
  await page.locator('.row[data-emp="甲"]').click()
  const tray = page.getByLabel('手上的活')
  await expect(tray).toBeVisible()
  await expect(tray.locator('.tray-title')).toHaveText('手上的活（4 件）')
  await expect(tray).toContainText('等你回答')
  await expect(tray).toContainText('修导出少一页')
  await expect(tray).toContainText('核对 Antigravity')
  await expect(tray).toContainText('大脑模型列表跟着各家更新')
  await expect(tray).not.toContainText('撤掉的活')
  // 等老板定的排最前
  await expect(tray.locator('.t-row')).toHaveCount(4)
  await expect(tray.locator('.t-row').first()).toContainText('修导出少一页')
  // 重启打断的活保留灰色标签，详细说明移到面板
  const cut = tray.locator('.t-row', { hasText: '重启打断的活' })
  await expect(cut.locator('.st-tag')).toHaveText('重启打断')
  await expect(cut.locator('.st-tag')).toHaveClass(/wait/)
  await expect(tray.locator('.t-prog')).toHaveCount(0)
  await expect(cut).not.toHaveClass(/is-bad/)
  await expect(tray).toContainText('重启打断 1')

  const evidence = process.env.CREWDECK_TRAY_EVIDENCE
  if (evidence) {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.show())
    await page.screenshot({ animations: 'disabled', path: path.join(evidence, '01-托盘.png') })
  }
  const done = tray.locator('.t-row', { hasText: longTitle })
  const panel = page.getByRole('complementary', { name: '进度记录' })
  await expect(done.locator('.st-tag')).toHaveText('待验收')
  const height = await tray.evaluate(el => el.getBoundingClientRect().height)
  await done.locator('.t-head').click()
  await expect(panel).toBeVisible()
  expect(await tray.evaluate(el => el.getBoundingClientRect().height)).toBe(height)
  expect(await panel.evaluate(el => el.getBoundingClientRect().left)).toBeGreaterThan(await tray.evaluate(el => el.getBoundingClientRect().right))
  await expect(panel.getByRole('heading')).toHaveText(longTitle)
  expect(await panel.getByRole('heading').evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().height > 40)).toBe(true)
  await expect(panel).toContainText('Claude Code')
  const meta = panel.locator('.progress-meta')
  await expect(meta).toHaveText(`Claude Code · ${longModel} · 思考 plus · 9 分钟`)
  // #142 大脑 · 模型 · 思考 · 用时一个字不省：放不下折行，不出省略号、不横向溢出、不压到关闭按钮
  const checkFit = async () => {
    const fit = await meta.evaluate(el => {
      const box = el.getBoundingClientRect(), close = el.closest('.progress-panel')!.querySelector('.round')!.getBoundingClientRect()
      const parts = [el, ...el.querySelectorAll('span')] as HTMLElement[]
      const clipped = parts.filter(p => p.scrollWidth > p.clientWidth + 1 || getComputedStyle(p).textOverflow === 'ellipsis').length
      const range = document.createRange(); range.selectNodeContents(el)
      const lines = [...range.getClientRects()]
      const panel = el.closest('.progress-panel')!.getBoundingClientRect()
      return {
        clipped, wraps: box.height > 24, inside: lines.every(r => r.left >= panel.left && r.right <= panel.right + 0.5),
        underClose: lines.some(r => r.right > close.left && r.left < close.right && r.bottom > close.top && r.top < close.bottom)
      }
    })
    expect(fit).toEqual({ clipped: 0, wraps: true, inside: true, underClose: false })
  }
  await checkFit()
  await expect(panel).toContainText('结果一句话')
  const records = panel.locator('.tl-box')
  await expect(records).toContainText('做完：验收页：')
  await expect(records).toContainText('验收页.html')
  const rows = records.locator('.tl-item')
  await expect(rows.first()).toContainText('第 48 步')
  await expect(rows.nth(1)).toContainText('第 47 步')
  const weight = (n: number) => rows.nth(n).evaluate(el => Number(getComputedStyle(el).fontWeight))
  expect(await weight(0)).toBeGreaterThan(await weight(1))
  expect(await records.evaluate(el => el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY === 'auto')).toBe(true)
  if (evidence) await page.screenshot({ animations: 'disabled', path: path.join(evidence, '02-展开进度.png') })
  await done.locator('.t-head').click()
  await expect(panel).toHaveCount(0)
  await cut.locator('.t-head').click()
  await expect(panel).toContainText('被重启打断，等员工接着安排')
  await panel.getByRole('button', { name: '关闭进度记录' }).click()
  await expect(panel).toHaveCount(0)
  await done.locator('.t-head').click()
  await expect(panel.getByRole('button', { name: /打开验收页/ })).toBeVisible()
  // 点行内按钮不切面板，打开成功后「待验收」还原成「做完」，仍能从面板再打开
  await done.getByRole('button', { name: '验收', exact: true }).click()
  const opened = () => fs.existsSync(openLog) ? fs.readFileSync(openLog, 'utf8').trim().split('\n').map(line => JSON.parse(line).目标) : []
  await expect.poll(opened).toEqual([pageFile])
  await expect(done.locator('.st-tag')).toHaveText('做完')
  await expect(done.locator('.t-verify')).toHaveCount(0)
  await panel.getByRole('button', { name: /打开验收页/ }).click()
  await expect.poll(opened).toEqual([pageFile, pageFile])
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
  // 最矮的窗口展开一长串进度、再写多行回复：发送按钮不能被裁掉
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(904, 560))
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(904)
  await page.getByLabel('输入框').fill(Array.from({ length: 9 }, (_, i) => `第 ${i + 1} 行回复`).join('\n'))
  await page.locator('.send').click({ trial: true })
  await expect(panel).toBeVisible()
  await checkFit()
  if (evidence) await page.screenshot({ animations: 'disabled', path: path.join(evidence, '03-窄窗口.png') })
  const send = await page.locator('.send').boundingBox()
  const innerHeight = await page.evaluate(() => window.innerHeight)
  expect(send).not.toBeNull()
  expect(send!.y + send!.height).toBeLessThanOrEqual(innerHeight + 1)
  await page.getByLabel('输入框').fill('')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1100, 720))
  // 收起
  await tray.getByRole('button', { name: '收起 ▾' }).click()
  await expect(tray.locator('.tray-body')).toBeHidden()
  await expect(panel).toHaveCount(0)
  await expect(tray.getByRole('button', { name: '展开 ▴' })).toBeVisible()
})

test('从真实分身对话派活：活和台账落在分身的文件夹，本人账下没有', async () => {
  const place = { root: tmp('tray-clone'), state: tmp('state') }
  const dir = seedEmployee(place.root, '甲', config({ 名字: '临时甲', 头衔: '盯进度', 主脑: 'claude' }), '我是临时甲。')
  acceptGuard(place, '甲')
  fs.writeFileSync(path.join(dir, '大脑设置.json'), JSON.stringify({ claude: { 模型: 'opus', 思考: 'high' } }))
  const { app, page, fake } = await launch({ ...place, env: { CREWDECK_TASKS: '1', FAKE_TASK_PILOT: '1', FAKE_CLAUDE_LIST: '1' } })
  run = { app, page, ...place } as Launched
  await page.locator('.row[data-emp="甲"]').click()
  await page.locator('.pill').click()
  await profileTab(page, '设置')
  const profile = page.getByRole('complementary', { name: '员工资料' })
  await profile.getByRole('button', { name: '开分身' }).click()
  await expect(page.locator('.pill')).toContainText('临时甲 · 2')
  const text = page.getByLabel('输入框')
  await text.fill('试派 分身核对')
  await text.press('Enter')
  const cloneDir = path.join(dir, '分身', fs.readdirSync(path.join(dir, '分身'))[0]!)
  await expect.poll(() => fs.existsSync(path.join(cloneDir, '活', '台账.json'))
    ? JSON.parse(fs.readFileSync(path.join(cloneDir, '活', '台账.json'), 'utf8')).活.map((x: { 标题: string; 状态: string }) => [x.标题, x.状态])
    : [], { timeout: 20_000 }).toEqual([['分身核对', '在做']])
  expect(fs.existsSync(path.join(dir, '活', '台账.json'))).toBe(false)
  // 托盘也在分身对话里出现
  await expect(page.getByLabel('手上的活')).toContainText('分身核对')
  await page.locator('.t-head').click()
  const panel = page.getByRole('complementary', { name: '进度记录' })
  await expect(panel.getByRole('heading')).toHaveText('分身核对')
  const meta = panel.locator('.progress-meta')
  await expect(meta).toContainText('Claude Code · Opus 9.1 · 思考 高 ·')
  fs.writeFileSync(path.join(cloneDir, '大脑设置.json'), JSON.stringify({ claude: { 模型: 'sonnet', 思考: 'low' } }))
  for (const name of ['放行-分身核对']) fs.writeFileSync(path.join(fake.mark, name), '')
  await expect.poll(() => {
    const file = path.join(cloneDir, '活', '台账.json')
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).活[0]?.状态 : ''
  }, { timeout: 20_000 }).toBe('做完')
  await expect(panel.locator('.tl-item').first()).toContainText('做完')
  await expect(meta).toContainText('Claude Code · Opus 9.1 · 思考 高 ·')
  await page.locator('.row[data-emp="甲"]').click()
  await expect(panel).toHaveCount(0)
})

test('总管的面板跟着推送更新，撤掉后再出现同号任务也不自动弹回', async () => {
  const { app, page } = run = await launch({ env: { CREWDECK_CHIEF: '1' }, theme: 'dark' })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.locator('.chief').click()
  await expect(page.locator('.pill')).toContainText('总管')
  const panel = page.getByRole('complementary', { name: '进度记录' })
  const push = (status?: string, note?: string) => app.evaluate(({ BrowserWindow }, tasks) => {
    BrowserWindow.getAllWindows()[0]!.webContents.send('crewdeck:live', { 员工: '总管', t: 'tray', 托盘: { 任务: tasks } })
  }, status ? [{
    编号: 1, 标题: '核对每周安排', 大脑: 'Codex', 状态: status, 进度: note ?? '等开工',
    记录: note ? [{ 时间: at(0), 一句: '排着' }, { 时间: at(1), 一句: note }] : []
  }] : [])
  await push('排着')
  await page.locator('.t-head').click()
  await expect(panel).toContainText('还没有进度记录')
  for (const [status, note] of [['等员工定', '确认日程'], ['卡住', '等材料'.repeat(80)]] as const) {
    await push(status, note)
    await expect(page.locator('.st-tag')).toHaveText(status)
    await expect(panel.locator('.tl-item').first()).toContainText(note)
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  }
  await push()
  await expect(panel).toHaveCount(0)
  await push('排着')
  await expect(page.locator('.t-head')).toBeVisible()
  await expect(panel).toHaveCount(0)
})

test('正文打开同一版验收页后重开仍是做完，另一页仍待验收，点普通文档换成预览', async () => {
  const place = { root: tmp('tray'), state: tmp('state') }
  const file = path.join(place.root, '验收.html')
  const other = path.join(place.root, '另一张.html')
  const md = path.join(place.root, '说明.md')
  for (const f of [file, other, md]) fs.writeFileSync(f, '测试内容')
  const dir = seedEmployee(place.root, '甲', config({ 主脑: 'claude' }), '临时员工。', [
    { 序号: 1, 时间: at(0), 类: '员工', 内容: `[说明](${md}) [验收页](${file}) [同一版](file://${file})` }
  ])
  acceptGuard(place, '甲')
  fs.mkdirSync(path.join(dir, '活'), { recursive: true })
  fs.writeFileSync(path.join(dir, '活', '台账.json'), JSON.stringify({
    版本: 1, 内部已接: 0, 已纠正: false, 活: [file, other].map((验收页, i) => task(i + 1, { 状态: '做完', 结束: at(5), 验收页 }))
  }))
  const opts = { ...place, env: { CREWDECK_TASKS: '1' } }
  const { app, page } = run = await launch(opts)
  await page.locator('.row[data-emp="甲"]').click()
  await expect(page.locator('.card.deliver')).toHaveCount(1)
  await expect(page.locator('.st-tag')).toHaveText(['待验收', '待验收'])
  await page.getByRole('link', { name: '验收页' }).click()
  await expect(page.locator('.st-tag')).toHaveText(['做完', '待验收'])
  await app.close()
  run = await launch(opts)
  const win = run.page
  await win.locator('.row[data-emp="甲"]').click()
  await expect(win.locator('.st-tag')).toHaveText(['做完', '待验收'])
  await win.locator('.t-head').last().click()
  const panel = win.getByRole('complementary', { name: '进度记录' })
  await panel.getByRole('button', { name: /打开验收页/ }).click()
  await expect(win.locator('.st-tag')).toHaveText(['做完', '做完'])
  await win.getByRole('link', { name: '说明' }).click()
  await expect(win.getByLabel('文件卡', { exact: true })).toContainText('测试内容')
  await expect(panel).toHaveCount(0)
  // 文件预览在 1100px 窗口会覆盖行的右半边，从左端还看得见的状态点进面板。
  await win.locator('.t-head .st-tag').first().click()
  await expect(win.locator('.filecard')).toHaveCount(0)
  await expect(panel).toBeVisible()
  await win.locator('.pill').click()
  await expect(panel).toHaveCount(0)
  fs.writeFileSync(file, '同名新版')
  await win.reload()
  await win.locator('.row[data-emp="甲"]').click()
  await expect(win.locator('.st-tag')).toHaveText(['待验收', '做完'])
})

test('做完后在分身发话，本人托盘里未汇报的那件变成普通做完，别的员工不受影响', async () => {
  const place = { root: tmp('tray-family'), state: tmp('state') }
  const file = path.join(place.root, '验收.html')
  fs.writeFileSync(file, '演练')
  for (const id of ['甲', '乙']) {
    const dir = seedEmployee(place.root, id, config({ 名字: id + '员工', 主脑: 'claude' }), '临时员工。')
    acceptGuard(place, id)
    fs.mkdirSync(path.join(dir, '活'), { recursive: true })
    fs.writeFileSync(path.join(dir, '活', '台账.json'), JSON.stringify({
      版本: 1, 内部已接: 0, 已纠正: false,
      活: [task(1, { 状态: '做完', 结束: at(5), 未交代: true, 验收页: file })]
    }))
  }
  const { page } = run = await launch({ ...place, env: { CREWDECK_TASKS: '1' } })
  await page.locator('.row[data-emp="甲"]').click()
  await expect(page.locator('.st-tag')).toHaveText('待验收')
  await page.locator('.pill').click()
  await profileTab(page, '设置')
  await page.getByRole('complementary', { name: '员工资料' }).getByRole('button', { name: '开分身' }).click()
  await expect(page.locator('.pill')).toContainText('甲员工 · 2')
  await page.getByLabel('输入框').fill('收到')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.log .say').last()).toBeVisible()
  await page.locator('.row[data-emp="甲"]').click()
  await expect(page.locator('.st-tag')).toHaveText('做完')
  await page.locator('.row[data-emp="乙"]').click()
  await expect(page.locator('.st-tag')).toHaveText('待验收')
})

test('老结案里的验收网址按原方式打开，普通外链不算验收', async () => {
  const place = { root: tmp('tray-web'), state: tmp('state') }
  const dir = seedEmployee(place.root, '甲', config({ 主脑: 'claude' }), '临时员工。', [
    { 序号: 1, 时间: at(0), 类: '员工', 内容: '[参考](https://example.test/doc)' }
  ])
  acceptGuard(place, '甲')
  const url = 'https://example.test/验收页.html'
  fs.mkdirSync(path.join(dir, '活'), { recursive: true })
  fs.writeFileSync(path.join(dir, '活', '台账.json'), JSON.stringify({
    版本: 1, 内部已接: 0, 已纠正: false, 活: [task(1, { 状态: '做完', 结束: at(5), 内容: '验收页：' + url })]
  }))
  const log = path.join(place.root, 'opened.jsonl')
  const { page } = run = await launch({ ...place, env: { CREWDECK_TASKS: '1', CREWDECK_OPEN_LOG: log } })
  await page.locator('.row[data-emp="甲"]').click()
  await page.getByRole('link', { name: '参考' }).click()
  await expect.poll(() => fs.existsSync(log)).toBe(true)
  await expect(page.locator('.st-tag')).toHaveText('待验收')
  await page.locator('.t-verify').click()
  await expect(page.locator('.st-tag')).toHaveText('做完')
  expect(fs.readFileSync(log, 'utf8')).toContain(url)
  expect(fs.readFileSync(path.join(place.state, '文件卡看过.json'), 'utf8')).not.toContain('example.test')
})
