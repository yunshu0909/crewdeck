import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { BACK_NOTE, KEPT_NOTE, ROSTER_SEQ, type RosterAct, type RosterCard, type RosterMove, type RosterPerson } from '../../shared/roster'
import type { EmployeeDetail, EmployeeSummary } from '../../shared/types'
import '../styles/roster.css'
import { Avatar } from './Avatar'
import { Sheet } from './Overlays'
import { errText } from './useBrainDraft'
import type { DeptDesk } from './departments/desk'

const SwapIcon = () => (
  <svg width="17" height="17" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2.5 5.5h10M10 3l2.5 2.5L10 8M13.5 10.5h-10M6 8l-2.5 2.5L6 13" />
  </svg>
)
const CloseIcon = () => (
  <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
    <path d="m3.5 3.5 9 9M12.5 3.5l-9 9" />
  </svg>
)

type Act = (act: RosterAct) => Promise<void>

/** 总管对话里的卡：进来、回到窗口、主进程说变了、部门变了（能不能撤）都重读。refresh 重读名册。 */
export function useRoster(desk: DeptDesk, emps: EmployeeSummary[], refresh: () => Promise<unknown>): [RosterCard[], Act] {
  const [cards, setCards] = useState<RosterCard[]>([])
  const seq = useRef(0)
  const again = useRef(refresh)
  again.current = refresh
  const load = useCallback(async () => {
    const n = ++seq.current
    try {
      const list = await window.crewdeck.roster()
      if (n === seq.current) setCards(list)
    } catch { /* 下次变了、回到窗口再读 */ }
  }, [])
  const roster = emps.map(e => e.id).join('/')
  useEffect(() => { void load() }, [load, roster, desk.view.state.版])
  useEffect(() => {
    const off = window.crewdeck.onLive(e => {
      if (e.t !== 'roster') return
      void load()
      if (e.名册) {
        void again.current().catch(() => undefined)
        void desk.load()
      }
    })
    window.addEventListener('focus', load)
    return () => { off(); window.removeEventListener('focus', load) }
  }, [load, desk])
  const act = useCallback(async (a: RosterAct) => {
    try {
      const n = ++seq.current
      const list = await window.crewdeck.rosterAct(a)
      if (n === seq.current) setCards(list)
    } catch (err) {
      await load()
      throw new Error(errText(err))
    }
  }, [load])
  return [cards, act]
}

/** 排进对话的那几张：总管对话往上还有没载进来的，比那更早的先不出（没点的删除卡、找回卡一直在）。 */
export function rosterExtras(cards: RosterCard[], detail: EmployeeDetail, act: Act, goTo: (id: string) => void): Array<{ key: string; 时间?: string; node: ReactNode }> {
  const first = detail.还有更早 ? detail.对话[0]?.时间 : undefined
  return cards.filter(c => !first || c.时间 >= first || (c.类 !== '部门' && (c.态 === '等' || c.态 === '删着'))).map(c => ({
    key: `r-${c.卡}`, 时间: c.时间,
    node: c.类 === '部门' ? <MoveCard c={c} act={act} /> : c.类 === '找回' ? <BackCard c={c} act={act} goTo={goTo} /> : <RemoveCard c={c} act={act} goTo={goTo} />
  }))
}

/** 点了就按住，到有结果为止；不成把原因写在卡上。 */
function useAct(act: Act) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string>()
  const run = (a: RosterAct) => {
    if (busy) return
    setBusy(true)
    setErr(undefined)
    act(a).catch((e: Error) => setErr(e.message)).finally(() => setBusy(false))
  }
  return { busy, err, run }
}

const from = (d: string) => d ? `原来在「${d}」` : '原来没分部门'
const moveLine = (r: RosterMove) => `${r.名字} → ${r.到 || '没分部门'}${r.新建 ? '（新建）' : ''}`

function MoveCard({ c, act }: { c: Extract<RosterCard, { 类: '部门' }>; act: Act }) {
  const { busy, err, run } = useAct(act)
  const [all, setAll] = useState(false)
  const rows = c.行.length > 6 && !all ? c.行.slice(0, 4) : c.行
  return (
    <div className="card dp" role="group" aria-label={c.题} data-roster={c.卡}>
      <span className="ic"><SwapIcon /></span>
      <span className="grow">
        <span className="t" title={c.题}>{c.题}</span>
        {c.说 && <span className="s">{c.说}</span>}
        {c.行.length === 1 && <span className="s">{from(c.行[0]!.原)}</span>}
        {c.行.length > 1 && rows.map((r, i) => <span className="s" key={i}>{moveLine(r)}<i>{from(r.原)}</i></span>)}
        {rows.length < c.行.length && (
          <button type="button" className="more" onClick={() => setAll(true)}>还有 {c.行.length - rows.length} 位，看全部</button>
        )}
        {c.态 !== '能撤' && <span className="s">{c.态 === '撤了' ? '已撤销' : '后来又改过，撤销不了'}</span>}
        {err && <span className="s bad-text">{err}</span>}
      </span>
      {c.态 === '能撤' && <button type="button" className="btn" disabled={busy} onClick={() => run({ 做: '撤销', 卡: c.卡 })}>撤销</button>}
    </div>
  )
}

const WARN: RosterPerson['态'][] = ['忙', '没删', '重名', '看不清']
function Row({ p, warn, children }: { p: Pick<RosterPerson, 'id' | '名字' | '外形' | '小字'> & { 态?: RosterPerson['态'] }; warn?: string | undefined; children?: ReactNode }) {
  return (
    <div className={`r${p.态 === '忙' ? ' hold-on' : ''}`} data-who={p.id}>
      <Avatar e={p} />
      <span className="row-text">
        <span className="name" title={p.名字}>{p.名字}</span>
        <span className={`sig${p.态 && WARN.includes(p.态) ? ' warn' : ''}`}>{p.小字}</span>
        {warn && <span className="sig warn">{warn}</span>}
      </span>
      {children}
    </div>
  )
}

function title(c: Extract<RosterCard, { 类: '删除' }>): string {
  const n = (...s: RosterPerson['态'][]) => c.人.filter(p => s.includes(p.态)).length
  if (c.态 !== '完') {
    const go = c.人.filter(p => p.态 !== '忙' && p.态 !== '没删')
    return go.length === 1 ? `删除「${go[0]!.名字}」？` : `删除这 ${go.length} 位？`
  }
  const ok = n('删了'), bad = n('没删'), dim = n('看不清')
  if (dim && c.人.length > 1) return [ok && `删了 ${ok} 位`, bad && `${bad} 位没删`, `${dim} 位这会儿看不清`].filter(Boolean).join('，') // 认不准的单独数
  if (dim) return `「${c.人[0]!.名字}」在不在，这会儿看不清`
  if (ok && bad) return `删了 ${ok} 位，${bad} 位没删`
  if (bad) return '没删成'
  if (ok) return c.人.length === 1 ? `删了「${c.人[0]!.名字}」` : `删了 ${ok} 位`
  if (n('走了')) return '找回来过'
  return n('重名') ? '没找回来' : c.人.length === 1 ? '找回来了' : '都找回来了'
}

function RemoveCard({ c, act, goTo }: { c: Extract<RosterCard, { 类: '删除' }>; act: Act; goTo: (id: string) => void }) {
  const { busy, err, run } = useAct(act)
  if (c.态 === '没删') return <div className="card-done" data-roster={c.卡}>没删：{c.人.map(p => p.名字).join('、')}</div>
  if (c.态 === '换了') return <div className="card-done" data-roster={c.卡}>换成下面那张了</div>
  const open = c.态 !== '完'
  const doing = c.态 === '删着'
  const go = c.人.filter(p => p.态 === '等')
  const many = c.人.filter(p => p.态 !== '忙' && p.态 !== '没删').length
  const held = busy || doing
  const button = (p: RosterPerson) => {
    if (p.态 === '等' && open && go.length > 1) return (
      <button type="button" className="x" disabled={held} aria-label={`不删${p.名字}`} title="这位不删" onClick={() => run({ 做: '去掉', 卡: c.卡, 谁: p.id })}><CloseIcon /></button>
    )
    if (open) return null
    if (p.态 === '删了' || p.态 === '重名') return (
      <button type="button" className="btn" disabled={held} onClick={() => run({ 做: '找回', 卡: c.卡, 谁: p.id })}>{p.态 === '删了' ? '找回来' : '再找回'}</button>
    )
    if (p.态 === '没删') return <button type="button" className="btn" disabled={held} onClick={() => run({ 做: '再试', 卡: c.卡, 谁: p.id, 名字: p.名字, 分身: p.分身 })}>再试</button>
    if (p.态 !== '回来了') return null
    return <button type="button" className="btn" onClick={() => goTo(p.id)}>去找它</button>
  }
  return (
    <div className="card-ask rm" role="group" aria-label={title(c)} data-roster={c.卡} {...(c.态 === '等' ? { 'data-seq': ROSTER_SEQ.删除 } : {})}>
      <div className="h">{title(c)}</div>
      <div className="b">
        <div className="rows">
          {c.人.map(p => (
            <Row key={p.id} p={p}>{button(p)}</Row>
          ))}
        </div>
        {open && <div className="keep">{KEPT_NOTE}</div>}
        {err && <div className="bad-text">{err}</div>}
      </div>
      {open ? (
        <div className="f">
          <button type="button" className="btn" disabled={held} onClick={() => run({ 做: '算了', 卡: c.卡 })}>算了</button>
          <button type="button" className="btn danger-btn" disabled={held} onClick={() => run({ 做: '删除', 卡: c.卡, 人: go.map(p => ({ id: p.id, 名字: p.名字, 分身: p.分身 })) })}>
            {doing ? '正在删除…' : many === 1 ? '删除' : `删除这 ${many} 位`}
          </button>
        </div>
      ) : <div className="end" />}
    </div>
  )
}

/** 找回来：一位一张，老板点了才回来。跟删除卡一个样子，少一个红按钮。 */
function BackCard({ c, act, goTo }: { c: Extract<RosterCard, { 类: '找回' }>; act: Act; goTo: (id: string) => void }) {
  const { busy, err, run } = useAct(act)
  const { 谁: p, 态 } = c
  if (态 === '没找') return <div className="card-done" data-roster={c.卡}>没找回：{p.名字}</div>
  const open = 态 === '等'
  const head = open ? `找回「${p.名字}」？` : 态 === '没回来' ? '没找回来' : 态 === '走了' ? '找回来过' : 态 === '看不清' ? '回没回来，这会儿看不清' : '找回来了'
  const back = () => run({ 做: '找回', 卡: c.卡, 谁: p.id, ...(p.放在 ? { 放在: p.放在 } : {}) })
  return (
    <div className="card-ask rm" role="group" aria-label={head} data-roster={c.卡} {...(open ? { 'data-seq': ROSTER_SEQ.找回 } : {})}>
      <div className="h">{head}</div>
      <div className="b">
        <div className="rows">
          <Row p={p} warn={p.原因}>
            {态 === '回来了' && <button type="button" className="btn" onClick={() => goTo(p.id)}>去找它</button>}
            {态 === '没回来' && <button type="button" className="btn" disabled={busy} onClick={back}>再找回</button>}
          </Row>
        </div>
        {open && <div className="keep">{BACK_NOTE}</div>}
        {err && <div className="bad-text">{err}</div>}
      </div>
      {open ? (
        <div className="f">
          <button type="button" className="btn" disabled={busy} onClick={() => run({ 做: '算了', 卡: c.卡 })}>算了</button>
          <button type="button" className="btn primary" disabled={busy} onClick={back}>找回来</button>
        </div>
      ) : <div className="end" />}
    </div>
  )
}

/** 资料里自己点「删除」的确认框：去哪、怎么找回来，和卡上是同一句。 */
export function RemoveSheet(props: { name: string; clones: number; busy: boolean; err?: string | undefined; onClose: () => void; onRemove: () => void }) {
  return (
    <Sheet label="删除员工" onClose={() => !props.busy && props.onClose()}>
      <h3>删除「{props.name}」？</h3>
      <div className="note">{KEPT_NOTE}</div>
      {!!props.clones && <div className="note">还有 {props.clones} 个分身，会一起关掉。</div>}
      {props.err && <div className="bad-text">{props.err}</div>}
      <div className="sheet-foot">
        <button type="button" className="btn" disabled={props.busy} onClick={props.onClose}>算了</button>
        <button type="button" className="btn danger-btn" disabled={props.busy} onClick={props.onRemove}>{props.busy ? '正在删除…' : '删除'}</button>
      </div>
    </Sheet>
  )
}
