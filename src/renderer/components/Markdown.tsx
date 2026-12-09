import { createContext, useContext, type ReactNode } from 'react'
import { parseInline, parseMarkdown, type Block, type Inline } from '../../shared/markdown'

// 员工的话按 Markdown 排版：拆成数据再画成 React 元素，不插网页代码。
// 链接不让页面自己跳：点了交给主进程——网页用浏览器打开，本机图片用系统看图程序打开，其余本机文件在访达里定位。

/** 这段话是哪个员工的（点验收页链接时，在它的对话里记一笔你看的是哪一版）。 */
export const LinkOwner = createContext<string | undefined>(undefined)
type Open = (href: string) => void
/** 点链接怎么办：窗口外层（员工的话）和文件卡各给一个；没给就交给主进程（网页浏览器开，本机图片给系统看图程序，其余本机文件访达里定位）。 */
export const LinkHandler = createContext<((href: string, id?: string) => void) | undefined>(undefined)
const opener =
  (id: string | undefined, handler: ((href: string, id?: string) => void) | undefined): Open =>
  (href) =>
    handler ? handler(href, id) : void window.crewdeck.openLink(href, id).catch(() => undefined)

function inl(xs: Inline[], open: Open, k = ''): ReactNode[] {
  return xs.map((x, i) => {
    const key = `${k}${i}`
    switch (x.t) {
      case 'text':
        return x.v
      case 'b':
        return <strong key={key}>{inl(x.c, open, key + '-')}</strong>
      case 'i':
        return <em key={key}>{inl(x.c, open, key + '-')}</em>
      case 'code':
        return <code key={key}>{x.v}</code>
      case 'link':
        return (
          <a
            key={key}
            href={x.href}
            title={x.href}
            onClick={(e) => {
              e.preventDefault()
              open(x.href)
            }}
          >
            {inl(x.c, open, key + '-')}
          </a>
        )
    }
  })
}

function Blocks({ blocks }: { blocks: Block[] }) {
  const open = opener(useContext(LinkOwner), useContext(LinkHandler))
  return (
    <>
      {blocks.map((b, i) => {
        switch (b.t) {
          case 'p':
            return <p key={i}>{inl(b.c, open)}</p>
          case 'h':
            return b.level === 1 ? <h3 key={i}>{inl(b.c, open)}</h3> : b.level === 2 ? <h4 key={i}>{inl(b.c, open)}</h4> : <h5 key={i}>{inl(b.c, open)}</h5>
          case 'ul':
          case 'ol': {
            const items = b.items.map((it, j) => (
              <li key={j}>
                {inl(it.c, open)}
                {it.sub ? <Blocks blocks={it.sub} /> : null}
              </li>
            ))
            return b.t === 'ul' ? <ul key={i}>{items}</ul> : <ol key={i} start={b.start}>{items}</ol>
          }
          case 'quote':
            return <blockquote key={i}>{inl(b.c, open)}</blockquote>
          case 'pre':
            return <pre key={i}>{b.v}</pre>
          case 'table':
            return (
              <div key={i} className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      {b.head.map((c, k) => (
                        <th key={k} style={{ textAlign: b.align[k] }}>
                          {inl(c, open)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((r, j) => (
                      <tr key={j}>
                        {r.map((c, k) => (
                          <td key={k} style={{ textAlign: b.align[k] }}>
                            {inl(c, open)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
        }
      })}
    </>
  )
}

/** 一整段话（段落、标题、列表、引用、代码块）。 */
export function Markdown({ text }: { text: string }) {
  return <Blocks blocks={parseMarkdown(text)} />
}

/** 一行字里的加粗、代码、链接（「进度」那行用）。 */
export function MarkdownInline({ text }: { text: string }) {
  const open = opener(useContext(LinkOwner), useContext(LinkHandler))
  return <>{inl(parseInline(text), open)}</>
}
