import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, test, type Page } from '@playwright/test'
import { config, launch, MAIN, openSettings, seedEmployee, tmp, type Launched } from './helpers'
import { employeeIdentity } from '../../src/main/brains/current'
import { findClone, openClone } from '../../src/main/clones/store'
import { acceptGuard } from '../../src/main/employees/guard'
import { readEmployee } from '../../src/main/employees/store'
import { beijingDay, dayFile, ledgerFile, loadState, saveState, settingsFile } from '../../src/main/usage/day'
import { receiptsDir } from '../../src/main/usage/receipts'
import type { DayFile, DaySession } from '../../src/main/usage/types'
import type { 用量查询, 用量页 } from '../../src/shared/usage'

const DAY = 86_400_000
const TARGET = 'historical-clone-session'
const SECOND = 'historical-second-employee'
const EMPLOYEE = '研发'
const CURRENT = '研发员工'
const CLONE = '研发员工 · 2'
const HISTORY = process.env.CREWDECK_USAGE_HISTORICAL_MAIN
const PROOF = process.env.CREWDECK_USAGE_WINDOW_PROOF
let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

const hash = (value: string) => crypto.createHash('sha256').update(value).digest('hex').slice(0, 32)
const four = (输入: number) => ({ 输入, 缓存读: 0, 缓存写: 0, 输出: 0 })
const evidenceRoot = (state: string) => path.join(state, '分身', '会话')
function put(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}
function fixture(day = beijingDay(Date.now() - 2 * DAY), second = false) {
  const place = { root: tmp('usage-tail-root'), state: tmp('usage-tail-state') }
  const dir = seedEmployee(place.root, EMPLOYEE, config({ 名字: '研发旧名' }), '我是演练员工。')
  acceptGuard(place, EMPLOYEE)
  const owner = employeeIdentity(dir)
  const clone = openClone(place, readEmployee(EMPLOYEE, dir))
  // 分身归属和历史日文件仍是旧名，正式名册应报新名。
  put(path.join(dir, '员工.json'), JSON.stringify(config({ 名字: CURRENT })))
  acceptGuard(place, EMPLOYEE)
  const other = second ? employeeIdentity(seedEmployee(place.root, '乙', config({ 名字: '乙员工' }), '我是乙。')) : undefined
  const time = `${day}T09:00:00+08:00`
  const session: DaySession = {
    会话号: TARGET, 员工: EMPLOYEE, 员工身份: owner, 名字: '研发旧名', 大脑: 'claude',
    来路: '主对话', 层级: 1, ...four(40), 总量: 40, 不含缓存读: 40, 最后看到: time
  }
  const file: DayFile = {
    日期: day, 时区: 'Asia/Shanghai', 算法版本: 1, 状态: '完整', 更新时间: time, 定稿时刻: time,
    员工: {
      [owner]: { 名字: '研发旧名', 大脑: {}, 合计: four(40) },
      ...(other ? { [other]: { 名字: '乙员工', 大脑: {}, 合计: four(10) } } : {})
    },
    总计: four(other ? 50 : 40),
    会话小计: [session, ...(other ? [{ ...session, 会话号: SECOND, 员工: '乙', 员工身份: other, 名字: '乙员工', ...four(10), 总量: 10, 不含缓存读: 10 }] : [])],
    另起命令行: { 认下: 0, 没认出: 0 }, 迟到记录: []
  }
  put(settingsFile(place), JSON.stringify({ 起算时刻: `${beijingDay(Date.now() - 5 * DAY)}T00:00:00+08:00`, 时区: 'Asia/Shanghai', 算法版本: 1 }))
  put(dayFile(place, day), JSON.stringify(file))
  const state = loadState(place)
  state.定稿[day] = { 状态: '完整', 定稿时刻: time }
  saveState(place, state)
  const root = evidenceRoot(place.state)
  const evidence = path.join(root, hash(clone.identity))
  fs.mkdirSync(evidence, { recursive: true })
  put(path.join(root, '.version'), 'seed\n')
  return { ...place, day, owner, clone, other, evidence, version: path.join(root, '.version') }
}

function seedEvidence(f: ReturnType<typeof fixture>, count: number, target = false): void {
  for (let i = 0; i < count; i++) {
    const session = target && i === count - 1 ? TARGET : `seed-${i}`
    put(path.join(f.evidence, `${hash('archive:' + session)}.json`), JSON.stringify({ 分身身份: f.clone.identity, 会话号: session }))
  }
}
const row = (settings: Page) => settings.locator('.crow').filter({ hasText: CURRENT })
const part = (settings: Page) => row(settings).locator('.r').filter({ hasText: CLONE })
async function screenshot(settings: Page, name: string): Promise<void> {
  if (PROOF) await settings.screenshot({ path: path.join(PROOF, name + '.png'), animations: 'disabled' })
}

// 只给测试计时，并记录窗口原有 IPC 的第一次返回值。查询和渲染仍走正式设置窗口。
async function observe(f: ReturnType<typeof fixture>, app: Launched['app'], publish?: { staged: string; target: string; meter: string }, firstQuery = false): Promise<void> {
  await app.evaluate(({ ipcMain, utilityProcess }, { root, dir, version, publish, firstQuery }) => {
    const fs = process.getBuiltinModule('node:fs') as typeof import('node:fs')
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (event: Electron.IpcMainInvokeEvent, q: 用量查询) => Promise<用量页>> })._invokeHandlers
    const channel = 'crewdeck:usage-page'
    const handle = handlers.get(channel)!
    const proof = { reads: 0, gap: 0, ticks: 0, requests: [] as { q: 用量查询; page: 用量页 }[], publish: false, reject: '', reset: () => {}, stop: () => {} }
    let tick = performance.now()
    let sampling = false
    proof.reset = () => { sampling = true; tick = performance.now(); proof.gap = 0; proof.ticks = 0; proof.reads = 0 }
    proof.stop = () => {
      if (sampling) proof.gap = Math.max(proof.gap, performance.now() - tick)
      sampling = false
    }
    setInterval(() => {
      const now = performance.now()
      if (sampling) {
        proof.gap = Math.max(proof.gap, now - tick)
        proof.ticks++
      }
      tick = now
    }, 10).unref()
    Reflect.set(globalThis, '__usageProof', proof)
    const read = fs.readFileSync
    fs.readFileSync = ((file: Parameters<typeof read>[0], ...args: unknown[]) => {
      if (sampling && String(file).startsWith(root + '/') && String(file).endsWith('.json')) proof.reads++
      return Reflect.apply(read, fs, [file, ...args])
    }) as typeof read
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, async (event, q: 用量查询) => {
      if (proof.reject && (proof.reject === 'all' || proof.reject === q.展开员工)) throw new Error('演练：本轮读取失败')
      if (firstQuery && !proof.requests.length) proof.reset()
      const page = await handle(event, q)
      proof.stop()
      proof.requests.push({ q, page })
      return page
    })
    if (!publish) return
    const land = () => {
      if (proof.publish || !fs.existsSync(publish.staged)) return
      fs.renameSync(publish.staged, publish.target)
      fs.appendFileSync(version, 'target-published\n')
      proof.publish = true
    }
    // 旧实现：拿到暖缓存的目录清单之后发布，增量读取在同一个同步调用里返回。
    const list = fs.readdirSync
    fs.readdirSync = ((folder: Parameters<typeof list>[0], ...args: unknown[]) => {
      const names = Reflect.apply(list, fs, [folder, ...args])
      if (String(folder) === dir) land()
      return names
    }) as typeof list
    // 新实现：子进程已读完当次目录和页面，在主进程接受这份快照之前发布。
    const fork = utilityProcess.fork
    utilityProcess.fork = ((modulePath: string, ...args: unknown[]) => {
      const isPage = modulePath.endsWith('/usagePage.js')
      const child = Reflect.apply(fork, utilityProcess, [isPage ? publish.meter : modulePath, ...args]) as Electron.UtilityProcess
      if (isPage) child.on('message', land)
      return child
    }) as typeof fork
  }, { root: evidenceRoot(f.state), dir: f.evidence, version: f.version, publish, firstQuery })
}

async function measure(app: Launched['app'], name: string, maxGap?: number): Promise<void> {
  const result = await app.evaluate(() => {
    const p = Reflect.get(globalThis, '__usageProof')
    return { reads: p.reads as number, gap: Math.round(p.gap as number), ticks: p.ticks as number }
  })
  console.log(`${name}：正式窗口主进程证据同步读取 ${result.reads} 次，10 毫秒计时器最大间隔 ${result.gap} 毫秒（${result.ticks} 次）`)
  expect.soft(result.reads).toBe(0)
  if (maxGap !== undefined) expect.soft(result.gap).toBeLessThanOrEqual(maxGap)
}

test('A39 正式设置窗口首次打开，6000 份历史证据已在盘且无后台写入', async () => {
  const f = fixture(beijingDay())
  seedEvidence(f, 6000, true)
  L = await launch({ ...f, ...(HISTORY ? { entry: HISTORY } : {}) })
  await observe(f, L.app, undefined, true)
  const settings = await openSettings(L)
  await expect(row(settings)).toContainText('<0.1M')
  await measure(L.app, HISTORY ? 'A39 历史故障版' : 'A39 本次版本')
  await row(settings).click()
  await expect(part(settings)).toContainText('<0.1M')
  await screenshot(settings, HISTORY ? '首次打开-改前' : '首次打开-改后')
})

test.describe('本任务的改前改后', () => {
  test.skip(Boolean(HISTORY), '历史故障版只运行 A39 的同一套场景')

  test('A50 暖缓存列完目录才补到旧会话，第一次展开就有分身明细', async () => {
    const f = fixture()
    seedEvidence(f, 6000)
    L = await launch(f)
    const staged = path.join(f.state, '待发布.json')
    const countFile = path.join(f.state, '证据读取次数.jsonl')
    const meter = path.join(f.state, '测证据读取.mjs')
    put(meter, `
      import fs from 'node:fs'
      let count = 0
      const read = fs.readFileSync
      fs.readFileSync = function (file, ...args) {
        if (String(file).startsWith(${JSON.stringify(evidenceRoot(f.state) + '/')} ) && String(file).endsWith('.json')) count++
        return read.call(this, file, ...args)
      }
      const post = process.parentPort.postMessage
      process.parentPort.postMessage = function (message) {
        fs.appendFileSync(${JSON.stringify(countFile)}, JSON.stringify({ pid: process.pid, count }) + '\\n')
        count = 0
        return post.call(this, message)
      }
      await import(${JSON.stringify(pathToFileURL(path.join(path.dirname(MAIN), 'usagePage.js')).href)})
    `)
    await observe(f, L.app, { staged, meter, target: path.join(f.evidence, hash('archive:' + TARGET) + '.json') })
    const settings = await openSettings(L)
    await settings.locator(`.chart .col[data-day="${f.day}"]`).click()
    await expect(row(settings)).toContainText('<0.1M')
    await settings.evaluate((day) => Promise.all([
      window.crewdeck.usagePage({ 选中日: day }),
      window.crewdeck.usagePage({ 选中日: day }),
      window.crewdeck.usagePage({ 选中日: day })
    ]).then(() => undefined), f.day)
    put(staged, JSON.stringify({ 分身身份: f.clone.identity, 会话号: TARGET }))
    fs.appendFileSync(f.version, 'start-expand\n')
    await row(settings).click()
    await expect(row(settings).locator('.src')).toBeVisible()
    await screenshot(settings, '首次展开')
    const evidence = await L.app.evaluate((_, id) => {
      const p = Reflect.get(globalThis, '__usageProof')
      const first = (p.requests as { q: 用量查询; page: 用量页 }[]).find(({ q }) => q.展开员工 === id)
      return { published: p.publish, total: first?.page.选中天.总量, parts: first?.page.展开?.分身?.map((member) => [member.名字, member.总量]) }
    }, f.owner)
    console.log('A50 首次展开响应', JSON.stringify(evidence))
    expect(evidence).toEqual({ published: true, total: 40, parts: [['本人', 0], [CLONE, 40]] })
    await expect(part(settings)).toContainText('<0.1M')
    const reads = fs.readFileSync(countFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { pid: number; count: number })
    console.log('A50 用量取数进程每次读取证据数', reads.map(({ count }) => count))
    expect(new Set(reads.map(({ pid }) => pid)).size).toBe(1)
    expect(reads[0]?.count).toBe(6000)
    expect(reads.slice(1).filter(({ count }) => count === 0).length).toBeGreaterThanOrEqual(3)
    expect(reads.slice(1).reduce((total, { count }) => total + count, 0)).toBe(1)
  })

  for (const stdoutOnly of [false, true]) {
    test(`A53 正式启动补扫完成自动重查，保留历史日期与展开行（${stdoutOnly ? '仅标准输出' : '进程消息'}）`, async () => {
      const f = fixture()
      seedEvidence(f, 6000)
      const hold = path.join(f.state, '分身', '归档', hash(f.clone.identity) + '.lock')
      put(path.join(hold, '进程号'), String(process.pid))
      const historyLines = Array.from({ length: 6000 }, (_, i) => JSON.stringify({
        序号: i + 100, 时间: new Date().toISOString(), 类: '员工', 内容: '演练记录', 会话: i === 5999 ? TARGET : `archive-${i}`
      }))
      put(path.join(f.clone.dir, '对话', '9999.jsonl'), historyLines.join('\n') + '\n')
      const entry = path.join(f.state, '测通知.mjs')
      put(entry, `
        import { utilityProcess, BrowserWindow } from 'electron'
        const send = (win) => {
          const out = win.webContents.send
          win.webContents.send = function (channel, ...args) {
            if (channel === 'crewdeck:usage-invalidated' && win.webContents.getURL().includes('settings.html')) {
              globalThis.__usageNotices = (globalThis.__usageNotices ?? 0) + 1
              globalThis.__usageProof?.reset()
            }
            return out.call(this, channel, ...args)
          }
        }
        const fork = utilityProcess.fork
        utilityProcess.fork = function (modulePath, ...args) {
          const child = fork.call(this, modulePath, ...args)
          if (${stdoutOnly} && modulePath.endsWith('/usageScan.js')) {
            const on = child.on
            child.on = function (name, callback) {
              return name === 'message'
                ? on.call(this, name, (message) => { if (message?.类型 !== 'usage-scan-result') callback(message) })
                : on.call(this, name, callback)
            }
          }
          return child
        }
        globalThis.__watchSettings = () => BrowserWindow.getAllWindows().forEach(send)
        await import(${JSON.stringify(pathToFileURL(MAIN).href)})
      `)
      L = await launch({ ...f, entry, env: { CREWDECK_USAGE_TICK_MS: '300000' } })
      await observe(f, L.app)
      const settings = await openSettings(L)
      await settings.locator(`.chart .col[data-day="${f.day}"]`).click()
      await expect(row(settings)).toContainText('<0.1M')
      await row(settings).click()
      await expect(row(settings).locator('.src')).toBeVisible()
      await expect(part(settings)).toHaveCount(0)
      await L.app.evaluate(() => Reflect.get(globalThis, '__watchSettings')())
      await screenshot(settings, '补读完成前')
      fs.rmSync(hold, { recursive: true })
      await expect(part(settings)).toContainText('<0.1M', { timeout: 20_000 })
      await expect(settings.locator('.chart .col.sel')).toHaveAttribute('data-day', f.day)
      await expect(row(settings)).toHaveClass(/\bopen\b/)
      const notices = await L.app.evaluate(() => Reflect.get(globalThis, '__usageNotices'))
      expect(notices).toBe(1)
      await measure(L.app, stdoutOnly ? 'A53 标准输出' : 'A53 进程消息', 50)
      if (!stdoutOnly) await screenshot(settings, '补读完成后')
    })
  }

  test('读取失败时旧明细留在原员工下，完成通知按最新选择恢复', async () => {
    const f = fixture(beijingDay(), true)
    seedEvidence(f, 6000, true)
    L = await launch(f)
    await observe(f, L.app)
    await L.app.evaluate(() => { Reflect.get(globalThis, '__usageProof').reject = 'all' })
    const settings = await openSettings(L)
    await expect(settings.locator('.bad-text')).toContainText('本轮读取失败')
    const refresh = async (reject: string) => {
      await L!.app.evaluate(({ BrowserWindow }, value) => {
        Reflect.get(globalThis, '__usageProof').reject = value
        BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().includes('settings.html'))!.webContents.send('crewdeck:usage-invalidated')
      }, reject)
    }
    await refresh('')
    await row(settings).click()
    await expect(part(settings)).toContainText('<0.1M')
    const other = settings.locator('.crow').filter({ hasText: '乙员工' })
    await L.app.evaluate((_, id) => { Reflect.get(globalThis, '__usageProof').reject = id }, f.other)
    await other.click()
    await expect(settings.locator('.bad-text')).toContainText('本轮读取失败')
    await expect(part(settings)).toHaveCount(1)
    await expect(other.locator('.src')).toHaveCount(0)
    await refresh('')
    await expect(other.locator('.src')).toBeVisible()
    await expect(settings.locator('.bad-text')).toHaveCount(0)
  })

  test('A51 正式关停读到第二份回执时，扫库子进程先收，原账每个会话恰好一行', async () => {
    const f = fixture()
    L = await launch(f)
    const clone = findClone(f, f.clone.id)
    const dir = receiptsDir(f, clone.identity)
    const ids = ['6f1c2b8e-1111-4a2b-9c3d-0123456789ab', '6f1c2b8e-2222-4a2b-9c3d-0123456789ab']
    ids.forEach((会话号, i) => put(path.join(dir, `${i}.json`), JSON.stringify({ 大脑: 'claude', 会话号 })))
    const scan = path.join(path.dirname(MAIN), 'usageScan.js')
    await L.app.evaluate((_, { target, scan, ledger }) => {
      const fs = process.getBuiltinModule('node:fs') as typeof import('node:fs')
      const cp = process.getBuiltinModule('node:child_process') as typeof import('node:child_process')
      const read = fs.readFileSync
      fs.readFileSync = ((file: Parameters<typeof read>[0], ...args: unknown[]) => {
        const contents = Reflect.apply(read, fs, [file, ...args])
        if (String(file) === target) {
          fs.readFileSync = read
          const child = cp.spawnSync(process.execPath, [scan], { encoding: 'utf8', timeout: 15_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
          Reflect.set(globalThis, '__receiptRace', { status: child.status, beforeClose: read(ledger, 'utf8').trim().split('\n').length })
        }
        return contents
      }) as typeof read
    }, { target: path.join(dir, '1.json'), scan, ledger: ledgerFile(f) })
    expect(await L.page.evaluate((id) => window.crewdeck.closeClone(id), clone.id)).toEqual({ 状态: '已关' })
    expect(await L.app.evaluate(() => Reflect.get(globalThis, '__receiptRace'))).toEqual({ status: 0, beforeClose: 2 })
    const entries = fs.readFileSync(ledgerFile(f), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    console.log('A51 关停和扫库之后原始账行数', entries.length)
    expect(entries.map((entry) => entry.会话号).sort()).toEqual(ids.sort())
    expect(entries.every((entry) => entry.员工身份 === clone.identity)).toBe(true)
    expect(fs.readdirSync(dir)).toEqual([])
  })
})

test.describe('A51 跨进程写账锁', () => {
  test.skip(Boolean(HISTORY), '历史故障版只运行 A39 的同一套场景')
  for (const exitBeforeAppend of [false, true]) {
    test(exitBeforeAppend ? '持锁进程退出后，下一进程收回执' : '两份正式扫库同时写同一回执，只写一行', async () => {
      const f = fixture()
      const dir = receiptsDir(f, f.clone.identity)
      const 会话号 = '6f1c2b8e-1111-4a2b-9c3d-0123456789ab'
      const receipt = path.join(dir, 'receipt.json')
      put(receipt, JSON.stringify({ 大脑: 'claude', 会话号 }))
      const ledger = ledgerFile(f)
      const probe = path.join(f.state, 'receipt-writer.cjs')
      put(probe, `
        const fs = require('node:fs')
        const role = process.env.WRITER_ROLE
        const ledger = ${JSON.stringify(ledger)}
        const signal = (phase) => fs.writeFileSync(${JSON.stringify(f.state + '/') } + role + '-' + phase, '')
        const originalOpen = fs.openSync
        let writeFd
        fs.openSync = function (file, flags, ...args) {
          if (file !== ledger || typeof flags !== 'number' || !(flags & fs.constants.O_APPEND)) {
            return originalOpen.call(this, file, flags, ...args)
          }
          signal('trying')
          writeFd = originalOpen.call(this, file, flags, ...args)
          signal('acquired')
          return writeFd
        }
        const read = fs.readFileSync
        fs.readFileSync = function (file, ...args) {
          const text = read.call(this, file, ...args)
          if (role === 'A' && typeof writeFd === 'number' && file === writeFd) {
            signal('read')
            const until = Date.now() + 12000
            while (!fs.existsSync(${JSON.stringify(path.join(f.state, 'release'))}) && Date.now() < until) {
              Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
            }
          }
          return text
        }
      `)
      const scan = path.join(path.dirname(MAIN), 'usageScan.js')
      const start = (role: string) => {
        const child = spawn(process.execPath, ['--require', probe, scan], {
          env: {
            CREWDECK_HOME: f.root, CREWDECK_STATE: f.state,
            HOME: f.state, CODEX_HOME: path.join(f.state, 'codex'),
            PATH: process.env.PATH, WRITER_ROLE: role
          },
          stdio: ['ignore', 'pipe', 'pipe']
        })
        let output = ''
        child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString() })
        child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString() })
        const done = new Promise<{ code: number | null; signal: string | null; output: string }>((resolve, reject) => {
          child.once('error', reject)
          child.once('close', (code, signal) => resolve({ code, signal, output }))
        })
        return { child, done }
      }
      const a = start('A')
      let b: ReturnType<typeof start> | undefined
      try {
        const has = (phase: string) => fs.existsSync(path.join(f.state, phase))
        await expect.poll(() => has('A-read'), { timeout: 5000 }).toBe(true)
        expect(fs.existsSync(receipt)).toBe(true)
        b = start('B')
        await expect.poll(() => has('B-trying'), { timeout: 5000 }).toBe(true)
        await delay(150)
        expect(has('B-acquired')).toBe(false)
        if (exitBeforeAppend) a.child.kill('SIGKILL')
        else put(path.join(f.state, 'release'), '')
        const first = await a.done
        const second = await b.done
        if (exitBeforeAppend) expect(first.signal).toBe('SIGKILL')
        else expect(first, first.output).toMatchObject({ code: 0 })
        expect(second, second.output).toMatchObject({ code: 0 })
        expect(has('B-acquired')).toBe(true)
        const entries = fs.readFileSync(ledger, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
        expect(entries.map((entry) => entry.会话号)).toEqual([会话号])
        expect(fs.existsSync(receipt)).toBe(false)
      } finally {
        a.child.kill()
        b?.child.kill()
        await Promise.allSettled([a.done, b?.done])
      }
    })
  }
})
