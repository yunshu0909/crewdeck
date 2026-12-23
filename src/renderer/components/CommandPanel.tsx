import { useEffect, useRef, useState } from 'react'
import type { CommandAction, TrayTask } from '../../shared/types'
import { commandResult } from '../../shared/command'

type Action = (action: CommandAction) => Promise<void>

export function CommandMeta({ task, time, compact }: { task: TrayTask; time: string; compact?: boolean }) {
  const result = commandResult(task.状态, task.命令!, time)
  if (!result) return <span>{time}</span>
  const showTime = task.状态 === '在跑' || task.状态 === '跑完' || task.状态 === '没过'
  return <><span className={task.状态 === '没跑起来' ? 'command-reason' : undefined}>{result}</span>{showTime && <span className={compact ? 't-time' : undefined}> · {time}</span>}</>
}

function CommandActions({ task, act, pending }: { task: TrayTask; act: Action; pending: boolean }) {
  const [confirm, setConfirm] = useState(false)
  const keep = useRef<HTMLButtonElement>(null)
  const stop = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!confirm) return
    keep.current?.focus()
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || keep.current?.closest('[inert]')) return // 被盖住时不抢上面的 Esc
      e.preventDefault()
      e.stopPropagation()
      cancel()
    }
    function cancel() {
      setConfirm(false)
      requestAnimationFrame(() => stop.current?.focus())
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [confirm])
  if (task.状态 === '停掉' || task.状态 === '被打断') {
    return <div className="command-actions"><button disabled={pending} onClick={() => void act('重跑')}>从头重跑</button></div>
  }
  if (task.状态 !== '在跑') return null
  if (!confirm) return <div className="command-actions">
    <button className="danger" ref={stop} onClick={() => setConfirm(true)}>停掉这次</button>
  </div>
  const info = task.命令!
  return <div className="command-confirm">
    停掉后要从头再跑，已跑的{info.总数 ? ` ${info.已过} / ${info.总数} 项` : '部分'}不算。
    <div className="command-actions">
      <button className="danger" disabled={pending} onClick={() => void act('停掉')}>停掉</button>
      <button ref={keep} disabled={pending} onClick={() => setConfirm(false)}>接着跑</button>
    </div>
  </div>
}

export function CommandPanel({ task, name, time, onAction, onClose, children }: {
  task: TrayTask
  name: string
  time: string
  onAction: Action
  onClose: () => void
  children: React.ReactNode
}) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const act: Action = async action => {
    if (pending) return
    setPending(true)
    setError('')
    try { await onAction(action) }
    catch (e) { setError((e as Error).message) }
    finally { setPending(false) }
  }
  const info = task.命令!
  const running = task.状态 === '在跑'
  const percent = info.总数 ? Math.min(100, Math.round(100 * info.已过 / info.总数)) : 0
  const more = info.没过 - info.失败项.length
  return (
    <aside className="progress-panel command-panel" aria-label="进度记录">
      <div className="progress-head">
        <div>
          <h2>{info.种类} · {task.标题}</h2>
          <div className="command-meta"><span>{name}交的</span> · <CommandMeta task={task} time={time} /></div>
          {running && !!info.总数 && <div className="command-meter" role="progressbar" aria-label="已过" aria-valuenow={percent}>
            <i style={{ width: percent + '%' }} />
          </div>}
          <CommandActions key={task.状态} task={task} act={act} pending={pending} />
          {error && <div role="alert">{error}</div>}
        </div>
        <button type="button" className="round" onClick={onClose} aria-label="关闭进度记录">✕</button>
      </div>
      <div className="tl-box">
        {running && !info.总数 && <>
          <p>最后一行输出</p><div className="command-output">{info.最后一行 ?? '—'}</div>
        </>}
        {task.状态 === '没过' && info.没过 > 0 && <>
          <p>没过的 {info.没过} 项</p>
          <div className="command-output bad">{[...info.失败项, ...(more > 0 ? [`还有 ${more} 项见日志`] : [])].join('\n')}</div>
        </>}
        {task.状态 === '没跑起来' && <>
          <p>为什么</p><div className="command-output bad">{info.详情 ?? info.原因}</div>
        </>}
        <p>记录</p>
        <div>{children}</div>
        {!running && <>
          <p className="command-log">完整输出</p>
          <button disabled={pending} onClick={() => void act('日志')}>在访达中打开日志</button>
        </>}
      </div>
    </aside>
  )
}
