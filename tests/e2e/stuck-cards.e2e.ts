import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, launch, seedEmployee, tmp, type Launched } from './helpers'

let run: Launched | undefined
test.afterEach(async () => { await run?.app.close(); run = undefined })

const at = (minutes: number) => new Date(Date.UTC(2026, 11, 11, 0, minutes)).toISOString()

function task(n: number, fields: Record<string, unknown> = {}) {
  return {
    编号: n, UUID: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    标题: `临时任务 ${n}`, 交代: `核对临时文件 ${n}`, 方式: '会改',
    状态: '卡住', 内容: '等临时文件准备好', 子轮: 1, 已交给: 1, 顺序: n, 结束: at(0),
    经过: [{ 状态: '在做', 时间: at(-1) }, { 状态: '卡住', 时间: at(0) }], ...fields
  }
}

async function fixture(tasks: ReturnType<typeof task>[]) {
  const place = { root: tmp('stuck'), state: tmp('state') }
  const dir = seedEmployee(place.root, '甲', config({ 名字: '临时甲', 主脑: 'claude' }), '我是临时甲。')
  acceptGuard(place, '甲')
  const work = path.join(dir, '活')
  const ledger = path.join(work, '台账.json')
  const noticeLog = path.join(place.state, 'notifications.jsonl')
  const readRows = (log: string) => fs.existsSync(log)
    ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
    : []
  fs.mkdirSync(work)
  fs.writeFileSync(ledger, JSON.stringify({ 版本: 1, 内部已接: 0, 已纠正: false, 活: tasks }))
  const open = async (env: Record<string, string> = {}) => {
    run = await launch({ ...place, env: {
      CREWDECK_TASKS: '1', CREWDECK_NOW: at(0), FAKE_TASK_PILOT: '1', CREWDECK_NOTIFY_LOG: noticeLog, ...env
    } })
    return run
  }
  const internal = () => readRows(path.join(work, '内部轮.jsonl'))
  const inputs = (): string[] => internal().filter((row) => row.类 === '输入').map((row) => row.内容)
  const completions = () => internal().filter((row) => row.类 === '收尾' && row.内容?.完成)
  const startFailures = () => internal().filter((row) => row.类 === '失败').map((row) => row.内容)
  const failures = () => internal().filter((row) => row.类 === '收尾' && row.内容?.完成 === false)
  const notifications = () => readRows(noticeLog).filter((row) => row.通知)
  const helperStarted = (n: number, time: string) => {
    const log = path.join(work, task(n).UUID, '对话')
    fs.mkdirSync(log, { recursive: true })
    fs.writeFileSync(path.join(log, '0001.jsonl'), JSON.stringify({ 序号: 1, 时间: time, 类: '用户', 内容: '临时交代' }) + '\n')
  }
  return { state: place.state, open, inputs, completions, startFailures, failures, notifications, ledger, helperStarted }
}

async function tick(app: Launched['app'], time: string) {
  await app.evaluate(async (_, iso) => {
    const hooks = globalThis as unknown as { __crewdeckSetNow: (value: string) => void; __crewdeckTickStuckTasks?: () => void }
    hooks.__crewdeckSetNow(iso)
    hooks.__crewdeckTickStuckTasks?.()
  }, time)
}

// 计划用例 1：假时钟、同员工合并、已撤掉的略过，补叫过后重启也不再叫。
test('卡住半小时后叫员工一次，几张到期卡一起列出', async () => {
  const data = await fixture([
    task(1),
    task(2, { 结束: undefined }),
    task(3, { 状态: '不做了', 标题: '早已撤掉' })
  ])
  const { app, page } = await data.open()
  await tick(app, new Date(Date.parse(at(30)) - 1_000).toISOString())
  await page.waitForTimeout(500)
  expect(data.inputs()).toEqual([])
  await tick(app, at(30))
  await expect.poll(data.inputs).toEqual([expect.stringContaining('卡住超过半小时')])
  const [input] = data.inputs()
  expect(input).toContain('临时任务 1')
  expect(input).toContain('临时任务 2')
  expect(input).not.toContain('早已撤掉')
  expect(input).toContain('投「做完」')
  await expect.poll(data.completions).toHaveLength(1)
  expect(data.notifications()).toEqual([])
  await tick(app, at(180))
  await app.close()
  run = undefined
  const reopened = await data.open()
  await tick(reopened.app, at(1440))
  await reopened.page.waitForTimeout(600)
  expect(data.inputs()).toHaveLength(1)
})

// 计划用例 2：明确的同任务做完卡提供线索，旧卡仍由员工收尾。
test('提醒引用明确接替且做完的卡，跳过同名同交代的另一次活', async () => {
  const project = tmp('stuck-project')
  const done = { 状态: '做完', 结束: at(10), 经过: [], 结果: '已核对' }
  const data = await fixture([
    task(1, { 目录: project }),
    task(2, { ...done, 接替: { 编号: 1, 子轮: 1 }, 标题: '后续核对与修复', 目录: project }),
    task(3, { ...done, 标题: '临时任务 1', 交代: '核对临时文件 1', 目录: project }),
    task(4, { ...done, 接替: { 编号: 5, 子轮: 1 } }),
    task(5, { 子轮: 2, 已交给: 2 })
  ])
  const { app } = await data.open()
  await tick(app, at(30))
  await expect.poll(data.inputs).toEqual([expect.stringContaining('接替它的编号 2 已做完')])
  const [input] = data.inputs()
  expect(input).not.toMatch(/接替它的编号 [345]/)
  expect(JSON.parse(fs.readFileSync(data.ledger, 'utf8')).活[0].状态).toBe('卡住')
})

test('大脑未能启动时，留一次延时补试机会', async () => {
  const data = await fixture([task(1)])
  const { app } = await data.open({ FAKE_CLAUDE_LOGIN: 'none' })
  await tick(app, at(30))
  await expect.poll(data.startFailures).toEqual([expect.stringContaining('没登录')])
  expect(JSON.parse(fs.readFileSync(data.ledger, 'utf8')).活[0].卡住复查.次数).toBe(1)
  expect(data.inputs()).toEqual([])
  await app.close()
  run = undefined
  const recovered = await data.open()
  await tick(recovered.app, at(40))
  await expect.poll(data.inputs).toEqual([expect.stringContaining('临时任务 1')])
})

test('额度长时间未恢复时按延长的间隔补试，次数用完后停止', async () => {
  const data = await fixture([task(1, { 标题: '核对额度用完的导出' })])
  const { app } = await data.open({ FAKE_TASK_PILOT: '0' })
  await tick(app, at(30))
  await expect.poll(data.failures).toHaveLength(1)
  await tick(app, at(39))
  expect(JSON.parse(fs.readFileSync(data.ledger, 'utf8')).活[0].卡住复查.次数).toBe(1)
  await tick(app, at(40))
  await expect.poll(data.failures).toHaveLength(2)
  await tick(app, at(399))
  expect(JSON.parse(fs.readFileSync(data.ledger, 'utf8')).活[0].卡住复查.次数).toBe(2)
  await tick(app, at(400))
  await expect.poll(data.failures).toHaveLength(3)
  await tick(app, at(1840))
  await expect.poll(data.failures).toHaveLength(4)
  await tick(app, at(10_080))
  expect(JSON.parse(fs.readFileSync(data.ledger, 'utf8')).活[0].卡住复查.次数).toBe(4)
})

test('旧卡缺少卡住时间，重启后仍可按首次观察时间补叫', async () => {
  const data = await fixture([task(1, { 结束: '无效时间', 经过: [] })])
  const { app, page } = await data.open()
  await tick(app, at(0))
  await page.waitForTimeout(500)
  expect(data.inputs()).toEqual([])
  await app.close()
  run = undefined
  const reopened = await data.open()
  await tick(reopened.app, at(30))
  await expect.poll(data.inputs).toEqual([expect.stringContaining('临时任务 1')])
})

// 计划用例 3：直接验证真实托盘上的时间，每个窗口使用临时员工。
test('卡住行的时间随时钟走，做完行仍显示耗时', async () => {
  const data = await fixture([
    task(1, { 标题: '检查报表导出', 模型: 'claude-opus-5-5', 思考: 'xhigh' }),
    task(2, { 标题: '核对附件预览', 实际大脑: 'dsh', 实际模型: 'deepseek-flash', 结束: undefined, 经过: [{ 状态: '卡住', 时间: at(-1440) }] }),
    task(3, { 标题: '整理测试记录', 大脑: 'codex', 模型: 'gpt-6.3-astra', 思考: 'high', 状态: '做完', 结果: '已核对', 结束: at(-10), 经过: [{ 状态: '在做', 时间: at(-15) }] }),
    task(4, { 标题: '核对上周报告', 大脑: 'codex', 状态: '做完', 结果: '报告已核对', 结束: at(-10), 经过: [{ 状态: '在做', 时间: at(-11) }] })
  ])
  fs.writeFileSync(path.join(data.state, '大脑可选模型.json'), JSON.stringify({
    codex: { 模型: [{ id: 'gpt-6.3-astra', 名字: 'GPT-6.3-Astra', 思考: ['high'] }] }
  }))
  data.helperStarted(1, at(-1))
  data.helperStarted(3, at(-15))
  const { page } = await data.open()
  await page.clock.install({ time: new Date(at(5)) })
  await page.reload()
  await page.locator('.row[data-emp="甲"]').click()
  const tray = page.getByLabel('手上的活')
  const duration = (title: string) => tray.locator('.t-row', { hasText: title }).locator('.t-meta span').last()
  await expect(duration('检查报表导出')).toHaveText('卡了 5 分钟')
  await expect(duration('整理测试记录')).toHaveText('5 分钟')
  const panel = page.getByRole('complementary', { name: '进度记录' })
  const meta = panel.locator('.progress-meta')
  const show = (title: string) => tray.getByRole('button', { name: new RegExp(title) }).click()
  await show('检查报表导出')
  await expect(meta).toHaveText('Claude Code · Opus 5.5 · 思考 很高 · 卡了 5 分钟')
  expect(await meta.evaluate(el => {
    const box = el.getBoundingClientRect(), close = el.closest('.progress-panel')!.querySelector('.round')!.getBoundingClientRect()
    return { 一行: box.height < 24, 压到关闭: box.right > close.left && box.top < close.bottom }
  }), '#142 正常长度的模型名一行显示完，短标题下也不压到关闭按钮').toEqual({ 一行: true, 压到关闭: false })
  await page.clock.fastForward(2 * 24 * 60 * 60 * 1000)
  await expect(duration('检查报表导出')).toHaveText('卡了 2 天')
  await expect(duration('核对附件预览')).toHaveText('卡了 3 天')
  await expect(duration('整理测试记录')).toHaveText('5 分钟')
  await expect(meta).toHaveText('Claude Code · Opus 5.5 · 思考 很高 · 卡了 2 天')
  await expect(tray).not.toContainText(/Opus|Astra|思考/)
  const shots = process.env.CREWDECK_MODEL_EVIDENCE
  await show('核对附件预览')
  await expect(meta).toHaveText('DeepSeek Harness · deepseek-flash · 卡了 3 天')
  await show('整理测试记录')
  await expect(meta).toHaveText('Codex · GPT-6.3-Astra · 思考 高 · 5 分钟')
  if (shots) await panel.screenshot({ path: path.join(shots, '模型和档位.png'), animations: 'disabled' })
  const light = await meta.evaluate(el => getComputedStyle(el).color)
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(meta).not.toHaveCSS('color', light)
  if (shots) await panel.screenshot({ path: path.join(shots, '模型和档位-深色.png'), animations: 'disabled' })
  await show('核对上周报告')
  await expect(meta).toHaveText('Codex · 1 分钟')
  if (shots) await panel.screenshot({ path: path.join(shots, '旧活.png'), animations: 'disabled' })
  await page.emulateMedia({ colorScheme: 'light' })
  await show('核对上周报告')
  const evidence = process.env.CREWDECK_STUCK_EVIDENCE
  if (evidence) await tray.screenshot({ path: path.join(evidence, '改后-托盘.png'), animations: 'disabled' })
})
