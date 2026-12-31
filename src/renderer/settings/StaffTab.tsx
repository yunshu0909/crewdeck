import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { 名册项 } from '../../shared/usage'
import { 时刻 } from '../../shared/usage'
import { 上次文案, 备注, 挪月, 最早, 月份, 月标题, 柱高, 看这个月, 细账, 轴, type 员工情况, type 员工月, type 员工行 } from '../../shared/staff'
import { Avatar } from '../components/Avatar'
import '../styles/staff.css'

// 「员工」页（#165，定稿 specs/员工使用情况/定稿/）：这个月你找过谁、多久没找谁。只看，不改任何东西。
// 打开、切回设置窗口各数一次，开着每 60 秒数一次；重数时旧数字留着。关掉、切走就停。

const api = window.crewdeck
const 北京今天 = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date())
type 看法 = '按找' | '按部门'

export function StaffTab() {
  const [data, setData] = useState<员工情况>()
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [slow, setSlow] = useState<名册项[]>()
  // 不写就是跟着这个月走，跨月自动换到新的一个月
  const [picked, setPicked] = useState<string>()
  const [by, setBy] = useState<看法>('按找')
  const [open, setOpen] = useState<string>()
  const [gone, setGone] = useState<string>()
  const seq = useRef(0)
  const wait = useRef<number>(undefined)

  const pull = useCallback(async () => {
    const id = ++seq.current
    setBusy(true)
    try {
      const next = await api.usageStaff()
      if (id !== seq.current) return
      window.clearTimeout(wait.current)
      setData(next)
      setFailed(false)
      setSlow(undefined)
    } catch {
      // 数到一半断了：有旧数字就留着，下一分钟再数
      if (id === seq.current) setFailed(true)
    } finally {
      if (id === seq.current) setBusy(false)
    }
  }, [])

  useEffect(() => {
    let alive = true
    void pull()
    wait.current = window.setTimeout(() => {
      void api.usageRoster().then((r) => { if (alive) setSlow(r.名单) }, () => undefined)
    }, 1000)
    const every = setInterval(() => void pull(), 60_000)
    const again = () => void pull()
    window.addEventListener('focus', again)
    return () => {
      alive = false
      seq.current++
      window.clearTimeout(wait.current)
      clearInterval(every)
      window.removeEventListener('focus', again)
      void api.usageStaffLeave().catch(() => undefined)
    }
  }, [pull])

  const now = data ? 月份(data.今天) : 月份(北京今天())
  const first = data && !data.读不出 ? 月份(最早(data)) : now
  // 最早那个月可能因为删了人往后挪，选中的跟着留在范围里
  const month = !picked || picked >= now ? now : picked < first ? first : picked
  const view = useMemo(() => (data && !data.读不出 ? 看这个月(data, month) : undefined), [data, month])

  // 「它刚被删掉了」留 4 秒看清，再把名单换成新的
  useEffect(() => {
    if (!gone) return
    const t = setTimeout(() => { setGone(undefined); void pull() }, 4000)
    return () => clearTimeout(t)
  }, [gone, pull])

  const find = (r: 员工行) => {
    void api.usageStaffGo(r.账.id, r.账.身份).then((there) => { if (!there) setGone(r.账.身份) }, () => undefined)
  }
  const retry = <button type="button" className={data?.读不出 || !data ? 'btn' : ''} disabled={busy} onClick={() => void pull()}>{busy ? '正在读…' : '再读一次'}</button>

  const broken = data?.读不出 || (failed && !data)
  const seg = (
    <div className="seg">
      {(['按找', '按部门'] as const).map((k) => (
        <button type="button" key={k} className={by === k ? 'on' : ''} aria-pressed={by === k} disabled={!view} onClick={() => setBy(k)}>
          {k === '按找' ? '按上次找它' : '按部门'}
        </button>
      ))}
    </div>
  )

  return (
    <>
      <div className="sw-head">
        <h2>员工</h2>
        {!broken && (
          <>
            <span className="sum">{data && view?.当月 ? `${时刻(data.更新时间)} 更新` : ''}</span>
            <span className="staff-mo">
              <button type="button" aria-label="上个月" disabled={!view || month <= first} onClick={() => setPicked(挪月(month, -1))}>‹</button>
              <b aria-live="polite">{月标题(month)}</b>
              <button type="button" aria-label="下个月" disabled={!view || month >= now} onClick={() => setPicked(挪月(month, 1))}>›</button>
            </span>
          </>
        )}
      </div>
      <div className="staff-body">
        {broken ? (
          <div className="staff-void">
            <b>没读到员工的记录</b>
            <p>{data?.读不出 === '记录' ? '名单读到了，可每位的对话记录都打不开或不完整。再读一次试试。' : data?.读不出 ? '「文稿」里的 Crewdeck/员工 文件夹打不开。看看它还在不在，有没有允许 Crewdeck 读「文稿」。' : '数到一半断了，再读一次试试。'}</p>
            {retry}
          </div>
        ) : data && view ? (
          <>
            <div className="staff-sum">
              <b>{view.标题}</b>
              <span>{view.说明}</span>
            </div>
            <div className="staff-lead">
              <span className="k"><i />你找过它的那天，越高说得越多{view.当月 ? '，深色是这 7 天' : ''}</span>
              {seg}
            </div>
            <div className="staff-box">
              {by === '按部门' && data.部门没读到 ? (
                <div className="er whole"><span>部门的记录没读到，分不出谁在哪个部门</span><span className="miss">{retry}</span></div>
              ) : view[by].map((g) => (
                <div key={g.键} role="group" aria-label={g.名}>
                  <div className="gh"><b>{g.名}</b><span>{g.右}</span></div>
                  {g.行.map((r) => r.段 === 4 ? (
                    <div className="er" key={r.账.身份}>
                      <Avatar e={r.账} size="sm" />
                      <span className="nm"><b title={r.账.名字}>{r.账.名字}</b></span>
                      <span className="miss">没读到{retry}</span>
                    </div>
                  ) : (
                    <Row key={r.账.身份} r={r} month={month} data={data} view={view} open={open === r.账.身份} gone={gone === r.账.身份}
                      onOpen={() => setOpen((o) => (o === r.账.身份 ? undefined : r.账.身份))} onFind={() => find(r)} />
                  ))}
                </div>
              ))}
            </div>
          </>
        ) : slow ? (
          <>
            <div className="staff-sum">
              <b>共 {slow.length} 位员工</b>
              <span>正在数这个月的记录…</span>
            </div>
            <div className="staff-lead"><span className="k" />{seg}</div>
            <div className="staff-box">
              {slow.map((e) => (
                <div className="er" key={e.身份}>
                  <Avatar e={e} size="sm" />
                  <span className="nm"><b>{e.名字 ?? ''}</b></span>
                  <span className="sk" /><span className="sk" /><span className="sk" />
                </div>
              ))}
            </div>
          </>
        ) : null}
      </div>
    </>
  )
}

function Bars({ r, big }: { r: 员工行; big?: boolean }) {
  const h = big ? 60 : 20
  return (
    <span className={big ? 'big' : 'st'} role="img" aria-label={`这个月找过 ${r.天数} 天`}>
      {r.格.map((d) => (
        <i key={d.日期} className={d.句 ? (d.近 ? 'y w' : 'y') : d.空 ? 'x' : ''}
          {...(d.句 ? { style: { height: Math.round(h * 柱高(d.句)) } } : {})}
          {...(big && d.句 ? { title: `${Number(d.日期.slice(5, 7))}-${Number(d.日期.slice(8))} · ${d.句} 句` } : {})} />
      ))}
    </span>
  )
}

/** 名字后面的小字：挤得只剩一小截时不画，免得剩两个字看不懂。 */
function Note({ text }: { text: string }) {
  const ref = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const fit = () => {
      const el = ref.current
      if (!el) return
      el.hidden = false
      el.hidden = el.scrollWidth > el.clientWidth && el.clientWidth < el.scrollWidth * 0.6
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  })
  return <small ref={ref} title={text}>{text}</small>
}

function Row(p: { r: 员工行; month: string; data: 员工情况; view: 员工月; open: boolean; gone: boolean; onOpen: () => void; onFind: () => void }) {
  const { r, month, data } = p
  const note = 备注(r.账, month, data.今天)
  const last = r.格.length - 1
  return (
    <>
      <button type="button" className={`er${p.open ? ' open' : ''}`} aria-expanded={p.open} onClick={p.onOpen}>
        <Avatar e={r.账} size="sm" />
        <span className="nm">
          <b title={r.账.名字}>{r.账.名字}</b>
          {note && <Note text={note} />}
        </span>
        <Bars r={r} />
        <span className={r.天数 ? 'd' : 'd z'}>{r.天数} 天</span>
        <span className="l">{上次文案(r, data.今天)}</span>
      </button>
      {p.open && (
        <div className="det">
          <Bars r={r} big />
          <div className="ax">
            {轴(month, data.今天).map((t) => (
              <span key={t.第} style={{ left: `${((t.第 + 0.5) / r.格.length) * 100}%`, transform: `translateX(${t.第 < 2 ? '-30%' : t.第 > last - 2 ? '-70%' : '-50%'})` }}>{t.字}</span>
            ))}
          </div>
          <div className="facts">
            <div className="fs">
              {细账(r, month, p.view, data.起算日, data.缺量).map(([n, what]) => <span key={what}><b>{n}</b>{what}</span>)}
            </div>
            {p.gone ? <span className="gone">它刚被删掉了</span> : <button type="button" className="btn go" onClick={p.onFind}>去找它</button>}
          </div>
        </div>
      )}
    </>
  )
}
