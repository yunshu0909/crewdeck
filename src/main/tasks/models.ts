import fs from 'node:fs'
import path from 'node:path'
import { noteLoginStatus } from '../brains/login-status'
import type { BrainInfo } from '../brains/types'
import type { BrainId } from '../../shared/types'

// 模型表（#65）：各家大脑最近一次自己报的可选模型，记进 Crewdeck 状态目录的一份小文件，给员工派活时查名字。
// 只是参考：派活点名的模型对不对，帮手开工那一刻按那家大脑当时报的判，不拿这份可能过时的表拦稿。

export const MODELS_FILE = '大脑可选模型.json'

export interface ModelItem {
  id: string
  名字?: string
  思考: string[]
  /** 这个模型有哪些等级还没问到（DeepSeek 没问过档位、Antigravity 只知道当前那个模型的）：「思考」是空的不代表没有。 */
  思考没问到?: true
  默认?: boolean
}

interface Entry {
  更新: string
  模型: ModelItem[]
}

const BRAINS: readonly BrainId[] = ['claude', 'codex', 'dsh', 'agy']
const NOTE = '各家大脑最近一次自己报的可选模型。派活稿的「模型」写这里的 id，「思考」写那个模型「思考」里的一个；没列的那家还没报过，照样能派，写错了会退回并列出它报的。'

/** fromBrain：大脑刚报的（按各家的标记认没问到的档位）；从文件读回的只认「思考没问到」。 */
function tidy(brain: BrainId, list: unknown, fromBrain = true): ModelItem[] | undefined {
  if (!Array.isArray(list)) return undefined
  const out: ModelItem[] = []
  for (const x of list.slice(0, 200)) {
    if (!x || typeof x !== 'object') continue
    const o = x as Record<string, unknown>
    if (typeof o.id !== 'string' || !o.id || o.id.length > 200) continue
    // DeepSeek 只看「档位」：「有」「无」是问到了（不是当前那个模型也算）；Antigravity 的等级只对它当前那个模型算数（「确认」）
    const asked = brain === 'dsh' ? o.档位 === '有' || o.档位 === '无' : o.确认 !== false
    const unknown = o.思考没问到 === true || (fromBrain && !asked)
    const item: ModelItem = {
      id: o.id,
      ...(typeof o.名字 === 'string' && o.名字 && o.名字 !== o.id ? { 名字: o.名字.slice(0, 100) } : {}),
      思考: !unknown && Array.isArray(o.思考) ? o.思考.filter((e): e is string => typeof e === 'string' && e.length <= 64) : []
    }
    if (unknown) item.思考没问到 = true
    if (o.默认 === true) item.默认 = true
    out.push(item)
  }
  return out.length ? out : undefined
}

export class ModelCatalog {
  readonly file: string
  private entries: Partial<Record<BrainId, Entry>> = {}

  constructor(stateDir: string, private now: () => Date = () => new Date()) {
    this.file = path.join(stateDir, MODELS_FILE)
    try {
      if (!fs.lstatSync(this.file).isFile()) return
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Record<string, unknown>
      for (const b of BRAINS) {
        const e = raw?.[b] as { 更新?: unknown; 模型?: unknown } | undefined
        const list = tidy(b, e?.模型, false)
        if (list) this.entries[b] = { 更新: typeof e?.更新 === 'string' ? e.更新 : '', 模型: list }
      }
    } catch {
      this.entries = {}
    }
  }

  get(brain: BrainId): ModelItem[] | undefined {
    return this.entries[brain]?.模型
  }

  /** 哪家报过这个模型名或思考等级。 */
  has(name: string): boolean {
    return Object.values(this.entries).some((e) => e.模型.some((m) => m.id === name || m.思考.includes(name)))
  }

  /** 大脑报的信息：DeepSeek 目录还没加载完的不算。 */
  noteInfo(info: BrainInfo): void {
    if (!info.供应商) noteLoginStatus(info.脑, info.登录)
    if (info.目录已加载 === false) return
    this.note(info.脑, info.可选模型)
  }

  /** 记下这家这次报的列表；空的、没报的不记（不拿空表顶掉上次的），和上次一样不重写。写不下不挡事。 */
  note(brain: BrainId, list: unknown): void {
    if (!BRAINS.includes(brain)) return
    const fresh = tidy(brain, list)
    if (!fresh) return
    // 这次报的「思考没问到」（新会话还没问那个模型）不顶掉以前问到的：同一个模型留着上次问到的等级
    const before = new Map((this.entries[brain]?.模型 ?? []).filter((m) => !m.思考没问到).map((m) => [m.id, m.思考]))
    const clean = fresh.map((m) => {
      const known = m.思考没问到 ? before.get(m.id) : undefined
      if (!known) return m
      const { 思考没问到: _, ...rest } = m
      return { ...rest, 思考: [...known] }
    })
    if (JSON.stringify(this.entries[brain]?.模型) === JSON.stringify(clean)) return
    this.entries[brain] = { 更新: this.now().toISOString(), 模型: clean }
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.writeFileSync(tmp, JSON.stringify({ 说明: NOTE, ...this.entries }, null, 2) + '\n', { flag: 'wx' })
      fs.renameSync(tmp, this.file)
    } catch (error) {
      fs.rmSync(tmp, { force: true })
      console.error(`[crewdeck] 模型表没存下：${(error as Error).message}`)
    }
  }
}
