import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, launch, seedEmployee, tmp, type Launched } from './helpers'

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
        标题: '大脑模型列表跟着各家更新', 状态: '做完', 内容: `正文里的旧结果\n验收页：${oldPage}`, 结果: '结果一句话', 验收页: pageFile, 结束: at(9),
        经过: [{ 时间: at(6), 状态: '排队' }, { 时间: at(7), 状态: '在做' }, { 时间: at(9), 状态: '做完', 文本: '验收页：' + pageFile }],
        进度记录: Array.from({ length: 18 }, (_, i) => ({ 时间: at(10 + i), 一句: `第 ${i + 1} 步` }))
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
  // 重启打断的活：灰色标签、那行固定写等员工接着安排，不算卡住
  const cut = tray.locator('.t-row', { hasText: '重启打断的活' })
  await expect(cut.locator('.st-tag')).toHaveText('重启打断')
  await expect(cut.locator('.st-tag')).toHaveClass(/wait/)
  await expect(cut.locator('.t-prog')).toHaveText('被重启打断，等员工接着安排')
  await expect(cut).not.toHaveClass(/is-bad/)
  await expect(tray).toContainText('重启打断 1')

  const evidence = process.env.CREWDECK_TRAY_EVIDENCE
  if (evidence) {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.show())
    await page.screenshot({ animations: 'disabled', path: path.join(evidence, '01-托盘.png') })
  }
  // 做完那行用结案里明写的结果，不是正文第一句
  await expect(tray.locator('.t-row', { hasText: '大脑模型列表跟着各家更新' }).locator('.t-prog')).toHaveText('结果一句话')
  // 展开做完的看进度记录
  await tray.locator('.t-row', { hasText: '大脑模型列表跟着各家更新' }).locator('.t-head').click()
  await expect(tray.locator('.t-row', { hasText: '大脑模型列表跟着各家更新' }).locator('.tl-box')).toContainText('做完：验收页：')
  await expect(tray.locator('.t-row', { hasText: '大脑模型列表跟着各家更新' }).locator('.tl-box')).toContainText('验收页.html')
  if (evidence) await page.screenshot({ animations: 'disabled', path: path.join(evidence, '02-展开进度.png') })
  // 点验收页：交给系统默认程序；测试模式只记要打开的路径，不开查看窗口
  await tray.getByRole('button', { name: '验收页 ↗' }).click()
  await expect.poll(() => (fs.existsSync(openLog) ? fs.readFileSync(openLog, 'utf8') : '')).toContain(pageFile)
  await page.waitForTimeout(400)
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
  // 窄窗口（应用支持的 900px）也要看得见每件活交给哪家大脑
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(900, 640))
  await expect(tray).toContainText('Claude Code')
  // 最矮的窗口展开一长串进度、再写多行回复：发送按钮不能被裁掉
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(900, 560))
  await page.getByLabel('输入框').fill(Array.from({ length: 9 }, (_, i) => `第 ${i + 1} 行回复`).join('\n'))
  const send = await page.locator('.send').boundingBox()
  const innerHeight = await page.evaluate(() => window.innerHeight)
  expect(send).not.toBeNull()
  expect(send!.y + send!.height).toBeLessThanOrEqual(innerHeight + 1)
  await page.getByLabel('输入框').fill('')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1100, 720))
  // 收起
  await tray.getByRole('button', { name: '收起 ▾' }).click()
  await expect(tray.locator('.tray-body')).toBeHidden()
  await expect(tray.getByRole('button', { name: '展开 ▴' })).toBeVisible()
})

test('从真实分身对话派活：活和台账落在分身的文件夹，本人账下没有', async () => {
  const place = { root: tmp('tray-clone'), state: tmp('state') }
  const dir = seedEmployee(place.root, '甲', config({ 名字: '临时甲', 头衔: '盯进度', 主脑: 'claude' }), '我是临时甲。')
  acceptGuard(place, '甲')
  const { app, page, fake } = await launch({ ...place, env: { CREWDECK_TASKS: '1', FAKE_TASK_PILOT: '1' } })
  run = { app, page, ...place } as Launched
  await page.locator('.row[data-emp="甲"]').click()
  await page.locator('.pill').click()
  const profile = page.getByRole('complementary', { name: '员工资料' })
  await profile.getByRole('button', { name: '开一个分身' }).click()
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
  for (const name of ['放行-分身核对']) fs.writeFileSync(path.join(fake.mark, name), '')
  await expect.poll(() => {
    const file = path.join(cloneDir, '活', '台账.json')
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).活[0]?.状态 : ''
  }, { timeout: 20_000 }).toBe('做完')
})
