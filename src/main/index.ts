import crypto from 'node:crypto'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, ipcMain, nativeImage, nativeTheme, net, Notification, powerMonitor, protocol, session, shell, utilityProcess, type IpcMainInvokeEvent } from 'electron'
import { crewdeckRoot, employeeDirOf, rootDirs, stateRoot, type Place } from './paths'
import * as service from './service'
import { findClone, isClone } from './clones/store'
import { conversationDirOf } from './conversation/target'
import { envFor } from './employees/extras'
import { BRAIN_IDS, BRAIN_NAMES, type BrainId, type EmployeeSummary, type LogEntry, type TextResult } from '../shared/types'
import { imageTarget } from './open-image'
import { sniffImage } from './brains/attach'
import { linkKind } from '../shared/markdown'
import { isViewable, NOT_THERE, readTextFile, resolveTextHref, versionOf } from './viewer'
import { CodexBrain } from './brains/codex'
import { employeeIdentity } from './brains/current'
import { receiptsDir, withReceipts } from './usage/receipts'
import { DshBrain, dshPatch } from './brains/dsh'
import { AgyBrain } from './brains/agy'
import { agyUsageRoot } from './usage/agy'
import { FIXED_CHOICES, readBrainSettings, writeBrainSetting, type BrainSetting } from './employees/brain-settings'
import { isBrain } from './employees/format'
import { ClaudeBrain } from './brains/claude'
import { dropZCodeState } from './cleanup'
import fs from 'node:fs'
import os from 'node:os'
import { locateProgram } from './brains/locate'
import { BrainRefresh } from './brains/refresh'
import type { Brain } from './brains/types'
import { Relay } from './relay'
import { readLog, readTail } from './conversation/log'
import { readEmployee } from './employees/store'
import { plainLine } from '../shared/outcome'
import { choiceState } from '../shared/choice'
import { readNotify, writeNotify } from './settings'
import { Notifier, type Shown } from './notify'
import { hiredList } from './employees/hired'
import { Routines, routineEnded } from './routines/scheduler'
import { tasksEnabled, tasksOn } from './tasks/enabled'
import { TaskRunner } from './tasks/runner'
import { TaskScheduler } from './tasks/scheduler'
import { createUsageStatistics, type ScanResult } from './usage'
import { readUsagePage } from './usage/view'
import { rosterOf } from './usage/roster'
import type { 名册结果, 用量查询 } from '../shared/usage'
import type { WatchProcess } from './tasks/processes'
import { listEmployees } from './employees/store'
import { ModelVersions } from './brains/model-versions'
import { quotaOf } from './quota'
import { setQuotaDir } from './quota/store'

// Crewdeck 主进程：开窗口、管通道。不开任何网络端口，页面只认自己的。

const TEST = process.env.CREWDECK_TEST === '1'
const here = path.dirname(fileURLToPath(import.meta.url))
const RENDERER_DIR = path.join(here, '..', 'renderer')
const PRELOAD = path.join(here, '..', 'preload', 'index.cjs')
const TEMPLATES = path.join(here, '..', '..', 'templates')
const ORIGIN = 'crewdeck://app'

/**
 * 扫库交给独立子进程：跑完即退，同时只跑一个；父进程只收摘要和峰值内存。
 * 120 秒硬超时，卡住就杀掉，下一轮再来。
 */
function spawnUsageScan(): Promise<ScanResult | undefined> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof utilityProcess.fork>
    let output = ''
    let done = false
    const finish = (value: ScanResult | undefined): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(value)
    }
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        // 已经退了
      }
      finish(undefined)
    }, 120_000)
    timer.unref?.()
    try {
      child = utilityProcess.fork(path.join(here, 'usageScan.js'), [], { env: process.env, stdio: 'pipe', serviceName: 'Crewdeck Usage Scan' })
    } catch (error) {
      console.error(`[crewdeck] 用量扫库子进程没起来：${(error as Error).message}`)
      finish(undefined)
      return
    }
    child.stdout?.on('data', (chunk: Buffer | string) => {
      output += String(chunk)
      if (output.length > 1024 * 1024) output = output.slice(-1024 * 1024)
    })
    child.stderr?.on('data', (chunk: Buffer | string) => {
      const text = String(chunk).trim()
      if (text) console.error(`[crewdeck] 用量扫库子进程：${text}`)
    })
    child.on('message', (message: unknown) => {
      const m = message as { 类型?: unknown; 结果?: unknown; 错误?: unknown }
      if (m?.类型 === 'usage-scan-result' && m.结果 && typeof m.结果 === 'object') finish(m.结果 as ScanResult)
      else if (m?.类型 === 'usage-scan-error') {
        console.error(`[crewdeck] 用量扫库子进程：${String(m.错误 ?? '未知错误')}`)
        finish(undefined)
      }
    })
    child.on('exit', () => {
      const line = output.split('\n').reverse().find((x) => x.startsWith('USAGE_SCAN_RESULT '))
      if (!line) return finish(undefined)
      try {
        finish(JSON.parse(line.slice('USAGE_SCAN_RESULT '.length)) as ScanResult)
      } catch {
        finish(undefined)
      }
    })
  })
}

if (TEST && (!process.env.CREWDECK_HOME?.trim() || !process.env.CREWDECK_STATE?.trim())) {
  console.error('测试模式必须同时设 CREWDECK_HOME 和 CREWDECK_STATE，免得碰到真数据')
  process.exit(2)
}

app.setName('Crewdeck')
const place: Place = { root: crewdeckRoot(), state: stateRoot() }
// Electron 自己的用户数据也放进状态目录，测试时就是临时目录。
app.setPath('userData', path.join(place.state, 'electron'))
// 额度页（#62）记下的 Claude Code 最近一次额度放这里
setQuotaDir(path.join(place.state, '额度'))

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  start()
}

/** 窗口底色（设计规范的 --win）：浅色 #f5f3ee，深色 #17181a。 */
function windowColor(): string {
  return nativeTheme.shouldUseDarkColors ? '#17181a' : '#f5f3ee'
}

/** 只在家目录真的是路径前缀时才缩成 ~（别把路径中间的 /Users/… 也换掉）。 */
function shortHome(p: string): string {
  const home = os.homedir()
  if (p === home) return '~'
  if (p.startsWith(home + path.sep)) return `~${p.slice(home.length)}`
  return p
}

function start(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: 'crewdeck', privileges: { standard: true, secure: true } }])
  let mainWindow: BrowserWindow | undefined
  let settingsWindow: BrowserWindow | undefined
  let bootError: string | undefined

  // 每家大脑一个接头，只起你电脑上已经装好的那一份。
  const makeBrain = (employee: string, b: BrainId, watch?: WatchProcess, token?: string): Brain => {
    // 员工.json 给这个大脑写的环境变量（只收路径，比如换成 Codex 时用另一套 Shipwright 设置）；你过目过才生效
    let env: NodeJS.ProcessEnv = process.env
    let receipts: string | undefined
    let ownDirs: string[] = []
    try {
      const rec = service.assertUsable(place, employee)
      if (rec.config) env = envFor(rec.config, b, process.env)
      receipts = receiptsDir(place, employeeIdentity(rec.clone?.ownerDir ?? rec.dir))
      ownDirs = [...new Set([rec.dir, ...(rec.clone?.ownerDir ? [rec.clone.ownerDir] : [])])]
    } catch (err) {
      if (isClone(employee)) throw err
      env = process.env
    }
    // 用量回执目录（#54）：员工另起的审核员靠它记到这位员工名下；外面继承来的同名变量一律不带
    env = withReceipts(env, receipts)
    // 后台帮手带上这一件的记号：它收尾期起的后代也带着，退出/清理时按记号就能收齐
    if (token) env = { ...env, CREWDECK_TASK_TOKEN: token }
    // 测试模式没指定假大脑，绝不回落到你真的程序（免得跑测试花你的额度）
    const envName = `CREWDECK_BRAIN_${b.toUpperCase()}`
    if (TEST && !process.env[envName]) throw new Error(`测试模式没指定假大脑，不起真的 ${BRAIN_NAMES[b]}`)
    if (b === 'codex') {
      const program = locateProgram('codex')
      if (!program) throw new Error('找不到 Codex：先装好，在终端里跑一次 codex login')
      return new CodexBrain(program, env, watch)
    }
    if (b === 'dsh') {
      const program = locateProgram('dsh')
      if (!program) throw new Error('找不到 DeepSeek Harness（dsh）：先装好，在它里面填好 DeepSeek 钥匙')
      // 它的会话放 Crewdeck 自己的目录；钥匙文件是它自己的，Crewdeck 只告诉它在哪
      const dir = path.join(place.state, 'dsh')
      const yourHome = (TEST && process.env.CREWDECK_DSH_HOME) || path.join(os.homedir(), '.dsh')
      const credentials = path.join(yourHome, '.credentials.yaml')
      const desktopPatch = path.join(yourHome, 'profiles', 'desktop', 'cordis.patch.yml')
      const patch = path.join(dir, '覆盖层.yml')
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(patch, dshPatch(credentials))
      return new DshBrain(program, env, { home: path.join(dir, 'home'), patch, credentials, ...(fs.existsSync(desktopPatch) ? { desktopPatch } : {}) }, watch)
    }
    if (b === 'agy') {
      const program = locateProgram('agy')
      if (!program) throw new Error('找不到 Antigravity（agy）：在终端里运行 curl -fsSL https://antigravity.google/cli/install.sh | bash 装好，再运行一次 agy 用 Google 账号登录')
      // 原样起官方 agy；用量逐句记在 Crewdeck 自己的状态目录。后台帮手没人点卡：带它官方的全开参数（和后台 DeepSeek 一样）
      // 员工自己的文件夹加进它的工作区（官方 --add-dir）：读说明、方法、记忆不用每次弹卡；改、跑照常问
      return new AgyBrain(program, env, { usage: agyUsageRoot(place), defaultsFile: path.join(place.state, 'agy', '默认设置.json'), dirs: ownDirs, ...(token ? { background: true } : {}) }, watch)
    }
    if (b === 'claude') {
      const program = locateProgram('claude')
      if (!program) throw new Error('找不到 Claude Code（claude）：先装好，在终端里跑一次 claude 登录')
      return new ClaudeBrain(program, env, watch)
    }
    throw new Error(`不认识的大脑：${b}`)
  }
  const send = (msg: object) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('crewdeck:live', msg)
  }
  // 测试模式不弹真的系统通知、不改程序坞、不弹退出确认框：写进 CREWDECK_NOTIFY_LOG 给测试核对
  const noteLog = (o: object) => {
    if (TEST && process.env.CREWDECK_NOTIFY_LOG) fs.appendFileSync(process.env.CREWDECK_NOTIFY_LOG, JSON.stringify(o) + '\n')
  }
  let lastNotice: (() => void) | undefined
  const notices = new Set<Notification>()
  // 点最近一条通知（测试和演练用：真点系统通知走的是同一个回调）
  ;(globalThis as unknown as { __crewdeckClickNotice: () => void }).__crewdeckClickNotice = () => lastNotice?.()
  // 设置窗口：只在第一次点「设置」（或 ⌘,）时建，之后一直用这一个。
  const openSettings = (): void => {
    if (settingsWindow && !settingsWindow.isDestroyed()) {
      if (!TEST) {
        if (settingsWindow.isMinimized()) settingsWindow.restore()
        settingsWindow.show()
        settingsWindow.focus()
      }
      return
    }
    const w = new BrowserWindow({
      width: 960,
      height: 680,
      minWidth: 820,
      minHeight: 560,
      show: false,
      title: '设置',
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 18, y: 19 },
      backgroundColor: windowColor(),
      webPreferences: {
        preload: PRELOAD,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: false,
        backgroundThrottling: false
      }
    })
    settingsWindow = w
    w.on('closed', () => {
      if (settingsWindow === w) settingsWindow = undefined
    })
    if (!TEST) w.once('ready-to-show', () => w.show())
    void w.loadURL(`${ORIGIN}/settings.html`)
  }
  const showWindow = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    windowHidden = false
    tellViewing()
    if (!TEST) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    }
  }
  const nameOf = (id: string): string => {
    try {
      if (isClone(id)) {
        const clone = findClone(place, id)
        const name = readEmployee(clone.ownerId, clone.ownerDir).config?.名字 ?? clone.ownerId
        return `${name} · ${clone.number}`
      }
      return readEmployee(id, employeeDirOf(place, id)).config?.名字 ?? id
    } catch {
      return id
    }
  }
  const conversationExists = (id: string): boolean => {
    try {
      conversationDirOf(place, id)
      return true
    } catch {
      return false
    }
  }
  const notifier = new Notifier({
    place,
    // 只看文件夹在不在（不读整份名册）；读不出不算它没了
    exists: (id) => {
      if (isClone(id)) return conversationExists(id)
      try {
        return fs.existsSync(employeeDirOf(place, id))
      } catch (err) {
        return !/没有叫|不是一个员工文件夹|员工编号不对/.test((err as Error).message)
      }
    },
    settings: () => readNotify(place.state),
    nameOf,
    show: (n: Shown, onClick) => {
      lastNotice = onClick
      noteLog({ 通知: n })
      if (TEST || !Notification.isSupported()) return
      const note = new Notification({ title: n.标题, body: n.正文, silent: false })
      // 留着引用：过一会儿从通知中心点它，也收得到（不然会被回收、点了没反应）
      notices.add(note)
      if (notices.size > 50) notices.delete(notices.values().next().value!)
      note.on('click', () => {
        notices.delete(note)
        onClick()
      })
      note.on('close', () => notices.delete(note))
      note.show()
    },
    badge: (n) => {
      noteLog({ 程序坞: n })
      if (!TEST) app.setBadgeCount(n)
    },
    changed: (ids) => send({ 员工: '', t: 'unseen', 名单: ids }),
    open: (id) => {
      if (!conversationExists(id)) return showWindow() // 它已经不在名册里：只把窗口叫回来
      viewingId = id // 先认成在看它：窗口回到前面那一下不会把别的员工的点清掉
      showWindow()
      send({ 员工: id, t: 'go' })
    }
  })
  /** 它最后说的那句（通知正文用）。 */
  const lastSaid = (id: string, ask = false): string | undefined => {
    try {
      // 只看这一轮（最后一个「开始」之后）它说的、真说了话的那条；「进度：」「记住：」那几行不进正文
      const tail = readTail(conversationDirOf(place, id))
      const start = tail.map((x) => x.类 === '标记' && x.内容 === '开始').lastIndexOf(true)
      const note = /^\s*(记住|进度)[:：]/
      const body = tail.slice(Math.max(0, start + 1))
      // 问了你：先找这一轮里还没答的异步题面；它后面常还补一句「已通过…」，别拿那句当问题
      if (ask) {
        const state = choiceState(body)
        const question = [...body].reverse().find((x) => x.类 === '员工' && Array.isArray(x.选择) && x.选择.length > 0 && !state.answered.has(x.序号) && !state.stale.has(x.序号))
        if (question) return plainLine(question.选择![0]!.标题)
      }
      const said = tail
        .slice(start + 1)
        .filter((x) => x.类 === '员工' && typeof x.内容 === 'string')
        .reverse()
        .find((x) => (x.内容 as string).split('\n').some((l) => l.trim() && !note.test(l)))
      if (!said) return undefined
      const lines = (said.内容 as string).split('\n').filter((l) => l.trim() && !note.test(l))
      // 问了你：正文先给问的那句（前面的背景交代再长也不挤掉它）
      const q = ask ? lines.filter((l) => /[？?]\s*[*_`」』）)\]]*\s*$/.test(l)).at(-1) : undefined
      return plainLine(q ?? lines.join('\n'))
    } catch {
      return undefined
    }
  }

  // 删除员工：真运行放进系统废纸篓；测试模式放进 CREWDECK_TRASH_DIR 指的临时文件夹（绝不碰真的废纸篓）
  const trash = async (dir: string): Promise<void> => {
    if (TEST) {
      const t = process.env.CREWDECK_TRASH_DIR?.trim()
      if (!t) throw new Error('测试模式没指定废纸篓文件夹')
      fs.mkdirSync(t, { recursive: true })
      fs.renameSync(dir, path.join(t, path.basename(dir)))
      return
    }
    await shell.trashItem(dir)
  }
  // 例行任务和用量统计共用主进程时钟：测试模式可以拨（CREWDECK_NOW 或 __crewdeckSetNow）。
  let nowOverride: number | undefined = TEST && process.env.CREWDECK_NOW ? new Date(process.env.CREWDECK_NOW).getTime() : undefined
  const clock = () => new Date(nowOverride ?? Date.now())
  ;(globalThis as unknown as { __crewdeckSetNow: (iso: string | null) => void }).__crewdeckSetNow = (iso) => {
    nowOverride = iso ? new Date(iso).getTime() : undefined
  }
  const usage = createUsageStatistics({ place, now: clock, spawnScan: spawnUsageScan })
  const taskRunner = new TaskRunner(place, makeBrain, { now: () => nowOverride ?? Date.now(), usage })
  const tasks = new TaskScheduler(taskRunner, {
    wake: ({ employee }) => {
      try {
        relay.notifyTask(employee, '你的后台活有新消息')
      } catch {
        // 员工的设置可能刚改动、正在等过目，资料保留到下一次实际发话。
      }
    },
    mark: ({ employee }, text) => {
      try {
        relay.mark(employee, text)
        notifier.touched(employee)
      } catch (err) {
        console.error(`[crewdeck] 派活回执没存下：${(err as Error).message}`)
      }
    },
    changed: ({ employee, brain }) => {
      if (tasksEnabled(brain)) {
        const { 件数, 在做 } = tasks.summary(employee)
        send({ t: 'tasks', 员工: employee, 后台活: 件数, 后台在做: 在做 })
      }
    }
  })
  // Claude Code 四个简称各对应哪个实际版本：读记录在后台，员工开工报的随时更新
  const modelVersions = new ModelVersions(place.state, (版本) => send({ 员工: '', t: 'model-versions', 版本 }))
  const relay = new Relay(place, makeBrain, (employee, e) => {
    send({ 员工: employee, ...e })
    if (e.t === 'clone-closed') notifier.forget(employee)
    if (e.t === 'info' && e.info.脑 === 'claude' && e.info.模型) modelVersions.report(e.info.模型)
    // 通知、没看的点：一轮干完、挂出要你确认的卡、它说了新的话
    try {
      if (e.t === 'turn' && !e.不通知) notifier.turnEnded(employee, e.结果, e.结果.结果 === '问了你' || e.结果.结果 === '做完了' ? lastSaid(employee, e.结果.结果 === '问了你') : undefined)
      // 每挂出一张要你确认的卡弹一次（答掉、作废不弹）
      else if (e.t === 'entry' && e.entry.类 === '确认' && (e.entry.内容 as { 状态?: string })?.状态 === '等你') notifier.asked(employee, '有一件事要你确认')
      else if (e.t === 'entry' && e.entry.类 === '员工') notifier.touched(employee)
    } catch (err) {
      console.error(`[crewdeck] 通知没弹成：${(err as Error).message}`)
    }
  }, { trash, refresh: new BrainRefresh(), tasks, usage })

  // 例行任务：主进程自己看时间（关窗口照跑）。测试模式可以拨时钟、手动看一遍（__crewdeckTickRoutines）
  const routines = new Routines({
    place,
    now: clock,
    employees: () => {
      try {
        return listEmployees(place)
          .filter((r) => !r.problems.length)
          .map((r) => ({ id: r.id, dir: r.dir }))
      } catch {
        return []
      }
    },
    status: (id) => (quitting || relay.isRemoving(id) ? '删除中' : relay.status(id)),
    waiting: (id) => relay.routineWaiting(id),
    send: async (id, text, meta) => {
      await relay.send(id, text, undefined, meta)
    },
    mark: (id, text) => relay.mark(id, text),
    finished: (id, 时刻, 事) => {
      try {
        const dir = employeeDirOf(place, id)
        const hit = (e: LogEntry) => e.类 === '你' && e.例行任务?.时刻 === 时刻 && e.例行任务.事 === 事
        let tail = readTail(dir)
        let at = tail.findLastIndex(hit)
        if (at < 0) {
          // 这一轮输出很多，开头那句落在读的那一截之前：整份对话再找一遍
          tail = readLog(dir).entries
          at = tail.findLastIndex(hit)
        }
        if (at < 0) return 'none'
        if (tasksOn()) {
          const rec = readEmployee(id, dir)
          if (rec.config && tasksEnabled(relay.effective(rec).脑)) return routineEnded(tail, at) ? 'done' : 'cut'
        }
        return tail.slice(at).some((e) => e.类 === '标记' && e.内容 === '结束') ? 'done' : 'cut'
      } catch {
        return 'done'
      }
    }
  })
  ;(globalThis as unknown as { __crewdeckTickRoutines: () => Promise<void> }).__crewdeckTickRoutines = () => routines.tick()
  // 关窗口不退出（员工接着干、干完照样通知），⌘Q 才退出；有员工在干活时退出先问一句
  let quitting = false
  let closing = false
  let windowHidden = false
  let viewingId: string | undefined
  // 测试模式窗口一直不显示、拿不到焦点：默认算在前面，测试用 __crewdeckSetFront 摆出「不在前面」
  let testFront = true
  ;(globalThis as unknown as { __crewdeckSetFront: (v: boolean) => void }).__crewdeckSetFront = (v) => {
    testFront = v
    tellViewing()
  }
  const inFront = () => !!mainWindow && !mainWindow.isDestroyed() && !windowHidden && (TEST ? testFront : mainWindow.isVisible() && mainWindow.isFocused())
  const tellViewing = () => notifier.setViewing(viewingId, inFront())
  const checkBrainVersions = () => {
    if (!quitting) relay.checkBrainVersions()
  }
  const versionTimer = setInterval(checkBrainVersions, 10 * 60 * 1000)
  versionTimer.unref()
  app.on('before-quit', (ev) => {
    // 已经在收尾（等子活或等上一轮残留）：这一段里的退出请求都先拦住，收完自己叫最后一次退出
    if (closing) {
      ev.preventDefault()
      return
    }
    if (quitting) return
    // 照带话那边真在干的算（文件夹刚被挪走的也算）
    const childBusy = tasks.busy()
    const cleaning = taskRunner.cleaning()
    const busy = [...new Set([...relay.busy(), ...childBusy])]
    if (busy.length) {
      const names = busy.map(nameOf)
      const msg = `还有 ${busy.length} 个员工在干活（${names.join('、')}），退出会打断它们。`
      noteLog({ 退出前问: msg })
      const stay = TEST
        ? process.env.CREWDECK_QUIT_ANSWER === '先不退'
        : dialog.showMessageBoxSync({ type: 'warning', message: '要退出 Crewdeck 吗？', detail: msg, buttons: ['退出', '先不退'], defaultId: 1, cancelId: 1 }) === 1
      if (stay) {
        ev.preventDefault()
        return
      }
    }
    quitting = true
    clearInterval(versionTimer)
    tasks.stopTaking()
    relay.shutdown()
    usage.stop()
    // 上一次异常退出留下的帮手还在收：等收完再走，别刚重开就退出、把孤儿留在机器上
    if (childBusy.length || cleaning) {
      ev.preventDefault()
      closing = true
      void taskRunner.shutdown().finally(() => {
        closing = false
        app.quit()
      })
    }
  })
  app.on('activate', () => showWindow())

  app.on('second-instance', () => {
    if (mainWindow && !TEST) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  // 不许页面里嵌别的网页、不许开新窗口、不许跳走。
  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-attach-webview', (ev) => ev.preventDefault())
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', (ev, url) => {
      if (!url.startsWith(`${ORIGIN}/`)) ev.preventDefault()
    })
  })

  const trusted = (event: IpcMainInvokeEvent): boolean => {
    const frame = event.senderFrame
    const fromMain = !!mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents
    const fromSettings = !!settingsWindow && !settingsWindow.isDestroyed() && event.sender === settingsWindow.webContents
    const ok = !!frame && (fromMain || fromSettings) && frame.url.startsWith(`${ORIGIN}/`)
    if (!ok) console.error(`[crewdeck] 丢弃一条不是 Crewdeck 窗口发来的消息：${frame?.url ?? '（没有来源）'}`)
    return ok
  }

  const handle = (channel: string, fn: (...args: unknown[]) => unknown) => {
    ipcMain.handle(channel, (event, ...args) => {
      if (!trusted(event)) throw new Error('不认这个来源')
      if (quitting) throw new Error('Crewdeck 正在退出')
      return fn(...args)
    })
  }

  handle('crewdeck:boot', () => ({ 根: place.root, ...(bootError ? { 错误: bootError } : {}) }))
  // 同一个编号的总管文件夹换了人（同名删了又建、从访达拷回一份新的）：旧例行任务/没看的点/会话不接给新的。
  // 窗口每次重读名册都会经过这里；启动后第一次重读时，文件夹比「总管.json」还新也算换了人。
  let lastChiefIdentity: string | undefined
  const chiefFolderIsNewer = () => {
    try {
      return fs.statSync(employeeDirOf(place, '总管')).birthtimeMs > fs.statSync(path.join(place.state, '总管.json')).mtimeMs
    } catch {
      return false
    }
  }
  const syncChief = (list: EmployeeSummary[]) => {
    const now = list.find((e) => e.总管)?.身份
    const changed = lastChiefIdentity !== undefined ? now !== lastChiefIdentity : now !== undefined && chiefFolderIsNewer()
    if (changed) {
      relay.discardStale('总管')
      routines.forget('总管')
      notifier.forget('总管')
    }
    lastChiefIdentity = now
  }

  const withTaskCounts = (list: EmployeeSummary[]): EmployeeSummary[] => {
    return list.map((s) => {
      if (s.分身) return {
        ...s,
        状态: relay.status(s.id),
        等你回答: relay.queueState(s.id).等你回答,
        分身: { ...s.分身, 做完就关: relay.cloneDeferred(s.id) }
      }
      if (!tasksOn() || !s.当前大脑 || !tasksEnabled(s.当前大脑)) return s
      const { 件数, 在做 } = tasks.summary(s.id)
      return { ...s, 后台活: 件数, 后台在做: 在做 }
    })
  }

  handle('crewdeck:list', () => {
    const list = withTaskCounts(service.list(place).map((s) => ({
      ...s, 状态: relay.status(s.id), 等你回答: relay.queueState(s.id).等你回答
    })))
    syncChief(list)
    return list
  })
  handle('crewdeck:detail', (id) => service.detail(place, String(id)))
  handle('crewdeck:open-clone', (owner) => {
    const id = relay.openClone(String(owner))
    return { id, 员工: withTaskCounts(service.list(place)) }
  })
  handle('crewdeck:close-clone', (id, mode) => relay.closeClone(String(id), mode))
  // 侧栏拖出来的先后：记在现有的 员工顺序.json 里；返回那份名册（带状态，跟 list 一样）
  handle('crewdeck:reorder', (ids) => {
    const list = withTaskCounts(service.reorder(place, Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : []).map((s) => ({
      ...s, 状态: relay.status(s.id), 等你回答: relay.queueState(s.id).等你回答
    })))
    syncChief(list)
    return list
  })
  handle('crewdeck:send', (id, text, files) => relay.send(String(id), text, files))
  handle('crewdeck:submit', (id, text, files) => relay.submit(String(id), text, files))
  handle('crewdeck:queue-action', (id, key, action) => relay.queueAction(String(id), key, action))
  handle('crewdeck:retry', (id) => relay.retryLast(String(id)))
  // 对话里「你」那条的第几个附件的小图：主进程照记录里的附件读文件、缩小后给页面（页面本身不读你电脑上的文件）
  handle('crewdeck:thumb', (id, seq, i): { 图?: string; 没了?: boolean } => {
    if (typeof seq !== 'number' || typeof i !== 'number') return {}
    let file: string
    try {
      const dir = conversationDirOf(place, String(id))
      const r = imageTarget(readLog(dir).entries, dir, seq, i)
      if (!r) return {}
      if ('没了' in r) return { 没了: true }
      file = r.file
    } catch {
      return { 没了: true } // 员工不在、记录读不出
    }
    try {
      const size = fs.statSync(file).size
      if (size > 60 * 1024 * 1024) return {} // 太大不预览（文件还在）
      const img = nativeImage.createFromPath(file)
      if (img.isEmpty()) {
        // 系统读不出缩略图的格式（GIF、WebP 这类）：不大的原样给页面显示
        if (size > 20 * 1024 * 1024) return {}
        const bytes = fs.readFileSync(file)
        const mime = sniffImage(bytes)?.mime
        return mime ? { 图: `data:${mime};base64,${bytes.toString('base64')}` } : {}
      }
      const { width } = img.getSize()
      return { 图: (width > 320 ? img.resize({ width: 320 }) : img).toDataURL() }
    } catch {
      return {}
    }
  })
  // 点对话里「你」那条的图片缩略图：页面只给员工、消息序号、第几个附件，主进程照记录认出这张图的原文件，
  // 再用系统默认程序打开（macOS 是「预览」）。测试模式只把要打开的路径记进 CREWDECK_OPEN_LOG，不真打开。
  handle('crewdeck:open-image', async (id, seq, i): Promise<{ ok?: true; 没了?: true; 打不开?: string }> => {
    if (typeof seq !== 'number' || typeof i !== 'number') return {}
    let file: string
    try {
      const dir = conversationDirOf(place, String(id))
      const r = imageTarget(readLog(dir).entries, dir, seq, i)
      if (!r) return {}
      if ('没了' in r) return { 没了: true }
      file = r.file
    } catch {
      return { 没了: true } // 员工不在、记录读不出
    }
    if (TEST) {
      if (process.env.CREWDECK_OPEN_LOG) {
        fs.appendFileSync(process.env.CREWDECK_OPEN_LOG, JSON.stringify({ 种类: '图片', 目标: file }) + '\n')
      }
      return { ok: true }
    }
    const err = await shell.openPath(file)
    return err ? { 打不开: err } : { ok: true }
  })
  handle('crewdeck:runtime', async (id) => {
    const info = relay.info(String(id)) ?? (await relay.prepare(String(id)))
    let eff: ReturnType<Relay['effective']> | undefined
    let chosen: BrainSetting = {}
    try {
      const rec = service.assertUsable(place, String(id))
      eff = relay.effective(rec)
      chosen = readBrainSettings(rec.dir)[eff.脑] ?? {}
    } catch {
      eff = undefined
    }
    // DSH 已选第三方模型但这一项还没问过档位：打开面板时补问一次（员工设置里旧存的模型也能补上），不挡返回
    if (eff?.脑 === 'dsh' && chosen.模型) {
      const item = info?.可选模型?.find((m) => m.id === chosen.模型)
      if (item && item.档位 === undefined) void relay.effortsFor(String(id), chosen.模型)
    }
    return {
      状态: relay.status(String(id)),
      待答: relay.pendingCards(String(id)),
      队列: relay.queueState(String(id)).队列,
      已答: relay.unloggedAnswers(String(id)),
      ...(info ? { 大脑: info } : {}),
      ...(eff ? { 现在: eff.脑, 能换: eff.能换, 接上了: [...BRAIN_IDS] } : {}),
      ...(eff ? { 选的: chosen } : {}),
      // Antigravity 起不来（比如没装）：把原因带给面板，直接说怎么装
      ...(!info && eff?.脑 === 'agy' && relay.startError(String(id)) ? { 起不来: relay.startError(String(id)) } : {}),
      ...(eff?.脑 === 'claude' ? { 能选: { ...FIXED_CHOICES.claude, 版本: modelVersions.get() } } : {})
    }
  })
  handle('crewdeck:switch', async (id, to) => {
    const employee = String(id)
    await relay.switchBrain(employee, to)
    if (!isClone(employee) && tasksOn() && isBrain(to)) {
      const sum = tasksEnabled(to) ? tasks.summary(employee) : undefined
      send({ t: 'tasks', 员工: employee, 后台活: sum?.件数, 后台在做: sum?.在做 })
    }
  })
  handle('crewdeck:brain-setting', (id, brain, s) => {
    if (!isBrain(brain)) throw new Error('不认识这个大脑')
    const o = (s && typeof s === 'object' ? s : {}) as Record<string, unknown>
    const pick = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
    const 模型 = pick(o.模型)
    writeBrainSetting(service.assertUsable(place, String(id)).dir, brain, { 模型, 思考: pick(o.思考) })
    // 选了别家模型：不等发话，后台问一次它支持哪些思考档位；问到的信息经 info 事件当场刷到面板
    if (brain === 'dsh' && 模型) void relay.effortsFor(String(id), 模型)
  })
  handle('crewdeck:handoff', (id, file) => service.handoff(place, String(id), file))
  handle('crewdeck:settings', () => readNotify(place.state))
  handle('crewdeck:open-settings', () => openSettings())
  // 名册单独取：只读员工文件夹的名字、文件夹身份和已记下的 头像.json / 总管.json，不读对话。
  // 读不出来（不是「名册是空的」）时窗口不标已离职。
  let usageRoster: 名册结果 | undefined
  handle('crewdeck:usage-roster', () => {
    try {
      usageRoster = rosterOf(place)
    } catch {
      usageRoster = { 读不出: true, 名单: [] }
    }
    return usageRoster
  })
  handle('crewdeck:usage-page', (查询) => {
    const q = (查询 && typeof 查询 === 'object' ? 查询 : {}) as 用量查询
    return readUsagePage(place, q, { now: new Date(), ...(usageRoster ? { 名册: usageRoster } : {}) })
  })
  handle('crewdeck:quota', (脑) => quotaOf(脑))
  handle('crewdeck:about', () => ({ 版本: app.getVersion(), 员工文件夹: shortHome(rootDirs(place.root).employees) }))
  // 测试模式窗口一直不显示、也拿不到焦点：照「窗口没被你关掉」算在前面
  // 页面只报选中的是谁；窗口在不在前面由主进程自己看（窗口显示着、是当前窗口）
  handle('crewdeck:viewing', (id) => {
    viewingId = typeof id === 'string' ? id : undefined
    tellViewing()
  })
  handle('crewdeck:unseen', () => notifier.list())
  handle('crewdeck:older', (id, before) => service.older(place, String(id), before))
  handle('crewdeck:hired', () => hiredList(place))
  handle('crewdeck:set-settings', (s) => {
    const saved = writeNotify(place.state, s)
    notifier.settingsChanged() // 程序坞开关变了：数字跟着
    return saved
  })
  handle('crewdeck:answer', (id, card, a) => relay.answer(String(id), card, a))
  handle('crewdeck:pick-choice', (id, 序号, answers) => relay.pickChoice(String(id), Number(序号), answers))
  handle('crewdeck:stop', (id) => relay.stop(String(id)))
  handle('crewdeck:create-demo', () => {
    notifier.forget('演练员工') // 以前删掉过的演练员工留下的点不接给新的
    return withTaskCounts(service.createDemo(place, TEMPLATES))
  })
  handle('crewdeck:set-routine', (id, 任务, 开着) => service.setRoutine(place, routines, String(id), 任务, 开着))
  handle('crewdeck:remove', async (id, confirmed) => {
    service.assertRemovable(place, String(id))
    if (confirmed !== undefined && (!Array.isArray(confirmed) || confirmed.some((clone) => typeof clone !== 'string'))) throw new Error('关闭的分身名单不对')
    await relay.remove(String(id), confirmed)
    notifier.forget(String(id)) // 它的没看的点不留
    return withTaskCounts(service.list(place).map((s) => ({ ...s, 状态: relay.status(s.id) })))
  })
  handle('crewdeck:restore-chief', () => {
    const dir = path.join(rootDirs(place.root).employees, '总管') // 文件夹这会儿可能还没建，不能用 employeeDirOf
    const 原本 = employeeIdentity(dir)
    const 新建 = service.ensureChief(place, TEMPLATES, { restore: true })
    const 换人 = employeeIdentity(dir) !== 原本 // 新文件夹（新建立、或你拷回来的是另一份）
    if (换人) {
      relay.discardStale('总管') // 旧总管还没退干净的会话、卡片、半截不能挂到新总管身上
      routines.forget('总管') // 旧总管的例行任务停用/队列不接给新总管
      notifier.forget('总管') // 以前那份没看的点不带过来
    }
    const list = withTaskCounts(service.list(place).map((s) => ({ ...s, 状态: relay.status(s.id) })))
    syncChief(list)
    return { 员工: list, 新建 }
  })
  handle('crewdeck:rename', (id, name) => withTaskCounts(service.rename(place, String(id), name)))
  handle('crewdeck:drafts', () => service.listDrafts(place, path.join(TEMPLATES, '空白员工')))
  handle('crewdeck:hire', (id, 凭据) => {
    // 总管这一轮还在干（主进程这边的状态，不靠窗口先收到）：草稿可能还在改，不能先入职
    if (relay.status('总管') !== '空闲') throw new Error('总管这一轮还在干（或在等你确认），等它停手再入职')
    relay.forget(String(id)) // 同名的旧员工（移走了）在这一回还起着：先放掉
    const list = service.hire(place, String(id), 凭据, path.join(TEMPLATES, '空白员工'))
    routines.forget(String(id)) // 入职成了：旧员工的例行任务状态不接给新员工（入职被拦下的不清）
    notifier.forget(String(id)) // 入职成了：同名的旧员工（移走了）留下的点不接给新员工
    return withTaskCounts(list)
  })
  handle('crewdeck:accept-guard', (id, token) => {
    const who = String(id)
    return withTaskCounts(service.accept(place, isClone(who) ? findClone(place, who).ownerId : who, token))
  })
  handle('crewdeck:open-folder', async (id) => {
    const who = String(id)
    const dir = isClone(who) ? findClone(place, who).ownerDir : employeeDirOf(place, who)
    if (!TEST) await shell.openPath(dir)
  })
  // 员工话里的链接：网页用系统浏览器打开；本机文件存在的话在访达里定位（不打开、不运行）；别的不理。
  // 测试模式下不真开，记进 CREWDECK_OPEN_LOG 指的文件，测试读它核对。
  handle('crewdeck:open-link', async (href, who) => {
    if (typeof href !== 'string' || href.length > 4000) return
    const k = linkKind(href)
    let target: { 种类: string; 目标: string } | undefined
    if (k.种类 === '网页') target = { 种类: '网页', 目标: k.url }
    else if (k.种类 === '本机') {
      const p = path.resolve(k.路径.startsWith('~/') ? path.join(os.homedir(), k.路径.slice(2)) : k.路径)
      // 带行号的（文件:12、文件:12:3、文件#L12）：文件本身不叫这个名字时，去掉行号再找
      const bare = p.replace(/(#L\d+(-L?\d+)?|:\d+(:\d+)?)$/, '')
      const found = fs.existsSync(p) ? p : bare !== p && fs.existsSync(bare) ? bare : undefined
      if (found) target = { 种类: '本机', 目标: found }
    }
    if (!target) return
    // 本机网页（验收页）：在 Crewdeck 的查看窗口里看，对话里记一笔看的是哪一版
    if (target.种类 === '本机' && isViewable(target.目标)) {
      openViewer(target.目标, typeof who === 'string' ? who : undefined)
      return
    }
    if (TEST) {
      if (process.env.CREWDECK_OPEN_LOG) fs.appendFileSync(process.env.CREWDECK_OPEN_LOG, JSON.stringify(target) + '\n')
      return
    }
    if (target.种类 === '网页') await shell.openExternal(target.目标)
    else shell.showItemInFolder(target.目标)
  })

  // 文件卡：员工话里的 md/txt/json/log 在窗口右边看。只读：路径和 open-link 一样解析（相对路径按 from 这份所在的文件夹算），
  // 读到了就给文字和这一版的指纹；不是可读文本的（网页、别的文件）回一句固定的原因，窗口据此回落到原来的打开方式；
  // 文本类的文件找不到，回「文件已不在」（不回落，免得点了没反应）。测试模式也真读。读文件本身不记账：
  // 窗口真把这一版摆上卡了，再调 note-opened 在员工对话里记一笔（指纹 + 文件改于），同一份同一版不重复（重启后也认）。
  handle('crewdeck:read-text', (href, _who, from, exact): TextResult => {
    if (typeof href !== 'string' || href.length > 4000) return { ok: false, 原因: '不是可读文本' }
    const base = typeof from === 'string' && from ? from : undefined
    const file = resolveTextHref(href, base, os.homedir(), true, exact === true)
    if (!file) {
      const gone = resolveTextHref(href, base, os.homedir(), false, exact === true)
      return gone && /\.(md|markdown|txt|json|log)$/i.test(gone) ? { ok: false, 原因: NOT_THERE, 路径: gone } : { ok: false, 原因: '不是可读文本' }
    }
    return readTextFile(file)
  })
  handle('crewdeck:note-opened', (who, file, 指纹, 改于) => {
    if (typeof who !== 'string' || typeof file !== 'string' || typeof 指纹 !== 'string' || !/^[0-9a-f]{8}$/.test(指纹)) return
    const when = typeof 改于 === 'string' ? new Date(改于) : undefined
    const stamp = when && !Number.isNaN(when.getTime()) ? `，文件改于 ${when.toLocaleString('zh-CN', { hour12: false })}` : ''
    const text = `你打开了 ${file.replace(os.homedir(), '~')}（这一版指纹 ${指纹}${stamp}）`
    try {
      conversationDirOf(place, who)
      const key = `${who}\0${file}`
      if (seenText().get(key) === 指纹) return // 同一份同一版（内容一样、只是改了时间也算）不重复，重启后也认
      relay.note(who, text)
      seenText().set(key, 指纹)
      saveSeen()
      logOpen({ 种类: '卡', 目标: file, 指纹 })
    } catch {
      // 员工这会儿用不了（设置要过目）：只是不记，下次再看到再补
    }
  })
  // 记过哪一版：存在 Crewdeck 自己的状态目录里（不碰员工文件夹），不用每次翻对话
  const seenFile = path.join(place.state, '文件卡看过.json')
  let seenMap: Map<string, string> | undefined
  const seenText = (): Map<string, string> => {
    if (!seenMap) {
      try {
        seenMap = new Map(Object.entries(JSON.parse(fs.readFileSync(seenFile, 'utf8')) as Record<string, string>))
      } catch {
        seenMap = new Map()
      }
    }
    return seenMap
  }
  const saveSeen = () => {
    try {
      fs.mkdirSync(path.dirname(seenFile), { recursive: true })
      fs.writeFileSync(seenFile, JSON.stringify(Object.fromEntries(seenText())))
    } catch {
      // 存不下就只在这次运行里认
    }
  }

  // 查看窗口（验收页这类本机网页）：关掉脚本；每个窗口单独一个会话，只许读这一页所在文件夹里的东西、发不出网络请求；
  // 不许跳走、不许开新窗口。你刚在窗口里点过，页面里的网页链接才交给浏览器（页面自己跳的不算），本机网页在查看窗口里开，
  // 别的本机文件在访达里定位。每次真加载（你点开、你按重新载入）都现读一次文件、按读到的这一份算指纹，显示的就是这一份；
  // 加载完记一笔。
  let viewerSeq = 0
  type Viewer = { w: BrowserWindow; who?: string; mark?: string; lastClick: number }
  const viewers = new Map<string, Viewer>()
  const logOpen = (o: object) => {
    if (TEST && process.env.CREWDECK_OPEN_LOG) fs.appendFileSync(process.env.CREWDECK_OPEN_LOG, JSON.stringify(o) + '\n')
  }
  const openFromPage = (url: string, who: string | undefined, clicked: boolean) => {
    if (/^https?:\/\//.test(url)) {
      if (!clicked) return // 页面自己跳的（比如自动刷新）不交给浏览器
      logOpen({ 种类: '网页', 目标: url })
      if (!TEST) void shell.openExternal(url)
      return
    }
    if (!url.startsWith('file://')) return
    let p = ''
    try {
      p = decodeURIComponent(new URL(url).pathname)
    } catch {
      return
    }
    const bare = p.replace(/(#L\d+(-L?\d+)?|:\d+(:\d+)?)$/, '')
    const found = fs.existsSync(p) ? p : fs.existsSync(bare) ? bare : undefined
    if (!found || !clicked) return
    if (isViewable(found)) openViewer(found, who)
    else {
      logOpen({ 种类: '本机', 目标: found })
      if (!TEST) shell.showItemInFolder(found)
    }
  }
  const openViewer = (given: string, who?: string): void => {
    let file = given
    try {
      file = fs.realpathSync(given) // 同一个文件不管从哪条路径打开，都用同一个窗口
    } catch {
      return
    }
    const dir = path.dirname(file)
    let v = viewers.get(file)
    if (!v || v.w.isDestroyed()) {
      const entry: Viewer = { w: undefined as unknown as BrowserWindow, lastClick: 0 }
      const ses = session.fromPartition(`crewdeck-viewer-${++viewerSeq}`)
      ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
      ses.setPermissionCheckHandler(() => false)
      // 网络一律不许；本机文件只给这一页所在文件夹里的。这一页本身每次现读、现算指纹，给出去的就是算指纹的那一份
      ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !(d.url.startsWith('file://') || d.url.startsWith('data:')) }))
      ses.protocol.handle('file', async (req) => {
        let p = ''
        try {
          p = fs.realpathSync(decodeURIComponent(new URL(req.url).pathname))
        } catch {
          return new Response('', { status: 404 })
        }
        if (p === file) {
          try {
            const bytes = fs.readFileSync(file)
            entry.mark = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 8)
            return new Response(bytes, { headers: { 'content-type': 'text/html; charset=utf-8' } })
          } catch {
            entry.mark = undefined
            return new Response('', { status: 404 })
          }
        }
        if (!p.startsWith(dir + path.sep)) return new Response('', { status: 403 })
        return ses.fetch(pathToFileURL(p).toString(), { bypassCustomProtocolHandlers: true })
      })
      const w = new BrowserWindow({
        width: 1100,
        height: 820,
        show: false,
        title: path.basename(file),
        backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1c1e' : '#ffffff',
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, webSecurity: true, session: ses, backgroundThrottling: !TEST }
      })
      entry.w = w
      v = entry
      const clicked = () => Date.now() - entry.lastClick < 3000
      w.webContents.on('input-event', (_ev, input) => {
        if (input.type === 'mouseDown' || input.type === 'keyDown') entry.lastClick = Date.now()
      })
      w.webContents.on('will-navigate', (ev, url) => {
        ev.preventDefault()
        openFromPage(url, entry.who, clicked())
      })
      w.webContents.setWindowOpenHandler(({ url }) => {
        openFromPage(url, entry.who, clicked())
        return { action: 'deny' }
      })
      w.on('page-title-updated', (ev) => ev.preventDefault())
      w.webContents.on('did-finish-load', () => {
        if (!entry.mark) return w.setTitle(`${path.basename(file)} · 打不开`)
        w.setTitle(`${path.basename(file)} · 这一版 ${entry.mark}`)
        logOpen({ 种类: '查看', 目标: file, 指纹: entry.mark })
        if (!entry.who) return
        try {
          relay.note(entry.who, `你打开了 ${file.replace(os.homedir(), '~')}（这一版指纹 ${entry.mark}）`)
        } catch {
          // 员工这会儿用不了（设置要过目）：只是不记
        }
      })
      w.webContents.on('did-fail-load', (_e, _code, _desc, _url, isMain) => {
        if (isMain) w.setTitle(`${path.basename(file)} · 打不开`)
      })
      viewers.set(file, entry)
      if (!TEST) w.once('ready-to-show', () => w.show())
    }
    if (who) v.who = who
    void v.w.loadFile(file)
    if (!TEST && v.w.isVisible()) v.w.focus()
  }

  if (TEST) app.setActivationPolicy('accessory')

  app.whenReady().then(() => {
    protocol.handle('crewdeck', (req) => {
      const url = new URL(req.url)
      const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html'
      const file = path.resolve(RENDERER_DIR, rel)
      if (url.host !== 'app' || !file.startsWith(RENDERER_DIR + path.sep)) return new Response('不存在', { status: 404 })
      return net.fetch(pathToFileURL(file).toString())
    })

    try {
      service.ensureRoot(place)
      // 默认的总管（只建一次）。测试模式默认不建，免得每个测试都多一个员工；要测它的设 CREWDECK_CHIEF=1
      if (!TEST || process.env.CREWDECK_CHIEF === '1') {
        try {
          service.ensureChief(place, TEMPLATES)
        } catch (err) {
          console.error(`[crewdeck] 建总管没成：${(err as Error).message}`)
        }
      }
      relay.startup()
      // 读本机 Claude Code 记录认模型版本：放后台，不挡打开窗口；读不到当没见过
      setTimeout(() => void modelVersions.refresh().catch(() => undefined), 0)
      // 用量统计：正式模式一直跑；测试模式只有设了 CREWDECK_USAGE_TICK_MS 才自己转。
      if (!TEST || process.env.CREWDECK_USAGE_TICK_MS) usage.start()
      // ZCode 下线后留下的状态目录（配置副本、会话库）清掉；排在关残留进程之后，免得刚删又被写回。
      // 只认 Crewdeck 状态目录下这一个，绝不碰用户家目录的 ~/.zcode。
      try {
        dropZCodeState(place.state)
      } catch (err) {
        console.error(`[crewdeck] 清理 ZCode 状态目录没成：${(err as Error).message}`)
      }
      void taskRunner.recover()
      if (tasksOn()) {
        tasks.recover(listEmployees(place).flatMap((rec) => rec.config && !rec.problems.length ? [{
          employee: rec.id, dir: rec.dir, brain: relay.effective(rec).脑
        }] : []))
      }
      routines.start()
      void routines.tick() // 打开时先看一遍：关着的时候错过的补跑一次
      // 之后每 30 秒看一遍；睡眠醒来马上看一遍。测试模式不自己转（用 __crewdeckTickRoutines 手动看）
      if (!TEST || process.env.CREWDECK_ROUTINE_TICK_MS) setInterval(() => void routines.tick(), Number(process.env.CREWDECK_ROUTINE_TICK_MS) || 30000)
      powerMonitor.on('resume', () => void routines.tick(true))
    } catch (err) {
      bootError = `数据文件夹建不出来（${place.root}）：${(err as Error).message}`
    }

    if (TEST && process.env.CREWDECK_THEME === 'dark') nativeTheme.themeSource = 'dark'

    mainWindow = new BrowserWindow({
      width: 1100,
      height: 720,
      minWidth: 860,
      minHeight: 560,
      show: false,
      title: 'Crewdeck',
      titleBarStyle: 'hiddenInset',
      // 红绿灯嵌在侧栏左上；整个窗口一个暖灰底色（设计规范 2 节），跟系统的浅色、深色
      trafficLightPosition: { x: 18, y: 19 },
      backgroundColor: windowColor(),
      webPreferences: {
        preload: PRELOAD,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: false,
        backgroundThrottling: false
      }
    })
    nativeTheme.on('updated', () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(windowColor())
      if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.setBackgroundColor(windowColor())
    })
    // 测试时窗口一直不显示，也不进程序坞。
    if (!TEST) mainWindow.once('ready-to-show', () => mainWindow?.show())
    // 关掉主窗口时查看窗口一起关（不留下回不到对话的查看窗口）
    // 关窗口只是藏起来（员工接着干）；真退出（⌘Q、关机）时才关
    // 窗口到前面、到后面：主进程自己知道你在不在看
    for (const ev of ['focus', 'blur', 'show', 'hide', 'minimize', 'restore'] as const) mainWindow.on(ev as 'focus', () => tellViewing())
    mainWindow.on('focus', checkBrainVersions)
    mainWindow.on('close', (ev) => {
      if (quitting) return
      ev.preventDefault()
      // 主窗口收起来时设置窗口一起关：不留一个回不到主窗口的窗口
      if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.close()
      mainWindow?.hide()
      windowHidden = true
      tellViewing()
    })
    mainWindow.on('closed', () => {
      if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.close()
      for (const v of viewers.values()) if (!v.w.isDestroyed()) v.w.close()
    })
    mainWindow.webContents.once('did-finish-load', () => {
      if (TEST) console.log('CREWDECK_READY')
    })
    void mainWindow.loadURL(`${ORIGIN}/index.html`)
  })

  // 窗口都关了也不退出（照 macOS 的习惯，⌘Q 才退出）
  app.on('window-all-closed', () => undefined)
}
