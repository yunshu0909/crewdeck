import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { EmployeeSummary } from '../../shared/types'
import { Avatar } from './Avatar'
import type { DeptDesk } from './departments/desk'
import { Folder, Lens } from './departments/icons'
import { deptOf, doingShown, findDepts, findPeople, marks, NONE, ownerOf, searchOrder } from './departments/model'

type Hit = { who: EmployeeSummary } | { dept: string } | { ask: true }

/** 搜员工、部门、在做的事（⌘K 或点顶上的搜索框）。都对不上，就把话带到总管那里，不自动发。 */
export function SidebarSearch(props: {
  desk: DeptDesk
  emps: EmployeeSummary[]
  /** 在「等你的」里的人，标一个「等你」。 */
  waiting: string[]
  onPick: (id: string) => void
  onDept: (id: string) => void
  onAskChief: (text: string) => void
  onAddChief: () => void
  onClose: () => void
}) {
  const { desk, emps } = props
  const [q, setQ] = useState('')
  const [at, setAt] = useState(0)
  const box = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => box.current?.focus(), [])
  const text = q.trim()
  const chief = emps.find(e => e.总管)
  const tabs = desk.tabs
  const depts = findDepts(q, tabs)
  const people = findPeople(q, searchOrder(emps))
  const hits: Hit[] = [...depts.map(d => ({ dept: d.id })), ...people.map(who => ({ who })), ...(text ? [{ ask: true as const }] : [])]
  const now = Math.min(at, hits.length - 1)
  useLayoutEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }) }, [now])
  const go = (hit: Hit | undefined) => {
    if (!hit) return
    if ('who' in hit) props.onPick(hit.who.id)
    else if ('dept' in hit) props.onDept(hit.dept)
    else if (chief) props.onAskChief(`帮我找一个会「${text}」的人，没有合适的就招一个`)
    else props.onAddChief()
  }
  const lit = (s: string) => marks(s, q).map((m, i) => (m.on ? <mark key={i}>{m.t}</mark> : m.t))
  const row = (hit: Hit, key: string, data: object, face: ReactNode, name: ReactNode, second: ReactNode, clone = false) => {
    const i = hits.indexOf(hit)
    return (
      <button type="button" role="option" id={`find-${i}`} aria-selected={i === now} tabIndex={-1} key={key} {...data}
        className={`row${i === now ? ' hi' : ''}${clone ? ' clone-hit' : ''}`} onClick={() => go(hit)}>
        {face}
        <span className="row-text"><span className="row-l1">{name}</span>{second}</span>
      </button>
    )
  }
  const person = (hit: { who: EmployeeSummary }) => {
    const e = hit.who
    const doing = doingShown(text, e)
    const owner = emps.find(x => x.id === e.分身?.本人)
    const dept = e.总管 || !tabs.length ? '' : deptOf(desk.view.state, ownerOf(e))
    return row(hit, `p-${e.id}`, { 'data-hit': e.id }, <Avatar e={e} />, <>
      <span className="name">{lit(e.名字)}</span>
      {props.waiting.includes(e.id) && <span className="find-wait">等你</span>}
      {dept && <span className="find-where">{desk.nameOf(dept) || (dept === NONE ? '没分部门' : '')}</span>}
    </>, doing
      ? <span className="doing"><b>在做</b><span className="doing-what">{lit(doing)}</span></span>
      : <span className="sig">{lit(e.分身 ? `${owner?.名字 ?? e.分身.本人}的分身` : e.头衔)}</span>, !!e.分身)
  }
  return (
    <>
      <div className="find-scrim" onMouseDown={props.onClose} />
      <div className="find-pop" role="dialog" aria-label="找员工">
        <div className="find-in"><Lens />
          <input ref={box} aria-label="找员工" role="combobox" aria-expanded="true" aria-controls="find-hits" aria-activedescendant={hits.length ? `find-${now}` : undefined}
            placeholder="员工、部门，或要干的活" autoComplete="off" value={q}
            onChange={e => {
              setQ(e.target.value)
              setAt(0)
              if (list.current) list.current.scrollTop = 0
            }}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter') {
                e.preventDefault()
                go(hits[now])
              } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && hits.length) {
                e.preventDefault()
                setAt((now + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length)
              }
            }} />
          <button type="button" onClick={props.onClose}>关上</button>
        </div>
        <div className="find-hits" id="find-hits" role="listbox" aria-label="找到的" ref={list}>
          {text && !people.length && !depts.length && <div className="find-none">没有员工或部门对得上「{text}」。</div>}
          {depts.length > 0 && <h2>部门</h2>}
          {hits.map(hit => 'dept' in hit && row(hit, `d-${hit.dept}`, { 'data-dept': hit.dept }, <span className="find-ico"><Folder /></span>,
            <span className="name">{lit(desk.nameOf(hit.dept))}</span>,
            <span className="sig">{emps.filter(e => !e.总管 && !e.分身 && deptOf(desk.view.state, e.id) === hit.dept).length} 人</span>))}
          {people.length > 0 && <h2>员工<span>{people.length}</span></h2>}
          {hits.map(hit => 'who' in hit && person(hit))}
          {text && (people.length > 0 || depts.length > 0) && <h2>都不是？</h2>}
          {hits.map(hit => 'ask' in hit && row(hit, 'ask', { 'data-ask': '' }, <Avatar e={{ 总管: true }} />,
            <span className="name">{chief ? `让总管找会「${text}」的人` : '总管不在，先把它叫回来'}</span>,
            <span className="sig">{chief ? '没有合适的，它可以招一个' : '叫回来以后，它能帮你找人或招人'}</span>))}
        </div>
      </div>
    </>
  )
}
