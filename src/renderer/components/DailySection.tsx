import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { DailyProfile } from '../../shared/types'
import { Markdown } from './Markdown'
import '../styles/daily.css'

export function DailySection({ owner, writing, target }: { owner: string; writing?: boolean; target?: { page: string } }) {
  const section = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (target) section.current?.scrollIntoView({ block: 'center' })
  }, [target])
  const [view, setView] = useState<DailyProfile>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [full, setFull] = useState<string>()
  const dialog = useRef<HTMLDialogElement>(null)
  const seq = useRef(0)
  const all = useRef(false)

  async function load(enabled?: boolean) {
    const request = ++seq.current
    setBusy(true)
    setError('')
    try {
      const result = await window.crewdeck.daily(owner, enabled, all.current)
      if (seq.current === request) {
        if (!result.开着) all.current = false
        setView(result)
      }
    } catch {
      if (seq.current === request) setError(enabled === undefined ? '每日总结读不出来。' : '开关没存上，请重试。')
    } finally {
      if (seq.current === request) setBusy(false)
    }
  }

  useEffect(() => {
    void load()
    return () => { seq.current++ }
  }, [owner, writing])

  useLayoutEffect(() => {
    if (full !== undefined) dialog.current?.showModal()
  }, [full])

  async function show(day: string) {
    setError('')
    try {
      setFull(await window.crewdeck.dailyReport(owner, day))
    } catch { setError('这份日报读不出来。') }
  }

  const remaining = view ? view.总数 - view.日报.length : 0
  return <section ref={section} className="daily" aria-label="每日总结">
    <h4>每日总结</h4>
    <div className="box">
      {view && <div className="line">
        <span className="grow">每日总结<small>{view.开着
          ? '每天凌晨 3 点写前一天的日报；那天没干活不写'
          : '关着。打开后每天凌晨 3 点写前一天的日报'}</small></span>
        <button type="button" className={view.开着 ? 'sw on' : 'sw'} role="switch" aria-label="每日总结"
          aria-checked={view.开着} disabled={busy} onClick={() => void load(!view.开着)} />
      </div>}
      {(error || view?.读失败) && <div className="line" role="alert">
        <span className="grow bad-text">{error || '日报读不出来，请检查员工文件夹。'}</span>
        <button disabled={busy} onClick={() => void load()}>刷新</button>
      </div>}
      {view?.开着 && !view.读失败 && !view.总数 && <div className="line">
        <span className="grow muted">还没有日报，明天凌晨 3 点写第一份</span>
      </div>}
      {view?.日报.map(({ 日期, 标题 }) => <button className="line day" key={日期}
        title={日期 + ' ' + 标题} onClick={() => void show(日期)}>
        <time dateTime={日期}>{日期.slice(5)}</time><span>{标题}</span>
      </button>)}
      {remaining > 0 && <button className="line more" disabled={busy}
        onClick={() => { all.current = true; void load() }}>更早的 {remaining} 份 ▾</button>}
    </div>
    {full !== undefined && <dialog className="page-doc" ref={dialog} onClose={() => setFull(undefined)} aria-label="日报全文" onKeyDown={e => e.stopPropagation()}
      onClick={e => { if (e.target === dialog.current && !dialog.current?.matches(':hover')) dialog.current?.close() }}>
      <button className="back" onClick={() => dialog.current?.close()}>‹ 收起</button>
      <Markdown text={full} />
    </dialog>}
  </section>
}
