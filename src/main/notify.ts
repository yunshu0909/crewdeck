import fs from 'node:fs'
import path from 'node:path'
import type { NotifySettings, TurnOutcome } from '../shared/types'
import { rootKey, type Place } from './paths'

// 通知、没看的点、程序坞数字（设计规范 10 节）。只管「该不该、记下谁没看」，真弹通知、改程序坞由调用方给的两个口子做
// （测试模式下写进记录文件），这里不碰 Electron，单元测试可以直接调。

const FILE = '没看.json'

export type NotifyKind = '问了你' | '做完了' | '出错'

export interface Shown {
  员工: string
  种类: NotifyKind
  标题: string
  正文: string
}

export interface NotifyDeps {
  place: Place
  /** 现在的通知开关（每次现读，你在设置里改了马上算数）。 */
  settings: () => NotifySettings
  /** 员工的名字（标题用）。 */
  nameOf: (id: string) => string
  /** 真弹一条系统通知；点了它调 onClick。 */
  show: (n: Shown, onClick: () => void) => void
  /** 名册里现在有没有这个员工（数字和名单只算有的：移走、改名的不留一个清不掉的点）。 */
  exists?: (id: string) => boolean
  /** 改程序坞上的数字（0 就是不显示）。 */
  badge: (n: number) => void
  /** 没看的名单变了：推给窗口。 */
  changed: (ids: string[]) => void
  /** 点了通知：窗口回到前面、跳到那位员工。 */
  open: (id: string) => void
}

/** 通知正文：压成一行，最多 120 个字。 */
export function clip(text: string, max = 120): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return Array.from(one).length > max ? `${Array.from(one).slice(0, max - 1).join('')}…` : one
}

export class Notifier {
  private unseen: Set<string>
  /** 窗口在看谁、窗口在不在前面。 */
  private viewing: { id?: string; focused: boolean } = { focused: false }

  constructor(private d: NotifyDeps) {
    this.unseen = new Set(this.read())
  }

  private read(): string[] {
    try {
      const all = JSON.parse(fs.readFileSync(path.join(this.d.place.state, FILE), 'utf8')) as Record<string, unknown>
      const key = rootKey(this.d.place)
      const mine = Object.hasOwn(all, key) ? all[key] : undefined
      return Array.isArray(mine) ? mine.filter((x): x is string => typeof x === 'string') : []
    } catch {
      return [] // 没有或坏了：当没有没看的
    }
  }

  private save(): void {
    try {
      let all: Record<string, unknown> = {}
      try {
        const o = JSON.parse(fs.readFileSync(path.join(this.d.place.state, FILE), 'utf8')) as unknown
        if (o && typeof o === 'object' && !Array.isArray(o)) all = o as Record<string, unknown>
      } catch {
        all = {}
      }
      const key = rootKey(this.d.place)
      fs.mkdirSync(this.d.place.state, { recursive: true })
      const target = path.join(this.d.place.state, FILE)
      const tmp = `${target}.${process.pid}.${Date.now()}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries([...Object.entries(all).filter(([k]) => k !== key), [key, [...this.unseen]]])))
      fs.renameSync(tmp, target)
    } catch {
      // 记不下：这次打开期间照样显示，重开后点没了
    }
  }

  /** 没看的员工（窗口打开时取一次）。 */
  list(): string[] {
    return [...this.unseen].filter((id) => !this.d.exists || this.d.exists(id))
  }

  /** 你正看着它：窗口在前面、选中的是它。 */
  private watching(id: string): boolean {
    return this.viewing.focused && this.viewing.id === id
  }

  private refresh(): void {
    this.d.badge(this.d.settings().程序坞 ? this.list().length : 0)
    this.d.changed(this.list())
  }

  /** 窗口告诉主进程在看谁、窗口在不在前面；看着的那位清掉没看。 */
  setViewing(id: string | undefined, focused: boolean): void {
    this.viewing = { ...(id ? { id } : {}), focused }
    if (id && focused && this.unseen.delete(id)) {
      this.save()
      this.refresh()
    } else this.d.badge(this.d.settings().程序坞 ? this.list().length : 0) // 开关变了也跟着
  }

  /** 设置里的开关变了：程序坞数字跟着。 */
  settingsChanged(): void {
    this.d.badge(this.d.settings().程序坞 ? this.list().length : 0)
  }

  /** 员工说了新的话、挂出卡：你没在看它就记没看。 */
  touched(id: string): void {
    if (this.watching(id) || this.unseen.has(id)) return
    this.unseen.add(id)
    this.save()
    this.refresh()
  }

  /** 这员工没了（入职前的同名、删了）：清掉它的没看。 */
  forget(id: string): void {
    if (this.unseen.delete(id)) {
      this.save()
      this.refresh()
    }
  }

  /** 要不要弹、弹什么：照开关；你正看着它不弹。 */
  private pop(id: string, 种类: NotifyKind, 正文: string): void {
    if (this.watching(id)) return
    const s = this.d.settings()
    if (!s[种类]) return
    this.d.show({ 员工: id, 种类, 标题: this.d.nameOf(id), 正文: clip(正文) }, () => this.d.open(id))
  }

  /** 一轮干完：照结果弹（被你停下的不弹）。last 是它最后说的那句。 */
  turnEnded(id: string, outcome: TurnOutcome, last: string | undefined): void {
    // 你点了停下（它不理、到点被关掉的也是你停的）：不弹
    if (outcome.结果 === '被你停下' || outcome.一句 === '停不下来，关掉了大脑') return
    this.touched(id)
    if (outcome.结果 === '问了你') this.pop(id, '问了你', last ?? '它问了你一句')
    else if (outcome.结果 === '出错停住') this.pop(id, '出错', `出错停住了：${outcome.一句 ?? ''}`)
    else this.pop(id, '做完了', last ?? '做完了')
  }

  /** 挂出一张要你确认的卡（大脑正式问的、要你允许的）。 */
  asked(id: string, what: string): void {
    this.touched(id)
    this.pop(id, '问了你', what)
  }
}
