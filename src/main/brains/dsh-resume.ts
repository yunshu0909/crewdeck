import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { readProtocolLines } from '../lines'
import { brainEnv } from './locate'

/**
 * DeepSeek Harness 接旧会话没接上时怎么办。
 *
 * 旧会话里记的模型下架了，DeepSeek Harness 就拒绝接回整段会话（它的原话藏在报错详情里：
 * `pi-ai provider "baiduqianfan" has no configured model "deepseek-v4.1-flash-1017"`，外面只看得到 Internal error），
 * 在面板换模型也没用：换模型要先接上会话。
 *
 * 这里另起一个临时 DeepSeek Harness 把会话改好：只给它一层占位配置（不带桌面层和 Crewdeck 覆盖层），把旧模型和要换去的模型各登记一个空壳
 * （不带钥匙、不联网，地址是不存在的；凭据指向一个不存在的文件，官方两条通道关掉，不会拿用户的凭据去问官方目录），接上旧会话、把模型改成要换去的那个、关掉。会话里记的模型改好后，
 * 正常进程就能照常接回原来的对话，再照面板选的模型设一遍。临时进程和占位文件用完就收掉。
 */

export type DshRoute = { provider: string; model: string }

const GONE = /^pi-ai provider "([^"]+)" has no configured model "([^"]+)"$/
const PART = /^[A-Za-z0-9@][A-Za-z0-9@._:/-]{0,127}$/
// 真机修+接约 6–10 秒；比升级首轮外层的 30 秒短，留出修不过来再新开一段的余量
const REPAIR_TIMEOUT_MS = 20000
/** 收尾时等临时进程自己退多久，过了就强杀（它退了，会话锁才一定放开）。 */
const EXIT_GRACE_MS = 2000
/** 临时进程的凭据路径：故意指向不存在的文件。 */
const NO_CREDENTIALS = '/nonexistent/crewdeck-repair-no-credentials.yaml'
const TESTING = process.env.CREWDECK_TEST === '1' || !!process.env.VITEST

/** 接不上的原因是「这段会话没了」或「会话里的模型下架了」（修不过来时）：这两种都可以新开一段带交接，别的报错照报。
 *  Crewdeck 的存档号只来自本地的 ACP 主会话，子代理不会写进这里。 */
export function resumeGone(err: unknown, sessionId: string | undefined): boolean {
  const message = (err as Error).message.replace(/^Invalid params: /, '')
  return /^session not found$/i.test(message) || message === `session is not resumable: ${sessionId}` || !!delistedRoute(err)
}

/** 接会话的报错是不是「会话里记的模型已经不在配置里」；是就返回那个旧模型。 */
export function delistedRoute(err: unknown): DshRoute | undefined {
  const details = (err as { details?: { details?: unknown } } | undefined)?.details?.details
  const m = typeof details === 'string' ? GONE.exec(details.trim()) : null
  if (!m || !PART.test(m[1]!) || !PART.test(m[2]!)) return undefined
  return { provider: m[1]!, model: m[2]! }
}

/** 占位配置：只登记模型名，接头地址不存在、没有钥匙；官方那家不走这一层，不用登记。 */
export function repairPatch(from: DshRoute, to: DshRoute, officials: string[]): string {
  const groups = new Map<string, string[]>()
  for (const r of [from, to]) {
    if (officials.includes(r.provider)) continue
    const list = groups.get(r.provider) ?? []
    if (!list.includes(r.model)) list.push(r.model)
    groups.set(r.provider, list)
  }
  const lines = [
    '# Crewdeck 临时生成：只为把旧会话里下架的模型改掉，用完即删；不带钥匙、不联网、不读用户凭据',
    '- id: credentials', '  config:', `    path: ${JSON.stringify(NO_CREDENTIALS)}`, '    watch: false',
    '- id: llm-deepseek', '  disabled: true',
    '- id: llm-deepseek-account', '  disabled: true',
    '- id: acp', '  config:', `    provider: ${JSON.stringify(to.provider)}`, `    model: ${JSON.stringify(to.model)}`,
    '- id: llm-pi-ai', '  config:', '    providers:'
  ]
  for (const [provider, models] of groups) {
    lines.push(`      ${JSON.stringify(provider)}:`, '        api: openai-completions', '        baseURL: "https://placeholder.invalid"', '        models:')
    for (const model of models) {
      lines.push(`          - id: ${JSON.stringify(model)}`, `            name: ${JSON.stringify(model)}`)
      // 旧会话可能记着某一档思考：旧模型的空壳各档都认，免得接会话时又因为档位被拒
      if (model === from.model && provider === from.provider) lines.push('            reasoningEfforts: { off: null, minimal: minimal, low: low, medium: medium, high: high, xhigh: xhigh, max: max }')
    }
  }
  return lines.join('\n') + '\n'
}

export interface RepairOptions {
  program: string
  env: NodeJS.ProcessEnv
  home: string
  /** 占位配置文件名前缀：每次修会话后面再加一个唯一号（几个员工、后台活同时修互不覆盖、互不误删），用完删。 */
  file: string
  sessionId: string
  cwd: string
  /** 要换去的模型，按先后试：面板选的、它设置里的默认。挑第一个不是下架那个、也不是官方的；都不行就不修。随后正常进程照面板选的再设一遍。 */
  targets: DshRoute[]
  /** 官方两条通道（按量、账号登录）：目录要联网带凭据，涉及它们的不修。 */
  officials: string[]
  /** 起了临时进程就报一声（关接头时一起收掉）。 */
  track?: (child: ReturnType<typeof spawn> | undefined) => void
}

/** 接会话的报错是模型下架：把旧会话里的模型改成 to，改成了返回给对话的一句话；
 *  不是这种报错、或任何一步不顺都返回 undefined，原样交回原来的报错处理。 */
export async function repairDelisted(err: unknown, o: RepairOptions): Promise<string | undefined> {
  const from = delistedRoute(err)
  const official = (r: DshRoute) => o.officials.includes(r.provider)
  // 下架的就是报错里那个，排除掉；官方的模型目录要联网带凭据才拿得到：涉及官方的不修，照接不上新开一段带交接
  const to = o.targets.find((t) => !official(t) && !(t.provider === from?.provider && t.model === from.model))
  if (!from || !to || official(from)) return undefined
  const file = `${o.file}-${randomUUID()}.yml`
  try {
    fs.writeFileSync(file, repairPatch(from, to, o.officials))
  } catch {
    fs.rmSync(file, { force: true })
    return undefined
  }
  const args = ['--profile', 'acp', '--patch', file]
  // 只给启动和找会话要用的几个变量：员工环境里你存的密钥等一概不带
  const base = brainEnv(o.env)
  // 测试替身（FAKE_ 开头）靠环境变量拿场景；只在测试进程里放行
  const keep = (k: string) => ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'USER'].includes(k) || (TESTING && k.startsWith('FAKE_'))
  const env = Object.fromEntries(Object.entries(base).filter(([k, v]) => v && keep(k)))
  const child = spawn(o.program, args, { env: { ...env, DSH_HOME: o.home }, stdio: ['pipe', 'pipe', 'ignore'] })
  o.track?.(child)
  const waiting = new Map<number, (m: Record<string, unknown>) => void>()
  let seq = 0
  let gone = false
  const finish = () => {
    gone = true
    for (const done of waiting.values()) done({ error: { message: 'exited' } })
    waiting.clear()
  }
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  child.on('exit', finish)
  child.on('error', finish)
  child.stdin.on('error', finish)
  readProtocolLines(child.stdout, (line) => {
    try {
      const m = JSON.parse(line) as Record<string, unknown>
      const done = typeof m.id === 'number' && m.method === undefined ? waiting.get(m.id) : undefined
      if (done) {
        waiting.delete(m.id as number)
        done(m)
      }
    } catch {
      // 不是协议行
    }
  }, finish)
  const call = (method: string, params: unknown) => new Promise<Record<string, unknown>>((resolve) => {
    if (gone) return resolve({ error: { message: 'exited' } })
    const id = ++seq
    waiting.set(id, resolve)
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
  const target = JSON.stringify([to.provider, to.model])
  const steps = async () => {
    if ((await call('initialize', { protocolVersion: 1, clientCapabilities: {} })).error) return false
    if ((await call('session/resume', { sessionId: o.sessionId, cwd: o.cwd, mcpServers: [] })).error) return false
    const set = await call('session/set_config_option', { sessionId: o.sessionId, configId: 'model', value: target })
    const opts = (set.result as { configOptions?: Array<{ id?: string; currentValue?: string }> } | undefined)?.configOptions
    const ok = !set.error && opts?.find((x) => x.id === 'model')?.currentValue === target
    // 关会话会放开会话锁；万一没关成，下面收尾会等进程退出（退出同样放锁）
    await call('session/close', { sessionId: o.sessionId })
    return ok
  }
  let timer: NodeJS.Timeout | undefined
  try {
    const ok = await Promise.race([steps(), new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), REPAIR_TIMEOUT_MS) })])
    return ok ? `原来用的模型 ${from.model} 已下架，已接回原来的对话，接着用现在的模型` : undefined
  } finally {
    clearTimeout(timer)
    finish() // 超时后它再回话也不再往里写
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.stdin.end()
        child.kill('SIGTERM')
      } catch {
        // 已经退出了
      }
      // 等它真退了再接会话；不肯退就强杀
      let force: NodeJS.Timeout | undefined
      await Promise.race([exited, new Promise<void>((resolve) => { force = setTimeout(resolve, EXIT_GRACE_MS) })])
      clearTimeout(force)
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
    o.track?.(undefined)
    fs.rmSync(file, { force: true })
  }
}
