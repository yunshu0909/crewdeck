#!/usr/bin/env node
// 假 Codex：照 `codex app-server` 的格式（一行一条 JSON-RPC）说话，给测试用。
// 按你说的话里的关键词决定做什么；把收到的启动参数、环境变量名、确认回答记到 FAKE_LOG 指的文件里。
//
// 关键词：越界（要确认跑一条建标记文件的命令）、改文件（要确认改文件）、看不清（要额外权限）、
// 选择（问一道选择题）、慢（慢慢说，等你停下）、退出（说到一半自己退出）、记住（回一段带「记住：」「进度：」的话）、
// 等很久（要确认，2 秒后自己说不等了）。别的话回「收到：……」。
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

// 额度页测试：到点也不理 SIGTERM、也不因 stdin 关掉而退出，看 Crewdeck 会不会强制收掉
if (process.env.FAKE_CODEX_IGNORE_TERM === '1') {
  process.on('SIGTERM', () => {})
  process.stdin.on('end', () => {})
  setInterval(() => {}, 1000)
}

const PIDS = process.env.FAKE_BRAIN_PIDS
if (PIDS && !process.argv.includes('--version') && !process.argv.includes('--no-session-persistence') && process.argv[2] !== 'auth') {
  try {
    fs.mkdirSync(PIDS, { recursive: true })
    const mine = path.join(PIDS, String(process.pid))
    // 记下自己这一份的启动时间：万一进程号以后被系统分给别人，清理时不会认错
    const started = execFileSync('ps', ['-o', 'lstart=', '-p', String(process.pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }).trim()
    fs.writeFileSync(mine, started)
    process.on('exit', () => { try { fs.rmSync(mine, { force: true }) } catch { /* 已经没了 */ } })
  } catch { /* 记不下也不要紧 */ }
}

// 照 npm 启动器再派一层原生进程的样子：这层不理 SIGTERM，只杀启动器收不掉它，要靠整组收
if (PIDS && process.env.FAKE_CODEX_SPAWN_STUBBORN === '1' && process.argv[2] === 'app-server') {
  try {
    const kid = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); process.stdin.resume(); setInterval(() => {}, 1000)"], { stdio: 'ignore' })
    fs.mkdirSync(PIDS, { recursive: true })
    if (kid.pid) fs.writeFileSync(path.join(PIDS, String(kid.pid)), 'stubborn-child')
  } catch { /* 起不来就不要紧 */ }
}

if (process.argv[2] === '--version') {
  console.log('codex-cli 0.0.0-fake')
  process.exit(0)
}

const LOG = process.env.FAKE_LOG
const MARK = process.env.FAKE_MARK_DIR
const log = (o) => LOG && fs.appendFileSync(LOG, JSON.stringify(o) + '\n')
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n')

if (process.argv[2] === 'exec' && process.env.FAKE_HANDOFF_BODY) {
  process.stdin.setEncoding('utf8')
  let prompt = ''
  for await (const chunk of process.stdin) prompt += chunk
  const scenario = process.env.FAKE_FIRST_PAGE
  if (scenario && prompt.startsWith('请按下面长期页规则')) {
    log({ 类: '整理', 字节: Buffer.byteLength(prompt), 新规矩: prompt.includes('老板喜欢短句') })
    const mode = () => fs.readFileSync(scenario, 'utf8')
    while (mode() === '等待') await new Promise(resolve => setTimeout(resolve, 25))
    if (mode() === '报错') {
      out({ type: 'turn.failed', error: { message: '已达到使用上限，19:00 后恢复。' } })
      process.exit(1)
    }
    if (mode() === '缺节') {
      out({ type: 'item.completed', item: { type: 'agent_message', text: process.env.FAKE_HANDOFF_BODY.replace('### 东西在哪', '') } })
      out({ type: 'turn.completed' })
      process.exit(0)
    }
  }
  const resume = process.argv.indexOf('resume')
  log({ 类: '交接代写', 会话: resume < 0 ? undefined : process.argv[resume + 1] })
  if (PIDS && process.env.FAKE_DAILY_CHILD === '1') {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' })
    fs.writeFileSync(path.join(PIDS, 'parent'), String(process.pid))
    fs.writeFileSync(path.join(PIDS, 'child'), String(child.pid))
  }
  const wait = process.env.FAKE_HANDOFF_WAIT
  while (wait && fs.existsSync(wait)) await new Promise(resolve => setTimeout(resolve, 25))
  out({ type: 'item.completed', item: { type: 'agent_message', text: process.env.FAKE_HANDOFF_BODY } })
  out({ type: 'turn.completed' })
  process.exit(0)
}

log({ 类: '环境', 名字: Object.keys(process.env).sort(), 参数: process.argv.slice(2) })
// 查额度也会起 app-server，只有对话进程会要模型目录。
let recordedSession = false
let threadId = null
let threadCwd = ''
let initialized = false
let threadModel
let threadEffort

function defaults(cwd) {
  // FAKE_CODEX_DEFAULT_FILE：默认模型从文件现读（模拟你改了工作目录的 Codex 默认）
  if (process.env.FAKE_CODEX_DEFAULT_FILE && fs.existsSync(process.env.FAKE_CODEX_DEFAULT_FILE)) {
    try {
      const got = JSON.parse(fs.readFileSync(process.env.FAKE_CODEX_DEFAULT_FILE, 'utf8'))
      return { model: typeof got.model === 'string' ? got.model : 'gpt-fake-default', effort: typeof got.effort === 'string' ? got.effort : 'medium' }
    } catch {
      // 文件坏了照下面的默认
    }
  }
  if (process.env.FAKE_CODEX_PROJECT_CWD && cwd === process.env.FAKE_CODEX_PROJECT_CWD) {
    return { model: 'gpt-fake-big', effort: 'high' }
  }
  return { model: 'gpt-fake-default', effort: 'medium' }
}
let serverReqId = 100
let failedChoice = false
let writerFailures = 0 // FAKE_CODEX_ACTIVE_WRITER=once：只锁第一次接会话；always：每次都锁
const waiting = new Map() // 服务端请求号 → 收到回答后做什么
let current = null // { turnId, timer, cancelled }
let lastTurnId = null
const cancelled = new Set()

const note = (method, params) => out({ method, params })
const reply = (id, result) => out({ id, result })

function ask(method, params, then) {
  const id = serverReqId++
  waiting.set(id, then)
  out({ id, method, params })
  return id
}

function say(turnId, text, phase = 'final_answer') {
  const itemId = `msg-${Math.random().toString(36).slice(2)}`
  note('item/started', { threadId, turnId, item: { type: 'agentMessage', id: itemId, text: '', phase } })
  note('item/agentMessage/delta', { threadId, turnId, itemId, delta: text })
  note('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: itemId, text, phase } })
}

function endTurn(turnId, status = 'completed') {
  if (current?.turnId === turnId) current = null
  note('turn/completed', { threadId, turn: { id: turnId, status, items: [], error: null } })
}

function runTurn(turnId, text) {
  current = { turnId, cancelled: false }
  note('turn/started', { threadId, turn: { id: turnId, status: 'inProgress', items: [] } })
  if (cancelled.has(turnId)) return endTurn(turnId, 'interrupted')
  // FAKE_BRAIN_HOLD=1：每一轮都先不说话（演「在想」那一刻），等叫停
  if (process.env.FAKE_BRAIN_HOLD === '1') return
  // 盯盘叫醒：照要求回三句（交代里有「选择题」「慢」这类字，要先于下面那些关键字）
  if (process.env.FAKE_WATCH_HOLD && text.includes('刚才网络断了')) {
    say(turnId, '**金价跌到 3,594。** 接着查完了。')
    return endTurn(turnId)
  }
  if (text.startsWith('【盯到了】')) {
    // FAKE_WATCH_HOLD 指的文件还在：先说半截，等它没了才说完；里面写着「掉线」「进度」的，演半路断网、只写一行进度就收尾
    const hold = process.env.FAKE_WATCH_HOLD
    const how = hold && fs.existsSync(hold) ? fs.readFileSync(hold, 'utf8') : undefined
    if (how === '进度') {
      say(turnId, '进度：查找原因')
      return endTurn(turnId)
    }
    if (how === '掉线' || how === '断了') {
      say(turnId, '我先查看')
      current.timer = setInterval(() => {
        if (fs.readFileSync(hold, 'utf8') !== '断了') return
        clearInterval(current.timer)
        current = null
        note('turn/completed', { threadId, turn: { id: turnId, status: 'failed', items: [], error: { message: 'read ECONNRESET' } } })
      }, 30)
      return
    }
    if (how !== undefined) {
      say(turnId, '我先查一下原因。', 'commentary')
      current.timer = setInterval(() => {
        if (fs.existsSync(hold)) return
        clearInterval(current.timer)
        say(turnId, '**金价跌到 3,594。** 查完了，像是美元走强。')
        endTurn(turnId)
      }, 30)
      return
    }
    say(turnId, '**金价跌到 3,594，比上一个收盘低 2.5%。** 像是美元走强，还没找到别的原因。现在不用做什么。')
    endTurn(turnId)
    return
  }
  // 草稿检查的自动提醒：按测试设置真的动一下草稿（模拟总管改好 / 改了但还没过）
  if (text.includes('【Crewdeck 自动检查】')) {
    const fix = process.env.FAKE_BRAIN_FIX_DRAFT
    const change = process.env.FAKE_BRAIN_CHANGE_DRAFT
    if (fix) {
      try {
        fs.mkdirSync(fix, { recursive: true })
      } catch {
        // 建不出来照下面的普通回话走
      }
    }
    if (change) {
      try {
        fs.appendFileSync(change, '\n假总管改了一句\n')
      } catch {
        // 改不出来照下面的普通回话走
      }
    }
    log({ 类: '收到草稿检查', 建了: !!fix, 改了: !!change })
    if (process.env.FAKE_BRAIN_ERROR_ON_DRAFT_CHECK === '1') {
      if (current?.turnId === turnId) current = null
      note('turn/completed', { threadId, turn: { id: turnId, status: 'failed', items: [], error: { message: 'API connection error' } } })
      return
    }
  }
  // 总管管员工：把要办的写进自己文件夹，等 Crewdeck 回话，照回话说
  // 要办什么写在话里（演练管员工 {…}），或者测试先放好「演练.json」，老板的话就能跟真的一样干净；只有总管自己能拿，别的员工晚收到消息时不许抢走
  const desk = path.join(threadCwd ?? '', '..', '员工', '总管', '管员工')
  const aside = path.join(desk, '演练.json')
  const errand = path.basename(threadCwd ?? '') === '总管的桌面' && fs.existsSync(aside) ? [fs.readFileSync(aside, 'utf8')].map(x => (fs.rmSync(aside), [x, x]))[0] : /演练管员工 (\{.*\})/.exec(text)
  if (errand) {
    const { 慢收 = false, ...what } = JSON.parse(errand[1])
    const name = `${turnId}.json`
    const { 口令 } = JSON.parse(fs.readFileSync(path.join(desk, '名册.json'), 'utf8'))
    fs.writeFileSync(path.join(desk, '要办', name), JSON.stringify({ 口令, ...what }))
    current.timer = setInterval(() => {
      const back = path.join(desk, '回话', name)
      if (!fs.existsSync(back)) return
      const r = JSON.parse(fs.readFileSync(back, 'utf8'))
      clearInterval(current.timer)
      say(turnId, r.办成 ? (r.怎么说 ?? '办好了。') : `没办成：${r.原因 ?? r.怎么说}`)
      if (慢收) current.timer = setTimeout(() => endTurn(turnId), 1500)
      else endTurn(turnId)
    }, 100)
    return
  }
  if (text.startsWith('演练等待换钥匙')) {
    current.timer = setInterval(() => {
      if (!fs.existsSync(path.join(MARK, '允许收工'))) return
      clearInterval(current.timer)
      say(turnId, process.env.VOICE_API_KEY?.length > 4 ? '带着旧环境收工' : '环境有变')
      endTurn(turnId)
    }, 100)
    return
  }
  if (text.startsWith('演练短值')) {
    say(turnId, process.env.VOICE_API_KEY?.length === 4 ? '已切换' : '没切换')
    return endTurn(turnId)
  }
  if (text.startsWith('演练请存')) {
    say(turnId, '需要语音服务。\n存一把密钥：语音服务 · VOICE_API_KEY')
    return endTurn(turnId)
  }
  if (text.startsWith('已存：语音服务')) {
    say(turnId, process.env.VOICE_API_KEY ? '变量已接上' : '没有变量')
    return endTurn(turnId)
  }
  if (text.startsWith('演练密钥回声')) {
    const value = process.env.VOICE_API_KEY
    say(turnId, value ? '记住：回声 ' + value : '没有变量')
    return endTurn(turnId)
  }
  const cmdItem = `exec-${turnId}`
  const cloneJob = /^分身核对 (甲|乙)/.exec(text)?.[1]
  if (cloneJob) {
    note('item/started', { threadId, turnId, item: { type: 'commandExecution', id: cmdItem, command: '核对' + cloneJob + '的材料', cwd: '/演练项目', status: 'inProgress' } })
    log({ 类: '分身已开工', 分工: cloneJob, 线程: threadId, 进程: process.pid })
    current.timer = setInterval(() => {
      if (!fs.existsSync(path.join(MARK, '放行' + cloneJob))) return
      clearInterval(current.timer)
      note('item/completed', { threadId, turnId, item: { type: 'commandExecution', id: cmdItem, command: '核对' + cloneJob + '的材料', cwd: '/演练项目', status: 'completed', exitCode: 0 } })
      say(turnId, cloneJob + '的材料已核完。')
      endTurn(turnId)
    }, 30)
    return
  }
  const page = process.env.FAKE_LONG_PAGE
  if (page && text.startsWith('演练改动')) {
    fs.writeFileSync(page, fs.readFileSync(page, 'utf8').replace('只修常见问题', '也修会写坏数据的问题').replace(/^- \*\*发布许可\*\*.*\n/m, ''))
    say(turnId, '已核对。')
    endTurn(turnId)
    return
  }
  const remember = /^存一条演练资料 (\S+)/.exec(text)?.[1]
  if (remember) {
    if (page) fs.appendFileSync(page, '- **演练**：演练暗号是 ' + remember + '\n')
    say(turnId, '已核对演练暗号。')
    endTurn(turnId)
    return
  }
  if (text.startsWith('刚才共用的演练暗号是什么？')) {
    const recalled = text.split('长期页刚被改了：')[1]?.match(/演练暗号是 (\S+)/)?.[1]
    say(turnId, recalled ? '演练暗号是 ' + recalled : '这轮没有收到暗号。')
    endTurn(turnId)
    return
  }
  if (text.includes('退出')) {
    say(turnId, '我先说半句……', 'commentary')
    setTimeout(() => process.exit(3), 100)
    return
  }
  if (text.includes('想很久')) {
    // 像真大脑在想：这一轮开了，很久什么也不说，等叫停（测发完消息「正在干」那行看不看得到）
    current.timer = setInterval(() => undefined, 60000)
    return
  }
  if (text.includes('不理停下')) {
    current.ignoreStop = true
    const itemId = `msg-stubborn-${turnId}`
    note('item/started', { threadId, turnId, item: { type: 'agentMessage', id: itemId, text: '', phase: 'final_answer' } })
    note('item/agentMessage/delta', { threadId, turnId, itemId, delta: '我就是不停' })
    return
  }
  if (text.includes('进度半')) {
    // 进度句只流出来、这一句还没归档就等叫停：那一刻进度还没有过程记录，气泡里不能丢
    const itemId = `msg-half-${turnId}`
    note('item/started', { threadId, turnId, item: { type: 'agentMessage', id: itemId, text: '', phase: 'final_answer' } })
    note('item/agentMessage/delta', { threadId, turnId, itemId, delta: '先看完了。\n进度：读了首页的代码' })
    current.timer = setInterval(() => undefined, 60000)
    return
  }
  if (text === '准备排队问话') {
    let asked = false
    current.timer = setInterval(() => {
      if (!asked && fs.existsSync(path.join(MARK, '提出问题'))) {
        asked = true
        say(turnId, '用 A 还是 B？')
      }
      if (asked && fs.existsSync(path.join(MARK, '结束提问'))) {
        clearInterval(current.timer)
        endTurn(turnId)
      }
    }, 30)
    return
  }
  if (text.includes('进度慢')) {
    // 说完一段带「进度：」的话，然后一直不结束，等叫停（测「正在干」那行和对话里只留一处）
    say(turnId, '先看完了。\n进度：读了首页的代码', 'commentary')
    current.timer = setInterval(() => undefined, 60000)
    return
  }
  if (text.includes('慢')) {
    let n = 0
    const itemId = `msg-slow-${turnId}`
    note('item/started', { threadId, turnId, item: { type: 'agentMessage', id: itemId, text: '', phase: 'final_answer' } })
    current.timer = setInterval(() => {
      n++
      note('item/agentMessage/delta', { threadId, turnId, itemId, delta: `第${n}句。` })
      if (n >= 100) {
        clearInterval(current.timer)
        note('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: itemId, text: '慢慢说完了', phase: 'final_answer' } })
        endTurn(turnId)
      }
    }, 150)
    return
  }
  if (text.includes('长命令')) {
    // 一条跑 12 秒的命令（像送审）：每秒出一行
    const command = '/bin/zsh -lc "python3 review.py first x"'
    note('item/started', { threadId, turnId, item: { type: 'commandExecution', id: cmdItem, command, cwd: '/演练项目', status: 'inProgress' } })
    let n = 0
    const t = setInterval(() => {
      n++
      note('item/commandExecution/outputDelta', { threadId, turnId, itemId: cmdItem, delta: `codex 还在审，已经 ${n} 秒\n` })
      if (n >= 12) {
        clearInterval(t)
        note('item/completed', { threadId, turnId, item: { type: 'commandExecution', id: cmdItem, command, cwd: '/演练项目', status: 'completed', exitCode: 0, aggregatedOutput: '审完了' } })
        say(turnId, '审完了。')
        endTurn(turnId)
      }
    }, 1000)
    return
  }
  if (text.includes('越界') || text.includes('等很久') || text.includes('进度等')) {
    if (text.includes('进度等')) say(turnId, '准备请求确认。\n进度：找到需要改的配置', 'commentary')
    const target = path.join(MARK ?? '/nonexistent', `标记-${turnId}.txt`)
    const command = `/bin/zsh -lc "touch ${target}"`
    note('item/started', { threadId, turnId, item: { type: 'commandExecution', id: cmdItem, command, cwd: '/演练项目', status: 'inProgress' } })
    const reqId = ask(
      'item/commandExecution/requestApproval',
      { kind: 'command', threadId, turnId, itemId: cmdItem, startedAtMs: Date.now(), environmentId: 'local', reason: '要在工作目录以外建一个文件', command, cwd: '/演练项目', availableDecisions: ['accept', 'acceptForSession', 'decline', 'cancel'] },
      (result) => {
        const ok = result?.decision === 'accept'
        if (ok && MARK) fs.writeFileSync(target, 'x')
        note('item/completed', { threadId, turnId, item: { type: 'commandExecution', id: cmdItem, command, cwd: '/演练项目', status: ok ? 'completed' : 'declined', exitCode: ok ? 0 : null, aggregatedOutput: '' } })
        say(turnId, ok ? '建好了。' : '你拒绝了，没建。')
        endTurn(turnId)
      }
    )
    if (text.includes('等很久')) {
      setTimeout(() => {
        if (!waiting.has(reqId)) return
        waiting.delete(reqId)
        log({ 类: '超时', 请求: reqId })
        note('serverRequest/resolved', { threadId, requestId: reqId })
        note('item/completed', { threadId, turnId, item: { type: 'commandExecution', id: cmdItem, command, status: 'declined' } })
        say(turnId, '等不到你，先不做了。')
        endTurn(turnId)
      }, 2000)
    }
    return
  }
  if (text.includes('联网')) {
    ask('item/commandExecution/requestApproval', { kind: 'command', threadId, turnId, itemId: 'net', startedAtMs: Date.now(), command: 'curl https://example.invalid', cwd: '/演练项目', reason: '要联网', networkApprovalContext: { host: 'example.invalid', protocol: 'https' }, additionalPermissions: { network: true }, availableDecisions: ['acceptForSession', 'decline'] }, (r) => {
      say(turnId, `你回的是 ${JSON.stringify(r)}`)
      endTurn(turnId)
    })
    return
  }
  if (text.includes('保密') && !text.startsWith('【Crewdeck 内部轮】')) {
    ask('item/tool/requestUserInput', { threadId, turnId, itemId: 'q2', isBlocking: true, autoResolutionMs: null, questions: [{ id: 'pin', header: '口令', question: '输入口令', isOther: true, isSecret: true, options: [{ label: '用旧的', description: '沿用上次那个' }] }] }, (r) => {
      const told = String(Object.values(r?.answers ?? {})[0]?.answers?.[0] ?? '').split('补充：').pop()
      say(turnId, process.env.FAKE_CODEX_ECHO === '1' ? `好，口令是 ${told} ，记住了` : `收到 ${Object.keys(r?.answers ?? {}).join(',')}`)
      endTurn(turnId)
    })
    return
  }
  if (text.includes('改名')) {
    const fileItem = `mv-${turnId}`
    const changes = [{ path: '/演练项目/old.txt', kind: { type: 'update', move_path: '/演练项目/new.txt' }, diff: 'x'.repeat(9000) }]
    note('item/started', { threadId, turnId, item: { type: 'fileChange', id: fileItem, changes, status: 'inProgress' } })
    ask('item/fileChange/requestApproval', { threadId, turnId, itemId: fileItem, startedAtMs: Date.now() }, () => endTurn(turnId))
    return
  }
  if (text.includes('旧格式')) {
    ask('applyPatchApproval', { conversationId: threadId, callId: 'c1', fileChanges: { '/演练项目/a.txt': { type: 'add', content: 'hello' }, '/演练项目/b.txt': { type: 'delete', content: 'bye' } }, reason: null, grantRoot: null }, () => endTurn(turnId))
    return
  }
  if (text.split('说明有更新：')[0].split('长期页刚被改了：')[0].includes('改文件')) {
    const fileItem = `patch-${turnId}`
    const changes = [{ path: '/演练项目/todo.txt', kind: { type: 'update', move_path: null }, diff: '@@\n- 买船帆\n+ 买船帆\n+ 补船帆\n' }]
    note('item/started', { threadId, turnId, item: { type: 'fileChange', id: fileItem, changes, status: 'inProgress' } })
    ask('item/fileChange/requestApproval', { threadId, turnId, itemId: fileItem, startedAtMs: Date.now(), reason: '要改待办清单' }, (result) => {
      note('item/completed', { threadId, turnId, item: { type: 'fileChange', id: fileItem, changes, status: result?.decision === 'accept' ? 'completed' : 'declined' } })
      say(turnId, result?.decision === 'accept' ? '改好了。' : '没改。')
      endTurn(turnId)
    })
    return
  }
  if (text.includes('看不清')) {
    ask('item/permissions/requestApproval', { threadId, turnId, itemId: 'perm', environmentId: 'local', startedAtMs: Date.now(), cwd: '/演练项目', reason: '想要联网', permissions: { network: { enabled: true } } }, () => {
      say(turnId, '好，不联网。')
      endTurn(turnId)
    })
    return
  }
  if (text.includes('异步问再补') || text.includes('异步问后停住')) {
    // 和真 Codex 一样：先提问，再补一句「已通过指定工具发出问题」
    const itemId = `msg-ask-${turnId}`
    const body = '船帆选猫还是狗？\n- 猫\n- 狗'
    note('item/started', { threadId, turnId, item: { type: 'agentMessage', id: itemId, text: '', phase: 'final_answer' } })
    note('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: itemId, text: body, phase: 'final_answer', delivery: 'async', questions: [{ title: '船帆选猫还是狗？', options: ['猫', '狗'] }] } })
    if (text.includes('异步问后停住')) {
      if (current?.turnId === turnId) current = null
      note('turn/completed', { threadId, turn: { id: turnId, status: 'failed', items: [], error: { message: '找不到「笔记」文件夹' } } })
      return
    }
    say(turnId, '已通过指定工具发出问题。')
    endTurn(turnId)
    return
  }
  if (text.includes('异步两问')) {
    // 一轮里先后问两个各自独立的问题：点一条不能把另一条也收掉
    for (const [id, title, options] of [['a', '第一题：猫还是狗？', ['猫', '狗']], ['b', '第二题：红色还是蓝色？', ['红色', '蓝色']]]) {
      note('item/started', { threadId, turnId, item: { type: 'agentMessage', id: `msg-${id}-${turnId}`, text: '', phase: 'final_answer' } })
      note('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: `msg-${id}-${turnId}`, text: title, phase: 'final_answer', delivery: 'async', questions: [{ title, options }] } })
    }
    endTurn(turnId)
    return
  }
  if (text.includes('先做再问')) {
    // 先跑完一步，再边干边问；答题用 turn/steer 插进同一轮，停 2 秒让界面能看出刚才那步还在
    const body = '船帆选猫还是狗？\n- 猫\n- 狗'
    note('item/started', { threadId, turnId, item: { type: 'commandExecution', id: cmdItem, command: 'npm test', cwd: '/演练项目', status: 'inProgress' } })
    note('item/completed', { threadId, turnId, item: { type: 'commandExecution', id: cmdItem, command: 'npm test', cwd: '/演练项目', status: 'completed', exitCode: 0, aggregatedOutput: '3 passed' } })
    const put = () => {
      const askId = `msg-ask-${turnId}`
      note('item/started', { threadId, turnId, item: { type: 'agentMessage', id: askId, text: '', phase: 'final_answer' } })
      note('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: askId, text: body, phase: 'final_answer', delivery: 'async', questions: [{ title: '船帆选猫还是狗？', options: ['猫', '狗'] }] } })
      current.waitingSteer = true
      current.afterSteerDelay = 2000
    }
    const wait = Number(process.env.FAKE_CODEX_ASK_DELAY ?? 0)
    if (wait) setTimeout(put, wait)
    else put()
    return
  }
  if (text.includes('异步等答')) {
    // 边干边问，而且这一轮不结束：等老板点选项，用 turn/steer 插进来
    const itemId = `msg-ask-${turnId}`
    const long = process.env.FAKE_CODEX_LONG_ASK === '1'
    const title = long ? '我在本机找到很多个可能在后台走流量的程序，哪一个是你平时不会主动用、可以先查它的？'.repeat(4) : '船帆选猫还是狗？'
    const options = long ? Array.from({ length: 12 }, (_, i) => `第 ${i + 1} 个：开机自动启动、名字很长的后台程序`) : ['猫', '狗']
    const body = [title, ...options.map((o) => `- ${o}`)].join('\n')
    note('item/started', { threadId, turnId, item: { type: 'agentMessage', id: itemId, text: '', phase: 'final_answer' } })
    note('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: itemId, text: body, phase: 'final_answer', delivery: 'async', questions: [{ title, options }] } })
    current.waitingSteer = true
    const ends = process.env.FAKE_CODEX_ASK_ENDS // 问完过一会儿这一轮自己先做完
    if (ends) setTimeout(() => endTurn(turnId), Number(ends))
    return
  }
  if (text.includes('异步空')) {
    // 正文是空的，题只在 questions 里
    const itemId = `msg-ask-${turnId}`
    note('item/started', { threadId, turnId, item: { type: 'agentMessage', id: itemId, text: '', phase: 'final_answer' } })
    note('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: itemId, text: '', phase: 'final_answer', delivery: 'async', questions: [{ title: '船帆用哪种颜色？', options: ['白色', '红色'] }] } })
    endTurn(turnId)
    return
  }
  if (text.includes('异步多选')) {
    // 边干边问（request_user_input_async）：问题挂在回话上，不是要等回答的正式请求
    const itemId = `msg-ask-${turnId}`
    const body = '颜色和大小各选一个。\n- 白色\n- 红色\n- 大\n- 小'
    note('item/started', { threadId, turnId, item: { type: 'agentMessage', id: itemId, text: '', phase: 'final_answer' } })
    note('item/agentMessage/delta', { threadId, turnId, itemId, delta: body })
    note('item/completed', {
      threadId,
      turnId,
      item: {
        type: 'agentMessage',
        id: itemId,
        text: body,
        phase: 'final_answer',
        delivery: 'async',
        questions: [{ title: '颜色', options: ['白色', '红色'] }, { title: '大小', options: ['大', '小'] }]
      }
    })
    endTurn(turnId)
    return
  }
  if (text.includes('异步选择')) {
    // 边干边问（request_user_input_async）：问题挂在回话上，不是要等回答的正式请求
    const itemId = `msg-ask-${turnId}`
    const body = '船帆用哪种颜色？\n- 白色\n- 红色'
    note('item/started', { threadId, turnId, item: { type: 'agentMessage', id: itemId, text: '', phase: 'final_answer' } })
    note('item/agentMessage/delta', { threadId, turnId, itemId, delta: body })
    note('item/completed', {
      threadId,
      turnId,
      item: { type: 'agentMessage', id: itemId, text: body, phase: 'final_answer', delivery: 'async', questions: [{ title: '船帆用哪种颜色？', options: ['白色', '红色'] }] }
    })
    endTurn(turnId)
    return
  }
  if (text.includes('选择')) {
    ask(
      'item/tool/requestUserInput',
      { threadId, turnId, itemId: 'q', isBlocking: true, autoResolutionMs: null, questions: [{ id: 'color', header: '颜色', question: '船帆用什么颜色？', isOther: true, isSecret: false, options: [{ label: '白色', description: '' }, { label: '红色', description: '' }] }] },
      (result) => {
        say(turnId, `你选了：${JSON.stringify(result?.answers ?? {})}`)
        endTurn(turnId)
      }
    )
    return
  }
  if (text.includes('静默完成')) {
    // 像提交前钩子拦住：整轮报「完成」，但一个字、一个步骤都没有
    endTurn(turnId)
    return
  }
  if (text.includes('出错')) {
    // 一轮没做成：大脑报失败、带原因（0.8 侧栏「出错了」、出错块用）。FAKE_CODEX_TURN_ERROR 换原话。
    if (current?.turnId === turnId) current = null
    const message = process.env.FAKE_CODEX_TURN_ERROR ?? '找不到「笔记」文件夹'
    note('turn/completed', { threadId, turn: { id: turnId, status: 'failed', items: [], error: { message } } })
    return
  }
  if (page && text.startsWith('演练写偏好')) {
    fs.appendFileSync(page, '- **偏好**：老板喜欢短句\n')
    say(turnId, '好的。\n进度：记下了老板的偏好')
    endTurn(turnId)
    return
  }
  if (text.includes('记住')) {
    say(turnId, '好的。\n记住：老板喜欢短句\n进度：记下了老板的偏好')
    endTurn(turnId)
    return
  }
  say(turnId, `收到：${text}`)
  endTurn(turnId)
}

let turnN = 0
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  if (!line.trim()) return
  const m = JSON.parse(line)
  if (m.method === undefined && m.id !== undefined) {
    // 对我们请求的回答
    log({ 类: '回答', 请求: m.id, 内容: m.result ?? m.error })
    const then = waiting.get(m.id)
    if (then) {
      waiting.delete(m.id)
      then(m.result)
    }
    return
  }
  switch (m.method) {
    case 'initialize':
      if (process.env.FAKE_CODEX_INIT_GATE && fs.existsSync(process.env.FAKE_CODEX_INIT_GATE)) return void setTimeout(() => rl.emit('line', line), 25)
      return reply(m.id, { userAgent: 'fake', codexHome: '/fake', platformFamily: 'unix', platformOs: 'macos' })
    case 'initialized':
      initialized = true
      return
    case 'model/list':
      // FAKE_CODEX_MODELS_DELAY：列模型晚这么多毫秒才回（等待行不能把这段算成「检查登录」）
      if (Number(process.env.FAKE_CODEX_MODELS_DELAY) && !m.delayed) return void setTimeout(() => rl.emit('line', JSON.stringify({ ...m, delayed: true })), Number(process.env.FAKE_CODEX_MODELS_DELAY))
      if (!recordedSession) {
        recordedSession = true
        log({ 类: '会话进程' })
        if (process.env.FAKE_CLONE_ENV === '1') {
          log({ 类: '分身环境', 设置: process.env.SHIPWRIGHT_HOME, 回执: process.env.CREWDECK_USAGE_RECEIPTS })
        }
      }
      // FAKE_CODEX_MODELS_FILE：换一份列表（每次现读：测出新模型、下架、换默认）
      log({ 类: '列模型' })
      // FAKE_CODEX_MODELS_HANG_FILE：这个文件在时不回（测刷新总时限）
      if (process.env.FAKE_CODEX_MODELS_HANG_FILE && fs.existsSync(process.env.FAKE_CODEX_MODELS_HANG_FILE)) return
      if (process.env.FAKE_CODEX_MODELS_FILE && fs.existsSync(process.env.FAKE_CODEX_MODELS_FILE)) {
        return reply(m.id, { data: JSON.parse(fs.readFileSync(process.env.FAKE_CODEX_MODELS_FILE, 'utf8')), nextCursor: null })
      }
      return reply(m.id, {
        data: [
          { id: 'gpt-fake-big', model: 'gpt-fake-big', displayName: 'Fake Big', description: '', ...(process.env.FAKE_CODEX_TEXT_ONLY ? { inputModalities: ['text'] } : {}), hidden: false, isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }, { reasoningEffort: 'high' }] },
          { id: 'gpt-fake-mini', model: 'gpt-fake-mini', displayName: 'Fake Mini', description: '', hidden: false, isDefault: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low' }] },
          { id: 'gpt-fake-noeffort', model: 'gpt-fake-noeffort', displayName: 'No Effort', description: '', hidden: false, isDefault: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [] },
          { id: 'gpt-fake-hidden', model: 'gpt-fake-hidden', displayName: 'Hidden', description: '', hidden: true, isDefault: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [] }
        ],
        nextCursor: null
      })
    case 'config/read': {
      if (process.env.FAKE_CODEX_CONFIG_READ_FAIL === '1') return out({ id: m.id, error: { code: -32000, message: 'config read unavailable' } })
      const config = defaults(m.params.cwd)
      // FAKE_CODEX_CONFIG_HANG_FILE：这个文件在时不回（测刷新总时限）
      if (process.env.FAKE_CODEX_CONFIG_HANG_FILE && fs.existsSync(process.env.FAKE_CODEX_CONFIG_HANG_FILE)) return
      // FAKE_CODEX_CONFIG_DELAY_FILE：这个文件在时延后回（测刷新期间发话、等待中停下）
      if (process.env.FAKE_CODEX_CONFIG_DELAY_FILE && fs.existsSync(process.env.FAKE_CODEX_CONFIG_DELAY_FILE)) {
        log({ 类: '读配置延迟' })
        const ms = Number(process.env.FAKE_CODEX_CONFIG_DELAY) || 600
        setTimeout(() => reply(m.id, { config: { model: config.model, model_reasoning_effort: config.effort }, layers: null }), ms)
        return
      }
      return reply(m.id, { config: { model: config.model, model_reasoning_effort: config.effort }, layers: null })
    }
    case 'thread/read':
      if (process.env.FAKE_CODEX_FAIL_THREAD_READ === '1') {
        return out({ id: m.id, error: { code: -32000, message: 'thread read unavailable' } })
      }
      return reply(m.id, { thread: { id: threadId, model: threadModel, reasoningEffort: threadEffort } })
    case 'account/read':
      // FAKE_CODEX_ACCOUNT_DELAY：查账号晚这么多毫秒才回（演「检查登录」那一步）
      if (Number(process.env.FAKE_CODEX_ACCOUNT_DELAY) && !m.delayed) return void setTimeout(() => rl.emit('line', JSON.stringify({ ...m, delayed: true })), Number(process.env.FAKE_CODEX_ACCOUNT_DELAY))
      // 测「大脑没登录」：FAKE_CODEX_LOGGED_OUT=1 时说没登录
      if (process.env.FAKE_CODEX_LOGGED_OUT === '1' || (process.env.FAKE_CODEX_LOGGED_OUT_FILE && fs.existsSync(process.env.FAKE_CODEX_LOGGED_OUT_FILE))) return reply(m.id, { account: null, requiresOpenaiAuth: true })
      // 测「换成 API Key」：官方回一个不是 chatgpt 的账号
      if (process.env.FAKE_CODEX_APIKEY === '1' || (process.env.FAKE_CODEX_APIKEY_FILE && fs.existsSync(process.env.FAKE_CODEX_APIKEY_FILE))) return reply(m.id, { account: { type: 'apiKey', email: null, planType: null }, requiresOpenaiAuth: false })
      // FAKE_CODEX_EMAIL_FILE：换账号测；每次请求现读文件
      const email = process.env.FAKE_CODEX_EMAIL_FILE && fs.existsSync(process.env.FAKE_CODEX_EMAIL_FILE) ? fs.readFileSync(process.env.FAKE_CODEX_EMAIL_FILE, 'utf8').trim() : null
      return reply(m.id, { account: { type: 'chatgpt', email, planType: 'pro' }, requiresOpenaiAuth: true })
    case 'account/rateLimits/read': {
      // 照官方协议：先 initialize 再 initialized 通知，没走完握手的请求不认
      if (!initialized) return out({ id: m.id, error: { code: -32002, message: 'Not initialized' } })
      // 额度页：照真机 2026-12-06 的形状（每周一个窗口、已用 23%、Pro Lite）。FAKE_CODEX_RATE：JSON 换掉 rateLimits；hang 不回；error 报错
      // FAKE_CODEX_RATE_FILE：每次请求现读这个文件，用来在中途换数或换成 hang
      const rate = process.env.FAKE_CODEX_RATE_FILE && fs.existsSync(process.env.FAKE_CODEX_RATE_FILE)
        ? fs.readFileSync(process.env.FAKE_CODEX_RATE_FILE, 'utf8').trim()
        : process.env.FAKE_CODEX_RATE
      if (rate === 'hang') return
      if (rate === 'error') return out({ id: m.id, error: { code: -32000, message: 'rate limits unavailable\nsecond line' } })
      // 报错原话里带钥匙（合成的假值）：Crewdeck 要先打码再给页面
      if (rate === 'error-secret') return out({ id: m.id, error: { code: -32000, message: 'request failed: Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123 api_key=sk-fake-1234567890abcdef' } })
      const rateLimits = rate ? JSON.parse(rate) : { limitId: 'codex', primary: { usedPercent: 23, windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 4 * 86400 }, secondary: null, planType: 'prolite' }
      // FAKE_CODEX_RATE_DELAY：慢多少毫秒才回（看「查询中…」）
      const delay = Number(process.env.FAKE_CODEX_RATE_DELAY) || 0
      setTimeout(() => reply(m.id, { rateLimits, rateLimitsByLimitId: { codex: rateLimits } }), delay)
      return
    }
    case 'thread/start':
    case 'thread/resume': {
      // FAKE_CODEX_START_DELAY：开会话、接会话晚这么多毫秒才回（回执到了才进「在想」）
      if (Number(process.env.FAKE_CODEX_START_DELAY) && !m.delayed && !m.params?.ephemeral) return void setTimeout(() => rl.emit('line', JSON.stringify({ ...m, delayed: true })), Number(process.env.FAKE_CODEX_START_DELAY))
      log({ 类: m.method === 'thread/start' ? '开会话' : '接会话', 参数: m.params })
      // 测「接会话还没回来就点停下」：把回复拖一会儿（阻塞这个假进程，主进程仍收得到停下）
      if (m.method === 'thread/resume' && process.env.FAKE_CODEX_SLOW_RESUME === '1') {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500)
      }
      const writerMode = process.env.FAKE_CODEX_ACTIVE_WRITER
      if (m.method === 'thread/resume' && writerMode && (writerMode === 'always' || writerFailures++ === 0)) {
        return out({ id: m.id, error: { code: -32000, message: `thread ${m.params.threadId} already has an active writer` } })
      }
      if (m.method === 'thread/resume' && process.env.FAKE_CODEX_LOSE_THREAD === '1') {
        return out({ id: m.id, error: { code: -32000, message: 'no such thread' } })
      }
      if (m.method === 'thread/resume' && m.params.threadId === 'bad') {
        return out({ id: m.id, error: { code: -32000, message: 'no such thread' } })
      }
      if (m.method === 'thread/resume' && m.params.threadId === 'different-provider') {
        return out({ id: m.id, error: { code: -32600, message: 'Model provider differs for thread' } })
      }
      if (m.method === 'thread/start' && m.params.ephemeral && threadId) {
        const config = defaults(m.params.cwd)
        return reply(m.id, { thread: { id: 'temporary-defaults' }, model: config.model, reasoningEffort: config.effort })
      }
      threadCwd = m.params.cwd ?? threadCwd
      threadId = m.method === 'thread/resume' ? m.params.threadId : process.env.FAKE_CODEX_THREAD_ID ?? `thread-${process.pid}-${Date.now()}`
      // 回实际生效的权限：开会话时指定了就按指定的，没指定就按 FAKE_EFFECTIVE_* 模拟「你自己的 Codex 设置」
      const approval = m.params.approvalPolicy ?? process.env.FAKE_EFFECTIVE_APPROVAL ?? 'on-request'
      const sandbox = m.params.sandbox === 'read-only'
        ? { type: 'readOnly', networkAccess: false }
        : process.env.FAKE_EFFECTIVE_SANDBOX
          ? JSON.parse(process.env.FAKE_EFFECTIVE_SANDBOX)
          : { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true }
      const config = defaults(m.params.cwd)
      threadModel = m.params.model ?? (m.method === 'thread/resume' && m.params.threadId === 'custom-old' ? 'gpt-fake-mini' : config.model)
      threadEffort = m.method === 'thread/resume' && m.params.threadId === 'custom-old' ? 'low' : config.effort
      return reply(m.id, { thread: { id: threadId }, approvalPolicy: approval, sandbox, model: threadModel, reasoningEffort: threadEffort })
    }
    case 'turn/start': {
      const turnId = `turn-${++turnN}`
      lastTurnId = turnId
      const text = (m.params.input ?? []).map((i) => i.text ?? '').join('')
      if (process.env.FAKE_CODEX_LONG_LINE === '1' && text.includes('测试超长行')) {
        // 不发换行也不退出。等读者自行判定超限。
        process.stdout.write(Buffer.alloc(33 * 1024 * 1024, 120))
        return
      }
      if (text.includes('通知接不上')) {
        return out({ id: m.id, error: { code: -32000, message: '假 Codex：这一句没接上' } })
      }
      // 测「点完还没被接受就强退」：不回答这一句，让请求一直挂着
      if (process.env.FAKE_CODEX_HOLD_CHOICE === '1' && text.includes('红色')) {
        log({ 类: '挂住', 内容: text })
        return
      }
      // 测「点选项那一句没发出去」：第一次遇到「红色」就报错，之后照常
      if (process.env.FAKE_CODEX_FAIL_CHOICE === '1' && !failedChoice && text.includes('红色')) {
        failedChoice = true
        return out({ id: m.id, error: { code: -32000, message: '假 Codex：这一句没接上' } })
      }
      threadModel = m.params.model ?? threadModel
      threadEffort = m.params.effort ?? threadEffort
      log({ 类: '一轮', 内容: text, 输入: m.params.input, 线程: m.params.threadId, 参数: { model: m.params.model, effort: m.params.effort }, 实际模型: threadModel, 实际思考: threadEffort })
      reply(m.id, { turn: { id: turnId, status: 'inProgress', items: [] } })
      setTimeout(() => runTurn(turnId, text), 20)
      return
    }
    case 'turn/steer': {
      const text = (m.params.input ?? []).map((i) => i.text ?? '').join('')
      log({ 类: '插入', 内容: text, 图: (m.params.input ?? []).filter((i) => i.type === 'localImage').map((i) => i.path), 线程: m.params.threadId, 轮: m.params.expectedTurnId })
      // 真的常常「收下了」和接着说的话一起到：攒成一次写出去，别靠运气分开
      process.stdout.cork()
      process.nextTick(() => process.stdout.uncork())
      reply(m.id, { turnId: m.params.expectedTurnId })
      if (current?.waitingSteer) {
        const turnId = current.turnId
        const delay = current.afterSteerDelay
        current.waitingSteer = false
        const done = () => {
          if (!current || current.turnId !== turnId) return
          say(turnId, `你选了：${text}`)
          endTurn(turnId)
        }
        if (delay) setTimeout(done, delay)
        else done()
      }
      return
    }
    case 'turn/interrupt': {
      log({ 类: '停下' })
      reply(m.id, {})
      if (current?.ignoreStop) return
      if (current) {
        if (current.timer) clearInterval(current.timer)
        endTurn(current.turnId, 'interrupted')
      } else if (lastTurnId) cancelled.add(lastTurnId) // 还没真开始就被叫停
      return
    }
    default:
      if (m.id !== undefined) out({ id: m.id, error: { code: -32601, message: 'fake: unknown method' } })
  }
})
rl.on('close', () => { if (process.env.FAKE_CODEX_IGNORE_TERM !== '1') process.exit(0) })
