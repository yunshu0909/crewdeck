import { took } from '../../shared/command'
import { useEffect, useState, type RefObject } from 'react'
import { CommandMeta, CommandPanel } from './CommandPanel'
import type { CommandAction, CrewdeckApi, TrayStatus, TrayTask, TrayView } from '../../shared/types'
import { effortName, shortName } from './brainChoice'
import { doingParts } from './Timeline'
import { SELF_ROW, selfChecking, selfLive, selfTask } from './selfWork'

const LOOK: Record<TrayStatus, { 标签: string; 类: string }> = {
  在跑: { 标签: '在跑', 类: 'run' },
  跑完: { 标签: '跑完', 类: 'done' },
  没过: { 标签: '没过', 类: 'bad' },
  没跑起来: { 标签: '没跑起来', 类: 'bad' },
  停掉: { 标签: '你停掉了', 类: 'wait' },
  等你回答: { 标签: '等你回答', 类: 'ask' },
  卡住: { 标签: '卡住', 类: 'bad' },
  被打断: { 标签: '重启打断', 类: 'wait' },
  在做: { 标签: '在做', 类: 'run' },
  // #104：排着是派出后到大脑起来之间的十来秒，不是排队等名额，写成老板一看就懂的话
  排着: { 标签: '收到，正在启动', 类: 'wait' },
  等员工定: { 标签: '等员工定', 类: 'wait' },
  做完: { 标签: '做完', 类: 'done' }
}

function taskTime(task: TrayTask, now: number): string {
  if (task.状态 !== '卡住') return took(task.开始, task.结束, now)
  if (!task.卡住于) return '—'
  const days = Math.floor((now - Date.parse(task.卡住于)) / (24 * 60 * 60 * 1000))
  return days >= 1 ? `卡了 ${days} 天` : `卡了 ${took(task.卡住于, undefined, now)}`
}

const clock = (iso: string): string => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function useClock() {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])
  return now
}

export function useTaskTray(api: CrewdeckApi, sel: string | undefined, selNow: RefObject<string | undefined>) {
  // 对话页输入框上方的「手上的活」：主进程按员工现读台账和帮手记录，这里只存最近一次
  const [trays, setTrays] = useState<Record<string, TrayView>>({})
  // 面板只记哪段对话的哪件活，标题和进度始终取这一刻的托盘。
  const [selectedTask, setSelectedTask] = useState<{ who: string; id: number }>()
  const self = sel && trays[sel]?.自己
  const activeTask = sel && selectedTask?.who === sel
    ? selectedTask.id === SELF_ROW ? (self && self.显示 ? selfTask(self, selfWhat(self, Date.now()), true) : undefined) : trays[sel]?.任务.find(t => t.编号 === selectedTask.id)
    : undefined
  useEffect(() => {
    if (selectedTask && !activeTask) setSelectedTask(undefined)
  }, [selectedTask, activeTask])
  async function onCommand(action: CommandAction) {
    if (!sel || !activeTask) return
    const id = await api.command(sel, activeTask.编号, action)
    if (!id || selNow.current !== sel) return
    const view = await api.progress(sel)
    setTrays(m => ({ ...m, [sel]: view }))
    setSelectedTask({ who: sel, id })
  }
  return { trays, setTrays, activeTask, setSelectedTask, onCommand }
}

/** #139 员工自己那一行写在干什么：和普通一轮底部那句同一套写法，没开始做事写核对那句。 */
function selfWhat(w: NonNullable<TrayView['自己']>, now: number): string {
  const live = selfLive(w)
  return (live && doingParts(live, now).what) || selfChecking(w)
}

function TrayHead({ label, tone, name, time, task, open, onClick }: {
  label: string
  tone: string
  name: string
  time: string
  task?: TrayTask
  open?: boolean
  onClick: () => void
}) {
  const command = task?.命令
  const title = command ? `${command.种类} · ${name}` : name
  const action = task ? (open ? '收起' : '展开') + '进度记录' : '打开员工资料'
  return (
    <button type="button" className={command ? 't-head command-row' : 't-head'}
      aria-expanded={open} aria-label={`${title}，${label}，${action}`} onClick={onClick}>
      <span className={`st-tag ${tone}${task?.待验收 ? ' pending' : ''}`}>{label}</span>
      <span className="t-name" title={title}>{command && <span className="t-kind">{command.种类}</span>}{name}</span>
      <span className="t-meta" title={command?.原因}>
        {command ? <CommandMeta task={task} time={time} compact /> : <span>{time}</span>}
      </span>
      <span className="t-chev" aria-hidden="true">›</span>
    </button>
  )
}

export function ProgressTray({ view, selected, onSelect, onOpen, onActivity }: {
  view?: TrayView
  selected?: number
  onSelect: (id?: number) => void
  onOpen: (href: string) => void
  onActivity: (id: string, daily: boolean) => void
}) {
  const [收起, set收起] = useState(false)
  const now = useClock()
  // 主进程已排好台账顺序。正在整理和写日报的员工直接打开资料，不占用台账编号。
  const sorted = view?.任务 ?? []
  const activities = view?.记忆活动 ?? []
  const self = view?.自己?.显示 ? view.自己 : undefined
  const total = sorted.length + activities.length + (self ? 1 : 0)
  if (!total) return null
  const 数 = (s: TrayStatus) => sorted.filter((t) => !t.网络提示 && t.状态 === s && !(t.命令 && s === '被打断')).length
  const working = 数('在做') + activities.length + (self ? 1 : 0)
  const 汇总 = [
    数('等你回答') ? <b key="ask" className="ask">{`等你回答 ${数('等你回答')}`}</b> : null,
    数('卡住') ? <b key="bad" className="bad">{`卡住 ${数('卡住')}`}</b> : null,
    数('没过') ? <b key="fail" className="bad">{`没过 ${数('没过')}`}</b> : null,
    数('没跑起来') ? <b key="error" className="bad">{`没跑起来 ${数('没跑起来')}`}</b> : null,
    数('被打断') ? <span key="cut" className="wait">{`重启打断 ${数('被打断')}`}</span> : null,
    working ? <span key="run">{`在做 ${working}`}</span> : null,
    数('在跑') ? <span key="command">{`在跑 ${数('在跑')}`}</span> : null,
    数('排着') ? <span key="wait">{`正在启动 ${数('排着')}`}</span> : null,
    数('等员工定') ? <span key="employee">{`等员工定 ${数('等员工定')}`}</span> : null
  ].filter(Boolean)
  return (
    <section className={`tray${收起 ? ' collapsed' : ''}`} aria-label="手上的活">
      <div className="tray-head">
        <div className="tray-head-left">
          <span className="tray-title">{`手上的活（${total} 件）`}</span>
          {!!汇总.length && <span className="tray-stat">{汇总.map((bit, i) => <span key={i}>{i > 0 ? ' · ' : ''}{bit}</span>)}</span>}
        </div>
        <button type="button" className="tray-toggle" onClick={() => {
          if (!收起) onSelect()
          set收起(!收起)
        }} aria-expanded={!收起}>
          {收起 ? '展开 ▴' : '收起 ▾'}
        </button>
      </div>
      {!收起 && (
        <div className="tray-body">
          {self && <div className={`t-row self-row${selected === SELF_ROW ? ' open' : ''}`}>
            <TrayHead tone="run" label="在做" name={selfTask(self, selfWhat(self, now)).标题} time={took(self.开始, undefined, Math.max(now, Date.now()))}
              task={selfTask(self, selfWhat(self, now))} open={selected === SELF_ROW} onClick={() => onSelect(selected === SELF_ROW ? undefined : SELF_ROW)} />
          </div>}
          {activities.map(activity => {
            const daily = activity.类型 === '日报'
            return <div key={activity.类型 + activity.员工} className="t-row">
              <TrayHead tone="run" label={daily ? (activity.补写 ? '在补写' : '在写') : '在整理'}
                name={activity.名字 + (daily ? ' · 昨天的日报' : ' · 第一版长期页')}
                time={took(activity.开始, undefined, now)} onClick={() => onActivity(activity.员工, daily)} />
            </div>
          })}
          {sorted.map((task) => {
            const look = LOOK[task.状态]
            const open = selected === task.编号
            const label = task.网络提示 ?? (task.待验收 ? '待验收' : look.标签)
            return (
              <div key={task.编号} className={`t-row${look.类 === 'bad' ? ' is-bad' : task.状态 === '等你回答' ? ' is-ask' : ''}${open ? ' open' : ''}`}>
                <TrayHead label={label} tone={look.类} name={task.标题} time={taskTime(task, now)}
                  task={task} open={open} onClick={() => onSelect(open ? undefined : task.编号)} />
                {task.待验收 && task.验收页 && (
                  <button type="button" className="t-verify" title={task.验收页} onClick={() => onOpen(task.验收页!)}>
                    验收
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

export function ProgressPanel({ task, name, onCommand, onClose, onOpen }: {
  name: string
  onCommand: (action: CommandAction) => Promise<void>
  task: TrayTask
  onClose: () => void
  onOpen: (href: string) => void
}) {
  const now = useClock()
  const model = task.模型 && shortName({ id: task.模型, 名字: task.模型名 || task.模型 })
  const effort = task.思考 && effortName(task.思考)
  const logs = task.记录.toReversed()
  const inLog = logs[0]?.一句 === task.进度
  const records = logs.length ? logs.map((r, i) => (
    <div className="tl-item" key={`${r.时间}-${logs.length - i}`}>
      <time className="tl-time">{clock(r.时间)}</time>
      <span className={i === 0 && inLog ? 't-prog' : undefined}>{r.一句}</span>
    </div>
  )) : <div className="tl-item">还没有进度记录</div>
  if (task.命令) return (
    <CommandPanel task={task} name={name} time={taskTime(task, now)} onAction={onCommand} onClose={onClose}>
      {records}
    </CommandPanel>
  )
  const repeatsResult = logs[0]?.一句 === `做完：${task.进度}`
  return (
    <aside className="progress-panel" aria-label="进度记录">
      <div className="progress-head">
        <div>
          <h2>{task.标题}</h2>
          <div className="progress-meta">
            <span>{task.大脑} · </span>
            {model && <>
              <span className="progress-model" title={model}>{model}</span>
              {effort && <span className="progress-effort" title={effort}> · 思考 {effort}</span>}
              <span> · </span>
            </>}
            <span>{taskTime(task, now)}</span>
          </div>
          {task.验收页 && (
            <button type="button" className="btn primary" onClick={() => onOpen(task.验收页!)}>
              打开验收页 ↗
            </button>
          )}
          {!inLog && !repeatsResult && task.进度 && <div className="t-prog">{task.进度}</div>}
        </div>
        <button type="button" className="round" onClick={onClose} aria-label="关闭进度记录">✕</button>
      </div>
      <div className="tl-box">
        {records}
      </div>
    </aside>
  )
}
