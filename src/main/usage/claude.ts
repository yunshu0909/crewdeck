import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { LedgerEntry } from './types'
import { readJsonLine, safeRealpath, walkFiles } from './dedupe'
import { contribute, lateRecord, removeContribution } from './day'
import {
  emptyFour,
  fourTotal,
  normalizeFour,
  sessionKey,
  type CluadeMessage,
  type Four,
  type RawFields,
  type UsageState
} from './types'

export function claudeRoot(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  const raw = env.CLAUDE_CONFIG_DIR?.trim()
  return raw ? path.resolve(raw) : path.join(home, '.claude')
}

export interface ClaudeFileInfo {
  文件: string
  员工: string
  员工身份: string
  名字: string
  /** 顶层会话号（会话账里那个）。 */
  会话号: string
  /** 日档里的会话小计号：主文件是顶层会话号，子代理文件按自己的路径分开。 */
  分会话号: string
  来路: LedgerEntry['来路']
  层级: number
  上一层?: string
  记录根目录: string
}

export interface ClaudeDiscovery {
  文件: ClaudeFileInfo[]
  在: Set<string>
  错误: string[]
}

function sessionIds(ledger: LedgerEntry[]): Map<string, LedgerEntry> {
  const map = new Map<string, LedgerEntry>()
  for (const e of ledger) if (e.大脑 === 'claude' && !map.has(e.会话号)) map.set(e.会话号, e)
  return map
}

/** 找这个员工所有已认会话的 jsonl：主文件 + 任意深度的 subagents。 */
export function discoverClaude(root: string, ledger: LedgerEntry[]): ClaudeDiscovery {
  const known = sessionIds(ledger)
  const out: ClaudeDiscovery = { 文件: [], 在: new Set(), 错误: [] }
  if (!known.size) return out
  const projectsRaw = path.join(root, 'projects')
  if (!fs.existsSync(projectsRaw)) return out
  const projects = safeRealpath(projectsRaw)
  const walked = walkFiles(projects, (name) => name.toLowerCase().endsWith('.jsonl'))
  out.错误.push(...walked.errors)
  const seen = new Set<string>()
  for (const file of walked.files) {
    let real = file
    try {
      real = fs.realpathSync.native(file)
    } catch {
      // 刚被删：跳过
      continue
    }
    if (seen.has(real)) continue
    const rel = path.relative(projects, real)
    if (rel.startsWith('..')) continue
    const parts = rel.split(path.sep)
    const base = path.basename(real).replace(/\.jsonl$/i, '')
    let top: LedgerEntry | undefined
    let level = 1
    let parent: string | undefined
    let matched = false
    if (known.has(base)) {
      top = known.get(base)
      matched = true
    } else {
      for (const part of parts) {
        if (known.has(part)) {
          if (!top) top = known.get(part)
          else {
            parent = part
            level = 1 + parts.slice(0, parts.indexOf(part)).filter((x) => x === 'subagents').length
          }
          matched = true
        }
      }
      // subagents 目录本身说明了层级：父会话在第一段之后。
      if (top && matched) {
        const subagentAt = parts.findIndex((x) => x === 'subagents')
        if (subagentAt >= 0) {
          level = 1 + parts.slice(0, subagentAt + 1).filter((x) => x === 'subagents').length
          parent = parts[subagentAt - 1] && parts[subagentAt - 1] !== path.basename(top.会话号) ? parts[subagentAt - 1] : top.会话号
          if (!parent || parent === path.basename(top.会话号)) parent = top.会话号
        }
      }
    }
    if (!matched || !top) continue
    seen.add(real)
    out.在.add(top.会话号)
    const relPath = path.relative(projects, real).replace(/\.jsonl$/i, '')
    const sub = level > 1 || path.basename(real).replace(/\.jsonl$/i, '') !== top.会话号
    out.文件.push({
      文件: real,
      员工: top.员工,
      员工身份: top.员工身份,
      名字: top.名字,
      会话号: top.会话号,
      分会话号: sub ? `sub:${relPath}` : top.会话号,
      来路: top.来路,
      层级: level,
      ...(level > 1 ? { 上一层: top.会话号 } : {}),
      记录根目录: root
    })
  }
  return out
}

export interface ClaudeRecord {
  时间: number
  模型: string
  消息号?: string
  四项: Four
  原始: RawFields
}

export function parseClaudeLine(line: string): ClaudeRecord | undefined {
  const data = readJsonLine(line)
  const message = data?.message as Record<string, unknown> | undefined
  const usage = message?.usage as Record<string, unknown> | undefined
  if (!usage || typeof usage !== 'object') return undefined
  const ts = data?.timestamp ?? message?.timestamp
  const time = typeof ts === 'number' ? ts : typeof ts === 'string' ? Date.parse(ts) : NaN
  if (!Number.isFinite(time)) return undefined
  const n = (v: unknown): number => {
    const x = Number(v)
    return Number.isFinite(x) && x > 0 ? Math.floor(x) : 0
  }
  const four: Four = {
    输入: n(usage.input_tokens),
    缓存读: n(usage.cache_read_input_tokens ?? usage.cache_read_tokens),
    缓存写: n(usage.cache_creation_input_tokens ?? usage.cache_creation_tokens),
    输出: n(usage.output_tokens)
  }
  if (fourTotal(four) <= 0) return undefined
  const model = typeof message?.model === 'string' && message.model.trim() ? message.model : '未知模型'
  const id = typeof message?.id === 'string' && message.id ? message.id : undefined
  return {
    时间: time,
    模型: model,
    消息号: id,
    四项: four,
    原始: {
      input_tokens: four.输入,
      cache_read_input_tokens: four.缓存读,
      cache_creation_input_tokens: four.缓存写,
      output_tokens: four.输出
    }
  }
}

function lineKey(line: string): string {
  return `行:${crypto.createHash('sha1').update(line).digest('hex')}`
}

export interface IngestResult {
  用量: number
  顺序: number
}

/**
 * 把若干行喂给会话账。同一 message.id 在所有已认文件里只留最终快照：
 * 定稿前收到更晚快照就更正，定稿后只记迟到记录、不改数字。
 */
export function ingestClaudeLines(
  state: UsageState,
  file: ClaudeFileInfo,
  lines: string[],
  startMs: number,
  orderStart: number
): IngestResult {
  let order = orderStart
  let usageCount = 0
  const meta = {
    员工: file.员工,
    员工身份: file.员工身份,
    名字: file.名字,
    大脑: 'claude' as const,
    会话号: file.分会话号,
    来路: file.来路,
    层级: file.层级,
    ...(file.上一层 && file.上一层 !== file.分会话号 ? { 上一层: file.上一层 } : {}),
    记录根目录: file.记录根目录,
    文件: file.文件
  }
  if (file.上一层 && file.上一层 !== file.分会话号) {
    state.父子 ??= {}
    state.父子[sessionKey('claude', file.分会话号)] = file.上一层
  }
  for (const line of lines) {
    order += 1
    const rec = parseClaudeLine(line)
    if (!rec || rec.时间 < startMs) continue
    const key = rec.消息号 ?? lineKey(line)
    const day = beijingDayOf(rec.时间)
    const previous = state.claude[key]
    if (previous && (rec.时间 < previous.时间 || (rec.时间 === previous.时间 && fourTotal(rec.四项) <= fourTotal(previous.四项)))) {
      continue
    }
    if (previous) {
      if (state.定稿[previous.天]) {
        lateRecord(state, previous.天, {
          员工: previous.员工,
          员工身份: previous.员工身份,
          名字: previous.名字,
          会话号: previous.会话号,
          大脑: 'claude',
          来路: previous.来路,
          模型: rec.模型,
          时间: new Date(rec.时间).toISOString(),
          四项: rec.四项,
          原因: '定稿后收到同一 message 更晚的快照，定稿数字不改'
        })
      } else {
        removeContribution(state, {
          员工: previous.员工,
          员工身份: previous.员工身份,
          名字: previous.名字,
          大脑: previous.大脑,
          会话号: previous.会话号,
          来路: previous.来路
        }, previous.天, previous.模型, previous.四项, previous.原始)
        if (contribute(state, meta, day, rec.模型, rec.四项, rec.原始)) usageCount += 1
      }
    } else if (contribute(state, meta, day, rec.模型, rec.四项, rec.原始)) {
      usageCount += 1
    }
    const entry: CluadeMessage = {
      文件: file.文件,
      员工: file.员工,
      员工身份: file.员工身份,
      名字: file.名字,
      大脑: 'claude',
      会话号: file.分会话号,
      来路: file.来路,
      天: day,
      模型: rec.模型,
      时间: rec.时间,
      四项: rec.四项,
      原始: rec.原始,
      顺序: order
    }
    state.claude[key] = entry
  }
  return { 用量: usageCount, 顺序: order }
}

// 避免 day.ts 与这里的循环引用：只在这里用一次 Intl。
// 共用一个格式器：每条事件新建一个会攒下大量原生内存（#48）。
const BEIJING_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
})

function beijingDayOf(ms: number): string {
  const p = BEIJING_DAY.formatToParts(new Date(ms))
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? '00'
  return `${get('year')}-${get('month')}-${get('day')}`
}

/** 文件被删/被搬走：会话小计保留，只标源不在了。 */
export function markClaudeMissing(state: UsageState, session: string): void {
  const bucket = state.会话桶[sessionKey('claude', session)]
  if (bucket) bucket.源已不在 = true
}

/** 读 sessions/<pid>.json 只拿三个字段；同目录的 .key 永不打开。 */
export function readClaudeProcessSession(root: string, pid: number): { 会话号: string; 工作目录?: string; 入口?: string } | undefined {
  const file = path.join(root, 'sessions', `${pid}.json`)
  try {
    const st = fs.lstatSync(file)
    if (!st.isFile() || st.isSymbolicLink()) return undefined
    const o = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
    const id = typeof o.sessionId === 'string' ? o.sessionId : typeof o.session_id === 'string' ? o.session_id : undefined
    if (!id) return undefined
    return {
      会话号: id,
      ...(typeof o.cwd === 'string' ? { 工作目录: o.cwd } : {}),
      ...(typeof o.entrypoint === 'string' ? { 入口: o.entrypoint } : {})
    }
  } catch {
    return undefined
  }
}
