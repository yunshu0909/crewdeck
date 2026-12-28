import fs from 'node:fs'
import path from 'node:path'
import { choiceState } from '../shared/choice'
import { isChatMark } from '../shared/new-chat'
import type { LogEntry, NotifySettings, TurnOutcome, UnseenState } from '../shared/types'
import type { TaskReport } from './tasks/scheduler'
import { rootKey, type Place } from './paths'

const FILE = '没看.json'

export type NotifyKind = '等你定' | '做完了' | '例行' | '盯到了'

export interface Shown {
  员工: string
  种类: NotifyKind
  标题: string
  正文: string
  静音: boolean
  序号?: number
}

type Item = { id: string; key: string; kind: 'reply' | 'choice' | 'blocked' | 'card' | 'done' }
type Saved = { unseen: string[]; counts?: Record<string, number>; lastAt?: Record<string, number>; items: Item[]; shelved?: Record<string, Item[]> }

export interface NotifyDeps {
  place: Place
  settings: () => NotifySettings
  nameOf: (id: string) => string
  show: (n: Shown, onClick: () => void, shouldDeliver: () => boolean) => void
  exists?: (id: string) => boolean
  badge: (n: number) => void
  /** 没看的员工变了：名单、每人上次看过以后新来几轮（红色数字）、最后一条新回复的时刻（侧栏「等你的」排序和时间）。 */
  changed: (unseen: UnseenState) => void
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
  /** 没看的员工 → 上次看过以后新来的轮数。 */
  private unseen: Map<string, number>
  /** 没看的员工 → 最后一次加一的时刻（毫秒）。 */
  private lastAt: Map<string, number>
  /** 同一个序号（问卡、收轮）只算一次：记每人最近算过的序号。 */
  private lastCounted = new Map<string, string>()
  /** 这一轮已经算过数的员工：一轮里挂的卡、出的选择题和最后收轮合起来只算一次，大脑收轮时清掉。 */
  private counting = new Set<string>()
  /** 刚收掉的那一轮已经算过数（大脑先报收轮，通知稍后才到，两头对上）。 */
  private closedCounted = new Set<string>()
  /** 每人最新一条公开内容的序号，和你看到哪一条为止：看过的旧话收轮时不再算。 */
  private latest = new Map<string, number>()
  private readThrough = new Map<string, number>()
  private items: Item[]
  /** 点「新开对话」时收起来的待答，撤回时放回去。 */
  private shelved: Record<string, Item[]>
  private viewing: { id?: string; focused: boolean } = { focused: false }
  private lastTurn = new Map<string, number>()
  private serial = 0

  constructor(private d: NotifyDeps) {
    const data = this.read()[rootKey(d.place)] as Partial<Saved> | string[] | undefined
    // 旧版只记录了哪些员工没看，保留侧栏点。逐件数字从新记录开始算。
    const ids = Array.isArray(data) ? data : data?.unseen
    const saved = !Array.isArray(data) && data?.counts && typeof data.counts === 'object' ? data.counts : {}
    this.unseen = new Map((Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : []).map((id) => {
      const n = Number((saved as Record<string, unknown>)[id])
      return [id, Number.isInteger(n) && n > 0 ? n : 1] as [string, number]
    }))
    // 旧存档没有时刻：按读到存档的这一刻算
    const at = !Array.isArray(data) && data?.lastAt && typeof data.lastAt === 'object' ? data.lastAt as Record<string, unknown> : {}
    const loaded = Date.now()
    this.lastAt = new Map([...this.unseen.keys()].map((id) => {
      const t = Number(at[id])
      return [id, Number.isFinite(t) && t > 0 ? t : loaded] as [string, number]
    }))
    this.items = Array.isArray((data as Partial<Saved>)?.items)
      ? (data as Saved).items.filter((item) => item && typeof item.id === 'string' && typeof item.key === 'string' && ['reply', 'choice', 'blocked', 'done'].includes(item.kind))
      : []
    const shelved = (data as Partial<Saved>)?.shelved
    this.shelved = shelved && typeof shelved === 'object' ? shelved : {}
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
      const data: Saved = { unseen: [...this.unseen.keys()], counts: Object.fromEntries(this.unseen), lastAt: Object.fromEntries(this.lastAt), items: this.items, shelved: this.shelved }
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
    return [...this.unseen.keys()].filter((id) => this.d.exists?.(id) ?? true)
  }

  /** 每个没看的员工上次看过以后新来几轮（只含还在的员工）。 */
  counts(): Record<string, number> {
    return Object.fromEntries([...this.unseen].filter(([id]) => this.d.exists?.(id) ?? true))
  }

  /** 侧栏「等你的」要的一份：名单、数目、最后一条新回复的时刻（只含还在的员工）。 */
  snapshot(): UnseenState {
    const ids = this.list()
    return { 名单: ids, 数目: this.counts(), 时间: Object.fromEntries(ids.map((id) => [id, this.lastAt.get(id) ?? Date.now()])) }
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
    this.d.changed(this.snapshot())
  }

  setViewing(id: string | undefined, focused: boolean): void {
    this.viewing = { id, focused }
    if (!id || !focused) return this.settingsChanged()
    // 看过了：看到最新一条为止；这一轮剩下的部分等你切走以后再来，要重新算
    this.counting.delete(id)
    this.closedCounted.delete(id)
    const last = this.latest.get(id)
    if (last !== undefined) this.readThrough.set(id, last)
    this.lastAt.delete(id)
    const unseen = this.unseen.delete(id)
    if (!this.remove(id, (item) => item.kind === 'done') && unseen) this.changed()
  }

  /** 员工在一轮里说了话：只记下说到哪，不亮红。人还在干，点进去也没事可做；等收轮（turnEnded）再算。 */
  touched(id: string, seq?: number): void {
    this.note(id, seq)
  }

  /** 一轮里要你拿主意（挂了卡、出了选择题）：不等收轮，当场加一；这一轮只算一次。 */
  private needsYou(id: string, seq: number): void {
    this.note(id, seq)
    if (this.watching(id) || this.already(id, seq) || this.seen(id, seq)) return
    if (this.counting.has(id)) return
    this.counting.add(id)
    this.closedCounted.delete(id)
    this.bump(id)
  }

  /** 大脑收了这一轮（每轮都有，不管弹不弹通知，比如派活后静默收尾）：下一句话就是新的一轮。 */
  roundClosed(id: string): void {
    if (this.counting.delete(id)) this.closedCounted.add(id)
    else this.closedCounted.delete(id)
  }

  /** 记下最新一条公开内容；正看着它时，也就看到了这一条。 */
  private note(id: string, seq?: number): void {
    if (seq === undefined) return
    if (seq > (this.latest.get(id) ?? -Infinity)) this.latest.set(id, seq)
    if (this.watching(id)) this.readThrough.set(id, Math.max(seq, this.readThrough.get(id) ?? -Infinity))
  }

  /** 这条你已经看到了。 */
  private already(id: string, seq?: number): boolean {
    const through = this.readThrough.get(id)
    return seq !== undefined && through !== undefined && seq <= through
  }

  /** 轮外来的一条（比如派活回执）：正在一轮里就并进这一轮，不然单算一条。 */
  noted(id: string): void {
    if (this.watching(id) || this.counting.has(id)) return
    this.bump(id)
  }

  /** 这个序号算过了吗；没算过就记下。 */
  private seen(id: string, seq?: number): boolean {
    if (seq === undefined) return false
    if (this.lastCounted.get(id) === String(seq)) return true
    this.lastCounted.set(id, String(seq))
    return false
  }

  private bump(id: string): void {
    this.unseen.set(id, (this.unseen.get(id) ?? 0) + 1)
    this.lastAt.set(id, Date.now())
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
    this.lastCounted.delete(id)
    this.counting.delete(id)
    this.closedCounted.delete(id)
    this.latest.delete(id)
    this.readThrough.delete(id)
    this.lastAt.delete(id)
    delete this.shelved[id]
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

  /** 换大脑：旧选择题收掉。新开对话：等你答的先收起来；撤回：那段里问的不算了，收起来的还答得了就放回去，不再弹。 */
  marked(id: string, mark: LogEntry, entries: () => LogEntry[]): void {
    if (String(mark.内容).startsWith('换成了')) this.remove(id, (item) => item.kind === 'choice')
    if (!isChatMark(mark)) return
    const asks = this.items.filter((item) => item.id === id && (item.kind === 'reply' || item.kind === 'choice'))
    let back: Item[] = []
    if (!mark.分段!.撤回) this.shelved[id] = asks
    else {
      const open = choiceState(entries()).unanswered.map(String)
      back = (this.shelved[id] ?? []).filter((item) => item.kind === 'reply' || open.includes(item.key))
      delete this.shelved[id]
    }
    this.items = [...this.items.filter((item) => !asks.includes(item)), ...back]
    this.changed()
  }

  question(id: string, what: string, seq: number): void {
    this.needsYou(id, seq)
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

  /** 盯盘请员工说的那一轮说完了：弹没弹过只有盯盘知道，由它弹；返回空的是别的例行任务。 */
  watchEnded?: (id: string, 事: string, text: string, seq?: number) => '弹了' | '弹过' | undefined

  /** 盯盘到了：跟「要你回的事」同一个开关，会响一声。 */
  watchHit(id: string, 标题: string, 正文: string, 序号?: number): void {
    const shouldDeliver = () => !this.watching(id) && this.d.settings().问了你
    if (!shouldDeliver()) return
    this.d.show({ 员工: id, 种类: '盯到了', 标题, 正文: clip(正文), 静音: false, 序号 }, () => this.d.open(id, 序号), shouldDeliver)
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
    // 一轮收尾：这一轮前面挂卡、出选择题时已经算过数，就不再加
    const counted = this.counting.delete(id) || this.closedCounted.delete(id)
    this.note(id, ctx.seq)
    if (outcome.结果 === '被你停下' || outcome.一句 === '停不下来，关掉了大脑') return
    if (ctx.seq !== undefined) {
      if (this.lastTurn.get(id) === ctx.seq) return
      this.lastTurn.set(id, ctx.seq)
    }
    if (outcome.结果 === '做完了' && !last) return
    if (!this.watching(id) && !this.already(id, ctx.seq) && !this.seen(id, ctx.seq) && !counted) this.bump(id)
    const key = String(ctx.seq ?? `session:${Date.now()}:${++this.serial}`)
    if (!ctx.routine && !this.watching(id)) {
      if (ctx.reports?.length) {
        for (const report of ctx.reports) this.add({ id, kind: 'done', key: `${key}:${report.uuid}` })
      } else if (outcome.结果 === '做完了') {
        this.add({ id, kind: 'done', key })
      }
    }
    const watch = ctx.routine && last && outcome.结果 !== '出错停住' ? this.watchEnded?.(id, ctx.routine, last, ctx.seq) : undefined
    if (outcome.结果 !== '做完了') {
      const kind = outcome.结果 === '出错停住' ? 'blocked' : ctx.choice ? 'choice' : 'reply'
      if (this.add({ id, kind, key }) && watch !== '弹了') {
        this.pop(id, '等你定', last ?? outcome.一句 ?? '它问了你一句', ctx.seq)
      }
      return
    }
    if (watch) return
    const title = ctx.routine ?? ctx.reports?.map((report) => report.title).join('、')
    this.pop(id, ctx.routine ? '例行' : '做完了', title ? `${title}：${last}` : last!, ctx.seq)
  }

  asked(id: string, what: string, seq: number, card: string): void {
    this.needsYou(id, seq)
    if (this.add({ id, kind: 'card', key: card })) this.pop(id, '等你定', what, seq)
  }
}
