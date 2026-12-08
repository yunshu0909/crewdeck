import { useState } from 'react'
import { BRAIN_IDS, BRAIN_NAMES, type DraftSummary } from '../../shared/types'

// 总管起草的员工：看它叫什么、管什么、用哪个大脑、在哪干活、说明全文和入职前查出的问题；点「入职」才进名册。

export function DraftView({ d, changed, waiting, deskBusy, onReload, onHire }: { d: DraftSummary; changed: boolean; waiting: boolean; deskBusy?: boolean; onReload: () => void; onHire: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string>()
  return (
    <section className="draft peek" role="region" aria-label="起草的员工">
      <h3>{d.名字}</h3>
      <div className="ti">{d.头衔}</div>
      <div className="draft-body">
        <p className="muted">总管起草的员工，还没入职。看一遍，没问题点「入职」：入职后它就是正式员工，你看的这一版就算认下了。想改哪里，关上这页跟总管说。</p>
        {waiting && (
          <div className="banner wait">
            <span>总管这一轮还在干（或在等你确认）。等它停手、这一版重读好，再入职。</span>
          </div>
        )}
        {changed && (
          <div className="banner wait">
            <span>你看着的时候，总管又改了它。先看新的再入职。</span>
            <button type="button" className="btn" onClick={onReload}>
              看新的
            </button>
          </div>
        )}
        {deskBusy && (
          <div className="banner wait">
            <span>总管桌面上还有后台活在补草稿，等它写完、这一版重读好再入职。</span>
          </div>
        )}
        <div className="kv">
          <span>名字</span>
          <span>{d.名字}</span>
          <span>头衔</span>
          <span>{d.头衔 || '—'}</span>
          <span>主脑</span>
          <span>{d.主脑 ? BRAIN_NAMES[d.主脑] : '—'}</span>
          <span>可选大脑</span>
          <span>{BRAIN_IDS.map((b) => `${BRAIN_NAMES[b]}${b === d.主脑 ? '（主脑）' : ''}`).join('、')}</span>
          <span>工作目录</span>
          <span className="path">{d.工作目录 ?? '—'}</span>
          <span>方法</span>
          <span>{d.方法.length ? d.方法.map((m) => m.replace(/^方法\//, '')).join('、') : '—'}</span>
        </div>
        <h3>它是谁</h3>
        <div className="whoami">{d.我是谁 || '（没有我是谁.md）'}</div>
        {d.设置原文 && (
          <>
            <h3>设置原文（入职时一起认下）</h3>
            <pre className="cfg">{d.设置原文}</pre>
          </>
        )}
        <h3>入职前查过</h3>
        {d.问题.length ? (
          <ul className="problems">
            {d.问题.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        ) : (
          <div className="muted">没查出问题。</div>
        )}
        <div className="actions">
          <button
            type="button"
            className="btn primary"
            disabled={busy || changed || waiting || deskBusy || d.问题.length > 0}
            onClick={() => {
              setBusy(true)
              setErr(undefined)
              onHire().then(
                () => setBusy(false),
                (e) => {
                  setBusy(false)
                  setErr(String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
                }
              )
            }}
          >
            入职
          </button>
        </div>
        {err && <div className="bad-text">{err}</div>}
      </div>
    </section>
  )
}
