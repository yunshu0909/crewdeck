import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { DeptDesk } from './desk'
import type { MenuAt } from './DeptMenu'
import { NEW } from './desk'
import { twoLines } from './model'
import { useRailDrag } from './useRailDrag'

/** 左边那条部门。点一下只看那个部门；上下拖换先后；右键能改、能挪。人拖过来由侧栏判断，这里只把那一个标绿。 */
export function DeptRail(props: {
  desk: DeptDesk
  chief: ReactNode
  /** 正拖着的人会落到哪个部门。 */
  target?: string
  /** 正拖着人：他现在在哪个部门。别的部门都亮起来，表示能放。 */
  from?: string
  onMenu: (at: MenuAt) => void
  onSettings?: () => void
}) {
  const { desk } = props
  const { tab, state, open } = desk.view
  const adding = open === NEW
  const mid = useRef<HTMLDivElement>(null)
  const [fade, setFade] = useState('')
  const { drag, press, swallow, shift } = useRailDrag(mid, state.部门.map(d => d.id), (id, before) => void desk.sort(id, before))

  // 放不下时中间这段自己滚，上下还有没露出来的就虚一下边
  const look = () => {
    const el = mid.current
    if (el) setFade(`${el.scrollTop > 2 ? ' up' : ''}${el.scrollTop + el.clientHeight < el.scrollHeight - 2 ? ' dn' : ''}`)
  }
  useLayoutEffect(look)
  useEffect(() => {
    const seen = new ResizeObserver(look)
    seen.observe(mid.current!)
    return () => seen.disconnect()
  }, [])
  // 选中的（搜到的、刚建好的）要看得见
  useEffect(() => {
    if (tab) mid.current?.querySelector(`[data-tab="${CSS.escape(tab)}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [tab])

  const button = (id: string, name: string) => {
    const at = state.部门.findIndex(d => d.id === id)
    return (
      <button type="button" key={id} data-tab={id} aria-pressed={tab === id} title={name}
        className={`${tab === id && !adding ? 'on' : ''}${props.target === id ? ' tgt' : ''}${drag?.id === id ? ' drg' : ''}${props.from !== undefined && at >= 0 && id !== props.from ? ' can' : ''}`}
        style={shift(at)}
        onMouseDown={e => e.preventDefault()} // 鼠标点的不拿键盘焦点：之后按快捷键不冒选中框
        onClick={() => {
          if (swallow()) return
          desk.pick(id)
        }}
        {...(at >= 0 ? {
          ...press(id),
          onContextMenu: (e: React.MouseEvent) => {
            e.preventDefault()
            const all = state.部门
            props.onMenu({ x: e.clientX, y: e.clientY, items: [
              { label: '改部门', run: () => desk.openEdit(id) },
              { label: '往上挪', off: at === 0, run: () => void desk.sort(id, all[at - 1]?.id ?? null) },
              { label: '往下挪', off: at === all.length - 1, run: () => void desk.sort(id, all[at + 2]?.id ?? null) },
              { label: '删掉部门', note: all[at]!.名单.length ? '人都留着' : undefined, del: true, run: () => void desk.remove(all[at]) }
            ] })
          }
        } : {})}>
        {twoLines(name).map((t, i) => <span key={i}>{t}</span>)}
      </button>
    )
  }
  return (
    <div className={`rail${props.from !== undefined ? ' taking' : ''}`} role="group" aria-label="部门">
      {props.chief}
      <hr />
      {button('', '全部')}
      <div className={`rail-mid${fade}${drag ? ' sorting' : ''}`} ref={mid} onScroll={look}>
        {desk.tabs.map(t => button(t.id, t.名字))}
      </div>
      <button type="button" className={`rail-add${adding ? ' on' : ''}`} onClick={() => desk.openNew()}>
        ＋部门{desk.kept(NEW) && <Left />}
      </button>
      <span className="rail-grow" />
      {props.onSettings && <button type="button" className="rail-set" onClick={props.onSettings}>设置</button>}
    </div>
  )
}

/** 有没弄完的：入口边上一个小点，提示没了也找得回来。 */
export const Left = () => <i className="left-dot" role="img" aria-label="有没弄完的" title="有没弄完的" />

/** 底下那句：能撤销、能接着弄。放在更新提示上面，不盖住它。 */
export function DeptToast({ desk }: { desk: DeptDesk }) {
  const { tips } = desk.view
  return (
    <div className="dept-toast-at" role="status">
      <div className="dept-toasts">
        {(['知道了', '接着', '撤销', '话'] as const).map(slot => tips[slot] && (
          <div className="dept-toast" key={slot}>
            <span>{tips[slot].话}</span>
            {slot === '撤销' && <button type="button" onClick={() => void desk.undo()}>撤销</button>}
            {slot === '接着' && <button type="button" onClick={() => desk.resume(tips[slot]!.接着!)}>接着弄</button>}
            {slot === '知道了' && <button type="button" onClick={() => desk.hush(slot)}>知道了</button>}
          </div>
        ))}
      </div>
    </div>
  )
}
