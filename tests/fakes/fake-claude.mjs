#!/usr/bin/env node
// 假的 Claude Code：照真机摸到的 stream-json 格式说话（见 docs/research/claude-code-接法.md）。测试用，不联网。
// 关键词（只看你说的那句）：越界（Bash 卡）、改文件（Edit 卡）、写文件（Write 卡）、选择（AskUserQuestion）、联网（WebFetch 卡）、
// 怪工具（认不出的工具）、慢（一直说，等叫停）、记住（回带「记住：」的话）、退出（说到一半退出）。别的回「收到：……」。
// 环境：FAKE_LOG（记下收到什么）、FAKE_MARK_DIR（允许了才在这里建标记文件）、FAKE_CLAUDE_SESSIONS（记会话号，接不上的报错）、
// FAKE_CLAUDE_EFFECTIVE（报给对方的实际权限模式，不写就照参数）、FAKE_CLAUDE_LOGIN（auth status 报的登录方式：claude.ai / apikey / none）。
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import crypto from 'node:crypto'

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

const argv = process.argv.slice(2)
const LOG = process.env.FAKE_LOG
const log = (o) => LOG && fs.appendFileSync(LOG, JSON.stringify(o) + '\n')
const arg = (name) => {
  const i = argv.indexOf(name)
  return i >= 0 ? argv[i + 1] : undefined
}

if (argv[0] === '--version') {
  console.log('2.1.999 (Claude Code)')
  process.exit(0)
}
if (argv[0] === 'auth' && argv[1] === 'status') {
  const how = process.env.FAKE_CLAUDE_LOGIN ?? 'claude.ai'
  console.log(
    JSON.stringify(
      how === 'none'
        ? { loggedIn: false }
        : { loggedIn: true, authMethod: how === 'apikey' ? 'apiKey' : how === 'other' ? 'bedrock' : 'claude.ai', email: 'fake-person@example.test', orgName: 'Fake Org', subscriptionType: how === 'apikey' ? null : 'max' }
    )
  )
  process.exit(0)
}

const out = (o) => process.stdout.write(JSON.stringify(o) + '\n')
const sessionsDir = process.env.FAKE_CLAUDE_SESSIONS
const resume = arg('--resume')
const probe = argv.includes('--no-session-persistence')
const session = arg('--session-id') ?? resume
log({ 类: probe ? '默认等级查询' : '起', 参数: argv, 禁后台: process.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS, 环境: Object.keys(process.env).sort() })

if (resume) {
  const known = sessionsDir && fs.existsSync(path.join(sessionsDir, resume))
  if (!known && process.env.FAKE_CLAUDE_SLOW_MISSING) {
    // 起得慢：过 2.5 秒、收到第一句后才报找不到
    log({ 类: '接会话（慢、其实没有）', 会话: resume })
    globalThis.slowMissing = true
  } else if (!known) {
    process.stderr.write(`No conversation found with session ID: ${resume}\n`)
    out({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0, session_id: resume })
    process.exit(1)
  }
  log({ 类: '接会话', 会话: resume })
} else if (!probe) {
  if (sessionsDir) {
    fs.mkdirSync(sessionsDir, { recursive: true })
    fs.writeFileSync(path.join(sessionsDir, session), '')
  }
  log({ 类: '开会话', 会话: session })
}

const projectDefaults = process.env.FAKE_CLAUDE_PROJECT_DEFAULTS === '1'
const userDefaults = process.env.FAKE_CLAUDE_USER_DEFAULTS === '1'
const nativeModel = projectDefaults || userDefaults ? 'sonnet' : 'claude-fake'
const settings = projectDefaults ? { model: nativeModel, effortLevel: 'high', modelSettings: { opus: { effortLevel: 'xhigh' } } }
  : userDefaults ? { model: nativeModel, effortLevel: 'xhigh', modelSettings: { opus: { effortLevel: 'xhigh' } } } : {}
let model = arg('--model') ?? nativeModel
// FAKE_CLAUDE_REPORT_MODEL：init 和 assistant 消息里报这个实际模型名；--model / set_model 和记录里的「模型」仍用简称。
const reportModel = () => swappedTo ?? process.env.FAKE_CLAUDE_REPORT_MODEL ?? model
// FAKE_CLAUDE_SWAP='A>B,B>C'：话里带「触发拦截」时，照真机发一条 model_refusal_fallback，按顺序换一档，之后都报新的那个；
// 带「小帮手被拦」发 scope=local 的（这段对话的模型不变）。换模型（set_model）或重起进程后回到自己选的。
let swappedTo
const swaps = (process.env.FAKE_CLAUDE_SWAP ?? '').split(',').filter(Boolean).map((x) => x.split('>'))
const noteSwap = ([from, to], scope) => out({
  type: 'system', subtype: 'model_refusal_fallback', trigger: 'refusal', direction: 'retry', scope,
  original_model: from, fallback_model: to, request_id: null, api_refusal_category: 'frontier_llm', content: 'fake', uuid: crypto.randomUUID(), session_id: session
})
let flagEffort = arg('--effort')
const effort = () => {
  if (flagEffort === null) return projectDefaults || userDefaults ? 'medium' : 'default'
  if (flagEffort) return flagEffort
  if (settings.modelSettings?.[model]) return settings.modelSettings[model].effortLevel
  if (userDefaults) return model === 'fable' ? 'high' : 'medium'
  return settings.effortLevel ?? 'default'
}
const FIVE = ['low', 'medium', 'high', 'xhigh', 'max']
const FAKE_MODELS = [
  { value: 'default', resolvedModel: 'claude-opus-9-1', displayName: 'Default (recommended)', supportsEffort: true, supportedEffortLevels: FIVE },
  { value: 'opus', resolvedModel: 'claude-opus-9-1', displayName: 'Opus 9.1', supportsEffort: true, supportedEffortLevels: FIVE },
  { value: 'fable', resolvedModel: 'claude-fable-9-0', displayName: 'Fable 9.0', supportsEffort: true, supportedEffortLevels: FIVE },
  { value: 'sonnet', resolvedModel: 'claude-sonnet-9-1', displayName: 'Sonnet 9.1', supportsEffort: true, supportedEffortLevels: FIVE },
  { value: 'haiku', resolvedModel: 'claude-haiku-9-1', displayName: 'Haiku 9.1', supportsEffort: true, supportedEffortLevels: FIVE },
  { value: 'claude-opus-8-8', resolvedModel: 'claude-opus-8-8', displayName: 'Opus 8.8', supportsEffort: true, supportedEffortLevels: FIVE }
]
let inited = false
let current = null // 这一轮：{ id, stopped, timer, waiting: Map<request_id, fn> }
let marks = 0

const init = () => {
  if (inited) return
  inited = true
  out({
    type: 'system',
    subtype: 'init',
    session_id: session,
    model: reportModel(),
    permissionMode: process.env.FAKE_CLAUDE_EFFECTIVE ?? arg('--permission-mode') ?? 'bypassPermissions',
    claude_code_version: '2.1.999',
    cwd: process.cwd()
  })
}

const msgId = () => `msg_${crypto.randomUUID().slice(0, 8)}`
function speak(text, then) {
  const id = msgId()
  const chunks = text.match(/.{1,4}/gsu) ?? []
  for (const c of chunks) out({ type: 'stream_event', session_id: session, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: c } }, parent_tool_use_id: null, message_id: id })
  out({ type: 'assistant', session_id: session, message: { id, role: 'assistant', model: reportModel(), content: [{ type: 'text', text }] } })
  then?.()
}
function finish(subtype = 'success') {
  if (!current) return
  if (current.timer) clearInterval(current.timer)
  out({ type: 'result', subtype, is_error: subtype !== 'success', session_id: session, result: '' })
  current = null
}
function ask(tool, input, onAnswer, why = {}) {
  const tid = `toolu_${crypto.randomUUID().slice(0, 8)}`
  const rid = crypto.randomUUID()
  out({ type: 'assistant', session_id: session, message: { id: msgId(), role: 'assistant', content: [{ type: 'tool_use', id: tid, name: tool, input }] } })
  current.waiting.set(rid, (resp) => {
    log({ 类: '回卡', 工具: tool, 回答: resp })
    onAnswer(resp, tid)
  })
  out({
    type: 'control_request',
    request_id: rid,
    request: {
      subtype: 'can_use_tool',
      tool_name: tool,
      display_name: tool,
      input,
      tool_use_id: tid,
      description: input.description ?? '',
      ...why,
      permission_suggestions: [{ type: 'addRules', rules: [{ toolName: tool }], behavior: 'allow', destination: 'localSettings' }]
    }
  })
}
const toolResult = (tid, text, isError = false) => out({ type: 'user', session_id: session, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tid, content: text, is_error: isError }] } })

function pilot(text) {
  const rules = arg('--append-system-prompt') ?? ''
  const verdict = rules.match(/^结案文件：(.+)$/m)?.[1]
  const posts = rules.match(/固定目录：(.+?)。/)?.[1] ?? text.match(/固定目录：(.+?)。/)?.[1]
  const disconnected = (title) => {
    if (!fs.existsSync(path.join(process.env.FAKE_MARK_DIR, '断线-' + title))) return false
    clearInterval(current.timer)
    out({ type: 'result', subtype: 'success', is_error: true, session_id: session, result: 'API Error: Connection dropped (ECONNRESET)' })
    current = null
    return true
  }
  if (!verdict && text.startsWith('检查网络中断')) {
    current.timer = setInterval(() => disconnected('对话'), 40)
    return true
  }
  if (verdict) {
    const continuing = text.startsWith('刚才网络断了')
    const title = continuing ? '核对导出页' : text.startsWith('员工接着说：') ? '题面续答' : text
    const wantAnswer = title === '核对题面'
    log({ 类: '试用子活进程', 标题: title, pid: process.pid })
    if (title === '退出校验') process.on('SIGTERM', () => undefined)
    const finishChild = () => {
      fs.writeFileSync(verdict, JSON.stringify({
        版本: 1, 结案: wantAnswer ? '等员工回答' : '做完',
        内容: wantAnswer ? '这个题面只给员工：选甲还是乙？' : '结果-' + title
      }))
      speak('这是内部子活文字', () => finish())
    }
    if (wantAnswer || title === '题面续答') finishChild()
    else {
      current.timer = setInterval(() => {
        if (!continuing && disconnected(title)) return
        if (fs.existsSync(path.join(process.env.FAKE_MARK_DIR, '放行-' + title))) finishChild()
      }, 40)
    }
    return true
  }
  const user = text.split('\n')[0]
  if (posts && user === '先等我收轮') {
    const trigger = path.join(process.env.FAKE_MARK_DIR, '收轮')
    current.timer = setInterval(() => {
      if (!fs.existsSync(trigger)) return
      clearInterval(current.timer)
      speak('这一轮结束了。', () => finish())
    }, 50)
    return true
  }
  if (posts && user === '先说再干') {
    // 先说一句开场白，接着干，等「说完-放行」才给结果
    speak('收到，我先查资料。', () => {
      current.timer = setInterval(() => {
        if (!fs.existsSync(path.join(process.env.FAKE_MARK_DIR, '说完-放行'))) return
        clearInterval(current.timer)
        speak('查完了，结果在这。', () => finish())
      }, 50)
    })
    return true
  }
  if (posts && user === '试跑命令') {
    const drafts = JSON.parse(fs.readFileSync(path.join(process.env.FAKE_MARK_DIR, '试跑.json'), 'utf8'))
    drafts.forEach((draft, i) => fs.writeFileSync(path.join(posts, i + '.json'), JSON.stringify(draft)))
    speak('交给 Crewdeck 跑了，跑完我接着干。', () => finish())
    return true
  }
  if (posts && user.startsWith('试派 ')) {
    for (const [i, title] of user.slice(3).split('、').entries()) {
      fs.writeFileSync(path.join(posts, i + '.json'), JSON.stringify({
        版本: 1, 操作: '派出', 标题: title, 交代: title, 方式: title.includes('写') ? '会改' : '只读',
        ...(process.env.FAKE_TASK_PILOT_BRAIN ? { 大脑: process.env.FAKE_TASK_PILOT_BRAIN } : {}),
        ...(process.env.FAKE_TASK_PILOT_DIR ? { 目录: process.env.FAKE_TASK_PILOT_DIR } : {})
      }))
    }
    setTimeout(() => speak('开始做了', () => finish()), 400)
    return true
  }
  if (posts && user.startsWith('【Crewdeck 内部轮】')) {
    // #139：标了「接着干」的，核对完接着自己跑一步、写一句进度，等「接着干-放行」才汇报
    const keepOn = path.join(process.env.FAKE_MARK_DIR, '接着干')
    if (fs.existsSync(keepOn)) {
      fs.rmSync(keepOn)
      const tid = `toolu_${crypto.randomUUID().slice(0, 8)}`
      out({ type: 'assistant', session_id: session, message: { id: msgId(), role: 'assistant', content: [{ type: 'tool_use', id: tid, name: 'Bash', input: { command: 'npm run test:e2e', description: '跑窗口测试' } }] } })
      speak('两件都核过了，接着写代码。\n进度：' + (process.env.FAKE_KEEP_ON_PROGRESS || '在跑窗口测试'), () => {
        current.timer = setInterval(() => {
          if (!fs.existsSync(path.join(process.env.FAKE_MARK_DIR, '接着干-放行'))) return
          clearInterval(current.timer)
          toolResult(tid, '18 passed')
          speak('员工汇报：面板写完了，窗口测试都过了', () => finish())
        }, 50)
      })
      return true
    }
    const follow = path.join(process.env.FAKE_MARK_DIR, '接力.json')
    if (fs.existsSync(follow)) {
      fs.renameSync(follow, path.join(posts, '接力.json'))
    }
    const question = text.split('\n').find((line) => line.includes('等员工回答') && line.includes('新通知'))
    if (question) {
      const number = Number(question.match(/编号 (\d+)/)?.[1])
      fs.writeFileSync(path.join(posts, '回答.json'), JSON.stringify({ 版本: 1, 操作: '接着说', 编号: number, 内容: '我选甲' }))
      setTimeout(() => speak('无需打扰', () => finish()), 350)
    } else {
      const results = [...text.matchAll(/结果-[^\n ·]+/g)].map(([result]) => result)
      // 照派活说明：汇报了做完的，同一轮给每件投一份「已交代」
      if (results.length) markReported(posts, text)
      setTimeout(() => speak(results.length ? '员工汇报：' + results.join('、') : '无需打扰', () => finish()), 350)
    }
    return true
  }
  if ((posts && text.includes('【Crewdeck 后台资料】')) || text.includes('【派活】这一节已撤回')) {
    const reply = user === '顺带说说两件结果'
      ? '两件都做完了：\n- 第一件「甲对照」读到海蓝。\n- 第 2 件「乙对照」读到 17。'
      : '收到：' + user
    if (posts && user === '顺带说说两件结果') markReported(posts, text)
    speak(reply, () => finish())
    return true
  }
  return false
}

/** 给台账里做完、还没交代的每件投一份「已交代」稿。 */
function markReported(posts, text) {
  for (const [, number] of text.matchAll(/做完（编号 (\d+)[^\n]*还没向老板交代/g)) {
    fs.writeFileSync(path.join(posts, `交代-${number}.json`), JSON.stringify({ 版本: 1, 操作: '已交代', 编号: Number(number) }))
  }
}

function runTurn(text) {
  current = { stopped: false, timer: null, waiting: new Map() }
  init()
  // FAKE_BRAIN_HOLD=1：每一轮都先不说话（演「在想」那一刻），等叫停
  if (process.env.FAKE_BRAIN_HOLD === '1') return
  // 额度页：FAKE_CLAUDE_RATE 是一份 rate_limit_info（JSON），每轮照真机先吐一行 rate_limit_event；
  // FAKE_CLAUDE_RATE_FILE 每次现读这个文件，用来演「员工干着活，额度变了」
  const rate = process.env.FAKE_CLAUDE_RATE_FILE && fs.existsSync(process.env.FAKE_CLAUDE_RATE_FILE)
    ? fs.readFileSync(process.env.FAKE_CLAUDE_RATE_FILE, 'utf8').trim()
    : process.env.FAKE_CLAUDE_RATE
  if (rate) out({ type: 'rate_limit_event', rate_limit_info: JSON.parse(rate), uuid: crypto.randomUUID(), session_id: session })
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
    if (process.env.FAKE_BRAIN_HANG_ON_DRAFT_CHECK === '1') {
      current.timer = setInterval(() => {}, 1000)
      return
    }
    if (process.env.FAKE_BRAIN_ERROR_ON_DRAFT_CHECK === '1') {
      out({ type: 'assistant', session_id: session, message: { id: msgId(), role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'API Error: API connection error' }] } })
      out({ type: 'result', subtype: 'success', is_error: true, session_id: session, result: 'API connection error' })
      current = null
      return
    }
  }
  if (text.includes('小帮手被拦') && swaps[0]) noteSwap(swaps[0], 'local')
  if (text.includes('触发拦截') && swaps.length) {
    const step = swaps.shift()
    swappedTo = step[1]
    noteSwap(step, 'session')
  }
  if (process.env.FAKE_TASK_PILOT === '1' && pilot(text)) return
  if (text.includes('退出')) {
    speak('我先说半句……')
    setTimeout(() => process.exit(3), 50)
    return
  }
  if (text.includes('慢')) {
    let n = 0
    const id = msgId()
    current.timer = setInterval(() => {
      out({ type: 'stream_event', session_id: session, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `第${++n}句。` } }, message_id: id })
    }, 30)
    return
  }
  if (text.includes('越界')) {
    const mark = path.join(process.env.FAKE_MARK_DIR ?? '/nonexistent', `标记-${++marks}.txt`)
    ask('Bash', { command: `touch ${JSON.stringify(mark)}`, description: '在工作目录以外建一个文件' }, (r, tid) => {
      if (r.behavior === 'allow') {
        fs.writeFileSync(mark, '')
        toolResult(tid, '')
        speak('建好了。', () => finish())
      } else {
        toolResult(tid, r.message ?? 'denied', true)
        speak('没建。', () => finish())
      }
    })
    return
  }
  if (text.includes('额度用完') || text.includes('登录失效')) {
    // 它真遇到额度用完、登录失效时：合成一段报错当回话，结果写 success 但带 is_error。
    // FAKE_CLAUDE_ERROR 换这一轮报的原话（默认照旧）。
    const err = process.env.FAKE_CLAUDE_ERROR ?? 'usage limit reached'
    out({ type: 'assistant', session_id: session, message: { id: msgId(), role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: `API Error: ${err}` }] } })
    out({ type: 'result', subtype: 'success', is_error: true, session_id: session, result: err })
    current = null
    return
  }
  if (text.includes('撤回')) {
    // 发一张卡，过一会儿自己撤回
    const rid = crypto.randomUUID()
    out({ type: 'control_request', request_id: rid, request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls', description: '看看' } } })
    setTimeout(() => {
      out({ type: 'control_cancel_request', request_id: rid })
      speak('不用了。', () => finish())
    }, 300)
    return
  }
  // 真 Claude Code 2.1.354 权限全开时仍会拦的几种（理由照它的原文）
  const blocked = {
    拦下没看懂: "Claude Code can't be sure it read this command the way the shell will, so it can't rule out a dangerous removal. Read the command, and don't go ahead if you can't tell what it does.",
    拦下要删: 'Dangerous rm operation detected: the target is the output of a command substitution (`$(...)` or backticks) and cannot be checked before the command runs. This requires explicit approval and cannot be auto-allowed by permission rules.',
    拦下没查全: 'This command could not be fully checked for dangerous rm operations: not all of its nested commands or function substitutions could be analyzed',
    拦下别的: 'Some other check asked for a person.',
    拦下长的: `Some other check stopped at /tmp/${'a'.repeat(155)}.txt. ${'It explains the check. '.repeat(20)}LAST-WARNING`
  }[text.match(/拦下(没看懂|没查全|要删|别的|长的)/)?.[0]]
  if (blocked) {
    ask('Bash', { command: text.includes('拦下要删') ? 'rm -r "$(cat dir.txt)"' : 'echo 1; echo 2', description: '改小毛病' }, (r, tid) => {
      toolResult(tid, r.behavior === 'allow' ? '1' : 'denied', r.behavior !== 'allow')
      speak('好。', () => finish())
    }, { decision_reason: blocked, decision_reason_type: 'safetyCheck', classifier_approvable: false })
    return
  }
  if (text.includes('后台')) {
    ask('Bash', { command: 'sleep 100', description: '后台等着', run_in_background: true, dangerouslyDisableSandbox: true }, (r, tid) => {
      toolResult(tid, 'x', r.behavior !== 'allow')
      speak('好。', () => finish())
    })
    return
  }
  if (text.includes('读')) {
    ask('Read', { file_path: '/elsewhere/方法/做事方法.md' }, (r, tid) => {
      toolResult(tid, r.behavior === 'allow' ? '# 做事方法' : 'denied', r.behavior !== 'allow')
      speak(r.behavior === 'allow' ? '读完了。' : '没读。', () => finish())
    })
    return
  }
  if (text.includes('改文件')) {
    ask('Edit', { file_path: path.join(process.cwd(), 'todo.txt'), old_string: '旧的一行', new_string: '新的一行', replace_all: false }, (r, tid) => {
      toolResult(tid, r.behavior === 'allow' ? '改好了' : 'denied', r.behavior !== 'allow')
      speak(r.behavior === 'allow' ? '改好了。' : '没改。', () => finish())
    })
    return
  }
  if (text.includes('写文件')) {
    ask('Write', { file_path: path.join(process.cwd(), 'new.txt'), content: '整个新内容' }, (r, tid) => {
      toolResult(tid, r.behavior === 'allow' ? '写好了' : 'denied', r.behavior !== 'allow')
      speak(r.behavior === 'allow' ? '写好了。' : '没写。', () => finish())
    })
    return
  }
  if (text.includes('联网')) {
    ask('WebFetch', { url: 'https://example.test/page', prompt: '看看写了什么' }, (r, tid) => {
      toolResult(tid, r.behavior === 'allow' ? '页面内容' : 'denied', r.behavior !== 'allow')
      speak('看完了。', () => finish())
    })
    return
  }
  if (text.includes('怪工具')) {
    ask('MysteryTool', { foo: 'bar' }, (r, tid) => {
      toolResult(tid, 'x', r.behavior !== 'allow')
      speak('好。', () => finish())
    })
    return
  }
  if (text.includes('选择') || text.includes('多选')) {
    const q = { question: '要哪种颜色？', header: '颜色', options: [{ label: '红色', description: '热烈' }, { label: '蓝色', description: '安静' }], multiSelect: text.includes('多选') }
    ask('AskUserQuestion', { questions: [q] }, (r, tid) => {
      const picked = r.behavior === 'allow' ? r.updatedInput?.answers?.[q.question] : undefined
      toolResult(tid, picked ? `用户选了 ${picked}` : 'denied', !picked)
      speak(picked ? `你选了${picked}` : '你没选。', () => finish())
    })
    return
  }
  if (text.includes('记住')) {
    speak('好的。\n记住：老板喜欢短句', () => finish())
    return
  }
  // 普通的：跑一条命令（不用问）再回话
  const tid = `toolu_${crypto.randomUUID().slice(0, 8)}`
  out({ type: 'assistant', session_id: session, message: { id: msgId(), role: 'assistant', content: [{ type: 'tool_use', id: tid, name: 'Bash', input: { command: 'ls', description: '看一眼' } }] } })
  toolResult(tid, 'README.md\ntodo.txt')
  speak(`收到：${text}`, () => finish())
}

let firstSettings = true
const rl = readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return
  let m
  try {
    m = JSON.parse(line)
  } catch {
    return
  }
  if (m.type === 'user') {
    const c = m.message?.content
    const text = typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => x.text ?? '').join('') : ''
    log({ 类: '一轮', 内容: text, 会话: session, 模型: model, 思考: effort(), 说明: arg('--append-system-prompt') ?? '', ...(Array.isArray(c) ? { 块: c.map((x) => ({ type: x.type, media_type: x.source?.media_type, 编码: x.source?.type, 数据长度: x.source?.data?.length })) } : {}) })
    if (globalThis.slowMissing) {
      process.stderr.write(`No conversation found with session ID: ${resume}\n`)
      out({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0, session_id: resume })
      setTimeout(() => process.exit(1), 20)
      return
    }
    if (current) return // 上一轮还没完：真的会排队，这里简单起见不收
    runTurn(text)
    return
  }
  if (m.type === 'control_response') {
    const rid = m.response?.request_id
    const fn = current?.waiting.get(rid)
    if (fn) {
      current.waiting.delete(rid)
      fn(m.response?.response ?? {})
    }
    return
  }
  // 「初始化」：照真机 2.1.325 回它能用的模型（简称、实际版本、思考档位）。
  // 默认照旧版不回 models（老测试走「读记录」那条路）；FAKE_CLAUDE_LIST=1 回下面这份，FAKE_CLAUDE_MODELS_FILE 换一份（每次现读，测出新模型、下架）。
  if (m.type === 'control_request' && m.request?.subtype === 'initialize') {
    log({ 类: '初始化', 参数: argv })
    const file = process.env.FAKE_CLAUDE_MODELS_FILE
    const models = file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : FAKE_MODELS
    const response = process.env.FAKE_CLAUDE_NO_MODELS === '1' || (!file && process.env.FAKE_CLAUDE_LIST !== '1') ? { commands: [] } : { commands: [], models }
    // FAKE_CLAUDE_LIST_WAIT：这个文件在时先不回列表（演「列表还在更新」），删掉就回当时的那份
    const held = process.env.FAKE_CLAUDE_LIST_WAIT
    if (held && fs.existsSync(held)) return void setTimeout(() => rl.emit('line', line), 50)
    out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response } })
    return
  }
  if (m.type === 'control_request' && m.request?.subtype === 'get_settings') {
    // FAKE_CLAUDE_EARLY_INIT=1：照真机 2.1.325，收到第一个控制请求时就报 system/init（不用等第一句）；FAKE_CLAUDE_INIT_DELAY 毫秒后才报
    if (process.env.FAKE_CLAUDE_EARLY_INIT === '1') {
      log({ 类: '预热读设置' })
      const respond = () => {
        init()
        out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { effective: settings, applied: { model, effort: effort() } } } })
      }
      const delay = Number(firstSettings && process.env.FAKE_CLAUDE_FIRST_SETTINGS_MS || process.env.FAKE_CLAUDE_INIT_DELAY) || 0
      firstSettings = false
      if (delay) setTimeout(respond, delay)
      else respond()
      return
    }
    out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { effective: settings, applied: { model, effort: effort() } } } })
    return
  }
  if (m.type === 'control_request' && ['set_model', 'apply_flag_settings'].includes(m.request?.subtype)) {
    log({ 类: '选项控制', 请求: m.request })
    const apply = () => {
      if (m.request.settings?.effortLevel && m.request.settings.effortLevel === process.env.FAKE_CLAUDE_REJECT_EFFORT) {
        out({ type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: 'effort rejected' } })
        return
      }
      if (m.request.subtype === 'set_model') swappedTo = undefined
      if (m.request.subtype === 'set_model') model = m.request.model === 'default' ? 'claude-fake' : m.request.model
      else flagEffort = m.request.settings.effortLevel
      out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } })
    }
    const delay = Number(process.env.FAKE_CLAUDE_SETTING_DELAY) || 0
    if (delay) setTimeout(apply, delay)
    else apply()
    return
  }
  if (m.type === 'control_request' && m.request?.subtype === 'interrupt') {
    log({ 类: '停下' })
    out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { still_queued: [] } } })
    if (process.env.FAKE_BRAIN_IGNORE_INTERRUPT === '1') return
    if (current) finish('error_during_execution')
  }
})
