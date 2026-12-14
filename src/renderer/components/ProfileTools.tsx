import type { BrainId } from '../../shared/types'
import { useCatalog } from '../useCatalog'

export function ProfileTools({ owner, brain, onAsk }: { owner: string; brain?: BrainId; onAsk: () => void }) {
  const { catalog, failed } = useCatalog()
  return (
    <section aria-label="技能与插件">
      <h4>技能与插件<button onClick={() => void window.crewdeck.openSettings('skills')}>去设置查看 ›</button></h4>
      <div className="box">
        {failed ? <div className="line bad-text">清单读不出</div> : !catalog ? <div className="line">正在查…</div> :
          (['技能', '插件'] as const).map(kind => {
            const present = catalog.items.filter(item => item.kind === kind && item.users.some(user => user.id === owner))
            const absent = catalog.absent.filter(item => item.kind === kind && item.employee === owner)
            return (
              <div className="line tool-line" key={kind}>
                <span className="muted">{kind}</span>
                <div className="profile-tools">
                  {present.map(item => {
                    const state = brain && item.states[brain]
                    const ok = state === '装好了'
                    const label = brain && state === '没装全' ? '只装了 ' + item.installed[brain]?.join('、') : '当前大脑没装'
                    return <span className={ok ? 'chip' : 'chip off'} key={item.id} title={state}>
                      {item.name}{!ok && <small>{label}</small>}
                    </span>
                  })}
                  {absent.map(item => <span className="chip off" key={item.name}>{item.name}<small>本机没有</small></span>)}
                  {!present.length && !absent.length && '—'}
                </div>
              </div>
            )
          })}
      </div>
      <button className="ask-chief" onClick={onAsk}>想加减？跟总管说 ›</button>
    </section>
  )
}
