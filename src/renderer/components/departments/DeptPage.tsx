import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { samePerson, type DeptPerson } from '../../../shared/departments'
import type { EmployeeSummary } from '../../../shared/types'
import { Avatar } from '../Avatar'
import { NEW, type DeptDesk, type DeptPageData, type PlanPageData } from './desk'
import { DeptMenu, type MenuAt } from './DeptMenu'
import { Lens, Tick } from './icons'
import { findPeople, likeDept } from './model'

type Person = EmployeeSummary & { 人: DeptPerson }

/** 右边整页：新部门、改部门、第一次分部门。对话还在底下，没发的字都留着。 */
export function DeptPage({ desk }: { desk: DeptDesk }) {
  const page = desk.page
  if (!page) return null
  // 名册和部门记录都有的人才能动：文件夹这会儿读不出的先不列
  const people = desk.emps.filter(e => !e.总管 && !e.分身).flatMap(e => {
    const 人 = desk.view.state.在册.find(p => p.员工 === e.id)
    return 人 ? [{ ...e, 人 }] : []
  })
  const label = page.类 === '分' ? '分部门' : page.id ? '改部门' : '新部门'
  return (
    <section className="dept-cover" aria-label={label}>
      <div className="dept-page" key={desk.view.open}>
        {page.类 === '分' ? <Plan desk={desk} page={page} people={people} /> : <Edit desk={desk} page={page} people={people} />}
      </div>
    </section>
  )
}

function Edit({ desk, page, people }: { desk: DeptDesk; page: DeptPageData; people: Person[] }) {
  const name = useRef<HTMLInputElement>(null)
  useEffect(() => { if (desk.view.open === NEW) name.current?.focus() }, [])
  useEffect(() => { if (page.错) name.current?.focus() }, [page.错])
  const chosen = desk.chosen(page)
  const { saving } = desk.view
  const { 部门 } = desk.book(page.id)
  const mine = 部门.find(d => d.id === page.id)?.名单 ?? []
  const home = (p: DeptPerson) => 部门.find(d => d.名单.some(x => samePerson(x, p)))
  const isMine = (e: Person) => mine.some(p => samePerson(p, e.人))
  const card = (e: Person) => {
    const on = chosen.some(p => samePerson(p, e.人))
    const from = home(e.人)
    const other = from && from.id !== page.id ? from.名字 : ''
    return (
      <button type="button" className="dept-person" key={e.id} data-pick={e.id} aria-pressed={on} title={e.头衔} onClick={() => desk.toggle(e.人)}>
        <Avatar e={e} />
        <span className="row-text">
          <span className="name">{e.名字}</span>
          <span className="sig">{on && other ? `从「${other}」挪过来` : [other, e.头衔].filter(Boolean).join(' · ')}</span>
        </span>
        <span className="dept-tick"><Tick /></span>
      </button>
    )
  }
  const group = (title: string, list: Person[]) => list.length > 0 && (
    <section key={title} aria-label={title}>
      <h2>{title}<span>{list.length}</span></h2>
      <div className="dept-people">{list.map(card)}</div>
    </section>
  )
  const byId = new Map(people.map(e => [e.id, e]))
  const back = (list: EmployeeSummary[]) => list.map(e => byId.get(e.id)!)
  const groups = () => {
    if (page.找.trim()) {
      const hits = back(findPeople(page.找, people))
      return hits.length ? group('找到', hits) : <div className="nobody">没有员工对得上「{page.找.trim()}」。</div>
    }
    const inside = people.filter(isMine)
    const like = page.名字.trim() === page.原名 ? [] : back(likeDept(page.名字, people)).filter(e => !isMine(e)).slice(0, 9)
    const rest = people.filter(e => !isMine(e) && !like.includes(e))
    return <>
      {group('在这个部门', inside)}
      {group(`名字或介绍像「${page.名字.trim()}」`, like)}
      {部门.length > 0 && group('没分部门', rest.filter(e => !home(e.人)))}
      {group(部门.length ? '在别的部门' : '所有人', rest.filter(e => !部门.length || home(e.人)))}
    </>
  }
  return <>
    <h4>{page.id ? '改部门' : '新部门'}</h4>
    {page.说 && <p className="dept-note">{page.说}。</p>}
    <input className="dept-name" ref={name} maxLength={8} placeholder="部门叫什么" aria-label="部门名字" aria-invalid={!!page.错} autoComplete="off" value={page.名字}
      onChange={e => desk.editPage({ 名字: e.target.value })}
      onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && page.名字.trim()) void desk.save() }} />
    <div className="dept-err" role="alert">{page.错}</div>
    <div className="dept-pick-head">放谁进来<span>{chosen.length ? `选了 ${chosen.length} 人` : '可以先不选'}</span>
      <label className="dept-find"><Lens />
        <input placeholder="搜人" aria-label="搜人" autoComplete="off" value={page.找} onChange={e => desk.editPage({ 找: e.target.value })}
          onKeyDown={e => {
            if (e.key !== 'Escape' || e.nativeEvent.isComposing || !page.找) return
            e.stopPropagation() // 先清搜的字，再按才退这一页
            desk.editPage({ 找: '' })
          }} />
      </label>
    </div>
    <div className="dept-body">{groups()}</div>
    <div className="dept-foot">
      {page.id && <button type="button" className="btn dept-del" disabled={saving} onClick={() => void desk.remove()}>删掉部门</button>}
      <button type="button" className="btn" onClick={() => desk.cancel()}>取消</button>
      <button type="button" className="btn pri" disabled={saving || !page.名字.trim()} onClick={() => void desk.save()}>
        {page.id ? '保存' : chosen.length ? `建好，放进 ${chosen.length} 人` : '建好'}
      </button>
    </div>
  </>
}

function Plan({ desk, page, people }: { desk: DeptDesk; page: PlanPageData; people: Person[] }) {
  const self = <button type="button" className="btn dept-l" onClick={() => desk.self()}>我自己建</button>
  const later = <button type="button" className="btn" onClick={() => desk.cancel()}>先不分</button>
  if (page.步 === '问') return <>
    <h4>让总管先分一份？</h4>
    <p className="dept-sub">总管现在用的是 {page.发给}。要分的话，会把 {page.人数} 个人的名字和一句话介绍发给它，别的都不发。{page.读不出 ? `还有 ${page.读不出} 个人的资料读不出来，这次不发，先放在「没分部门」。` : ''}</p>
    <div className="dept-body" />
    <div className="dept-foot">{self}{later}<button type="button" className="btn pri" onClick={() => void desk.start(page.凭据!, page.人数)}>发给 {page.发给}，让它分</button></div>
  </>
  if (page.步 === '等') return <>
    <h4>总管在给 {page.人数 ?? people.length} 个人分部门</h4>
    <p className="dept-sub">照每个人的介绍分，一般十几秒。你可以先去忙别的。</p>
    <div className="dept-body dept-wait" aria-hidden="true"><i /><i /><i /></div>
    <div className="dept-foot">{self}{later}</div>
  </>
  if (page.步 === '没成') return <>
    <h4>没分成</h4>
    <p className="dept-sub">{page.原因}，你的人都没动。</p>
    <div className="dept-body" />
    <div className="dept-foot">{self}{later}<button type="button" className="btn pri" onClick={() => void desk.again()}>再试一次</button></div>
  </>
  return <Rows desk={desk} page={page} people={people} later={later} />
}

/** 总管分好的那一份：名字直接改，人拖到别的行或点一下换。没点「就这样分」之前都不算数。 */
function Rows({ desk, page, people, later }: { desk: DeptDesk; page: PlanPageData; people: Person[]; later: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState<MenuAt>()
  const [drag, setDrag] = useState<{ who: Person; to?: string; x: number; y: number }>()
  const press = useRef<{ who: Person; now?: string; pid: number; x: number; y: number; moved: boolean; el: HTMLElement } | undefined>(undefined)
  const last = useRef({ x: 0, y: 0 })
  const swallow = useRef(false)
  const [fresh, setFresh] = useState<string>()
  const bad = page.坏?.key
  useEffect(() => {
    const key = fresh ?? bad
    const input = key && box.current?.querySelector<HTMLInputElement>(`[data-row="${CSS.escape(key)}"] input`)
    if (!input) return
    input.focus()
    if (fresh) input.select()
    setFresh(undefined)
  }, [fresh, bad])

  const rowAt = () => {
    const { x, y } = last.current
    const r = box.current!.getBoundingClientRect()
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) return undefined
    const row = [...box.current!.querySelectorAll<HTMLElement>('[data-row]')].find(el => {
      const b = el.getBoundingClientRect()
      return y >= b.top && y <= b.bottom
    })
    return row && row.dataset.row !== press.current?.now ? row.dataset.row : undefined
  }
  const end = (commit: boolean) => {
    const p = press.current
    const to = p?.moved ? rowAt() : undefined
    press.current = undefined
    setDrag(undefined)
    if (!p) return
    if (p.el.hasPointerCapture(p.pid)) p.el.releasePointerCapture(p.pid)
    if (!p.moved) return
    swallow.current = true
    setTimeout(() => { swallow.current = false }, 60)
    if (commit && to) desk.planMove(p.who.人, to)
  }
  const down = (e: ReactPointerEvent<HTMLElement>, who: Person, now?: string) => {
    swallow.current = false
    if (e.button !== 0) return
    press.current = { who, now, pid: e.pointerId, x: e.clientX, y: e.clientY, moved: false, el: e.currentTarget }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const move = (e: ReactPointerEvent<HTMLElement>) => {
    const p = press.current
    if (!p || p.pid !== e.pointerId) return
    last.current = { x: e.clientX, y: e.clientY }
    if (!p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) < 5) return
    p.moved = true
    setDrag({ who: p.who, to: rowAt(), x: e.clientX, y: e.clientY })
  }
  const dragging = !!drag
  useEffect(() => {
    if (!dragging) return
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      end(false)
    }
    let raf = requestAnimationFrame(function tick() {
      const el = box.current
      if (el && press.current) {
        const r = el.getBoundingClientRect()
        const step = last.current.y < r.top + 22 ? -9 : last.current.y > r.bottom - 22 ? 9 : 0
        const was = el.scrollTop
        if (step) el.scrollTop += step
        if (el.scrollTop !== was) setDrag(d => d && { ...d, to: rowAt() })
      }
      raf = requestAnimationFrame(tick)
    })
    window.addEventListener('keydown', key, true)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('keydown', key, true)
    }
  }, [dragging])

  const chips = (list: DeptPerson[], now?: string) => people.filter(e => list.some(p => samePerson(p, e.人))).map(e => (
    <button type="button" className={`dept-who${drag?.who.id === e.id ? ' drg' : ''}`} key={e.id} data-who={e.id} aria-haspopup="menu" title={e.头衔}
      onPointerDown={ev => down(ev, e, now)} onPointerMove={move} onPointerUp={ev => { last.current = { x: ev.clientX, y: ev.clientY }; end(true) }} onPointerCancel={() => end(false)}
      onClick={ev => {
        if (swallow.current) return void (swallow.current = false)
        const r = ev.currentTarget.getBoundingClientRect()
        setMenu({ x: r.left, y: r.bottom + 4, title: `${e.名字} 换到`, items: page.行.map(row => ({
          label: row.名字.trim() || '没起名的', ...(row.key === now ? { note: '现在在这' } : {}), run: () => { if (row.key !== now) desk.planMove(e.人, row.key) }
        })) })
      }}>
      <Avatar e={e} size="sm" />{e.名字}
    </button>
  ))
  const left = desk.planLeft(page)
  return <>
    <h4>总管分成了 {page.行.length} 个部门，你看看</h4>
    <p className="dept-sub">名字点一下就能改；人分错了，拖到对的那一行，或点一下换。</p>
    <div className="dept-body dept-plan" ref={box}>
      {page.行.map(row => {
        const inside = chips(row.名单, row.key)
        return (
          <section key={row.key} data-row={row.key} className={drag?.to === row.key ? 'tgt' : ''}>
            <input maxLength={8} aria-label="部门名字" aria-invalid={page.坏?.key === row.key} autoComplete="off" value={row.名字} onChange={e => desk.planName(row.key, e.target.value)} />
            <div>{inside.length ? inside : <span className="dept-empty">把人拖过来。没有人的部门不会建。</span>}</div>
            {page.坏?.key === row.key && <div className="dept-row-err" role="alert">{page.坏.话}</div>}
          </section>
        )
      })}
      {left.length > 0 && <section data-left><span className="dept-left">没分部门</span><div>{chips(left)}</div></section>}
      <section><button type="button" className="btn dept-add" onClick={() => setFresh(desk.planAdd())}>＋部门</button></section>
    </div>
    <div className="dept-foot">
      <span className="dept-l dept-err" role="alert">{page.错}</span>
      {later}<button type="button" className="btn pri" disabled={desk.view.saving} onClick={() => void desk.usePlan()}>就这样分</button>
    </div>
    {drag && <Ghost e={drag.who} x={drag.x} y={drag.y} />}
    {menu && <DeptMenu at={menu} onClose={() => setMenu(undefined)} />}
  </>
}

/** 拖着的人跟着指针走。 */
export const Ghost = ({ e, x, y }: { e: EmployeeSummary; x: number; y: number }) => (
  <div className="dept-ghost" style={{ left: x + 10, top: y + 8 }} aria-hidden="true"><Avatar e={e} size="sm" />{e.名字}</div>
)
