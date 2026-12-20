#!/usr/bin/env node
// 第三方接入专用的假 Claude：支持 --version、auth status、--print 测试，以及最小的 stream-json 对话。
// 它会按 ANTHROPIC_MODEL 报原生模型名，并把自己收到的关键环境写进 FAKE_PROVIDER_ENV_LOG。
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import crypto from 'node:crypto'

const argv = process.argv.slice(2)
const envLog = process.env.FAKE_PROVIDER_ENV_LOG
if (envLog && argv[0] !== '--version' && argv[0] !== 'auth') {
  fs.appendFileSync(envLog, JSON.stringify({
    args: argv,
    disableBackground: process.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS,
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
  const gate = process.env.FAKE_PROVIDER_AUTH_GATE
  if (gate && fs.existsSync(gate)) {
    fs.writeFileSync(gate + '.waiting', '')
    const until = Date.now() + 10000
    while (fs.existsSync(gate) && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 20))
  }
  console.log(JSON.stringify({ loggedIn: process.env.FAKE_CLAUDE_LOGIN !== 'none', authMethod: 'claude.ai', subscriptionType: 'max' }))
  process.exit(0)
}

const native = process.env.ANTHROPIC_MODEL || 'claude-fake'
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n')

if (argv.includes('--print') || (argv.includes('-p') && argv.includes('json'))) {
  let input = ''
  process.stdin.on('data', (d) => { input += String(d) })
  process.stdin.on('end', async () => {
    if (argv.includes('-p')) {
      if (process.env.FAKE_PROVIDER_DRAFT_LOG) fs.appendFileSync(process.env.FAKE_PROVIDER_DRAFT_LOG, JSON.stringify({ input, cwd: process.cwd() }) + '\n')
      const wait = process.env.FAKE_PROVIDER_DRAFT_WAIT
      if (wait) {
        for (let i = 0; i < 300 && fs.existsSync(wait); i++) await new Promise(resolve => setTimeout(resolve, 50))
      }
      const fault = process.env.FAKE_PROVIDER_DRAFT_ERROR_FILE
      if (fault && fs.existsSync(fault)) {
        out({ type: 'result', is_error: true, result: fs.readFileSync(fault, 'utf8') })
        process.exit(0)
      }
    }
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
  // 仅第三方交互会话可按测试文件模拟慢回、无回应和模型不符，不记录消息或凭证。
  const scenario = process.env.ANTHROPIC_BASE_URL && process.env.FAKE_PROVIDER_SETTINGS_FILE
  const trace = event => { if (scenario) fs.appendFileSync(scenario + '.events', Date.now() + ' ' + event + '\n') }
  rl.on('line', async (line) => {
    let m
    try { m = JSON.parse(line) } catch { return }
    if (m.type === 'control_request') {
      const id = m.request_id
      const subtype = m.request?.subtype
      if (subtype === 'apply_flag_settings' && process.env.FAKE_PROVIDER_CONTROL_LOG) {
        fs.appendFileSync(process.env.FAKE_PROVIDER_CONTROL_LOG, JSON.stringify({ subtype, settings: m.request?.settings ?? null }) + '\n')
      }
      let applied = native
      if (subtype === 'get_settings' && scenario) {
        trace('get_settings')
        const test = JSON.parse(fs.readFileSync(scenario, 'utf8'))
        if (test.silent) return
        if (test.wait) {
          for (let i = 0; i < 300 && fs.existsSync(test.wait); i++) await new Promise(resolve => setTimeout(resolve, 50))
        }
        if (test.delay) await new Promise(resolve => setTimeout(resolve, test.delay))
        applied = test.model ?? native
        trace('reply')
      }
      const response = subtype === 'get_settings'
        ? { applied: { model: applied, effort: process.env.CLAUDE_CODE_EFFORT_LEVEL ?? 'high' }, effective: { model: native, effort: process.env.CLAUDE_CODE_EFFORT_LEVEL ?? 'high' } }
        : {}
      out({ type: 'control_response', response: { subtype: 'success', request_id: id, response } })
      return
    }
    if (m.type === 'user') {
      trace('user')
      init()
      const fault = process.env.FAKE_PROVIDER_TURN_ERROR_FILE
      if (fault && process.env.ANTHROPIC_BASE_URL && fs.existsSync(fault)) {
        return out({ type: 'result', subtype: 'success', is_error: true, session_id: session, result: fs.readFileSync(fault, 'utf8') })
      }
      const fix = process.env.FAKE_BRAIN_FIX_DRAFT
      if (fix && m.message?.content?.includes('【Crewdeck 自动检查】')) fs.mkdirSync(fix, { recursive: true })
      const dir = process.env.FAKE_PROVIDER_TASK_DIR
      const text = m.message?.content
      let reply = '收到'
      if (dir && typeof text === 'string') {
        if (text.startsWith('派出核对清单')) {
          const posts = path.join(dir, '活', '投稿')
          fs.mkdirSync(posts, { recursive: true })
          fs.writeFileSync(path.join(posts, 'check.json'), JSON.stringify({
            版本: 1, 操作: '派出', 标题: '核对清单', 交代: '请检查清单数量', 方式: '只读'
          }))
        } else if (text === '请检查清单数量') {
          const wait = path.join(dir, '等待核对')
          for (let i = 0; i < 300 && fs.existsSync(wait); i++) await new Promise(resolve => setTimeout(resolve, 50))
          reply = '清单中有七项。'
        } else if (text.includes('Crewdeck 内部轮') && text.includes('清单中有七项')) reply = '帮手已核实七项。'
      }
      const id = `msg_${crypto.randomUUID().slice(0, 8)}`
      out({ type: 'assistant', session_id: session, message: { id, role: 'assistant', model: native, content: [{ type: 'text', text: reply }] } })
      out({ type: 'result', subtype: 'success', is_error: false, session_id: session, result: '' })
    }
  })
  init()
}
