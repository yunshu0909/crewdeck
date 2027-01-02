import { pageReminder } from './memory/long-page'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { deliveryStatus } from '../shared/choice'
import { plainLine } from '../shared/outcome'
import type { LogEntry, SidebarAction, SidebarInfo } from '../shared/types'
import { employeeIdentity } from './brains/current'
import { readLog, readTail } from './conversation/log'
import { conversationRecord } from './conversation/target'
import { resolveWorkDir, type Place } from './paths'
import type { Relay } from './relay'
import { tasksOn } from './tasks/enabled'
import { readBook } from './tasks/ledger'
import { viewablePage } from './tasks/pages'
import { firstTime, verdictPage } from './tasks/progress'
import { atomicWrite } from './usage/day'

const time = (iso?: string) => iso ? Date.parse(iso) || 0 : 0
const key = (s: string) => crypto.createHash('sha256').update(s).digest('hex')

interface Card {
  卡: string
  状态: string
  问题?: Array<{ 问题: string; 标题: string }>
  理由?: string
  命令?: string
  文件?: Array<{ 路径: string }>
}

function questions(entries: LogEntry[], waiting: string[], seq?: number): SidebarAction[] {
  // 打字回答可以不选任何选项。待答队列已清掉的旧题不能从历史选择按钮推回来。
  const actions: SidebarAction[] = []
  for (const e of entries) {
    let text: string | undefined
    if (e.类 === '员工' && e.序号 === seq) {
      text = e.选择?.map(q => q.标题).join('、') || plainLine(String(e.内容))
    } else if (e.类 === '确认') {
      const c = e.内容 as Card
      if (c?.状态 === '等你' && waiting.includes(c.卡)) {
        text = c.问题?.map(q => q.问题 || q.标题).join('、') || c.理由 || c.命令 ||
          c.文件?.map(f => f.路径).join('、') || '有一件事要你确认'
      }
    }
    if (text) actions.push({ label: '回答', text, at: time(e.时间), seq: e.序号 })
  }
  return actions
}

function lastSpeech(entries: LogEntry[]): string | undefined {
  return entries.findLast((e, i) =>
    e.类 === '你' && !e.例行任务 && deliveryStatus(entries, i) !== '未发出'
  )?.时间
}

/** 侧栏按做完时间收起，托盘按汇报时间收起。只读原始台账，不改托盘和派活规则。 */
export class SidebarState {
  private readonly file: string
  private readonly cloneSpeech = new Map<string, number>()

  constructor(private place: Place, private pageOpened: (page: string) => boolean,
    private roster?: (id: string) => SidebarAction[]) {
    this.file = path.join(place.state, '侧栏已看.json')
    try {
      for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(this.file, 'utf8')))) {
        if (typeof v === 'number' && Number.isFinite(v)) this.cloneSpeech.set(k, v)
      }
    } catch { /* 第一次打开或旧记录损坏时保留提醒 */ }
  }

  private rememberSpeech(k: string, at: number) {
    if (at <= (this.cloneSpeech.get(k) ?? 0)) return
    this.cloneSpeech.set(k, at)
    try {
      atomicWrite(this.file, JSON.stringify(Object.fromEntries(this.cloneSpeech)))
    } catch { /* 状态目录不可写时，当前窗口仍能收起 */ }
  }

  read(id: string, relay: Pick<Relay, 'questionSeq' | 'pendingCards' | 'status' | 'keyCard'>): SidebarInfo {
    const rec = conversationRecord(this.place, id)
    const { dir, config } = rec
    const out: SidebarInfo = { actions: [] }
    if (!config || rec.problems.length) return out
    const pending = relay.pendingCards(id)
    const seq = relay.questionSeq(id)
    const status = relay.status(id)
    const working = status === '在干活' || status === '在看后台的活'
    let entries = readTail(dir)
    // 问题可能在一长串进度之前。只有确实漏掉待答卡时才向前找。
    if ((seq && seq < (entries[0]?.序号 ?? Infinity)) ||
        (working && (entries[0]?.序号 ?? 1) > 1 && !entries.some(e => e.内容 === '开始')) ||
        pending.some(k => !entries.some(e => e.类 === '确认' && (e.内容 as Card)?.卡 === k))) {
      entries = readLog(dir).entries
    }
    out.actions = questions(entries, pending, seq)
    const { card, draft } = rec.clone ? {} : pageReminder(this.place.state, dir)
    if (card) out.actions.push({
      label: '看一眼长期页', at: card.时间,
      ...(card.类型 === '过目' ? { longPage: true } : { seq: 0 }),
      text: card.类型 === '过目' ? '第一版长期页整理好了，等你看一眼' : '长期页有改动，等你看一眼'
    })
    else if (draft?.状态 === '没整理好') out.actions.push({
      label: '重新整理', at: draft.时间, longPage: true,
      text: '第一版长期页没整理好：' + (draft.超时 ? '这次没在 20 分钟里写完' : draft.原因)
    })
    // 员工请老板存一把密钥、还没处理：也是要老板做的事（#104）。存好、不存、关掉后 keyCard 就没了。
    const keyAsk = relay.keyCard(id)
    if (keyAsk) out.actions.push({ label: '存密钥', text: `${keyAsk.name} · ${keyAsk.variable}`, at: time(entries.at(-1)?.时间) })
    out.actions.push(...this.roster?.(id) ?? []) // 总管出的删除卡、找回卡还没点（#168）
    if (working) {
      const mark = entries.findLast(e => e.类 === '标记' && (e.内容 === '开始' || e.内容 === '结束'))
      if (mark?.内容 === '开始') out.started = time(mark.时间)
    }
    if (!tasksOn()) return out
    let book
    try {
      book = readBook(dir)
    } catch { return out }
    const owner = key(employeeIdentity(rec.clone?.ownerDir ?? dir))
    // 旧账用对话补，自动例行消息、还没发出去的消息都不当成老板发话。
    const boss = time(book.老板上次发话 ?? lastSpeech(entries))
    // 关闭分身后不再列出它的对话，已经收起的提醒也不能因此回来。
    if (rec.clone && boss) this.rememberSpeech(owner, boss)
    out.spoke = Math.max(boss, this.cloneSpeech.get(owner) ?? 0)
    const work = resolveWorkDir(config.工作目录, this.place.root)
    for (const command of book.命令 ?? []) {
      const start = time(command.开始)
      if (command.状态 === '在跑' && start) out.background = Math.min(out.background ?? Infinity, start)
    }
    for (const task of book.活) {
      if (task.状态 === '在做') {
        const start = time(firstTime(dir, task) ?? task.经过?.find(r => r.状态 === '在做')?.时间)
        if (start) out.background = Math.min(out.background ?? Infinity, start)
      }
      if (task.等老板定) {
        const text = task.等老板定
        const said = entries.findLast(e => e.类 === '员工' && String(e.内容).includes(text))
        if (!out.actions.some(a => a.text === text || (said && a.seq === said.序号))) {
          const at = time(task.经过?.findLast(r => r.状态 === '等老板定')?.时间 ?? said?.时间)
          out.actions.push({ label: '回答', text, at, seq: said?.序号 })
        }
      }
      if (task.状态 !== '做完') continue
      const at = time(task.结束 ?? task.经过?.findLast(r => r.状态 === '做完')?.时间)
      if (at && out.spoke > at) continue
      const page = task.验收页 === undefined ? verdictPage(task.内容, task.目录 ?? work) : viewablePage(task.验收页)
      if (!page || this.pageOpened(page)) continue
      out.actions.push({ label: '验收', text: task.标题, at, page })
    }
    return out
  }
}
