import { BRAIN_NAMES, type BrainId } from '../../shared/types'
import type { ChatQuota } from '../../shared/chatQuota'
import { effortName, shortName, type Model } from './brainChoice'

const icons = {
  codex: new URL('./brain-icons/codex.svg', import.meta.url).href,
  claude: new URL('./brain-icons/claude.svg', import.meta.url).href,
  dsh: new URL('./brain-icons/dsh.svg', import.meta.url).href,
  agy: new URL('./brain-icons/agy.svg', import.meta.url).href
}

export function BrainIcon({ brain }: { brain: BrainId }) {
  return <span className={'brain-icon ' + brain}><img src={icons[brain]} alt={BRAIN_NAMES[brain]} /></span>
}

export function providerTag(name: string) {
  if (/千帆|baiduqianfan/i.test(name)) return '千帆'
  if (/智谱|^zhipu-/i.test(name)) return '智谱'
  if (/^kimi/i.test(name)) return 'Kimi'
  if (/^deepseek$/i.test(name)) return 'DeepSeek'
  return name.replace(/ (API|Coding Plan|Token Plan)$/i, '')
}

export function displayName(m: Pick<Model, 'id' | '名字'>, versions?: Record<string, string>) {
  const label = shortName(m, versions)
  const name = m.id.includes('/') ? label.replace(/^.*? · /, '').replace(/^[^/]+\//, '') : label
  const gpt = /^gpt-([\d.]+)-(astra|sol)$/i.exec(m.id)
  if (gpt) return (gpt[2]!.toLowerCase() === 'astra' ? 'Astra ' : 'Codex Sol ') + gpt[1]
  return name.replace(/^(fable|opus|haiku|sonnet)$/i, x => x[0]!.toUpperCase() + x.slice(1))
    .replace(/^deepseek-v(\d+(?:\.\d+)?)(?:-flash-\d{4})?$/i, 'DeepSeek V$1')
    .replace(/^deepseek-flash$/i, 'DeepSeek Flash')
    .replace(/^glm-/i, 'GLM ').replace(/^kimi-/i, 'Kimi ')
}

interface LabelProps {
  brain?: BrainId
  model?: Model
  versions?: Record<string, string>
  provider?: string
  effort?: string
  quota?: ChatQuota
  busy?: string
  failed?: boolean
  /** 被安全检查自动换掉：悬停时说从哪个换到哪个。 */
  swapped?: string
}

export function BrainLabel({ brain, model, versions, provider, effort, quota, busy, failed, swapped }: LabelProps) {
  const name = brain && BRAIN_NAMES[brain]
  const tag = provider && providerTag(provider)
  return <>
    {busy ? <><span className="brain-spinner">⟳</span><span className="brain-model">正在切到 {busy}…</span></> :
      failed ? <span className="brain-model">未切换，仍用 {name}</span> : <>
        {brain && <BrainIcon brain={brain} />}
        {model && <span hidden id="brain-product">{name}</span>}
        <span id="brain-current" className="brain-model">{model ? displayName(model, versions) : name}</span>
        {tag && <span className="brain-provider" title={provider}>{tag}</span>}
        {swapped && <span className="brain-provider" title={swapped}>已降级</span>}
        {effort && <span className="brain-effort"> · {effortName(effort)}</span>}
        {!tag && quota && <i className="brain-dot" data-level={quota.level} title={quota.level === 'out' ? '额度用完' : '剩余额度低于 15%'} />}
      </>}
    {!busy && <svg aria-hidden="true" width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M3 4.5 6 7.5l3-3" /></svg>}
  </>
}
