import { connectivity, RESUME_PROMPT, WAKING } from './connectivity'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { LogEntry, QueuedMessage, SendFile } from '../shared/types'
import { deliveryStatus } from '../shared/choice'
import { turnOutcome } from '../shared/outcome'
import { storeAttachments, removeStored, type Checked } from './attachments'
import { safePath } from './employees/writer'
import { readLog } from './conversation/log'
import { redact, redactDeep } from './conversation/redact'

const UNKNOWN = '送达未确认'
const MESSAGE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u

type StoredFile = { 名字: string; 路径?: string }
export interface QueueItem {
  id: string
  text: string
  after: number
  files: StoredFile[]
  /** 入队时用的接收方（official 或 供应商/模型）；出队时对不上就不发。 */
  接收方?: string
  等联网?: true
  /** 盯：断的是盯盘叫醒的那一轮，说的是哪件事。 */
  续接?: { 目标: string; 会话?: string; 次数: number; 盯?: string }
  intent?: true
  reason?: string
  /** 老板写下这句的时刻（ISO）：排队很久才送达时，用它算他是不是已经看过汇报。 */
  at?: string
}
interface Saved {
  items: QueueItem[]
  question?: number
}

export function messageText(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('消息不对')
  const text = raw.replace(/\s+$/u, '')
  if (text.length > 20000) throw new Error('消息太长，最多 20000 个字')
  return text
}

/** 旧档案只在第一次读取时补待答位。例行任务和写在「开始」之前却没发成的文字不会清掉它。 */
function previousQuestion(entries: LogEntry[]): number | undefined {
  let end = entries.length - 1
  let question: number | undefined
  let sent = false
  for (let i = end; i >= 0; i--) {
    const entry = entries[i]!
    if (entry.类 === '标记' && entry.内容 === '开始') {
      const result = turnOutcome(entries.slice(i, end + 1), (seq) => { question = seq })
      if (result?.结果 === '问了你') return question
      sent = result?.结果 === '做完了' || entries.slice(i + 1, end + 1).some((e) => e.类 === '员工')
      end = i - 1
    }
    if (entry.类 === '你' && !entry.例行任务 && typeof entry.内容 === 'string' && entry.内容.trim()) {
      if (entry.消息ID || sent || deliveryStatus(entries, i) === '已确认') return undefined
      sent = false
    }
  }
  return undefined
}

/** 每个员工目录身份一份队列，由主进程串行写入。 */
export class SendQueue {
  private readonly folder: string
  private data: Saved
  /** 重开或撤回时已有的队列按序放行，跨联网等再次唤醒也有效。 */
  private ordered = new Set<string>()

  constructor(state: string, dir: string, identity: string) {
    this.folder = SendQueue.folderOf(state, identity)
    let saved: Saved
    try {
      saved = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Saved
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      const question = previousQuestion(readLog(dir).entries)
      this.data = { items: [], question }
      if (question !== undefined) this.restore(this.data)
      return
    }

    if (!Array.isArray(saved.items) || saved.items.some((item) => !MESSAGE_ID.test(item.id))) throw new Error('待发消息文件读不出')
    this.data = saved
    const confirmed = saved.items.some((item) => item.intent)
      ? new Map(readLog(dir).entries.filter((e) => e.消息ID).map((e) => [e.消息ID!, e.序号]))
      : new Map<string, number>()
    const items = saved.items.flatMap((item) => {
      if (confirmed.has(item.id)) return []
      return [item.intent ? { ...item, reason: UNKNOWN } : item]
    })
    const question = saved.question
    const answered = question !== undefined && saved.items.some((item) => !item.续接 && item.text.trim() && (confirmed.get(item.id) ?? 0) > question)
    if (saved.items.length) {
      this.ordered = new Set(items.map(item => item.id))
      this.restore({ items, question: answered ? undefined : question })
      for (const id of confirmed.keys()) if (MESSAGE_ID.test(id)) this.cleanup(id)
    }
  }

  private static folderOf(state: string, identity: string): string {
    const key = crypto.createHash('sha256').update(identity).digest('hex')
    return path.join(state, '待发消息', key)
  }

  static exists(state: string, identity: string) {
    return fs.existsSync(path.join(SendQueue.folderOf(state, identity), '队列.json'))
  }

  static forgetIdentity(state: string, identity: string): void {
    fs.rmSync(SendQueue.folderOf(state, identity), { recursive: true, force: true })
  }

  private restore(data: Saved): void {
    try {
      this.save(data, true)
    } catch {
      // 这次先用对账后的状态；原文件还在，下次仍可对账。
    }
  }

  private get file(): string {
    return path.join(this.folder, '队列.json')
  }

  /** 内存里改了、还没写进盘。 */
  private unsaved = false

  private save(data: Saved, live = false): void {
    // 回执和收尾即使写不进盘也先保留在内存，重开再按对话中的消息编号对账。
    if (live) { this.data = data; this.unsaved = true }
    fs.mkdirSync(this.folder, { recursive: true, mode: 0o700 })
    const temp = `${this.file}.tmp`
    fs.writeFileSync(temp, JSON.stringify(data), { mode: 0o600 })
    fs.renameSync(temp, this.file)
    this.data = data
    this.unsaved = false
  }

  private pastePath(id: string, index: number): string {
    return path.join(this.folder, id, String(index))
  }

  private cleanup(id: string): void {
    try {
      fs.rmSync(path.join(this.folder, id), { recursive: true, force: true })
    } catch {
      // 队列已结算，暂存清理失败不影响送达。
    }
  }

  /** 与待发队列使用同一条未答问题，避免把后来的进度当成题面。 */
  get questionSeq(): number | undefined {
    return this.data.question
  }

  get waiting(): boolean {
    return this.data.question !== undefined
  }

  get length(): number {
    return this.data.items.length
  }

  snapshot(): QueuedMessage[] {
    return this.data.items.filter(item => !item.续接 || item.reason).map(({ id, text, files, reason }) => ({
      id, 文字: text, 附件: files.map((file) => redact(file.名字)),
      状态: reason ? '还没发' : connectivity.waking ? WAKING : connectivity.blocked ? '断网了，联网后自动发' : '排队中',
      ...(reason ? { 原因: reason } : {}),
      可发: this.isHead(id) && !!reason && reason !== UNKNOWN
    }))
  }

  /** 明确失败的轮排到后续发话前面。复用发前落意图、回执后按消息号对账，送达不确定就不自动发。 */
  resume(续接: NonNullable<QueueItem['续接']>, 接收方: string, after: number) {
    const item: QueueItem = { id: crypto.randomUUID(), text: RESUME_PROMPT, files: [], after, 续接, 接收方, 等联网: true }
    this.save({ ...this.data, items: [item, ...this.data.items] })
  }

  enqueue(text: string, files: Checked[], after: number, 接收方?: string): void {
    if (!text.trim() && !files.length) throw new Error('消息是空的')
    const id = crypto.randomUUID()
    try {
      const stored = files.map((file, i): StoredFile => {
        if (file.来 === 'path') return { 名字: file.记.名字, 路径: file.给.路径 }
        const dest = this.pastePath(id, i)
        fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 })
        fs.writeFileSync(dest, Buffer.from(file.数据, 'base64'), { mode: 0o600 })
        return { 名字: file.名字 }
      })
      // 接收方要存下来：出队时拿它和那时选的模型比，对不上就停在「还没发」，不悄悄发给别家（#106 审核 1-1）
      this.save({ ...this.data, items: [...this.data.items, { id, text: redact(text), files: stored, after, ...(connectivity.blocked ? { 等联网: true as const } : {}), at: new Date().toISOString(), ...(接收方 ? { 接收方 } : {}) }] })
    } catch (err) {
      this.cleanup(id)
      throw err
    }
  }

  isHead(id: string): boolean {
    return this.data.items[0]?.id === id
  }

  /** 本次打开才冻住的话可以等老板另行处理，不挡他看到问题后打的回答。 */
  private firstPending(): QueueItem | undefined {
    return this.data.items.find(item => !item.reason || this.ordered.has(item.id))
  }

  get canSendDirectly(): boolean {
    // 只有还等着自动发的话才排在新话前面。ordered 只管旧话的放行顺序。
    return !this.data.items.some(item => !item.reason)
  }

  /** 断网中断的那一轮还等着接回原来的会话。 */
  get resuming(): boolean {
    return this.data.items.some(item => item.续接 && !item.reason)
  }

  next(): QueueItem | undefined {
    const item = this.firstPending()
    return item && !item.reason && !item.intent ? item : undefined
  }

  get(id: string): QueueItem {
    const item = this.data.items.find((row) => row.id === id)
    if (!item) throw new Error('这条待发消息已经处理了')
    return item
  }

  files(item: QueueItem): SendFile[] {
    return item.files.map((file, i) => {
      if (file.路径) return { 路径: file.路径 }
      try {
        return { 名字: file.名字, 数据: fs.readFileSync(this.pastePath(item.id, i)).toString('base64') }
      } catch {
        throw new Error(`附件「${file.名字}」找不到了，撤回后重新选一下`)
      }
    })
  }

  private replace(item: QueueItem, changes: Partial<QueueItem>, live = false): void {
    this.save({ ...this.data, items: this.data.items.map((old) => old.id === item.id ? { ...old, ...changes } : old) }, live)
  }

  /** 你点了「发出」：照你现在选的模型发，把接收方改成现在的。 */
  retarget(item: QueueItem, 接收方?: string): void {
    this.replace(item, { 接收方, 续接: undefined })
  }

  begin(item: QueueItem): void {
    this.replace(item, { intent: true, reason: undefined })
  }

  failed(item: QueueItem, reason: string, unknown: boolean): void {
    this.replace(item, { intent: unknown ? true : undefined, reason: unknown ? UNKNOWN : redact(reason) }, true)
  }

  remove(id: string, live = false): void {
    this.save({ ...this.data, items: this.data.items.filter((item) => item.id !== id) }, live)
    this.ordered.delete(id)
    // 撤回后还有待自动发的话时，从新队首开始。只剩本次停下的话时，不挡之后的新话。
    if (this.next()) this.ordered = new Set(this.data.items.map(item => item.id))
    this.cleanup(id)
  }

  delivered(id: string, seq: number): void {
    const item = this.get(id)
    const question = this.data.question
    this.save({
      items: this.data.items.filter((row) => row.id !== id),
      question: !item.续接 && item.text.trim() && question !== undefined && question < seq ? undefined : question
    }, true)
    this.ordered.delete(id)
    this.cleanup(id)
  }

  /** 关闭前把没送到的文字和粘贴内容存进这段对话的归档。返回挪废纸篓失败时的回退。 */
  archiveUnsent(dir: string): () => void {
    if (!this.data.items.length) return () => undefined
    const file = safePath(dir, path.join('对话', '关掉时没发出.json'), { makeParents: true })
    const temp = file + '.' + crypto.randomUUID() + '.tmp'
    const copies: string[] = []
    try {
      const entries = this.data.items.map((item) => ({
        文字: item.text,
        附件: item.files.map((attachment, index) => {
          if (attachment.路径) return attachment
          const data = fs.readFileSync(this.pastePath(item.id, index))
          const stored = storeAttachments(dir, [{ 来: 'paste', 名字: attachment.名字, 数据: data.toString('base64') }])
          copies.push(...stored.新存)
          return { ...stored.记[0]!, 名字: attachment.名字 }
        })
      }))
      fs.writeFileSync(temp, JSON.stringify(redactDeep(entries), null, 2) + '\n', { flag: 'wx' })
      fs.renameSync(temp, file)
    } catch (err) {
      removeStored([temp, ...copies])
      throw err
    }
    return () => removeStored([file, ...copies])
  }

  forget(): void {
    fs.rmSync(this.folder, { recursive: true, force: true })
  }

  /** 只冻结引起本轮结果的记录之前入队的条目。 */
  private settle(anchor: number, reason: string, question?: number): void {
    const items = this.data.items.map((item) => {
      if (item.reason || item.intent || item.after >= anchor) return item
      this.ordered.delete(item.id) // 本轮才提问或停下，即便这句是重开带回的，也按这次的结果处理。
      return { ...item, reason }
    })
    if (question !== this.data.question || items.some((item, i) => item !== this.data.items[i])) this.save({ items, question }, true)
  }

  questionEnded(seq: number): void {
    this.settle(seq, '有新问题等你回答', seq)
  }

  asked(seq: number): void {
    if (this.data.question === undefined || this.data.question < seq) this.save({ ...this.data, question: seq }, true)
  }

  /** 新开、撤回：等你答的那道整个换掉（没有就清掉）；没写进盘就报错，下次再写。 */
  reopen(question?: number): void {
    if (this.unsaved || this.data.question !== question) this.save({ ...this.data, question }, true)
  }

  sent(seq: number): void {
    if (this.data.question !== undefined && this.data.question < seq) this.save({ ...this.data, question: undefined }, true)
  }

  freeze(anchor: number, reason: string): void {
    this.settle(anchor, reason, this.data.question)
  }
}
