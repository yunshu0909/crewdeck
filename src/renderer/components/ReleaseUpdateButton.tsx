import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { 时刻文案, 到北京明天 } from '../../shared/quota'
import type { ReleaseUpdateStatus } from '../../shared/types'

const api = window.crewdeck
const failed = '新版没装上，旧版照常用'
const tooltip = '下次退出时自动换上；点一下现在重启更新'
const readyText = (version: string) => `新版 ${version} 已下好`

function useReleaseStatus() {
  const [status, setStatus] = useState<ReleaseUpdateStatus>()
  useEffect(() => {
    let useInitial = true
    const off = api.onReleaseStatus((next) => {
      useInitial = false
      setStatus(next)
    })
    void api.latestRelease().then((initial) => {
      if (useInitial) setStatus(initial)
    }, () => undefined)
    return () => {
      useInitial = false
      off()
    }
  }, [])
  return status
}

const restart = (count = 0) => { void api.restartForUpdate(count).catch(() => undefined) }
const download = () => { void api.openLatestRelease().catch(() => undefined) }
const check = () => { void api.checkRelease().catch(() => undefined) }
const readNotes = () => { void api.openLatestRelease(true).catch(() => undefined) }
const downloadNote = '新版在后台自动下载，下次退出 Crewdeck 时自动换上。'
const proxyNote = '旧版照常用，稍后会自动再查；如果平时要开代理才能上 GitHub，请先打开系统代理。'

export function SidebarReleaseUpdate() {
  const status = useReleaseStatus()
  const [confirming, setConfirming] = useState(false)
  const strip = useRef<HTMLDivElement>(null)
  const update = useRef<HTMLButtonElement>(null)
  const stay = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const tooltipId = useId()
  const statusId = useId()
  const count = status?.phase === 'ready' ? status.count : 0
  const showConfirmation = confirming && count > 0

  useEffect(() => api.onUpdateRestartConfirmation(() => setConfirming(true)), [])
  useEffect(() => {
    if (!count) setConfirming(false)
  }, [count])
  useEffect(() => {
    if (!showConfirmation) return
    stay.current?.focus()

    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !strip.current?.contains(event.target)) setConfirming(false)
    }
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      setConfirming(false)
      update.current?.focus()
    }
    window.addEventListener('pointerdown', outside)
    window.addEventListener('keydown', dismiss, true)
    return () => {
      window.removeEventListener('pointerdown', outside)
      window.removeEventListener('keydown', dismiss, true)
    }
  }, [showConfirmation])

  // 「暂不支持这台 Mac」侧栏照原样出灰条（#115 不改侧栏）
  if (status?.phase !== 'ready' && status?.phase !== 'manual' && status?.phase !== 'unsupported') return null
  const isReady = status.phase === 'ready'
  return (
    <div className="release-strip" ref={strip}>
      <button type="button" className={`release-strip-button${isReady ? '' : ' failed'}`}
        ref={update} aria-label={isReady ? '重启更新' : '去下载'}
        aria-describedby={isReady ? `${statusId} ${tooltipId}` : statusId}
        aria-haspopup={isReady ? 'dialog' : undefined} aria-expanded={isReady ? showConfirmation : undefined}
        onClick={isReady ? () => restart() : download}>
        <span className="release-dot" aria-hidden="true" />
        <span className="release-label" id={statusId}>{isReady ? readyText(status.version) : failed}</span>
        <span className="release-action">{isReady ? '重启更新' : '去下载'}</span>
      </button>
      {isReady && (
        <span id={tooltipId} role="tooltip" className="release-tooltip" hidden={showConfirmation}>{tooltip}</span>
      )}
      {showConfirmation && (
        <div className="pop release-confirm" role="dialog" aria-labelledby={titleId}>
          <h3 id={titleId}>现在重启会打断 {count} 件活</h3>
          <p>不重启也行，下次退出 Crewdeck 时自动换上。</p>
          <div className="release-confirm-actions">
            <button type="button" className="btn" onClick={() => restart(count)}>打断并重启</button>
            <button type="button" className="btn pri" ref={stay} onClick={() => {
              setConfirming(false)
              update.current?.focus()
            }}>先不重启</button>
          </div>
        </div>
      )}
    </div>
  )
}

/** 关于页「版本」那一行右边的状态和下面一行小字（定稿 specs/更新检查/定稿/）。打开关于就查一次。
 *  停在关于页跨过北京时间零点时重画一次，让「几点查过」补上日期（只重画，不发请求）。 */
export function useAboutReleaseUpdate(visit = 0) {
  const status = useReleaseStatus()
  const [today, setToday] = useState(Date.now)
  useEffect(check, [visit])
  useEffect(() => {
    const timer = setTimeout(() => setToday(Date.now()), 到北京明天(today) + 1000)
    return () => clearTimeout(timer)
  }, [today])
  const state = (text: string, button?: ReactNode) => <span className="about-release-state">{text}{button}</span>
  const action = (label: string, onClick: () => void) =>
    <button type="button" className="about-release-action" onClick={onClick}>{label}</button>
  const when = (at: number) => 时刻文案(at, Date.now())
  switch (status?.phase) {
    case 'ready':
      return { action: action(`${readyText(status.version)} · 重启更新`, () => restart()), note: downloadNote }
    case 'manual':
      return { action: state(failed, action('去下载', download)) }
    case 'downloading':
      return { action: state(`新版 ${status.version} 正在下载…`), note: downloadNote }
    case 'retrying':
      return { action: state(`新版 ${status.version} 下载中断，稍后自动重试`, action('去下载', download)) }
    case 'unsupported':
      return { action: state(`新版 ${status.version} 暂不支持这台 Mac`, action('查看说明', readNotes)) }
    case 'checking':
      return { action: state('正在检查…') }
    case 'latest':
      return { action: state(`已是最新 · ${when(status.at)} 查过`, action('检查更新', check)) }
    case 'offline':
      return { action: state(`没连上 GitHub · ${when(status.at)}`, action('重试', check)), note: proxyNote }
    case 'limited':
      return { action: state(`查询太频繁，稍后再试 · ${when(status.at)}`) }
    default:
      return { action: null }
  }
}
