import type { DraftSummary, EmployeeSummary } from '../../shared/types'
import type { DoingParts } from './Timeline'
import { Avatar, type AvState } from './Avatar'

// 侧栏（设计规范 7.1）：直接坐在窗口底色上。顶上右边加号；总管在最上（大头像居中）；
// 员工照入职先后排，每行头像 + 名字 + 一句话，有状态先写加粗的状态词。

export interface RowStatus {
  /** 加粗的状态词（正在干活、等你回答、等你入职、出错了……）。 */
  st?: string
  text: string
  /** 正在干活时后面那截「第 N 步（已经 N 秒）」：不省略，命令太长只省略 text。 */
  tail?: string
  bad?: boolean
  av: AvState
  /** 鼠标放上去看的全文（后台在做的事名）。 */
  full?: string
}

/** 一个员工这会儿在侧栏写什么（状态词先到先得，见 0.8 计划 v08-look）。doing 是正在干的那一步。 */
export function rowStatus(e: EmployeeSummary, doing: DoingParts | undefined, drafts: DraftSummary[]): RowStatus {
  const last = e.最后?.一句 ?? e.头衔
  if (e.问题.length) return { st: '设置有问题', text: e.问题[0]!, bad: true, av: 'error' }
  if (e.核对.状态 === '新来的') return { st: '等你看一眼', text: e.头衔, av: 'asking' }
  if (e.核对.状态 === '改过') return { st: '设定被改了', text: e.核对.变化.map((c) => c.文件).join('、'), av: 'asking' }
  // 员工本人在忙时，后台在做的事也留着：放在后面，鼠标放上去看全名
  const bg = e.后台在做?.length ? { tail: `后台 ${e.后台在做.length} 件`, full: e.后台在做.join('\n') } : {}
  if (e.状态 === '在看后台的活') return { st: e.状态, text: e.后台在做?.join('、') ?? '', av: 'working', ...(bg.full ? { full: bg.full } : {}) }
  if (e.状态 === '在干活') return { st: doing?.st ?? '正在干活', text: doing?.what ?? '', ...(doing?.tail ? { tail: doing.tail } : {}), ...bg, ...(doing?.tail && bg.tail ? { tail: `${doing.tail} · ${bg.tail}` } : {}), av: 'working' }
  if (e.状态 === '等你确认' || (e.等你回答 ?? e.结果?.结果 === '问了你')) return { st: '等你回答', text: last, av: 'asking', ...bg }
  if (e.结果?.结果 === '出错停住') return { st: '出错了', text: e.结果.一句 ?? '', bad: true, av: 'error' }
  const ready = e.总管 ? drafts.filter((d) => !d.问题.length) : []
  if (ready.length) return { st: '等你入职', text: ready.map((d) => d.名字).join('、'), av: 'asking' }
  if (e.后台活) {
    const names = e.后台在做 ?? []
    const rest = e.后台活 - names.length
    // 件数在前，名字截断也看得出几件；鼠标放上去看全名
    if (!names.length) return { st: '排着', text: `${e.后台活} 件`, av: 'idle', full: `${e.后台活} 件排着，还没开工` }
    const text = `${names.length} 件：${names.join('、')}` + (rest > 0 ? `，${rest} 件排着` : '')
    return { st: '在做', text, av: 'working', full: names.join('\n') + (rest > 0 ? `\n还有 ${rest} 件排着` : '') }
  }
  return { text: last, av: 'idle' }
}

const Plus = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
    <path d="M8 3v10M3 8h10" />
  </svg>
)

function Preview({ s }: { s: RowStatus }) {
  return (
    <span className={`pv${s.bad ? ' bad' : ''}`} {...(s.full ? { title: s.full } : {})}>
      {s.st && <b className="st">{s.st}</b>}
      <span className="what">{s.text}</span>
      {s.tail && <span className="tail">{s.text ? ' · ' : ''}{s.tail}</span>}
    </span>
  )
}

export function Sidebar(props: {
  emps: EmployeeSummary[]
  sel?: string
  onSelect: (id: string) => void
  /** 每个员工正在干的那一步（侧栏「正在干活」后面那句），拆成可省略的前半截和不省略的后半截。 */
  doing: Record<string, DoingParts>
  /** 加号：跳到总管、预填「我想要一个新员工：」。没有总管时不出现。 */
  onNew?: () => void
  /** 找员工（⌘K）、设置。 */
  onFind?: () => void
  onSettings?: () => void
  /** 没有总管时侧栏底下的「+ 总管」：点了照模板把总管叫回来。 */
  onAddChief?: () => void
  /** 正在叫回来：按钮先禁着，防止连点。 */
  addingChief?: boolean
  drafts?: DraftSummary[]
  /** 有没看的新消息的员工：右边一个主色的点，点开就消失。 */
  unseen?: string[]
}) {
  const drafts = props.drafts ?? []
  const chief = props.emps.find((e) => e.总管)
  const rest = props.emps.filter((e) => !e.总管)
  const cs = chief ? rowStatus(chief, props.doing[chief.id], drafts) : undefined
  return (
    <nav className="side" aria-label="员工">
      <div className="side-top">
        {props.onFind && (
          <button type="button" className="round" onClick={props.onFind} aria-label="找员工" title="找员工  ⌘K">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              <circle cx="7" cy="7" r="4.5" />
              <path d="m10.5 10.5 3.5 3.5" strokeLinecap="round" />
            </svg>
          </button>
        )}
        {props.onNew && chief && (
          <button type="button" className="round" onClick={props.onNew} aria-label="要个新员工" title="跟总管说要个新员工  ⌘N">
            <Plus />
          </button>
        )}
      </div>
      {chief && cs && (
        <button type="button" className={`chief emp${chief.id === props.sel ? ' sel' : ''}`} onClick={() => props.onSelect(chief.id)} data-emp={chief.id}>
          <Avatar e={chief} state={cs.av} size="big" />
          <span className="name">
            {chief.名字}
            {props.unseen?.includes(chief.id) && <i className={`dot${cs.bad ? ' bad' : ''}`} aria-label="有没看的" />}
          </span>
          <Preview s={cs} />
        </button>
      )}
      <div className="list">
        {rest.map((e) => {
          const s = rowStatus(e, props.doing[e.id], drafts)
          return (
            <button type="button" key={e.id} className={`row emp${e.id === props.sel ? ' sel' : ''}`} onClick={() => props.onSelect(e.id)} data-emp={e.id}>
              <Avatar e={e} state={s.av} />
              <span className="txt">
                <span className="name">{e.名字}</span>
                <Preview s={s} />
              </span>
              {props.unseen?.includes(e.id) && <i className={`dot${s.bad ? ' bad' : ''}`} aria-label="有没看的" />}
            </button>
          )
        })}
      </div>
      <div className="side-foot">
        <span className="foot-left">
          {!chief && props.onAddChief && (
            <button type="button" className="textbtn" onClick={props.onAddChief} disabled={props.addingChief} title="把总管叫回来">
              + 总管
            </button>
          )}
          {props.onSettings && (
            <button type="button" className="textbtn" onClick={props.onSettings}>
              设置
            </button>
          )}
        </span>
        <span>Crewdeck</span>
      </div>
    </nav>
  )
}
