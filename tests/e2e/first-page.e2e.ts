import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { appendEntry } from '../../src/main/conversation/log'
import { acceptGuard } from '../../src/main/employees/guard'
import { addMemory, listMemory } from '../../src/main/memory/store'
import { blankPage, titles } from '../../src/shared/long-page'
import { config, launch, seedEmployee, tmp, profileTab } from './helpers'

const body = titles.map((title, i) => '### ' + title + '\n' +
  Array.from({ length: [8, 10, 1, 11][i]! }, (_, j) => '- **演练' + i + '-' + j + '**：每次发布前确认').join('\n')).join('\n\n') + '\n'

function office() {
  const root = tmp('old'), state = tmp('state')
  const dir = seedEmployee(root, '研发', config({ 名字: '研发员工', 头衔: '用 Shipwright 帮你开发' }), '演练资料')
  const scenario = path.join(state, '场景')
  const file = path.join(dir, '记忆/长期要记的.md')
  const log = path.join(state, 'Logs/crewdeck.log')
  let bytes = 0
  for (let i = 1; i <= 143; i++) {
    const item = addMemory(dir, '旧档' + i + ' ' + '仅作演练资料'.repeat(50))
    bytes += fs.statSync(path.join(dir, '记忆', item.文件)).size
  }
  expect(bytes).toBeGreaterThan(128000)
  expect(bytes).toBeLessThan(133000)
  acceptGuard({ root, state }, '研发')
  const mode = (value: string) => fs.writeFileSync(scenario, value)
  const open = (ms = 12000, env: Record<string, string> = {}) => launch({ root, state, env: {
    ...env,
    CREWDECK_FIRST_PAGE_MS: String(ms), FAKE_FIRST_PAGE: scenario, FAKE_HANDOFF_BODY: body
  } })
  return { root, state, dir, log, file, open, mode }
}

function controls(page: Page) {
  const section = page.getByRole('region', { name: '长期要记的' })
  const tray = page.locator('.tray .t-head').filter({ hasText: '研发员工 · 第一版长期页' })
  const retry = page.locator('.todo-row').filter({ hasText: '重新整理' })
  const ready = page.locator('.todo-row').filter({ hasText: '看一眼长期页' })
  const send = async (text: string) => {
    const box = page.getByLabel('输入框')
    await box.fill(text)
    await box.press('Enter')
  }
  const review = async () => {
    await ready.click()
    await expect(section).toBeInViewport()
    await section.getByText('看一眼', { exact: true }).click()
    await expect(section.getByRole('dialog')).toContainText('演练3-10')
  }
  return { section, tray, retry, ready, send, review }
}

test('整-01/02/03/04/05/06/07/08/10/11/12 143 条旧档首句照回，超时再试，写失败后采用，下一句接新页和待归位条目', async () => {
  const o = office()
  o.mode('等待')
  const { page, app, fake } = await o.open(4500, { FAKE_LONG_PAGE: o.file })
  try {
    const { section, tray, retry, ready, send, review } = controls(page)
    await page.locator('[data-emp="研发"]').first().click()
    await send('你好')
    await expect(page.locator('.say').last()).toContainText('收到：你好')
    await expect(tray.locator('.st-tag.run')).toHaveText('在整理')
    await expect(tray.locator('.t-meta')).toHaveText(/^\d+ 秒$/)
    await expect(page.locator('.tray-title')).toHaveText('手上的活（1 件）')
    await expect(page.locator('.tray-stat')).toHaveText('在做 1')
    await tray.locator('.t-chev').click()
    await expect(section).toBeInViewport()
    await expect(section).toContainText('正在整理第一版长期页')
    await expect(section).not.toContainText('还是空的')
    await expect(retry).toHaveCount(0)
    await expect(section).toContainText('旧记忆比较多（143 条），20 分钟没写完。之前开场照旧带最近 20 条', { timeout: 10000 })
    await expect(tray).toHaveCount(0)
    await expect(retry).toHaveCount(1)
    await expect(page.locator('.card.long-page')).toHaveCount(0)
    const log = () => fs.readFileSync(o.log, 'utf8')
    expect(log()).toMatch(/整理失败.*Codex.*模型=.*143 条.*用时=\d+ms.*20 分钟没写完/)
    await page.getByLabel('关上资料').click()
    await retry.click()
    await expect(section).toBeInViewport()
    await section.getByText('重新整理', { exact: true }).click()
    await expect(section).toContainText('正在整理第一版长期页')
    await expect(retry).toHaveCount(0)
    await expect(tray).toBeVisible()
    await expect.poll(() => fake.read().filter(x => x.类 === '整理').length).toBe(2)
    expect(fake.read().find(x => x.类 === '整理')?.字节).toBeGreaterThan(129000)
    o.mode('正常')
    await expect(ready).toHaveCount(1)
    await expect(tray).toHaveCount(0)
    await expect(section).toContainText('从以前记的 143 条整理出 30 条')
    expect(log().match(/整理开始/g)).toHaveLength(2)
    expect(log().match(/整理成功/g)).toHaveLength(1)
    await app.evaluate(() => {
      console.warn('窗口演练警告')
      console.error('窗口演练错误')
    })
    expect(log()).toContain('[warn] 窗口演练警告')
    expect(log()).toContain('[error] 窗口演练错误')
    await page.getByLabel('关上资料').click()
    await send('记住这句')
    await expect.poll(() => listMemory(o.dir, Infinity).length).toBe(144)
    await review()
    const use = section.getByText('用新的', { exact: true })
    fs.chmodSync(path.dirname(o.file), 0o555)
    try {
      await use.click()
      await expect(section.getByRole('alert')).toHaveText('没换上：员工文件夹写不进去。再点一次「用新的」试试。')
      expect(fs.existsSync(o.file)).toBe(false)
      await expect(ready).toHaveCount(1)
    } finally { fs.chmodSync(path.dirname(o.file), 0o755) }
    await use.click()
    await expect(section).toContainText('看全部')
    await expect(ready).toHaveCount(0)
    await expect(page.locator('.todo-empty')).toBeVisible()
    expect(fs.readFileSync(o.file, 'utf8')).toBe(body)
    await send('继续核对')
    const input = (start: string) => fake.read().find(r => r.类 === '一轮' && String(r.内容).startsWith(start))?.内容
    await expect.poll(() => input('继续核对')).toContain('演练3-10')
    expect(input('继续核对')).toContain('整理之后又记下的 1 条，请归进长期页合适的节\n- 老板喜欢短句')
    await send('演练写偏好')
    await expect.poll(() => fs.readFileSync(o.file, 'utf8')).toContain('老板喜欢短句')
    expect(input('演练写偏好')).toContain('整理之后又记下的 1 条')
    await send('归位后核对')
    await expect.poll(() => input('归位后核对')).toBeTruthy()
    expect(input('归位后核对')).not.toContain('整理之后又记下的')
  } finally { await app.close() }
})

test('整-03/04/05/06/07/09/11/12 大脑报错，重开自动再试，缺一节再重跑，不用从空页开始', async () => {
  const o = office()
  o.mode('报错')
  let run = await o.open()
  try {
    await run.page.locator('[data-emp="研发"]').first().click()
    const first = controls(run.page)
    await first.send('你好')
    await first.retry.click()
    await expect(first.section).toContainText('Codex 说：「已达到使用上限，19:00 后恢复。」')
    await first.send('记住这句')
    await expect.poll(() => listMemory(o.dir, Infinity).length).toBe(144)
    await run.app.close()
    o.mode('等待')
    run = await o.open()
    const { page, fake } = run
    const { section, tray, retry, ready, send, review } = controls(page)
    await page.locator('[data-emp="研发"]').first().click()
    await expect(tray).toBeVisible()
    await expect(retry).toHaveCount(0)
    await page.locator('.pill').click()
    await expect(section).toContainText('正在整理第一版长期页')
    await expect.poll(() => fake.read().find(x => x.类 === '整理')?.新规矩).toBe(true)
    o.mode('缺节')
    await expect(section).toContainText('整理出来的内容缺「东西在哪」这一节，没法用。')
    await expect(retry).toHaveCount(1)
    o.mode('正常')
    await section.getByText('重新整理', { exact: true }).click()
    await expect(ready).toHaveCount(1)
    await expect(page.locator('.card.long-page')).toHaveCount(0)
    await review()
    await section.getByText('不用', { exact: true }).click()
    await expect(section).toContainText('没用这版，从空白长期页开始；以前的记忆留在它文件夹里。')
    await expect(ready).toHaveCount(0)
    expect(fs.readFileSync(o.file, 'utf8')).toBe(blankPage)
    await send('记住这句')
    await expect.poll(() => fake.read().find(x => x.类 === '一轮')?.内容).toContain('长期要记的（你自己维护）')
    await expect(page.locator('.say').last()).toContainText('老板喜欢短句')
    // 失败后新增的一条已在重试快照里，即使不用，也不能把旧快照重新塞回开场。
    expect(fake.read().find(x => x.类 === '一轮')?.内容).not.toContain('整理之后又记下的')
    expect(listMemory(o.dir, Infinity)).toHaveLength(144)
  } finally { await run.app.close() }
})

for (const same of [false, true]) test(`整-08/09 ${same ? '本人含普通活' : '两名员工'}整理与日报并列，关闭应用收回整理进程组`, async () => {
  const o = office()
  const name = same ? '研发员工' : '黄金投资研究员'
  const writer = same ? o.dir : seedEmployee(o.root, '研究', config({ 名字: name }), '隔离资料')
  if (!same) acceptGuard(o, '研究')
  appendEntry(writer, '你', '日报素材', new Date('2026-12-18T01:27:00'))
  const gate = path.join(o.root, '暂停日报')
  const pids = tmp('page-pids')
  fs.writeFileSync(gate, '')
  o.mode('正常')
  const { page, app } = await o.open(30000, {
    CREWDECK_NOW: '2026-12-18T02:59:00', FAKE_HANDOFF_WAIT: gate,
    CREWDECK_TASKS: '1', FAKE_DAILY_CHILD: '1', FAKE_BRAIN_PIDS: pids
  })
  const pid = (name: string) => Number(fs.readFileSync(path.join(pids, name), 'utf8'))
  let group: number[] = []
  try {
    await page.locator('.row[data-emp="研发"]').click()
    const { send, tray } = controls(page)
    await send('核对')
    await expect(tray).toBeVisible()
    await expect.poll(() => fs.existsSync(path.join(pids, 'child'))).toBe(true)
    group = [pid('parent'), pid('child')]
    if (same) {
      const tasks = path.join(o.dir, '活')
      fs.mkdirSync(tasks, { recursive: true })
      fs.writeFileSync(path.join(tasks, '台账.json'), JSON.stringify({ 版本: 1, 内部已接: 0, 已纠正: false, 活: [{
        编号: 1, UUID: '00000000-0000-4000-8000-000000007777', 标题: '普通活', 交代: '隔离演练',
        方式: '只读', 状态: '做完', 子轮: 1, 已交给: 1, 顺序: 1, 未交代: true
      }] }))
    } else await page.locator('.row[data-emp="研究"]').click()
    await page.locator('.pill').click()
    await profileTab(page, '设置')
    const sw = page.getByRole('switch', { name: '每日总结' })
    await sw.click()
    await expect(sw).toHaveAttribute('aria-checked', 'true')
    await app.evaluate(() => {
      const g = globalThis as unknown as { __crewdeckSetNow(s: string): void; __crewdeckTickRoutines(): Promise<void> }
      g.__crewdeckSetNow('2026-12-18T03:00:00')
      void g.__crewdeckTickRoutines()
    })
    const daily = page.locator('.tray .t-head').filter({ hasText: name + ' · 昨天的日报' })
    await expect(daily.locator('.st-tag.run')).toHaveText('在写')
    await expect(tray).toBeVisible()
    if (same) await expect(page.locator('.tray')).toContainText('普通活')
    await expect(page.locator('.tray-title')).toHaveText(same ? '手上的活（3 件）' : '手上的活（2 件）')
    await expect(page.locator('.tray-stat')).toHaveText('在做 2')
    await page.locator('.tray-toggle').click()
    await expect(tray).toHaveCount(0)
    await expect(daily).toHaveCount(0)
    await page.locator('.tray-toggle').click()
    await tray.click()
    await expect(page.locator('.panel .head')).toContainText('研发员工')
    await expect(page.getByRole('region', { name: '长期要记的' })).toBeInViewport()
    await daily.locator('.t-chev').click()
    await expect(page.locator('.panel .head')).toContainText(name)
    await expect(page.getByRole('region', { name: '每日总结 · 最近 3 份' })).toBeInViewport()
    await profileTab(page, '设置')
    await sw.click()
    await expect(daily).toHaveCount(0)
    await expect(tray).toBeVisible()
    await expect(page.locator('.tray-title')).toHaveText(same ? '手上的活（2 件）' : '手上的活（1 件）')
    await expect(page.locator('.tray-stat')).toHaveText('在做 1')
  } finally { await app.close() }
  for (const n of group) expect(() => process.kill(n, 0)).toThrow()
})

test('#147 规-12 长期页预览开着，又打开部门那一页：Esc 先关部门页，预览还在；再按才关预览', async () => {
  const o = office()
  o.mode('正常')
  const { page, app } = await o.open()
  try {
    const { section, ready, send, review } = controls(page)
    await page.evaluate(async () => {
      const now = await window.crewdeck.departments()
      await window.crewdeck.departmentsAct({ 做: '分好', 部门: [{ 名字: '研发', 名单: now.在册 }] })
    })
    await page.reload()
    await page.locator('.row[data-emp="研发"]').click()
    await send('你好')
    await expect(ready).toHaveCount(1, { timeout: 20_000 })
    await review()
    const doc = page.locator('.first-doc')
    await page.getByRole('button', { name: '＋部门' }).click()
    await expect(page.locator('.dept-page')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('.dept-page')).toHaveCount(0)
    await expect(doc).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(doc).toHaveCount(0)
  } finally { await app.close() }
})
