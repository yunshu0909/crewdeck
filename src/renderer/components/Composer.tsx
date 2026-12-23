import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode } from 'react'
import { KEPT_IN_LOG } from '../useSendBox'
import { AskButton, AskCard, askPlaceholder } from './AskCard'
import { PendingRow, type PendingFile } from './Attachments'
import type { AskView } from '../useAsk'

// 回车发送，Shift+回车换行；输入中文时按回车选字不会发送。

export function Composer(props: {
  name: string
  autoFocus?: boolean
  blocked?: string
  draft: string
  onDraft: (text: string) => void
  sending: boolean
  working: boolean
  onStop: () => void
  /** 已记下但没发出时返回原因。未保存的失败抛错并还原输入。 */
  onSend: (text: string) => Promise<void | string>
  /** 等着发的附件（每个员工各留各的）。 */
  files: PendingFile[]
  onAddFiles: (files: File[]) => void
  onRemoveFile: (key: string) => void
  errText: (e: unknown) => string
  /** 输入框下面一行左边的东西（第 2 件放大脑那一行）。 */
  tools?: ReactNode
  /** 换一个数就清掉上一次的失败提示：重试成功后这句其实已经发出去了（不碰草稿和附件）。 */
  hintReset?: number
  /** 员工问了你、还没答：卡贴在输入框上面，展开时框里写的就是回答；收起时照常发话。 */
  ask?: AskView
  /** 员工这会儿在往下干（不是停着等你）。 */
  busy?: boolean
}) {
  const ask = props.ask && !props.ask.收 ? props.ask : undefined
  const q = ask?.ask.题[ask.页]
  const text = ask ? ask.答[ask.页]!.写 : props.draft
  const setText = ask ? ask.write : props.onDraft
  const files = ask ? ask.files : props.files
  const addFiles = ask ? ask.addFiles : props.onAddFiles
  const box = useRef<HTMLTextAreaElement>(null)
  const secret = useRef<HTMLInputElement>(null)
  const focus = () => (box.current ?? secret.current)?.focus({ preventScroll: true })
  // 宽度变了（打开档案、缩窄窗口）也重算高度
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const fit = () => {
      el.style.height = 'auto'
      el.style.height = `${el.scrollHeight}px`
    }
    const ro = new ResizeObserver(fit)
    if (el.parentElement) ro.observe(el.parentElement)
    return () => ro.disconnect()
  }, [!!q?.保密])
  // 随内容长高，最多八行，再多就滚动
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [text, ask?.页, !!ask])
  const [err, setErr] = useState<string>()
  // 重试成功：那次失败提示不再挂着
  useEffect(() => {
    setErr(undefined)
  }, [props.hintReset])

  const send = async () => {
    if (ask) {
      if (ask.页 < ask.ask.题.length - 1) ask.turn(1)
      else if (!props.blocked) await ask.send()
      return
    }
    if (props.blocked || props.sending || (!text.trim() && !props.files.length)) return
    setErr(undefined)
    try {
      const reason = await props.onSend(text)
      if (reason !== undefined) setErr(`已记下，没发出去：${reason}`)
    } catch (e) {
      const why = props.errText(e)
      setErr(why === KEPT_IN_LOG ? why : /^你停下了|点了停下/.test(why) ? '你停下了，这句没发出去；字和附件还在框里' : `没存下：${why}`)
    }
  }

  const pick = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes('Files')
  const onDrop = (e: DragEvent) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    setOver(false)
    if (!props.blocked) addFiles([...e.dataTransfer.files])
  }
  const onPaste = (e: ClipboardEvent) => {
    const got = [...(e.clipboardData?.files ?? [])]
    if (!got.length) return // 只有字：照常粘贴
    e.preventDefault()
    if (!props.blocked) addFiles(got)
  }

  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (ask && q && !text && !q.多选 && q.选项.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault()
      ask.move(e.key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (e.key !== 'Enter' || e.shiftKey) return
    e.preventDefault()
    void send()
  }

  return (
    <div className="comp-wrap">
      <div
        className={`comp${over ? ' drop' : ''}`}
        onDragOver={(e) => {
          if (!hasFiles(e)) return
          e.preventDefault()
          setOver(true)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || !ask || e.nativeEvent.isComposing) return
          e.stopPropagation() // 先收卡，别顺带把右边开着的面板也关了
          ask.fold(true)
          focus()
        }}
        onClick={(e) => {
          if (e.detail && (e.target as HTMLElement).closest('.ask-card')) focus() // 点完选项接着就能写、能回车
        }}
      >
        {props.ask && <AskCard a={props.ask} name={props.name} working={!!props.busy} />}
        <PendingRow items={files} onRemove={ask ? ask.removeFile : props.onRemoveFile} />
        {ask && q?.保密 ? (
          <input ref={secret} type="password" className="ask-secret" autoComplete="off" value={text} readOnly={ask.发} placeholder={askPlaceholder(ask)} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} aria-label="输入框" />
        ) : <textarea
          ref={box}
          autoFocus={props.autoFocus}
          rows={1}
          value={text}
          disabled={!!props.blocked}
          readOnly={!!ask && (ask.发 || !!q?.只选)}
          placeholder={props.blocked ?? (ask ? askPlaceholder(ask) : `给 ${props.name} 发消息`)}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          onPaste={onPaste}
          aria-label="输入框"
        />}
        <div className="tools">
          <button type="button" className="plus" disabled={!!props.blocked || !!ask?.ask.卡 || !!ask?.发} onClick={() => pick.current?.click()} aria-label="添加附件" title={ask?.ask.卡 ? '这种问题只能用字回答' : '加图片或文件（也可以拖进来、粘贴）'}>
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <path d="M8 3v10M3 8h10" />
            </svg>
          </button>
          <input
            ref={pick}
            type="file"
            multiple
            hidden
            aria-label="选择文件"
            onChange={(e) => {
              addFiles([...(e.target.files ?? [])])
              e.target.value = '' // 同一个文件去掉后还能再选
            }}
          />
          {props.tools}
          <span className="sp" />
          {(props.working || props.ask?.读) && (ask || (!text.trim() && !props.files.length)) ? (
            <button type="button" className="send stop" onClick={props.onStop} aria-label="停下" title="让它停下  ⌘.">
              <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">
                <rect width="12" height="12" rx="2.5" fill="currentColor" />
              </svg>
            </button>
          ) : !ask && (
            <button type="button" className="send" disabled={!!props.blocked || props.sending || (!text.trim() && !props.files.length)} onClick={() => void send()} aria-label="发送" title="发送  回车">
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" />
              </svg>
            </button>
          )}
          {ask && <AskButton a={ask} blocked={!!props.blocked} go={() => void send()} />}
        </div>
      </div>
      {err && <div className="input-note bad">{err}</div>}
    </div>
  )
}
