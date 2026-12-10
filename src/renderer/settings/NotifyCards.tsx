import type { NotifyBadgeSetting, NotifyPermission, NotifySettings } from '../../shared/types'
import { dockBadgeHint } from '../../shared/notify-badge'

const CARDS = [
  { key: '问了你', title: '要你回的事', description: '员工问你、要你拍板，以及员工自己处理不了来找你的卡住。', foot: '响一声 · 算数字' },
  { key: '做完了', title: '做完与例行汇报', description: '员工向你汇报做完结果，或例行任务跑完给你结果时弹出。', foot: '静音 · 做完未看算数字' },
  { key: '程序坞', title: '程序坞数字', description: '需要先允许 Crewdeck 通知，才会在程序坞显示数字。数字是等你定的，加上做完了你还没看的', foot: '要通知权限' }
] as const

function AppIcon({ badge }: { badge?: boolean }) {
  return <span className="notify-icon"><i /><i />{badge && <b>2</b>}</span>
}

function Preview({ kind }: { kind: keyof NotifySettings }) {
  if (kind === '程序坞') {
    return <div className="notify-preview" aria-hidden="true"><div className="notify-dock"><span /><AppIcon badge /><span /></div></div>
  }
  const ask = kind === '问了你'
  return (
    <div className="notify-preview" aria-hidden="true">
      <span className={`notify-sound${ask ? ' accent' : ''}`}>{ask && <StatusIcon status="unknown" />}{ask ? '响一声' : '静音'}</span>
      <div className="notify-example">
        <AppIcon />
        <div>
          <strong>研发员工 · {ask ? '等你定' : '做完了'}</strong>
          <span>{ask ? '用量页分身：现在合并吗？' : '0.9.19 已定版并更新到最新'}</span>
        </div>
      </div>
    </div>
  )
}

function StatusIcon({ status }: { status: NotifyPermission }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      {status === 'allowed' && <path d="m3.5 8.5 3 3 6-7" />}
      {(status === 'denied' || status === 'unavailable') && <path d="M8 4v4.5m0 3v.1" />}
      {status === 'unknown' && <path d="M8 2.5a3.5 3.5 0 0 0-3.5 3.6v3L3 11h10l-1.5-1.9v-3A3.5 3.5 0 0 0 8 2.5ZM6.5 13a1.6 1.6 0 0 0 3 0" />}
    </svg>
  )
}

interface Props {
  value?: NotifySettings
  permission?: NotifyPermission
  badgeSetting?: NotifyBadgeSetting
  busy: boolean
  onChange: (key: keyof NotifySettings) => void
  onOpenSettings: () => void
}

/** 「通知」页的三张小卡；程序坞那张在系统「标记应用图标」关着时补一句原因和入口。 */
export function NotifyCards({ value, permission, badgeSetting, busy, onChange, onOpenSettings }: Props) {
  const badgeHint = dockBadgeHint(permission, badgeSetting)
  const unavailable = permission === 'unavailable'
  return (
    <section className="quota-cards" aria-labelledby="notify-when">
      <h3 className="quota-cards-title" id="notify-when">什么时候叫你</h3>
      <div className="quota-cards-grid">
        {CARDS.map(({ key, title, description, foot }) => {
          const enabled = !unavailable && !!value?.[key]
          return (
            <section className={`quota-card notify-card${enabled ? ' enabled' : ''}`} key={key}>
              <div className="notify-card-top">
                <h4>{title}</h4>
                <button type="button" role="switch" aria-checked={enabled} aria-label={title}
                  className={`sw${enabled ? ' on' : ''}`} disabled={!value || unavailable} onClick={() => onChange(key)} />
              </div>
              <Preview kind={key} />
              <p>{description}</p>
              {key === '程序坞' && badgeHint && (
                <div className="notify-card-hint" role="status">
                  <span>{badgeHint}</span>
                  <button type="button" className="btn" disabled={busy} onClick={onOpenSettings}>去系统设置打开</button>
                </div>
              )}
              <div className="notify-card-foot">
                <span className={`notify-chip${key === '问了你' ? ' accent' : ''}`}>{foot}</span>
                {(unavailable || value) && <span>{unavailable ? '不可用' : enabled ? '已开启' : '已关闭'}</span>}
              </div>
            </section>
          )
        })}
      </div>
    </section>
  )
}