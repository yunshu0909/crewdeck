#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

const args = process.argv.slice(2)
if (args[0] === '--version') {
  console.log('zcode 0.18.0')
  process.exit(0)
}

const flag = (name) => args[args.indexOf(name) + 1]
const prompt = args.find((arg) => arg.startsWith('--prompt='))?.slice('--prompt='.length) ?? flag('--prompt')
const text = prompt.split('\n')[prompt.startsWith('老板发来这句话：') ? 1 : 0]
const resume = args.includes('--resume') ? flag('--resume') : undefined
const data = process.env.ZCODE_DATA_BASE_DIR
// 照 ZCode 真实的一键模式：读 provider 配置里第一个有 personalModelIds 的供应商，新会话用它的第一个模型。
// 没有配置或读不到时用原来的默认，旧用例不受影响。
const configured = (() => {
  try {
    const file = process.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE
    if (!file) return undefined
    const config = JSON.parse(fs.readFileSync(file, 'utf8'))?.config
    const rules = config?.providerConfigRules?.providerRules
    if (!Array.isArray(rules)) return undefined
    const byId = new Map(rules.filter((r) => r && typeof r.providerId === 'string').map((r) => [r.providerId, r]))
    // 照 ZCode 新会话的选择顺序：供应商顺序 → 供应商里的模型顺序（modelOrder 优先于 personalModelIds）
    const order = [...(Array.isArray(config.providerOrder) ? config.providerOrder : []), ...byId.keys()]
    for (const id of order) {
      const rule = byId.get(id)
      if (!rule || rule.enabled === false || rule.config?.visibility === 'hidden') continue
      const ordered = Array.isArray(rule.config?.modelOrder) ? rule.config.modelOrder.filter((x) => typeof x === 'string' && x) : []
      const ids = Array.isArray(rule.config?.personalModelIds) ? rule.config.personalModelIds.filter((x) => typeof x === 'string' && x) : []
      const modelId = ordered[0] ?? ids[0]
      if (modelId) return { providerId: id, modelId }
    }
  } catch {
    // 读不到就当没有
  }
  return undefined
})()
const sessionId = resume ?? randomUUID()
const turnId = randomUUID()
const out = (type, payload, extra) => console.log(JSON.stringify({ type, sessionId, turnId, payload, ...extra }))
const tool = (kind, extra) => out('tool.updated', { kind, toolCallId: 'tool-1', ...extra })
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
// 「试写配置」：试着往这一轮拿到的 provider 配置和用户原配置各追加一个换行，用来看沙盒有没有拦住
let wroteProvider
let wroteOriginal
if (text === '试写配置') {
  try {
    fs.appendFileSync(process.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE, '\n')
    wroteProvider = true
  } catch {
    wroteProvider = false
  }
  if (process.env.FAKE_ORIGINAL_PROVIDER) {
    try {
      fs.appendFileSync(fs.realpathSync(process.env.FAKE_ORIGINAL_PROVIDER), '\n')
      wroteOriginal = true
    } catch {
      wroteOriginal = false
    }
  }
}
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({
  类: 'ZCode', args, cwd: process.cwd(), data, provider: process.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE,
  db: process.env.ZCODE_SESSION_DB_PATH, databaseAlias: process.env.ZCODE_SESSION_DB,
  pid: process.pid, sessionId, resume, text, prompt,
  modelId: configured?.modelId ?? 'deepseek-v4.1-flash-1017', providerId: configured?.providerId ?? 'baiduqianfan',
  ...(wroteProvider === undefined ? {} : { wroteProvider }),
  ...(wroteOriginal === undefined ? {} : { wroteOriginal })
}) + '\n')
if (text === '没选模型') {
  console.error('Error: Select a model before sending a message (traceId: synthetic)')
  process.exit(1)
}
if (text === '临时故障') {
  console.error('authorization: Bearer fake-secret-should-never-appear')
  process.exit(1)
}
const file = path.join(data, sessionId)
if (resume && !fs.existsSync(file)) {
  console.error('Session not found: ' + sessionId)
  process.exit(1)
}
process.on('SIGTERM', () => {
  if (text === '不理停止') return
  if (text === '没接上就停') process.exit(143)
  tool('error', { error: { category: 'cancelled' } })
  out('turn.completed', { resultType: 'cancelled' })
  process.exit(143)
})
if (text === '没接上就停') await wait(60000)
fs.mkdirSync(data, { recursive: true })
fs.writeFileSync(file, '')
out('turn.started', { messageId: '用户1' })
out('unknown.event', { headers: { authorization: 'fake-secret-should-never-appear' } })
if (text !== '无模型') out('session.updated', { type: 'model_request_started', providerId: configured?.providerId ?? 'baiduqianfan', modelId: configured?.modelId ?? 'deepseek-v4.1-flash-1017' })
out('model.streaming', { kind: 'reasoning_delta', assistantMessageId: 'assistant-1', delta: '这段不显示' })
const delta = (value, messageId = 'assistant-1', id = turnId) => ({ type: 'model.streaming', sessionId, turnId: id, payload: { kind: 'text_delta', assistantMessageId: messageId, delta: value } })
const split = JSON.stringify(delta('收到：'))
process.stdout.write(split.slice(0, 20))
await wait(25)
process.stdout.write(split.slice(20) + '\n')
tool('scheduled', { toolName: 'Bash', input: { command: 'cat 样本.txt' } })
tool('started', { toolName: 'Bash' })
if (text === '首轮停下' || text === '不理停止') await wait(60000)
tool('result', { result: { output: '样本' } })
if (text === '缺结束帧') process.exit(0)
console.log(JSON.stringify(delta(text)))
out('model.streaming', { kind: 'text_end', assistantMessageId: 'assistant-1' })
out('turn.completed', { resultType: 'success', response: '收到：' + text })
if (text === '两个内部回合') {
  out('turn.started', { messageId: '工具回执' }, { turnId: 'turn-2' })
  console.log(JSON.stringify(delta('第二段收尾', 'assistant-2', 'turn-2')))
  out('model.streaming', { kind: 'text_end', assistantMessageId: 'assistant-2' }, { turnId: 'turn-2' })
  out('turn.completed', { resultType: 'success' }, { turnId: 'turn-2' })
}
out('result', undefined, { response: text === '两个内部回合' ? '第二段收尾' : '收到：' + text })
