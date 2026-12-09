import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { codex档位, codex窗口名, 刷新文案, 显示剩, 显示窗口, 来源行, 级别 } from '../../src/shared/quota'
import { claudeCard, noteClaudeRateLimit, parseRateLimitEvent } from '../../src/main/quota/claude'
import { codexCard } from '../../src/main/quota/codex'
import { parseAgyUsage } from '../../src/main/quota/agy'
import { setQuotaDir } from '../../src/main/quota/store'
import { quotaOf } from '../../src/main/quota'
import { ClaudeBrain } from '../../src/main/brains/claude'
import type { BrainEvent } from '../../src/main/brains/types'
import { FAKE_CODEX, fakeEnv, until } from './brain-helpers'

// 额度页（问题池 #62）：规则编号照计划 R1–R12；数据用真机 2026-12-06 看到的形状。

const FAKE_CLAUDE = fileURLToPath(new URL('../fakes/fake-claude.mjs', import.meta.url))
const FAKE_AGY = fileURLToPath(new URL('../fakes/fake-agy.mjs', import.meta.url))
/** 北京时间 2026-12-06 17:56（周日）。 */
const NOW = Date.parse('2026-12-06T17:56:00+08:00')
const bj = (s: string) => Date.parse(`${s}+08:00`)

/** 替身记下的进程号都不在了（被关掉了）。 */
const allGone = (dir: string) =>
  fs.readdirSync(dir).every((pid) => {
    try {
      process.kill(Number(pid), 0)
      return false
    } catch {
      return true
    }
  })
const tmpDir = (tag: string) => fs.mkdtempSync(path.join(os.tmpdir(), `crewdeck-quota-${tag}-`))
afterEach(() => setQuotaDir(undefined))

/** 真机 claude -p --output-format stream-json --verbose 每轮吐的那一行（监工 2026-12-06 看到的）。 */
const realClaudeEvent = {
  type: 'rate_limit_event',
  rate_limit_info: {
    status: 'allowed',
    resetsAt: 1796559600,
    rateLimitType: 'five_hour',
    unifiedWindows: {
      five_hour: { utilization: 0.3, resetsAt: 1796559600, status: 'allowed' },
      seven_day: { utilization: 0.05, resetsAt: bj('2026-12-12T16:00:00') / 1000, status: 'allowed' }
    }
  },
  session_id: 'x'
}

describe('显示规则', () => {
  it('R1 颜色按原值判：0 红、不到 20 橙、其余正常；显示往下取整，不到 1 写 <1', () => {
    expect(显示剩(100 - 23)).toBe('77')
    expect(显示剩(100 - 80.4)).toBe('19')
    expect(显示剩(100 - 99.6)).toBe('<1')
    expect(显示剩(100 - 100)).toBe('0')
    expect(显示剩(100 - 30.000000000000004)).toBe('70')
    expect(显示剩(105)).toBe('100')
    expect(显示剩(-30)).toBe('0')
    expect(级别(77)).toBe('正常')
    expect(级别(20)).toBe('正常')
    expect(级别(19.6)).toBe('快用完')
    expect(级别(0.4)).toBe('快用完')
    expect(级别(0)).toBe('用完')
    expect(级别(-3)).toBe('用完')
  })

  it('R2 刷新时间北京时间：今天写「今天 HH:MM」，别的天写「M/D 周X HH:MM」；UTC 晚上算北京第二天', () => {
    expect(刷新文案(bj('2026-12-06T20:20:00'), NOW)).toBe('今天 20:20')
    expect(刷新文案(bj('2026-12-12T16:00:00'), NOW)).toBe('12/12 周六 16:00')
    expect(刷新文案(Date.parse('2026-12-13T08:29:06Z'), NOW)).toBe('12/13 周日 16:29')
    // UTC 12/6 17:00 = 北京 12/7 01:00，不是今天
    expect(刷新文案(Date.parse('2026-12-06T17:00:00Z'), NOW)).toBe('12/7 周一 01:00')
  })

  it('R2 窗口那行：正常写「… 刷新」，用完写「已用完 · … 恢复」', () => {
    expect(显示窗口({ 名: '5 小时', 剩: 70, 刷新于: bj('2026-12-06T20:20:00') }, NOW)).toEqual({ 名: '5 小时', 剩: '70', 宽: 70, 级别: '正常', 刷新: '今天 20:20 刷新' })
    expect(显示窗口({ 名: '5 小时', 剩: 0, 刷新于: bj('2026-12-06T20:20:00') }, NOW)).toEqual({ 名: '5 小时', 剩: '0', 宽: 0, 级别: '用完', 刷新: '已用完 · 今天 20:20 恢复' })
    // 没报刷新时间：不写那一行，也不当成已经过了
    expect(显示窗口({ 名: '每周', 剩: 14.5 }, NOW)).toEqual({ 名: '每周', 剩: '14', 宽: 14.5, 级别: '快用完', 刷新: '' })
  })

  it('R3 记下的刷新时间已经过了：不猜剩多少，数字位「—」、条空着，写「已过刷新时间，等下次干活时报」', () => {
    expect(显示窗口({ 名: '5 小时', 剩: 0, 刷新于: bj('2026-12-06T12:00:00') }, NOW)).toEqual({ 名: '5 小时', 剩: null, 宽: 0, 级别: '正常', 刷新: '已过刷新时间，等下次干活时报' })
  })

  it('审核意见 3：当场查的窗口跨过刷新时刻，写「下次打开再查」，不叫你去干活', () => {
    expect(显示窗口({ 名: '每周', 剩: 50, 刷新于: bj('2026-12-06T12:00:00') }, NOW, '查的').刷新).toBe('已过刷新时间，下次打开再查')
  })

  it('R4 来源行：Claude「HH:MM 干活时报 · 非实时」，其余「HH:MM 查的」；不是今天带日期', () => {
    expect(来源行({ 来源: '干活时报', 时刻: bj('2026-12-06T17:55:00') }, NOW)).toBe('17:55 干活时报 · 非实时')
    expect(来源行({ 来源: '查的', 时刻: bj('2026-12-06T17:56:00') }, NOW)).toBe('17:56 查的')
    expect(来源行({ 来源: '干活时报', 时刻: bj('2026-12-05T09:05:00') }, NOW)).toBe('12/5 09:05 干活时报 · 非实时')
  })

  it('R6 Codex 窗口名按 windowDurationMins，档位按 planType', () => {
    expect(codex窗口名(undefined)).toBe('额度')
    expect(codex窗口名(300)).toBe('5 小时')
    expect(codex窗口名(10080)).toBe('每周')
    expect(codex窗口名(1440)).toBe('1 天')
    expect(codex窗口名(120)).toBe('2 小时')
    expect(codex窗口名(45)).toBe('45 分钟')
    expect(codex档位('prolite')).toBe('Pro Lite')
    expect(codex档位('plus')).toBe('Plus')
    expect(codex档位('free')).toBe('免费档')
    expect(codex档位('team')).toBe('Team')
    expect(codex档位(undefined)).toBeUndefined()
  })

})

describe('Codex：app-server 回的额度', () => {
  const real = { rateLimits: { limitId: 'codex', primary: { usedPercent: 23, windowDurationMins: 10080, resetsAt: 1796889018 }, secondary: null, planType: 'prolite' } }
  const acct = { account: { type: 'chatgpt', planType: 'prolite' } }

  it('R6 真机形状：一个每周窗口剩 77、Pro Lite、来源是查的', () => {
    expect(codexCard(acct, real, NOW)).toEqual({ 状态: '有数', 档位: 'Pro Lite', 来源: '查的', 时刻: NOW, 窗口: [{ 名: '每周', 长: 10080, 剩: 77, 刷新于: 1796889018000 }] })
  })

  it('R5/R6 两个窗口按长短排（5 小时在前）；空的不画；两个都空算查不到', () => {
    const two = { rateLimits: { primary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: 1796889018 }, secondary: { usedPercent: 50, windowDurationMins: 300, resetsAt: 1796559600 }, planType: 'plus' } }
    const c = codexCard(acct, two, NOW)
    expect(c.状态 === '有数' && c.窗口.map((w) => w.名)).toEqual(['5 小时', '每周'])
    expect(codexCard(acct, { rateLimits: { primary: null, secondary: null } }, NOW)).toEqual({ 状态: '查不到', 为什么: '暂时查不到（Codex 没报额度），下次打开再查' })
  })

  it('R6 窗口的时长、刷新时间没报照样画；比例不是数的窗口不画', () => {
    const c = codexCard(acct, { rateLimits: { primary: { usedPercent: 40, windowDurationMins: null, resetsAt: null }, secondary: { usedPercent: null, windowDurationMins: 300, resetsAt: 1796559600 }, planType: null } }, NOW)
    expect(c).toEqual({ 状态: '有数', 来源: '查的', 时刻: NOW, 档位: 'Pro Lite', 窗口: [{ 名: '额度', 剩: 60 }] })
  })

  it('R9 没登录（account 为空、要 OpenAI 登录）写怎么登；钥匙登录、不需要 OpenAI 登录的不叫你去登', () => {
    expect(codexCard({ account: null, requiresOpenaiAuth: true }, undefined, NOW)).toEqual({ 状态: '没登录', 怎么登: '没登录：在终端里运行一次 codex login 登录' })
    const notSub = { 状态: '查不到', 为什么: '暂时查不到（Codex 不是用 ChatGPT 账号登录的，没有订阅额度），下次打开再查', 作废旧数: true }
    expect(codexCard({ account: { type: 'apiKey' } }, undefined, NOW)).toEqual(notSub)
    expect(codexCard({ account: null, requiresOpenaiAuth: false }, undefined, NOW)).toEqual(notSub)
  })
})

describe('Antigravity：agy usage', () => {
  it('R7 真机不在终端里的原样一行：每周剩 62，刷新 12/13 周日 16:29', () => {
    const ws = parseAgyUsage('Gemini Models\tWeekly Limit Remaining\t62%\t2026-12-13T08:29:06Z\n')
    expect(ws).toEqual([{ 名: '每周', 剩: 62, 刷新于: Date.parse('2026-12-13T08:29:06Z') }])
    expect(显示窗口(ws[0]!, NOW).刷新).toBe('12/13 周日 16:29 刷新')
  })

  it('R7 前面带「Quota:」、多组模型时窗口名带组名', () => {
    const ws = parseAgyUsage('Quota:\nGemini Models\tWeekly Limit Remaining\t62%\t2026-12-13T08:29:06Z\nClaude Models\tDaily Limit Remaining\t5%\t2026-12-07T00:00:00Z\n')
    expect(ws.map((w) => [w.名, w.剩])).toEqual([
      ['Gemini 模型 · 每周', 62],
      ['Claude 模型 · 每天', 5]
    ])
  })

  it('认不出的输出不算额度', () => {
    expect(parseAgyUsage('')).toEqual([])
    expect(parseAgyUsage('Error: something\n')).toEqual([])
  })
})

describe('Claude Code：干活时报的 rate_limit_event', () => {
  it('真机形状（带 unifiedWindows）：5 小时剩 70、每周剩 95，档位订阅，来源干活时报', () => {
    const at = bj('2026-12-06T17:55:00')
    const rec = parseRateLimitEvent(realClaudeEvent, at)
    expect(rec).toBeDefined()
    const dir = tmpDir('claude')
    setQuotaDir(dir)
    noteClaudeRateLimit(realClaudeEvent, at)
    const card = claudeCard()
    expect(card).toMatchObject({ 状态: '有数', 档位: '订阅', 来源: '干活时报', 时刻: at })
    expect(card.状态 === '有数' && card.窗口.map((w) => [w.名, Math.round(w.剩), w.刷新于])).toEqual([
      ['5 小时', 70, 1796559600000],
      ['每周', 95, bj('2026-12-12T16:00:00')]
    ])
  })

  it('老版本只报 rate_limit_info 一个窗口：只更新那一个，另一个留着上次的', () => {
    setQuotaDir(tmpDir('claude-old'))
    noteClaudeRateLimit(realClaudeEvent, bj('2026-12-06T17:00:00'))
    noteClaudeRateLimit({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'seven_day', utilization: 0.5, resetsAt: bj('2026-12-12T16:00:00') / 1000 } }, bj('2026-12-06T17:30:00'))
    const card = claudeCard()
    expect(card.状态 === '有数' && card.窗口.map((w) => [w.名, Math.round(w.剩)])).toEqual([
      ['5 小时', 70],
      ['每周', 50]
    ])
  })

  it('审核意见 1：它明说被拒（已触达限制）就算用完，不管比例报多少；顶层拒绝的窗口也算', () => {
    setQuotaDir(tmpDir('claude-rejected'))
    const reset = bj('2026-12-06T20:20:00') / 1000
    noteClaudeRateLimit(
      { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: reset, unifiedWindows: { five_hour: { utilization: 0.95, resetsAt: reset, status: 'rejected' }, seven_day: { utilization: 0.4, resetsAt: reset + 86400, status: 'allowed' } } } },
      NOW
    )
    let card = claudeCard()
    expect(card.状态 === '有数' && card.窗口.map((w) => 显示窗口(w, NOW).刷新)).toEqual(['已用完 · 今天 20:20 恢复', '12/7 周一 20:20 刷新'])
    // 顶层拒绝 5 小时、嵌套里只报了每周
    setQuotaDir(tmpDir('claude-rejected-top'))
    noteClaudeRateLimit({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: reset, unifiedWindows: { seven_day: { utilization: 0.4, resetsAt: reset + 86400 } } } }, NOW)
    card = claudeCard()
    expect(card.状态 === '有数' && card.窗口.map((w) => [w.名, 显示窗口(w, NOW).级别])).toEqual([
      ['5 小时', '用完'],
      ['每周', '正常']
    ])
  })

  it('不带比例的事件（只有 status）不覆盖已记下的', () => {
    setQuotaDir(tmpDir('claude-bare'))
    noteClaudeRateLimit(realClaudeEvent, bj('2026-12-06T17:00:00'))
    noteClaudeRateLimit({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', resetsAt: 1796559600, rateLimitType: 'five_hour' } }, bj('2026-12-06T17:30:00'))
    const card = claudeCard()
    expect(card.状态 === '有数' && card.窗口.map((w) => Math.round(w.剩))).toEqual([70, 95])
  })

  it('记录文件是半份 JSON、目录写不下：当还没报过，不往外抛', () => {
    const dir = tmpDir('claude-bad')
    fs.writeFileSync(path.join(dir, 'claude.json'), '{"时刻": 17')
    setQuotaDir(dir)
    expect(claudeCard()).toEqual({ 状态: '还没报过' })
    const file = path.join(tmpDir('claude-file'), '是个文件')
    fs.writeFileSync(file, '')
    setQuotaDir(file)
    expect(() => noteClaudeRateLimit(realClaudeEvent, NOW)).not.toThrow()
    // 写盘失败，这次开着的 Crewdeck 里照样有数
    expect(claudeCard().状态).toBe('有数')
  })

  it('还没报过：写定稿那句的状态；记下的存在状态目录，重开（换个目录再换回来）还在', () => {
    const dir = tmpDir('claude-keep')
    setQuotaDir(dir)
    expect(claudeCard()).toEqual({ 状态: '还没报过' })
    noteClaudeRateLimit(realClaudeEvent, NOW)
    setQuotaDir(tmpDir('other'))
    expect(claudeCard()).toEqual({ 状态: '还没报过' })
    setQuotaDir(dir)
    expect(claudeCard().状态).toBe('有数')
    // 只记比例和时间，不记会话号这类
    const saved = fs.readFileSync(path.join(dir, 'claude.json'), 'utf8')
    expect(saved).not.toContain('session')
  })

  it('接头：假 Claude 一轮里吐 rate_limit_event → 记下了；这一行不影响回话和结束（状态目录写不下也一样）', async () => {
    const dir = tmpDir('claude-brain')
    const blocked = path.join(dir, '是个文件')
    fs.writeFileSync(blocked, '')
    setQuotaDir(blocked)
    const f = fakeEnv({ FAKE_CLAUDE_SESSIONS: path.join(dir, 'sessions'), FAKE_CLAUDE_RATE: JSON.stringify(realClaudeEvent.rate_limit_info) })
    const brain = new ClaudeBrain(FAKE_CLAUDE, f.env)
    const events: BrainEvent[] = []
    brain.onEvent((e) => events.push(e))
    try {
      await brain.open()
      await brain.start({ cwd: f.mark, instructions: '你是演练员工' })
      await brain.send('你好')
      await until(() => events.some((e) => e.t === 'turn-end'))
      expect(events.find((e) => e.t === 'turn-end')).toMatchObject({ 状态: '完成' })
      expect(events.some((e) => e.t === 'say' && e.text.includes('你好'))).toBe(true)
      const card = claudeCard()
      expect(card.状态 === '有数' && card.窗口.map((w) => Math.round(w.剩))).toEqual([70, 95])
    } finally {
      brain.close()
    }
  })
})

describe('打开页面时查（替身）', () => {
  const env = (extra: Record<string, string> = {}) => {
    const f = fakeEnv(extra)
    const pids = tmpDir('pids')
    return { ...f.env, CREWDECK_TEST: '1', CREWDECK_BRAIN_CODEX: FAKE_CODEX, CREWDECK_BRAIN_AGY: FAKE_AGY, CREWDECK_BRAIN_CLAUDE: FAKE_CLAUDE, FAKE_BRAIN_PIDS: pids }
  }

  it('Codex 正常：每周剩 77、Pro Lite；查完 app-server 关掉', async () => {
    const e = env()
    const c = await quotaOf('codex', { env: e, now: () => NOW })
    expect(c).toMatchObject({ 状态: '有数', 档位: 'Pro Lite', 来源: '查的', 窗口: [{ 名: '每周', 剩: 77 }] })
    expect(fs.readdirSync(e.FAKE_BRAIN_PIDS!).length).toBe(1)
    await until(() => allGone(e.FAKE_BRAIN_PIDS!))
  })

  it('R9 Codex 没登录', async () => {
    const c = await quotaOf('codex', { env: env({ FAKE_CODEX_LOGGED_OUT: '1' }) })
    expect(c).toEqual({ 状态: '没登录', 怎么登: '没登录：在终端里运行一次 codex login 登录' })
  })

  it('R10 Codex 不回话：到点算查不到，进程关掉', async () => {
    const e = env({ FAKE_CODEX_RATE: 'hang' })
    const c = await quotaOf('codex', { env: e, timeoutMs: 800 })
    expect(c).toEqual({ 状态: '查不到', 为什么: '暂时查不到（Codex 没回话），下次打开再查' })
    expect(fs.readdirSync(e.FAKE_BRAIN_PIDS!).length).toBe(1)
    await until(() => allGone(e.FAKE_BRAIN_PIDS!))
  })

  it('R10 Codex 报错：原因写它说的第一行', async () => {
    const c = await quotaOf('codex', { env: env({ FAKE_CODEX_RATE: 'error' }) })
    expect(c).toEqual({ 状态: '查不到', 为什么: '暂时查不到（Codex 报错：rate limits unavailable），下次打开再查' })
  })

  it('R10 报错原话里带钥匙：先打码再取第一行', async () => {
    const c = await quotaOf('codex', { env: env({ FAKE_CODEX_RATE: 'error-secret' }) })
    expect(c.状态).toBe('查不到')
    const why = c.状态 === '查不到' ? c.为什么 : ''
    expect(why).toContain('Codex 报错')
    expect(why).not.toContain('sk-fake-1234567890abcdef')
    expect(why).not.toContain('abcdefghijklmnop')
  })

  it('Antigravity 正常：每周剩 62；不带档位（体检意见 9，老板定 A：它不报就不显示）', async () => {
    const c = await quotaOf('agy', { env: env({ FAKE_AGY_LEFT: '62' }), now: () => NOW })
    expect(c).toEqual({ 状态: '有数', 来源: '查的', 时刻: NOW, 窗口: [{ 名: '每周', 剩: 62, 刷新于: Date.parse('2026-12-13T08:29:06Z') }] })
  })

  it('R9 Antigravity 没登录：写定稿那句', async () => {
    const c = await quotaOf('agy', { env: env({ FAKE_AGY_NO_LOGIN: '1' }) })
    expect(c).toEqual({ 状态: '没登录', 怎么登: '没登录：在终端里运行一次 agy，用 Google 账号登录' })
  })

  it('审核意见 4：代理要认证（407）不算 Google 没登录', async () => {
    const c = await quotaOf('agy', { env: env({ FAKE_AGY_USAGE_STDERR: '407 Proxy Authentication Required' }) })
    expect(c.状态).toBe('查不到')
  })


  it('R10 Antigravity 什么都没报：查不到', async () => {
    const c = await quotaOf('agy', { env: env({ FAKE_AGY_USAGE_EMPTY: '1' }) })
    expect(c).toEqual({ 状态: '查不到', 为什么: '暂时查不到（agy usage 没报额度），下次打开再查' })
  })

  it('R11 没装的不画卡；测试模式没指定替身的一律算没装，不碰真程序；DeepSeek 装了才画灰条', async () => {
    const e: NodeJS.ProcessEnv = env()
    delete e.CREWDECK_BRAIN_AGY
    expect(await quotaOf('agy', { env: e })).toEqual({ 状态: '没装' })
    expect(await quotaOf('dsh', { env: e })).toEqual({ 状态: '没装' })
    expect(await quotaOf('dsh', { env: { ...e, CREWDECK_BRAIN_DSH: FAKE_AGY } })).toEqual({ 状态: '不查', 计费: '不知道' })
    expect(await quotaOf('nope', { env: e })).toEqual({ 状态: '没装' })
  })

  it('同一家同时只查一次：两次一起点开共用一个结果', async () => {
    const e = env()
    const [a, b] = await Promise.all([quotaOf('codex', { env: e }), quotaOf('codex', { env: e })])
    expect(a).toBe(b)
  })
})
