import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { BrainInfo } from '../brains/types'
import type { LogEntry } from '../../shared/types'
import { chats, currentChat } from '../../shared/new-chat'
import { choiceState, deliveryStatus } from '../../shared/choice'
import { employeeIdentity } from '../brains/current'
import { loadSession, parseSession, saveSession, sessionFile, sessionOlderThanFolder, type SavedSession } from '../brains/sessions'
import { readMarks, readWhole } from './log'

// 同一个员工原地新开一段对话：对话里画一条分隔线；老板的第一句送到之前都能撤回，关掉软件再开也一样。
// 算不算新开只看对话里的分隔线（写进去就算，写了「撤回」就不算）。会话和待交的交接要点都写着属于哪一段，
// 接之前跟分隔线对一下，对不上就不接：旧的不用急着清，漏清了也串不过来。
// 状态目录里只存着撤回要用的；中途软件没了、哪一步没写进去，下次用之前由 settleHalf 照分隔线补完。

/** 被安全检查换过模型的那段，撤回后还照这个显示。 */
export interface KeptModel { 选?: string; 模型: string; 换过: NonNullable<BrainInfo['换过']> }

export interface Pending {
  /** 那条分隔线的号。 */
  号: string
  /** 原来那段会话；没有可续的（第三方 Claude 不存盘）就不写。 */
  会话?: SavedSession
  /** 点的时候还没答的题。 */
  待答?: number
  被换?: KeptModel
}

/** 现在是哪一段对话：分隔线的号、从什么时候起；没新开过都是空的。读不出就报错。 */
export function chatNow(dir: string): { 号?: string; 从?: string } {
  const { 号, 从 } = chats(readMarks(dir))
  return { 号, 从 }
}

/** 上次的会话，不是现在这段对话的不算。 */
export function chatSession(state: string, dir: string, 号 = chatNow(dir).号): SavedSession | undefined {
  const last = loadSession(state, dir)
  return last?.段 === 号 ? last : undefined
}

export const newChatFile = (state: string, identity: string) =>
  path.join(state, '待新开', `${crypto.createHash('sha256').update(identity).digest('hex').slice(0, 32)}.json`)

/** 撤回信息按这个存取。一时认不出是哪位员工就报错：换个名字存进去，回头就找不着了。 */
function identityOf(dir: string): string {
  const id = employeeIdentity(dir)
  if (id.startsWith('missing:')) throw new Error('这位员工的文件夹一时读不出，先没往下做，再试一次')
  return id
}

/** 没有这份文件是 undefined；有却一时读不出就报错，不当成没有。 */
function mustRead(file: string): string | undefined {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch (err) {
    if (['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '')) return undefined
    throw new Error('这段对话存下的信息一时读不出，先没往下做，再试一次', { cause: err })
  }
}

function save(state: string, identity: string, pending: Pending): void {
  const file = newChatFile(state, identity)
  const temp = `${file}.${process.pid}.tmp`
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(temp, JSON.stringify(pending))
  fs.renameSync(temp, file)
}

/** 存着的撤回信息。没有就是没点过；一时读不出就报错。 */
export function savedChat(state: string, dir: string): Pending | undefined {
  const file = newChatFile(state, identityOf(dir))
  const text = mustRead(file)
  if (text === undefined) return undefined
  try {
    const saved = JSON.parse(text) as Pending
    if (typeof saved?.号 === 'string') return saved
  } catch { /* 内容坏了 */ }
  fs.renameSync(file, `${file}.坏了`) // 留着原件；接下来照对话里的分隔线算，只是撤不回了
  return undefined
}

/** 按文件夹身份清：删员工、关分身时文件夹已经挪走了也清得掉。 */
export function forgetNewChat(state: string, identity: string): void {
  fs.rmSync(newChatFile(state, identity), { force: true })
}

/** 现在这段里有没有真聊过；没发出去的话不算。 */
export function talked(entries: LogEntry[]): boolean {
  const own = currentChat(entries)
  return own.some((e, i) => e.类 === '员工' || (e.类 === '你' && deliveryStatus(own, i) !== '未发出'))
}

/** 现在这段里老板有没有一句真送到、员工也动了的话（答这段里的题也算）；例行任务和后台汇报不算。 */
function spoke(all: LogEntry[]): boolean {
  const entries = currentChat(all)
  // 补记上一段的回答会落在分隔线后面：看这张卡是在哪段挂出来的
  const card = (e: LogEntry) => e.内容 as { 卡?: string; 状态?: string } | undefined
  const cards = new Set(entries.filter((e) => e.类 === '确认' && card(e)?.状态 === '等你').map((e) => card(e)!.卡))
  return entries.some((e, i) => {
    if (e.类 === '确认') return card(e)?.状态 === '你回答了' && cards.has(card(e)!.卡)
    if (e.类 !== '你' || e.例行任务) return false
    const status = deliveryStatus(entries, i)
    if (status) return status === '已确认'
    const next = entries.findIndex((x, j) => j > i && x.类 === '你')
    return entries.slice(i + 1, next < 0 ? undefined : next).some((x) => x.类 === '员工' || x.类 === '过程' || (x.类 === '标记' && x.内容 === '结束'))
  })
}

/**
 * 照对话里的分隔线，把点到一半、撤到一半的补完。还能撤回就返回存着的那份和分隔线的序号。
 * ask：等老板答的题换成哪道（没有就清掉）；存不进去要报错，下次再补。
 */
export function settleHalf(state: string, dir: string, ask: (question?: number) => void): (Pending & { 序号: number }) | undefined {
  const saved = savedChat(state, dir)
  if (!saved) return undefined
  const entries = readWhole(dir)
  const chat = chats(entries)
  if (chat.号 === saved.号) {
    if (!spoke(entries)) return { ...saved, 序号: chat.now }
    settleNewChat(state, dir)
    return undefined
  }
  if (saved.会话 && readSession(state, dir)?.会话 !== saved.会话.会话) saveSession(state, dir, saved.会话)
  const asked = entries.find((e) => e.序号 === saved.待答)
  ask(asked && (!asked.选择?.length || choiceState(entries).unanswered.includes(asked.序号)) ? asked.序号 : undefined)
  forgetNewChat(state, identityOf(dir))
  return undefined
}

/** 会话文件一时读不出就报错：「没有」和「不知道」不能混。 */
const readSession = (state: string, dir: string) => parseSession(mustRead(sessionFile(state, dir)) ?? '')

/** 新开。先存好怎么撤回，再画分隔线：画上了就算新开。返回旧会话是不是接得回来。 */
export function openNewChat(state: string, dir: string, extra: Pick<Pending, '待答' | '被换'>, draw: (号: string) => void): boolean {
  const identity = identityOf(dir)
  const session = readSession(state, dir)
  const 会话 = session && session.段 === chatNow(dir).号 && (session.身份 || !sessionOlderThanFolder(state, dir)) ? session : undefined
  const 号 = crypto.randomUUID()
  save(state, identity, { 号, 会话, ...extra })
  try {
    draw(号)
  } catch (err) {
    forgetNewChat(state, identity)
    throw err
  }
  return !!会话
}

/** 老板的第一句送到了：从此不能撤回。这里没删成不算没送到，对话里看得出聊过，下次由 settleHalf 接着删。 */
export function settleNewChat(state: string, dir: string): boolean {
  try {
    if (!savedChat(state, dir)) return false
    forgetNewChat(state, identityOf(dir))
  } catch (err) {
    console.error(`[crewdeck] 新对话聊开了，撤回信息没清掉，下次再清：${(err as Error).message}`)
  }
  return true
}

/** 撤回以后、下一句之前，照原来那段最后用的模型显示；中途改选过就照新选的。 */
export const withKept = (info: BrainInfo, kept: KeptModel | undefined, picked: string | undefined): BrainInfo =>
  kept && info.脑 === 'claude' && kept.选 === picked ? { ...info, 模型: kept.模型, 换过: kept.换过 } : info
