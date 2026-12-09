import fs from 'node:fs'
import path from 'node:path'
import type { NotifySettings, TurnOutcome } from '../shared/types'
import type { TaskReport } from './tasks/scheduler'
import { rootKey, type Place } from './paths'

const FILE = '没看.json'

export type NotifyKind = '等你定' | '做完了' | '例行'

export interface Shown {
  员工: string
  种类: NotifyKind
  标题: string
  正文: string
  静音: boolean
  序号?: number
}

type Item = { id: string; key: string; kind: 'reply' | 'choice' | 'blocked' | 'card' | 'done' }
type Saved = { unseen: string[]; items: Item[] }

export interface NotifyDeps {
  place: Place
  settings: () => NotifySettings
  nameOf: (id: string) => string
  show: (n: Shown, onClick: () => void, shouldDeliver: () => boolean) => void
  exists?: (id: string) => boolean
  badge: (n: number) => void
  changed: (ids: string[]) => void
  open: (id: string, seq?: number) => void
}

export type TurnNotice = { seq?: number; choice?: boolean; routine?: string; reports?: TaskReport[] }

/** 需要用户完成一步才能继续，也属于待回，即使员工用了陈述句。 */
export const explicitHelp = (line: string): boolean =>
  /^\s*(?:请你|需要你|得你|麻烦你|请老板|需要老板).{0,28}(?:拍板|选一个|选定|确认|登录|授权|回复|批准|提供)/.test(line)

export function clip(text: string, max = 120): string {
  const chars = Array.from(text.replace(/\s+/g, ' ').trim())
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('')
}

export class Notifier {
  private unseen: Set<string>
  private items: Item[]
  private viewing: { id?: string; focused: boolean } = { focused: false }
  private lastTurn = new Map<string, number>()
  private serial = 0

  constructor(private d: NotifyDeps) {
    const data = this.read()[rootKey(d.place)] as Partial<Saved> | string[] | undefined
    // 旧版只记录了哪些员工没看，保留侧栏点。逐件数字从新记录开始算。
    const ids = Array.isArray(data) ? data : data?.unseen
    this.unseen = new Set(Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [])
    this.items = Array.isArray((data as Partial<Saved>)?.items)
      ? (data as Saved).items.filter((item) => item && typeof item.id === 'string' && typeof item.key === 'string' && ['reply', 'choice', 'blocked', 'done'].includes(item.kind))
      : []
  }

  private read(): Record<string, unknown> {
    try {
      const value: unknown = JSON.parse(fs.readFileSync(path.join(this.d.place.state, FILE), 'utf8'))
      if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
    } catch {
      // 第一次打开还没有文件。
    }
    return {}
  }

  private save(): void {
    try {
      const data: Saved = { unseen: [...this.unseen], items: this.items }
      const all = { ...this.read(), [rootKey(this.d.place)]: data }
      fs.mkdirSync(this.d.place.state, { recursive: true })
      const target = path.join(this.d.place.state, FILE)
      const tmp = `${target}.${process.pid}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(all))
      fs.renameSync(tmp, target)
    } catch {
      // 写不进去时，这次打开期间仍按内存里的记录显示。
    }
  }

  list(): string[] {
    return [...this.unseen].filter((id) => this.d.exists?.(id) ?? true)
  }

  private watching(id: string): boolean {
    return this.viewing.focused && this.viewing.id === id
  }

  settingsChanged(): void {
    this.d.badge(this.d.settings().程序坞 ? this.items.filter(({ id }) => this.d.exists?.(id) ?? true).length : 0)
  }

  private changed(): void {
    this.save()
    this.settingsChanged()
    this.d.changed(this.list())
  }

  setViewing(id: string | undefined, focused: boolean): void {
    this.viewing = { id, focused }
    if (!id || !focused) return this.settingsChanged()
    const unseen = this.unseen.delete(id)
    if (!this.remove(id, (item) => item.kind === 'done') && unseen) this.changed()
  }

  touched(id: string): void {
    if (this.watching(id) || this.unseen.has(id)) return
    this.unseen.add(id)
    this.changed()
  }

  private remove(id: string, match: (item: Item) => boolean): boolean {
    const remaining = this.items.filter((item) => item.id !== id || !match(item))
    if (remaining.length === this.items.length) return false
    this.items = remaining
    this.changed()
    return true
  }

  forget(id: string): void {
    this.lastTurn.delete(id)
    const unseen = this.unseen.delete(id)
    if (!this.remove(id, () => true) && unseen) this.changed()
  }

  /** 明确选了哪道题就扣哪道。自由打字按这句之前最新的一件待回计算。 */
  replied(id: string, seq?: number, through = Infinity): void {
    if (seq !== undefined) {
      this.remove(id, (item) => item.kind === 'choice' && item.key === String(seq))
      return
    }
    const latest = this.items.findLast((item) =>
      item.id === id && (item.kind === 'reply' || item.kind === 'choice') &&
      (through === Infinity || Number(item.key) <= through)
    )
    if (latest) this.remove(id, (item) => item === latest)
  }

  recovered(id: string, before: number): void {
    this.remove(id, (item) => item.kind === 'blocked' && Number(item.key) < before)
  }

  closeChoices(id: string): void {
    this.remove(id, (item) => item.kind === 'choice')
  }

  question(id: string, what: string, seq: number): void {
    if (this.add({ id, kind: 'choice', key: String(seq) })) this.pop(id, '等你定', what, seq)
  }

  cardClosed(id: string, card: string): void {
    this.remove(id, (item) => item.kind === 'card' && item.key === card)
  }

  private add(item: Item): boolean {
    if (this.items.some((old) => old.id === item.id && old.kind === item.kind && old.key === item.key)) return false
    if (item.kind === 'blocked') {
      // 没能恢复前，同一对话再试仍是同一次停住。换成最近的记录，件数保持一件。
      this.items = this.items.filter((old) => old.id !== item.id || old.kind !== 'blocked')
    }
    this.items.push(item)
    this.changed()
    return true
  }

  private pop(id: string, 种类: NotifyKind, 正文: string, 序号?: number): void {
    const setting = 种类 === '等你定' ? '问了你' : '做完了'
    const shouldDeliver = () => !this.watching(id) && this.d.settings()[setting]
    if (!shouldDeliver()) return
    this.d.show({ 员工: id, 种类, 标题: `${this.d.nameOf(id)} · ${种类}`, 正文: clip(正文), 静音: 种类 !== '等你定', 序号 },
      () => this.d.open(id, 序号), shouldDeliver)
  }

  /** 只有公开对话中实际出现了问询、结果，或需要用户处理的停顿，才发通知。 */
  turnEnded(id: string, outcome: TurnOutcome, last: string | undefined, ctx: TurnNotice = {}): void {
    if (outcome.结果 === '被你停下' || outcome.一句 === '停不下来，关掉了大脑') return
    if (ctx.seq !== undefined) {
      if (this.lastTurn.get(id) === ctx.seq) return
      this.lastTurn.set(id, ctx.seq)
    }
    if (outcome.结果 === '做完了' && !last) return
    this.touched(id)
    const key = String(ctx.seq ?? `session:${Date.now()}:${++this.serial}`)
    if (!ctx.routine && !this.watching(id)) {
      if (ctx.reports?.length) {
        for (const report of ctx.reports) this.add({ id, kind: 'done', key: `${key}:${report.uuid}` })
      } else if (outcome.结果 === '做完了') {
        this.add({ id, kind: 'done', key })
      }
    }
    if (outcome.结果 !== '做完了') {
      const kind = outcome.结果 === '出错停住' ? 'blocked' : ctx.choice ? 'choice' : 'reply'
      if (this.add({ id, kind, key })) {
        this.pop(id, '等你定', last ?? outcome.一句 ?? '它问了你一句', ctx.seq)
      }
      return
    }
    const title = ctx.routine ?? ctx.reports?.map((report) => report.title).join('、')
    this.pop(id, ctx.routine ? '例行' : '做完了', title ? `${title}：${last}` : last!, ctx.seq)
  }

  asked(id: string, what: string, seq: number, card: string): void {
    this.touched(id)
    if (this.add({ id, kind: 'card', key: card })) this.pop(id, '等你定', what, seq)
  }
}
