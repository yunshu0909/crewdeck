import { useEffect, useRef, useState } from 'react'
import type { ProviderInfo, ProviderList } from '../../shared/types'

// 大脑接入：Claude Code 的第三方模型。Key 只写不读回（这里拿到的只有后四位）；
// 换 Key 后主进程先停掉用这家的进程，再自动重测：测通继续用，测不通停在原模型并写原因。

const api = window.crewdeck

const REASON: Record<string, string> = {
  key: 'Key 无效',
  balance: '余额不足',
  model: '这家没有这个模型',
  net: '连不上',
  other: '没测通'
}
type Modal = { kind: 'key' | 'add'; id: string; name: string } | null

export function ProviderTab({ focus }: { focus?: string }) {
  const target = useRef<HTMLElement>(null)
  const [list, setList] = useState<ProviderList>()
  const [busy, setBusy] = useState<Record<string, boolean>>({})
  const [modal, setModal] = useState<Modal>(null)
  const [input, setInput] = useState('')
  const [err, setErr] = useState('')

  const load = async () => {
    const next = await api.providerList()
    setList(next)
  }
  useEffect(() => {
    void load().catch(() => undefined)
  }, [])
  const loaded = !!list
  useEffect(() => {
    if (loaded && target.current) {
      target.current.focus()
      target.current.scrollIntoView({ block: 'nearest' })
    }
  }, [loaded])
  const retesting = list?.retesting.length ?? 0
  useEffect(() => {
    if (!retesting) return
    const timer = setInterval(() => void load().catch(() => undefined), 900)
    return () => clearInterval(timer)
  }, [retesting])

  const act = async (key: string, fn: () => Promise<ProviderList>) => {
    setBusy((b) => ({ ...b, [key]: true }))
    try {
      setList(await fn())
    } finally {
      setBusy((b) => ({ ...b, [key]: false }))
    }
  }

  const openModal = (kind: 'key' | 'add', p: ProviderInfo) => {
    setModal({ kind, id: p.id, name: p.name })
    setInput('')
    setErr('')
  }
  const close = () => {
    setModal(null)
    setInput('')
    setErr('')
  }
  const submit = async () => {
    if (!modal) return
    const value = input.trim()
    if (!value) {
      setErr(modal.kind === 'key' ? '先填入 Key。' : '先填模型名。')
      return
    }
    try {
      if (modal.kind === 'key') {
        await act('key-' + modal.id, () => api.providerSetKey(modal.id, value))
      } else {
        await act('add-' + modal.id, () => api.providerAddModel(modal.id, value))
      }
      close()
    } catch (e) {
      setErr(String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    }
  }

  return (
    <div className="pv" role="tabpanel" aria-label="第三方模型">
      {retesting > 0 && <div className="pv-retest">正在用新 Key 重测这家的模型…</div>}

      {(list?.providers ?? []).map((p) => {
        const keyBusy = busy['key-' + p.id]
        const icon = p.id.split('-')[0]
        return (
          <section className="pv-card" key={p.id} tabIndex={-1} ref={focus === p.id ? target : undefined}>
            <div className="pv-card-head">
              <span className="access-icon"><img src={new URL(`./icons/${icon}.svg`, import.meta.url).href} alt="" /></span>
              <span className="pv-name">{p.name}</span>
              <span className="pv-kind">{p.id.endsWith('-coding') ? '套餐' : p.type}</span>
              {p.keyTail && <span className="pv-key">···{p.keyTail}</span>}
              <button type="button" className="pv-btn" disabled={keyBusy} onClick={() => openModal('key', p)}>
                {p.keySet ? '更换 Key' : '添加 Key'}
              </button>
            </div>

            {!p.keyReadable ? (
              p.keySet && <p className="pv-empty">Key 读不出，这家先停住。重新填一把。</p>
            ) : (
              <>
                {p.models.length === 0 && <p className="pv-empty">还没添加模型。点下面「+ 添加模型」。</p>}
                {p.models.map((m) => {
                  const r = p.lastResults[m.id]
                  const testing = busy['test-' + p.id + '/' + m.name]
                  const fresh = r?.fresh === true
                  const tail = fresh ? '已测通' : r && !r.ok ? REASON[r.reason ?? 'other'] ?? '没测通' : '待测试'
                  return (
                    <div className="pv-model" key={m.id}>
                      <div className="pv-model-main">
                        <div className="pv-model-name">{m.name}</div>
                        <div className={'pv-model-sub' + (r && !r.ok ? ' bad' : '')}>
                          {r?.ok ? `${new Date(r.at).toLocaleString('zh-CN', { hour12: false })} 测过` : r?.message || tail}
                        </div>
                      </div>
                      <span className={'pv-dot' + (fresh ? ' ok' : r && !r.ok ? ' bad' : '')} />
                      <span className={'pv-state' + (fresh ? ' ok' : r && !r.ok ? ' bad' : '')}>{tail}</span>
                      <select
                        className="pv-effort"
                        aria-label={`${m.name} 的默认思考档位`}
                        value={m.effort ?? ''}
                        onChange={(e) => void act('eff-' + p.id + '/' + m.name, () => api.providerUpdateModel(p.id, m.id, e.target.value || null))}
                      >
                        <option value="">默认档</option>
                        {p.efforts.map((x) => <option key={x} value={x}>{x}</option>)}
                      </select>
                      <button
                        type="button"
                        className="pv-btn"
                        disabled={!!testing}
                        onClick={() => void act('test-' + p.id + '/' + m.name, () => api.providerTest(p.id, m.name))}
                      >
                        {testing ? '测试中…' : r && !r.ok ? '重试' : '测一下'}
                      </button>
                      <button
                        type="button"
                        className="pv-x"
                        title="删掉这个模型（Key 不动）"
                        onClick={() => void act('del-' + p.id + '/' + m.name, () => api.providerRemoveModel(p.id, m.id))}
                      >
                        ×
                      </button>
                    </div>
                  )
                })}
                <button type="button" className="pv-add" disabled={busy['add-' + p.id]} onClick={() => openModal('add', p)}>+ 添加模型</button>
              </>
            )}
          </section>
        )
      })}

      {modal && (
        <div className="pv-mask" onClick={(e) => { if (e.target === e.currentTarget) close() }}>
          <div className="pv-modal" role="dialog" aria-modal="true">
            <h3>{modal.kind === 'key' ? `${modal.name} 的 Key` : `给 ${modal.name} 添加模型`}</h3>
            <p className="pv-modal-sub">
              {modal.kind === 'key'
                ? '到这家供应商的控制台创建并复制 Key。Key 只保存在本机。保存后自动重测这家的模型，测不通不会自动切回官方。'
                : '填这家供应商官方文档里的模型名，不用带「' + modal.name + ' ·」前缀。添加后先落「待测试」。'}
            </p>
            <input
              autoFocus
              type={modal.kind === 'key' ? 'password' : 'text'}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void submit() }}
              placeholder={modal.kind === 'key' ? '粘贴 Key' : '例如 glm-5.3'}
            />
            <p className="pv-err">{err}</p>
            <div className="pv-actions">
              <button type="button" className="pv-btn" onClick={close}>取消</button>
              <button type="button" className="pv-btn primary" onClick={() => void submit()}>{modal.kind === 'key' ? '保存并重测' : '添加'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
