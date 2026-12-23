import { useRef, useState } from 'react'
import { choiceState } from '../shared/choice'
import { replyText, type AskReply } from '../shared/ask'
import type { LogEntry, Runtime, SendFile } from '../shared/types'
import type { CardContent } from './components/ApprovalCard'
import { readBase64, type PendingFile } from './components/Attachments'

// 员工问你问题的那张卡（#150，定稿 specs/提问卡/定稿/）：找出还没答的，记住你选到哪、写了什么。四家大脑共用。

export interface AskItem {
  题: string
  选项: string[]
  说明?: string[]
  多选?: boolean
  保密?: boolean
  /** 只能从选项里挑，不能自己写。 */
  只选?: boolean
}
export interface OpenAsk {
  key: string
  题: AskItem[]
  /** 正式问的那张卡：停着等你，答了才往下做。 */
  卡?: string
  题号?: string[]
  /** 边干边问的那条回话。 */
  序号?: number
}

/** 还没答的提问：停着等的排前面，其余先问的先答。 */
export function openAsks(entries: LogEntry[], rt: Pick<Runtime, '待答' | '已答'> | undefined): OpenAsk[] {
  const formal = entries.flatMap((e): OpenAsk[] => {
    const c = e.内容 as CardContent & { 状态?: string }
    if (e.类 !== '确认' || c.状态 !== '等你' || c.种类 !== '选择题' || !rt?.待答.includes(c.卡) || rt.已答?.[c.卡]) return []
    const qs = c.问题 ?? []
    return [{
      key: `卡:${c.卡}`, 卡: c.卡, 题号: qs.map((q) => q.id),
      题: qs.map((q) => ({ 题: q.问题 || q.标题, 选项: q.选项, ...(q.说明 ? { 说明: q.说明 } : {}), ...(q.多选 ? { 多选: true } : {}), ...(q.保密 ? { 保密: true } : {}), ...(q.可自填 || !q.选项.length ? {} : { 只选: true }) }))
    }]
  })
  const waiting = new Set(choiceState(entries).unanswered)
  const loose = entries.filter((e) => waiting.has(e.序号)).map((e): OpenAsk => ({ key: `话:${e.序号}`, 序号: e.序号, 题: e.选择!.map((q) => ({ 题: q.标题, 选项: q.选项, ...(q.说明 ? { 说明: q.说明 } : {}) })) }))
  return [...formal, ...loose]
}

interface Filled {
  页: number
  收: boolean
  发: boolean
  /** 图还在本机读、没交出去：员工闲着也要能点停下取消。 */
  读?: boolean
  错: string
  答: AskReply[]
}

export interface AskView {
  ask: OpenAsk
  后面: number
  页: number
  收: boolean
  发: boolean
  读?: boolean
  错: string
  答: AskReply[]
  files: PendingFile[]
  /** 第 i 题答了没有（选了、写了、放了图都算）。 */
  done: (i: number) => boolean
  turn: (step: 1 | -1) => void
  fold: (on: boolean) => void
  pick: (option: string) => void
  move: (step: 1 | -1) => void
  write: (text: string) => void
  addFiles: (files: File[]) => void
  removeFile: (key: string) => void
  send: () => Promise<void>
}

/** 选一个：点别的就换，再点一下取消；能选几个的各管各的，按原来的先后排。 */
export function picked(q: AskItem, had: string[], option: string): string[] {
  if (had.includes(option)) return had.filter((x) => x !== option)
  return q.多选 ? q.选项.filter((x) => x === option || had.includes(x)) : [option]
}

export async function toSendFiles(files: PendingFile[]): Promise<SendFile[]> {
  const out: SendFile[] = []
  for (const p of files) out.push(p.路径 ? { 路径: p.路径 } : { 名字: p.名字, 数据: await readBase64(p.file) })
  return out
}

export function useAsk(o: {
  id: string | undefined
  entries: LogEntry[] | undefined
  rt: Runtime | undefined
  /** 输入框里有没发的字或附件：来了题先只出一条，不抢你正在写的。 */
  busyTyping: boolean
  attach: Record<string, PendingFile[]>
  addFiles: (box: string, files: File[]) => void
  removeFile: (box: string, key: string) => void
  onCard: (id: string, card: string, answers: Record<string, { 选: number[]; 写: string }>) => Promise<void>
  onPick: (id: string, seq: number, answers: AskReply[], files: SendFile[]) => Promise<void>
  errText: (e: unknown) => string
  /** 你点过几次停下：读图片要一会儿，读完发现又点过停下就不发了。 */
  stops: (id: string) => number
}): AskView | undefined {
  const [all, setAll] = useState<Record<string, Filled>>({})
  const folded = useRef(new Map<string, boolean>()) // 第一次看到这道题时，你是不是正在打字
  const asks = o.id && o.entries ? openAsks(o.entries, o.rt) : []
  const ask = asks[0]
  if (!o.id || !ask) return undefined
  const id = o.id, box = `${id}?${ask.key}`
  if (!folded.current.has(box)) folded.current.set(box, o.busyTyping)
  const empty: Filled = { 页: 0, 收: folded.current.get(box)!, 发: false, 错: '', 答: ask.题.map(() => ({ 选: [], 写: '' })) }
  const now = all[box] ?? empty
  const patch = (p: Partial<Filled> | ((f: Filled) => Partial<Filled>)) => setAll((m) => {
    const f = m[box] ?? empty
    return { ...m, [box]: { ...f, ...(typeof p === 'function' ? p(f) : p) } }
  })
  const setReply = (change: (r: AskReply) => AskReply) => patch((f) => f.发 ? {} : { 错: '', 答: f.答.map((r, i) => (i === f.页 ? change(r) : r)) })
  const fileBox = (i: number) => `${box}/${i}`
  const filesAt = (i: number) => o.attach[fileBox(i)] ?? []
  const done = (i: number) => !!replyText(now.答[i]!) || filesAt(i).length > 0
  const q = ask.题[now.页]!
  const files = ask.题.flatMap((_, i) => filesAt(i))
  return {
    ask, 后面: asks.length - 1, ...now, files: filesAt(now.页), done,
    turn: (step) => patch((f) => f.发 ? {} : { 页: Math.max(0, Math.min(ask.题.length - 1, f.页 + step)) }),
    fold: (on) => patch((f) => f.发 ? {} : { 收: on }),
    pick: (option) => setReply((r) => ({ ...r, 选: picked(q, r.选, option) })),
    move: (step) => setReply((r) => {
      const at = q.选项.indexOf(r.选[0] ?? ''), n = q.选项.length
      return { ...r, 选: [q.选项[at < 0 ? (step > 0 ? 0 : n - 1) : (at + step + n) % n]!] }
    }),
    write: (text) => setReply((r) => ({ ...r, 写: text })),
    addFiles: (fs) => {
      if (now.发) return
      if (ask.卡) patch({ 错: '这种问题只能用字回答，图和文件等它接着干了再发。' })
      else o.addFiles(fileBox(now.页), fs)
    },
    removeFile: (key) => { if (!now.发) o.removeFile(fileBox(now.页), key) },
    send: async () => {
      if (now.发 || !ask.题.some((_, i) => done(i))) return
      patch({ 发: true, 读: !ask.卡 && files.length > 0, 错: '' })
      const stops = o.stops(id)
      try {
        if (ask.卡) await o.onCard(id, ask.卡, Object.fromEntries(now.答.flatMap((r, i) => replyText(r) ? [[ask.题号![i]!, { 选: r.选.map((x) => ask.题[i]!.选项.indexOf(x)), 写: r.写 }]] : [])))
        else {
          const ready = await toSendFiles(files)
          if (o.stops(id) !== stops) throw new Error('你停下了')
          patch({ 读: false })
          await o.onPick(id, ask.序号!, now.答.map((r, i) => ({ ...r, 件: filesAt(i).length })), ready)
        }
        ask.题.forEach((_, i) => filesAt(i).forEach((f) => o.removeFile(fileBox(i), f.key)))
        patch((f) => ({ 答: f.答.map((r, i) => (ask.题[i]!.保密 ? { 选: [], 写: '' } : r)) })) // 送到了：保密的字不留在窗口里；卡等记录到了自己收
      } catch (e) {
        const why = o.errText(e)
        patch({ 发: false, 读: false, 错: /点了停下|^你停下了/.test(why) ? '你停下了，这个回答没发出去，选的和写的都还在。' : `没发出去：${why.replace(/^没发出去：/, '')}` })
      }
    }
  }
}
