import { useCallback, useEffect, useRef, useState } from 'react'
import { BRAIN_IDS, BRAIN_NAMES, type BrainAccessRow, type BrainId } from '../../shared/types'
import { ProviderTab } from './ProviderTab'

const install: Record<BrainId, string> = {
  claude: '在终端里运行 npm i -g @anthropic-ai/claude-code，装好后运行 claude 登录。',
  codex: '在终端里运行 npm i -g @openai/codex，装好后运行 codex login。',
  dsh: '在终端里运行 npm i -g @deepseek-ai/dsh，装好后运行 dsh 填好 DeepSeek 钥匙。',
  agy: '在终端里运行 curl -fsSL https://antigravity.google/cli/install.sh | bash 装好，再运行一次 agy 用 Google 账号登录。'
}
const login: Record<BrainId, string> = {
  claude: '在终端里运行 claude 登录。',
  codex: '在终端里运行 codex login 登录。',
  dsh: '在终端里运行 dsh，填好 DeepSeek 钥匙。',
  agy: '在终端里运行 agy，用 Google 账号登录。'
}

function OfficialRow({ row, focus, request }: {
  row: BrainAccessRow
  focus: boolean
  request: (action: 'check' | 'upgrade', id: BrainId) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (focus) ref.current?.focus()
  }, [focus])
  const { id, current, latest, updateVia, connection, checking, upgrading, waiting, failure } = row
  const missing = connection === '未安装'
  const issue = connection && connection !== '已连接'
  const guidance = missing ? install[id] : connection === '未登录' ? login[id] : undefined
  return (
    <div className={'ob-row' + (issue ? ' issue' : '')} ref={ref} tabIndex={-1} data-brain={id}>
      <div className="ob-line">
        <span className={'access-icon ' + id}><img src={new URL(`./icons/${id}.svg`, import.meta.url).href} alt="" /></span>
        <span className="ob-name">{BRAIN_NAMES[id]}</span>
        {!missing && <span className={'ob-version' + (latest ? ' newer' : '')}>
          {current ?? (checking ? '…' : '版本未知')}{latest && ' → ' + latest}
        </span>}
        {updateVia === 'chatgpt' && <span className="ob-foot">随 ChatGPT 应用更新</span>}
        <span className={'ob-status' + (connection === '已连接' ? ' connected' : '')}>{connection ?? '检测中…'}</span>
        {issue && !missing && !failure && !upgrading && (
          <button className="pv-btn" disabled={checking} onClick={() => request('check', id)}>重测</button>
        )}
        {latest && !updateVia && <button className="pv-btn primary" disabled={upgrading || checking} onClick={() => request('upgrade', id)}>
          {upgrading ? '正在升级…' : failure ? '重试' : '升级'}
        </button>}
      </div>
      {updateVia === 'manual' && <div className="ob-note">找不到配套的 npm，请用原来的安装方式手动升级。</div>}
      {guidance && <div className="ob-note">{guidance}</div>}
      {failure && <div className="ob-note error" role="alert">{failure}</div>}
      {(upgrading || waiting) && <div className="ob-note">正在干活的员工空闲后自动换上新版。</div>}
    </div>
  )
}

export function AccessTab() {
  const focus = window.location.hash.split('/')[1]
  const [third, setThird] = useState(!!focus && !BRAIN_IDS.some(id => id === focus))
  const [rows, setRows] = useState<BrainAccessRow[]>([])
  const sequence = useRef(0)
  const request = useCallback(async (action?: 'check' | 'upgrade', id?: BrainId) => {
    const turn = ++sequence.current
    const next = await window.crewdeck.brainAccess(action, id)
    if (turn === sequence.current) setRows(next)
  }, [])
  useEffect(() => { void request('check') }, [request])
  useEffect(() => {
    if (!rows.some(r => r.checking || r.upgrading || r.waiting)) return
    const timer = setTimeout(() => void request(), rows.some(r => r.checking || r.upgrading) ? 350 : 1500)
    return () => clearTimeout(timer)
  }, [rows, request])
  const count = rows.filter(r => r.latest && !r.updateVia).length
  const checking = rows.some(r => r.checking)
  return (
    <>
      <div className="sw-head">
        <h2>大脑接入</h2>
        {third ? <span className="sum">借 Claude Code 运行 · 自备 Key 计费</span> :
          <button className="pv-btn ob-check" disabled={checking} onClick={() => void request('check')}>
            {checking ? '检查中…' : '检查更新'}
          </button>}
      </div>
      <div className="access-tabs" role="tablist" aria-label="大脑接入分区">
        <button role="tab" aria-selected={!third} onClick={() => setThird(false)}>
          官方大脑{count > 0 && <span>{count} 家可升级</span>}
        </button>
        <button role="tab" aria-selected={third} onClick={() => setThird(true)}>第三方模型</button>
      </div>
      {third ? <ProviderTab focus={focus} /> :
        <div className="sw-body" role="tabpanel" aria-label="官方大脑">
          <div className="ob-group">
            {rows.map(row => <OfficialRow key={row.id} row={row} focus={focus === row.id} request={request} />)}
          </div>
          {count > 0 && !rows.some(r => r.upgrading || r.waiting) &&
            <div className="ob-foot">升级不打断正在干活的员工，空闲后自动换上新版。</div>}
        </div>}
    </>
  )
}
