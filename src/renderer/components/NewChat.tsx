import { useRef, useState, type ReactElement } from 'react'
import { isSwapMark } from '../../shared/model-swap'
import { chats } from '../../shared/new-chat'
import type { LogEntry, Runtime } from '../../shared/types'
import '../styles/new-chat.css'

// 「新开对话」（定稿 specs/模型提示与新开对话/定稿/）：顶栏按钮、对话里的分隔线和换模型小字、大脑面板的入口，共用一份状态。

export interface NewChatView {
  /** 聊过才有按钮。 */
  shown: boolean
  /** 点不了的原因；能点就没有。 */
  why?: string
  /** 能撤回的那条分隔线。 */
  undoable?: number
  /** 没撤回的分隔线。 */
  lines: Set<number>
  /** 最近那次换模型的小字，后面带「新开对话」。 */
  swap?: number
  open: () => void
  undo: () => void
}

export function useNewChat(o: { id?: string; entries?: LogEntry[]; rt?: Runtime; idle: boolean; blocked: boolean; onError: (e: unknown) => void; onDone: (id: string) => void }): NewChatView {
  const entries = o.entries ?? []
  const [acting, setActing] = useState(false)
  const lock = useRef(false)
  const { lines, now, of } = chats(entries)
  const pending = o.rt?.新对话
  const act = async (fn: (id: string) => Promise<void>) => {
    if (!o.id || lock.current) return
    lock.current = true
    setActing(true)
    try {
      await fn(o.id)
      o.onDone(o.id)
      document.querySelector<HTMLTextAreaElement>('.comp textarea')?.focus({ preventScroll: true })
    } catch (e) {
      o.onError(e)
    } finally {
      lock.current = false
      setActing(false)
    }
  }
  const swap = o.rt?.大脑?.换过 ? entries.findLast((e) => e.类 === '标记' && isSwapMark(e.内容)) : undefined
  return {
    shown: entries.some((e) => e.类 === '你' || e.类 === '员工'),
    why: !o.idle ? '这一轮结束后才能新开' : pending !== undefined ? '已经是新对话了' : o.blocked || acting ? '现在还不能新开' : undefined,
    ...(pending !== undefined && o.idle ? { undoable: pending } : {}),
    lines,
    ...(swap && of(swap.序号) === now ? { swap: swap.序号 } : {}),
    open: () => void act((id) => window.crewdeck.newChat(id)),
    undo: () => void act((id) => window.crewdeck.undoNewChat(id))
  }
}

export function NewChatButton({ chat }: { chat: NewChatView }) {
  if (!chat.shown) return null
  return (
    <button type="button" className="new-chat" aria-label="新开对话" disabled={!!chat.why} title={chat.why ?? '忘掉前面聊的，从头聊；记忆和手上的活都在'} onClick={chat.open}>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M8.5 2.75H4.25a1.5 1.5 0 0 0-1.5 1.5v7.5a1.5 1.5 0 0 0 1.5 1.5h7.5a1.5 1.5 0 0 0 1.5-1.5V7.5" />
        <path d="M6.5 9.5l.5-2 5.4-5.4a1.05 1.05 0 0 1 1.5 1.5L8.5 9z" />
      </svg>
      <span>新开对话</span>
    </button>
  )
}

export function NewChatLink({ chat, className = 'link' }: { chat: NewChatView; className?: string }) {
  return <button type="button" className={className} disabled={!!chat.why} title={chat.why} onClick={chat.open}>新开对话</button>
}

/** 这条记录是不是归这里画：undefined 不归，null 归但不显示。 */
export function chatRow(e: LogEntry, chat?: NewChatView): ReactElement | null | undefined {
  if (e.类 !== '标记' || typeof e.内容 !== 'string') return undefined
  if (e.分段?.撤回) return null
  if (e.分段) {
    if (chat && !chat.lines.has(e.序号)) return null
    return (
      <div key={e.序号} className="new-chat-line" role="separator" data-seq={e.序号}>
        <span>新对话 · 上面聊的它不再记得，记录都还在{chat?.undoable === e.序号 && <> · <button type="button" className="link" onClick={chat.undo}>撤回</button></>}</span>
      </div>
    )
  }
  if (!isSwapMark(e.内容)) return undefined
  return <div key={e.序号} className="marker" data-seq={e.序号}>{e.内容}{chat?.swap === e.序号 && <> · <NewChatLink chat={chat} /></>}</div>
}
