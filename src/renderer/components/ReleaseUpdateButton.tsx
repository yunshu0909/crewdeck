import { useEffect, useId, useRef, useState } from 'react'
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

  if (status?.phase !== 'ready' && status?.phase !== 'manual') return null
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

export function useAboutReleaseUpdate() {
  const status = useReleaseStatus()
  const isReady = status?.phase === 'ready'
  const action = isReady
    ? <button type="button" className="about-release-action" onClick={() => restart()}>{readyText(status.version)} · 重启更新</button>
    : status?.phase === 'manual'
      ? <span className="about-release-failure">{failed}<button type="button" className="about-release-action" onClick={download}>去下载</button></span>
      : null
  return { action, isReady }
}
