import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ClaudeBrain } from '../../src/main/brains/claude'
import { CodexBrain } from '../../src/main/brains/codex'
import { DshBrain, dshPatch } from '../../src/main/brains/dsh'
import { readLog } from '../../src/main/conversation/log'
import { acceptGuard } from '../../src/main/employees/guard'
import { Relay } from '../../src/main/relay'
import { friendlyBrainError } from '../../src/shared/outcome'
import type { BrainId, LogEntry } from '../../src/shared/types'
import { FAKE_CODEX, fakeEnv, until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// #44：员工这一轮因为额度用完、登录失效没做成时，对话里给一句中文；
// 有恢复时间写北京时间几点；面板里给别的大脑选过模型的，同一行提示可以换过去接着干。

const FAKE_CLAUDE = fileURLToPath(new URL('../fakes/fake-claude.mjs', import.meta.url))
const FAKE_DSH = fileURLToPath(new URL('../fakes/fake-dsh.mjs', import.meta.url))

type Friendly = (message: string, opts?: { 别的大脑?: string[]; 脑?: BrainId }) => string
const friendly = friendlyBrainError as Friendly

describe('额度用完、登录失效：中文说明', () => {
  it('三家额度用完：中文、有恢复时间写几点、英文原文不显示', () => {
    const samples: Array<{ 脑: string; 原文: string; 时间?: string }> = [
      {
        脑: 'Claude Code',
        原文: "You've hit your 5-hour limit · resets 2:10am (Asia/Shanghai)",
        时间: '2:10'
      },
      {
        脑: 'Codex',
        原文: "You've hit your usage limit. To continue using Codex, please upgrade to Pro or try again at 2:10 AM (Asia/Shanghai).",
        时间: '2:10'
      },
      { 脑: 'DeepSeek Harness', 原文: 'Error: Insufficient Balance' }
    ]
    for (const s of samples) {
      const zh = friendly(s.原文)
      expect(zh, s.脑).toContain('额度用完了')
      expect(zh, s.脑).not.toMatch(/hit your|usage limit|insufficient|balance/i)
      if (s.时间) expect(zh, s.脑).toContain(`约 ${s.时间} 恢复`)
      else expect(zh, s.脑).not.toMatch(/\d{1,2}:\d{2}/)
    }
  })

  it('三家登录失效：中文说清去终端重新登录', () => {
    const samples: Array<{ 脑: string; 原文: string }> = [
      {
        脑: 'Claude Code',
        原文: 'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"Invalid API key · Please run /login"}}'
      },
      { 脑: 'Codex', 原文: 'Not logged in. Run codex login to continue.' },
      { 脑: 'Codex 令牌刷新', 原文: 'Your refresh token was revoked. Please sign in again.' },
      {
        脑: 'Codex 令牌已被用过',
        原文: 'Your access token could not be refreshed because your refresh token was already used. Please log out and sign in again.'
      },
      {
        脑: 'Codex 换了账号',
        原文: 'Your access token could not be refreshed because you have since signed in to another account.'
      },
      { 脑: 'DeepSeek Harness', 原文: 'Authentication Fails, Your api key: ****abcd is invalid' }
    ]
    for (const s of samples) {
      expect(friendly(s.原文), s.脑).toBe('大脑登录失效了，去终端重新登录')
    }
  })

  it('登录失效按三家各自的说法指路；带备选大脑时还是同一行提示', () => {
    expect(friendly('Not logged in. Run codex login to continue.', { 脑: 'codex' })).toBe('大脑登录失效了，在终端里跑一次 codex login')
    expect(friendly('API Error: 401 {"error":"authentication_error"}', { 脑: 'claude' })).toBe('大脑登录失效了，在终端里跑一次 claude，照它说的登录')
    expect(friendly('Authentication Fails, Your api key: ****abcd is invalid', { 脑: 'dsh' })).toBe('大脑登录失效了，在 DeepSeek Harness 里填好 DeepSeek 钥匙')
    expect(friendly('Authentication Fails, Your api key: ****abcd is invalid', { 脑: 'dsh', 别的大脑: ['Codex'] })).toBe(
      '大脑登录失效了，在 DeepSeek Harness 里填好 DeepSeek 钥匙，可以在输入框下面那行换成 Codex 接着干'
    )
  })

  it('额度用完：Codex 点数/支出封顶、DeepSeek 只报状态码也认', () => {
    for (const raw of [
      'You are out of credits.',
      "You've reached your workspace spend cap.",
      'DeepSeek Messages request failed (402)'
    ]) {
      expect(friendly(raw), raw).toContain('额度用完了')
    }
  })

  it('#83 请求太频繁：429 限流说限流，不说额度用完', () => {
    for (const raw of [
      '429 token_plan_person_rate_limit_exceeded — Token Plan Person request rate limit exceeded',
      'DeepSeek Messages request failed (429)',
      'Error: Too Many Requests'
    ]) {
      const zh = friendly(raw)
      expect(zh, raw).toContain('请求太频繁，暂时限流，这一轮已停住')
      expect(zh, raw).not.toContain('额度用完')
    }
  })

  it('恢复时间给的是 UTC：换算成北京时间', () => {
    expect(friendly("You've hit your usage limit · resets 6:10pm UTC")).toContain('约 2:10 恢复')
  })

  it('恢复时间带日期、带非零偏移时区：按报错给的日期和时区换成北京时间', () => {
    expect(friendly("You've hit your 5-hour limit · resets 2:10am (Asia/Tokyo)")).toContain('约 1:10 恢复')
    // 固定到 12 月（芝加哥冬令时 UTC-6），不随跑测试的月份变。
    expect(friendly("You've hit your weekly limit · resets Dec 5th, 2026 11am (America/Chicago)")).toContain('约 1:00 恢复')
    expect(friendly("You've hit your weekly limit · resets Jul 31, 2am (UTC)")).toContain('约 10:00 恢复')
    expect(friendly('Try again at Dec 5th, 2026 8:16 PM UTC.')).toContain('约 4:16 恢复')
  })

  it('服务临时故障带着「try again in a moment」：不冒充额度用完', () => {
    for (const raw of [
      'API Error: 500 Internal server error. Please try again in a moment.',
      'API Error: Repeated 529 Overloaded errors. Please try again in a moment.'
    ]) {
      expect(friendly(raw), raw).toBe(raw)
    }
  })

  it('服务端临时限流：报文里否定的「没有撞上用量上限」也不冒充额度', () => {
    const raw = "Server is temporarily limiting requests. You haven't hit your usage limit. Please try again in a moment."
    expect(friendly(raw)).toBe(raw)
  })

  it('登录到期：官方非交互报文也认', () => {
    expect(friendly('Failed to authenticate: this login reached its time limit')).toBe('大脑登录失效了，去终端重新登录')
    expect(friendly('Login expired · Please run /login')).toBe('大脑登录失效了，去终端重新登录')
  })

  it('刷新登录被别的进程占着、磁盘满了：不当成登录失效', () => {
    for (const raw of [
      'Could not refresh your login because another Claude Code process is refreshing it. Please run /login to sign in again.',
      'Could not refresh your login: the disk that holds the Claude Code config directory (~/.claude by default), or your disk quota on it, is full. Please run /login to sign in again.'
    ]) {
      expect(friendly(raw), raw).toBe(raw)
    }
    expect(friendly('Sign in again to continue. For security, Claude Code needs a recent sign-in.')).toBe('大脑登录失效了，去终端重新登录')
    expect(friendly('Authentication required · Sign in again to continue')).toBe('大脑登录失效了，去终端重新登录')
  })

  it('本机时区不是北京：Codex 省略时区的钟点按本机时区换成北京时间', () => {
    const old = process.env.TZ
    process.env.TZ = 'Asia/Tokyo'
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-05T12:00:00Z'))
    try {
      expect(friendly('Try again at 8:16 PM.')).toContain('约 19:16 恢复')
    } finally {
      vi.useRealTimers()
      if (old === undefined) delete process.env.TZ
      else process.env.TZ = old
    }
  })

  it('纽约秋季拨钟：同一钟点出现两次时取报错之后的那一次', () => {
    const old = process.env.TZ
    process.env.TZ = 'America/New_York'
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-11-01T05:10:00Z')) // 第一次 1:10 AM（EDT）
      expect(friendly('Try again at 1:30 AM.')).toContain('约 13:30 恢复')
      vi.setSystemTime(new Date('2026-11-01T06:10:00Z')) // 第二次 1:10 AM（EST）
      expect(friendly('Try again at 1:30 AM.')).toContain('约 14:30 恢复')
    } finally {
      vi.useRealTimers()
      if (old === undefined) delete process.env.TZ
      else process.env.TZ = old
    }
  })

  it('只写星期几的恢复时间：取下个星期一，不拿今天同一钟点', () => {
    const old = process.env.TZ
    process.env.TZ = 'America/New_York'
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-03-08T01:00:00Z')) // 纽约 3 月 7 日周六晚
      expect(friendly("You've hit your weekly limit · resets Mon 12:00am")).toContain('约 12:00 恢复')
    } finally {
      vi.useRealTimers()
      if (old === undefined) delete process.env.TZ
      else process.env.TZ = old
    }
  })

  it('路径或编号里正好有 401 的普通报错：不误报成登录失效', () => {
    const path = 'No such file or directory: /project/docs/401/notes.md'
    expect(friendly(path)).toBe(path)
  })

  it('面板里选过模型的其他大脑：同一行提示换成它；没选就不提', () => {
    const raw = "You've hit your 5-hour limit · resets 2:10am (Asia/Shanghai)"
    expect(friendly(raw, { 别的大脑: ['Claude Code'] })).toBe(
      '额度用完了，约 2:10 恢复，可以在输入框下面那行换成 Claude Code 接着干'
    )
    expect(friendly(raw)).toBe('额度用完了，约 2:10 恢复')
    expect(friendly('Error: Insufficient Balance', { 别的大脑: [] })).toBe('额度用完了，等它恢复再接着干')
  })

  it('已经是中文的报错不再翻一遍（重开页面、同一句反复认）', () => {
    const written = '额度用完了，约 2:10 恢复，可以在输入框下面那行换成 Codex 接着干'
    expect(friendly(written)).toBe(written)
    expect(friendly('大脑登录失效了，去终端重新登录')).toBe('大脑登录失效了，去终端重新登录')
  })

  it('别的报错照旧', () => {
    for (const other of ['找不到「笔记」文件夹', 'no such thread', '接不上上次的会话：下一句会新开一段，带上交接要点']) {
      expect(friendly(other)).toBe(other)
    }
  })
})

type TurnEvent = { t?: string; 结果?: { 结果?: string; 一句?: string } }

interface Case {
  脑: BrainId
  触发: string
  报错: string
  /** 有恢复时间时，换算成北京时间应是几点。 */
  时间?: string
}

const QUOTA: Case[] = [
  {
    脑: 'claude',
    触发: '额度用完',
    报错: "You've hit your 5-hour limit · resets 2:10am (Asia/Shanghai)",
    时间: '2:10'
  },
  {
    脑: 'codex',
    触发: '出错',
    报错: "You've hit your usage limit. Try again at 2:10 AM (Asia/Shanghai).",
    时间: '2:10'
  },
  { 脑: 'dsh', 触发: '报错', 报错: 'Error: Insufficient Balance' }
]

const LOGIN: Case[] = [
  {
    脑: 'claude',
    触发: '登录失效',
    报错: 'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"Invalid API key · Please run /login"}}'
  },
  { 脑: 'codex', 触发: '出错', 报错: 'Not logged in. Run codex login to continue.' },
  { 脑: 'dsh', 触发: '报错', 报错: 'Authentication Fails, Your api key: ****abcd is invalid' }
]

/** 换到哪个别的大脑、那个大脑在面板里选过的模型、面板上显示的名字。 */
const ALT: Record<BrainId, { 脑: BrainId; 模型: string; 名字: string }> = {
  claude: { 脑: 'codex', 模型: 'gpt-fake-mini', 名字: 'Codex' },
  codex: { 脑: 'claude', 模型: 'opus', 名字: 'Claude Code' },
  dsh: { 脑: 'claude', 模型: 'opus', 名字: 'Claude Code' },
  agy: { 脑: 'claude', 模型: 'opus', 名字: 'Claude Code' }
}

/** 登录失效时按现在这个大脑说怎么恢复。 */
const LOGIN_TEXT: Record<BrainId, string> = {
  claude: '大脑登录失效了，在终端里跑一次 claude，照它说的登录',
  codex: '大脑登录失效了，在终端里跑一次 codex login',
  dsh: '大脑登录失效了，在 DeepSeek Harness 里填好 DeepSeek 钥匙',
  agy: '大脑登录失效了，在终端里运行一次 agy，用 Google 账号登录'
}

let relay: Relay | undefined
afterEach(() => {
  relay?.shutdown()
  relay = undefined
})

function setup(c: Case, withAlt: boolean) {
  const place = tempPlace()
  const f = fakeEnv({
    FAKE_CLAUDE_ERROR: c.报错,
    FAKE_CODEX_TURN_ERROR: c.报错,
    FAKE_DSH_TURN_ERROR: c.报错
  })
  f.env.FAKE_CLAUDE_SESSIONS = path.join(path.dirname(f.mark), 'claude-sessions')
  const creds = path.join(f.mark, '..', 'creds.yaml')
  fs.writeFileSync(creds, 'x')
  const patch = path.join(f.mark, '..', 'p.yml')
  fs.writeFileSync(patch, dshPatch(creds))
  fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
  const dir = writeEmployee(
    place.root,
    '甲',
    goodConfig({ 名字: '甲员工', 主脑: c.脑, 能换成: ['claude', 'codex', 'dsh'].filter((b) => b !== c.脑), 工作目录: '{根}/项目' }),
    '我是甲'
  )
  acceptGuard(place, '甲')
  const alt = ALT[c.脑]
  if (withAlt) fs.writeFileSync(path.join(dir, '大脑设置.json'), JSON.stringify({ [alt.脑]: { 模型: alt.模型 } }, null, 2))
  const make = (_id: string, b: BrainId) =>
    b === 'codex'
      ? new CodexBrain(FAKE_CODEX, f.env)
      : b === 'dsh'
        ? new DshBrain(FAKE_DSH, f.env, { home: path.join(f.mark, '..', 'h'), patch, credentials: creds })
        : new ClaudeBrain(FAKE_CLAUDE, f.env)
  const emitted: Array<{ who: string; e: TurnEvent }> = []
  relay = new Relay(place, make as never, (who, e) => emitted.push({ who, e: e as TurnEvent }))
  return { f, dir, emitted, alt }
}

const failureMark = (dir: string) =>
  readLog(dir).entries.findLast(
    (e): e is LogEntry & { 原文?: string } => e.类 === '标记' && typeof e.内容 === 'string' && e.内容.startsWith('这一轮没做成：')
  )

describe.each(QUOTA)('额度用完：$脑（替身跑一遍）', (c) => {
  it('对话里是中文，英文原文留在原始记录，通知那一句也是中文，带换大脑提示', async () => {
    const w = setup(c, true)
    await relay!.send('甲', c.触发).catch(() => undefined)
    await until(() => !!failureMark(w.dir) && w.emitted.some((x) => x.e.t === 'turn'), 20000)

    const mark = failureMark(w.dir)!
    const text = String(mark.内容)
    expect(text).toContain(`这一轮没做成：额度用完了`)
    expect(text).not.toMatch(/hit your|usage limit|insufficient|balance/i)
    if (c.时间) expect(text).toContain(`约 ${c.时间} 恢复`)
    expect(text).toContain(`可以在输入框下面那行换成 ${w.alt.名字} 接着干`)
    expect(mark.原文).toBe(c.报错)

    const turn = w.emitted.find((x) => x.e.t === 'turn')!.e
    expect(turn.结果!.结果).toBe('出错停住')
    // 通知取的是重读记录后的同一句：时间、换大脑提示都不能在第二次翻译时丢掉。
    expect(turn.结果!.一句).toBe(text.replace(/^这一轮没做成：/, ''))
    expect(turn.结果!.一句).not.toMatch(/hit your|usage limit|insufficient|balance/i)
  })
})

const RATE: Case[] = [
  { 脑: 'dsh', 触发: '报错', 报错: '429 token_plan_person_rate_limit_exceeded — Token Plan Person request rate limit exceeded' }
]

describe.each(RATE)('#83 请求太频繁：$脑（替身跑一遍）', (c) => {
  it('对话和通知都说限流、不说额度用完，原文留在原始记录', async () => {
    const w = setup(c, true)
    await relay!.send('甲', c.触发).catch(() => undefined)
    await until(() => !!failureMark(w.dir) && w.emitted.some((x) => x.e.t === 'turn'), 20000)

    const mark = failureMark(w.dir)!
    const text = String(mark.内容)
    expect(text).toContain('这一轮没做成：请求太频繁，暂时限流，这一轮已停住')
    expect(text).not.toContain('额度用完')
    expect(text).toContain(`可以在输入框下面那行换成 ${w.alt.名字} 接着干`)
    expect(mark.原文).toBe(c.报错)

    const turn = w.emitted.find((x) => x.e.t === 'turn')!.e
    expect(turn.结果!.结果).toBe('出错停住')
    expect(turn.结果!.一句).toBe(text.replace(/^这一轮没做成：/, ''))
    expect(turn.结果!.一句).not.toContain('额度用完')
  })
})

describe.each(LOGIN)('登录失效：$脑（替身跑一遍）', (c) => {
  it('对话和通知都是中文；没给别的大脑选过模型就不提换', async () => {
    const w = setup(c, false)
    await relay!.send('甲', c.触发).catch(() => undefined)
    await until(() => !!failureMark(w.dir) && w.emitted.some((x) => x.e.t === 'turn'), 20000)

    const mark = failureMark(w.dir)!
    expect(String(mark.内容)).toBe(`这一轮没做成：${LOGIN_TEXT[c.脑]}`)
    expect(mark.原文).toBe(c.报错)

    const turn = w.emitted.find((x) => x.e.t === 'turn')!.e
    expect(turn.结果!.一句).toBe(LOGIN_TEXT[c.脑])
    expect(turn.结果!.一句).not.toContain('换成')
  })
})

describe('保密值跟着报错回显', () => {
  it('中文说明照出；原始报错先打掉保密值再落盘', async () => {
    const w = setup({ 脑: 'codex', 触发: '出错', 报错: 'Unauthorized: SyntheticPin55' }, false)
    await relay!.send('甲', '保密')
    await until(() => relay!.pendingCards('甲').length > 0)
    relay!.answer('甲', relay!.pendingCards('甲')[0]!, { 回答: { pin: 'SyntheticPin55' } })
    await until(() => readLog(w.dir).entries.some((e) => e.内容 === '结束'))

    await relay!.send('甲', '出错').catch(() => undefined)
    await until(() => !!failureMark(w.dir), 20000)
    const mark = failureMark(w.dir)!
    expect(String(mark.内容)).toContain('大脑登录失效了')
    expect(mark.原文).toContain('［已打码］')
    const raw = fs.readFileSync(path.join(w.dir, '对话', '0001.jsonl'), 'utf8')
    expect(raw).not.toContain('SyntheticPin55')
  })
})