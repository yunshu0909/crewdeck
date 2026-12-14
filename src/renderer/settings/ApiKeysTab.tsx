import { useEffect, useRef, useState, type FormEvent } from 'react'
import { keyTail, type KeyAction, type KeyRow } from '../../shared/api-keys'
import { errText } from '../components/useBrainDraft'
import '../styles/api-keys.css'

export function ApiKeysTab() {
  const [rows, setRows] = useState<KeyRow[]>([])
  const [edit, setEdit] = useState<'add' | KeyRow>()
  const [remove, setRemove] = useState<KeyRow>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const seq = useRef(0)
  function reset(next?: 'add' | KeyRow) {
    setEdit(next)
    setRemove(undefined)
    setError('')
  }
  useEffect(() => {
    if (busy) return
    const read = async () => {
      const id = ++seq.current
      try {
        const list = await window.crewdeck.apiKeys({ action: 'list' })
        if (id === seq.current) setRows(list)
      } catch (e) {
        if (id === seq.current) setError(errText(e))
      }
    }
    void read()
    const timer = setInterval(read, 1000)
    return () => {
      seq.current++
      clearInterval(timer)
    }
  }, [busy])

  async function change(action: KeyAction) {
    setBusy(true)
    setError('')
    try {
      setRows(await window.crewdeck.apiKeys(action))
      reset()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!edit || busy) return
    const fields = new FormData(e.currentTarget)
    const row = edit === 'add' ? undefined : edit
    void change({
      action: 'save', name: row?.name ?? String(fields.get('name')), variable: row?.variable ?? String(fields.get('variable')),
      expected: row?.time, secret: String(fields.get('secret'))
    })
  }
  const input = <input type="password" name="secret" aria-label="密钥" placeholder="粘贴密钥" autoComplete="off" required />
  const submit = <button className="primary" disabled={busy}>保存</button>
  return <>
    <div className="sw-head api-keys">
      <h2>API 密钥</h2>
      <span className="sum">所有员工都能用</span>
      <button className="primary" disabled={busy} onClick={() => reset(edit === 'add' ? undefined : 'add')}>
        {edit === 'add' ? '取消' : '＋ 添加密钥'}
      </button>
    </div>
    <div className="sw-body api-keys">
      <div className="ak-note">员工用变量名取用。Crewdeck 显示和记录的内容会打码。员工若打印密钥，大脑自己的记录或工具写的文件里可能留有原文。</div>
      {error && <div role="alert">{error}</div>}
      {edit === 'add' && <form className="ak-add" onSubmit={save} autoComplete="off">
        <input name="name" aria-label="名称" placeholder="名称，如豆包语音" autoFocus />
        <input name="variable" aria-label="变量名" placeholder="变量名，如 VOICE_API_KEY" spellCheck={false} />
        {input}{submit}
      </form>}
      {!rows.length && !edit && !error && <div className="sw-empty">还没有密钥</div>}
      {!!rows.length && <div className="ak-list">{rows.map(row => {
        const replacing = edit !== 'add' && edit?.variable === row.variable
        return <div key={row.variable}>
          <div className="ak-row">
            <i className={row.unreadable ? 'bad' : ''} />
            <strong>{row.name}</strong>
            <code>{row.variable}</code>
            <span className="ak-tail">{keyTail(row.tail)}</span>
            {row.pending && <span className="ak-pending">闲下来时接上</span>}
            <span className="ak-by">{row.by ? row.by + '请你存的' : '你加的'}</span>
            {row.unreadable && !row.missing
              ? <button className="danger" disabled={busy} onClick={() => void change({ action: 'retry', variable: row.variable })}>读不出，点重试</button>
              : <div className="ak-actions">
                <button disabled={busy} onClick={() => reset(replacing ? undefined : row)}>{replacing ? '收起' : '换密钥'}</button>
                <button disabled={busy} className="danger" onClick={() => { reset(); setRemove(row) }}>{row.missing ? '移除失效登记' : '删除'}</button>
              </div>}
            {row.missing && <span role="alert">钥匙串里已找不到这把密钥（登记已失效）</span>}
          </div>
          {replacing && <form onSubmit={save} autoComplete="off">{input}{submit}</form>}
          {remove?.variable === row.variable && <div className="ak-confirm">
            {remove.missing ? '只移除这条失效登记，之后可以重新添加。' : '删除后，员工闲下来就不能再用这把密钥了。'}
            <button disabled={busy} onClick={() => reset()}>取消</button>
            <button className="danger" disabled={busy} onClick={() => void change({ action: 'delete', variable: remove.variable, expected: remove.time })}>{remove.missing ? '确认移除' : '确认删除'}</button>
          </div>}
        </div>
      })}</div>}
    </div>
  </>
}
