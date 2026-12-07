import { useEffect, useState } from 'react'
import type { ProviderInfo, ProviderList } from '../../shared/types'

// 模型接入：Claude Code 的第三方模型。Key 只写不读回（这里拿到的只有后四位）；
// 换 Key 后主进程先停掉用这家的进程，再自动重测：测通继续用，测不通停在原模型并写原因。

const api = window.crewdeck

const REASON: Record<string, string> = {
  key: 'Key 无效',
  balance: '余额不足',
  model: '这家没有这个模型',
  net: '连不上',
  other: '没测通'
}
const COLORS: Record<string, string> = {
  deepseek: '#4d6bfe',
  'zhipu-api': '#16a34a',
  'kimi-api': '#7c3aed',
  'zhipu-coding': '#0f766e',
  'kimi-coding': '#5b21b6'
}
const GLYPH: Record<string, string> = { deepseek: 'D', 'zhipu-api': 'Z', 'kimi-api': 'K', 'zhipu-coding': 'Z', 'kimi-coding': 'K' }

type Modal = { kind: 'key' | 'add'; id: string; name: string } | null

export function ProviderTab() {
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
    <div className="pv">
      <div className="pv-head">
        <h2>模型接入</h2>
        <span className="pv-sub">Claude Code 第三方模型 · 由所选供应商按该账户或套餐结算</span>
      </div>
      <p className="pv-note">
        官方模型和订阅原样保留；这里只加可选通道。<b>换 Key 后会自动用新 Key 重测</b>：测通继续用原来的模型，测不通停住、写原因，不偷偷换官方。
      </p>
      {retesting > 0 && <div className="pv-retest">正在用新 Key 重测这家的模型…</div>}

      {(list?.providers ?? []).map((p) => {
        const keyBusy = busy['key-' + p.id]
        return (
          <section className="pv-card" key={p.id}>
            <div className="pv-card-head">
              <span className="pv-ico" style={{ background: COLORS[p.id] }}>{GLYPH[p.id]}</span>
              <span className="pv-name">{p.name}</span>
              <span className="pv-kind">{p.type}</span>
              {p.keyTail && <span className="pv-key">···{p.keyTail}</span>}
              <button type="button" className="pv-btn" disabled={keyBusy} onClick={() => openModal('key', p)}>
                {p.keySet ? '更换 Key' : '添加 Key'}
              </button>
            </div>

            {!p.keyReadable ? (
              <p className="pv-empty">{p.keySet ? 'Key 读不出，这家先停住。重新填一把。' : '还没配 Key。配上后才能添加模型、测通再选用。'}</p>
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

      <div className="pv-foot">Key 只存在这台电脑上（0600），不经过 Crewdeck 的中转服务；这一页不联网。</div>

      {modal && (
        <div className="pv-mask" onClick={(e) => { if (e.target === e.currentTarget) close() }}>
          <div className="pv-modal" role="dialog" aria-modal="true">
            <h3>{modal.kind === 'key' ? `${modal.name} 的 Key` : `给 ${modal.name} 添加模型`}</h3>
            <p className="pv-modal-sub">
              {modal.kind === 'key'
                ? '保存后，这家已经测通的模型都会回到「待测试」，并自动用新 Key 重测；测通就继续用原来的模型。'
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
