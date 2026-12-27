import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { BRAIN_NAMES, type BrainBadge, type BrainId, type SwitchRoute } from '../../shared/types'

import { resetSuffix } from '../../shared/chatQuota'
import { BrainIcon, BrainLabel } from './BrainBadge'
import { useChatQuota } from './useChatQuota'
import { candidate, effortName, fit, own, settingFor, shortName, unknown, type Draft, type Model, type Setting, type Transfer } from './brainChoice'
import { NewChatLink, type NewChatView } from './NewChat'
import { errText, useBrainDraft } from './useBrainDraft'
import '../styles/brain-popup.css'

export { effortName } from './brainChoice'

/** 胶囊悬停显示的完整信息：大脑名 · 模型（你选的，没选写它实际在用的）· 思考等级（你选的才写）。
 * 知道这个简称对应的实际模型时，写成「简称（实际）」：它这会儿报的优先，其次是 Crewdeck 记着的（versions）；
 * 选的系列和它这会儿报的对不上时（刚换了还没发话），用记着的那个版本，没记着就只写选的。 */
export function brainLine(
  name: string,
  picked?: { 模型?: string; 思考?: string },
  actual?: string,
  version?: { 简称: string; 全名: string },
  versions?: Record<string, string>
): string {
  const known = picked?.模型 ? versions?.[picked.模型] : undefined
  const model = version && (!picked?.模型 || picked.模型 === version.简称)
    ? `${version.简称}（${version.全名}）`
    : picked?.模型 && known
      ? `${picked.模型}（${known}）`
      : picked?.模型 ?? actual
  return [name, ...(model ? [model] : []), ...(picked?.思考 ? [`思考${effortName(picked.思考)}`] : [])].join(' · ')
}

interface Props {
  employee: string
  loginHelp: Record<string, string>
  transfer?: Transfer
  dismiss(): void
  onSwitch(draft: Draft, setting: Setting, request: string): Promise<void>
  name: string
  badge?: BrainBadge
  can?: readonly BrainId[]
  ready?: BrainId[]
  now?: BrainId
  idle: boolean
  /** 还没过目、或者大脑还没查完登录：大脑照显示，但先不让换。 */
  blocked?: boolean
  picked?: { 模型?: string; 思考?: string }
  /** 现在的大脑起不来的原因（Antigravity 没装时写怎么装）。 */
  startError?: string
  models?: Model[]
  /** 模型列表是大脑自己报的（false：Claude Code 没问到、兜底猜的），只有报的才标「已下架」。 */
  listKnown?: boolean
  /** Claude Code：每个简称最近见过的实际版本（Crewdeck 记着的，重启后不用等发话）。 */
  versions?: Record<string, string>
  onPick?: (s: { 模型?: string; 思考?: string }) => Promise<void>
  /** 被自动换掉时，面板左下角给「新开对话」。 */
  chat?: NewChatView
  /** 打开、关上面板（Esc 由外面统一管）。 */
  open: boolean
  onOpen: (v: boolean) => void
}

function useTransfer(props: Props) {
  const { transfer, open, employee } = props
  const { draft, setDraft, load, changeModel } = useBrainDraft(employee, open)
  const focus = useRef<HTMLTextAreaElement | null>(null)
  const phase = transfer?.phase
  const active = phase === 'connecting' || phase === 'handover' || phase === 'done'
  const close = useRef(props.onOpen)
  close.current = props.onOpen
  const dismiss = useRef(props.dismiss)
  dismiss.current = props.dismiss

  useEffect(() => {
    if (!open) focus.current = null
    if (!transfer || (phase === 'failed' && !open) || phase === 'connecting' || phase === 'handover') return
    if (phase === 'failed') {
      setDraft({ ...transfer.draft, edited: true, error: transfer.error, retrySwitch: transfer.retry })
      dismiss.current()
      return
    }
    if (!open) {
      dismiss.current()
      return
    }
    const timer = setTimeout(() => {
      dismiss.current()
      close.current(false)
      const input = focus.current
      if (input?.isConnected && (document.activeElement === document.body || document.activeElement?.closest('.brain-wrap'))) {
        input.focus({ preventScroll: true })
      }
    }, phase === 'done' ? 450 : 0)
    return () => clearTimeout(timer)
  }, [open, transfer, phase, setDraft])

  function submit(d: Draft) {
    focus.current = document.querySelector<HTMLTextAreaElement>('.comp textarea')
    void props.onSwitch(d, settingFor(d), crypto.randomUUID())
  }
  return { d: active ? transfer?.draft : draft, active, phase, submit, load, setDraft, changeModel }
}

export function BrainLine(props: Props) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string>()
  const [note, setNote] = useState<string>()
  const { d, active, phase, submit, load, setDraft, changeModel } = useTransfer(props)
  const way = props.transfer?.路线
  const now = useTicking(props.open && (phase === 'connecting' || phase === 'handover'))
  const target = d?.to
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (phase) setFailed(phase === 'failed')
    else if (props.open && !d?.error) setFailed(false)
  }, [props.open, phase, d?.error])
  useEffect(() => {
    if (!props.open) {
      setNote(undefined)
      setErr(undefined)
    }
  }, [props.open])
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const wrap = box.current
    const popup = wrap?.querySelector<HTMLElement>('.brain-pop')
    const composer = wrap?.closest('.comp')
    if (!popup || !wrap || !composer) return
    const place = () => {
      const { left, bottom } = wrap.getBoundingClientRect()
      const edge = Math.max(popup.offsetHeight + 8, composer.getBoundingClientRect().top - 9)
      popup.style.bottom = (bottom - edge) + 'px'
      popup.style.left = Math.min(-4, innerWidth - left - popup.offsetWidth - 12) + 'px'
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(composer)
    observer.observe(wrap)
    window.addEventListener('resize', place)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
    }
  }, [props.open])
  const b = props.badge && props.badge.脑 === props.now ? props.badge : undefined
  const all = props.can ?? (props.now ? [props.now] : [])
  // 思考等级只列「会用的那个模型」能用的：选了模型就是它，没选就是它自己默认的那个；列出的是空的就一个都不给选
  // 没选模型时会用的那个：它实际在用的（列表里有的话），不然是列表里标默认的
  const listedDefault = (props.models ?? []).find((m) => m.默认)
  const waitingDirectory = props.now === 'dsh' && b?.目录已加载 === false
  // 列表是大脑自己报的（四家都是；Claude Code 没问到时是猜的）：已选的不在里面就是下架了
  const judge = props.listKnown !== false && !waitingDirectory
  const thirdPicked = props.now === 'claude' && typeof props.picked?.模型 === 'string' && props.picked.模型.includes('/')
  const unavailableModel = judge && !!props.picked?.模型 && !thirdPicked && !(props.models ?? []).some((m) => m.id === props.picked?.模型)
  // 被安全检查自动换掉时，面板照旧写你选的那个，胶囊写现在真在用的；你已经改选别的就照新选的（选的下架了，用的是默认，不算改选）
  const swap = b?.换过 && (!props.picked?.模型 || unavailableModel || b.换过.从.toLowerCase().includes(props.picked.模型.toLowerCase())) ? b.换过 : undefined
  const swapNames = swap && [swap.从, swap.到].map((id) => shortName({ id, 名字: id }))
  const whose = props.picked?.模型 && !unavailableModel ? '你选的' : '默认的'
  const defaultModel = b?.默认模型 ?? b?.换过?.从 ?? b?.模型
  // Claude Code 只报当前这一个实际模型：它包含四个简称里的一个时，把简称和实际版本捆在一起显示
  const actualModel = b?.换过?.从 ?? b?.模型 // 降级后的那个不代表简称是哪版
  const actualShort = props.now === 'claude' && actualModel
    ? (props.models ?? []).map((m) => m.id).find((id) => actualModel.toLowerCase().includes(id.toLowerCase()))
    : undefined
  const version = actualModel && actualShort && actualModel.toLowerCase() !== actualShort.toLowerCase()
    ? { 简称: actualShort, 全名: actualModel }
    : undefined
  // 下拉每一项的版本：它这会儿报的盖过记着的（员工报的为准）
  const versions = props.now === 'claude'
    ? { ...props.versions, ...(version ? { [version.简称]: version.全名 } : {}) }
    : undefined
  const fallback = props.now === 'dsh'
    ? listedDefault
    : (props.models ?? []).find((m) => m.id === defaultModel) ?? listedDefault
  const thirdPending = !!thirdPicked && !(props.models ?? []).some((m) => m.id === props.picked?.模型)
  // 选的模型下架了：下一句用的是它自己的默认，思考等级照默认那个模型的来判
  const chosen = props.picked?.模型 && !unavailableModel ? (props.models ?? []).find((m) => m.id === props.picked?.模型) : fallback
  // DSH 专门问过这个模型支持哪些档位：问到了就只列它报的；'没问到' 时旧值不能当能选，但也别误报「用不了」
  const dsh档位 = props.now === 'dsh' ? chosen?.档位 : undefined
  // Claude Code 不知道会用哪个模型时（兜底列表没标默认）：列出它报过的所有等级
  const anyEfforts = props.now === 'claude' && !chosen ? [...new Set((props.models ?? []).flatMap((m) => m.思考 ?? []))] : undefined
  const baseEfforts = chosen?.思考 ?? anyEfforts ?? []
  // 还没问过、也没切过去确认过的模型：保留员工已存的等级，别在面板上误报「用不了」；拿到真实列表后不再把旧值塞回去
  const efforts = dsh档位 === undefined && chosen?.确认 === false && props.picked?.思考 && !baseEfforts.includes(props.picked.思考)
    ? [...baseEfforts, props.picked.思考]
    : baseEfforts
  // 不知道会用哪个模型（没有默认、也没选）时不判等级下架
  const unavailableEffort = judge && !!chosen && !(props.now === 'dsh' && dsh档位 === '没问到') && !!props.picked?.思考 && !efforts.includes(props.picked.思考)
  // 没问到时旧值仍显示在框里（灰的、不能选），好让你看见并清掉，但不说是「用不了」
  const danglingEffort = props.now === 'dsh' && dsh档位 === '没问到' && !!props.picked?.思考 && !efforts.includes(props.picked.思考)
  // 查不到时把此刻知道的真实档位一并说出来（这是这段对话实际在用的那一档）
  const actualEffortSuffix = b?.思考 ? `，当前实际档位：${effortName(b.思考)}` : ''
  const dshEffortNote =
    dsh档位 === '无'
      ? `这个模型暂不支持在 Crewdeck 里选思考等级${actualEffortSuffix}`
      : dsh档位 === '没问到'
        ? `没问到 DeepSeek Harness 这个模型支持哪些思考等级${actualEffortSuffix}`
        : dsh档位 === undefined && !!chosen && chosen.确认 === false
          ? '正在向 DeepSeek Harness 查这个模型支持哪些思考等级…'
          : undefined
  const modelName = (id?: string) => {
    if (!id) return id
    return (props.models ?? []).find((m) => m.id === id)?.名字 ?? id
  }
  const namesPicked = props.now === 'dsh'
  const linePicked = namesPicked && props.picked?.模型 ? { ...props.picked, 模型: modelName(props.picked.模型) } : props.picked
  const currentId = props.picked?.模型 ?? actualShort ?? (props.now === 'dsh' ? listedDefault?.id : undefined) ?? defaultModel ?? chosen?.id
  const current = swap ? { id: swap.到, 名字: swap.到, 思考: [] } : currentId ? props.models?.find(m => m.id === currentId) ?? { id: currentId, 名字: currentId, 思考: [] } : undefined
  const provider = currentId?.includes('/') && (props.now === 'claude' || props.now === 'dsh')
    ? current?.组 ?? currentId.split('/')[0] : props.now === 'dsh' && !props.picked?.模型 && !b?.默认模型 ? b?.供应商 : undefined
  const quotas = useChatQuota(b?.脑, props.open, props.idle, !provider && !props.blocked ? props.employee : undefined)
  const lineActual = props.now === 'dsh' ? modelName(defaultModel) : defaultModel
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
  const list = d?.models ?? props.models ?? []
  const selected = d ? candidate(d) : chosen
  const displayVersions = d ? d.versions : versions
  const defaultChoice = d ? list.find(m => m.默认) : version && !props.picked?.模型 ? list.find(m => m.id === version.简称) : undefined
  const label = selected ? shortName(selected, displayVersions) : '跟随默认'
  const levels = d ? selected?.思考 ?? [] : efforts
  const level = d ? d.effort : props.picked?.思考 ?? ''
  const automatic = selected && !unknown(selected) && !levels.length
  const route = target ?? props.now
  const external = (route === 'dsh' || route === 'claude') && selected?.id.includes('/')
  const name = target && BRAIN_NAMES[target]
  const switching = !props.open && (phase === 'connecting' || phase === 'handover') ? name : undefined
  const failure = !props.open && (phase === 'failed' || (failed && !phase))
  const short = target === 'dsh' ? 'DeepSeek' : name
  const error = d?.error ?? err
  const login = !!error && /没登录|未登录|登录已?过期|登录失效/.test(error)
  const blocked = props.blocked || !props.idle
  const canEdit = !!props.onPick && !props.blocked && !!list.length
  const warning = thirdPending && !d ? '这个第三方模型在重测或没测通，先停住；不会用官方默认继续发。'
    : external ? (selected?.组 ?? '第三方') + ' 单独计费，会收到记忆、共享进展和交接原话。' +
      (route === 'claude' ? '交接压缩也由这家做。' : '长对话用本机简版。') : undefined
  const restriction = props.blocked ? '模型和思考等级：看过它的设定、它起来以后在这里选'
    : !props.idle ? '它在干活或在等你回答，这一轮结束后才能换' : undefined
  const currentNote = unavailableModel ? '这个模型已下架，下一句起先用 ' + props.name + ' 自己的默认模型。'
    : unavailableEffort ? '这个思考等级已下架，下一句起先用 ' + props.name + ' 自己的思考等级。'
    : waitingDirectory ? '正在读 DeepSeek Harness 的供应商目录…' : dshEffortNote ?? note ?? (!b && props.startError)
  const summary = d ? ['将切到 ' + name, label, level && effortName(level)].filter(Boolean).join(' · ')
    : '换大脑时，会自动交接这段对话。'
  const notice = d ? d.note ?? (selected?.档位 === '没问到' ? '没问到这个模型支持哪些思考等级。' : undefined) : swapNames ? note : currentNote
  // 被换掉和「已下架」撞在一起时，并成一句，两样都说到
  const swapLine = swapNames && (unavailableModel ? `这个模型已下架，先用默认的 ${hold(swapNames[0]!)}，它` : `${unavailableEffort ? '这个思考等级已下架，先用默认的。' : ''}${whose} ${hold(swapNames[0]!)} `) +
    `被安全检查拦下，这段对话现在用 ${hold(swapNames[1]!)}。` +
    (unavailableModel || unavailableEffort ? '' : `新开对话会从 ${hold(swapNames[0]!)} 开始。`)
  const connectionError = error && /没响应|开会话没成|连接|起来后马上退出|ENOENT|找不到.*程序|无法启动/.test(error)
  const message = login && d ? d.guidance ? props.loginHelp[d.to] : '登录已过期，请重新登录 ' + name + '。'
    : connectionError && d ? '无法连接 ' + name + '，可以直接重试。' : error
  const action = phase === 'connecting' ? '正在连接…' : phase === 'handover' ? '正在交接…' : phase === 'done' ? '已切换 ✓'
    : !d ? '完成' : login && !d.guidance ? '重新登录' : error ? '重试' : '切换到 ' + short
  const inspect = () => {
    if (!d) return
    const provider = d.to === 'claude' && external ? selected?.id.split('/')[0] : undefined
    void act(() => window.crewdeck.inspectBrain(d.to, provider))
  }
  const confirm = () => {
    if (!d) return props.onOpen(false)
    if (login && !d.guidance) return setDraft({ ...d, guidance: true })
    if (error && (!d.retrySwitch || !connectionError || login)) return load(d.to, d)
    submit(d)
  }
  function pickModel(value: string) {
    if (d) return changeModel(d, value)
    const m = value ? list.find(item => item.id === value) : props.now === 'dsh' ? fallback : undefined
    if (props.now === 'claude' && value.includes('/') &&
        !window.confirm('这个员工的内容会发给「' + (m?.组 ?? '那家供应商') + '」，当前会话的历史不会带过去。继续？')) return
    const fitted = fit(m, level, versions)
    void act(async () => {
      await props.onPick?.({ ...(value ? { 模型: value } : {}), ...(fitted.effort ? { 思考: fitted.effort } : {}) })
      setNote(fitted.note)
    })
  }
  return (
    <div className="brain-wrap" ref={box}>
      <button type="button" className={'brain' + (switching ? ' busy' : failure ? ' failed' : '')}
        onClick={() => props.onOpen(!props.open)} aria-expanded={props.open} aria-label="大脑"
        aria-describedby={!switching && !failure ? current ? 'brain-product brain-current' : 'brain-current' : undefined}
        title={swapNames ? `${whose} ${swapNames[0]} 被安全检查拦下，这段对话现在用 ${swapNames[1]}` : brainLine(props.name, linePicked, lineActual, version, versions)} data-bill={b?.计费 ?? '还没起'}>
        <BrainLabel brain={props.now} model={current} versions={versions} provider={provider}
          effort={props.picked?.思考 ?? (props.picked?.模型 ? undefined : b?.思考)}
          quota={props.now && quotas[props.now]} busy={switching} failed={failure}
          swapped={swapNames && `${whose} ${swapNames[0]} 被安全检查换成了 ${swapNames[1]}`} />
      </button>
      {props.open && (
        <div className="pop brain-pop" role="dialog" aria-label="大脑详情">
          <div className="pop-head">
            <h4>用哪个大脑</h4>
            <span role="status">{active ? routeStatus(phase, way, now) : d && !error && (d.checking ? '正在更新模型' : d.known === false ? '未能核实模型' : '已更新模型列表')}</span>
          </div>
          <div className="seg" role="group" aria-label="用哪个大脑">
            {all.map(x => {
              const now = x === props.now
              const on = x === (target ?? props.now)
              const quota = quotas[x]
              const out = quota?.level === 'out' && !(x === 'claude' && (x === target ? external : now && provider))
              const notReady = props.ready !== undefined && !props.ready.includes(x)
              return (
                <button type="button" key={x} className={on ? now ? 'on' : 'on to' : ''}
                  aria-pressed={on} aria-label={(now ? '现在用 ' : '换成 ') + BRAIN_NAMES[x]}
                  disabled={busy || active || (!now && (blocked || notReady))}
                  title={notReady ? '这一版还没接上' : undefined}
                  onClick={() => {
                    if (x === target) return
                    setErr(undefined)
                    setNote(undefined)
                    load(now ? undefined : x)
                  }}>
                  <span className="brain-option">
                    <span className="brain-product"><BrainIcon brain={x} />{BRAIN_NAMES[x]}
                      {now && <span className="nowtag">在用</span>}
                    </span>
                    {out && <span className="brain-out">额度用完{resetSuffix(quota.reset, Date.now())}</span>}
                  </span>
                </button>
              )
            })}
          </div>
          <label className="field">
            <span>模型</span>
            <select aria-label={d ? '切换模型' : '模型'} value={d ? d.model : props.picked?.模型 ?? ''}
              disabled={active || busy || !canEdit} onChange={e => pickModel(e.target.value)}>
              {d && !d.model && <option value="" disabled>{d.checking ? '正在更新模型' : '请选择模型'}</option>}
              <option value={d ? own : ''}>{defaultChoice ? '跟随默认 · ' + shortName(defaultChoice, displayVersions) : '跟随默认'}</option>
              {listedOptions(list, route, displayVersions)}
              {!d && unavailableModel && <option value={props.picked?.模型} disabled>{props.picked?.模型}（已下架）</option>}
              {!d && thirdPending && <option value={props.picked?.模型} disabled>{props.picked?.模型}（待重测）</option>}
            </select>
          </label>
          <label className="field">
            <span>思考等级</span>
            <select aria-label={d ? '切换思考等级' : '思考等级'} value={level}
              disabled={active || busy || !canEdit || (!!d && !d.model) || (!levels.length && !level)}
              onChange={e => {
                const effort = e.target.value
                if (d) return setDraft({ ...d, effort, edited: true, note: undefined })
                setNote(undefined)
                void act(() => props.onPick?.({ ...props.picked, 思考: effort || undefined }))
              }}>
              <option value="">{automatic ? '由模型自动决定' : '跟随默认'}</option>
              {levels.map(x => <option key={x} value={x}>{effortName(x)}</option>)}
              {level && !levels.includes(level) && <option value={level} disabled>{effortName(level)}{!d && unavailableEffort && !danglingEffort ? '（已下架）' : ''}</option>}
            </select>
          </label>
          <div className="brain-slot" aria-live="polite">
            {active ? <Progress phase={phase} name={short} route={way} /> : (
              <div key={error || warning || notice || summary} title={error}>
                {message && <div className="bad-text">{message}</div>}
                {error && d && <div>仍用 {props.name}，草稿已保留。</div>}
                {!error && warning && <div className={external ? 'brain-billing' : undefined}>{warning}</div>}
                {!error && restriction && !(swapNames && !d) && <div>{restriction}</div>}
                {!error && !d && swapLine && !warning && !notice && <div className="brain-billing">{swapLine}</div>}
                {!error && notice && !(d?.checking && !d.model) && <div>{notice}</div>}
                {!error && !warning && !restriction && !notice && !(swapNames && !d) && <div>{d?.checking && !list.length ? '' : summary}</div>}
              </div>
            )}
          </div>
          <div className="brain-actions">
            {error && d && !active && <button type="button" className="inspect" onClick={inspect}>检查接入</button>}
            {!d && (swap && props.chat ? <NewChatLink chat={props.chat} className="inspect new-chat-link" /> : <span>下一句起生效</span>)}
            {phase === 'handover' && <span>收起不影响交接</span>}
            {d && <button type="button" className="btn" disabled={busy} onClick={() => {
              if (phase === 'connecting' && props.transfer) {
                void act(async () => { await window.crewdeck.cancelConnection(props.employee, props.transfer!.request) })
              } else props.onOpen(false)
            }}>{phase === 'handover' || phase === 'done' ? '收起' : '取消'}</button>}
            <button type="button" className={'btn pri' + (d ? '' : ' small')} onClick={confirm}
              disabled={busy || active || !!(d && (blocked || d.checking || (!error && (!d.model || !list.length))))}>
              {action}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

/** 模型名里的空格不断行。 */
const hold = (name: string) => name.replace(/ /g, '\u00a0')

function listedOptions(list: Model[], route?: BrainId, versions?: Record<string, string>) {
  const groups = new Map<string, Model[]>([['官方', []]])
  const counts = new Map<string, number>()
  for (const m of list) {
    const external = (route === 'claude' || route === 'dsh') && m.id.includes('/')
    const group = external ? '第三方 · ' + (m.组?.trim() || m.id.split('/')[0]) : '官方'
    if (!groups.has(group)) groups.set(group, [])
    groups.get(group)!.push(m)
    const name = shortName(m, versions)
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  const nodes: ReactNode[] = []
  for (const [label, items] of groups) {
    if (!items.length) continue
    const options = items.map(m => {
      const name = shortName(m, versions)
      const suffix = counts.get(name)! > 1 ? '（' + (m.组id || m.id) + '）' : ''
      return <option key={m.id} value={m.id}>{name}{suffix}</option>
    })
    nodes.push(<optgroup key={label} label={label}>{options}</optgroup>)
  }
  return nodes
}

/** 三步进度：中间那步照主进程定的路线写（#118 R8）；两条连线各自伸缩（R11）。 */
function Progress({ phase, name, route }: { phase?: Transfer['phase']; name?: string; route?: SwitchRoute }) {
  const index = phase === 'connecting' ? 0 : phase === 'handover' ? 1 : 3
  return <div className="brain-progress" data-phase={phase}>
    {['连接 ' + name, route?.中间 ?? '交接对话', '继续写'].flatMap((text, i) => [
      ...(i ? [<i key={'ln' + i} className="ln" />] : []),
      <span key={i} className={i < index ? 'done' : i === index ? 'doing' : ''}>{text}</span>])}
  </div>
}

/** 右上角状态字（#118 R9）：每一阶段从 0 计秒，满 5 秒在「约 X 秒」前加「已 N 秒 /」。 */
export function routeStatus(phase: Transfer['phase'] | undefined, route: SwitchRoute | undefined, now: number): string {
  if (!route || (phase !== 'connecting' && phase !== 'handover')) return ''
  const secs = Math.max(0, Math.floor((now - route.起) / 1000))
  const about = (x: string) => (secs >= 5 ? `已 ${secs} 秒 / ` : '') + `约 ${x} 秒`
  if (phase === 'connecting' || route.阶段 === 'connecting') return '检查登录 · ' + about('2～6')
  if (route.路线 === 2) return '对话很短，马上好'
  if (route.路线 === 5 || route.约 === undefined) return '马上好'
  return (route.路线 === 3 && route.写 ? `改由 ${BRAIN_NAMES[route.写]} 整理` : `${route.轮数} 轮对话`) + ' · ' + about(String(route.约))
}

function useTicking(on: boolean): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!on) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [on])
  return now
}
