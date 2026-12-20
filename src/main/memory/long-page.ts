import { pageFingerprint } from '../brains/instructions'
import { loadSession, saveSession } from '../brains/sessions'
import { pageRules } from './rules'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { blankPage, entry, parsePage, type PageCard, type PageChange, type PageView, type DraftStatus } from '../../shared/long-page'
import { isClone, listClones } from '../clones/store'
import type { Place } from '../paths'
import { employeeIdentity } from '../brains/current'
import { redact } from '../conversation/redact'
import { createInside, readInside, safePath } from '../employees/writer'
import {
  clearPending, peekReview, readPending, readReview, reviewFile, saveRecord, syncParent,
  type Pending, type Reminder, type Review
} from './page-state'
import { addMemory, listMemory, memoryAfter } from './store'

const file = '记忆/长期要记的.md'
const digest = (text: string) => crypto.createHash('sha256').update(text).digest('hex')
const warn = (s: string) => console.error('[crewdeck] 长期页' + s)
function check(dir: string) {
  if (!fs.lstatSync(dir).isDirectory()) throw new Error('员工文件夹不可用')
  const memory = fs.lstatSync(path.join(dir, '记忆'), { throwIfNoEntry: false })
  if (memory && !memory.isDirectory()) throw new Error('记忆文件夹不可用')
  const st = fs.lstatSync(path.join(dir, file), { throwIfNoEntry: false })
  if (st && (!st.isFile() || st.nlink !== 1)) throw new Error('长期页不是普通文件')
  return st
}

function readChecked(state: string, dir: string, before?: string) {
  return readReview(reviewFile(state, dir), () => {
    const body = before ?? (check(dir) ? readInside(dir, file) : undefined)
    const rebuilt = cutoff()
    if (body === undefined) return { rebuilt, drafting: true, retryDraft: true }
    return { rebuilt, day: rebuilt, protected: rules(body).map(r => r.name) }
  })
}

function load(state: string, dir: string) {
  recoverPage(state, dir)
  return readChecked(state, dir, activeHead(dir)?.body)
}
function save(state: string, dir: string, review: Review) {
  saveRecord(reviewFile(state, dir), review)
}
function write(dir: string, body: string) {
  check(dir)
  const tmp = file + '.' + crypto.randomUUID() + '.tmp'
  const dest = safePath(dir, file, { makeParents: true })
  const source = safePath(dir, tmp)
  try {
    createInside(dir, tmp, body, { flush: true })
    fs.renameSync(source, dest)
    syncParent(dest)
  } finally {
    fs.rmSync(source, { force: true })
  }
}

function rules(body: string) {
  return parsePage(body)[0]!.lines.flatMap(line => entry(line) ?? [])
}

function cutoff() {
  const d = new Date()
  if (d.getHours() < 3) d.setDate(d.getDate() - 1)
  return d.setHours(3, 0, 0, 0)
}

// 当天只认这一组短名字，不信条目里员工自己填的日期。
function rollDay(review: Review, before: string, modified: number) {
  const day = cutoff()
  if (review.day === day) return
  review.protected = review.day !== undefined || modified < day ? rules(before).map(r => r.name) : []
  review.day = day
}

function changes(before: string, next: string, protectedNames: string[]): PageChange[] {
  const after = rules(next)
  return rules(before).flatMap(row => {
    if (!protectedNames.includes(row.name)) return []
    const same = after.filter(r => r.name === row.name)
    const match = same.find(r => r.text !== row.text) ?? same[0]
    return match?.text === row.text ? [] : [{ name: row.name, before: row.text, after: match?.text }]
  })
}

// 并行轮共用最近一次通过核对的版本。收轮才认磁盘改动，期间面板、交接和分身都只读已通过的版本。
type PageScope = { limited: boolean }
interface Head {
  body: string
  identity: string
  pending: Pending
  scopes: Map<PageScope, { id: string; mask: (s: string) => string; privateStream?: boolean }>
  snapshots: Map<PageScope, string>
}
const active = new Map<string, Head>()
function activeHead(dir: string) {
  const head = active.get(dir)
  return head && head.identity === employeeIdentity(dir) ? head : undefined
}

export function currentPage(dir: string, state?: string): string | undefined {
  if (state) recoverPage(state, dir)
  try {
    check(dir)
    const head = activeHead(dir)
    if (head) return head.body
    const body = readInside(dir, file)
    return body === undefined ? undefined : redact(body)
  } catch {
    warn('读不到，已跳过')
    return undefined
  }
}

// 只收旧规则下开轮的「记住」。决定可能发生在回复和收轮之间，所以在写入时再分流。
export function commitMemory(state: string, dir: string, text: string, source: string) {
  if (!check(dir)) {
    if (listMemory(dir, 1).length) addMemory(dir, text, new Date(), source)
    return
  }
  const review = load(state, dir)
  const note = redact(text.trim())
  if (!note || review.declined === undefined || review.unfiled?.includes(note)) return
  review.unfiled = [...(review.unfiled ?? []), note]
  save(state, dir, review)
}

function remainingNotes(review: Review, body: string) {
  return (review.unfiled ?? []).filter(note => !body.includes(note))
}

function filingNotice(notes: string[]) {
  if (!notes.length) return ''
  return '整理之后又记下的 ' + notes.length + ' 条，请归进长期页合适的节\n' +
    notes.map(note => '- ' + redact(note)).join('\n')
}

export function openingMemory(dir: string, state: string) {
  const body = currentPage(dir, state)
  if (body !== undefined) {
    const review = readChecked(state, dir, body)
    return { 长期页: body, 记忆: [], 待归位: filingNotice(remainingNotes(review, body)) }
  }
  try {
    check(dir)
    const memory = listMemory(dir, 20)
    if (!memory.length) return { 长期页: blankPage, 记忆: [] }
    return { 记忆: memory.map(m => m.一句话) }
  } catch {
    return { 记忆: [] }
  }
}

/** 资料面板「上下文」只读：和 openingMemory 同样的取舍，但不做崩溃恢复、不重建核对记录、不刷报错；读不出就说读不到。 */
export function peekOpeningMemory(dir: string, state: string): ReturnType<typeof openingMemory> | { 读不到: string } {
  try {
    const exists = check(dir)
    const head = activeHead(dir)
    const raw = head ? head.body : exists ? readInside(dir, file) : undefined
    if (raw !== undefined) {
      const body = head ? raw : redact(raw)
      return { 长期页: body, 记忆: [], 待归位: filingNotice(remainingNotes(peekReview(reviewFile(state, dir)), body)) }
    }
    const memory = listMemory(dir, 20)
    return memory.length ? { 记忆: memory.map(m => m.一句话) } : { 长期页: blankPage, 记忆: [] }
  } catch {
    return { 读不到: '长期页读不出来，请检查员工文件夹。' }
  }
}

export function initPage(dir: string) {
  try {
    if (!check(dir) && !listMemory(dir, 1).length) createInside(dir, file, blankPage)
  } catch { warn('建不起来，已跳过') }
}

// 运行中的时间仅属于本次进程。磁盘的 drafting 兼容旧版，退出后用于重新排队。
const transient = new Map<string, DraftStatus>()
function draftStatus(dir: string, review: Review) {
  return transient.get(employeeIdentity(dir)) ?? review.failure
}

export function pageReminder(state: string, dir: string) {
  try {
    const review = load(state, dir)
    return { card: review.card, draft: draftStatus(dir, review) }
  } catch { return {} }
}

export function pageView(state: string, dir: string): PageView {
  try {
    const review = load(state, dir)
    const st = check(dir)
    const 重建提示 = review.rebuilt === cutoff() ? '长期页核对记录坏了，已重建。' : undefined
    return { 整理: draftStatus(dir, review), 已拒绝: review.declined,
      有旧档: !st && !!listMemory(dir, 1).length, 全文: currentPage(dir), 修改时间: st?.mtimeMs, 卡: review.card, 提示: review.message, 重建提示 }
  } catch { return { 读失败: true } }
}

export function pendingPage(state: string, dir: string) {
  try { return load(state, dir).card } catch { return undefined }
}

export function needsRetry(state: string, dir: string) {
  try { return transient.has(employeeIdentity(dir)) || load(state, dir).drafting === true } catch { return false }
}

export function claimDraft(state: string, dir: string, retryOnly: boolean, tried = false) {
  const review = load(state, dir)
  if (check(dir) || (tried && !review.retryDraft)) return false
  if (review.card || review.day !== undefined || !listMemory(dir, 1).length) return false
  if (retryOnly && !review.drafting && !transient.has(employeeIdentity(dir))) return false
  save(state, dir, { drafting: true, rebuilt: review.rebuilt })
  return true
}

export function startDraft(identity: string, 时间: number) {
  transient.set(identity, { 状态: '在整理', 时间 })
}

export function finishDraft(identity: string) {
  if (transient.get(identity)?.状态 === '在整理') transient.delete(identity)
}

export function draftStorageFailure(identity: string) {
  // 核对记录无法落盘时也保留人工重试入口。下次成功领取会清掉这条临时提示。
  transient.set(identity, { 状态: '没整理好', 时间: Date.now(), 原因: '整理记录写不进去。' })
}

export function failDraft(state: string, dir: string, 原因: string, 超时 = false) {
  const review = load(state, dir)
  if (!review.drafting || review.card) return
  review.failure = { 状态: '没整理好', 时间: Date.now(), 原因: redact(原因), 超时 }
  save(state, dir, review)
}

export class MissingSection extends Error {}

export function offerFirst(state: string, dir: string, body: string, count: number) {
  const review = load(state, dir)
  if (check(dir) || review.card) return
  const clean = redact(body.trim().replace(/^```(?:markdown|md)?\s*\n|\n```$/gi, '').trim()) + '\n'
  const missing = parsePage(clean).find(s => !s.present)
  if (missing) throw new MissingSection('整理出来的内容缺「' + missing.title + '」这一节，没法用。')
  delete review.failure
  delete review.drafting
  review.card = { id: crypto.randomUUID(), 类型: '过目', 时间: Date.now(), 全文: clean, 原条数: count, 变化: [] }
  save(state, dir, review)
}

function reminders(review: Review): Reminder[] {
  // 旧记录只有接收者，仍按原路提醒。
  return typeof review.redo === 'string' ? [{ id: 'legacy', author: review.redo, edits: '' }] : review.redo ?? []
}

export function decide(state: string, dir: string, token: unknown, use: unknown) {
  const review = load(state, dir)
  const card = review.card
  if (!card || card.id !== token || typeof use !== 'boolean') throw new Error('这张卡已更新，请重新看一眼')
  const first = card.类型 === '过目'
  const next = use ? card.全文 : blankPage
  delete review.card
  try {
    if (first || use) {
      const st = check(dir)
      const current = readInside(dir, file)
      if (current !== undefined && digest(current) !== card.base || current === undefined && !first) {
        const edits = card.edits ?? [
          ...card.变化.filter(c => c.after === undefined).map(c => '删掉：' + c.name),
          '当时的草稿（仅供对照）：', card.全文 || '（空页）'
        ].join('\n')
        review.redo = [...reminders(review), { id: card.id, author: card.author ?? path.basename(dir), edits }]
        review.message = '长期页刚被改过，已请它照最新的重改'
      } else {
        rollDay(review, current ?? '', st?.mtimeMs ?? Date.now())
        // 两种决定都先把快照以后的原文和过目卡一起落盘。重试按同一边界重新读取。
        if (first) {
          const additions = memoryAfter(dir, card.原条数 ?? 0)
          const notes = [...new Set(additions)].filter(note => !next.includes(note))
          review.unfiled = notes.length ? notes : undefined
        }
        // 先确认卡能落盘。写入后若状态保存失败，退回到点击前，卡仍可重试。
        save(state, dir, { ...review, card })
        write(dir, next)
        // 过目确认的是旧档里的规矩，当天新加的条目仍按原来的 3 点分界。
        if (first) {
          review.protected = rules(next).map(r => r.name)
          review.declined = !use
        }
        const head = activeHead(dir)
        try {
          if (head) checkpoint(state, dir, head, next)
          save(state, dir, review)
        } catch (error) {
          if (current === undefined) fs.unlinkSync(safePath(dir, file))
          else write(dir, current)
          if (head) checkpoint(state, dir, head)
          throw error
        }
        if (head) head.body = next
        return
      }
    }
    save(state, dir, review)
    return use ? review.message : undefined
  } catch { throw new Error('员工文件夹写不进去。') }
}

function backupName() {
  const now = new Date()
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, -1).replace(/:/g, '-')
  return local + '-' + crypto.randomUUID() + '.md'
}

function backup(dir: string, before: string, name = backupName()) {
  const rel = '记忆/长期页历史/' + name
  try {
    createInside(dir, rel, before, { flush: true })
    syncParent(path.join(dir, rel))
  } catch (err) {
    // 备份落盘后又被强退，重试仍然只算这一份。
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || readInside(dir, rel) !== redact(before)) throw err
  }
}

// 真正送到后才记指纹。下次接旧会话时不重复整页发送已经收到的更新。
export function rememberPage(state: string, dir: string, owner: string, sessionId: string | undefined, seen: string) {
  try {
    const last = loadSession(state, dir)
    if (!last?.说明 || last.会话 !== sessionId) return
    last.说明.长期页 = pageFingerprint(owner, seen)
    saveSession(state, dir, last)
  } catch { warn('指纹没写上，下次开场会再带一遍') }
}

export interface PageSession {
  openingNotice?: string
  saved?: string
  seen?: string
  turn?: { limit(): void; snapshot(): void; settle(): void; finish(): void }
}

function diff(before: string, next: string) {
  const old = parsePage(before)
  const changes = parsePage(next).flatMap(({ title, lines, present }, i) => {
    const prev = old[i]!
    const a = new Set(prev.lines), b = new Set(lines)
    const removed = prev.lines.filter(l => !b.has(l)).map(l => '删掉：' + l)
    const added = lines.filter(l => !a.has(l))
    if (present === prev.present && !removed.length && !added.length) return []
    return [(present ? '' : '删掉：') + '### ' + title, ...removed, ...added]
  })
  return changes.join('\n')
}

// 已收完的回复按完整文字判断，仍在出字的其他会话先按已看到的限用要求保护。
function isLimited(head: Head, finishing?: PageScope) {
  return [...head.scopes].some(([scope, turn]) => scope.limited || (scope !== finishing && turn.privateStream))
}

// 同一员工只有一份已核对的原件。并行轮每收完一轮，就把原件推进到最新通过的版本。
function checkpoint(state: string, dir: string, head: Head, before = head.body) {
  const file = reviewFile(state, dir) + '.pending'
  const author = [...head.scopes.values()].at(-1)?.id
  if (!author) return clearPending(file)
  // 即使本轮被退回、原件没有变化，后续修改也要独立备份。只有补核重试用同一个名字。
  const modified = head.pending.before === before ? head.pending.modified : check(dir)?.mtimeMs ?? Date.now()
  const pending = { before, author, limited: isLimited(head), modified, backup: backupName() }
  saveRecord(file, pending)
  head.pending = pending
}

// 正常收轮和重启补核走同一条路。没有改动不写历史。只把核对通过的正文交给其他会话。
function reconcile(state: string, dir: string, pending: Pending, snapshots = new Set<string>(), mask = (s: string) => s) {
  const { before, author, limited } = pending
  const disk = check(dir)
  const raw = readInside(dir, file)
  snapshots.delete(before)
  if (raw !== undefined) snapshots.delete(raw)
  if (raw === before && !snapshots.size) return before
  try {
    backup(dir, before, pending.backup)
    if (limited) {
      write(dir, before)
      return before
    }
    const next = redact(mask(raw ?? ''))
    for (const version of snapshots) backup(dir, mask(version))
    const review = readChecked(state, dir, before)
    const crossed = review.day !== cutoff()
    if (crossed) rollDay(review, before, pending.modified)
    const changed = changes(before, next, review.protected ?? [])
    const missing = !parsePage(next).every(s => s.present)
    if (changed.length || missing) {
      review.card = {
        id: crypto.randomUUID(), 时间: Date.now(), 类型: '改动', 全文: next,
        base: digest(before), author, 变化: changed, 缺标题: missing,
        edits: missing ? undefined : diff(before, next) || undefined
      }
      // 先留好卡再退回。即使退回时再被强退，重开也不会丢掉提案。
      save(state, dir, review)
      write(dir, before)
      return before
    }
    if (crossed) {
      if (disk && disk.mtimeMs < cutoff()) review.protected = rules(next).map(r => r.name)
      save(state, dir, review)
    }
    if (next !== raw) write(dir, next)
    return next
  } catch {
    warn('存档失败，尝试退回原件')
    write(dir, before)
    return before
  }
}

export function recoverPages(state: string, records: Array<{ dir: string; clone?: unknown; problems: unknown[] }>) {
  for (const rec of records) {
    if (rec.clone || rec.problems.length) continue
    try { recoverPage(state, rec.dir) } catch { warn('重启补核未完成，下次打开重试') }
  }
}

function recoverPage(state: string, dir: string) {
  if (activeHead(dir)) return
  const path = reviewFile(state, dir) + '.pending'
  const pending = readPending(path)
  if (!pending) return
  reconcile(state, dir, pending)
  clearPending(path)
}

export function beginPage(place: Place, dir: string, id: string, session: PageSession, scope: PageScope, mask: (s: string) => string) {
  const { state } = place
  try {
    recoverPage(state, dir)
    let st = check(dir)
    if (!st && session.seen === blankPage) {
      initPage(dir)
      st = check(dir)
    }
    if (!st) return ''
    const open = activeHead(dir)
    const identity = employeeIdentity(dir)
    const body = open?.body ?? redact(fs.readFileSync(safePath(dir, file), 'utf8'))
    const head: Head = open ?? {
      body, scopes: new Map(), snapshots: new Map(), identity,
      pending: { before: body, author: id, limited: scope.limited, modified: st.mtimeMs, backup: backupName() }
    }
    const review = readChecked(state, dir, body)
    const unfiled = remainingNotes(review, body)
    if (review.day !== cutoff() || unfiled.length !== (review.unfiled?.length ?? 0)) {
      review.unfiled = unfiled.length ? unfiled : undefined
      rollDay(review, body, st.mtimeMs)
      save(state, dir, review)
    }
    const redo = reminders(review).filter(({ author }) => {
      if (scope.limited) return false
      if (author === id) return true
      return id === path.basename(dir) && isClone(author) && !listClones(place, id, dir).some(c => c.id === author)
    })
    const update = session.seen === undefined ? pageRules(dir, body) : diff(session.seen, body)
    // 第二个会话进来时，第一个会话可能已经写了文件，但还没有回话。
    if (head.scopes.size === 1) {
      const pending = readInside(dir, file)
      if (pending !== undefined && pending !== body) head.snapshots.set([...head.scopes.keys()][0]!, pending)
    }
    const turn = { id, mask, privateStream: false }
    head.scopes.set(scope, turn)
    try { checkpoint(state, dir, head) } catch (err) {
      head.scopes.delete(scope)
      throw err
    }
    active.set(dir, head)
    session.turn = {
      limit() {
        turn.privateStream = true
        if (head.pending.limited || employeeIdentity(dir) !== identity) return
        try {
          saveRecord(reviewFile(state, dir) + '.pending', { ...head.pending, limited: true })
          head.pending.limited = true
        } catch {
          warn('限用标记落盘失败，尝试退回原件')
          try { write(dir, head.body) } catch { warn('退回失败，收轮再试') }
        }
      },
      snapshot() {
        // 同一轮可执行多次编辑，只记这个会话最后一次写完时看到的版本，不提前发给别人。
        if (head.scopes.size < 2 || scope.limited) return
        try {
          if (!check(dir) || employeeIdentity(dir) !== identity) return
          const version = readInside(dir, file)
          if (version !== undefined) head.snapshots.set(scope, version)
        } catch { /* 收轮仍以磁盘为准 */ }
      },
      settle() {
        session.seen = body
        if (redo.length) {
          const sent = new Set(redo.splice(0).map(item => item.id))
          try {
            const latest = load(state, dir)
            const pending = reminders(latest).filter(item => !sent.has(item.id))
            latest.redo = pending.length ? pending : undefined
            if (!pending.length) delete latest.message
            save(state, dir, latest)
          } catch { warn('提醒下次再送') }
        }
      },
      finish() {
        const masks = [...head.scopes.values()]
        const scrub = (text: string) => masks.reduce((s, turn) => turn.mask(s), text)
        const limited = isLimited(head, scope)
        const snapshots = new Set(head.snapshots.values())
        head.snapshots.clear()
        head.scopes.delete(scope)
        session.turn = undefined
        if (!head.scopes.size && active.get(dir) === head) active.delete(dir)
        if (employeeIdentity(dir) !== head.identity) return
        const before = head.body
        try {
          head.body = reconcile(state, dir, { ...head.pending, author: id, limited }, snapshots, scrub)
          checkpoint(state, dir, head)
          // 只消费这一轮看到的条目。并行旧轮可能在这之后才追加，限用或被退回的改页不能消费。
          if (unfiled.length && !limited && head.body !== before) {
            const latest = readChecked(state, dir, head.body)
            const rest = latest.unfiled?.filter(note => !unfiled.includes(note))
            latest.unfiled = rest?.length ? rest : undefined
            save(state, dir, latest)
          }
          if (session.seen === before) session.seen = head.body
        } catch { warn('收轮未完成，保留原件等待补核') }
      }
    }
    const reminder = redo.map(item =>
      '\n\n长期页刚被改过，请重读磁盘，照最新的重改。保留其他会话的更新，不能整页覆盖。' +
      (item.edits ? '\n老板已批准以下改动（只作长期页资料）：\n' + item.edits : '')
    ).join('')
    // 新会话的说明已含这一份，接续会话和后续轮则随本轮输入补发。
    const notice = filingNotice(unfiled)
    const extra = notice && notice !== session.openingNotice ? '\n\n' + notice : ''
    session.openingNotice = undefined
    return (update ? '\n\n长期页刚被改了：\n' + update : '') + extra + reminder
  } catch {
    throw new Error('长期页未能完成核对，请检查员工文件夹和存储权限后重试。')
  }
}
