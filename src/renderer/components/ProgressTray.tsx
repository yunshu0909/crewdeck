import { useEffect, useState } from 'react'
import type { TrayStatus, TrayTask } from '../../shared/types'

const LOOK: Record<TrayStatus, { 标签: string; 类: string }> = {
  等你回答: { 标签: '等你回答', 类: 'ask' },
  卡住: { 标签: '卡住', 类: 'bad' },
  被打断: { 标签: '重启打断', 类: 'wait' },
  在做: { 标签: '在做', 类: 'run' },
  排着: { 标签: '排着', 类: 'wait' },
  等员工定: { 标签: '等员工定', 类: 'wait' },
  做完: { 标签: '做完', 类: 'done' }
}

/** 「42 分钟」「1 小时 5 分」；没开工的排着写「—」。 */
function took(start: string | undefined, end: string | undefined, now: number): string {
  if (!start) return '—'
  const from = new Date(start).getTime()
  if (Number.isNaN(from)) return '—'
  const to = end ? new Date(end).getTime() : now
  const s = Math.max(0, Math.round((to - from) / 1000))
  if (s < 60) return `${s} 秒`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} 分钟`
  return `${Math.floor(m / 60)} 小时 ${m % 60} 分`
}

function taskTime(task: TrayTask, now: number): string {
  if (task.状态 !== '卡住') return took(task.开始, task.结束, now)
  if (!task.卡住于) return '—'
  const days = Math.floor((now - Date.parse(task.卡住于)) / (24 * 60 * 60 * 1000))
  return days >= 1 ? `卡了 ${days} 天` : `卡了 ${took(task.卡住于, undefined, now)}`
}

const clock = (iso: string): string => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** 对话页输入框上方「手上的活」：每件一行，点开看进度记录；没有排着/在做/等着的活时整块不出现。 */
export function ProgressTray({ tasks, onOpen }: { tasks: TrayTask[]; onOpen: (href: string) => void }) {
  const [收起, set收起] = useState(false)
  const [展开, set展开] = useState<number>()
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])
  if (!tasks.length) return null
  // 主进程已经按「等你回答、卡住、被打断、在做、等员工定、排着、做完」排好，界面不再另排一套
  const sorted = tasks
  const 数 = (s: TrayStatus) => sorted.filter((t) => t.状态 === s).length
  const 汇总 = [
    数('等你回答') ? <b key="ask" className="ask">{`等你回答 ${数('等你回答')}`}</b> : null,
    数('卡住') ? <b key="bad" className="bad">{`卡住 ${数('卡住')}`}</b> : null,
    数('被打断') ? <span key="cut" className="wait">{`重启打断 ${数('被打断')}`}</span> : null,
    数('在做') ? <span key="run">{`在做 ${数('在做')}`}</span> : null,
    数('排着') ? <span key="wait">{`排着 ${数('排着')}`}</span> : null,
    数('等员工定') ? <span key="employee">{`等员工定 ${数('等员工定')}`}</span> : null
  ].filter(Boolean)
  return (
    <section className={`tray${收起 ? ' collapsed' : ''}`} aria-label="手上的活">
      <div className="tray-head">
        <div className="tray-head-left">
          <span className="tray-title">{`手上的活（${sorted.length} 件）`}</span>
          {!!汇总.length && <span className="tray-stat">{汇总.map((bit, i) => <span key={i}>{i > 0 ? ' · ' : ''}{bit}</span>)}</span>}
        </div>
        <button type="button" className="tray-toggle" onClick={() => set收起((v) => !v)} aria-expanded={!收起}>
          {收起 ? '展开 ▴' : '收起 ▾'}
        </button>
      </div>
      {!收起 && (
        <div className="tray-body">
          {sorted.map((task) => {
            const look = LOOK[task.状态]
            const open = 展开 === task.编号
            return (
              <div key={task.编号} className={`t-row${task.状态 === '卡住' ? ' is-bad' : task.状态 === '等你回答' ? ' is-ask' : ''}${open ? ' open' : ''}`}>
                <div
                  className="t-head"
                  role="button"
                  tabIndex={0}
                  aria-expanded={open}
                  aria-label={`${task.标题}，${look.标签}，${open ? '收起' : '展开'}进度记录`}
                  onClick={() => set展开(open ? undefined : task.编号)}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return
                    if (e.key !== 'Enter' && e.key !== ' ') return
                    e.preventDefault()
                    set展开(open ? undefined : task.编号)
                  }}
                >
                  <span className={`st-tag ${look.类}`}>{look.标签}</span>
                  <span className="t-name" title={task.标题}>{task.标题}</span>
                  <span className="t-prog" title={task.进度}>{task.进度}</span>
                  <span className="t-meta">
                    <span className="t-helper">{task.大脑}</span>
                    <span>{taskTime(task, now)}</span>
                  </span>
                  <span className="t-side">
                    {task.验收页 && (
                      <button
                        type="button"
                        className="t-verify"
                        title={task.验收页}
                        onClick={(e) => {
                          e.stopPropagation()
                          onOpen(task.验收页!)
                        }}
                      >
                        验收页 ↗
                      </button>
                    )}
                  </span>
                  <span className="t-chev" aria-hidden="true">›</span>
                </div>
                {open && (
                  <div className="t-logs">
                    <div className="tl-box">
                      {task.记录.length ? task.记录.map((r, i) => (
                        <div className="tl-item" key={`${r.时间}-${i}`}>
                          <span className="tl-time">{clock(r.时间)}</span>
                          <span>{r.一句}</span>
                        </div>
                      )) : <div className="tl-item"><span className="tl-time">—</span><span>还没有进度记录</span></div>}
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
