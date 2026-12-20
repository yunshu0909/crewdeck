import type { BrainEvent } from './brains/types'
import { plainLine } from '../shared/outcome'
import type { SelfWork, TrayRecord } from '../shared/types'

/**
 * #139：后台活交回后员工自己那一轮（内部轮）还没对老板开口时，记下他在跑哪一步、写过哪些「进度：」，
 * 给对话底部那句和「手上的活」里员工自己那一行用。内部轮的原话照旧只进 内部轮.jsonl，这里只留打过码的步骤名和进度句。
 */
const PROGRESS = /^\s*进度[:：]\s*(.+?)\s*$/
const KEEP = 50

interface State {
  开始: number
  件数: number
  步数: number
  running?: { itemId: string } & NonNullable<SelfWork['在跑']>
  刚做完?: SelfWork['刚做完']
  进度?: string
  进度在第?: number
  记录: TrayRecord[]
  timer?: NodeJS.Timeout
}

export const SELF_WORK_SHOW_MS = 20_000

export class InternalWork {
  /** 这一行要变了（出现、换步骤、消失）：托盘重推一次。 */
  changed?: (id: string) => void
  private all = new Map<string, State>()

  constructor(private now = () => Date.now(), private showMs = () => Number(process.env.CREWDECK_TEST === '1' && process.env.CREWDECK_SELF_WORK_MS) || SELF_WORK_SHOW_MS) {}

  start(id: string): void {
    this.drop(id)
    const state: State = { 开始: this.now(), 件数: 0, 步数: 0, 记录: [] }
    state.timer = setTimeout(() => this.changed?.(id), this.showMs())
    state.timer.unref?.()
    this.all.set(id, state)
  }

  /** 这一轮交给员工的后台活和命令结果条数（取后台资料时才知道）。 */
  count(id: string, delivered?: { tasks: unknown[]; commands: unknown[] }): void {
    const state = this.all.get(id)
    if (!state || !delivered) return
    state.件数 = delivered.tasks.length + delivered.commands.length
    this.changed?.(id)
  }

  see(id: string, e: BrainEvent, scrub: (text: string) => string): void {
    const state = this.all.get(id)
    if (!state) return
    const now = this.now()
    if (e.t === 'step-start') {
      state.步数++
      state.running = { itemId: e.itemId, 种类: e.种类, 标题: scrub(e.标题), 开始: now, 第: state.步数 }
    } else if (e.t === 'step-output') {
      const last = e.text.trim().split('\n').at(-1)
      if (state.running?.itemId !== e.itemId || !last) return
      state.running.最后一行 = scrub(last).slice(0, 120)
    } else if (e.t === 'step-end') {
      const done = state.running?.itemId === e.itemId ? state.running : undefined
      if (done) state.running = undefined
      state.刚做完 = { 种类: e.种类, 标题: scrub(e.标题), 结束: now, ...(e.结果 ? { 结果: e.结果 } : {}), ...(done ? { 第: done.第 } : {}) }
    } else if (e.t === 'say') {
      const lines = e.text.split('\n').map(line => PROGRESS.exec(line)?.[1]).filter((line): line is string => !!line)
      if (!lines.length) return
      for (const line of lines) {
        state.进度 = plainLine(scrub(line))
        state.记录.push({ 时间: new Date(now).toISOString(), 一句: state.进度 })
      }
      state.记录.splice(0, Math.max(0, state.记录.length - KEEP))
      state.进度在第 = state.步数
    } else return
    this.changed?.(id)
  }

  /** 这一轮结束了，或员工开口了（转成普通一轮）。 */
  end(id: string): void {
    if (this.drop(id)) this.changed?.(id)
  }

  view(id: string, 名字: string, 大脑: string): SelfWork | undefined {
    const s = this.all.get(id)
    if (!s) return undefined
    const 开始 = new Date(s.开始).toISOString()
    const first = { 时间: 开始, 一句: s.件数 ? `在核对交回的 ${s.件数} 件` : '在看后台的活' }
    const { itemId: _, ...running } = s.running ?? { itemId: '' }
    return {
      名字, 大脑, 开始, 件数: s.件数, 显示: this.now() - s.开始 >= this.showMs(), 步数: s.步数,
      ...(s.running ? { 在跑: running as NonNullable<SelfWork['在跑']> } : {}),
      ...(s.刚做完 ? { 刚做完: s.刚做完 } : {}),
      ...(s.进度 ? { 进度: s.进度, 进度在第: s.进度在第 ?? 0 } : {}),
      记录: [first, ...s.记录]
    }
  }

  private drop(id: string): boolean {
    const old = this.all.get(id)
    if (!old) return false
    clearTimeout(old.timer)
    this.all.delete(id)
    return true
  }
}
