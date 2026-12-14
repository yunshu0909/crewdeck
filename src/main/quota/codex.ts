import { readProtocolLines } from '../lines'
import { version as crewdeckVersion } from '../../../package.json'
import { codex档位, codex窗口名, type 额度卡, type 额度窗口 } from '../../shared/quota'
import type { ChildProcess } from 'node:child_process'
import { brainEnv, spawnProgram } from '../brains/locate'
import { killQuotaChild, trackQuotaChild } from './children'
import { whyOf } from './why'

// Codex 的额度：打开额度页时起一次官方 `codex app-server`（和接头同一个正门），问 account/rateLimits/read（不花额度），
// 拿到就关掉。真机 2026-12-06：rateLimits.primary = { usedPercent: 23, windowDurationMins: 10080, resetsAt: 秒 }，secondary 为空，planType "prolite"。

type Json = Record<string, unknown>
const obj = (v: unknown): Json | undefined => (v && typeof v === 'object' ? (v as Json) : undefined)
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

export const CODEX_LOGIN = '没登录：在终端里运行一次 codex login 登录'
const NOT_SUBSCRIPTION = 'Codex 不是用 ChatGPT 账号登录的，没有订阅额度'
const cannot = (why: string, 作废旧数 = false): 额度卡 => ({
  状态: '查不到',
  为什么: `暂时查不到（${why}），下次打开再查`,
  ...(作废旧数 ? { 作废旧数: true as const } : {})
})

function windowOf(raw: unknown): 额度窗口 | undefined {
  const w = obj(raw)
  const used = num(w?.usedPercent)
  if (!w || used === undefined) return undefined
  const mins = num(w.windowDurationMins)
  const reset = num(w.resetsAt)
  return { 名: codex窗口名(mins), ...(mins !== undefined ? { 长: mins } : {}), 剩: 100 - used, ...(reset !== undefined ? { 刷新于: reset * 1000 } : {}) }
}

/** R9 只看 account/read：没登录、不是 ChatGPT 订阅登录的直接给卡；是订阅就返回 undefined 接着查额度。 */
export function codexLoginCard(accountReply: unknown): 额度卡 | undefined {
  const a = obj(accountReply)
  const account = obj(a?.account)
  if (!account) return a?.requiresOpenaiAuth === false ? cannot(NOT_SUBSCRIPTION, true) : { 状态: '没登录', 怎么登: CODEX_LOGIN }
  if (account.type !== undefined && account.type !== 'chatgpt') return cannot(NOT_SUBSCRIPTION, true)
  return undefined
}

/** account/read 和 account/rateLimits/read 的回答 → 一张卡（R6、R9）。 */
export function codexCard(accountReply: unknown, limitsReply: unknown, now: number): 额度卡 {
  const login = codexLoginCard(accountReply)
  if (login) return login
  const account = obj(obj(accountReply)?.account)
  const r = obj(obj(limitsReply)?.rateLimits)
  if (!r) return cannot('Codex 没报额度')
  const 窗口 = [windowOf(r.primary), windowOf(r.secondary)].filter((w): w is 额度窗口 => !!w)
  if (!窗口.length) return cannot('Codex 没报额度')
  窗口.sort((x, y) => (x.长 ?? Infinity) - (y.长 ?? Infinity))
  const 档位 = codex档位(r.planType) ?? codex档位(account?.planType)
  return { 状态: '有数', ...(档位 ? { 档位 } : {}), 窗口, 来源: '查的', 时刻: now }
}

/** 官方回复里的账号（只在本次运行的内存里比较，不落盘）。认不出就是 undefined。 */
export function accountKeyOf(accountReply: unknown): string | undefined {
  const email = obj(obj(accountReply)?.account)?.email
  return typeof email === 'string' && email.trim() ? email.trim() : undefined
}

/** 起一次 app-server 问额度；timeoutMs 内没问完算没回话。不管怎样结束都把进程关掉。 */
export function queryCodex(
  program: string,
  env: NodeJS.ProcessEnv,
  opts: { timeoutMs: number; now: () => number; onAccount?: (key: string | undefined) => void }
): Promise<额度卡> {
  return new Promise((resolve) => {
    let done = false
    let seq = 0
    const waiting = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void }>()
    let proc: ChildProcess | undefined
    const finish = (card: 额度卡) => {
      if (done) return
      done = true
      clearTimeout(timer)
      killQuotaChild(proc)
      resolve(card)
    }
    const timer = setTimeout(() => finish(cannot('Codex 没回话')), opts.timeoutMs)
    try {
      proc = spawnProgram(program, ['app-server'], { env: brainEnv(env), stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' })
      trackQuotaChild(proc)
    } catch {
      finish(cannot('Codex 没起来'))
      return
    }
    proc.on('error', () => finish(cannot('Codex 没起来')))
    proc.on('exit', () => finish(cannot('Codex 没起来')))
    proc.stdin?.on('error', () => finish(cannot('Codex 没起来')))
    proc.stderr?.on('data', () => undefined)
    readProtocolLines(proc.stdout!, (line) => {
      let m: Json
      try {
        m = JSON.parse(line) as Json
      } catch {
        return
      }
      const id = num(m.id)
      if (id === undefined || m.method !== undefined) return // 它主动发来的通知不管
      const w = waiting.get(id)
      if (!w) return
      waiting.delete(id)
      if (m.error) w.fail(new Error(String(obj(m.error)?.message ?? m.error)))
      else w.ok(m.result)
    }, () => finish(cannot('Codex 返回的额度信息读不出')))
    const write = (o: Json) => proc.stdin?.write(JSON.stringify(o) + '\n')
    const call = (method: string, params: Json) =>
      new Promise<unknown>((ok, fail) => {
        const id = ++seq
        waiting.set(id, { ok, fail })
        write({ id, method, params })
      })
    void (async () => {
      try {
        await call('initialize', { clientInfo: { name: 'crewdeck', title: 'Crewdeck', version: crewdeckVersion }, capabilities: null })
        write({ method: 'initialized', params: {} })
        const account = await call('account/read', {})
        opts.onAccount?.(accountKeyOf(account))
        const login = codexLoginCard(account)
        if (login) return finish(login)
        finish(codexCard(account, await call('account/rateLimits/read', {}), opts.now()))
      } catch (err) {
        finish(cannot(whyOf('Codex', err)))
      }
    })()
  })
}
