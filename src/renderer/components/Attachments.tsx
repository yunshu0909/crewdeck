import { useContext, useEffect, useState } from 'react'
import type { Attachment, LogEntry } from '../../shared/types'
import { LinkOwner } from './Markdown'

// 附件的两处显示：输入框上面等着发的一排小块（可以去掉），和对话里你那条消息下面的小图、文件名。

export interface PendingFile {
  key: string
  file: File
  名字: string
  种类: '图片' | '文件'
  /** 拖进来、选进来的文件在你电脑上的位置；粘贴的截图没有。 */
  路径: string
  /** 图片的预览（浏览器自己生成的临时地址）。 */
  预览?: string
}

const IMAGE = /\.(png|jpe?g|gif|webp)$/i

let seq = 0
export function toPending(file: File, pathOf: (f: File) => string): PendingFile {
  const 名字 = file.name || 'image.png'
  const 种类 = file.type.startsWith('image/') || IMAGE.test(名字) ? '图片' : '文件'
  const 预览 = 种类 === '图片' && /^image\/(png|jpeg|gif|webp)$/.test(file.type) ? URL.createObjectURL(file) : undefined
  return { key: `p${++seq}`, file, 名字, 种类, 路径: pathOf(file), ...(预览 ? { 预览 } : {}) }
}

export function dropPreview(p: PendingFile): void {
  if (p.预览) URL.revokeObjectURL(p.预览)
}

export function PendingRow(props: { items: PendingFile[]; onRemove: (key: string) => void }) {
  if (!props.items.length) return null
  return (
    <div className="att-row" aria-label="要发的附件">
      {props.items.map((p) => (
        <div className="att-chip" key={p.key} data-name={p.名字}>
          {p.预览 ? <img src={p.预览} alt="" /> : <span className="att-ico" aria-hidden="true">▤</span>}
          <span className="att-name">{p.名字}</span>
          <button type="button" className="att-x" onClick={() => props.onRemove(p.key)} aria-label={`去掉 ${p.名字}`} title="去掉">
            ×
          </button>
        </div>
      ))}
    </div>
  )
}

// 小图每次进到对话都重新问一次主进程（原文件删了、换了就跟着变），不在页面里长期缓存
function Thumb(props: { id: string; seq: number; when: string; i: number; a: Attachment }) {
  const k = `${props.id}:${props.seq}:${props.when}:${props.i}`
  const [r, setR] = useState<{ 图?: string; 没了?: boolean } | null>(null)
  useEffect(() => {
    setR(null)
    let live = true
    window.crewdeck.thumb(props.id, props.seq, props.i).then(
      (x) => {
        if (live) setR(x)
      },
      () => live && setR({})
    )
    return () => {
      live = false
    }
  }, [k, props.id, props.seq, props.i])
  if (r?.图) return (
    <button
      type="button"
      className="att-open"
      onClick={() => {
        window.crewdeck.openImage(props.id, props.seq, props.i).then(
          (x) => {
            if (x?.没了) setR({ 没了: true })
          },
          () => undefined // 打不开也只是没反应，页面不报错
        )
      }}
      title={`${props.a.名字}（点开看原图）`}
      aria-label={`打开原图 ${props.a.名字}`}
    >
      <img className="att-img" src={r.图} alt={props.a.名字} />
    </button>
  )
  if (r?.没了) return <span className="att-file lost">{props.a.名字}（原文件已找不到）</span>
  return <span className="att-file">{props.a.名字}</span>
}

/** 对话里「你」那条的附件：图片显示小图，文件显示名字。 */
export function SentAttachments(props: { e: LogEntry; only?: number[] }) {
  const id = useContext(LinkOwner)
  const list = props.e.附件
  if (!list?.length) return null
  return (
    <div className="att-sent">
      {list.map((a, i) =>
        props.only && !props.only.includes(i) ? null : a.种类 === '图片' && id ? (
          <Thumb key={i} id={id} seq={props.e.序号} when={props.e.时间} i={i} a={a} />
        ) : (
          <span className="att-file" key={i} title={a.路径}>
            {a.名字}
          </span>
        )
      )}
    </div>
  )
}

/** 粘贴来的截图没有原文件：读出内容（base64）交给主进程存。 */
export function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onerror = () => reject(new Error(`读不了「${file.name}」`))
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''))
    r.readAsDataURL(file)
  })
}
