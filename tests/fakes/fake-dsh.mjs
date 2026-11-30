#!/usr/bin/env node
// 假 DeepSeek Harness：照 `dsh --profile acp` 的格式（ACP v1，一行一条 JSON-RPC）说话，给测试用。
// 关键词：越界（先报一条命令，再要提权）、看不清（要提权但对不上任何先报的工具调用）、慢（慢慢说，等取消）、
// 想完结束（只想不说、到上限结束）、空白报错（只回一个空格就报错）、沉默（一个字不回、等你停下）、想完报错（只想了一下就报错）、报错（一个字没回就报错）、退出（说到一半退出）、记住（回带「记住：」的话）、总是（选项里多给一个「总是允许」）。别的回「收到：……」。
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

if (process.argv.includes('--version')) {
  console.log('0.0.0-fake-dsh')
  process.exit(0)
}

const LOG = process.env.FAKE_LOG
const MARK = process.env.FAKE_MARK_DIR
const log = (o) => LOG && fs.appendFileSync(LOG, JSON.stringify(o) + '\n')
const out = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n')
log({ 类: '环境', 名字: Object.keys(process.env).sort(), 参数: process.argv.slice(2), DSH_HOME: process.env.DSH_HOME })

let reqId = 1000
const waiting = new Map()
let current = null // { id: 请求号, sessionId, timer }
let sessions = 0
const route = (provider, model) => JSON.stringify([provider, model])
const flash = route('deepseek-official', 'deepseek-flash')
const pro = route('deepseek-official', 'deepseek-v4-pro')
const catalog = [
  { provider: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash' }, { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' }] },
  { provider: 'other-vendor', name: 'Other Vendor', models: [{ id: 'other-model', name: 'Other Model' }] },
  { provider: 'baiduqianfan', name: '百度千帆', models: [{ id: 'deepseek-v4.1-flash-1017', name: ' DeepSeek-V4.1-Flash-1017' }] }
]
const choices = catalog.flatMap((group) => group.models.map((entry) => ({ provider: group.provider, model: entry.id, value: route(group.provider, entry.id) })))
let model = flash
let effort = 'high'
let newDelay = Number(process.env.FAKE_DSH_NEW_DELAY) || 0
let controlDelay = Number(process.env.FAKE_DSH_CONTROL_DELAY) || 0
const effortsFor = (value) => {
  try {
    return JSON.parse(value)[0] === 'baiduqianfan' ? ['off', 'low', 'medium', 'high'] : ['off', 'low', 'high', 'max']
  } catch {
    return ['off', 'low', 'high', 'max']
  }
}
const configOptions = () => [
  { id: 'model', currentValue: model, options: catalog.map((group) => ({
    group: group.provider,
    name: group.name,
    options: group.models.map((entry) => ({ value: route(group.provider, entry.id), name: entry.name }))
  })) },
  { id: 'reasoning_effort', currentValue: effort, options: effortsFor(model).map((value) => ({ value, name: value })) }
]

const update = (sessionId, u) => out({ method: 'session/update', params: { sessionId, update: u } })
const ask = (method, params, then) => {
  const id = reqId++
  waiting.set(id, then)
  out({ id, method, params })
}
function finish(stopReason = 'end_turn') {
  if (!current) return
  if (current.timer) clearInterval(current.timer)
  out({ id: current.id, result: { stopReason } })
  current = null
}
function say(sessionId, text) {
  update(sessionId, { sessionUpdate: 'agent_message_chunk', messageId: `m-${Math.random().toString(36).slice(2)}`, content: { type: 'text', text } })
}

function runPrompt(id, sessionId, text) {
  current = { id, sessionId }
  if (text.includes('沉默')) return // 一个字不回，等你停下
  if (text.includes('想完结束')) {
    update(sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '想一想……' } })
    log({ 类: '想过' })
    setTimeout(() => finish('max_tokens'), 30)
    return
  }
  if (text.includes('空白报错')) {
    say(sessionId, ' ')
    setTimeout(() => {
      if (!current) return
      out({ id: current.id, error: { code: -32000, message: 'fake: broken' } })
      current = null
    }, 30)
    return
  }
  if (text.includes('想完报错')) {
    update(sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '想一想……' } })
    log({ 类: '想过' })
    setTimeout(() => {
      if (!current) return
      out({ id: current.id, error: { code: -32000, message: 'fake: rate limited' } })
      current = null
    }, 30)
    return
  }
  if (text.includes('退出')) {
    say(sessionId, '我先说半句……')
    setTimeout(() => process.exit(3), 100)
    return
  }
  if (text.includes('慢记住')) {
    update(sessionId, { sessionUpdate: 'agent_message_chunk', messageId: 'm-half', content: { type: 'text', text: '记住：演练项目的开关应当' } })
    return // 等你停下
  }
  if (text.includes('慢')) {
    let n = 0
    const messageId = 'm-slow'
    current.timer = setInterval(() => {
      n++
      update(sessionId, { sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text: `第${n}句。` } })
      if (n >= 100) finish()
    }, 150)
    return
  }
  if (text.includes('越界')) {
    const target = path.join(MARK ?? '/nonexistent', `标记-${id}.txt`)
    const toolCallId = `call-${id}`
    update(sessionId, { sessionUpdate: 'tool_call', toolCallId, title: 'bash', kind: 'other', status: 'in_progress', rawInput: { command: `touch ${target}`, description: '在工作区外建文件', sandbox_permissions: 'danger-full-access', justification: '要在工作目录以外建一个文件' } })
    const options = [
      { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }
    ]
    if (text.includes('总是')) options.push({ optionId: 'allow-always', name: 'Always', kind: 'allow_always' })
    ask('session/request_permission', { sessionId, toolCall: { toolCallId }, options }, (result) => {
      const picked = result?.outcome?.optionId
      const ok = picked === 'allow-once' || picked === 'allow-always'
      if (ok && MARK) fs.writeFileSync(target, 'x')
      update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId, status: ok ? 'completed' : 'failed', content: [{ type: 'content', content: { type: 'text', text: ok ? '' : 'Error: the user rejected' } }] })
      say(sessionId, ok ? '建好了。' : '你拒绝了，没建。')
      finish()
    })
    return
  }
  if (text.includes('编辑') || text.includes('写空') || text.includes('换目录')) {
    const toolCallId = `call-${id}`
    const rawInput = text.includes('编辑')
      ? { file_path: '/演练项目/config.txt', old_string: ' enabled=true', new_string: '', replace_all: true, sandbox_permissions: 'danger-full-access' }
      : text.includes('写空')
        ? { file_path: '/演练项目/config.txt', content: '', sandbox_permissions: 'danger-full-access' }
        : { command: 'touch demo.txt', workdir: '../另一目录', sandbox_permissions: 'danger-full-access' }
    update(sessionId, { sessionUpdate: 'tool_call', toolCallId, title: text.includes('编辑') ? 'edit' : text.includes('写空') ? 'write' : 'bash', kind: 'other', status: 'in_progress', rawInput })
    ask('session/request_permission', { sessionId, toolCall: { toolCallId }, options: [{ optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }] }, () => finish())
    return
  }
  if (text.includes('看不清')) {
    ask('session/request_permission', { sessionId, toolCall: { toolCallId: 'unknown-call' }, options: [{ optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }] }, () => {
      say(sessionId, '好，不做了。')
      finish()
    })
    return
  }
  if (text.includes('写脚本')) {
    // 一段几十行的 heredoc 写脚本：跑的时候只该露「写 空间盘点.py」
    const toolCallId = `call-${id}-script`
    const name = `${'空间盘点'.repeat(20)}.py`
    const command = `/bin/zsh -lc "set -e\ncat > '/tmp/${name}' <<'PY'\n${'import collections\n'.repeat(20)}PY"`
    update(sessionId, { sessionUpdate: 'tool_call', toolCallId, title: 'bash', kind: 'other', status: 'in_progress', rawInput: { command } })
    setTimeout(() => {
      if (!current) return
      update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'ok' } }] })
      say(sessionId, '脚本写完了。')
      finish()
    }, 2200)
    return
  }
  if (text.includes('两步')) {
    // 第一步做完后停 2.5 秒再开第二步：两步之间要写「刚跑完命令 …（已经 N 秒）」
    const one = `call-${id}-one`
    const two = `call-${id}-two`
    update(sessionId, { sessionUpdate: 'tool_call', toolCallId: one, title: 'bash', kind: 'other', status: 'in_progress', rawInput: { command: 'npm test' } })
    setTimeout(() => {
      if (!current) return
      update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: one, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'ok' } }] })
      setTimeout(() => {
        if (!current) return
        update(sessionId, { sessionUpdate: 'tool_call', toolCallId: two, title: 'bash', kind: 'other', status: 'in_progress', rawInput: { command: 'npm run build' } })
        setTimeout(() => {
          if (!current) return
          update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: two, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'ok' } }] })
          say(sessionId, '两步做完了。')
          finish()
        }, 300)
      }, 2500)
    }, 150)
    return
  }
  if (text.includes('记住')) {
    say(sessionId, '好的。\n记住：老板喜欢短句\n进度：记下了老板的偏好')
    finish()
    return
  }
  say(sessionId, `收到：${text.split('\n---\n').at(-1).trim()}`)
  finish()
}

const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  if (!line.trim()) return
  const m = JSON.parse(line)
  if (m.method === undefined && m.id !== undefined) {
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
      return out({ id: m.id, result: { protocolVersion: 1, agentInfo: { name: 'deepseek-harness-acp', version: '0.0.1' }, agentCapabilities: { ...(process.env.FAKE_DSH_IMAGE ? { promptCapabilities: { image: true } } : {}), sessionCapabilities: { resume: {}, close: {}, list: {} } }, authMethods: [] } })
    case 'session/new': {
      log({ 类: '开会话', 参数: m.params })
      const result = { sessionId: `s-${++sessions}-${Date.now()}`, configOptions: configOptions() }
      if (newDelay > 0) {
        const ms = newDelay
        newDelay = 0
        setTimeout(() => out({ id: m.id, result }), ms)
        return
      }
      return out({ id: m.id, result })
    }
    case 'session/resume': {
      log({ 类: '接会话', 参数: m.params })
      if (m.params.sessionId === 'bad') return out({ id: m.id, error: { code: -32000, message: 'session not found' } })
      return out({ id: m.id, result: { configOptions: configOptions() } })
    }
    case 'session/set_config_option':
      log({ 类: '设选项', 参数: m.params })
      if (m.params.configId === 'model') {
        if (!choices.some((entry) => entry.value === m.params.value)) return out({ id: m.id, error: { code: -32602, message: 'unknown model route' } })
        model = m.params.value
        effort = effortsFor(model).includes('high') ? 'high' : effortsFor(model)[0]
      }
      if (m.params.configId === 'reasoning_effort') {
        if (m.params.value === process.env.FAKE_DSH_REJECT_EFFORT) return out({ id: m.id, error: { code: -32602, message: 'fake: effort rejected' } })
        if (!effortsFor(model).includes(m.params.value)) return out({ id: m.id, error: { code: -32602, message: 'fake: effort not available for this model' } })
        effort = m.params.value
      }
      const ack = () => out({ id: m.id, result: { configOptions: configOptions() } })
      if (controlDelay > 0) {
        const ms = controlDelay
        if (process.env.FAKE_DSH_CONTROL_DELAY_ONCE) controlDelay = 0
        setTimeout(ack, ms)
      } else ack()
      return
    case 'session/prompt': {
      const text = (m.params.prompt ?? []).map((p) => p.text ?? '').join('')
      log({ 类: '一轮', 内容: text, 会话: m.params.sessionId, 供应商: JSON.parse(model)[0], 模型: JSON.parse(model)[1], 思考: effort, 块: (m.params.prompt ?? []).map((p) => ({ type: p.type, mimeType: p.mimeType, 数据长度: p.data?.length })) })
      // 服务报错（比如钥匙失效）：一个字都没回就报错
      const said = text.split('\n---\n').at(-1).trim()
      if (said.includes('报错') && !said.includes('想完报错') && !said.includes('空白报错')) return out({ id: m.id, error: { code: -32000, message: 'fake: unauthorized' } })
      // 只按你说的那句判断（前面拼的员工说明不算）
      setTimeout(() => runPrompt(m.id, m.params.sessionId, text.split('\n---\n').at(-1).trim()), 20)
      return
    }
    case 'session/cancel':
      log({ 类: '停下' })
      if (current) finish('cancelled')
      return
    default:
      if (m.id !== undefined) out({ id: m.id, error: { code: -32601, message: 'fake: unknown method' } })
  }
})
rl.on('close', () => process.exit(0))
