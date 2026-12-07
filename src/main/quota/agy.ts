import { spawn } from 'node:child_process'
import type { 额度卡, 额度窗口 } from '../../shared/quota'
import { agyEnv } from '../brains/agy'
import { killQuotaChild, trackQuotaChild } from './children'
import { whyOf } from './why'

// Antigravity 的额度：打开额度页时跑一次官方 `agy usage`（不花额度）。
// 真机 2026-12-06（agy 1.5.25，不在终端里跑）：一行一组，制表符分隔「组名 / 窗口说明 / 剩余% / UTC 刷新时间」，
//   Gemini Models\tWeekly Limit Remaining\t62%\t2026-12-13T08:29:06Z
// 报的是剩余，直接用。它不报档位，这张卡不画档位标签（老板定的）。

export const AGY_LOGIN = '没登录：在终端里运行一次 agy，用 Google 账号登录'
const cannot = (why: string): 额度卡 => ({ 状态: '查不到', 为什么: `暂时查不到（${why}），下次打开再查` })
/** 和 agy 接头认「要登录」的说法一样。 */
const needsLogin = (s: string) =>
  /authentication required|not logged in|login required|unauthenticated|please log ?in|sign in/i.test(s.replace(/proxy[ -]authentication[ -]required/gi, ''))

function periodOf(label: string): string {
  if (/weekly/i.test(label)) return '每周'
  if (/daily/i.test(label)) return '每天'
  const h = /(\d+)\s*-?\s*hours?/i.exec(label)
  if (h) return `${h[1]} 小时`
  return label.replace(/\s*(limit\s*)?remaining\s*$/i, '').trim() || label
}

/** R7 拆 `agy usage` 的输出；认不出的行不算。多于一组时窗口名带组名。 */
export function parseAgyUsage(out: string): 额度窗口[] {
  const rows: Array<{ group: string; period: string; left: number; reset?: number }> = []
  for (const raw of out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split(/\r?\n/)) {
    const cells = raw.split('\t').map((c) => c.trim())
    if (cells.length < 4) continue
    const left = /^(\d{1,3}(?:\.\d+)?)%$/.exec(cells[2] ?? '')
    if (!left) continue
    const ms = Date.parse(cells[3] ?? '')
    rows.push({ group: cells[0] ?? '', period: periodOf(cells[1] ?? ''), left: Number(left[1]), ...(Number.isFinite(ms) ? { reset: ms } : {}) })
  }
  return rows.map((r) => ({ 名: rows.length > 1 && r.group ? `${r.group} · ${r.period}` : r.period, 剩: r.left, ...(r.reset !== undefined ? { 刷新于: r.reset } : {}) }))
}

/** 跑一次 `agy usage`。到点不等它自己退：先请它退，300 毫秒不走就强制收掉，页面马上拿到「没回话」。 */
export function queryAgy(program: string, env: NodeJS.ProcessEnv, opts: { timeoutMs: number; now: () => number }): Promise<额度卡> {
  return new Promise((resolve) => {
    let done = false
    let child: ReturnType<typeof spawn> | undefined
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
      child = spawn(program, ['usage'], { env: agyEnv(env), stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' })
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
