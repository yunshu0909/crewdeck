import { useLayoutEffect, useRef } from 'react'
import { Markdown, LinkHandler } from './Markdown'

// 文件卡（0.8.4）：员工交付的 md/txt/json/log 在窗口右边看，只读，和资料同一个位置。
// 顶栏：返回（卡里换过的才有）、文件名、「刚更新」、关闭钮；正文自己滚。md 用 Markdown 组件排版（不插网页代码），图只写「图：名字」。

export type CardView =
  | { ok: true; path: string; name: string; kind: 'md' | 'txt' | 'json'; text: string; 指纹: string; 改于: string }
  | { ok: false; path?: string; name: string; 原因: string }

/** md 里的图不显示：换成「图：名字」。代码块和行内代码里的原样留着；名字解不开转码就照写。 */
export function flattenImages(text: string): string {
  const safe = (x: string) => {
    try {
      return decodeURIComponent(x)
    } catch {
      return x
    }
  }
  const img = /!\[([^\]]*)\]\(((?:[^()\s]|\([^()]*\))*)[^)]*\)/g
  // 先按代码块（```）和行内代码（`）切开，只处理代码以外的
  return text
    .split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`)/g)
    .map((part, i) => (i % 2 ? part : part.replace(img, (_m, alt: string, src: string) => `图：${alt.trim() || safe(src.split('/').at(-1) ?? '')}`)))
    .join('')
}

/** 太长的 md 一口气排版会让窗口卡住（解析是在页面里同步做的，密集标记时越长越慢）：按空行切成小段分别排，代码围栏里的不切。 */
export function chunkMarkdown(text: string, size = 30_000): string[] {
  if (text.length <= size) return [text]
  const out: string[] = []
  let cur = ''
  let fence: string | undefined
  for (const line of text.split('\n')) {
    const f = /^\s*(```|~~~)/.exec(line)?.[1]
    if (f) fence = fence === f ? undefined : (fence ?? f)
    const row = /^\s*\|/.test(line) // 表格的行不在中间切（切开后半段没有表头）
    if (!fence && !f && ((!line.trim() && cur.length >= size) || (cur.length >= size * 3 && !row) || cur.length >= size * 30)) {
      out.push(cur)
      cur = ''
    }
    cur += line + '\n'
  }
  if (cur) out.push(cur)
  return out
}

export function FileCard(props: {
  view: CardView
  /** 重读后内容变了的时间（HH:MM）。 */
  fresh?: string
  /** 重读发现文件没了、读不了：写什么。 */
  gone?: string
  canBack: boolean
  onBack: () => void
  onClose: () => void
  /** 卡里点了链接：md 链到别的文本在卡里换，别的照旧。 */
  onLink: (href: string) => void
}) {
  const { view } = props
  // 重读后正文换了：阅读位置不动（浏览器会因为上面内容变高变矮自己挪，这里按记下的位置放回去）
  const top = useRef(0)
  const shown = useRef<string | undefined>(undefined)
  const body = useRef<HTMLDivElement>(null)
  const key = view.path ?? view.name
  const text = view.ok ? view.text : ''
  // 渲染时（页面还是旧的）读一下现在滚到哪，比等滚动事件可靠
  if (body.current && shown.current === key) top.current = body.current.scrollTop
  useLayoutEffect(() => {
    const el = body.current
    if (!el) return
    if (shown.current === key) el.scrollTop = top.current
    else {
      top.current = 0
      shown.current = key
    }
  }, [key, text])
  return (
    <aside className="filecard" aria-label="文件卡">
      <div className="fc-head">
        {props.canBack && (
          <button type="button" className="fc-back" onClick={props.onBack} aria-label="返回" title="回到上一份">
            ← 返回
          </button>
        )}
        <span className="fc-title" title={view.path ?? view.name}>
          {view.name}
        </span>
        {props.fresh && <span className="fc-fresh">刚更新 {props.fresh}</span>}
        <button type="button" className="round x" onClick={props.onClose} aria-label="关闭文件卡" title="关上  Esc">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
            <path d="m4 4 8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>
      {props.gone && <div className="fc-gone">{props.gone}</div>}
      {/* 换了一份就换一个滚动区（从头看）；同一份重读不换，阅读位置不动 */}
      <div className="fc-body" key={key} ref={body}>
        {!view.ok ? (
          <p className="fc-note">{view.原因}</p>
        ) : !view.text.trim() ? (
          <p className="fc-note">这份文件是空的。</p>
        ) : view.kind === 'md' ? (
          <LinkHandler.Provider value={(href) => props.onLink(href)}>
            <div className="say md">
              {chunkMarkdown(flattenImages(view.text)).map((c, i) => (
                <Markdown key={i} text={c} />
              ))}
            </div>
          </LinkHandler.Provider>
        ) : (
          <pre className="fc-pre">{view.text}</pre>
        )}
      </div>
    </aside>
  )
}
