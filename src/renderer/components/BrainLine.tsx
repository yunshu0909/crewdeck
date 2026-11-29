import { useEffect, useRef, useState } from 'react'
import { BRAIN_NAMES, type BrainBadge, type BrainId } from '../../shared/types'

// 输入框里的大脑那一行（设计规范 7.3）：「Claude Code · Fable · 思考高 ▾」。点开一个小面板：
// 用哪个大脑（分段选择）、模型、思考等级；换大脑时把手上的事交接给新大脑。还不能选的写一句为什么。

/** 思考等级的叫法：认得的写中文，认不得的照原样。 */
const EFFORT: Record<string, string> = { off: '关闭', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高' }
export const effortName = (x: string) => EFFORT[x] ?? x

/** 输入框里那一行写什么：大脑名 · 模型（你选的，没选写它实际在用的）· 思考等级（你选的才写）。 */
export function brainLine(name: string, picked?: { 模型?: string; 思考?: string }, actual?: string): string {
  const model = picked?.模型 ?? actual
  return [name, ...(model ? [model] : []), ...(picked?.思考 ? [`思考${effortName(picked.思考)}`] : [])].join(' · ')
}

const errText = (e: unknown) => String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

export function BrainLine(props: {
  name: string
  badge?: BrainBadge
  workDir?: string
  can?: BrainId[]
  ready?: BrainId[]
  now?: BrainId
  idle: boolean
  /** 还没过目、或者大脑还没查完登录：三家照显示，但先不让换。 */
  blocked?: boolean
  onSwitch?: (to: BrainId) => Promise<void>
  picked?: { 模型?: string; 思考?: string }
  models?: Array<{ id: string; 名字: string; 思考?: string[]; 默认?: boolean }>
  efforts?: string[]
  onPick?: (s: { 模型?: string; 思考?: string }) => Promise<void>
  /** 打开、关上面板（Esc 由外面统一管）。 */
  open: boolean
  onOpen: (v: boolean) => void
}) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string>()
  const box = useRef<HTMLDivElement>(null)
  const b = props.badge && props.badge.脑 === props.now ? props.badge : undefined
  const all = props.can ?? (props.now ? [props.now] : [])
  // 思考等级只列「会用的那个模型」能用的：选了模型就是它，没选就是它自己默认的那个；列出的是空的就一个都不给选
  // 没选模型时会用的那个：它实际在用的（列表里有的话），不然是列表里标默认的
  const listedDefault = (props.models ?? []).find((m) => m.默认)
  const defaultModel = b?.默认模型 ?? b?.模型
  const fallback = props.now === 'dsh'
    ? listedDefault
    : (props.models ?? []).find((m) => m.id === defaultModel) ?? listedDefault
  const chosen = props.picked?.模型 ? (props.models ?? []).find((m) => m.id === props.picked?.模型) : fallback
  const efforts = props.efforts ?? chosen?.思考 ?? []
  const unavailableModel = !!props.picked?.模型 && !(props.models ?? []).some((m) => m.id === props.picked?.模型)
  const unavailableEffort = !!props.picked?.思考 && !efforts.includes(props.picked.思考)
  // 点面板外面就收起
  useEffect(() => {
    if (!props.open) return
    const away = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) props.onOpen(false)
    }
    window.addEventListener('mousedown', away)
    return () => window.removeEventListener('mousedown', away)
  }, [props.open, props.onOpen])
  const act = async (fn: () => Promise<void> | undefined) => {
    setBusy(true)
    setErr(undefined)
    try {
      await fn()
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="brain-wrap" ref={box}>
      <button type="button" className="brain" onClick={() => props.onOpen(!props.open)} aria-expanded={props.open} aria-label="大脑" title="换大脑、模型、思考等级" data-bill={b?.计费 ?? '还没起'}>
        {brainLine(props.name, props.picked, defaultModel)} ▾
      </button>
      {props.open && (
        <div className="pop brain-pop" role="dialog" aria-label="大脑详情">
          <h4>用哪个大脑</h4>
          <div className="seg" role="group" aria-label="用哪个大脑">
            {all.map((x) => {
              const notReady = props.ready !== undefined && !props.ready.includes(x)
              return (
                <button
                  type="button"
                  key={x}
                  className={x === props.now ? 'on' : ''}
                  aria-pressed={x === props.now}
                  aria-label={x === props.now ? `现在用 ${BRAIN_NAMES[x]}` : `换成 ${BRAIN_NAMES[x]}`}
                  disabled={busy || (x !== props.now && (!props.idle || notReady || props.blocked))}
                  title={notReady ? '这一版还没接上' : undefined}
                  onClick={() => {
                    if (x === props.now) return
                    void act(async () => {
                      await props.onSwitch?.(x)
                      props.onOpen(false)
                    })
                  }}
                >
                  {BRAIN_NAMES[x]}
                </button>
              )
            })}
          </div>
          {busy && <div className="note">正在换…</div>}
          {!props.idle && all.length > 1 && <div className="note">它在干活或在等你回答，这一轮结束后才能换</div>}
          {props.blocked && <div className="note">看过它的设定、它起来以后才能换</div>}
          {props.onPick && (props.models?.length || props.efforts?.length || (props.now === 'dsh' && b?.可选模型 !== undefined)) ? (
            <>
              <label className="field">
                <span>模型</span>
                <select
                  aria-label="模型"
                  value={props.picked?.模型 ?? ''}
                  disabled={busy}
                  onChange={(e) => {
                    // 换了模型：新模型（改回照它自己的就是它会用的那个）列出了它能用的等级（哪怕一个都没有），不在里面的清掉
                    const 模型 = e.target.value || undefined
                    // 改回「照它自己的设置」：思考等级一起改回照它自己的（它会用哪个模型说不准，不留可能不支持的等级）
                    const m = 模型 ? (props.models ?? []).find((x) => x.id === 模型) : props.now === 'dsh' ? fallback : undefined
                    const keep = (模型 || (props.now === 'dsh' && m)) && props.picked?.思考 && (!m || m.思考 === undefined || m.思考.includes(props.picked.思考)) ? props.picked.思考 : undefined
                    void act(() => props.onPick?.({ ...(模型 ? { 模型 } : {}), ...(keep ? { 思考: keep } : {}) }))
                  }}
                >
                  <option value="">照它自己的设置</option>
                  {(props.models ?? []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.名字 === m.id ? m.id : `${m.名字}（${m.id}）`}
                    </option>
                  ))}
                  {unavailableModel && <option value={props.picked?.模型} disabled={props.now === 'dsh'}>{props.picked?.模型}</option>}
                </select>
              </label>
              <label className="field">
                <span>思考等级</span>
                <select aria-label="思考等级" value={props.picked?.思考 ?? ''} disabled={busy} onChange={(e) => void act(() => props.onPick?.({ ...props.picked, 思考: e.target.value || undefined }))}>
                  <option value="">照它自己的设置</option>
                  {efforts.map((x) => (
                    <option key={x} value={x}>
                      {x}
                    </option>
                  ))}
                  {unavailableEffort && <option value={props.picked?.思考} disabled={props.now === 'dsh'}>{props.picked?.思考}</option>}
                </select>
              </label>
              {props.now === 'dsh' && (unavailableModel || unavailableEffort) && <div className="bad-text">这段对话用不了已选的设置，请改选或清空。</div>}
              <div className="note">这个员工自己记着，下一句起生效。</div>
            </>
          ) : props.onPick ? (
            <div className="note">{props.now === 'dsh' ? 'DeepSeek Harness 登录并启动后，可以在这里选模型和思考等级' : '模型和思考等级：看过它的设定、它起来以后在这里选'}</div>
          ) : null}
          <div className="note">
            {b ? `${props.name} 走${b.计费 === '不知道' ? '什么方式计费不知道' : b.计费}` : `${props.name} 还没起，选中员工后会起来看一眼`}
            {b?.模型 ? `，实际在用 ${b.模型}` : ''}。换大脑时它会把手上的事交接给新大脑。
          </div>
          <details className="more">
            <summary>详情</summary>
            <div className="kv">
              <span>程序</span>
              <span className="path">{b?.程序 ?? '—'}</span>
              <span>版本</span>
              <span>{b?.版本 ?? '—'}</span>
              <span>登录</span>
              <span>{b?.登录 ?? '—'}</span>
              <span>工作目录</span>
              <span className="path">{props.workDir ?? '—'}</span>
              <span>权限</span>
              <span>全开（什么事要先问你，看它自己的说明和插件）</span>
            </div>
          </details>
          {err && <div className="bad-text">{err}</div>}
        </div>
      )}
    </div>
  )
}
