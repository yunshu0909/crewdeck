import { ApiKeys } from './api-keys/store'
import { keychain } from './api-keys/vault'
import { maskKeys, maskFields } from './api-keys/mask'
import type { KeyAction } from '../shared/api-keys'
import { format } from 'node:util'
import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, ipcMain, nativeImage, nativeTheme, net, powerMonitor, protocol, shell, utilityProcess, type IpcMainInvokeEvent } from 'electron'
import { crewdeckRoot, employeeDirOf, resolveWorkDir, rootDirs, stateRoot, type Place } from './paths'
import { missingModules } from '../shared/skills'
import { scanCatalog } from './skills/catalog'
import * as service from './service'
import { evidenceVersion, findClone, isClone, listClones } from './clones/store'
import { conversationDirOf, conversationRecord } from './conversation/target'
import { envFor } from './employees/extras'
import { BRAIN_IDS, BRAIN_NAMES, type BrainId, type EmployeeSummary, type LogEntry, type TextResult } from '../shared/types'
import { imageTarget, isLinkedImage } from './open-image'
import { sniffImage } from './brains/attach'
import { linkKind } from '../shared/markdown'
import { isViewable, NOT_THERE, readTextFile, resolveTextHref, versionOf } from './viewer'
import { CodexBrain } from './brains/codex'
import { employeeIdentity } from './brains/current'
import { receiptsDir, withReceipts } from './usage/receipts'
import { DshBrain, dshPatch } from './brains/dsh'
import { AgyBrain } from './brains/agy'
import { agyUsageRoot } from './usage/agy'
import { readBrainSettings, writeBrainSetting, type BrainSetting } from './employees/brain-settings'
import { PRESETS, PROVIDER_IDS, isProviderId, type ProviderId } from './provider/presets'
import { ProviderStore } from './provider/store'
import { retestProvider, testModel } from './provider/test'
import { parseVersion } from './provider/verify'
import { isBrain } from './employees/format'
import { ClaudeBrain } from './brains/claude'
import { dropZCodeState } from './cleanup'
import fs from 'node:fs'
import os from 'node:os'
import { execFileProgram, locateProgram } from './brains/locate'
import { BrainAccess } from './brains/access'
import { BrainRefresh } from './brains/refresh'
import { ClaudeModels } from './brains/claude-models'
import type { Brain } from './brains/types'
import { Relay, type LiveEvent } from './relay'
import { readLog, readTail } from './conversation/log'
import { readEmployee } from './employees/store'
import { plainLine, turnOutcome } from '../shared/outcome'
import { choiceState } from '../shared/choice'
import { readNotify, writeNotify } from './settings'
import { explicitHelp, Notifier } from './notify'
import { SystemNotify } from './system-notify'
import { hiredList } from './employees/hired'
import { Routines, routineEnded } from './routines/scheduler'
import { deskHasWriter, DraftWatch } from './employees/draft-watch'
import { tasksEnabled, tasksOn } from './tasks/enabled'
import { TaskRunner } from './tasks/runner'
import { TaskScheduler } from './tasks/scheduler'
import { SidebarState } from './sidebar'
import { readTray } from './tasks/progress'
import { createTray } from './tray'
import { ModelCatalog } from './tasks/models'
import { createUsageStatistics, type ScanResult } from './usage'
import { UsagePageReader } from './usage/page-reader'
import { rosterOf } from './usage/roster'
import type { 名册结果, 用量查询 } from '../shared/usage'
import type { WatchProcess } from './tasks/processes'
import { listEmployees } from './employees/store'
import { ModelVersions } from './brains/model-versions'
import { quotaOf, quotaPreview, setQuotaInvalidNotifier } from './quota'
import { stopQuotaChildren } from './quota/children'
import { setQuotaDir } from './quota/store'
import { version as sourceVersion } from '../../package.json'
import { createAutoUpdate, createReleaseCheck } from './release-update'
import { createMacInstaller } from './mac-app-update'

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
      if (value) {
        for (const win of BrowserWindow.getAllWindows()) {
          try { win.webContents.send('crewdeck:usage-invalidated') } catch { /* 窗口已关 */ }
        }
      }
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
      if (m?.类型 === 'usage-scan-result' && m.结果 && typeof m.结果 === 'object') {
        finish(m.结果 as ScanResult)
      }
      else if (m?.类型 === 'usage-scan-error') {
        console.error(`[crewdeck] 用量扫库子进程：${String(m.错误 ?? '未知错误')}`)
        finish(undefined)
      }
    })
    const finishFromOutput = () => {
      if (done) return
      const line = output.split('\n').reverse().find((x) => x.startsWith('USAGE_SCAN_RESULT '))
      if (!line) return finish(undefined)
      try {
        finish(JSON.parse(line.slice('USAGE_SCAN_RESULT '.length)) as ScanResult)
      } catch {
        finish(undefined)
      }
    }
    child.stdout?.on('end', finishFromOutput)
    child.stdout?.on('close', finishFromOutput)
    child.on('exit', () => {
      if (!child.stdout) finish(undefined)
    })
  })
}

if (TEST && (!process.env.CREWDECK_HOME?.trim() || !process.env.CREWDECK_STATE?.trim())) {
  console.error('测试模式必须同时设 CREWDECK_HOME 和 CREWDECK_STATE，免得碰到真数据')
  process.exit(2)
}

app.setName('Crewdeck')
const place: Place = { root: crewdeckRoot(), state: stateRoot() }
const providerStore = new ProviderStore(place.state)
/** 正在自动重测的供应商：界面据此显示「重测中」。 */
const providerRetesting = new Set<string>()
/** 每家最近一轮重测的编号：旧一轮结束不能清掉新一轮的「重测中」。 */
const providerRetestSeq = new Map<string, number>()
// Electron 自己的用户数据也放进状态目录，测试时就是临时目录。
app.setPath('userData', path.join(place.state, 'electron'))
// 额度页（#62）记下的 Claude Code 最近一次额度放这里
setQuotaDir(path.join(place.state, '额度'))

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  protocol.registerSchemesAsPrivileged([{ scheme: 'crewdeck', privileges: { standard: true, secure: true } }])
  const keys = new ApiKeys(place.state, keychain(TEST))
  for (const method of ['error', 'warn', 'log'] as const) {
    const report = console[method].bind(console)
    console[method] = (...args) => report(maskKeys(format(...args)))
  }
  void keys.load().then(() => start(keys))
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

function start(keys: ApiKeys): void {
  let mainWindow: BrowserWindow | undefined
  let settingsWindow: BrowserWindow | undefined
  let bootError: string | undefined
  const currentVersion = app.isPackaged ? app.getVersion() : sourceVersion
  const latestRelease = createReleaseCheck(currentVersion, TEST ? async () => {
    const fixture = process.env.CREWDECK_TEST_RELEASE
    if (!fixture || fixture === '404') return new Response(null, { status: 404 })
    if (fixture === 'offline') throw new Error('测试网络不可用')
    return new Response(fixture)
  } : fetch)
  const localFixture = TEST ? process.env.CREWDECK_TEST_UPDATE_ASSET : undefined
  const macInstaller = app.isPackaged && process.platform === 'darwin' &&
    (!TEST || (localFixture && process.execPath.startsWith('/private/tmp/')))
    ? createMacInstaller({
      executable: process.execPath, resources: process.resourcesPath, state: place.state,
      version: currentVersion, arch: process.arch, system: process.getSystemVersion(),
      localFixture
    }) : undefined
  const updater = createAutoUpdate({
    lookup: latestRelease,
    ...macInstaller,
    count: () => tasks.pendingCount() + relay.busy().length,
    confirmRestart: () => {
      if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return
      showWindow()
      mainWindow.webContents.send('crewdeck:confirm-update-restart')
    },
    quit: () => app.quit(),
    relaunch: () => app.relaunch(),
    openPage: (page) => {
      if (TEST) return logOpen({ 种类: '网页', 目标: page })
      return shell.openExternal(page)
    },
    changed: broadcastUpdate
  })

  function broadcastUpdate() {
    const status = updater.status()
    for (const win of [mainWindow, settingsWindow]) {
      if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send('crewdeck:release-status', status)
      }
    }
  }

  // 每家大脑一个接头，只起你电脑上已经装好的那一份。
  const makeBrain = (employee: string, b: BrainId, watch?: WatchProcess, token?: string): Brain => {
    // 员工.json 给这个大脑写的环境变量（只收路径，比如换成 Codex 时用另一套 Shipwright 设置）；你过目过才生效
    let env: NodeJS.ProcessEnv = process.env
    let receipts: string | undefined
    let ownDirs: string[] = []
    try {
      const rec = service.assertUsable(place, employee)
      if (rec.config) env = envFor(rec.config, b, process.env)
      // 分身的审核员回执记在分身自己的身份下；读的时候再并回本人。
      receipts = receiptsDir(place, employeeIdentity(rec.dir))
      ownDirs = [...new Set([rec.dir, ...(rec.clone?.ownerDir ? [rec.clone.ownerDir] : [])])]
    } catch (err) {
      if (isClone(employee)) throw err
      env = process.env
    }
    // 用量回执目录（#54）：员工另起的审核员靠它记到这位员工名下；外面继承来的同名变量一律不带
    env = { ...withReceipts(env, receipts), ...keys.environment() }
    const track = (brain: Brain) => Object.assign(brain, { keyRevision: keys.revision })
    // 后台帮手带上这一件的记号：它收尾期起的后代也带着，退出/清理时按记号就能收齐
    if (token) env = { ...env, CREWDECK_TASK_TOKEN: token }
    // 测试模式没指定假大脑，绝不回落到你真的程序（免得跑测试花你的额度）
    const envName = `CREWDECK_BRAIN_${b.toUpperCase()}`
    if (TEST && !process.env[envName]) throw new Error(`测试模式没指定假大脑，不起真的 ${BRAIN_NAMES[b]}`)
    if (b === 'codex') {
      const program = locateProgram('codex')
      if (!program) throw new Error('找不到 Codex：先装好，在终端里跑一次 codex login')
      return track(new CodexBrain(program, env, watch))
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
      return track(new DshBrain(program, env, { home: path.join(dir, 'home'), patch, credentials, desktopPatch }, watch))
    }
    if (b === 'agy') {
      const program = locateProgram('agy')
      if (!program) throw new Error('找不到 Antigravity（agy）：在终端里运行 curl -fsSL https://antigravity.google/cli/install.sh | bash 装好，再运行一次 agy 用 Google 账号登录')
      // 原样起官方 agy；用量逐句记在 Crewdeck 自己的状态目录。主对话和后台帮手一样权限全开（带它官方的全开参数）
      // 员工自己的文件夹加进它的工作区（官方 --add-dir）：读说明、方法、记忆不用每次弹卡
      return track(new AgyBrain(program, env, { usage: agyUsageRoot(place), defaultsFile: path.join(place.state, 'agy', '默认设置.json'), dirs: ownDirs }, watch))
    }
    if (b === 'claude') {
      const program = locateProgram('claude')
      if (!program) throw new Error('找不到 Claude Code（claude）：先装好，在终端里跑一次 claude 登录')
      return track(new ClaudeBrain(program, env, watch, providerStore))
    }
    throw new Error(`不认识的大脑：${b}`)
  }
  const send = (msg: object) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('crewdeck:live', maskFields(msg))
  }
  // 测试模式不弹真的系统通知、不改程序坞、不弹退出确认框：写进 CREWDECK_NOTIFY_LOG 给测试核对
  const noteLog = (o: object) => {
    if (TEST && process.env.CREWDECK_NOTIFY_LOG) fs.appendFileSync(process.env.CREWDECK_NOTIFY_LOG, JSON.stringify(maskFields(o)) + '\n')
  }
  let lastNotice: (() => void) | undefined
  const systemNotify = new SystemNotify(TEST)
  // 点最近一条通知（测试和演练用：真点系统通知走的是同一个回调）
  ;(globalThis as unknown as { __crewdeckClickNotice: () => void }).__crewdeckClickNotice = () => lastNotice?.()
  // 设置窗口：只在第一次点「设置」（或 ⌘,）时建，之后一直用这一个。
  const openSettings = (tab?: unknown, focus?: string): void => {
    // 连续检查同一家也要重新定位，避免只改 hash 时旧页仍停在别的分区。
    const hash = tab === 'provider' ? `?visit=${crypto.randomUUID()}#provider${focus ? '/' + focus : ''}`
      : tab === 'skills' ? `?visit=${crypto.randomUUID()}#skills`
      : tab === 'quota' ? '#quota' : ''
    if (settingsWindow && !settingsWindow.isDestroyed()) {
      if (!TEST) {
        if (settingsWindow.isMinimized()) settingsWindow.restore()
        settingsWindow.show()
        settingsWindow.focus()
      }
      if (hash) void settingsWindow.loadURL(`${ORIGIN}/settings.html${hash}`).catch(() => undefined)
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
    void w.loadURL(`${ORIGIN}/settings.html${hash}`)
  }
  // 额度页：认出 Codex 换号、旧数作废时，叫开着的设置窗口当场把旧数字撤下来
  setQuotaInvalidNotifier((脑) => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('crewdeck:quota-invalid', 脑)
    }
    if (settingsWindow && !settingsWindow.isDestroyed() && !settingsWindow.webContents.isDestroyed()) {
      settingsWindow.webContents.send('crewdeck:quota-invalid', 脑)
    }
  })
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
  const conversationIdentity = (id: string): string | undefined => {
    try { return employeeIdentity(conversationDirOf(place, id)) } catch { return undefined }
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
    show: (n, onClick, shouldDeliver) => {
      const identity = conversationIdentity(n.员工)
      const click = () => identity && conversationIdentity(n.员工) === identity ? onClick() : showWindow()
      lastNotice = click
      noteLog({ 通知: n })
      systemNotify.show(maskFields(n), identity, click, shouldDeliver)
    },
    badge: (n) => {
      noteLog({ 程序坞: n })
      systemNotify.setDockBadge(n)
    },
    changed: (ids, counts) => send({ 员工: '', t: 'unseen', 名单: ids, 数目: counts }),
    open: (id, 序号) => {
      if (!conversationExists(id)) return showWindow() // 它已经不在名册里：只把窗口叫回来
      if (viewingId !== id) viewingId = undefined // 等对话显示成功后再清掉未看的汇报
      showWindow()
      send({ 员工: id, t: 'go', 序号 })
    }
  })
  const roundNotice = (id: string, e: Extract<LiveEvent, { t: 'notice-turn' }>) => {
    const tail = readTail(conversationDirOf(place, id))
    const round = tail.filter((entry) => entry.序号 > e.开始)
    let anchor: number | undefined
    const outcome = turnOutcome(tail, (seq) => { anchor = seq })
    if (!outcome || outcome.结果 !== e.结果.结果) return
    const ask = outcome.结果 === '问了你'
    const message = ask
      ? round.find((entry) => entry.序号 === anchor)
      : round.findLast((entry) => entry.类 === '员工' && typeof entry.内容 === 'string' && entry.内容.split('\n').some((line) => line.trim() && !/^\s*(记住|进度)[:：]/.test(line)))
    const lines = typeof message?.内容 === 'string'
      ? message.内容.split('\n').filter((line) => line.trim() && !/^\s*(记住|进度)[:：]/.test(line))
      : []
    const q = ask ? lines.findLast((line) => /[？?][*_\s`」』）)\]]*$/.test(line)) : undefined
    const help = outcome.结果 === '做完了' ? lines.findLast(explicitHelp) : undefined
    const text = (ask ? message?.选择?.[0]?.标题 : undefined) ?? q ?? help ?? lines.join('\n')
    const end = round.findLast((entry) => entry.类 === '标记' && entry.内容 === '结束')
    const seq = outcome.结果 === '出错停住' ? end?.序号 ?? anchor : message?.序号
    notifier.turnEnded(id, help ? { 结果: '问了你' } : outcome, outcome.结果 === '出错停住' ? undefined : plainLine(text) || undefined, {
      seq, choice: ask && !!message?.选择?.length, routine: e.例行, reports: e.汇报
    })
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
  const usagePage = new UsagePageReader(path.join(here, 'usagePage.js'))
  // Claude Code 四个简称各对应哪个实际版本：读记录在后台，员工开工报的随时更新（问到列表后以列表报的为准）
  const modelVersions = new ModelVersions(place.state, (版本) => send({ 员工: '', t: 'model-versions', 版本: { ...版本, ...claudeModels.get().版本 } }))
  // 每家大脑程序升级没有：比程序文件的指纹
  const brainRefresh = new BrainRefresh()
  // 模型表：各家大脑最近一次报的可选模型，员工派活点名模型时去查（#65）
  const modelCatalog = new ModelCatalog(place.state)
  // Claude Code 能选哪些模型、各自的思考等级：问它自己（启动时、升级后、打开大脑面板时）；问到的变了推给面板
  const thirdChoices = () => {
    try {
      return PROVIDER_IDS.flatMap((id) => providerStore.usableModels(id).map((m) => ({
        id: `${id}/${m.name}`,
        名字: `${PRESETS[id].name} · ${m.name}`,
        思考: [...PRESETS[id].efforts],
        组: PRESETS[id].name,
        组id: id
      })))
    } catch {
      // 第三方 store 坏了：官方模型照常列，不受影响
      return []
    }
  }
  const claudeModels = new ClaudeModels(place.state, {
    // 测试模式没指定假大脑，绝不起真的 Claude Code
    program: () => (TEST && !process.env.CREWDECK_BRAIN_CLAUDE ? undefined : locateProgram('claude')),
    stamp: () => brainRefresh.stamp('claude'),
    seen: () => modelVersions.get(),
    onChange: (now) => {
      // 官方模型表只记 Claude 自己报的；第三方是 Crewdeck 的标识，不进官方目录。
      modelCatalog.note('claude', now.列表)
      send({ 员工: '', t: 'claude-models', 能选: { ...now, 列表: [...now.列表, ...thirdChoices()], 版本: { ...modelVersions.get(), ...now.版本 } } })
    }
  })
  modelCatalog.note('claude', claudeModels.get().列表)
  const claudeChoices = () => {
    const now = claudeModels.get()
    return { ...now, 列表: [...now.列表, ...thirdChoices()], 版本: { ...modelVersions.get(), ...now.版本 } }
  }
  const trayHooks: { activity?: (employee: string) => void } = {}
  const scrubHooks: { f?: (employee: string, text: string) => string } = {}
  const progressHooks: { f?: (employee: string, uuid: string, rows: Array<{ 时间: string; 一句: string }>) => void } = {}
  const taskRunner = new TaskRunner(place, makeBrain, {
    now: () => nowOverride ?? Date.now(), usage, claudeModels: () => claudeModels.get(),
    activity: (employee) => trayHooks.activity?.(employee),
    progress: (employee, uuid, rows) => progressHooks.f?.(employee, uuid, rows),
    catalog: modelCatalog,
    askClaude: () => claudeModels.refresh()
  })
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
        notifier.noted(employee)
      } catch (err) {
        console.error(`[crewdeck] 派活回执没存下：${(err as Error).message}`)
      }
    },
    scrub: (employee, text) => scrubHooks.f?.(employee, text) ?? text,
    changed: ({ employee, brain }) => {
      if (tasksEnabled(brain)) {
        const { 件数, 在做 } = tasks.summary(employee)
        send({ t: 'tasks', 员工: employee, 后台活: 件数, 后台在做: 在做 })
        sendTraySoon(employee)
      }
      if (updater.status()?.phase === 'ready') broadcastUpdate()
    }
  })
  const relay = new Relay(place, makeBrain, (employee, e) => {
    if (e.t !== 'notice-reply' && e.t !== 'notice-turn') send({ 员工: employee, ...e })
    if (e.t === 'status' && updater.status()?.phase === 'ready') broadcastUpdate()
    if (e.t === 'info') modelCatalog.noteInfo(e.info)
    if (e.t === 'clone-closed') notifier.forget(employee)
    if (e.t === 'info' && e.info.脑 === 'claude' && e.info.模型 && !relay.providerOf(employee)) modelVersions.report(e.info.模型)
    // Claude Code 起来了：程序升级过（指纹变了）就重新问一次它能选哪些模型
    if (e.t === 'info' && e.info.脑 === 'claude' && !relay.providerOf(employee)) void claudeModels.refresh(true).catch(() => undefined)
    // 通知、没看的点：一轮干完、挂出要你确认的卡、它说了新的话
    try {
      if (e.t === 'notice-reply') notifier.recovered(employee, e.序号)
      if (e.t === 'notice-reply' && !e.只清停住) {
        const entries = readTail(conversationDirOf(place, employee))
        const user = entries.findIndex((entry) => entry.序号 === e.序号)
        const before = choiceState(user >= 0 ? entries.slice(0, user) : entries)
        const answered = [...choiceState(entries).answered].find((seq) => !before.answered.has(seq))
        const through = Math.min(e.截至 ?? Infinity, e.序号 - 1)
        if (answered === undefined || answered <= through) notifier.replied(employee, answered, through)
      }
      // 大脑收了这一轮：每轮都有这一下，派活后静默收尾（不弹通知）也要把这一轮的计数收掉
      if (e.t === 'turn') notifier.roundClosed(employee)
      if (e.t === 'notice-turn') {
        if (e.结果.结果 === '做完了' || e.结果.结果 === '问了你') notifier.recovered(employee, e.开始)
        if (!e.只清停住) roundNotice(employee, e)
      }
      if (e.t === 'entry') {
        const entry = e.entry
        if (entry.类 === '确认') {
          const card = entry.内容 as { 状态?: string; 卡?: string; 问题?: Array<{ 标题: string }> }
          if (card.卡 && card.状态 === '等你') {
            notifier.asked(employee, card.问题?.[0]?.标题 ?? '有一件事要你确认', entry.序号, card.卡)
          } else if (card.卡) {
            notifier.cardClosed(employee, card.卡)
          }
        }
        if (entry.类 === '员工') {
          notifier.touched(employee, entry.序号)
          if (entry.选择?.length) notifier.question(employee, plainLine(entry.选择[0]!.标题), entry.序号)
        }
        if (entry.类 === '标记' && typeof entry.内容 === 'string') {
          const answer = /^(?:答了题|答题没确认) #(\d+)$/.exec(entry.内容)
          if (answer) notifier.replied(employee, Number(answer[1]))
          if (entry.内容.startsWith('换成了')) notifier.closeChoices(employee)
        }
      }
    } catch (err) {
      console.error(`[crewdeck] 通知没弹成：${(err as Error).message}`)
    }
  }, { keys, trash, refresh: brainRefresh, tasks, usage, claudeModels: claudeChoices })
  progressHooks.f = (employee, uuid, rows) => tasks.noteProgress(employee, uuid, rows)
  scrubHooks.f = (employee, text) => relay.scrubFor(employee, text)

  // 对话页输入框上方的「手上的活」：按员工文件夹现读（总管、普通员工、分身都一样）。
  // 帮手每记一条就报一次，这里压 300 毫秒再算，免得一步步重读台账和对话。
  const liveTrayProgress = (rec: ReturnType<typeof conversationRecord>) => ({
    catalog: modelCatalog,
    relatedDirs: () => {
      const id = rec.clone?.ownerId ?? rec.id
      const dir = rec.clone?.ownerDir ?? rec.dir
      return [dir, ...listClones(place, id, dir).map(c => c.dir)]
    },
    opened: (page: string) => pageOpened(page),
    dshStep: (uuid: string) => taskRunner.dshStep(rec.id, uuid),
    now: clock().getTime()
  })
  const trayTimers = new Map<string, NodeJS.Timeout>()
  const sendTrayNow = (employee: string): void => {
    if (!tasksOn()) return
    try {
      const rec = conversationRecord(place, employee)
      const brain = relay.effective(rec).脑
      if (!tasksEnabled(brain)) return
      const work = rec.config ? resolveWorkDir(rec.config.工作目录, place.root) : undefined
      send({ 员工: employee, t: 'tray', 托盘: readTray(rec.dir, brain, work, liveTrayProgress(rec)) })
    } catch {
      // 员工可能正在被删除或换文件夹：这一下不推，下一次变化再说
    }
  }
  const sendTraySoon = (employee: string): void => {
    if (trayTimers.has(employee)) return
    const timer = setTimeout(() => {
      trayTimers.delete(employee)
      sendTrayNow(employee)
    }, 300)
    timer.unref()
    trayTimers.set(employee, timer)
  }
  trayHooks.activity = sendTraySoon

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

  // 总管桌面上还有没有后台活在写（没写目录的后台活按在总管桌面算）：草稿先不出卡、不返修。
  const chiefDeskBusy = (): boolean => {
    const chief = service.chiefOf(place)
    if (!chief) return false
    try {
      const drafts = service.scanDrafts(place, path.join(TEMPLATES, '空白员工')).草稿
      const names = drafts.flatMap((d) => [d.id, d.名字]).filter(Boolean)
      return deskHasWriter(tasks.openWork(chief), service.chiefDesk(place), place.root, names)
    } catch {
      return false
    }
  }
  // 从这次返修发话之后那一轮的情况：开没开、跑完没有、老板停没停、最后报了什么错
  const chiefTurnSince = (chiefId: string, since?: string): { started: boolean; ended: boolean; stopped: boolean; error?: string } => {
    const chief = chiefId || service.chiefOf(place)
    if (!chief) return { started: false, ended: false, stopped: false }
    try {
      const entries = readTail(employeeDirOf(place, chief))
      // 认「这次返修发话之后开的那一轮」：不是最后一轮（老板之后聊别的事、那轮报错不能算到草稿上）
      let at = -1
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i]!
        if (e.类 !== '标记' || e.内容 !== '开始') continue
        if (!since || new Date(e.时间).getTime() >= new Date(since).getTime()) {
          at = i
          break
        }
      }
      if (at < 0) return { started: false, ended: false, stopped: false }
      let end = -1
      for (let i = at + 1; i < entries.length; i++) {
        const e = entries[i]!
        if (e.类 === '标记' && (e.内容 === '结束' || e.内容 === '被打断')) {
          end = i
          break
        }
      }
      const rest = end >= 0 ? entries.slice(at, end + 1) : entries.slice(at)
      const ended = end >= 0
      const outcome = turnOutcome(rest)
      const stopped = outcome?.结果 === '被你停下' || (outcome?.结果 === '出错停住' && !!outcome.一句 && outcome.一句.includes('停不下来，关掉了大脑'))
      return {
        started: true,
        ended,
        stopped,
        ...(outcome?.结果 === '出错停住' && outcome.一句 ? { error: outcome.一句 } : {})
      }
    } catch {
      return { started: false, ended: false, stopped: false }
    }
  }
  // 总管起草的员工没过检查：不先给老板看「入职」卡，自动交回总管改；连改 3 次还不过才用大白话告诉老板。
  const draftWatch = new DraftWatch({
    place,
    chiefId: () => service.chiefOf(place),
    status: (id) => (quitting || relay.isRemoving(id) ? '删除中' : relay.status(id)),
    waiting: (id) => relay.routineWaiting(id),
    deskBusy: chiefDeskBusy,
    scan: () => service.scanDrafts(place, path.join(TEMPLATES, '空白员工')),
    remind: (id, text, note) => relay.remind(id, text, note),
    note: (id, text) => relay.note(id, text),
    turnSince: chiefTurnSince
  })
  ;(globalThis as unknown as { __crewdeckCheckDrafts: () => Promise<void> }).__crewdeckCheckDrafts = () => draftWatch.check()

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
  let stuckReminderTimer: NodeJS.Timeout | undefined
  const checkStuckTasks = (): void => {
    const now = clock().getTime()
    for (const employee of tasks.stuckReminderEmployees(now)) {
      try {
        relay.remindStuckTasks(employee, now)
      } catch (error) {
        console.error(`[crewdeck] 卡住的活暂时不能复查：${(error as Error).message}`)
      }
    }
  }
  if (TEST) Object.assign(globalThis, { __crewdeckTickStuckTasks: checkStuckTasks })
  const versionTimer = setInterval(checkBrainVersions, 10 * 60 * 1000)
  versionTimer.unref()
  app.on('before-quit', (ev) => {
    // 已经在收尾（等子活或等上一轮残留）：这一段里的退出请求都先拦住，收完自己叫最后一次退出
    if (closing) {
      ev.preventDefault()
      return
    }
    if (quitting) return
    // 等在途的钥匙串操作和清单改名一起结束，避免正常退出只写完其中一份。
    if (keys.busy) {
      ev.preventDefault()
      const timer = setInterval(() => {
        if (keys.busy) return
        clearInterval(timer)
        app.quit()
      }, 100)
      return
    }
    // 照带话那边真在干的算（文件夹刚被挪走的也算）
    const childBusy = tasks.busy()
    const cleaning = taskRunner.cleaning()
    const busy = [...new Set([...relay.busy(), ...childBusy])]
    // Update restart has already checked the same live work and obtained confirmation if needed.
    if (busy.length && !updater.isRestarting()) {
      const names = busy.map(nameOf)
      const msg = `还有 ${busy.length} 个员工在干活（${names.join('、')}），退出会打断它们。`
      noteLog({ 退出前问: msg })
      const stay = TEST
        ? process.env.CREWDECK_QUIT_ANSWER === '先不退'
        : dialog.showMessageBoxSync({ type: 'warning', message: '要退出 Crewdeck 吗？', detail: msg, buttons: ['退出', '先不退'], defaultId: 1, cancelId: 1 }) === 1
      if (stay) {
        updater.cancelRestart()
        ev.preventDefault()
        return
      }
    }
    quitting = true
    clearInterval(versionTimer)
    clearInterval(stuckReminderTimer)
    tasks.stopTaking()
    relay.shutdown()
    usage.stop()
    usagePage.stop()
    stopQuotaChildren()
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
  app.on('will-quit', () => updater.installOnQuit())
  app.on('activate', () => showWindow())
  // 在系统设置里改了通知权限，回到 Crewdeck 时让程序坞角标跟着出现或消失，不用重开。
  app.on('browser-window-focus', () => { void systemNotify.permission() })

  // 再启动一次：把已经开着的窗口叫回来（关窗口后它是藏着的，光 focus 看不见）
  app.on('second-instance', () => {
    if (!TEST) showWindow()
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
      return Promise.resolve().then(() => fn(...args)).then(maskFields, (error: unknown) => {
        if (error instanceof Error && maskKeys(error.message) === error.message) throw error
        throw new Error(maskKeys(String((error as Error)?.message ?? error)))
      })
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
    return list.map(s => {
      // 开分身、入职、过目也会换整份名册，不能让其他员工因此变回待命。
      const base: EmployeeSummary = {
        ...s,
        状态: relay.status(s.id),
        等你回答: relay.queueState(s.id).等你回答,
        ...(s.分身 ? { 分身: { ...s.分身, 做完就关: relay.cloneDeferred(s.id) } } : {})
      }
      if (!tasksOn() || (!s.分身 && (!s.当前大脑 || !tasksEnabled(s.当前大脑)))) return base
      const { 件数, 在做 } = tasks.summary(s.id)
      return { ...base, 后台活: 件数, 后台在做: 在做 }
    })
  }

  handle('crewdeck:list', () => {
    const list = withTaskCounts(service.list(place))
    syncChief(list)
    return list
  })
  handle('crewdeck:detail', (id, seq) => service.detail(place, String(id), typeof seq === 'number' && Number.isSafeInteger(seq) ? seq : undefined))
  handle('crewdeck:open-clone', (owner) => {
    const id = relay.openClone(String(owner))
    return { id, 员工: withTaskCounts(service.list(place)) }
  })
  handle('crewdeck:close-clone', (id, mode) => relay.closeClone(String(id), mode))
  // 侧栏拖出来的先后：记在现有的 员工顺序.json 里；返回那份名册（带状态，跟 list 一样）
  handle('crewdeck:reorder', (ids) => {
    const list = withTaskCounts(service.reorder(place, Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : []))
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
  handle('crewdeck:progress', (id) => {
    if (!tasksOn()) return { 任务: [] }
    const rec = conversationRecord(place, String(id))
    const brain = relay.effective(rec).脑
    if (!tasksEnabled(brain)) return { 任务: [] }
    const work = rec.config ? resolveWorkDir(rec.config.工作目录, place.root) : undefined
    return readTray(rec.dir, brain, work, liveTrayProgress(rec))
  })
  const runtimeOf = async (id: unknown) => {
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
    // DSH 会用的那个模型（选的，没选就是它的默认）还没问过档位：打开面板时补问一次（员工设置里旧存的模型也能补上），不挡返回
    // 选的下架了（不在目录里）：下一句用的是默认，问默认的
    const dshPicked = chosen.模型 && info?.可选模型?.some((m) => m.id === chosen.模型) ? chosen.模型 : undefined
    const dshTarget = eff?.脑 === 'dsh' ? dshPicked ?? info?.可选模型?.find((m) => m.默认)?.id : undefined
    if (dshTarget) {
      const item = info?.可选模型?.find((m) => m.id === dshTarget)
      if (item && item.档位 === undefined) void relay.effortsFor(String(id), dshTarget)
    }
    return {
      请存密钥: relay.keyCard(String(id)),
      状态: relay.status(String(id)),
      待答: relay.pendingCards(String(id)),
      队列: relay.queueState(String(id)).队列,
      已答: relay.unloggedAnswers(String(id)),
      ...(info ? { 大脑: info } : {}),
      ...(eff ? { 现在: eff.脑, 能换: eff.能换, 接上了: [...BRAIN_IDS] } : {}),
      ...(eff ? { 选的: chosen } : {}),
      // Antigravity 起不来（比如没装）：把原因带给面板，直接说怎么装
      ...(!info && eff?.脑 === 'agy' && relay.startError(String(id)) ? { 起不来: relay.startError(String(id)) } : {}),
      ...(eff?.脑 === 'claude' ? { 能选: claudeChoices() } : {})
    }
  }
  handle('crewdeck:runtime', runtimeOf)
  // 打开大脑面板：让现在的大脑重新问一次能选的模型（Claude Code 起一个不发话的它来问；别家在已开的进程、会话上问），问完再给面板
  handle('crewdeck:refresh-models', async (id) => {
    let brain: BrainId | undefined
    try {
      brain = relay.effective(service.assertUsable(place, String(id))).脑
    } catch {
      brain = undefined
    }
    if (brain === 'claude') await claudeModels.refresh().catch(() => undefined)
    else if (brain) await relay.refreshModels(String(id))
    return runtimeOf(id)
  })
  handle('crewdeck:switch-preview', (id, to) => {
    if (!isBrain(to)) throw new Error('不认识这个大脑')
    const rec = service.assertUsable(place, String(id))
    if (!relay.effective(rec).能换.includes(to)) throw new Error('只能选择菜单里的大脑')
    const setting = readBrainSettings(rec.dir)[to] ?? {}
    if (to === 'claude') {
      const { 列表, 版本, 问到 } = claudeChoices()
      return { models: 列表, versions: 版本, known: 问到, setting }
    }
    // 这份公共目录只供预览，不能替代本员工、本工作目录的核实。
    const models = (modelCatalog.get(to) ?? []).map(m => ({
      ...m, 名字: m.名字 ?? m.id, 确认: !m.思考没问到
    }))
    return { models, setting }
  })
  handle('crewdeck:switch-options', async (id, to, model) => {
    if (!isBrain(to)) throw new Error('不认识这个大脑')
    if (to === 'claude') await claudeModels.refresh().catch(() => undefined)
    return relay.switchOptions(String(id), to, typeof model === 'string' ? model : undefined)
  })
  const connections = new Map<string, { request: string; controller: AbortController }>()
  handle('crewdeck:cancel-connection', (id, request) => {
    const current = connections.get(String(id))
    if (!current || current.request !== request) return false
    current.controller.abort()
    return true
  })
  handle('crewdeck:switch', async (id, to, draft, request) => {
    const employee = String(id)
    if (draft !== undefined && (!draft || typeof draft !== 'object' || Array.isArray(draft))) throw new Error('请先选好模型')
    const selected = draft as Record<string, unknown> | undefined
    if (selected && (['模型', '思考'].some((key) => selected[key] !== undefined && typeof selected[key] !== 'string'))) throw new Error('模型或思考等级格式不对')
    if (connections.has(employee)) throw new Error('正在换大脑')
    const connection = typeof request === 'string' ? {
      request, controller: new AbortController(),
      handover() {
        connections.delete(employee)
        send({ t: 'handover', 员工: employee, request })
      }
    } : undefined
    if (connection) connections.set(employee, connection)
    try {
      await relay.switchBrain(employee, to, selected as BrainSetting | undefined, connection)
      if (connection?.controller.signal.aborted) return 'cancelled'
    } finally {
      if (connections.get(employee) === connection) connections.delete(employee)
    }
    if (!isClone(employee) && tasksOn() && isBrain(to)) {
      const sum = tasksEnabled(to) ? tasks.summary(employee) : undefined
      send({ t: 'tasks', 员工: employee, 后台活: sum?.件数, 后台在做: sum?.在做 })
      if (sum) sendTraySoon(employee)
    }
  })
  handle('crewdeck:brain-setting', (id, brain, s) => {
    if (!isBrain(brain)) throw new Error('不认识这个大脑')
    const o = (s && typeof s === 'object' ? s : {}) as Record<string, unknown>
    const pick = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
    const 模型 = pick(o.模型)
    if (relay.isSwitching(String(id))) throw new Error('正在换大脑，换好后再改模型')
    writeBrainSetting(service.assertUsable(place, String(id)).dir, brain, { 模型, 思考: pick(o.思考) })
    // 换了模型（改回照它自己的就是它的默认）：不等发话，后台问一次它支持哪些思考档位；问到的信息经 info 事件当场刷到面板
    const target = brain === 'dsh' ? 模型 ?? relay.info(String(id))?.可选模型?.find((m) => m.默认)?.id : undefined
    if (target) void relay.effortsFor(String(id), target)
  })
  // 第三方模型接入：列表、Key、模型、测一下、自动重测。Key 只写不读回页面。
  const providerProgram = () => (TEST && !process.env.CREWDECK_BRAIN_CLAUDE ? undefined : locateProgram('claude'))
  const providerVersion = () => new Promise<string | undefined>((resolve) => {
    const program = providerProgram()
    if (!program) return resolve(undefined)
    execFileProgram(program, ['--version'], { timeout: 20000 }, (err, out) => resolve(err ? undefined : parseVersion(String(out))))
  })
  const providerList = () => ({
    providers: PROVIDER_IDS.map((id) => {
      const p = PRESETS[id]
      const view = providerStore.providerView(id)
      return {
        id,
        name: p.name,
        type: p.type,
        keySet: view.keySet,
        keyReadable: view.keyReadable,
        ...(providerStore.keyTail(id) ? { keyTail: providerStore.keyTail(id) } : {}),
        efforts: [...PRESETS[id].efforts],
        models: view.models.map((m) => ({ id: m.name, name: m.name, effort: m.effort })),
        lastResults: Object.fromEntries(Object.entries(view.lastResults).map(([k, v]) => [k, { ok: v.ok, reason: v.reason, message: v.message, at: v.at, fresh: providerStore.usable(id, k) }]))
      }
    }),
    retesting: [...providerRetesting]
  })
  const retestNow = async (id: ProviderId, seq: number): Promise<void> => {
    try {
      const program = providerProgram()
      const version = await providerVersion()
      if (!program || !version) throw new Error('找不到可用的 Claude Code，重测没做成')
      await retestProvider({
        program,
        store: providerStore,
        baseEnv: process.env,
        configDir: path.join(providerStore.home, 'claude-home'),
        cwd: place.root,
        providerId: id,
        cliVersion: version
      })
    } catch (e) {
      console.error(`[crewdeck] ${id} 自动重测没做成：${(e as Error).message}`)
    } finally {
      if (providerRetestSeq.get(id) === seq) providerRetesting.delete(id)
    }
  }
  const access = new BrainAccess(brainRefresh, id => relay.busy().some(employee => relay.info(employee)?.脑 === id))
  handle('crewdeck:api-keys', async raw => {
    const input = raw as KeyAction
    switch (input?.action) {
      case 'list': break
      case 'save': await keys.save({ ...input, by: undefined }); break
      case 'delete': await keys.delete(input.variable, input.expected); break
      case 'retry': await keys.retry(input.variable); break
      default: throw new Error('不认识这个操作')
    }
    if (input.action !== 'list') relay.keysChanged()
    return keys.list(rev => relay.keysPending(rev) || taskRunner.keysPending(rev))
  })
  handle('crewdeck:answer-key', (id, card, secret) => relay.answerKey(String(id), card, secret))
  handle('crewdeck:brain-access', (action, id) => access.snapshot(action, id))
  handle('crewdeck:inspect-brain', (id, provider) => {
    if (!isBrain(id)) throw new Error('不认识这个大脑')
    openSettings('provider', id === 'claude' && isProviderId(provider) ? provider : id)
  })

  handle('crewdeck:provider-list', () => providerList())
  handle('crewdeck:provider-set-key', async (id, key) => {
    if (!isProviderId(id)) throw new Error('不认识的供应商')
    if (providerRetesting.has(id)) throw new Error('这家正在重测，等它测完再换 Key')
    const busy = relay.providerBusy(id)
    if (busy.length) throw new Error(`还有 ${busy.length} 位员工正在用这家，等这一轮结束再换 Key（不会中途把他们的内容换给别家）`)
    providerStore.setKey(id, String(key ?? ''))
    // 旧进程还能发旧 Key 的请求：先停掉实际连这家的所有运行时，再自动重测。
    await relay.stopProvider(id)
    const seq = (providerRetestSeq.get(id) ?? 0) + 1
    providerRetestSeq.set(id, seq)
    providerRetesting.add(id)
    void retestNow(id, seq)
    return providerList()
  })
  handle('crewdeck:provider-add-model', (id, name) => {
    if (!isProviderId(id)) throw new Error('不认识的供应商')
    providerStore.addModel(id, String(name ?? ''))
    return providerList()
  })
  handle('crewdeck:provider-update-model', (id, modelId, effort) => {
    if (!isProviderId(id)) throw new Error('不认识的供应商')
    providerStore.updateModel(id, String(modelId ?? ''), typeof effort === 'string' && effort ? effort : null)
    return providerList()
  })
  handle('crewdeck:provider-remove-model', (id, modelId) => {
    if (!isProviderId(id)) throw new Error('不认识的供应商')
    providerStore.removeModel(id, String(modelId ?? ''))
    return providerList()
  })
  // 重启时发现这家的 Key 在、但还有模型没有和当前 Key 对得上的测试结果：自动续测。
  setTimeout(() => {
    try {
      for (const id of PROVIDER_IDS) {
        if (!providerStore.keyState(id).keyReadable) continue
        const view = providerStore.providerView(id)
        const fresh = providerStore.usableModels(id)
        if (view.models.length > 0 && fresh.length === view.models.length) continue
        if (providerRetesting.has(id)) continue
        const seq = (providerRetestSeq.get(id) ?? 0) + 1
        providerRetestSeq.set(id, seq)
        providerRetesting.add(id)
        void retestNow(id, seq)
      }
    } catch (e) {
      console.error(`[crewdeck] 启动时检查第三方接入没做成：${(e as Error).message}`)
    }
  }, 3000)

  handle('crewdeck:provider-test', async (id, modelName) => {
    if (!isProviderId(id)) throw new Error('不认识的供应商')
    const program = providerProgram()
    const version = await providerVersion()
    if (!program || !version) throw new Error('这台电脑上找不到 Claude Code，不能测')
    await testModel({
      program,
      store: providerStore,
      baseEnv: process.env,
      configDir: path.join(providerStore.home, 'claude-home'),
      cwd: place.root,
      providerId: id,
      modelName: String(modelName ?? ''),
      cliVersion: version
    })
    return providerList()
  })
  handle('crewdeck:handoff', (id, file) => service.handoff(place, String(id), file))
  handle('crewdeck:settings', () => readNotify(place.state))
  handle('crewdeck:notification-permission', () => systemNotify.notifyStatus())
  handle('crewdeck:notification-action', async (action) => {
    if (action === 'settings') noteLog({ 打开通知设置: true })
    await systemNotify.action(action)
    return systemNotify.notifyStatus()
  })
  // 两个窗口同时打开只查一次。访达只接受本次清单里的编号，不接收页面传入的路径。
  let scanning: ReturnType<typeof scanCatalog> | undefined
  let latest: Awaited<ReturnType<typeof scanCatalog>> | undefined
  handle('crewdeck:skills', async () => {
    scanning ??= scanCatalog(place).finally(() => { scanning = undefined })
    latest = await scanning
    return latest.catalog
  })
  handle('crewdeck:reveal-skill', (id) => {
    const target = typeof id === 'string' && latest?.targets.get(id)
    if (!target || !fs.existsSync(target)) throw new Error('位置变了，请重新打开技能与插件')
    if (TEST) logOpen({ 种类: '访达', 目标: target })
    else shell.showItemInFolder(target)
  })
  handle('crewdeck:request-skill', (id) => {
    const item = latest?.catalog.items.find(row => row.id === id)
    if (!item) throw new Error('清单已变，请重新打开技能与插件')
    if (!service.chiefOf(place)) throw new Error('请先在侧栏添加总管')
    const missing = BRAIN_IDS.filter(b => !['装好了', '这家没装'].includes(item.states[b]))
    if (!missing.length) return
    const targets = missing.map(b => {
      const modules = missingModules(item, b)
      return modules.length ? `${BRAIN_NAMES[b]}（只缺 ${modules.join('、')}）` : BRAIN_NAMES[b]
    })
    showWindow()
    mainWindow?.webContents.send('crewdeck:skill-request', `把${item.name}补装到${targets.join('、')}`)
  })
  handle('crewdeck:open-settings', (tab) => openSettings(tab))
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
  handle('crewdeck:usage-page', async (查询) => {
    const q = (查询 && typeof 查询 === 'object' ? 查询 : {}) as 用量查询
    const roster = usageRoster
    // 发布碰上查询时丢弃旧结果。连续补写时稍等再重试，让扫库先往前走。
    for (const wait of [0, 50, 150, 350, 750]) {
      if (wait) await delay(wait)
      if (quitting) throw new Error('Crewdeck 正在退出')
      const reply = await usagePage.read(q, roster)
      if ('error' in reply) throw new Error(reply.error)
      if (reply.version === evidenceVersion(place)) return reply.page
    }
    throw new Error('用量正在补读，请稍后再试')
  })
  handle('crewdeck:quota', (脑) => quotaOf(脑))
  handle('crewdeck:note-quota', (id, brain) => relay.noteQuota(String(id), brain))
  handle('crewdeck:quota-preview', (脑) => quotaPreview(脑))
  handle('crewdeck:about', () => ({ 版本: currentVersion, 员工文件夹: shortHome(rootDirs(place.root).employees) }))
  handle('crewdeck:latest-release', () => updater.status())
  handle('crewdeck:open-latest-release', () => updater.openPage())
  handle('crewdeck:restart-for-update', (count) => {
    if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) updater.restart(count)
  })
  // 测试模式窗口一直不显示、也拿不到焦点：照「窗口没被你关掉」算在前面
  // 页面只报选中的是谁；窗口在不在前面由主进程自己看（窗口显示着、是当前窗口）
  handle('crewdeck:viewing', (id) => {
    viewingId = typeof id === 'string' ? id : undefined
    tellViewing()
  })
  handle('crewdeck:unseen', () => notifier.list())
  handle('crewdeck:unseen-counts', () => notifier.counts())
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
    return withTaskCounts(service.list(place))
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
    const list = withTaskCounts(service.list(place))
    syncChief(list)
    return { 员工: list, 新建 }
  })
  handle('crewdeck:rename', (id, name) => withTaskCounts(service.rename(place, String(id), name)))
  // 总管对话里的草稿：全都给（「看一眼」要看最新检查结果），带一句现在能不能出卡——检查通过、桌面没后台在写才行。
  handle('crewdeck:drafts', () => {
    const busy = chiefDeskBusy()
    return service.scanDrafts(place, path.join(TEMPLATES, '空白员工')).草稿.map((d) => ({ ...d, 出卡: !busy && d.问题.length === 0 }))
  })
  handle('crewdeck:hire', (id, 凭据) => {
    // 总管这一轮还在干、或桌面上还有后台活在写（主进程这边的状态，不靠窗口先收到）：草稿可能还在改，不能先入职
    if (relay.status('总管') !== '空闲') throw new Error('总管这一轮还在干（或在等你确认），等它停手再入职')
    if (chiefDeskBusy()) throw new Error('总管桌面上还有后台活在写草稿，等它写完再入职')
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
  // 本机网页交给系统默认浏览器：先问 https 的默认处理应用（macOS 的 LaunchServices），再让它打开这个文件。
  // 不直接用 shell.openPath 是因为它按 .html 的文件关联选应用：用户把 .html 关联到编辑器时，双击和 openPath 都会进编辑器，
  // 看不到网页里的按钮。问不到默认浏览器时退回 shell.openPath（和双击一样）。
  const openWithDefaultBrowser = async (file: string): Promise<string> => {
    if (process.platform === 'darwin') {
      try {
        const browser = (await app.getApplicationInfoForProtocol('https://')).path
        if (browser) {
          const err = await new Promise<Error | undefined>((resolve) => {
            execFile('open', ['-a', browser, file], (e) => resolve(e ?? undefined))
          })
          if (!err) return ''
        }
      } catch {
        // 问不到就退回按文件关联打开
      }
    }
    return shell.openPath(file)
  }
  // 员工话里的链接：网页用系统浏览器打开；本机图片用系统默认程序打开看图；其余本机文件存在的话在访达里定位（不打开、不运行）；别的不理。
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
      // 本机图片（扩展名和内容都像图）：点开直接用系统默认程序看，不再到访达里选中
      if (found) target = { 种类: isLinkedImage(found) ? '图片' : '本机', 目标: found }
    }
    if (!target) return
    // 侧栏和托盘都从文件卡记录判断是否看过，先记下，再通知两处刷新。
    const opened = () => {
      if (typeof who !== 'string') return
      send({ t: 'page-opened', 员工: who })
      sendTraySoon(who)
    }
    // 本机网页（验收页）：交给系统默认浏览器，脚本照常能跑；对话里记一笔看的是哪一版
    if (target.种类 === '本机' && isViewable(target.目标)) {
      const v = versionOf(target.目标)
      const note = () => {
        if (!v) return
        rememberOpened(who, target.目标, v.指纹, v.改于)
        opened()
      }
      if (TEST) {
        note()
        if (process.env.CREWDECK_OPEN_LOG) fs.appendFileSync(process.env.CREWDECK_OPEN_LOG, JSON.stringify(target) + '\n')
        return
      }
      const err = await openWithDefaultBrowser(target.目标)
      if (!err) note()
      return
    }
    if (TEST) {
      if (process.env.CREWDECK_OPEN_LOG) fs.appendFileSync(process.env.CREWDECK_OPEN_LOG, JSON.stringify(target) + '\n')
    } else if (target.种类 === '网页') await shell.openExternal(target.目标)
    else if (target.种类 === '图片') await shell.openPath(target.目标)
    else shell.showItemInFolder(target.目标)

    // 老结案可能给的是网址。只记验收页，普通外链不留记录。
    if (target.种类 === '网页' && typeof who === 'string') {
      const key = webPageKey(target.目标)
      if (pendingWebPages.delete(key)) {
        seenText().set(key, '1')
        saveSeen()
        opened()
      }
    }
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
  // 在员工对话里记「你打开了哪一版」。同一份同一版只记一笔（C8）：同一版反复打开不重复，改过内容再记新的，
  // 换回看过的旧版也不再记一次。按文件+指纹存，不只留最后一次。
  const rememberOpened = (who: unknown, file: string, 指纹: unknown, 改于: unknown): boolean => {
    if (typeof who !== 'string' || typeof 指纹 !== 'string' || !/^[0-9a-f]{8}$/.test(指纹)) return false
    const when = typeof 改于 === 'string' ? new Date(改于) : undefined
    const stamp = when && !Number.isNaN(when.getTime()) ? `，文件改于 ${when.toLocaleString('zh-CN', { hour12: false })}` : ''
    const text = `你打开了 ${file.replace(os.homedir(), '~')}（这一版指纹 ${指纹}${stamp}）`
    try {
      conversationDirOf(place, who)
      const legacy = `${who}\0${file}`
      const key = `${legacy}\0${指纹}`
      if (seenText().has(key)) return false // 同一份同一版（内容一样、只是改了时间也算）不重复，重启后也认
      if (seenText().get(legacy) === 指纹) {
        // 旧版按「员工＋文件」只存最后一次指纹：升级后第一次重开这一版，认出来补上新键，不再记一笔
        seenText().set(key, 指纹)
        saveSeen()
        return false
      }
      relay.note(who, text)
      seenText().set(key, 指纹)
      saveSeen()
      return true
    } catch {
      // 员工这会儿用不了（设置要过目）：只是不记，下次再看到再补
      return false
    }
  }
  const logOpen = (o: object) => {
    if (TEST && process.env.CREWDECK_OPEN_LOG) fs.appendFileSync(process.env.CREWDECK_OPEN_LOG, JSON.stringify(maskFields(o)) + '\n')
  }
  handle('crewdeck:note-opened', (who, file, 指纹, 改于) => {
    if (typeof file !== 'string') return
    if (rememberOpened(who, file, 指纹, 改于)) logOpen({ 种类: '卡', 目标: file, 指纹 })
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
  // 同一张验收页可以从另一段对话打开。跨员工查旧键和带指纹的新键，
  // 只对看过的文件核对内容，避免每次进度推送都重读大网页。
  const webPageKey = (url: string) => '验收网址:' + crypto.createHash('sha256').update(url).digest('hex')
  const pendingWebPages = new Set<string>()
  const pageVersions = new Map<string, { changed: bigint; fingerprint: string }>()
  const pageOpened = (page: string): boolean => {
    if (/^https?:\/\//i.test(page)) {
      const key = webPageKey(page)
      if (seenText().has(key)) return true
      pendingWebPages.add(key)
      return false
    }
    const file = path.resolve(page)
    const versions = new Set<string>()
    for (const [key, fingerprint] of seenText()) {
      if (key.split('\0')[1] === file) versions.add(fingerprint)
    }
    if (!versions.size) return false
    try {
      const changed = fs.lstatSync(file, { bigint: true }).ctimeNs
      let version = pageVersions.get(file)
      if (version?.changed !== changed) {
        if (!isViewable(file)) return false
        const fingerprint = versionOf(file)?.指纹
        if (!fingerprint) return false
        version = { changed, fingerprint }
        pageVersions.set(file, version)
      }
      return versions.has(version.fingerprint)
    } catch {
      return false
    }
  }
  const saveSeen = () => {
    try {
      fs.mkdirSync(path.dirname(seenFile), { recursive: true })
      fs.writeFileSync(seenFile, JSON.stringify(Object.fromEntries(seenText())))
    } catch {
      // 存不下就只在这次运行里认
    }
  }

  const sidebar = new SidebarState(place, pageOpened)
  handle('crewdeck:sidebar', (id) => sidebar.read(String(id), relay))

  if (TEST) app.setActivationPolicy('accessory')

  app.whenReady().then(() => {
    void updater.start()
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
      // 问 Claude Code 能选哪些模型（起一个不发话的它，几秒）：放后台
      setTimeout(() => void claudeModels.refresh().catch(() => undefined), 0)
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
        const targets: Array<{ employee: string; dir: string; brain: BrainId }> = []
        for (const rec of listEmployees(place)) {
          if (!rec.config || rec.problems.length) continue
          targets.push({ employee: rec.id, dir: rec.dir, brain: relay.effective(rec).脑 })
          for (const clone of listClones(place, rec.id, rec.dir)) {
            try {
              const cr = conversationRecord(place, clone.id)
              if (cr.config && !cr.problems.length) targets.push({ employee: clone.id, dir: clone.dir, brain: relay.effective(cr).脑 })
            } catch {
              // 分身文件夹已换：跳过
            }
          }
        }
        tasks.recover(targets)
        if (!TEST) {
          checkStuckTasks()
          stuckReminderTimer = setInterval(checkStuckTasks, 60_000)
          powerMonitor.on('resume', checkStuckTasks)
        }
      }
      routines.start()
      void routines.tick() // 打开时先看一遍：关着的时候错过的补跑一次
      // 之后每 30 秒看一遍；睡眠醒来马上看一遍。测试模式不自己转（用 __crewdeckTickRoutines 手动看）
      if (!TEST || process.env.CREWDECK_ROUTINE_TICK_MS) setInterval(() => void routines.tick(), Number(process.env.CREWDECK_ROUTINE_TICK_MS) || 30000)
      powerMonitor.on('resume', () => void routines.tick(true))
      // 草稿检查：打开时先看一遍，之后每 10 秒看一眼；睡眠醒来马上看。测试模式手动触发（__crewdeckCheckDrafts）
      void draftWatch.check()
      if (!TEST || process.env.CREWDECK_DRAFT_TICK_MS) setInterval(() => void draftWatch.check(), Number(process.env.CREWDECK_DRAFT_TICK_MS) || 10000)
      powerMonitor.on('resume', () => void draftWatch.check())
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
    // 没有程序坞的系统：托盘图标是关窗口后找回窗口、真正退出的唯一入口
    if (!TEST && process.platform !== 'darwin') createTray({ show: showWindow, quit: () => app.quit() })
    // 关窗口只是藏起来（员工接着干）；真退出（⌘Q、关机）时才关
    // 窗口到前面、到后面：主进程自己知道你在不在看
    for (const ev of ['focus', 'blur', 'show', 'hide', 'minimize', 'restore'] as const) mainWindow.on(ev as 'focus', () => tellViewing())
    mainWindow.on('focus', checkBrainVersions)
    mainWindow.on('close', (ev) => {
      if (quitting) return
      ev.preventDefault()
      // 主窗口收起来时设置窗口一起关：不留一个回不到主窗口的窗口
      if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.close()
      relay.dismissKeyCards()
      mainWindow?.hide()
      windowHidden = true
      tellViewing()
    })
    mainWindow.on('closed', () => {
      if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.close()
    })
    mainWindow.webContents.once('did-finish-load', () => {
      if (TEST) console.log('CREWDECK_READY')
    })
    void mainWindow.loadURL(`${ORIGIN}/index.html`)
  })

  // 窗口都关了也不退出（照 macOS 的习惯，⌘Q 才退出）
  app.on('window-all-closed', () => undefined)
}
