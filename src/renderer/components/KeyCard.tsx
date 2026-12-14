import { useRef, useState } from 'react'
import type { KeyRequest } from '../../shared/api-keys'
import { errText } from './useBrainDraft'
import '../styles/api-keys.css'

export function KeyCard({ employee, request }: { employee: string; request: KeyRequest }) {
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function reply(save: boolean) {
    if (busy) return
    setBusy(true)
    const secret = save ? input.current?.value : undefined
    if (input.current) input.current.value = ''
    try {
      await window.crewdeck.answerKey(employee, request.id, secret)
    } catch (e) {
      setBusy(false)
      setError(errText(e))
    }
  }
  return <form className="api-keys ak-card" autoComplete="off" onSubmit={e => { e.preventDefault(); void reply(true) }}>
    <strong>存一把密钥</strong>
    <div className="ak-note">存进设置的 API 密钥，所有员工都能用。密钥不进对话、日志和员工记忆。</div>
    <div className="ak-meta"><b>{request.name}</b><code>{request.variable}</code></div>
    {request.previous && <div>已有一把 {request.previous}，存好会替换</div>}
    <input type="password" aria-label="密钥" placeholder="粘贴密钥" autoComplete="off" ref={input} required />
    {error && <div role="alert">{error}</div>}
    <div className="ak-actions">
      <button type="button" disabled={busy} onClick={() => void reply(false)}>不存</button>
      <button className="primary" disabled={busy}>存好</button>
    </div>
  </form>
}
