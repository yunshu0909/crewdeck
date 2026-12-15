import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { 显示窗口, 旧数还能看, 更新中文案 } from '../../src/shared/quota'
import { quotaOf, quotaPreview } from '../../src/main/quota'
import { setQuotaDir } from '../../src/main/quota/store'
import { 写旧数 } from '../../src/main/quota/last'
import { FAKE_CODEX, fakeEnv, until } from './brain-helpers'

// 问题池 #66：Codex、Antigravity 记住上次查到的额度；10 分钟内不重查、后台最多等 60 秒收程序、旧数不能带凭证。
// 假程序形状照 2026-12-06 真机；这个文件只测主进程和旧数，窗口怎么画在 tests/e2e/quota-settings.e2e.ts。

const FAKE_AGY = fileURLToPath(new URL('../fakes/fake-agy.mjs', import.meta.url))
/** 北京时间 2026-12-06 17:56（周日）。 */
const NOW = Date.parse('2026-12-06T17:56:00+08:00')
const bj = (s: string) => Date.parse(`${s}+08:00`)
const tmp = (tag: string) => fs.mkdtempSync(path.join(os.tmpdir(), `crewdeck-quota-last-${tag}-`))
afterEach(() => setQuotaDir(undefined))

/** 假 Codex / 假 agy + 这一轮的进程记号目录。 */
function fake(extra: Record<string, string> = {}) {
  const f = fakeEnv(extra)
  const pids = tmp('pids')
  const env: NodeJS.ProcessEnv = {
    ...f.env,
    CREWDECK_TEST: '1',
    CREWDECK_BRAIN_CODEX: FAKE_CODEX,
    CREWDECK_BRAIN_AGY: FAKE_AGY,
    FAKE_BRAIN_PIDS: pids
  }
  return { env, read: f.read, pids, dir: path.dirname(f.log) }
}

const 已收掉 = (dir: string) =>
  until(() => {
    if (!fs.existsSync(dir)) return true
    return fs.readdirSync(dir).every((pid) => {
      try {
        process.kill(Number(pid), 0)
        return false
      } catch {
        return true
      }
    })
  })
const 写了一笔 = (dir: string, 脑: 'codex' | 'agy') => fs.existsSync(path.join(dir, `${脑}.json`))

describe('旧数落盘：只存数字、刷新时间、查询时间、档位名', () => {
  it('Codex 成功查到后写进状态目录；重开先给出来；文件里没有账号、会话、令牌', async () => {
    const dir = tmp('save-codex')
    setQuotaDir(dir)
    const f = fake()
    const c = await quotaOf('codex', { env: f.env, now: () => NOW })
    expect(c.状态).toBe('有数')

    const text = fs.readFileSync(path.join(dir, 'codex.json'), 'utf8')
    expect(text).not.toMatch(/session|email|token|bearer|sk-/i)
    const saved = JSON.parse(text) as { 时刻: number; 档位?: string; 窗口: Array<Record<string, unknown>> }
    expect(saved.时刻).toBe(NOW)
    expect(saved.档位).toBe('Pro Lite')
    expect(saved.窗口).toHaveLength(1)
    expect(saved.窗口[0]).toMatchObject({ 名: '每周', 剩: 77 })
    expect(typeof saved.窗口[0]!.刷新于).toBe('number')

    // 重开 Crewdeck：内存没了，磁盘还在
    setQuotaDir(tmp('other'))
    setQuotaDir(dir)
    const p = quotaPreview('codex', { env: f.env, now: () => NOW + 1000 })
    expect(p.更新).toBe(false)
    expect(p.卡).toMatchObject({ 状态: '有数', 来源: '查的', 时刻: NOW, 档位: 'Pro Lite', 窗口: [{ 名: '每周', 剩: 77 }] })
  })

  it('Antigravity 不报档位、不报窗口长度也照样存、读回来；模型组名不落盘', async () => {
    const dir = tmp('save-agy')
    setQuotaDir(dir)
    const f = fake({ FAKE_AGY_LEFT: '62' })
    const c = await quotaOf('agy', { env: f.env, now: () => NOW })
    expect(c.状态).toBe('有数')
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'agy.json'), 'utf8')) as { 档位?: string; 窗口: Array<Record<string, unknown>> }
    expect(saved.档位).toBeUndefined()
    expect(saved.窗口[0]).toMatchObject({ 名: '每周', 剩: 62 })
    setQuotaDir(dir)
    const 读回 = quotaPreview('agy', { env: f.env, now: () => NOW + 1000 }).卡
    expect(读回).toMatchObject({ 状态: '有数', 窗口: [{ 名: '每周', 剩: 62 }] })
    expect(读回 && '档位' in 读回 ? 读回.档位 : undefined).toBeUndefined()
  })

  it('读坏、形状不对、时间超出 1970–2100：当没有这份旧数，照第一次查', () => {
    const dir = tmp('bad')
    const f = fake()
    const 坏文件 = [
      '{',
      JSON.stringify({ 时刻: NOW, 窗口: [] }),
      JSON.stringify({ 时刻: NOW, 窗口: [{ 名: '每周', 剩: 77, 刷新于: 99999999999999999 }] }),
      JSON.stringify({ 时刻: 1e20, 窗口: [{ 名: '每周', 剩: 77 }] }),
      JSON.stringify({ 时刻: NOW, 窗口: [{ 名: '<script>', 剩: 77 }] }),
      JSON.stringify({ 时刻: NOW, 窗口: [{ 名: '每周', 剩: '77' }] }),
      JSON.stringify({ 时刻: NOW, 档位: 42, 窗口: [{ 名: '每周', 剩: 77 }] })
    ]
    for (const text of 坏文件) {
      fs.writeFileSync(path.join(dir, 'codex.json'), text)
      setQuotaDir(dir)
      const p = quotaPreview('codex', { env: f.env, now: () => NOW })
      expect(p.卡).toBeUndefined()
      expect(p.更新).toBe(true)
    }
  })

  it('体检意见 13：旧版缓存里窗口名重了（丢过组名）：不当新数，重查把组名补回来', async () => {
    const dir = tmp('upgrade')
    setQuotaDir(dir)
    const future = NOW + 5 * 24 * 60 * 60 * 1000
    fs.writeFileSync(
      path.join(dir, 'agy.json'),
      JSON.stringify({
        时刻: NOW - 120_000,
        窗口: [
          { 名: '每周', 剩: 100, 刷新于: future },
          { 名: '5 小时', 剩: 100, 刷新于: future },
          { 名: '每周', 剩: 100, 刷新于: future },
          { 名: '5 小时', 剩: 100, 刷新于: future }
        ]
      })
    )
    const f = fake({ FAKE_AGY_FOUR: '1' })
    const p = quotaPreview('agy', { env: f.env, now: () => NOW })
    expect(p.卡?.状态).toBe('有数')
    expect(p.更新).toBe(true)

    const c = await quotaOf('agy', { env: f.env, now: () => NOW })
    expect(c.状态).toBe('有数')
    const names = c.状态 === '有数' ? c.窗口.map((w) => w.名) : []
    expect(names).toEqual(['Gemini 模型 · 5 小时', 'Gemini 模型 · 每周', 'Claude 和 GPT 模型 · 5 小时', 'Claude 和 GPT 模型 · 每周'])
  })

  it('过了刷新时间不显示旧百分比；多窗口只藏过期的那一个', () => {
    const dir = tmp('expired')
    const f = fake()
    fs.writeFileSync(
      path.join(dir, 'codex.json'),
      JSON.stringify({ 时刻: NOW - 3600_000, 档位: 'Pro Lite', 窗口: [{ 名: '每周', 剩: 77, 刷新于: NOW - 1000 }] })
    )
    setQuotaDir(dir)
    // 过了刷新时间也把窗口交出来（页面画空条），但旧百分比不显示；后台仍会更新
    const 过期 = quotaPreview('codex', { env: f.env, now: () => NOW })
    expect(过期.更新).toBe(true)
    expect(过期.卡).toMatchObject({ 状态: '有数', 窗口: [{ 名: '每周', 剩: 77, 刷新于: NOW - 1000 }] })
    expect(显示窗口(((过期.卡 as { 窗口: Array<{ 名: string; 剩: number; 刷新于?: number }> }).窗口[0]!), NOW, '查的')).toMatchObject({ 剩: null, 宽: 0 })

    fs.writeFileSync(
      path.join(dir, 'codex.json'),
      JSON.stringify({
        时刻: NOW - 3600_000,
        档位: 'Pro Lite',
        窗口: [
          { 名: '5 小时', 剩: 10, 刷新于: NOW - 1000 },
          { 名: '每周', 剩: 50, 刷新于: NOW + 3600_000 }
        ]
      })
    )
    setQuotaDir(dir)
    const p = quotaPreview('codex', { env: f.env, now: () => NOW })
    // 旧数已经超过 10 分钟：卡照给（还有窗口没过期），但要后台更新
    expect(p.更新).toBe(true)
    expect(p.卡 && 旧数还能看(p.卡, NOW)).toBe(true)
    const ws = p.卡?.状态 === '有数' ? p.卡.窗口 : []
    expect(显示窗口(ws[0]!, NOW, '查的')).toMatchObject({ 剩: null, 宽: 0, 刷新: '已过刷新时间，下次打开再查' })
    expect(显示窗口(ws[1]!, NOW, '查的')).toMatchObject({ 剩: '50', 刷新: /刷新$/ })
  })

  it('「上次查于 … · 更新中」照北京时间写，不是今天带日期', () => {
    expect(更新中文案(bj('2026-12-06T17:55:00'), NOW)).toBe('上次查于 17:55 · 更新中')
    expect(更新中文案(bj('2026-12-05T09:05:00'), NOW)).toBe('上次查于 12/5 09:05 · 更新中')
  })
})

describe('10 分钟：按最近一次尝试算，成功失败都算', () => {
  it('成功查过后 10 分钟内不再起程序，超过 10 分钟才重查', async () => {
    const f = fake()
    await quotaOf('codex', { env: f.env, now: () => NOW })
    const 启动数 = () => f.read().filter((r) => r.类 === '环境').length
    const n = 启动数()
    expect(await quotaOf('codex', { env: f.env, now: () => NOW + 540_000 })).toMatchObject({ 状态: '有数' })
    expect(启动数()).toBe(n)
    expect(await quotaOf('codex', { env: f.env, now: () => NOW + 601_000 })).toMatchObject({ 状态: '有数' })
    expect(启动数()).toBe(n + 1)
  })

  it('刚失败过也记一次尝试：60 秒内重开不起程序，超过才重试（失败不按 10 分钟锁）', async () => {
    const f = fake({ FAKE_CODEX_RATE: 'error' })
    expect((await quotaOf('codex', { env: f.env, now: () => NOW })).状态).toBe('查不到')
    const 启动数 = () => f.read().filter((r) => r.类 === '环境').length
    const n = 启动数()
    expect((await quotaOf('codex', { env: f.env, now: () => NOW + 30_000 })).状态).toBe('查不到')
    expect(启动数()).toBe(n)
    expect((await quotaOf('codex', { env: f.env, now: () => NOW + 61_000 })).状态).toBe('查不到')
    expect(启动数()).toBe(n + 1)
  })

  it('后台更新普通失败：10 分钟内重开仍显示还能看的旧数，不变成暂时查不到', async () => {
    const dir = tmp('fail-old')
    setQuotaDir(dir)
    const f = fake({ FAKE_AGY_LEFT: '62' })
    expect((await quotaOf('agy', { env: f.env, now: () => NOW })).状态).toBe('有数')
    expect((await quotaOf('agy', { env: { ...f.env, FAKE_AGY_USAGE_EMPTY: '1' }, now: () => NOW + 601_000 })).状态).toBe('查不到')
    // 失败后 1 秒重开：旧数还在、还能看，就直接给旧数、不再查
    const p = quotaPreview('agy', { env: f.env, now: () => NOW + 602_000 })
    expect(p.更新).toBe(false)
    expect(p.卡).toMatchObject({ 状态: '有数', 窗口: [{ 名: '每周', 剩: 62 }] })
  })

  it('普通失败时过期旧数也留着：不把「已过刷新时间」换成暂时查不到', async () => {
    const dir = tmp('fail-expired')
    fs.writeFileSync(
      path.join(dir, 'agy.json'),
      JSON.stringify({ 时刻: NOW - 3600_000, 窗口: [{ 名: '每周', 剩: 62, 刷新于: NOW - 1000 }] })
    )
    setQuotaDir(dir)
    const f = fake({ FAKE_AGY_USAGE_EMPTY: '1' })
    expect((await quotaOf('agy', { env: f.env, now: () => NOW })).状态).toBe('查不到')
    const p = quotaPreview('agy', { env: f.env, now: () => NOW + 1000 })
    expect(p.更新).toBe(false)
    expect(p.卡).toMatchObject({ 状态: '有数', 窗口: [{ 名: '每周', 剩: 62, 刷新于: NOW - 1000 }] })
    const w = p.卡?.状态 === '有数' ? p.卡.窗口[0]! : undefined
    expect(w && 显示窗口(w, NOW + 1000, '查的')).toMatchObject({ 剩: null, 宽: 0, 刷新: '已过刷新时间，下次打开再查' })
  })

  it('这次运行查过、尝试过期后按尝试起点算，不拿旧数的返回时刻赖掉更新', async () => {
    const dir = tmp('attempt-start')
    setQuotaDir(dir)
    const f = fake()
    await quotaOf('codex', { env: f.env, now: () => NOW })
    // 像查询花了 30 秒才回来：旧数的「结果时刻」比尝试起点新
    写旧数('codex', { 状态: '有数', 档位: 'Pro Lite', 窗口: [{ 名: '每周', 剩: 77, 刷新于: NOW + 86400_000 }], 来源: '查的', 时刻: NOW + 30_000 })
    const p = quotaPreview('codex', { env: f.env, now: () => NOW + 601_000 })
    expect(p.更新).toBe(true)
    const 启动数 = () => f.read().filter((r) => r.类 === '环境').length
    const n = 启动数()
    expect((await quotaOf('codex', { env: f.env, now: () => NOW + 601_000 })).状态).toBe('有数')
    expect(启动数()).toBe(n + 1)
  })

  it('quotaPreview：新数不更新；过了 10 分钟给旧数并要求后台更新', async () => {
    const f = fake()
    await quotaOf('codex', { env: f.env, now: () => NOW })
    expect(quotaPreview('codex', { env: f.env, now: () => NOW + 1000 }).更新).toBe(false)
    const stale = quotaPreview('codex', { env: f.env, now: () => NOW + 601_000 })
    expect(stale.更新).toBe(true)
    expect(stale.卡).toMatchObject({ 状态: '有数', 时刻: NOW })
  })
})

describe('旧数什么时候不能用', () => {
  it('没登录：显示怎么登，旧数文件删掉', async () => {
    const dir = tmp('logout')
    setQuotaDir(dir)
    const f = fake()
    expect((await quotaOf('agy', { env: f.env, now: () => NOW })).状态).toBe('有数')
    expect(写了一笔(dir, 'agy')).toBe(true)
    const c = await quotaOf('agy', { env: { ...f.env, FAKE_AGY_NO_LOGIN: '1' }, now: () => NOW + 601_000 })
    expect(c).toMatchObject({ 状态: '没登录' })
    expect(写了一笔(dir, 'agy')).toBe(false)
  })

  it('Codex 换成 API Key（没有订阅额度）：旧数作废', async () => {
    const dir = tmp('apikey')
    setQuotaDir(dir)
    const f = fake()
    expect((await quotaOf('codex', { env: f.env, now: () => NOW })).状态).toBe('有数')
    const c = await quotaOf('codex', { env: { ...f.env, FAKE_CODEX_APIKEY: '1' }, now: () => NOW + 601_000 })
    expect(c).toMatchObject({ 状态: '查不到', 作废旧数: true })
    expect(写了一笔(dir, 'codex')).toBe(false)
  })

  it('普通「查不到」保留旧数', async () => {
    const dir = tmp('keep')
    setQuotaDir(dir)
    const f = fake()
    await quotaOf('agy', { env: f.env, now: () => NOW })
    expect((await quotaOf('agy', { env: { ...f.env, FAKE_AGY_USAGE_EMPTY: '1' }, now: () => NOW + 601_000 })).状态).toBe('查不到')
    expect(写了一笔(dir, 'agy')).toBe(true)
  })

  it('程序卸载了：有旧数也不给卡、不起程序', () => {
    const dir = tmp('uninstalled')
    fs.writeFileSync(path.join(dir, 'codex.json'), JSON.stringify({ 时刻: NOW, 档位: 'Pro Lite', 窗口: [{ 名: '每周', 剩: 77 }] }))
    setQuotaDir(dir)
    const f = fake()
    delete f.env.CREWDECK_BRAIN_CODEX
    expect(quotaPreview('codex', { env: f.env, now: () => NOW })).toEqual({ 卡: { 状态: '没装' }, 更新: false })
  })

  it('本次运行里认出换了账号：旧数当场作废；新账号查询超时也不退回旧账号的数', async () => {
    const dir = tmp('account')
    const email = path.join(dir, 'email.txt')
    const rate = path.join(dir, 'rate.json')
    fs.writeFileSync(email, 'a@example.com')
    fs.writeFileSync(
      rate,
      JSON.stringify({ primary: { usedPercent: 23, windowDurationMins: 10080, resetsAt: Math.floor(NOW / 1000) + 4 * 86400 }, secondary: null, planType: 'prolite' })
    )
    setQuotaDir(dir)
    const f = fake({ FAKE_CODEX_EMAIL_FILE: email, FAKE_CODEX_RATE_FILE: rate })
    expect((await quotaOf('codex', { env: f.env, now: () => NOW })).状态).toBe('有数')
    expect(写了一笔(dir, 'codex')).toBe(true)

    // 换了账号，而且新账号的额度一直不回
    fs.writeFileSync(email, 'b@example.com')
    fs.writeFileSync(rate, 'hang')
    const c = await quotaOf('codex', { env: f.env, timeoutMs: 800, now: () => NOW + 601_000 })
    expect(c).toMatchObject({ 状态: '查不到' })
    expect(写了一笔(dir, 'codex')).toBe(false)
  })
})

describe('后台最长到点（测试里缩短）：有数没数、程序退不退都收掉', () => {
  it('Codex 不回话、还不理 SIGTERM：到点返回查不到，进程被强制收掉', async () => {
    const f = fake({ FAKE_CODEX_RATE: 'hang', FAKE_CODEX_IGNORE_TERM: '1' })
    const t0 = Date.now()
    const c = await quotaOf('codex', { env: f.env, timeoutMs: 800, now: () => NOW })
    expect(c).toEqual({ 状态: '查不到', 为什么: '暂时查不到（Codex 没回话），下次打开再查' })
    expect(Date.now() - t0).toBeLessThan(4000)
    await 已收掉(f.pids)
  })

  it('Antigravity 不回话、还不理 SIGTERM：到点返回查不到，进程被收掉', async () => {
    const f = fake({ FAKE_AGY_USAGE_HANG: '1' })
    const t0 = Date.now()
    const c = await quotaOf('agy', { env: f.env, timeoutMs: 800, now: () => NOW })
    expect(c).toEqual({ 状态: '查不到', 为什么: '暂时查不到（agy usage 没回话），下次打开再查' })
    expect(Date.now() - t0).toBeLessThan(4000)
    await 已收掉(f.pids)
  })

  it('Codex 里再套一层不理退出的进程：超时后整组收掉', async () => {
    const f = fake({ FAKE_CODEX_RATE: 'hang', FAKE_CODEX_IGNORE_TERM: '1', FAKE_CODEX_SPAWN_STUBBORN: '1' })
    const c = await quotaOf('codex', { env: f.env, timeoutMs: 800, now: () => NOW })
    expect(c).toEqual({ 状态: '查不到', 为什么: '暂时查不到（Codex 没回话），下次打开再查' })
    await 已收掉(f.pids)
  })

  it('Codex 先回了数、再赖着不退：数照常给，程序也要收掉', async () => {
    const f = fake({ FAKE_CODEX_IGNORE_TERM: '1' })
    const c = await quotaOf('codex', { env: f.env, timeoutMs: 800, now: () => NOW })
    expect(c).toMatchObject({ 状态: '有数', 窗口: [{ 名: '每周', 剩: 77 }] })
    await 已收掉(f.pids)
  })
})

it('离线保留已过期的数，不再启动程序', async () => {
  const { connectivity } = await import('../../src/main/connectivity')
  const { vi } = await import('vitest')
  setQuotaDir(tmp('offline'))
  const f = fake()
  const old = { 状态: '有数' as const, 来源: '查的' as const, 时刻: NOW, 窗口: [{ 名: '每周', 剩: 77, 刷新于: NOW + 60000 }] }
  写旧数('codex', old)
  const before = f.read().length
  const blocked = vi.spyOn(connectivity, 'blocked', 'get').mockReturnValue(true)
  try {
    const opts = { env: f.env, now: () => NOW + 86400000 }
    expect(quotaPreview('codex', opts)).toEqual({ 卡: old, 更新: false })
    expect(await quotaOf('codex', opts)).toEqual(old)
    expect(f.read()).toHaveLength(before)
  } finally { blocked.mockRestore() }
})
