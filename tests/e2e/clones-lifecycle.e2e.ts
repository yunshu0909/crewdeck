import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { findClone } from '../../src/main/clones/store'
import { acceptGuard } from '../../src/main/employees/guard'
import { readLedger } from '../../src/main/usage/ledger'
import { BEFORE_FALLBACK, config, launch, seedEmployee, tmp, type Launched } from './helpers'

let run: Launched | undefined
test.afterEach(async () => {
  await run?.app.close()
  run = undefined
})

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ef2sAAAAASUVORK5CYII='
const rows = async (L: Launched) => L.page.evaluate(() => window.crewdeck.list())
const job = async (L: Launched, id: string, name: string) => {
  await L.page.evaluate(([who, what]) => window.crewdeck.submit(who!, '分身核对 ' + what), [id, name])
  await expect.poll(() => L.fake.read().some((event) => event.类 === '分身已开工' && event.分工 === name)).toBe(true)
}

test('A2/A3/A5/R7/R8 分身关停、重开、归档和用量走真实 IPC', async () => {
  const place = { root: tmp('clones'), state: tmp('state') }
  const fakeDir = tmp('fake')
  const fakeSettings = path.join(fakeDir, '员工的设置')
  const notificationLog = path.join(fakeDir, '通知.jsonl')
  seedEmployee(place.root, '研发', config({
    名字: '研发员工',
    环境变量: { codex: { SHIPWRIGHT_HOME: fakeSettings } }
  }), '我是演练员工。')
  acceptGuard(place, '研发')
  const launchOptions = { ...place, fakeDir, env: { FAKE_CLONE_ENV: '1', CREWDECK_NOTIFY_LOG: notificationLog, CREWDECK_CHIEF: '1' } }
  const L = run = await launch(launchOptions)
  const [a, b] = await L.page.evaluate(async () => {
    const api = window.crewdeck
    await api.send('研发', '本人的发话')
    const a = await api.openClone('研发')
    const b = await api.openClone('研发')
    return [a.id, b.id] as const
  })
  await expect(L.page.evaluate(() => window.crewdeck.openClone('总管'))).rejects.toThrow('总管不能开分身')
  await expect(L.page.evaluate((id) => window.crewdeck.setRoutine(id, 'x', false), b)).rejects.toThrow()
  const archived = findClone(place, b)
  await job(L, a, '甲')
  await job(L, b, '乙')
  const envs = L.fake.read().filter((event) => event.类 === '分身环境')
  expect(envs).toHaveLength(3)
  expect(envs.map((event) => event.设置)).toEqual(Array(3).fill(fakeSettings))
  expect(envs[0]?.回执).toBeTruthy()
  // 回执按实际发话的分身各自一个目录；读的时候再并回本人（#77）。
  expect(new Set(envs.map((event) => event.回执)).size).toBe(3)
  const ledger = readLedger(place)
  expect(ledger).toHaveLength(3)
  expect(new Set(ledger.map((entry) => entry.员工))).toEqual(new Set(['研发', a, b]))

  await L.page.evaluate((id) => window.crewdeck.submit(id, '排在甲后面的老话'), a)
  expect(await L.page.evaluate((id) => window.crewdeck.closeClone(id), a)).toMatchObject({ 状态: '在干活', 步数: 1 })
  await L.page.evaluate((id) => window.crewdeck.closeClone(id, 'later'), a)
  await expect.poll(async () => (await rows(L)).find((row) => row.id === a)?.分身?.做完就关).toBe(true)
  fs.writeFileSync(path.join(L.fake.mark, '放行甲'), '')
  await expect.poll(async () => (await rows(L)).some((row) => row.id === a)).toBe(false)
  expect(L.fake.read().some((event) => event.类 === '一轮' && event.内容 === '排在甲后面的老话')).toBe(true)
  const notices = fs.readFileSync(notificationLog, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
  expect(notices.some((event) => event.通知?.标题 === '研发员工 · 2 · 做完了')).toBe(true)
  await L.app.evaluate(() => (globalThis as unknown as { __crewdeckClickNotice(): void }).__crewdeckClickNotice())

  // 重开后自动发出的这句会让假大脑继续等「放行乙」，方便再排一句验证关掉时的归档。
  const pending = '分身核对 乙（重开后自动发）'
  expect(await L.page.evaluate(([id, text]) => window.crewdeck.submit(id!, text!), [b, pending])).toEqual({ 已入队: true })
  await L.page.evaluate((id) => window.crewdeck.closeClone(id, 'later'), b)
  await L.app.close()
  const restarted = run = await launch(launchOptions)
  const list = await rows(restarted)
  expect(list.find((row) => row.id === b)?.分身?.做完就关).toBe(false)
  expect(list.some((row) => row.id === a)).toBe(false)
  const dump = await restarted.page.evaluate((id) => window.crewdeck.detail(id), b)
  expect(dump.对话.some((entry) => entry.内容 === '被打断')).toBe(true)
  const runtime = () => restarted.page.evaluate((id) => window.crewdeck.runtime(id), b)
  await expect.poll(() => restarted.fake.read().filter(e => e.类 === '分身已开工' && e.分工 === '乙').length).toBe(2)
  expect(restarted.fake.read().filter(e => e.类 === '一轮' && e.内容 === pending)).toHaveLength(1)
  expect((await runtime()).队列 ?? []).toEqual([])
  await restarted.page.evaluate(([id, data]) => window.crewdeck.submit(id!, '乙关掉时没发出', [{ 名字: '截图.png', 数据: data! }]), [b, PNG])
  await restarted.page.evaluate((id) => window.crewdeck.stop(id), b)
  await expect.poll(async () => (await runtime()).状态, BEFORE_FALLBACK).toBe('空闲')
  expect((await runtime()).队列).toMatchObject([{ 文字: '乙关掉时没发出', 原因: '被你停下' }])
  expect(await restarted.page.evaluate((id) => window.crewdeck.closeClone(id), b)).toEqual({ 状态: '已关' })
  const archive = JSON.parse(fs.readFileSync(path.join(archived.dir, '对话', '关掉时没发出.json'), 'utf8'))
  expect(archive).toHaveLength(1)
  expect(archive[0]?.文字).toBe('乙关掉时没发出')
  expect(fs.readFileSync(path.join(archived.dir, archive[0].附件[0].路径)).toString('base64')).toBe(PNG)
  expect(readLedger(place)).toHaveLength(3)
})

test('A4 删除本人核对分身名单，挪动失败后可重试并保全归档', async () => {
  const place = { root: tmp('clones'), state: tmp('state') }
  const trash = tmp('trash')
  const owner = seedEmployee(place.root, '研发', config({ 名字: '研发员工' }), '我是演练员工。')
  acceptGuard(place, '研发')
  const L = run = await launch({ ...place, env: { CREWDECK_TRASH_DIR: trash } })
  const { id } = await L.page.evaluate(() => window.crewdeck.openClone('研发'))
  const archived = findClone(place, id)
  await job(L, id, '甲')
  await L.page.evaluate((clone) => window.crewdeck.submit(clone, '删本人时还没发的话'), id)
  await expect(L.page.evaluate(() => window.crewdeck.removeEmployee('研发'))).rejects.toThrow('请重新确认删除')
  fs.mkdirSync(path.join(trash, '研发'))
  fs.writeFileSync(path.join(trash, '研发', '占位'), '演练冲突')
  const remove = () => L.page.evaluate((clone) => window.crewdeck.removeEmployee('研发', [clone]), id)
  await expect(remove()).rejects.toThrow()
  expect(fs.existsSync(owner)).toBe(true)
  expect((await rows(L)).some((row) => row.id === id)).toBe(true)
  expect(await L.page.evaluate((clone) => window.crewdeck.runtime(clone).then((r) => r.队列?.[0]?.文字), id))
    .toBe('删本人时还没发的话')

  fs.rmSync(path.join(trash, '研发', '占位'))
  fs.rmdirSync(path.join(trash, '研发'))
  expect(await remove()).toEqual([])
  const moved = path.join(trash, '研发', '分身', path.basename(archived.dir), '对话', '关掉时没发出.json')
  expect(fs.readFileSync(moved, 'utf8')).toContain('删本人时还没发的话')
})

test('U6 安排做完就关后又发话，继续留着这个分身', async () => {
  const place = { root: tmp('clones'), state: tmp('state') }
  seedEmployee(place.root, '研发', config(), '我是演练员工。')
  acceptGuard(place, '研发')
  const L = run = await launch(place)
  const { id } = await L.page.evaluate(() => window.crewdeck.openClone('研发'))
  await job(L, id, '甲')
  await L.page.evaluate(async (clone) => {
    await window.crewdeck.closeClone(clone, 'later')
    await window.crewdeck.submit(clone, '这是取消关闭后的话')
  }, id)
  fs.writeFileSync(path.join(L.fake.mark, '放行甲'), '')
  await expect.poll(() => L.fake.read().some((event) => event.类 === '一轮' && event.内容 === '这是取消关闭后的话')).toBe(true)
  expect((await rows(L)).find((row) => row.id === id)?.分身?.做完就关).toBe(false)
})

test('U5 立即关停只影响目标，卡片作废，关停失败可重试且保留粘贴截图', async () => {
  const place = { root: tmp('clones'), state: tmp('state') }
  seedEmployee(place.root, '研发', config(), '我是演练员工。')
  acceptGuard(place, '研发')
  const L = run = await launch(place)
  const [a, b] = await L.page.evaluate(async () => {
    const api = window.crewdeck
    return [(await api.openClone('研发')).id, (await api.openClone('研发')).id] as const
  })
  const closed = findClone(place, a)
  await L.page.evaluate((id) => window.crewdeck.submit(id, '联网'), a)
  await job(L, b, '乙')
  const runtime = (id: string) => L.page.evaluate((clone) => window.crewdeck.runtime(clone), id)
  await expect.poll(async () => (await runtime(a)).状态).toBe('等你确认')
  const card = (await runtime(a)).待答[0]!
  const pids = JSON.parse(fs.readFileSync(path.join(place.state, '大脑进程.json'), 'utf8'))
  const pid = pids[a].pid as number
  await L.page.evaluate(([id, data]) => window.crewdeck.submit(id!, '这句关掉时还没发', [{ 名字: '截图.png', 数据: data! }]), [a, PNG])

  const archive = path.join(closed.dir, '对话', '关掉时没发出.json')
  fs.mkdirSync(archive)
  const stop = () => L.page.evaluate((id) => window.crewdeck.closeClone(id, 'now'), a)
  await expect(stop()).rejects.toThrow()
  expect((await rows(L)).some((row) => row.id === a)).toBe(true)
  expect((await runtime(a)).队列?.[0]?.文字).toBe('这句关掉时还没发')
  expect(() => process.kill(pid, 0)).toThrow()
  expect((await runtime(b)).状态).toBe('在干活')
  await expect(L.page.evaluate(([id, key]) => window.crewdeck.answer(id!, key!, { 允许: true }), [a, card])).rejects.toThrow()

  fs.rmdirSync(archive)
  expect(await stop()).toEqual({ 状态: '已关' })
  expect((await rows(L)).some((row) => row.id === a)).toBe(false)
  const log = fs.readFileSync(path.join(closed.dir, '对话', '0001.jsonl'), 'utf8')
  expect(log).toContain('你停下了')
  expect(log).toContain('作废')
  const unsent = JSON.parse(fs.readFileSync(archive, 'utf8'))
  expect(unsent[0].文字).toBe('这句关掉时还没发')
  expect(fs.readFileSync(path.join(closed.dir, unsent[0].附件[0].路径)).toString('base64')).toBe(PNG)
  fs.writeFileSync(path.join(L.fake.mark, '放行乙'), '')
  await expect.poll(async () => (await runtime(b)).状态).toBe('空闲')
  const sibling = await L.page.evaluate((id) => window.crewdeck.detail(id), b)
  expect(sibling.对话.some((entry) => entry.内容 === '乙的材料已核完。')).toBe(true)
})

test('U6 同步确认算问了你，安排关闭后无需回答', async () => {
  const place = { root: tmp('clones'), state: tmp('state') }
  seedEmployee(place.root, '研发', config(), '我是演练员工。')
  acceptGuard(place, '研发')
  const L = run = await launch(place)
  const open = async () => (await L.page.evaluate(() => window.crewdeck.openClone('研发'))).id
  const close = (id: string) => L.page.evaluate((clone) => window.crewdeck.closeClone(clone, 'later'), id)
  const send = (id: string, text: string) => L.page.evaluate(([clone, body]) => window.crewdeck.submit(clone!, body!), [id, text])

  const a = await open()
  await send(a, '联网')
  await expect.poll(async () => (await rows(L)).find((row) => row.id === a)?.状态).toBe('等你确认')
  expect(await L.page.evaluate((id) => window.crewdeck.closeClone(id), a)).toMatchObject({ 状态: '等你回答' })
  expect(await close(a)).toEqual({ 状态: '已关' })

  const b = await open()
  await job(L, b, '乙')
  await send(b, '联网')
  expect(await close(b)).toEqual({ 状态: '做完就关' })
  fs.writeFileSync(path.join(L.fake.mark, '放行乙'), '')
  await expect.poll(async () => (await rows(L)).some((row) => row.id === b)).toBe(false)
})
