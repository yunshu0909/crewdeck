import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { appendEntry, readLog } from '../../src/main/conversation/log'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, launch, seedEmployee, tmp, profileTab } from './helpers'

test('测-09/11 开关重开还在，后台写完托盘消失，资料里只读，关了保留原件', async () => {
  const root = tmp('root'), state = tmp('state')
  const dir = seedEmployee(root, '甲', config({ 名字: '研发员工' }), '演练资料')
  const wait = path.join(root, '暂停')
  const file = path.join(dir, '记忆/日报/2026-12-17.md')
  const env = { CREWDECK_NOW: '2026-12-18T02:59:00', FAKE_HANDOFF_WAIT: wait,
    FAKE_HANDOFF_BODY: '# 2026-12-17　完成验收\n\n## 今天做完的\n- 一份交付' }
  acceptGuard({ root, state }, '甲')
  appendEntry(dir, '你', '收尾', new Date('2026-12-18T01:27:00'))
  fs.writeFileSync(wait, '')
  for (const first of [true, false]) {
    const { app, page } = await launch({ root, state, env })
    try {
      await page.locator('.row[data-emp="甲"]').click()
      await page.locator('.pill').click()
      // 三页分流（#138）：开关在「设置」，最近的日报在「上下文」
      await profileTab(page, '设置')
      const setting = page.getByRole('region', { name: '每日总结', exact: true })
      const panel = page.getByRole('region', { name: '每日总结 · 最近 3 份' })
      const sw = setting.getByRole('switch')
      if (first) {
        await expect(sw).toHaveAttribute('aria-checked', 'false', { timeout: 2500 })
        await expect(setting).toContainText('关着。打开后每天凌晨 3 点写前一天的日报')
        await sw.click()
      }
      await expect(sw).toHaveAttribute('aria-checked', 'true')
      await profileTab(page, '上下文')
      await expect(panel).toContainText('还没有日报，明天凌晨 3 点写第一份')
      if (first) continue
      const before = readLog(dir).entries
      await app.evaluate(() => {
        const g = globalThis as unknown as { __crewdeckSetNow(s: string): void; __crewdeckTickRoutines(): Promise<void> }
        g.__crewdeckSetNow('2026-12-18T03:00:00')
        void g.__crewdeckTickRoutines()
      })
      const writing = page.locator('.tray .t-head').filter({ hasText: '研发员工 · 昨天的日报' })
      await expect(writing.locator('.st-tag.run')).toHaveText('在写')
      await expect(page.locator('.tray-title')).toHaveText('手上的活（1 件）')
      await expect(page.locator('.tray-stat')).toHaveText('在做 1')
      await expect(writing.locator('.t-meta')).toHaveText(/^\d+ 秒$/)
      await page.getByLabel('关上资料').click()
      await writing.click()
      await expect(panel).toBeInViewport()
      expect(fs.existsSync(file)).toBe(false)
      fs.unlinkSync(wait)
      await expect(page.locator('.tray')).toHaveCount(0)
      await panel.getByText('完成验收', { exact: true }).click()
      await expect(page.getByRole('dialog')).toContainText('一份交付')
      await page.keyboard.press('Escape')
      await profileTab(page, '设置')
      await sw.click()
      await expect(sw).toHaveAttribute('aria-checked', 'false')
      await profileTab(page, '上下文')
      await expect(panel).not.toContainText('完成验收')
      expect(fs.readFileSync(file, 'utf8').trim()).toBe(env.FAKE_HANDOFF_BODY)
      expect(readLog(dir).entries).toEqual(before)
    } finally { await app.close() }
  }
})

test('测-10 睡醒后网络稳定就补写，关闭开关收掉独立会话和它的子进程', async () => {
  const root = tmp('root'), state = tmp('state'), pids = tmp('daily-pids')
  const dir = seedEmployee(root, '甲', config({ 名字: '研发员工' }), '演练资料')
  acceptGuard({ root, state }, '甲')
  appendEntry(dir, '你', '周五的工作', new Date('2026-12-18T17:00:00'))
  const { app, page } = await launch({ root, state, env: {
    CREWDECK_NOW: '2026-12-18T22:00:00', FAKE_BRAIN_PIDS: pids, FAKE_DAILY_CHILD: '1',
    FAKE_HANDOFF_WAIT: root, FAKE_HANDOFF_BODY: '# 2026-12-18　演练'
  } })
  const pid = (name: string) => Number(fs.readFileSync(path.join(pids, name), 'utf8'))
  const alive = (n: number) => { try { process.kill(n, 0); return true } catch { return false } }
  try {
    await page.locator('.row[data-emp="甲"]').click()
    await page.locator('.pill').click()
    await profileTab(page, '设置')
    const sw = page.getByRole('switch', { name: '每日总结' })
    await sw.click()
    await expect(sw).toHaveAttribute('aria-checked', 'true')
    await app.evaluate(({ powerMonitor }) => {
      powerMonitor.emit('suspend')
      const g = globalThis as unknown as { __crewdeckSetNow(s: string): void }
      g.__crewdeckSetNow('2026-12-21T09:12:00')
      powerMonitor.emit('resume')
    })
    const tray = page.locator('.tray .t-head').filter({ hasText: '研发员工 · 昨天的日报' })
    await expect(tray.locator('.st-tag.run')).toHaveText('在补写', { timeout: 12000 })
    await expect(page.locator('.tray-stat')).toHaveText('在做 1')
    await expect.poll(() => fs.existsSync(path.join(pids, 'child'))).toBe(true)
    const group = [pid('parent'), pid('child')]
    expect(group.every(alive)).toBe(true)
    await sw.click()
    await expect(tray).toHaveCount(0)
    await expect.poll(() => group.some(alive), { timeout: 3000 }).toBe(false)
    expect(fs.existsSync(path.join(dir, '记忆/日报/2026-12-18.md'))).toBe(false)
  } finally {
    await app.close()
    for (const name of ['parent', 'child']) {
      if (!fs.existsSync(path.join(pids, name))) continue
      try { process.kill(pid(name), 'SIGKILL') } catch { /* 已退出 */ }
    }
  }
})
