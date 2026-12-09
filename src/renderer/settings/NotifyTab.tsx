import { useEffect, useRef, useState } from 'react'
import type { NotifyPermission, NotifySettings } from '../../shared/types'

const api = window.crewdeck

const CARDS = [
  { key: '问了你', title: '要你回的事', description: '员工问你、要你拍板，以及员工自己处理不了来找你的卡住。', foot: '响一声 · 算数字' },
  { key: '做完了', title: '做完与例行汇报', description: '员工向你汇报做完结果，或例行任务跑完给你结果时弹出。', foot: '静音 · 做完未看算数字' },
  { key: '程序坞', title: '程序坞数字', description: '等你定的，加上做完了你还没看的', foot: '不用系统权限' }
] as const

const PERMISSION = {
  allowed: {
    title: '系统已允许 Crewdeck 发通知',
    detail: 'macOS 通知权限已开启，下面的卡片开关会立即生效',
    label: '发一条试试', action: 'test'
  },
  denied: {
    title: '系统没允许 Crewdeck 发通知，现在收不到',
    detail: '点右侧打开系统设置 → 找到 Crewdeck → 打开「允许通知」',
    label: '去系统设置打开', action: 'settings'
  },
  unknown: {
    title: '还没向系统申请发通知',
    detail: '第一次有事叫你时，macOS 会询问。也可以现在点「允许通知」。',
    label: '允许通知', action: 'request'
  },
  unavailable: {
    title: '当前安装包不支持系统通知和程序坞数字',
    detail: '应用内未读提醒照常。从源码打包时，装好 Xcode 命令行工具并准备 Node 头文件后重新打包。',
    label: undefined, action: undefined
  }
} as const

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

const errorText = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

export function NotifyTab() {
  const [value, setValue] = useState<NotifySettings>()
  const [permission, setPermission] = useState<NotifyPermission>()
  const [settingsError, setSettingsError] = useState<string>()
  const [permissionError, setPermissionError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const want = useRef<NotifySettings | undefined>(undefined)

  useEffect(() => {
    void api.settings().then((saved) => {
      want.current = saved
      setValue(saved)
    }, (e) => setSettingsError(errorText(e)))
  }, [])

  useEffect(() => {
    let live = true
    let revision = 0
    const refresh = () => {
      const current = ++revision
      void api.notificationPermission().then(
        (status) => {
          if (live && revision === current) setPermission(status)
        },
        (e) => {
          if (live && revision === current) setPermissionError(errorText(e))
        }
      )
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      live = false
      window.removeEventListener('focus', refresh)
    }
  }, [])

  const change = async (k: keyof NotifySettings) => {
    const current = want.current
    if (!current) return
    const next = { ...current, [k]: !current[k] }
    want.current = next
    setValue(next)
    setSettingsError(undefined)
    try {
      await api.setSettings(next)
    } catch (e) {
      const saved = await api.settings().catch(() => current)
      if (want.current === next) {
        want.current = saved
        setValue(saved)
        setSettingsError(errorText(e))
      }
    }
  }

  const status = permission && PERMISSION[permission]
  const action = status && status.action
  const unavailable = permission === 'unavailable'
  return (
    <>
      <div className="sw-head"><h2>通知</h2></div>
      <div className="sw-body notify-body">
        {permission && status && (
          <div className={`notify-permission ${permission}`}>
            <span className="notify-status-icon"><StatusIcon status={permission} /></span>
            <div>
              <strong>{status.title}</strong>
              <span>{status.detail}</span>
            </div>
            {action && <button className={`btn${permission === 'unknown' ? ' primary' : ''}`} disabled={busy} onClick={async () => {
              setBusy(true)
              setPermissionError(undefined)
              try {
                setPermission(await api.notificationAction(action))
              } catch (error) {
                setPermissionError(errorText(error))
              } finally {
                setBusy(false)
              }
            }}>{status.label}</button>}
          </div>
        )}
        {permissionError && <div className="bad-text" role="status">{permissionError}</div>}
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
                      className={`sw${enabled ? ' on' : ''}`} disabled={!value || unavailable} onClick={() => void change(key)} />
                  </div>
                  <Preview kind={key} />
                  <p>{description}</p>
                  <div className="notify-card-foot">
                    <span className={`notify-chip${key === '问了你' ? ' accent' : ''}`}>{foot}</span>
                    {(unavailable || value) && <span>{unavailable ? '不可用' : enabled ? '已开启' : '已关闭'}</span>}
                  </div>
                </section>
              )
            })}
          </div>
        </section>
        {settingsError && <div className="bad-text" role="status">{settingsError}</div>}
        <div className="notify-quiet">
          <b>默认防打扰</b>
          <span>正在看的那位员工不弹窗 · 同一位员工新通知顶掉旧的 · 点通知直接跳到那条消息</span>
        </div>
      </div>
    </>
  )
}
