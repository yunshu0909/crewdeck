import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BRAIN_IDS, type BrainAccessRow, type BrainId } from '../../shared/types'
import { isBrain } from '../employees/format'
import { queryAgy } from '../quota/agy'
import { agyEnv } from './agy'
import { brainEnv, locateProgram } from './locate'
import { BrainRefresh, versionOf } from './refresh'
import { noteLoginStatus } from './login-status'
import { forgetLogin } from './wait'

const packages = {
  claude: '@anthropic-ai/claude-code',
  codex: '@openai/codex',
  dsh: '@deepseek-ai/dsh'
}
const test = process.env.CREWDECK_TEST === '1'

function programFor(name: BrainId) {
  if (test && !process.env['CREWDECK_BRAIN_' + name.toUpperCase()]) return
  try {
    return locateProgram(name)
  } catch {
    return
  }
}

// dsh 可能是 0.2.2-rc.5。预发布的数字段按数字比，正式版高于同号预发布，构建号不参与。
export function newer(next: string, current: string) {
  const pattern = /^(\d+)\.(\d+)\.(\d+)(?:-([\w-]+(?:\.[\w-]+)*))?(?:\+[\w.+-]+)?$/
  const a = pattern.exec(next)
  const b = pattern.exec(current)
  if (!a || !b) return false
  for (let i = 1; i <= 3; i++) {
    const diff = Number(a[i]) - Number(b[i])
    if (diff) return diff > 0
  }
  if (!a[4] || !b[4]) return !a[4] && !!b[4]
  const left = a[4].split('.')
  const right = b[4].split('.')
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const x = left[i]!
    const y = right[i]!
    if (x === y) continue
    if (/^\d+$/.test(x)) return /^\d+$/.test(y) && Number(x) > Number(y)
    return /^\d+$/.test(y) || x > y
  }
  return left.length > right.length
}

async function latest(id: BrainId): Promise<string | undefined> {
  try {
    if (test) {
      const file = process.env.CREWDECK_TEST_RELEASES
      return file && JSON.parse(fs.readFileSync(file, 'utf8'))[id]
    }
    // agy 沿用官方安装脚本的 Mac 清单。只取版本号，不执行清单里的地址或命令。
    const arch = process.arch === 'arm64' ? 'arm64' : 'amd64'
    const url = id === 'agy'
      ? `https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/darwin_${arch}.json`
      : 'https://registry.npmjs.org/' + packages[id].replace('/', '%2F') + '/latest'
    const response = await fetch(url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(8000) })
    if (!response.ok) return
    const data = await response.json() as { version?: unknown }
    if (typeof data.version === 'string' && data.version.length <= 80) return data.version
  } catch {
    // 新版源暂时不可用不影响本机版本与登录。
  }
}

function run(id: BrainId, program: string, args: string[], timeout = 10000) {
  const env = id === 'agy' ? agyEnv(process.env) : brainEnv(process.env, id)
  return new Promise<{ ok: boolean; output: string; error: string }>((resolve) => {
    const child = execFile(program, args, { env, timeout, maxBuffer: 1024 * 1024 }, (err, out, stderr) => {
      resolve({ ok: !err, output: out, error: err ? [err.code, err.killed && 'timeout', stderr, out].join(' ') : '' })
    })
    child.stdin?.end()
  })
}

async function installed(id: BrainId, program: string) {
  const result = await run(id, program, ['--version'])
  return result.ok ? versionOf(result.output) : undefined
}

// 沿用各接头的免发话检查，不读 Key 内容，也不改额度页的查询记录。
async function connection(id: BrainId, program: string): Promise<BrainAccessRow['connection']> {
  if (id === 'dsh') {
    const home = (test && process.env.CREWDECK_DSH_HOME) || path.join(os.homedir(), '.dsh')
    return fs.existsSync(path.join(home, '.credentials.yaml')) ? '已连接' : '未登录'
  }
  if (id === 'agy') {
    const card = await queryAgy(program, process.env, { timeoutMs: 15000, now: Date.now })
    return card.状态 === '有数' ? '已连接' : card.状态 === '没登录' ? '未登录' : '无法连接'
  }
  if (id === 'codex') {
    const result = await run(id, program, ['login', 'status'])
    if (result.ok) return '已连接'
    return /not logged in|login required/i.test(result.error) ? '未登录' : '无法连接'
  }
  const result = await run(id, program, ['auth', 'status', '--json'])
  const loggedIn = JSON.parse(result.output).loggedIn
  return loggedIn === true ? '已连接' : loggedIn === false ? '未登录' : '无法连接'
}

function failure(error: string) {
  if (/EACCES|EPERM|permission denied|not permitted|sudo/i.test(error)) return '没有权限更新这个程序。'
  if (/timeout|ETIMEDOUT/i.test(error)) return '升级超时，请稍后再试。'
  if (/network|ENOTFOUND|ECONN|EAI_AGAIN|fetch failed|offline/i.test(error)) return '连不上更新源，请检查网络。'
  if (/ENOSPC/i.test(error)) return '磁盘空间不够。'
  return '升级命令没能完成，请稍后再试。'
}

type UpdateRoute =
  | { via: 'chatgpt' | 'manual' }
  | { via: undefined; program: string; args: string[] }

// 用实际安装位置决定谁管更新。检查时和执行前各看一次，避免关窗期间或点升级前入口被换掉。
function updateRoute(id: BrainId, program: string): UpdateRoute {
  if (id === 'codex' && /\/ChatGPT\.app\//i.test(fs.realpathSync(program))) return { via: 'chatgpt' }
  if (id !== 'dsh') return { via: undefined, program, args: ['update'] }

  // 只用这份 dsh 对应的 bin/npm，并锁定全局安装目录，避免 npm 自己的 prefix 配置指向别处。
  const real = fs.realpathSync(program)
  const start = real.lastIndexOf('/lib/node_modules/@deepseek-ai/dsh/')
  if (start < 0) return { via: 'manual' }
  const prefix = real.slice(0, start) || '/'
  const npm = path.join(prefix, 'bin/npm')
  try {
    fs.accessSync(npm, fs.constants.X_OK)
    if (!fs.statSync(npm).isFile()) return { via: 'manual' }
  } catch {
    return { via: 'manual' }
  }
  return { via: undefined, program: npm, args: ['i', '-g', packages.dsh + '@latest', '--prefix', prefix] }
}

/** 主进程持有每一行；窗口只读快照，关窗不会松开升级占位。 */
export class BrainAccess {
  private rows: BrainAccessRow[] = BRAIN_IDS.map(id => ({ id }))
  constructor(private refresh: BrainRefresh, private inUse: (id: BrainId) => boolean) {}

  snapshot(action?: unknown, target?: unknown): BrainAccessRow[] {
    if (action === 'upgrade' && !isBrain(target)) throw new Error('不认识这家大脑')
    // #118 R6：在「大脑接入」点重试、检测、升级，立刻清掉记着的版本和登录
    if (action === 'check' || action === 'upgrade') forgetLogin(isBrain(target) ? target : undefined)
    for (const row of this.rows) {
      if (row.upgrading || row.checking) continue
      if (row.waiting && !this.inUse(row.id)) row.waiting = false
      if (action === 'check' && (!target || row.id === target)) void this.check(row)
      if (action === 'upgrade' && target === row.id && row.current && row.latest && !row.updateVia) {
        void this.upgrade(row, row.current)
      }
    }
    return this.rows.map(row => ({ ...row }))
  }

  private async check(row: BrainAccessRow) {
    const { id } = row
    const program = programFor(id)
    if (!program) {
      noteLoginStatus(id, '未安装')
      this.rows[this.rows.indexOf(row)] = { id, connection: '未安装' }
      return
    }
    const started = Date.now()
    row.checking = true
    const status = connection(id, program).catch(() => '无法连接' as const)
    try {
      row.updateVia = updateRoute(id, program).via
      if (row.updateVia) row.failure = undefined
      if (row.updateVia === 'chatgpt') row.latest = undefined
      const release = row.updateVia === 'chatgpt' ? undefined : latest(id)
      const previous = row.current
      row.current = await installed(id, program)
      if (previous !== row.current) {
        row.latest = undefined
        row.failure = undefined
      }
      const version = await release
      row.latest = version && row.current && newer(version, row.current) ? version : undefined
      if (!row.latest) row.failure = undefined
      row.connection = await status
      if (!row.current && row.connection === '已连接') row.connection = '无法连接'
    } catch {
      row.connection = '无法连接'
      row.latest = undefined
    } finally {
      noteLoginStatus(id, row.connection, started)
      row.checking = false
    }
  }

  private async upgrade(row: BrainAccessRow, before: string) {
    row.upgrading = true
    row.failure = undefined
    const { id } = row
    try {
      const program = programFor(id)
      if (!program) {
        row.failure = '找不到原来的程序，请检查安装。'
        return
      }
      // 页面可能已开了很久。别在外部已更新、甚至装了更高版本后又跑一次安装。
      const current = await installed(id, program)
      if (!current) {
        row.failure = '暂时读不到本机版本，请检查安装位置。'
        return
      }
      const route = updateRoute(id, program)
      row.updateVia = route.via
      if (route.via) {
        row.current = current
        if (route.via === 'chatgpt' || !row.latest || !newer(row.latest, current)) row.latest = undefined
        return
      }
      let error: string | undefined
      if (row.latest && newer(row.latest, current)) {
        const result = await run(id, route.program, route.args, 180000)
        if (!result.ok) error = failure(result.error)
      }
      const active = programFor(id)
      const stamp = this.refresh.stamp(id)
      const version = active && await installed(id, active)
      if (!version || !newer(version, before)) {
        row.failure = error ?? (version ? '版本没有变化，请检查安装位置。' : '暂时读不到升级后的版本。')
        return
      }
      this.refresh.opened(id, stamp, version)
      row.current = version
      if (row.latest && newer(row.latest, version)) {
        row.failure = error ?? '还没升到最新版本，请稍后再试。'
      } else {
        row.latest = undefined
      }
      row.waiting = this.inUse(id)
    } catch {
      row.failure = '升级没能完成，请检查安装位置。'
    } finally {
      row.upgrading = false
    }
  }
}
