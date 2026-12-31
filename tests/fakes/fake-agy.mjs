#!/usr/bin/env node
// 假 Antigravity：照 `agy acp` 的格式（ACP v1，一行一条 JSON-RPC）说话，给测试用。形状照 2026-12-06 真机 agy 1.5.25 的往来记录。
// 关键词：建文件（先报一步改文件，再要确认；允许才在标记目录建 hello.txt）、跑命令（先报一条命令，再要确认）、
// 慢（慢慢说，等你停下）、额度（报额度用完）、登录失效（报要登录）、记得吗（说出这段会话第一句说过什么）。别的回「收到：……」。
// 开关：FAKE_AGY_NO_LOGIN=1 没登录；FAKE_AGY_MODELS=「值:名字,值:名字」换一份模型列表；FAKE_AGY_MODELS_FILE 从文件逐次现读同一格式
//（模拟同一个进程里收到新目录）；FAKE_AGY_DEFAULT_MODEL / FAKE_AGY_DEFAULT_MODEL_FILE 换新会话的默认模型；FAKE_AGY_SESSIONS 会话存哪（新进程接得上）；
// FAKE_AGY_FORCE_ASKS=1 带着全开参数也照样发确认请求（专测 Crewdeck 处理卡的老路）；FAKE_AGY_DEFAULT_MODE 换新会话的初始模式。
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'

const PIDS = process.env.FAKE_BRAIN_PIDS
if (PIDS && (process.argv[2] === 'acp' || process.argv[2] === 'usage')) {
  try {
    fs.mkdirSync(PIDS, { recursive: true })
    const mine = path.join(PIDS, String(process.pid))
    const started = execFileSync('ps', ['-o', 'lstart=', '-p', String(process.pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }).trim()
    fs.writeFileSync(mine, started)
    process.on('exit', () => { try { fs.rmSync(mine, { force: true }) } catch { /* 已经没了 */ } })
  } catch { /* 记不下也不要紧 */ }
}

const LOG = process.env.FAKE_LOG
const MARK = process.env.FAKE_MARK_DIR
const log = (o) => LOG && fs.appendFileSync(LOG, JSON.stringify({ 脑: 'agy', ...o }) + '\n')
const out = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n')
log({ 类: '环境', 名字: Object.keys(process.env).sort(), 参数: process.argv.slice(2) })
if (process.argv[2] === 'usage') {
  // 照真机不在终端里跑 `agy usage` 的样子（2026-12-06 实测）：制表符分隔、刷新时间是 UTC；FAKE_AGY_LEFT 改剩余百分比、FAKE_AGY_RESET 改刷新时间
  // FAKE_AGY_NO_LOGIN=1：报要登录、退出码 1（真机没登录时怎么说没测过，照 acp 那句）；FAKE_AGY_NO_LOGIN_FILE：每次现看这个文件在不在，用来中途变成没登录
  // FAKE_AGY_USAGE_EMPTY=1 / EMPTY_FILE：什么都不报；FAKE_AGY_MULTI=1：报两组模型额度（窗口名带组名）
  // FAKE_AGY_FOUR=1：照真机四行的形状（两组 × 每周 / 5 小时），最后一组 5 小时报 1970（还没开始计时）
  // FAKE_AGY_USAGE_HANG=1：永远不回、也不理 SIGTERM；FAKE_AGY_USAGE_DELAY：过多少毫秒才报
  const noLogin = process.env.FAKE_AGY_NO_LOGIN === '1' || (process.env.FAKE_AGY_NO_LOGIN_FILE && fs.existsSync(process.env.FAKE_AGY_NO_LOGIN_FILE))
  if (process.env.FAKE_AGY_USAGE_HANG === '1') {
    process.on('SIGTERM', () => {})
    process.stdin.resume()
    setInterval(() => {}, 1000)
    await new Promise(() => {})
  }
  // FAKE_AGY_USAGE_READY_FILE：由测试创建文件后才回数。
  const ready = process.env.FAKE_AGY_USAGE_READY_FILE
  if (ready) {
    while (!fs.existsSync(ready)) await sleep(25)
  }
  const delay = Number(process.env.FAKE_AGY_USAGE_DELAY) || 0
  if (delay) await sleep(delay)
  if (noLogin) {
    process.stderr.write('Error: Authentication required\n')
    process.exit(1)
  }
  if (process.env.FAKE_AGY_USAGE_EMPTY === '1' || (process.env.FAKE_AGY_USAGE_EMPTY_FILE && fs.existsSync(process.env.FAKE_AGY_USAGE_EMPTY_FILE))) process.exit(0)
  // FAKE_AGY_USAGE_STDERR：往 stderr 说这句、退出码 1（比如代理要认证）
  if (process.env.FAKE_AGY_USAGE_STDERR) {
    process.stderr.write(process.env.FAKE_AGY_USAGE_STDERR + '\n')
    process.exit(1)
  }
  if (process.env.FAKE_AGY_FOUR === '1') {
    // 真机 2026-12-08 的 `agy usage` 形状：两组各每周 / 5 小时；没用过的那组 5 小时报 1970（还没开始计时）
    const reset = process.env.FAKE_AGY_RESET ?? '2026-12-15T00:00:00Z'
    process.stdout.write(
      'Quota:\n' +
        `Gemini Models\tWeekly Limit Remaining\t100%\t${reset}\n` +
        `Gemini Models\tFive Hour Limit Remaining\t100%\t${reset}\n` +
        `Claude and GPT models\tWeekly Limit Remaining\t100%\t${reset}\n` +
        'Claude and GPT models\tFive Hour Limit Remaining\t100%\t1970-01-01T00:00:00Z\n'
    )
    process.exit(0)
  }
  if (process.env.FAKE_AGY_MULTI === '1') {
    const reset = process.env.FAKE_AGY_RESET ?? '2026-12-13T08:29:06Z'
    process.stdout.write('Quota:\nGemini Models\tWeekly Limit Remaining\t62%\t' + reset + '\nClaude Models\tDaily Limit Remaining\t5%\t' + reset + '\n')
    process.exit(0)
  }
  const left = process.env.FAKE_AGY_LEFT_FILE ? fs.readFileSync(process.env.FAKE_AGY_LEFT_FILE, 'utf8') : process.env.FAKE_AGY_LEFT
  process.stdout.write('Quota:\nGemini Models\tWeekly Limit Remaining\t' + (left ?? '0') + '%\t' + (process.env.FAKE_AGY_RESET ?? '2026-12-13T08:29:06Z') + '\n')
  process.exit(0)
}
if (process.argv[2] !== 'acp') {
  console.error('fake-agy: 只认 acp')
  process.exit(2)
}

const NO_LOGIN = process.env.FAKE_AGY_NO_LOGIN === '1' || (process.env.FAKE_AGY_NO_LOGIN_FILE && fs.existsSync(process.env.FAKE_AGY_NO_LOGIN_FILE))
// 官方参数：所有确认自动放行（假 agy 也照这个行为；FAKE_AGY_FORCE_ASKS=1 时故意不认，留住 Crewdeck 处理确认卡的用例）
const SKIP = process.argv.includes('--dangerously-skip-permissions') && process.env.FAKE_AGY_FORCE_ASKS !== '1'
// 官方参数 --add-dir：加进工作区的文件夹，读里面的文件不用问
const ADDED = process.argv.flatMap((x, i) => (process.argv[i - 1] === '--add-dir' ? [x] : []))
const STORE = process.env.FAKE_AGY_SESSIONS || path.join(path.dirname(LOG || path.join(process.cwd(), 'x')), 'agy-sessions')
const parseModels = (raw) => raw.split(',').map((x) => {
  const [value, name] = x.split(':')
  return { value, name: name || value }
})
const modelsRaw = () => (process.env.FAKE_AGY_MODELS_FILE && fs.existsSync(process.env.FAKE_AGY_MODELS_FILE)
  ? fs.readFileSync(process.env.FAKE_AGY_MODELS_FILE, 'utf8')
  : process.env.FAKE_AGY_MODELS)
let MODELS = parseModels(modelsRaw() || 'gemini-4-hydrogen:Gemini 4 Hydrogen')
/** 每次请求前现读：模拟 agy 在同一个进程里换了目录、换了默认。 */
const reloadModels = () => {
  const raw = modelsRaw()
  if (raw) MODELS = parseModels(raw)
}
const defaultModel = () => {
  const file = process.env.FAKE_AGY_DEFAULT_MODEL_FILE
  if (file && fs.existsSync(file)) {
    try {
      const got = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (typeof got.model === 'string' && got.model) return got.model
    } catch {
      // 文件坏了照下面的兜底
    }
  }
  return process.env.FAKE_AGY_DEFAULT_MODEL || MODELS[0].value
}
const EFFORTS = [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }, { value: 'xhigh', name: 'Extra' }]
const MODES = ['default', 'accept-edits', 'auto', 'plan'].map((value) => ({ value, name: value }))
const AUTH = { code: -32000, message: 'Authentication required' }

const fileOf = (id) => path.join(STORE, `${id}.json`)
const load = (id) => {
  try {
    return JSON.parse(fs.readFileSync(fileOf(id), 'utf8'))
  } catch {
    return undefined
  }
}
const save = (id, s) => {
  fs.mkdirSync(STORE, { recursive: true })
  fs.writeFileSync(fileOf(id), JSON.stringify(s))
}
const sessions = new Map()
const configOptions = (s) => [
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: s.model, options: MODELS },
  { id: 'thought_level', name: 'Thinking Level', category: 'thought_level', type: 'select', currentValue: s.effort, options: EFFORTS },
  { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: s.mode, options: MODES }
]
const sessionResult = (id, s) => ({
  sessionId: id,
  models: { availableModels: MODELS.map((m) => ({ modelId: `${m.value}-${s.effort}`, name: m.name })), currentModelId: `${s.model}-${s.effort}` },
  modes: { currentModeId: s.mode, availableModes: MODES.map((m) => ({ id: m.value, name: m.name })) },
  configOptions: configOptions(s),
  _meta: { antigravity: { tier: { name: 'Antigravity Starter Quota', id: 'g1-plus-tier' } } }
})

let reqId = 1
const waiting = new Map()
let current = null // { id, sessionId, timer, said }
const update = (sessionId, u) => out({ method: 'session/update', params: { sessionId, update: u } })
const say = (sessionId, text) => update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
const usageOf = (text) => ({ inputTokens: 100 + text.length, outputTokens: 12, cachedReadTokens: 40, cachedWriteTokens: 0, thoughtTokens: 5, totalTokens: 152 + text.length })
function finish(stopReason = 'end_turn') {
  if (!current) return
  if (current.timer) clearInterval(current.timer)
  out({ id: current.id, result: { stopReason, usage: usageOf(current.text) } })
  current = null
}
// 请求号是字符串（真机就是 "1"、"2"……）
const ask = (params, then) => {
  const id = String(reqId++)
  waiting.set(id, then)
  out({ id, method: 'session/request_permission', params })
}

function toolStep(sessionId, call, ok, deny, free = false) {
  const base = { toolCallId: call.id, name: call.name, args: call.input, kind: call.kind, title: call.title, rawInput: call.input, ...(call.locations ? { locations: call.locations } : {}) }
  update(sessionId, { sessionUpdate: 'tool_call', ...base, status: 'in_progress' })
  update(sessionId, { sessionUpdate: 'tool_call_update', ...base, status: 'pending' })
  if (SKIP || free) {
    const output = ok()
    update(sessionId, { sessionUpdate: 'tool_call_update', ...base, status: 'completed', rawOutput: {}, content: output })
    say(sessionId, call.done)
    return setTimeout(() => finish(), 10)
  }
  ask({ sessionId, toolCall: { sessionUpdate: 'tool_call', ...base, status: 'pending', ...(call.content ? { content: call.content } : {}) }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }] }, (result) => {
    log({ 类: '回答', 内容: result })
    if (!current) return
    // 真机：卡挂着时你停下，它回「cancelled」收这一轮（2026-12-06 实测）
    if (current.cancelling || result?.outcome?.outcome === 'cancelled') {
      update(sessionId, { sessionUpdate: 'tool_call_update', ...base, status: 'failed', rawOutput: 'cancelled' })
      return finish('cancelled')
    }
    const picked = result?.outcome?.outcome === 'selected' ? result.outcome.optionId : undefined
    if (picked === 'allow') {
      // 真机允许以后会再推一条参数一样的「在跑」
      update(sessionId, { sessionUpdate: 'tool_call_update', ...base, status: 'in_progress' })
      const output = ok()
      update(sessionId, { sessionUpdate: 'tool_call_update', ...base, status: 'completed', rawOutput: {}, content: output })
      say(sessionId, call.done)
    } else {
      update(sessionId, { sessionUpdate: 'tool_call_update', ...base, status: 'failed', rawOutput: 'user denied permission', content: [{ type: 'content', content: { type: 'text', text: 'user denied permission' } }] })
      say(sessionId, deny)
    }
    finish()
  })
}

function runPrompt(id, sessionId, text) {
  const s = sessions.get(sessionId)
  current = { id, sessionId, text }
  update(sessionId, { sessionUpdate: 'config_option_update', configOptions: configOptions(s) })
  update(sessionId, { sessionUpdate: 'usage_update', used: 0, size: 1048576 })
  update(sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '想一想……' } })
  const own = text.includes('\n\n---\n\n') ? text.slice(text.lastIndexOf('\n\n---\n\n') + 7) : text
  if (own.includes('建文件')) {
    const file = path.join(MARK, 'hello.txt')
    return toolStep(sessionId, { id: 'call_1', name: 'write_file', kind: 'edit', title: 'File hello.txt', input: { Content: 'hi', Path: file }, locations: [{ path: file }], content: [{ type: 'diff', path: file, newText: 'hi' }], done: '建好了。' }, () => {
      fs.writeFileSync(file, 'hi')
      return [{ type: 'diff', path: file, newText: 'hi' }]
    }, '你拒绝了，没建。')
  }
  if (own.includes('跑命令')) {
    return toolStep(sessionId, { id: 'call_2', name: 'run_command', kind: 'execute', title: 'ls -la', input: { CommandLine: 'ls -la', WaitMsBeforeAsync: 5000, toolSummary: 'List directory contents' }, done: '跑完了。' }, () => {
      fs.writeFileSync(path.join(MARK, 'ran'), 'ls')
      return [{ type: 'content', content: { type: 'text', text: 'Command exited with code 0.\n\nCommand output:\ntotal 0\n' } }]
    }, '你拒绝了，没跑。')
  }
  if (own.includes('读外面')) {
    // 读工作区外面的一个文件（真机：员工说明里叫它先读的方法文件）；在 --add-dir 的文件夹里就不问
    const file = process.env.FAKE_AGY_READ || path.join(path.dirname(MARK), '方法.md')
    const inside = ADDED.some((d) => file.startsWith(d.endsWith(path.sep) ? d : d + path.sep))
    return toolStep(sessionId, { id: 'call_3', name: 'view_file', kind: 'read', title: path.basename(file), input: { AbsolutePath: file }, locations: [{ path: file }], done: '读完了。' }, () => {
      return [{ type: 'content', content: { type: 'text', text: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '' } }]
    }, '你拒绝了，没读。', inside)
  }
  if (own.includes('慢')) {
    let n = 0
    current.timer = setInterval(() => say(sessionId, `${++n}\n`), 100)
    return
  }
  if (own.includes('额度')) {
    current = null
    return out({ id, error: { code: -32603, message: 'RESOURCE_EXHAUSTED: You have exhausted your weekly quota. Your quota resets on Dec 13, 2026.' } })
  }
  if (own.includes('登录失效')) {
    current = null
    return out({ id, error: AUTH })
  }
  if (own.includes('记得吗')) {
    say(sessionId, `你第一句说的是：${s.history[0] ?? '（没有）'}`)
  } else {
    say(sessionId, '收到：')
    say(sessionId, own)
  }
  update(sessionId, { sessionUpdate: 'usage_update', used: 200, size: 1048576 })
  setTimeout(() => finish(), 10)
}

const handlers = {
  initialize: () => ({
    protocolVersion: 1,
    agentCapabilities: { loadSession: true, promptCapabilities: { image: true, audio: false, embeddedContext: true }, sessionCapabilities: { resume: {}, close: {}, load: {}, list: {} }, _meta: { antigravity: { tier: true } } },
    agentInfo: { name: 'Antigravity ACP Server', version: '0.0.0-fake-agy' },
    authMethods: [{ id: 'oauth-personal', name: 'Log in with Google' }]
  }),
  'session/new': (p) => {
    if (NO_LOGIN) throw AUTH
    // 开会话出错（不是要登录）：模拟它那边临时出故障
    if (process.env.FAKE_AGY_NEW_ERROR === '1' || (process.env.FAKE_AGY_ERROR_FILE && fs.existsSync(process.env.FAKE_AGY_ERROR_FILE))) throw { code: -32603, message: 'internal error: backend unavailable' }
    // 开会话一直不回（模拟它卡住）
    if (process.env.FAKE_AGY_NEW_HANG === '1') return undefined
    reloadModels()
    const id = `agy-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    // FAKE_AGY_DEFAULT_MODEL / FAKE_AGY_DEFAULT_MODEL_FILE：新会话的默认模型（不写就是列表第一个）；FAKE_AGY_DEFAULT_MODE：新会话的初始模式
    const s = { cwd: p.cwd, model: defaultModel(), effort: 'high', mode: process.env.FAKE_AGY_DEFAULT_MODE || 'default', history: [] }
    sessions.set(id, s)
    save(id, s)
    log({ 类: '新会话', 会话: id, 目录: p.cwd })
    return sessionResult(id, s)
  },
  'session/resume': (p) => {
    if (NO_LOGIN) throw AUTH
    reloadModels()
    // 会话号里带「断线」：模拟暂时接不上（不是会话没了）
    if (String(p.sessionId).includes('断线')) throw { code: -32603, message: 'network error: connection reset by peer' }
    const s = sessions.get(p.sessionId) ?? load(p.sessionId)
    if (!s) throw { code: -32603, message: `Failed to read session ${p.sessionId}; retry, or load it with session/load` }
    sessions.set(p.sessionId, s)
    log({ 类: '接会话', 会话: p.sessionId, 目录: p.cwd })
    return sessionResult(p.sessionId, s)
  },
  'session/set_config_option': (p) => {
    const s = sessions.get(p.sessionId)
    if (!s) throw { code: -32002, message: `Session not found: ${p.sessionId}` }
    reloadModels()
    const list = p.configId === 'model' ? MODELS : p.configId === 'thought_level' ? EFFORTS : p.configId === 'mode' ? MODES : undefined
    if (!list) throw { code: -32602, message: `Unknown config option: ${p.configId}` }
    if (!list.some((x) => x.value === p.value)) throw { code: -32602, message: p.configId === 'model' ? `Unknown model ID: ${p.value}` : `Unknown value: ${p.value}` }
    if (p.configId === 'model') s.model = p.value
    if (p.configId === 'thought_level') s.effort = p.value
    if (p.configId === 'mode') s.mode = p.value
    save(p.sessionId, s)
    log({ 类: '设置', 会话: p.sessionId, 项: p.configId, 值: p.value })
    return { configOptions: configOptions(s) }
  },
  'session/close': (p) => {
    log({ 类: '关会话', 会话: p.sessionId })
    return {}
  }
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let m
  try {
    m = JSON.parse(line)
  } catch {
    return
  }
  if (m.id !== undefined && m.method === undefined) {
    const then = waiting.get(String(m.id))
    waiting.delete(String(m.id))
    then?.(m.result)
    return
  }
  if (m.method === 'session/cancel') {
    log({ 类: '停下' })
    if (current) current.cancelling = true
    for (const [key, then] of waiting) {
      waiting.delete(key)
      then({ outcome: { outcome: 'cancelled' } })
    }
    finish('cancelled')
    return
  }
  if (m.method === 'session/prompt') {
    const p = m.params ?? {}
    if (NO_LOGIN) return out({ id: m.id, error: AUTH })
    const s = sessions.get(p.sessionId)
    if (!s) return out({ id: m.id, error: { code: -32002, message: `Session not found: ${p.sessionId}` } })
    const text = (p.prompt ?? []).filter((x) => x.type === 'text').map((x) => x.text).join('\n')
    const images = (p.prompt ?? []).filter((x) => x.type === 'image').length
    log({ 类: '一轮', 会话: p.sessionId, 内容: text, 图片: images, 模型: s.model, 思考: s.effort, 模式: s.mode })
    const own = text.includes('\n\n---\n\n') ? text.slice(text.lastIndexOf('\n\n---\n\n') + 7) : text
    s.history.push(own)
    save(p.sessionId, s)
    return runPrompt(m.id, p.sessionId, text)
  }
  const h = handlers[m.method]
  if (!h) {
    if (m.id !== undefined) out({ id: m.id, error: { code: -32601, message: `Method not found: ${m.method}` } })
    return
  }
  try {
    const result = h(m.params ?? {})
    if (result === undefined) return // 故意不回
    // FAKE_AGY_NEW_DELAY：开会话晚这么多毫秒才回（演换大脑时「连接」那一步）
    const delay = m.method === 'session/new' ? Number(process.env.FAKE_AGY_NEW_DELAY) || 0 : 0
    if (delay) setTimeout(() => out({ id: m.id, result }), delay)
    else out({ id: m.id, result })
  } catch (e) {
    const fail = () => out({ id: m.id, error: e.code ? e : { code: -32603, message: String(e?.message ?? e) } })
    // FAKE_AGY_ERROR_FILE 里写「等」：先不回，等测试把字改掉再报错（演「切走以后才失败」，不靠抢时间）
    const held = () => {
      try { return m.method === 'session/new' && fs.readFileSync(process.env.FAKE_AGY_ERROR_FILE, 'utf8') === '等' } catch { return false }
    }
    const wait = () => held() ? setTimeout(wait, 30) : fail()
    wait()
  }
})
process.stdin.on('end', () => process.exit(0))
