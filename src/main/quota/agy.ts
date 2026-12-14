import type { 额度卡, 额度窗口 } from '../../shared/quota'
import type { ChildProcess } from 'node:child_process'
import { spawnProgram } from '../brains/locate'
import { agyEnv } from '../brains/agy'
import { killQuotaChild, trackQuotaChild } from './children'
import { whyOf } from './why'

// Antigravity 的额度：打开额度页时跑一次官方 `agy usage`（不花额度）。
// 真机 2026-12-06（agy 1.5.25，不在终端里跑）：一行一组，制表符分隔「组名 / 窗口说明 / 剩余% / UTC 刷新时间」，
//   Gemini Models\tWeekly Limit Remaining\t62%\t2026-12-13T08:29:06Z
//   Claude and GPT models\tFive Hour Limit Remaining\t100%\t1970-01-01T00:00:00Z（还没开始计时）
// 报的是剩余，直接用。它不报档位，这张卡不画档位标签（老板定的）。

export const AGY_LOGIN = '没登录：在终端里运行一次 agy，用 Google 账号登录'
const cannot = (why: string): 额度卡 => ({ 状态: '查不到', 为什么: `暂时查不到（${why}），下次打开再查` })
/** 和 agy 接头认「要登录」的说法一样。 */
const needsLogin = (s: string) =>
  /authentication required|not logged in|login required|unauthenticated|please log ?in|sign in/i.test(s.replace(/proxy[ -]authentication[ -]required/gi, ''))

/** 早于这个时间的刷新时间都不是真的（真机那组报 1970-01-01：还没开始计时）。 */
const EARLIEST_RESET = Date.parse('2000-01-01T00:00:00Z')

/** 英文数字的小时：agy 真机报的是「Five Hour」，不是数字。 */
const WORD_HOURS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  'twenty-four': 24
}

/** 窗口说明换成人话，顺带记窗口多长（组内排序用）：`Weekly Limit Remaining` → 每周、`Five Hour …` → 5 小时。 */
function periodOf(label: string): { 名: string; 分钟?: number } {
  if (/weekly/i.test(label)) return { 名: '每周', 分钟: 10080 }
  if (/daily/i.test(label)) return { 名: '每天', 分钟: 1440 }
  const h = /(\d+)\s*-?\s*hours?/i.exec(label)
  if (h) return { 名: `${Number(h[1])} 小时`, 分钟: Number(h[1]) * 60 }
  const word = /\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty-four)\s*-?\s*hours?\b/i.exec(label)
  const n = word ? WORD_HOURS[word[1]!.toLowerCase()] : undefined
  if (n) return { 名: `${n} 小时`, 分钟: n * 60 }
  return { 名: label.replace(/\s*(limit\s*)?remaining\s*$/i, '').trim() || label }
}

/** 模型组名换成中文好懂的说法；认不出的组名照原样，不乱译。 */
function groupOf(group: string): string {
  const g = group.trim()
  if (!g) return ''
  if (/claude/i.test(g) && /gpt|openai/i.test(g)) return 'Claude 和 GPT 模型'
  if (/gemini/i.test(g)) return 'Gemini 模型'
  if (/claude/i.test(g)) return 'Claude 模型'
  if (/gpt|openai/i.test(g)) return 'GPT 模型'
  return g
}

/** R7 拆 `agy usage` 的输出；认不出的行不算。多于一组时窗口名带组名。
 *  刷新时间 1970-01-01（还没开始计时）当它没报刷新时间：照它报的剩余显示，别画成「已过刷新时间」。 */
export function parseAgyUsage(out: string): 额度窗口[] {
  const rows: Array<{ group: string; period: string; 长?: number; left: number; reset?: number }> = []
  for (const raw of out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split(/\r?\n/)) {
    const cells = raw.split('\t').map((c) => c.trim())
    if (cells.length < 4) continue
    const left = /^(\d{1,3}(?:\.\d+)?)%$/.exec(cells[2] ?? '')
    if (!left) continue
    const p = periodOf(cells[1] ?? '')
    const ms = Date.parse(cells[3] ?? '')
    rows.push({ group: cells[0] ?? '', period: p.名, ...(p.分钟 !== undefined ? { 长: p.分钟 } : {}), left: Number(left[1]), ...(Number.isFinite(ms) && ms >= EARLIEST_RESET ? { reset: ms } : {}) })
  }
  // 同一组排在一起（组按它报的顺序），组内短的窗口在前：5 小时在每周前面
  const byGroup = new Map<string, typeof rows>()
  for (const r of rows) {
    const list = byGroup.get(r.group) ?? []
    list.push(r)
    byGroup.set(r.group, list)
  }
  const ordered = [...byGroup.values()].flatMap((list) => list.sort((x, y) => (x.长 ?? Infinity) - (y.长 ?? Infinity)))
  return ordered.map((r) => ({
    名: ordered.length > 1 && r.group ? `${groupOf(r.group)} · ${r.period}` : r.period,
    剩: r.left,
    ...(r.reset !== undefined ? { 刷新于: r.reset } : {})
  }))
}

/** 跑一次 `agy usage`。到点不等它自己退：先请它退，300 毫秒不走就强制收掉，页面马上拿到「没回话」。 */
export function queryAgy(program: string, env: NodeJS.ProcessEnv, opts: { timeoutMs: number; now: () => number }): Promise<额度卡> {
  return new Promise((resolve) => {
    let done = false
    let child: ChildProcess | undefined
    let stdout = ''
    let stderr = ''
    const finish = (card: 额度卡) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(card)
    }
    const timer = setTimeout(() => {
      if (done) return
      done = true
      killQuotaChild(child)
      resolve(cannot('agy usage 没回话'))
    }, opts.timeoutMs)
    const collect = (into: 'out' | 'err') => (d: Buffer) => {
      if (into === 'out') {
        if (stdout.length < 1024 * 1024) stdout += String(d)
      } else if (stderr.length < 1024 * 1024) stderr += String(d)
    }
    try {
      child = spawnProgram(program, ['usage'], { env: agyEnv(env), stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' })
      trackQuotaChild(child)
    } catch {
      finish(cannot('agy 没起来'))
      return
    }
    child.stdout?.on('data', collect('out'))
    child.stderr?.on('data', collect('err'))
    child.on('error', (err) => {
      if (done) return
      done = true
      clearTimeout(timer)
      const code = (err as NodeJS.ErrnoException).code
      resolve(cannot(code === 'ENOENT' ? 'agy 没起来' : whyOf('agy usage', err)))
    })
    child.on('close', (code, signal) => {
      if (done) return
      done = true
      clearTimeout(timer)
      const 窗口 = parseAgyUsage(stdout)
      if (窗口.length) {
        // 不画档位标签（老板 2026-12-06 定 A）：agy usage 不报档位，不显示就永远不会显示错
        resolve({ 状态: '有数', 窗口, 来源: '查的', 时刻: opts.now() })
        return
      }
      const said = `${stdout}\n${stderr}`
      if (needsLogin(said)) {
        resolve({ 状态: '没登录', 怎么登: AGY_LOGIN })
        return
      }
      if (signal) return resolve(cannot('agy usage 没回话'))
      const first = stderr.trim()
      resolve(cannot(code && first ? whyOf('agy usage', first) : 'agy usage 没报额度'))
    })
  })
}
