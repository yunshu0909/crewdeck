#!/usr/bin/env node
// 第三方接入专用的假 Claude：支持 --version、auth status、--print 测试，以及最小的 stream-json 对话。
// 它会按 ANTHROPIC_MODEL 报原生模型名，并把自己收到的关键环境写进 FAKE_PROVIDER_ENV_LOG。
import fs from 'node:fs'
import readline from 'node:readline'
import crypto from 'node:crypto'

const argv = process.argv.slice(2)
const envLog = process.env.FAKE_PROVIDER_ENV_LOG
if (envLog && argv[0] !== '--version' && argv[0] !== 'auth') {
  fs.appendFileSync(envLog, JSON.stringify({
    args: argv,
    baseUrl: process.env.ANTHROPIC_BASE_URL ?? null,
    model: process.env.ANTHROPIC_MODEL ?? null,
    authToken: Boolean(process.env.ANTHROPIC_AUTH_TOKEN),
    apiKey: Boolean(process.env.ANTHROPIC_API_KEY),
    oauth: Boolean(process.env.CLAUDE_CODE_OAUTH_TOKEN),
    effort: process.env.CLAUDE_CODE_EFFORT_LEVEL ?? null,
    configDir: process.env.CLAUDE_CONFIG_DIR ?? null
  }) + '\n')
}

if (argv[0] === '--version') {
  console.log('2.1.999 (Claude Code)')
  process.exit(0)
}
if (argv[0] === 'auth' && argv[1] === 'status') {
  console.log(JSON.stringify({ loggedIn: process.env.FAKE_CLAUDE_LOGIN !== 'none', authMethod: 'claude.ai', subscriptionType: 'max' }))
  process.exit(0)
}

const native = process.env.ANTHROPIC_MODEL || 'claude-fake'
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n')

if (argv.includes('--print') || (argv.includes('-p') && argv.includes('json'))) {
  let input = ''
  process.stdin.on('data', (d) => { input += String(d) })
  process.stdin.on('end', () => {
    out({ type: 'result', subtype: 'success', is_error: false, result: input.includes('CREWDECK_OK') ? 'CREWDECK_OK' : process.env.FAKE_HANDOFF_BODY ?? 'OK' })
    process.exit(0)
  })
} else {
  const session = crypto.randomUUID()
  let inited = false
  const init = () => {
    if (inited) return
    inited = true
    out({ type: 'system', subtype: 'init', session_id: session, model: native, permissionMode: 'bypassPermissions', claude_code_version: '2.1.999', cwd: process.cwd() })
  }
  const rl = readline.createInterface({ input: process.stdin })
  rl.on('line', (line) => {
    let m
    try { m = JSON.parse(line) } catch { return }
    if (m.type === 'control_request') {
      const id = m.request_id
      const subtype = m.request?.subtype
      if (subtype === 'apply_flag_settings' && process.env.FAKE_PROVIDER_CONTROL_LOG) {
        fs.appendFileSync(process.env.FAKE_PROVIDER_CONTROL_LOG, JSON.stringify({ subtype, settings: m.request?.settings ?? null }) + '\n')
      }
      const response = subtype === 'get_settings'
        ? { applied: { model: native, effort: process.env.CLAUDE_CODE_EFFORT_LEVEL ?? 'high' }, effective: { model: native, effort: process.env.CLAUDE_CODE_EFFORT_LEVEL ?? 'high' } }
        : {}
      out({ type: 'control_response', response: { subtype: 'success', request_id: id, response } })
      return
    }
    if (m.type === 'user') {
      init()
      const fault = process.env.FAKE_PROVIDER_TURN_ERROR_FILE
      if (fault && process.env.ANTHROPIC_BASE_URL && fs.existsSync(fault)) {
        return out({ type: 'result', subtype: 'success', is_error: true, session_id: session, result: fs.readFileSync(fault, 'utf8') })
      }
      const id = `msg_${crypto.randomUUID().slice(0, 8)}`
      out({ type: 'assistant', session_id: session, message: { id, role: 'assistant', model: native, content: [{ type: 'text', text: '收到' }] } })
      out({ type: 'result', subtype: 'success', is_error: false, session_id: session, result: '' })
    }
  })
  init()
}
