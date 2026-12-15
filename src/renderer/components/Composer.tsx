import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode } from 'react'
import { PendingRow, type PendingFile } from './Attachments'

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
}) {
  const text = props.draft
  const setText = props.onDraft
  const box = useRef<HTMLTextAreaElement>(null)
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
  }, [])
  // 随内容长高，最多八行，再多就滚动
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [text])
  const [err, setErr] = useState<string>()
  // 重试成功：那次失败提示不再挂着
  useEffect(() => {
    setErr(undefined)
  }, [props.hintReset])

  const send = async () => {
    if (props.blocked || props.sending || (!text.trim() && !props.files.length)) return
    setErr(undefined)
    try {
      const reason = await props.onSend(text)
      if (reason !== undefined) setErr(`已记下，没发出去：${reason}`)
    } catch (e) {
      setErr(`没存下：${props.errText(e)}`)
    }
  }

  const pick = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes('Files')
  const onDrop = (e: DragEvent) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    setOver(false)
    if (!props.blocked) props.onAddFiles([...e.dataTransfer.files])
  }
  const onPaste = (e: ClipboardEvent) => {
    const got = [...(e.clipboardData?.files ?? [])]
    if (!got.length) return // 只有字：照常粘贴
    e.preventDefault()
    if (!props.blocked) props.onAddFiles(got)
  }

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.shiftKey) return
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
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
      >
        <PendingRow items={props.files} onRemove={props.onRemoveFile} />
        <textarea
          ref={box}
          autoFocus={props.autoFocus}
          rows={1}
          value={text}
          disabled={!!props.blocked}
          placeholder={props.blocked ?? `给 ${props.name} 发消息`}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          onPaste={onPaste}
          aria-label="输入框"
        />
        <div className="tools">
          <button type="button" className="plus" disabled={!!props.blocked} onClick={() => pick.current?.click()} aria-label="添加附件" title="加图片或文件（也可以拖进来、粘贴）">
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
              props.onAddFiles([...(e.target.files ?? [])])
              e.target.value = '' // 同一个文件去掉后还能再选
            }}
          />
          {props.tools}
          <span className="sp" />
          {props.working && !text.trim() && !props.files.length ? (
            <button type="button" className="send stop" onClick={props.onStop} aria-label="停下" title="让它停下  ⌘.">
              <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">
                <rect width="12" height="12" rx="2.5" fill="currentColor" />
              </svg>
            </button>
          ) : (
            <button type="button" className="send" disabled={!!props.blocked || props.sending || (!text.trim() && !props.files.length)} onClick={() => void send()} aria-label="发送" title="发送  回车">
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" />
              </svg>
            </button>
          )}
        </div>
      </div>
      {err && <div className="input-note bad">{err}</div>}
    </div>
  )
}
