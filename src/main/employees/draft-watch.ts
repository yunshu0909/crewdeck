import { connectivity } from '../connectivity'
import { WAIT_CHAT, turnOutcome } from '../../shared/outcome'
import { readTail } from '../conversation/log'
import fs from 'node:fs'
import path from 'node:path'
import { resolveWorkDir, rootKey, type Place } from '../paths'
import { draftsDir, plainProblems, type DraftSummary } from './drafts'

// 总管起草的员工没过检查：不先给老板看「入职」卡，把没过的地方自动交回总管改。
// 只有总管真改了几次还不过、或者碰上链接这类不能自动改的，才在对话里用大白话告诉老板。
// 次数按草稿文件夹的真实身份记（同一块盘上改名不变，删掉重建算新的），存在 Crewdeck 自己的状态目录里。

export const DRAFT_WATCH_FILE = '草稿检查.json'
/** 同一份草稿总管真改了几次还不过，就告诉老板。 */
export const DRAFT_ATTEMPT_LIMIT = 3
/** 提醒送不出去，隔这么久再试。 */
const RETRY_MS = 60 * 1000
const STILL_EDITING = '总管还在改'

export type DraftPhase = '空闲' | '返修中'
export type DraftStop = 'unsafe' | 'attempts' | 'stuck' | 'sendfail' | 'thirdparty'

export interface DraftWatchRecord {
  阶段: DraftPhase
  /** 上一次看到/发出提醒时的签名：文件夹名 + 内容指纹。 */
  签名: string
  /** 总管真改了几次还没过。 */
  改了: number
  /** 这轮提醒是哪次运行发出的：重启后「返修中」当没发过，不误判成没改。 */
  进程?: number
  /** 这轮提醒是几时发出的：重启后照对话里的轮次认它跑完没有。 */
  发话于?: string
  /** 送不出去：退避到什么时候（ISO）、连续几次。 */
  下次?: string
  发不出?: number
  /** 不再自动管这一份。 */
  停: boolean
  /** 停手的原因说给老板没有。 */
  已告诉?: boolean
  原因?: DraftStop
  /** 送不出去的那句原文（只留给人看的大白话，不含草稿内容）。 */
  为什么?: string
}

export type DraftWatchState = Record<string, DraftWatchRecord>

function readAll(place: Place): Record<string, unknown> {
  try {
    const o = JSON.parse(fs.readFileSync(path.join(place.state, DRAFT_WATCH_FILE), 'utf8')) as unknown
    if (o && typeof o === 'object' && !Array.isArray(o)) return o as Record<string, unknown>
  } catch {
    // 没有或坏了
  }
  return {}
}

const valid = (x: unknown): x is DraftWatchRecord => {
  const o = x as DraftWatchRecord
  return (
    !!o &&
    typeof o === 'object' &&
    (o.阶段 === '空闲' || o.阶段 === '返修中') &&
    typeof o.签名 === 'string' &&
    typeof o.改了 === 'number' &&
    Number.isFinite(o.改了) &&
    o.改了 >= 0 &&
    typeof o.停 === 'boolean' &&
    (o.进程 === undefined || typeof o.进程 === 'number') &&
    (o.发话于 === undefined || typeof o.发话于 === 'string') &&
    (o.下次 === undefined || typeof o.下次 === 'string') &&
    (o.发不出 === undefined || typeof o.发不出 === 'number') &&
    (o.原因 === undefined || ['unsafe', 'attempts', 'stuck', 'sendfail', 'thirdparty'].includes(o.原因)) &&
    (o.为什么 === undefined || typeof o.为什么 === 'string')
  )
}

/** 这个数据目录里的检查记录（身份 → 记录）。 */
export function readDraftWatch(place: Place): DraftWatchState {
  const all = readAll(place)
  const key = rootKey(place)
  const mine = Object.hasOwn(all, key) ? all[key] : undefined
  if (!mine || typeof mine !== 'object' || Array.isArray(mine)) return {}
  const out: DraftWatchState = {}
  for (const [id, x] of Object.entries(mine as Record<string, unknown>)) {
    if (!valid(x)) continue
    // 旧版只因供应商暂停的草稿可以继续改，保留之前实际修改的次数。
    out[id] = x.原因 === 'thirdparty'
      ? { 阶段: '空闲', 签名: x.签名, 改了: x.改了, 停: false }
      : { ...x }
  }
  return out
}

/** 记下检查记录（按数据目录分开；别的数据目录那些原样留着）。 */
export function writeDraftWatch(place: Place, state: DraftWatchState): void {
  const all = readAll(place)
  const key = rootKey(place)
  fs.mkdirSync(place.state, { recursive: true })
  const target = path.join(place.state, DRAFT_WATCH_FILE)
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, JSON.stringify({ ...all, [key]: state }, null, 2))
  fs.renameSync(tmp, target)
}

/** 草稿文件夹在这台机器上的真实身份：同一块盘上改名不变；删掉重建、换成链接就变了。 */
export function draftIdentity(place: Place, d: DraftSummary): string {
  const dir = path.join(draftsDir(place.root), d.id)
  try {
    const st = fs.lstatSync(dir)
    if (st.isSymbolicLink()) return `链接:${d.id}`
    return `${st.dev}:${st.ino}`
  } catch {
    return `名字:${d.id}`
  }
}

/** 一次提醒是针对哪一版：文件夹名 + 内容指纹（只改名也要算总管改过）。 */
export function draftSignature(d: DraftSummary): string {
  return `${d.id}\0${d.凭据}`
}

const lower = (p: string) => p.toLowerCase()
const inside = (p: string, dir: string): boolean => {
  const rel = path.relative(dir, p)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/** 系统原生的真实路径（大小写别名、链接都换成真正那一个）；还不存在的，往上找到存在的那一级再拼回去。 */
function realOr(p: string): string {
  let cur = p
  const rest: string[] = []
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(cur), ...rest).normalize('NFC')
    } catch {
      const up = path.dirname(cur)
      if (up === cur) return p
      rest.unshift(path.basename(cur))
      cur = up
    }
  }
}

/**
 * 总管桌面上还有没有后台活在写东西：只读的活不算；没写目录的活按「在总管的工作目录」算；
 * 目录落在总管桌面（含草稿）里面或把桌面包在里面、当前要它做的事里点了总管桌面/草稿的，都算在写。
 * 目录按真实路径比（链接、大小写别名指向同一张桌子也算）。
 */
export function deskHasWriter(
  open: ReadonlyArray<{ 目录?: string; 交代?: string; 待续?: string; 标题?: string; 方式?: '只读' | '会改' }>,
  desk: string | undefined,
  root: string,
  draftNames: readonly string[] = []
): boolean {
  if (!desk) return false
  const realDesk = lower(realOr(desk))
  return open.some((t) => {
    if (t.方式 === '只读') return false
    if (!t.目录) return true
    const dir = resolveWorkDir(t.目录, root)
    if (!dir) return true
    const realDir = lower(realOr(dir))
    if (inside(realDir, realDesk) || inside(realDesk, realDir)) return true
    const text = `${t.标题 ?? ''}\n${t.交代 ?? ''}\n${t.待续 ?? ''}`
    if (/总管的桌面|草稿[\/\\]|把草稿|改草稿/.test(text)) return true
    // 明说了正在草稿区的那位：任务在别的项目目录里也可能被指回来补草稿。
    // 只认「入职 / 员工草稿」这种明确指向；「给笔记员的欢迎邮件草稿」这种别的草稿不挡。
    return /入职草稿|员工草稿/.test(text) && draftNames.some((name) => !!name && text.includes(name))
  })
}

/** 这类检查问题会顺着链接碰到草稿外面的文件，或者根本读不踏实：不自动交回总管改。 */
const unsafeProblem = (p: string): boolean => /草稿里有链接|草稿文件夹是一个链接|硬链接/.test(p) || /^读不出来：/.test(p)

/** 发送后大脑报的连接/登录类失败：不是草稿改不动，退避一下再试。 */
const transientError = (text: string): boolean => /连接|网络|登录|API|connection|unauthorized|认证|Key 用不了|请求太频繁|限流|额度|超时|timeout/i.test(text)

export function reminderText(drafts: DraftSummary[]): string {
  const list = drafts
    .map((d) => `- 「${d.名字 || d.id}」\n${d.问题.map((p) => `  · ${p}`).join('\n')}`)
    .join('\n')
  return [
    '【Crewdeck 自动检查】你桌面上的草稿还没过检查，先自己改好、核对过再停手；过了 Crewdeck 才会给老板出「入职」卡。',
    list,
    '只改草稿文件夹里的副本：别顺着链接改到草稿外面的文件，别删改外面的东西；工作目录只自动建 {根}/ 开头的，别的路径不存在就改成 {根}/… 或问老板。改完接着做你手上的事，不用专门向老板汇报这一条。'
  ].join('\n')
}

export function bossText(d: DraftSummary, stop: DraftStop, why?: string): string {
  const name = `「${d.名字 || d.id}」`
  const plain = plainProblems(d.问题)
  if (stop === 'unsafe') return `草稿${name}里有链接或读不出来的东西（${plain}）。Crewdeck 不敢自动让总管改，怕碰到草稿外面的文件。先不放入职卡；你跟总管说一声，让它重做一份干净的。`
  if (stop === 'attempts') return `草稿${name}总管改了 ${DRAFT_ATTEMPT_LIMIT} 次，还是没过检查：${plain}。先不放入职卡；要接着弄就跟总管说一声，或者先不招这个员工。`
  if (stop === 'sendfail') return `草稿${name}没过检查，Crewdeck 提醒了总管 ${DRAFT_ATTEMPT_LIMIT} 次都没送到（${why ?? '原因不明'}）。先不放入职卡；你跟总管说一声，让它自己改。`
  return `草稿${name}总管这一轮没改成功，还是没过检查：${plain}。先不放入职卡；要接着弄就跟总管说一声。`
}

export interface DraftWatchDeps {
  place: Place
  /** 总管文件夹（没有就跳过）。 */
  chiefId: () => string | undefined
  status: (id: string) => string
  waiting: (id: string) => boolean
  /** 总管桌面上还有后台活在写东西。 */
  deskBusy: () => boolean
  scan: () => { 草稿: DraftSummary[]; 读不出?: string }
  /** 把提醒交给总管大脑；说明会作为这一轮里的居中小字落下，不记成老板说的话。 */
  remind: (id: string, text: string, 说明?: string) => Promise<void>
  /** 在总管对话里记一句居中小字。 */
  note: (id: string, text: string) => void
  /** 从 `发话于` 之后那一轮的情况：开没开、跑完没有、老板停没停、最后报了什么错。 */
  turnSince: (id: string, since?: string) => { started: boolean; ended: boolean; stopped: boolean; error?: string }
  now?: () => Date
  pid?: number
}

export class DraftWatch {
  private inFlight = false

  constructor(private readonly deps: DraftWatchDeps) {}

  async check(): Promise<void> {
    if (this.inFlight || connectivity.blocked) return
    this.inFlight = true
    try {
      await this.one()
    } catch (err) {
      console.error(`[crewdeck] 检查草稿没做成：${(err as Error).message}`)
    } finally {
      this.inFlight = false
    }
  }

  private save(state: DraftWatchState): void {
    try {
      writeDraftWatch(this.deps.place, state)
    } catch (err) {
      console.error(`[crewdeck] 草稿检查记录没存下：${(err as Error).message}`)
    }
  }

  private async one(): Promise<void> {
    const chief = this.deps.chiefId()
    if (!chief) return
    const scan = this.deps.scan()
    if (scan.读不出) return // 这次没读出来：不当成草稿全没了
    if (this.deps.status(chief) !== '空闲' || this.deps.waiting(chief)) return
    if (this.deps.deskBusy()) return // 后台还在总管桌面上写：等它写完再看
    const now = this.deps.now?.() ?? new Date()
    const pid = this.deps.pid ?? process.pid
    const state = readDraftWatch(this.deps.place)

    // 按真实身份对上这一版的草稿；草稿没了就把记录清掉（读不出来上面已经先返回了）。
    const seen = scan.草稿.map((d) => ({ d, 身份: draftIdentity(this.deps.place, d), 签名: draftSignature(d) }))
    const alive = new Set(seen.map((x) => x.身份))
    let dirty = false
    for (const key of Object.keys(state)) {
      if (!alive.has(key)) {
        delete state[key]
        dirty = true
      }
    }

    const remind: Array<{ d: DraftSummary; rec: DraftWatchRecord }> = []
    for (const { d, 身份, 签名 } of seen) {
      const rec = state[身份]
      if (!d.问题.length) {
        if (rec) {
          delete state[身份]
          dirty = true
        }
        continue
      }
      if (d.问题.some((p) => p.includes(STILL_EDITING))) continue // 还在写：下一遍再看，不算问题也不催
      if (!rec) {
        state[身份] = { 阶段: '空闲', 签名, 改了: 0, 停: false }
        dirty = true
      }
      const r = state[身份]!
      if (r.停) continue
      if (d.问题.some(unsafeProblem)) {
        r.停 = true
        r.原因 = 'unsafe'
        r.已告诉 = false
        dirty = true
        continue
      }
      if (r.阶段 === '返修中') {
        const t = this.deps.turnSince(chief, r.发话于)
        // 重启时启动流程会给没跑完的一轮补「被打断」；那是应用退出，不是这一轮跑完了，不能当结果结算。
        // 但大脑自己退出（Codex 写完文件后退出）带的「退出了」不算应用退出：已经写进去的要照常结算。
        const interrupted = !!t.error && t.error.includes('被打断') && !/退出了|停不下来/.test(t.error)
        const settled = t.started && t.ended && !interrupted && t.error !== WAIT_CHAT
        if (!settled) {
          // 没发出去、没跑完、或重启前停半截：当没发过，重新提醒（不记一次改动）
          r.阶段 = '空闲'
          r.签名 = 签名
          delete r.进程
          delete r.发话于
          dirty = true
        } else if (t.stopped) {
          // 老板自己叫停的：不再自动叫，也不追着说
          r.阶段 = '空闲'
          delete r.进程
          delete r.发话于
          r.停 = true
          r.已告诉 = true
          dirty = true
        } else if (签名 !== r.签名) {
          // 总管真改了：先算这一次；即使这一轮最后断网/报错，也已经写进去了（复查意见 13）
          r.改了 += 1
          r.阶段 = '空闲'
          r.签名 = 签名
          delete r.进程
          delete r.发话于
          delete r.发不出
          dirty = true
          if (r.改了 >= DRAFT_ATTEMPT_LIMIT) {
            r.停 = true
            r.原因 = 'attempts'
            r.已告诉 = false
          } else if (t.error && transientError(t.error)) {
            // 写完才断的：先退避一下再叫下一轮，别立刻又撞上
            r.下次 = new Date(now.getTime() + RETRY_MS).toISOString()
          }
        } else if (t.error && transientError(t.error)) {
          // 发出去后实际没连上（断网、登录失效、限流）：退避 60 秒再试，不算改了草稿
          r.阶段 = '空闲'
          delete r.进程
          delete r.发话于
          r.发不出 = (r.发不出 ?? 0) + 1
          if (r.发不出 >= DRAFT_ATTEMPT_LIMIT) {
            r.停 = true
            r.原因 = 'sendfail'
            r.已告诉 = false
            r.为什么 = t.error.length > 80 ? `${t.error.slice(0, 78)}…` : t.error
          } else {
            r.下次 = new Date(now.getTime() + RETRY_MS).toISOString()
          }
          dirty = true
        } else {
          // 这一轮结束却一点没改：不马上再叫，告诉老板这一轮没改成功
          r.阶段 = '空闲'
          delete r.进程
          delete r.发话于
          r.停 = true
          dirty = true
          r.原因 = 'stuck'
          r.已告诉 = false
        }
      }
      if (!r.停 && r.阶段 === '空闲' && (!r.下次 || new Date(r.下次).getTime() <= now.getTime())) remind.push({ d, rec: r })
    }

    // 停手了还没告诉老板的，各说一句大白话
    for (const { d, 身份 } of seen) {
      const r = state[身份]
      if (!r || !r.停 || r.已告诉) continue
      try {
        this.deps.note(chief, bossText(d, r.原因 ?? 'stuck', r.为什么))
        r.已告诉 = true
        dirty = true
      } catch {
        // 记一笔没成：下一遍再试
      }
    }

    if (remind.length) {
      // 先记成返修中再发：发不出去 / 重启时有个准
      for (const { d, rec } of remind) {
        rec.阶段 = '返修中'
        rec.签名 = draftSignature(d)
        rec.进程 = pid
        rec.发话于 = now.toISOString()
        delete rec.下次
      }
      dirty = true
      this.save(state)
      const note = `Crewdeck 检查草稿：${remind.map(({ d }) => `「${d.名字 || d.id}」`).join('、')}还没过，先让总管改好，过了再出「入职」卡。`
      try {
        await this.deps.remind(chief, reminderText(remind.map(({ d }) => d)), note)
      } catch (err) {
        const why = (err as Error).message || '原因不明'
        for (const { rec } of remind) {
          rec.阶段 = '空闲'
          delete rec.进程
          if (connectivity.blocked) continue
          rec.发不出 = (rec.发不出 ?? 0) + 1
          if (rec.发不出 >= DRAFT_ATTEMPT_LIMIT) {
            rec.停 = true
            rec.原因 = 'sendfail'
            rec.已告诉 = false
            rec.为什么 = why.length > 80 ? `${why.slice(0, 78)}…` : why
          } else {
            rec.下次 = new Date(now.getTime() + RETRY_MS).toISOString()
          }
        }
        this.save(state)
        return
      }
      // 发出去过：清掉上次的退避时间（退避计数留着，等这一轮正常结算或改好再清）
      for (const { rec } of remind) delete rec.下次
    }
    if (dirty) this.save(state)
  }
}

// 从这次返修发话之后那一轮的情况：开没开、跑完没有、老板停没停、最后报了什么错
export const chiefTurnSince = (dir: string, since?: string): { started: boolean; ended: boolean; stopped: boolean; error?: string } => {
  try {
    const entries = readTail(dir)
    // 认「这次返修发话之后开的那一轮」：不是最后一轮（老板之后聊别的事、那轮报错不能算到草稿上）
    let at = -1
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]!
      if (e.类 !== '标记' || e.内容 !== '开始') continue
      if (!since || new Date(e.时间).getTime() >= new Date(since).getTime()) {
        at = i
        break
      }
    }
    if (at < 0) return { started: false, ended: false, stopped: false }
    let end = -1
    for (let i = at + 1; i < entries.length; i++) {
      const e = entries[i]!
      if (e.类 === '标记' && (e.内容 === '结束' || e.内容 === '被打断')) {
        end = i
        break
      }
    }
    const rest = end >= 0 ? entries.slice(at, end + 1) : entries.slice(at)
    const ended = end >= 0
    if (rest.some(e => e.类 === '标记' && e.内容 === WAIT_CHAT)) return { started: true, ended, stopped: false, error: WAIT_CHAT }
    const outcome = turnOutcome(rest)
    const stopped = outcome?.结果 === '被你停下' || (outcome?.结果 === '出错停住' && !!outcome.一句 && outcome.一句.includes('停不下来，关掉了大脑'))
    return {
      started: true,
      ended,
      stopped,
      ...(outcome?.结果 === '出错停住' && outcome.一句 ? { error: outcome.一句 } : {})
    }
  } catch {
    return { started: false, ended: false, stopped: false }
  }
}
