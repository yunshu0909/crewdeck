import fs from 'node:fs'
import path from 'node:path'
import { rootDirs, type Place } from './paths'
import { parseChangelog, planWhatsNew, 最多几版, type 更新卡, type 版本记录 } from '../shared/whats-new'

// 更新内容（#113）：启动时就读好打包带进来的更新日志、判定要不要弹卡（随主窗口首帧一起出）。
// 「上次看过更新内容的版本」记在状态目录的 更新内容.json；关卡（任何一种关法）时页面叫 handle('seen') 记下当前版。

const FILE = '更新内容.json'
// 本件自己写记录时的临时文件：更新内容.json.<进程号>.<时间>.tmp（新装首次写到一半退出会留下它，不算「用过 Crewdeck」）
const OWN_TMP = /^更新内容\.json\.\d+\.\d+\.tmp$/
// Electron 启动时自己建的目录、这件自己的记录和临时文件：不算「用过 Crewdeck」
const notUse = (name: string) => name === 'electron' || name === FILE || OWN_TMP.test(name)

const missing = (e: unknown) => (e as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'

/** 目录里有没有算数的东西；目录不存在算没有，系统读失败给 undefined（分不清）。 */
const listed = (dir: string, skip: (name: string) => boolean = () => false): boolean | undefined => {
  try {
    return fs.readdirSync(dir).some((name) => !name.startsWith('.') && !skip(name))
  } catch (e) {
    return missing(e) ? false : undefined
  }
}

/** 上次看过：'none' 文件不存在或内容坏了（当没记过）；'unknown' 系统读失败（这次别判断、别回写）。 */
type Seen = { v: string } | 'none' | 'unknown'

export class WhatsNew {
  private readonly records: 版本记录[]
  private card: 更新卡 | undefined
  private readonly on: boolean

  /** file：程序目录上两级的 更新日志.md（开发时是代码仓里那份，打包后是 pack-app 复制进应用的那份）。 */
  constructor(private readonly place: Place, private readonly version: string, file: string, opts: { test: boolean }) {
    const source = (opts.test && process.env.CREWDECK_TEST_CHANGELOG) || file
    let text = ''
    try {
      text = fs.readFileSync(source, 'utf8')
    } catch {
      // 读不出：不弹，设置里列空
    }
    this.records = parseChangelog(text)
    // 测试模式默认不弹（别的窗口测试都有员工，会被卡挡住）；要测它的设 CREWDECK_WHATS_NEW=1
    this.on = !opts.test || process.env.CREWDECK_WHATS_NEW === '1'
    if (!this.on) return
    const last = this.seen()
    const old = last === 'none' ? this.oldUser() : true
    // 记录读不出（系统错）或分不清新老用户：这次不弹也不回写，留着原记录等下次能读再判断
    if (last === 'unknown' || old === undefined) return
    const plan = planWhatsNew({ 记录: this.records, 当前: version, 上次: last === 'none' ? undefined : last.v, 老用户: old })
    this.card = plan.卡
    if (plan.记下) this.remember()
  }

  /** 已有员工或 Crewdeck 自己的状态；有一处读失败又没在另一处找到：undefined（分不清）。 */
  private oldUser(): boolean | undefined {
    const employees = listed(rootDirs(this.place.root).employees)
    if (employees) return true
    const state = listed(this.place.state, notUse)
    if (state) return true
    return employees === undefined || state === undefined ? undefined : false
  }

  /** 页面的口：不带参数取这次要弹的卡（没有给空）；'seen' 记下当前版、以后不再弹。 */
  handle(action: unknown): 更新卡 | undefined {
    if (action !== 'seen') return this.card
    if (this.card) this.remember()
    this.card = undefined
    return undefined
  }

  /** 设置「关于」：能读到的最近 5 版。 */
  recent(): 版本记录[] {
    return this.records.slice(0, 最多几版)
  }

  private seen(): Seen {
    let text: string
    try {
      text = fs.readFileSync(path.join(this.place.state, FILE), 'utf8')
    } catch (e) {
      return missing(e) ? 'none' : 'unknown'
    }
    try {
      const v = (JSON.parse(text) as { 上次看过?: unknown } | null)?.上次看过
      return typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v) ? { v } : 'none'
    } catch {
      return 'none'
    }
  }

  private remember(): void {
    const target = path.join(this.place.state, FILE)
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`
    try {
      fs.mkdirSync(this.place.state, { recursive: true })
      fs.writeFileSync(tmp, JSON.stringify({ 上次看过: this.version }, null, 2))
      fs.renameSync(tmp, target)
    } catch {
      // 记不下：下次启动再弹一次，不挡别的；临时文件也删不掉就留着（判断新老用户时不算它）
      try {
        fs.rmSync(tmp, { force: true })
      } catch {
        // 留着
      }
    }
  }
}
