import { useState } from 'react'
import { BRAIN_IDS, BRAIN_NAMES } from '../../shared/types'
import { missingModules, type Kind, type ToolItem } from '../../shared/skills'
import { useCatalog } from '../useCatalog'
import '../styles/skills.css'

function missing(item: ToolItem) {
  return BRAIN_IDS.filter(b => !['装好了', '这家没装'].includes(item.states[b]))
}

function Request({ item }: { item: ToolItem }) {
  const [error, setError] = useState('')
  if (!missing(item).length) return null
  return <>
    <button className="tool-request" onClick={() => {
      setError('')
      void window.crewdeck.requestSkill(item.id).catch(e => setError(e.message.split('Error: ').at(-1)))
    }}>跟总管说补齐</button>
    {error && <span role="alert">{error}</span>}
  </>
}

function Detail({ item, back }: { item: ToolItem; back: () => void }) {
  const [selected, setSelected] = useState('')
  const [failed, setFailed] = useState(false)
  const current = item.modules.find(m => m.name === selected) ?? item.modules[0]!
  return <>
    <div className="sw-head tool-head">
      <button onClick={back}>← 返回{item.kind}列表</button>
      <button onClick={() => void window.crewdeck.revealSkill(item.id).catch(() => setFailed(true))}>在访达中打开</button>
    </div>
    <div className="sw-body tool-reader">
      {failed && <span className="bad-text">位置变了，请重新打开技能与插件</span>}
      <h2>{item.name}</h2>
      <div className="muted">{item.description}</div>
      <div className="tool-states">
        {BRAIN_IDS.map(b => (
          <div key={b} className={missing(item).includes(b) ? 'lack' : item.states[b] === '这家没装' ? 'muted' : ''}>
            <b>{BRAIN_NAMES[b]}</b>
            <span>{item.states[b] === '没装全'
              ? `已装 ${item.installed[b]?.join('、')}，缺 ${missingModules(item, b).join('、')}`
              : item.states[b]}</span>
          </div>
        ))}
      </div>
      <Request item={item} />
      <div className="tool-users">说明里点名用它的员工
        {item.users.length ? item.users.map(user => <span key={user.id}>{user.name}</span>) : '　—'}
      </div>
      {item.modules.length > 1 && <div className="tool-tabs">
        {item.modules.map(m => <button key={m.name} aria-pressed={current === m}
          onClick={() => setSelected(m.name)}>{m.name}</button>)}
      </div>}
      <pre key={current.name}>{current.text}</pre>
    </div>
  </>
}

export function SkillsTab() {
  const { catalog, failed } = useCatalog()
  const [kind, setKind] = useState<Kind>('技能')
  const [selected, select] = useState<string>()
  const detail = catalog?.items.find(item => item.id === selected)
  if (detail) return <Detail item={detail} back={() => select(undefined)} />
  const items = catalog?.items.filter(item => item.kind === kind)
  return <>
    <div className="sw-head">
      <h2>技能与插件</h2>
      <span className="sum">技能和插件装在大脑上，同一家的员工都能用</span>
    </div>
    <div className="sw-body tool-body">
      <div className="tool-tabs">
        {(['技能', '插件'] as const).map(k =>
          <button key={k} aria-label={k} aria-pressed={kind === k} onClick={() => setKind(k)}>
            {k} {catalog?.items.filter(i => i.kind === k).length}
          </button>
        )}
      </div>
      {failed ? <div className="bad-text">清单读不出</div> : !items ? '正在查…' : !items.length ? '还没有' :
        <ul className="tool-list" aria-label={kind} key={kind}>
          {items.map(item => {
            const lack = missing(item)
            const partial = lack.filter(b => item.states[b] === '没装全')
            const rest = lack.filter(b => item.states[b] !== '没装全')
            const count = BRAIN_IDS.filter(b => item.states[b] === '装好了').length
            const status = count === 4 ? '四家都装好' : count ? '已装的 ' + count + ' 家都装好' : '四家大脑都没装'
            return (
              <li key={item.id}>
                <button className="tool-summary" onClick={() => select(item.id)}>
                  <b title={item.name}>{item.name}</b>
                  {item.modules.length > 1 && <small>{item.modules.length} 个模块</small>}
                  <span title={item.description}>{item.description}</span>
                </button>
                <div className="tool-status">
                  {!lack.length && <span>{status}</span>}
                  {rest.length > 0 && <span className="bad-text">缺 {rest.map(b => BRAIN_NAMES[b]).join('、')}</span>}
                  {partial.map(b => <span className="bad-text" key={b}>{BRAIN_NAMES[b]} 只装了 {item.installed[b]?.join('、')}</span>)}
                  <Request item={item} />
                </div>
                <span aria-hidden="true">›</span>
              </li>
            )
          })}
        </ul>}
    </div>
  </>
}
