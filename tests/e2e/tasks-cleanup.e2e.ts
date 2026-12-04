import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
import { expect, test } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, launch, seedEmployee, tmp, type Launched } from './helpers'

// 后台子活的大脑进程必须跟着测试收干净：崩过一次、重开之后马上退出也不能把它落在机器上。

let opened: Launched | undefined
let orphan: number | undefined

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test.afterEach(async () => {
  if (opened) {
    if (!opened.app.process().killed) await opened.app.close().catch(() => undefined)
    opened = undefined
  }
  if (orphan !== undefined && alive(orphan)) {
    try { process.kill(orphan, 'SIGKILL') } catch { /* 已经没了 */ }
  }
  orphan = undefined
})

test('崩溃重开后马上退出：上一轮留下的后台帮手进程也要收掉', async () => {
  const root = tmp('cleanup-root')
  const state = tmp('cleanup-state')
  seedEmployee(root, '甲', config({ 主脑: 'claude', 名字: '临时甲' }), '这是临时测试员工。')
  acceptGuard({ root, state }, '甲')

  const first = await launch({
    root, state, fakeDir: path.join(state, '假CLI'),
    env: {
      CREWDECK_TASKS: '1', FAKE_TASK_PILOT: '1', CREWDECK_QUIT_ANSWER: '退出',
      CREWDECK_NOTIFY_LOG: path.join(state, '通知.jsonl'), CREWDECK_TRASH_DIR: path.join(state, '废纸篓')
    }
  })
  opened = first
  await first.page.locator('.row[data-emp="甲"]').click()
  const box = first.page.getByLabel('输入框')
  await box.fill('试派 别自动重开')
  await box.press('Enter')

  // 假大脑记下自己的进程号；再等 Crewdeck 把它记进「子活进程.json」，这样重开时才知道该收谁
  await expect.poll(() => first.fake.read().find((e) => e.类 === '试用子活进程' && e.标题 === '别自动重开')?.pid,
    { timeout: 15000 }).toBeTruthy()
  orphan = Number(first.fake.read().find((e) => e.类 === '试用子活进程' && e.标题 === '别自动重开')!.pid)
  // 清理靠这个记号找到换过进程组的后代：它必须真的带到假大脑的环境里
  expect(first.fake.read().some((e) => e.类 === '起' && Array.isArray(e.环境) && (e.环境 as string[]).includes('CREWDECK_TASK_TOKEN'))).toBe(true)
  // 用量回执目录（#54）：主对话和后台帮手的大脑都要带上，员工另起的审核员才记得到它名下
  const starts = first.fake.read().filter((e) => e.类 === '起')
  expect(starts.length).toBeGreaterThan(0)
  expect(starts.every((e) => Array.isArray(e.环境) && (e.环境 as string[]).includes('CREWDECK_USAGE_RECEIPTS'))).toBe(true)
  const record = path.join(state, '子活进程.json')
  await expect.poll(() => fs.existsSync(record) && fs.readFileSync(record, 'utf8').includes(String(orphan)))
    .toBe(true)

  // 模拟应用被强行杀掉：接头进程变成孤儿，下一轮启动才有机会收它
  const stopped = once(first.app.process(), 'exit')
  first.app.process().kill('SIGKILL')
  await stopped
  opened = undefined
  expect(alive(orphan)).toBe(true)

  // 用同一份数据目录重开，马上退出：退出前要把上一轮登记的孤儿收完再走
  const second = await launch({ root, state, env: { CREWDECK_TASKS: '1', CREWDECK_QUIT_ANSWER: '退出' } })
  opened = second
  const exited = once(second.app.process(), 'exit')
  await second.app.evaluate(({ app }) => { app.quit() })
  // 收尾期间窗口还开着，用户会再按一次退出：这一次也要拦住，不能把正在等的清理跳过
  await new Promise((r) => setTimeout(r, 350))
  await second.app.evaluate(({ app }) => { app.quit() }).catch(() => undefined)
  await exited
  opened = undefined

  expect(alive(orphan)).toBe(false)
})