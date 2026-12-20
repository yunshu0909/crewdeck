#!/usr/bin/env node
// 假 DeepSeek Harness：照 `dsh --profile acp` 的格式（ACP v1，一行一条 JSON-RPC）说话，给测试用。
// 关键词：越界（先报一条命令，再要提权）、看不清（要提权但对不上任何先报的工具调用）、慢（慢慢说，等取消）、
// 想完结束（只想不说、到上限结束）、空白报错（只回一个空格就报错）、沉默（一个字不回、等你停下）、想完报错（只想了一下就报错）、报错（一个字没回就报错）、退出（说到一半退出）、记住（回带「记住：」的话）、总是（选项里多给一个「总是允许」）。别的回「收到：……」。
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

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

if (process.argv.includes('--version')) {
  // FAKE_DSH_VERSION_DELAY：查版本慢（「叫醒」在 initialize 回来时就该打勾，不等它）
  if (Number(process.env.FAKE_DSH_VERSION_DELAY)) await new Promise((r) => setTimeout(r, Number(process.env.FAKE_DSH_VERSION_DELAY)))
  console.log('0.0.0-fake-dsh')
  process.exit(0)
}
// --dump-config：照真机的样子打出整份配置（YAML，一项一个 `- id:`），里面「默认模型」那一项照 FAKE_DSH_DEFAULT_FILE（JSON：provider、model、reasoningEffort）；
// 没给就是官方 deepseek-flash。FAKE_DSH_DESKTOP_ONLY 指桌面层路径：进程启动时没真的带上这一层，就只认官方、也不读 FAKE_DSH_DEFAULT_FILE，
// 用来模拟「旧进程还没有千帆」。FAKE_DSH_RESUME_NO_CONFIG_FILE：这个文件在时，恢复会话不回目录（模拟回执缺目录）。
// FAKE_DSH_DUMP_FAIL=1 打不出来（报错退出）。
const DESKTOP_ONLY = process.env.FAKE_DSH_DESKTOP_ONLY
const patchArgs = process.argv.flatMap((x, i) => (process.argv[i - 1] === '--patch' ? [x] : []))
const desktopMissing = !!DESKTOP_ONLY && !(patchArgs.includes(DESKTOP_ONLY) && fs.existsSync(DESKTOP_ONLY))
if (process.argv.includes('--dump-config')) {
  if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ 类: '读配置', 参数: process.argv.slice(2) }) + '\n')
  if (process.env.FAKE_DSH_DUMP_FAIL === '1') {
    process.stderr.write('fake: dump failed\n')
    process.exit(2)
  }
  // FAKE_DSH_DUMP_DELAY：慢慢打（毫秒），测读的这一会儿关掉接头、或读到一半桌面层才出现
  const wait = Number(process.env.FAKE_DSH_DUMP_DELAY) || 0
  if (wait) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait)
  const file = process.env.FAKE_DSH_DEFAULT_FILE
  const d = !desktopMissing && file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { provider: 'deepseek-official', model: 'deepseek-flash' }
  process.stdout.write([
    '# == @deepseek-ai/dsh-base',
    '- id: llm-pi-ai',
    "  name: '@deepseek-ai/dsh-llm-pi-ai'",
    '  config:',
    '    apiKeyEnv: FAKE_PROVIDER_API_KEY',
    '    maxTokens: 8192',
    '- id: agent-default-model',
    "  name: '@deepseek-ai/dsh-agent-default-model'",
    '  config:',
    `    provider: ${d.provider}`,
    `    model: ${d.model}`,
    ...(d.reasoningEffort ? [`    reasoningEffort: ${d.reasoningEffort}`] : []),
    '- id: acp',
    "  name: '@deepseek-ai/dsh-acp'",
    '  config:',
    '    provider: deepseek-official',
    '    model: deepseek-v4-flash',
    ''
  ].join('\n'))
  process.exit(0)
}

const LOG = process.env.FAKE_LOG
const MARK = process.env.FAKE_MARK_DIR
const log = (o) => LOG && fs.appendFileSync(LOG, JSON.stringify(o) + '\n')
const out = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n')
log({ 类: '环境', 名字: Object.keys(process.env).sort(), 参数: process.argv.slice(2), DSH_HOME: process.env.DSH_HOME })

// FAKE_DSH_DELISTED_FILE：JSON {sessionId, provider, model}——这段会话记的模型已经下架。和真机一样：不带占位配置就拒绝接
// （外面只有 Internal error，原话在 data.details）；某层 --patch 里登记了这个模型就能接，把模型改走后删掉这个文件（会话改好了）。
// FAKE_DSH_REPAIR_FAIL=1：改模型这一步被拒。
const DELISTED = process.env.FAKE_DSH_DELISTED_FILE
const delistedFor = (sessionId) => {
  const d = DELISTED && fs.existsSync(DELISTED) ? JSON.parse(fs.readFileSync(DELISTED, 'utf8')) : undefined
  return d && d.sessionId === sessionId ? d : undefined
}
const placeholderLoaded = (d) => patchArgs.some((p) => {
  try {
    return fs.readFileSync(p, 'utf8').includes(JSON.stringify(d.model))
  } catch {
    return false
  }
})

let reqId = 1000
const waiting = new Map()
let current = null // { id: 请求号, sessionId, timer }
let starting = null // 收到了这句、还没开始这一轮：{ cancelled }；这段时间来的停下记在这里
let sessions = 0
const route = (provider, model) => JSON.stringify([provider, model])
const flash = route('deepseek-official', 'deepseek-flash')
const pro = route('deepseek-official', 'deepseek-v4-pro')
// FAKE_DSH_CATALOG_FILE：换一份供应商目录（每次现读：测出新模型、下架）
const builtinCatalog = [
  { provider: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash' }, { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' }] },
  { provider: 'other-vendor', name: 'Other Vendor', models: [{ id: 'other-model', name: 'Other Model' }] },
  { provider: 'baiduqianfan', name: '百度千帆', models: [{ id: 'deepseek-v4.1-flash-1017', name: ' DeepSeek-V4.1-Flash-1017' }] }
]
const catalogBase = () => process.env.FAKE_DSH_CATALOG_FILE && fs.existsSync(process.env.FAKE_DSH_CATALOG_FILE) ? JSON.parse(fs.readFileSync(process.env.FAKE_DSH_CATALOG_FILE, 'utf8')) : builtinCatalog
const catalogOf = () => {
  const base = catalogBase()
  // 进程启动时没带上桌面层：这个进程就看不到千帆那组（和真机一样，目录是启动时那层配置给的）
  return desktopMissing ? base.filter((group) => group.provider !== 'baiduqianfan') : base
}
const choicesOf = () => catalogOf().flatMap((group) => group.models.map((entry) => ({ provider: group.provider, model: entry.id, value: route(group.provider, entry.id) })))
const DEFAULT_MODEL = flash
const DEFAULT_EFFORT = 'high'
// 每条会话各记各的模型、等级：Crewdeck 问档位用的是另一条临时会话，不能把正在聊的那条带歪
const sessionState = new Map()
const stateOf = (sessionId) => {
  let s = sessionState.get(sessionId)
  if (!s) {
    s = { model: DEFAULT_MODEL, effort: DEFAULT_EFFORT }
    sessionState.set(sessionId, s)
  }
  return s
}
let newDelay = Number(process.env.FAKE_DSH_NEW_DELAY) || 0
let controlDelay = Number(process.env.FAKE_DSH_CONTROL_DELAY) || 0
// 收到这句到开始这一轮之间隔多久（默认 20 毫秒）；测试拉长它来看这段时间里点停下
const promptDelay = Number(process.env.FAKE_DSH_PROMPT_DELAY) || 20
const effortsFor = (value) => {
  try {
    const provider = JSON.parse(value)[0]
    if (provider === 'baiduqianfan') return ['off', 'low', 'medium', 'high']
    if (provider === 'deepseek-official') return ['off', 'low', 'high', 'max']
    return [] // 报不出档位的供应商
  } catch {
    return ['off', 'low', 'high', 'max']
  }
}
// FAKE_DSH_EFFORT_ERROR=供应商/模型：切到这个模型时报错（用来模拟问档位失败，和「它确实没有档位」区分开）
const routeMatches = (value, want) => {
  if (!want) return false
  try {
    const [provider, model] = JSON.parse(value)
    return want === `${provider}/${model}` || want === value
  } catch {
    return false
  }
}
const configOptions = (sessionId) => {
  const st = stateOf(sessionId)
  const efforts = effortsFor(st.model)
  return [
    { id: 'model', currentValue: st.model, options: catalogOf().map((group) => ({
      group: group.provider,
      name: group.name,
      options: group.models.map((entry) => ({ value: route(group.provider, entry.id), name: entry.name }))
    })) },
    // 真实的 DeepSeek Harness 对确实没有档位的模型干脆不报这一项
    ...(efforts.length ? [{ id: 'reasoning_effort', currentValue: st.effort, options: efforts.map((value) => ({ value, name: value })) }] : [])
  ]
}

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

function runPrompt(id, sessionId, text, prompt) {
  current = { id, sessionId }
  if (text === '后台步骤演练') {
    const verdict = prompt.match(/^结案文件：(.+)$/m)?.[1]
    if (!MARK || !verdict) return finish('refusal')
    const start = (toolCallId, title, rawInput) =>
      update(sessionId, { sessionUpdate: 'tool_call', toolCallId, title, kind: 'other', status: 'in_progress', rawInput })
    const end = (toolCallId, text) => update(sessionId, {
      sessionUpdate: 'tool_call_update', toolCallId, status: 'completed',
      ...(text ? { content: [{ type: 'content', content: { type: 'text', text } }] } : {})
    })
    const testJob = 'bash-0123456789abcdef'
    const reviewJob = 'bash-fedcba9876543210'
    update(sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '进度：演练思考文字' } })
    start('read', 'str_replace_editor', { command: 'view', path: '/演练项目/说明.txt' })
    const stages = [
      ['测试', () => start('test', 'bash', { command: 'cd "/演练项目" && npm test' })],
      ['读完', () => end('read')],
      ['测试转后台', () => end('test', `[still running after 600000ms; moved to background job ${testJob}]`)],
      ['接着读资料', () => start('read-more', 'read', { file_path: '/演练项目/另一份说明.txt' })],
      ['资料核对完', () => end('read-more')],
      ['查看测试', () => {
        start('poll-test', 'job_output', { job_id: testJob })
        end('poll-test', '(no new output)\n[status: running]')
        start('wait-test', 'job_output', { job_id: testJob, wait: true })
      }],
      ['审核', () => {
        end('wait-test', '测试通过\n[status: completed, exit code: 0]')
        start('review', 'bash', { command: 'cd "/演练项目" && python3 tools/review.py checkup 演练任务 2>&1 | tail -25', run_in_background: true })
        end('review', `started background job ${reviewJob}`)
        start('wait-review', 'job_output', { job_id: reviewJob, wait: true })
      }],
      ['等待', () => end('wait-review', '[status: completed, exit code: 0]')],
      ['主动报', () => {
        say(sessionId, '进度：已核对检查结果，正在改代码')
        start('edit', 'str_replace_editor', { command: 'str_replace', path: '/演练项目/代码.ts' })
      }],
      ['结束', () => {
        end('edit')
        fs.writeFileSync(verdict, JSON.stringify({ 版本: 1, 结案: '做完', 内容: '已核对测试', 结果: '演练核对完成' }))
        say(sessionId, '进度：检查和修改完成')
        finish()
      }]
    ]
    current.timer = setInterval(() => {
      const [stage, action] = stages[0] ?? []
      if (!stage || !fs.existsSync(path.join(MARK, '后台步骤-' + stage))) return
      stages.shift()
      action()
      log({ 类: '后台步骤', 阶段: stage })
    }, 40)
    return
  }
  if (text.includes('沉默')) return // 一个字不回，等你停下
  if (text.includes('只晚到')) {
    // 整轮唯一一段话在「结束」之后 80 毫秒才到
    const sid = sessionId
    finish()
    setTimeout(() => update(sid, { sessionUpdate: 'agent_message_chunk', messageId: 'm-only', content: { type: 'text', text: '唯一一句晚到了。' } }), 80)
    return
  }
  if (text.includes('晚到')) {
    // 新版 dsh 有时先回「这一轮结束」，最后一段话随后才到
    say(sessionId, '前面一句。')
    setTimeout(() => {
      const sid = sessionId
      finish()
      setTimeout(() => update(sid, { sessionUpdate: 'agent_message_chunk', messageId: 'm-last', content: { type: 'text', text: '最后一句晚到了。' } }), 20)
    }, 10)
    return
  }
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
  if (text.includes('中止读取')) {
    // 真实 DSH 的顺序：先报工具被中止（失败），再回整轮「已取消」
    const toolCallId = `call-${id}-read`
    update(sessionId, { sessionUpdate: 'tool_call', toolCallId, title: 'read', kind: 'other', status: 'in_progress', rawInput: { file_path: '/演练项目/说明.txt' } })
    if (current) current.cancelThen = () => {
      update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId, status: 'failed', content: [{ type: 'content', content: { type: 'text', text: 'Error: cancelled' } }] })
      finish('cancelled')
    }
    return // 等你停下
  }
  if (text.includes('分段汇报')) {
    // 说一句 → 跑一步 → 再说一句 → 跑一步 → 再说一句 → 停一会儿（第三步在跑）→ 收尾
    const s = sessionId
    const step = (n, command, delay, then) => {
      const toolCallId = `call-${id}-seg-${n}`
      update(s, { sessionUpdate: 'tool_call', toolCallId, title: 'bash', kind: 'other', status: 'in_progress', rawInput: { command } })
      current.timer = setTimeout(() => {
        if (!current) return
        update(s, { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'ok' } }] })
        then()
      }, delay)
    }
    say(s, '先看第一处。')
    setTimeout(() => step(1, 'npm test', 80, () => {
      if (!current) return
      say(s, '第一处看完了。')
      // 留一段只有流式正文、还没归档的时间：这段里第一步的摘要就该出来了
      setTimeout(() => step(2, 'npm run build', 80, () => {
        if (!current) return
        say(s, '第二处也看完了，还剩最后一处。')
        setTimeout(() => step(3, 'npm run lint', 1500, () => {
          if (!current) return
          say(s, '都看完了。')
          finish()
        }), 60)
      }), 1200)
    }), 60)
    return
  }
  if (text.includes('进度夹两步')) {
    // 两步之间只流出一句「进度：……」，还没归档时不能当成员工正文把上一段封口
    const s = sessionId
    const step = (n, command, delay, then) => {
      const toolCallId = `call-${id}-p-${n}`
      update(s, { sessionUpdate: 'tool_call', toolCallId, title: 'bash', kind: 'other', status: 'in_progress', rawInput: { command } })
      current.timer = setTimeout(() => {
        if (!current) return
        update(s, { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'ok' } }] })
        then()
      }, delay)
    }
    step(1, 'npm test', 80, () => {
      if (!current) return
      say(s, '进度：第一步跑完了，等第二步')
      setTimeout(() => step(2, 'npm run build', 80, () => {
        if (!current) return
        say(s, '两步都跑完了。')
        finish()
      }), 1200)
    })
    return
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
  if (text.includes('步骤种类')) {
    // 照真实 DSH 的字段：kind 固定 other，工具名放在 title；读、写、改、跑命令各来一步
    const calls = [
      { title: 'read', rawInput: { file_path: '/演练项目/读.txt' } },
      { title: 'write', rawInput: { file_path: '/演练项目/写.txt', content: '新内容' } },
      { title: 'edit', rawInput: { file_path: '/演练项目/改.txt', old_string: '旧', new_string: '新' } },
      { title: 'bash', rawInput: { command: 'ls' } }
    ]
    let i = 0
    const next = () => {
      if (!current) return
      if (i >= calls.length) {
        say(sessionId, '四步做完了。')
        finish()
        return
      }
      const c = calls[i++]
      const toolCallId = `call-${id}-kind-${i}`
      update(sessionId, { sessionUpdate: 'tool_call', toolCallId, title: c.title, kind: 'other', status: 'in_progress', rawInput: c.rawInput })
      setTimeout(() => {
        if (!current) return
        update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: '' } }] })
        next()
      }, 20)
    }
    next()
    return
  }
  if (text.includes('查看文件工具')) {
    // str_replace_editor 用同一个工具名报四种子命令；view 是读，另外三种是改。目标在 path
    const calls = [
      { command: 'view', path: '/演练项目/说明.txt' },
      { command: 'create', path: '/演练项目/新建.txt', file_text: '内容' },
      { command: 'str_replace', path: '/演练项目/替换.txt', old_str: '旧', new_str: '新' },
      { command: 'insert', path: '/演练项目/插入.txt', insert_line: 1, new_str: '一行' }
    ]
    let i = 0
    const next = () => {
      if (!current) return
      if (i >= calls.length) {
        say(sessionId, '编辑器四步做完了。')
        finish()
        return
      }
      const rawInput = calls[i++]
      const toolCallId = `call-${id}-editor-${i}`
      update(sessionId, { sessionUpdate: 'tool_call', toolCallId, title: 'str_replace_editor', kind: 'other', status: 'in_progress', rawInput })
      setTimeout(() => {
        if (!current) return
        update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: '' } }] })
        next()
      }, 20)
    }
    next()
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
      const sessionId = `s-${++sessions}-${Date.now()}`
      stateOf(sessionId)
      const result = { sessionId, configOptions: configOptions(sessionId) }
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
      const gone = delistedFor(m.params.sessionId)
      if (gone && !placeholderLoaded(gone)) return out({ id: m.id, error: { code: -32603, message: 'Internal error', data: { details: `pi-ai provider "${gone.provider}" has no configured model "${gone.model}"` } } })
      if (gone) stateOf(m.params.sessionId).model = route(gone.provider, gone.model)
      stateOf(m.params.sessionId)
      // 恢复会话的回执里没有目录（模拟旧会话接回来了、但没带配置）
      if (process.env.FAKE_DSH_RESUME_NO_CONFIG_FILE && fs.existsSync(process.env.FAKE_DSH_RESUME_NO_CONFIG_FILE)) return out({ id: m.id, result: {} })
      return out({ id: m.id, result: { configOptions: configOptions(m.params.sessionId) } })
    }
    case 'session/set_config_option': {
      log({ 类: '设选项', 参数: m.params })
      const st = stateOf(m.params.sessionId)
      const gone = m.params.configId === 'model' ? delistedFor(m.params.sessionId) : undefined
      if (gone && placeholderLoaded(gone)) {
        if (process.env.FAKE_DSH_REPAIR_FAIL === '1') return out({ id: m.id, error: { code: -32602, message: 'fake: repair rejected' } })
        fs.rmSync(DELISTED, { force: true })
        log({ 类: '修会话', 会话: m.params.sessionId, 改成: m.params.value, 占位: patchArgs.map((p) => fs.readFileSync(p, 'utf8')).at(-1) })
      }
      if (m.params.configId === 'model') {
        if (routeMatches(m.params.value, process.env.FAKE_DSH_EFFORT_ERROR)) return out({ id: m.id, error: { code: -32000, message: 'fake: probe failed' } })
        if (!choicesOf().some((entry) => entry.value === m.params.value)) return out({ id: m.id, error: { code: -32602, message: 'unknown model route' } })
        st.model = m.params.value
        st.effort = effortsFor(st.model).includes('high') ? 'high' : effortsFor(st.model)[0]
      }
      if (m.params.configId === 'reasoning_effort') {
        if (m.params.value === process.env.FAKE_DSH_REJECT_EFFORT) return out({ id: m.id, error: { code: -32602, message: 'fake: effort rejected' } })
        if (!effortsFor(st.model).includes(m.params.value)) return out({ id: m.id, error: { code: -32602, message: 'fake: effort not available for this model' } })
        st.effort = m.params.value
      }
      const ack = () => out({ id: m.id, result: { configOptions: configOptions(m.params.sessionId) } })
      if (controlDelay > 0) {
        const ms = controlDelay
        if (process.env.FAKE_DSH_CONTROL_DELAY_ONCE) controlDelay = 0
        setTimeout(ack, ms)
      } else ack()
      return
    }
    case 'session/prompt': {
      const text = (m.params.prompt ?? []).map((p) => p.text ?? '').join('')
      const st = stateOf(m.params.sessionId)
      log({ 类: '一轮', 内容: text, 会话: m.params.sessionId, 供应商: JSON.parse(st.model)[0], 模型: JSON.parse(st.model)[1], 思考: st.effort, 块: (m.params.prompt ?? []).map((p) => ({ type: p.type, mimeType: p.mimeType, 数据长度: p.data?.length })) })
      // 服务报错（比如钥匙失效）：一个字都没回就报错
      const said = text.split('\n---\n').at(-1).trim()
      if (said.includes('报错') && !said.includes('想完报错') && !said.includes('空白报错')) {
        // FAKE_DSH_TURN_ERROR 换这一轮服务报的原话（默认照旧）
        return out({ id: m.id, error: { code: -32000, message: process.env.FAKE_DSH_TURN_ERROR ?? 'fake: unauthorized' } })
      }
      // 只按你说的那句判断（前面拼的员工说明不算）
      const start = { cancelled: false }
      starting = start
      setTimeout(() => {
        if (starting === start) starting = null
        // 还没开始就被停下：这一轮一开始就按「被打断」结束（真程序收到停下也是马上回 cancelled）
        if (start.cancelled) {
          current = { id: m.id, sessionId: m.params.sessionId }
          return finish('cancelled')
        }
        runPrompt(m.id, m.params.sessionId, said, text)
      }, promptDelay)
      return
    }
    case 'session/close':
      log({ 类: '关会话', 会话: m.params.sessionId })
      return out({ id: m.id, result: {} })
    case 'session/cancel':
      log({ 类: '停下' })
      if (current?.cancelThen) {
        const then = current.cancelThen
        current.cancelThen = undefined
        then()
      } else if (current) finish('cancelled')
      else if (starting) starting.cancelled = true
      return
    default:
      if (m.id !== undefined) out({ id: m.id, error: { code: -32601, message: 'fake: unknown method' } })
  }
})
rl.on('close', () => process.exit(0))
