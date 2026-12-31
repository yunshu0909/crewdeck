import { deptNameProblem, samePerson, type Dept, type DeptAction, type DeptMove, type DeptPerson, type DeptReply, type DeptState } from '../../../shared/departments'
import type { CrewdeckApi, EmployeeSummary } from '../../../shared/types'
import { deptOf, deptTabs, NONE } from './model'

// 部门这一块的窗口端（#147）：选中了哪个部门、右边那一页填到哪、底下那句提示。不依赖 React，能直接测。
// 没弄完的每样各留一份，只在这次打开窗口里；记的是「改了什么」，不是整份名单，名册变了照最新的画。

export type DeptPageData = { 类: '部门'; id?: string; 名字: string; 原名: string; 加: DeptMove[]; 减: DeptPerson[]; 找: string; 错?: string; 说?: string }
export type PlanRow = { key: string; 名字: string; 名单: DeptPerson[] }
export type PlanPageData = { 类: '分'; 步: '问' | '等' | '没成' | '看'; 号: number; 发给?: string; 凭据?: string; 人数?: number; 读不出?: number; 原因?: string; 行: PlanRow[]; 坏?: { key: string; 话: string }; 错?: string }
/** 挪：把人换部门没成的那句，再试一次就收掉。 */
export type DeptTip = { 话: string; 撤销?: number; 接着?: string; 知道了?: boolean; 挪?: boolean }
/** 底下那几句各占一格：能撤销的、能接着弄的、要点「知道了」的、普通的，谁也不顶谁。 */
export type TipSlot = '撤销' | '接着' | '知道了' | '话'
const slotOf = (t: DeptTip): TipSlot => t.撤销 !== undefined ? '撤销' : t.接着 ? '接着' : t.知道了 ? '知道了' : '话'
export interface DeskView {
  state: DeptState
  /** 选中的部门；空的是「全部」。 */
  tab: string
  pages: Record<string, DeptPageData | PlanPageData>
  open?: string
  tips: Partial<Record<TipSlot, DeptTip>>
  /** 点名要在名单里看得见的人；每次加一，同一个人再点也算。 */
  see: { id: string; n: number }
  saving: boolean
}
type Api = Pick<CrewdeckApi, 'departments' | 'departmentsAct' | 'departmentsAsk' | 'departmentsDraft' | 'departmentsStop'>

export const PLAN = 'plan'
export const NEW = 'new'
const TIP_MS = 8000

export class DeptDesk {
  view: DeskView = { state: { 存档: '好', 版: 0, 部门: [], 在册: [] }, tab: '', pages: {}, tips: {}, see: { id: '', n: 0 }, saving: false }
  emps: EmployeeSummary[] = []
  private seq = 0
  private times = 0
  private asking = false
  /** 最后一次好好读到的部门；读不出、坏了时给的空名单不算数。 */
  private good: Dept[] = []
  /** 读不出之前选中的部门：读到了再回去。 */
  private was = ''
  private timers: Partial<Record<TipSlot, ReturnType<typeof setTimeout>>> = {}

  constructor(private api: Api, private changed: () => void) {}

  private set(patch: Partial<DeskView>) {
    this.view = { ...this.view, ...patch }
    this.changed()
  }

  /** 分过部门没有：左边那条出不出现。 */
  get rail() { return this.view.state.部门.length > 0 }
  get page() { return this.view.open ? this.view.pages[this.view.open] : undefined }
  get tabs() { return deptTabs(this.view.state, this.emps) }
  nameOf(id: string) { return this.tabs.find(t => t.id === id)?.名字 ?? '' }
  /** 现在这份名单里有没有他。 */
  shows(owner: string) { return !this.view.tab || deptOf(this.view.state, owner) === this.view.tab }
  /** 没弄完、又没开着的。 */
  kept(key: string) { return !!this.view.pages[key] && this.view.open !== key }

  /** 右边那一页照哪份名单填。这会儿读不出就照最后读到的，不当成部门都空了；坏了以后新建是从头来，不照旧的。 */
  book(id?: string): DeptState {
    const { state } = this.view
    if (state.存档 === '好' || (state.存档 === '坏了' && !id)) return state
    // 名册照这会儿的：当时文件夹读不出、现在回来的人要认得出
    const here = (p: DeptPerson) => state.在册.some(x => samePerson(x, p))
    return { ...state, 部门: this.good.map(d => {
      const all = [...d.名单, ...(d.缺 ?? [])]
      return { ...d, 名单: all.filter(here), 缺: all.filter(p => !here(p)) }
    }) }
  }

  /* ── 读 ── */
  async load(): Promise<void> {
    const seq = ++this.seq
    try {
      const state = await this.api.departments()
      if (seq === this.seq) this.take(state)
    } catch {
      // 这次没读到，下次名册变了、回到窗口会再读
    }
  }

  private take(state: DeptState) {
    const before = this.view.state.存档
    // 读不出、坏了时给的是空名单，不当成部门都删了：填到一半的页留着
    const gone = state.存档 !== '好' ? [] : Object.keys(this.view.pages).filter(k => k !== PLAN && k !== NEW && !state.部门.some(d => d.id === k))
    const pages = { ...this.view.pages }
    for (const k of gone) delete pages[k]
    // 名字没动过的页跟着最新的走：别处改了名、撤销了改名，这页不能还写着旧的
    for (const [k, p] of Object.entries(pages)) {
      const now = p.类 === '部门' && state.部门.find(d => d.id === p.id)?.名字
      if (p.类 === '部门' && now && p.名字 === p.原名 && now !== p.原名) pages[k] = { ...p, 名字: now, 原名: now }
    }
    const { 撤销, 接着 } = this.view.tips
    if (撤销 && 撤销.撤销 !== state.版) this.hush('撤销') // 后来又变过，点了也撤不了
    if (接着 && gone.includes(接着.接着!)) this.hush('接着')
    if (state.存档 === '好') {
      this.good = state.部门
      this.hush('知道了')
    }
    this.set({ state, pages, ...(this.view.open && gone.includes(this.view.open) ? { open: undefined } : {}) })
    this.settle()
    if (state.存档 !== '好' && state.存档 !== before) {
      this.tip({ 话: state.存档 === '坏了' ? '部门的记录坏了，员工都在，原来那份留着没动' : '部门的记录这会儿读不出来，员工都在', 知道了: true })
    }
  }

  /** 选中的部门没了、「没分部门」空了：回「全部」。读不出时先看全部，读到了再回原来那个。 */
  settle() {
    const { tab, state } = this.view
    const want = tab || this.was
    this.was = state.存档 === '好' ? '' : want
    const to = this.tabs.some(t => t.id === want) ? want : ''
    if (to !== tab) this.set({ tab: to })
  }

  /* ── 底下的提示 ── */
  tip(tip: DeptTip) {
    const slot = slotOf(tip)
    clearTimeout(this.timers[slot])
    this.set({ tips: { ...this.view.tips, [slot]: tip } })
    if (slot !== '知道了') this.timers[slot] = setTimeout(() => this.hush(slot), TIP_MS)
  }
  hush(slot: TipSlot) {
    clearTimeout(this.timers[slot])
    if (!this.view.tips[slot]) return
    const tips = { ...this.view.tips }
    delete tips[slot]
    this.set({ tips })
  }

  private async act(action: DeptAction): Promise<DeptReply> {
    const seq = ++this.seq
    try {
      const reply = await this.api.departmentsAct(action)
      if (seq === this.seq) this.take(reply.现在)
      return reply
    } catch {
      return { 没成: '没存上，部门还是原来的样子，再试一次', 现在: this.view.state }
    }
  }

  /** 改成了：给一句能撤销的话。什么都没变就不说。 */
  private done(话: string, reply: DeptReply) {
    if (reply.写了) this.tip({ 话, 撤销: reply.现在.版 })
  }

  async undo() {
    const at = this.view.tips.撤销?.撤销
    if (at === undefined) return
    this.hush('撤销')
    const reply = await this.act({ 做: '撤销', 版: at })
    if (reply.没成) this.tip({ 话: reply.没成 })
  }

  /* ── 切部门、选人 ── */
  pick(tab: string) {
    this.leave()
    this.was = '' // 自己换了，之前记着要回去的不算
    this.set({ tab })
  }

  /** 要去看某个人：右边那页让开。部门不跟着换，只有老板自己换才换，不然回一圈话得一次次点回来。 */
  reveal(id: string, see = false) {
    this.leave()
    this.set({ see: { id: see ? id : '', n: this.view.see.n + 1 } })
  }

  /* ── 右边那一页 ── */
  private drop(key: string) {
    const pages = { ...this.view.pages }
    delete pages[key]
    if (this.view.tips.接着?.接着 === key) this.hush('接着')
    this.set({ pages, ...(this.view.open === key ? { open: undefined } : {}) })
  }
  private put(key: string, page: DeptPageData | PlanPageData, open = this.view.open === key) {
    this.set({ pages: { ...this.view.pages, [key]: page }, ...(open ? { open: key } : {}) })
  }

  /** 没弄完就走开：填过东西的留着，给一句能回来的话。 */
  leave() {
    const key = this.view.open
    const page = this.page
    if (!key || !page) return
    const worth = page.类 === '分' ? page.步 === '等' || page.步 === '看' : page.名字.trim() !== page.原名 || this.moved(page)
    if (!worth) return this.drop(key)
    this.set({ open: undefined })
    const 话 = page.类 === '分' ? (page.步 === '等' ? '总管还在分' : '分好的部门还没用上') : page.id ? '部门还没改完' : '新部门还没建完'
    this.tip({ 话, 接着: key })
  }

  resume(key: string) {
    if (!this.view.pages[key]) return
    if (this.view.open !== key) this.leave()
    if (this.view.tips.接着?.接着 === key) this.hush('接着')
    this.set({ open: key })
  }

  openNew(说?: string) {
    if (this.view.pages[NEW]) return this.resume(NEW)
    this.leave()
    this.put(NEW, { 类: '部门', 名字: '', 原名: '', 加: [], 减: [], 找: '', ...(说 ? { 说 } : {}) }, true)
  }

  openEdit(id: string) {
    const d = this.view.state.部门.find(x => x.id === id)
    if (!d) return
    if (this.view.pages[id]) return this.resume(id)
    this.leave()
    this.put(id, { 类: '部门', id, 名字: d.名字, 原名: d.名字, 加: [], 减: [], 找: '' }, true)
  }

  /** 不弄了：填的丢掉；总管还在分就让他停。 */
  cancel() {
    const page = this.page
    if (!page) return
    if (page.类 === '分' && page.步 === '等') void this.api.departmentsStop().catch(() => undefined)
    this.drop(this.view.open!)
  }

  editPage(patch: Partial<Pick<DeptPageData, '名字' | '找'>>) {
    const page = this.page
    if (page?.类 === '部门') this.put(this.view.open!, { ...page, ...patch, ...('名字' in patch ? { 错: undefined } : {}) })
  }

  private dept(id?: string) { return this.book(id).部门.find(d => d.id === id) }

  /** 这一页的人动过没有：取消了又勾回来、人也还在的不算。别处碰巧挪成了一样的，照样算动过。 */
  private moved(page: DeptPageData) {
    const d = this.dept(page.id)
    const inside = (p: DeptPerson) => [...(d?.名单 ?? []), ...(d?.缺 ?? [])].some(x => samePerson(x, p))
    return page.减.length > 0 || page.加.some(p => p.从 !== (page.id ?? null) || !inside(p))
  }

  /** 这一页存下去以后，部门里会有谁。 */
  chosen(page: DeptPageData): DeptPerson[] {
    const now = this.dept(page.id)?.名单 ?? []
    return [...now.filter(p => !page.减.some(x => samePerson(x, p))), ...this.adds(page).filter(p => !now.some(x => samePerson(x, p)))]
  }
  /** 要加的人；本来就在、文件夹这会儿读不出的不算，他的记录原样留着。 */
  private adds(page: DeptPageData) {
    const away = this.dept(page.id)?.缺 ?? []
    return page.加.filter(p => !away.some(x => samePerson(x, p)))
  }

  toggle(p: DeptPerson) {
    const page = this.page
    if (page?.类 !== '部门') return
    const book = this.book(page.id)
    const inside = !!book.部门.find(d => d.id === page.id)?.名单.some(x => samePerson(x, p))
    const want = !this.chosen(page).some(x => samePerson(x, p))
    // 先把他以前那笔划掉，再照他现在在哪记一笔：填到一半他被挪走，也不会又加又减
    const 加 = page.加.filter(x => !samePerson(x, p))
    const 减 = page.减.filter(x => !samePerson(x, p))
    // 取消过又勾回来的也记：明说了要他，之后他被挪走也不能悄悄少了他
    if (want && (!inside || 减.length < page.减.length)) 加.push({ ...p, 从: this.homeOf(p, book) })
    if (!want && inside) 减.push(p)
    this.put(this.view.open!, { ...page, 错: undefined, 加, 减 })
  }

  private homeOf(p: DeptPerson, state = this.view.state) { return state.部门.find(d => d.名单.some(x => samePerson(x, p)))?.id ?? null }

  async save() {
    const key = this.view.open
    const page = this.page
    if (!key || page?.类 !== '部门' || this.view.saving) return
    const name = page.名字.trim()
    const problem = deptNameProblem(name, this.book(page.id).部门.filter(d => d.id !== page.id).map(d => d.名字))
    if (problem) return this.put(key, { ...page, 错: problem })
    this.set({ saving: true })
    const reply = await this.act(page.id
      ? { 做: '改', id: page.id, ...(name !== page.原名 ? { 名字: name } : {}), 原名: page.原名, 加: this.adds(page), 减: page.减, 该有: [...this.chosen(page), ...(this.dept(page.id)?.缺 ?? []).filter(p => !page.减.some(x => samePerson(x, p)))] }
      : { 做: '建', 名字: name, 加: page.加 })
    this.set({ saving: false })
    if (reply.没成) {
      const now = this.view.pages[key]
      if (now?.类 !== '部门') return this.tip({ 话: reply.没成 })
      const 加 = now.加.filter(p => !reply.换人?.includes(p.员工)).map(p => reply.变了?.includes(p.员工) ? { ...p, 从: this.homeOf(p, reply.现在) } : p)
      const 原名 = reply.现在.部门.find(d => d.id === page.id)?.名字 ?? now.原名
      return this.put(key, { ...now, 加, 原名, 错: reply.没成 })
    }
    const here = this.view.open === key
    this.drop(key)
    if (here) this.set({ tab: reply.新的 ?? page.id ?? '' })
    this.settle()
    this.done(page.id ? `「${name}」改好了` : page.加.length ? `建好「${name}」，放进 ${page.加.length} 人` : `建好「${name}」`, reply)
  }

  /** 右键删：带上打开菜单那一刻的它，后来变过就不删；开着的别的页不动。那一页里删：删这一页的。 */
  async remove(seen?: Dept) {
    const page = !seen && this.page?.类 === '部门' ? this.page : undefined
    const d = seen ?? this.book(page?.id).部门.find(x => x.id === page?.id)
    if (!d || this.view.saving) return
    const key = page ? this.view.open! : ''
    this.set({ saving: true })
    const reply = await this.act({ 做: '删', id: d.id, 原名: page?.原名 ?? d.名字, 名单: d.名单 })
    this.set({ saving: false })
    if (reply.没成) {
      const now = this.view.pages[key]
      const 原名 = reply.现在.部门.find(x => x.id === d.id)?.名字
      return now?.类 === '部门' ? this.put(key, { ...now, ...(原名 ? { 原名 } : {}), 错: reply.没成 }) : this.tip({ 话: reply.没成 })
    }
    this.done(d.名单.length && this.rail ? `删掉了「${d.名字}」，${d.名单.length} 个人在「没分部门」` : `删掉了「${d.名字}」`, reply)
  }

  /** 按下、打开菜单那一刻的他：是谁、在哪。松手时对不上就不算，不会落到同名的新人身上。 */
  who(owner: string): DeptMove | undefined {
    const p = this.view.state.在册.find(x => x.员工 === owner)
    return p && { ...p, 从: this.homeOf(p) }
  }

  /** 拖过去、右键换过去。 */
  async move(who: DeptMove | undefined, to: string) {
    this.forget()
    if (!who) return this.failed('他的文件夹这会儿读不出来，没换成')
    if (deptOf(this.view.state, who.员工) === to) return
    const name = this.nameOf(to)
    const reply = await this.act({ 做: '挪', 人: who, 到: to })
    if (reply.没成) return this.failed(reply.没成)
    this.done(`${this.emps.find(e => e.id === who.员工)?.名字 ?? who.员工} 放到「${name}」了`, reply)
  }

  /** 换部门没成。上一次成了的还能撤销、还挂着，就说清没成的是这一次。 */
  private failed(话: string, again = `这次没放成：${话}`) { this.tip({ 话: this.view.tips.撤销 ? again : 话, 挪: true }) }
  /** 又动手换了：上次没成的那句收掉，别的提示不动。 */
  forget() { if (this.view.tips.话?.挪) this.hush('话') }
  /** 往部门那边拖，没放进去。 */
  missed() { this.failed('没放进去，拖到部门名字上，亮了再松手', '这次没放进去，拖到部门名字上，亮了再松手') }
  /** 拖到一半，他换了部门，或者部门多了少了。 */
  shifted() {
    if (this.view.state.存档 !== '好') return // 读不出来另有一句说了
    this.tip({ 话: `部门刚才变过，没放进去${this.rail ? '，再拖一次' : ''}`, 挪: true })
  }

  /** 拖着的这个人还是不是按下时那样：同一个人、在同一个部门、部门也还是那几个。 */
  same(who: DeptMove | undefined, tabs: string) {
    const now = who && this.who(who.员工)
    return tabs === this.order && (!who || (!!now && samePerson(now, who) && now.从 === who.从))
  }
  get order() { return this.view.state.部门.map(d => d.id).join('\n') }

  /** 部门换先后：放到谁前面，null 是最后。 */
  async sort(id: string, before: string | null) {
    const was = this.view.state
    const rest = was.部门.filter(d => d.id !== id)
    const at = before === null ? rest.length : rest.findIndex(d => d.id === before)
    const it = was.部门.find(d => d.id === id)
    // 松手马上是新顺序，再去存；没存上就退回原来的
    const mine = it && at >= 0 ? { ...was, 部门: [...rest.slice(0, at), it, ...rest.slice(at)] } : was
    this.set({ state: mine })
    const reply = await this.act({ 做: '排', id, 前: before })
    if (!reply.没成) return
    if (this.view.state === mine) this.set({ state: was })
    this.tip({ 话: reply.没成 })
  }

  /* ── 第一次分 ── */
  /** 点「分部门」：有没弄完的接着弄；能让总管先分就分，不能就自己建。 */
  async first() {
    if (this.view.pages[PLAN]) return this.resume(PLAN)
    if (this.view.pages[NEW]) return this.resume(NEW)
    if (this.asking) return
    if (!this.view.state.在册.length) return this.tip({ 话: '还没有员工可以分' })
    await this.askChief()
  }

  private async askChief() {
    this.asking = true
    const ask = await this.api.departmentsAsk().catch(() => undefined)
    this.asking = false
    if (!ask?.能) return this.openNew(ask?.原因 ?? '总管这会儿用不了，先自己分')
    const { 人数, 读不出 } = ask
    if (ask.直接) return this.start(ask.凭据, 人数)
    this.leave()
    this.put(PLAN, { 类: '分', 步: '问', 号: ++this.times, 发给: ask.发给, 凭据: ask.凭据, 人数, 读不出, 行: [] }, true)
  }

  async again() {
    this.drop(PLAN)
    await this.askChief()
  }

  async start(凭据: string, 人数?: number) {
    const 号 = ++this.times
    if (this.view.open !== PLAN) this.leave()
    this.put(PLAN, { 类: '分', 步: '等', 号, 人数, 行: [] }, true)
    const r = await this.api.departmentsDraft(凭据).catch(() => ({ 成: false as const, 原因: '总管这次没回话', 停了: false }))
    // 已经自己开始建、先不分、或又点了一次：晚到的不管
    const now = this.view.pages[PLAN]
    if (now?.类 !== '分' || now.号 !== 号) return
    if (!r.成 && r.停了) return this.drop(PLAN)
    const away = this.view.open !== PLAN
    this.put(PLAN, r.成 ? { 类: '分', 步: '看', 号, 行: r.部门.map(d => ({ key: `r${++this.times}`, ...d })) } : { 类: '分', 步: '没成', 号, 原因: r.原因, 行: [] })
    if (away) this.tip({ 话: r.成 ? '总管分好部门了' : '总管没分成部门', 接着: PLAN })
  }

  /** 不等总管了，自己建。 */
  self() {
    this.cancel()
    this.openNew()
  }

  private plan(change: (p: PlanPageData) => Partial<PlanPageData>) {
    const p = this.view.pages[PLAN]
    if (p?.类 === '分') this.put(PLAN, { ...p, 坏: undefined, 错: undefined, ...change(p) })
  }
  planName(key: string, 名字: string) { this.plan(p => ({ 行: p.行.map(r => (r.key === key ? { ...r, 名字 } : r)) })) }
  planMove(who: DeptPerson, key: string) {
    this.plan(p => ({ 行: p.行.map(r => ({ ...r, 名单: [...r.名单.filter(x => !samePerson(x, who)), ...(r.key === key ? [who] : [])] })) }))
  }
  planAdd(): string {
    const key = `r${++this.times}`
    this.plan(p => {
      let 名字 = '新部门'
      for (let i = 2; p.行.some(r => r.名字.trim() === 名字); i++) 名字 = `新部门 ${i}`
      return { 行: [...p.行, { key, 名字, 名单: [] }] }
    })
    return key
  }
  /** 这会儿名册里还在的人；总管漏掉的、后来新招的都算没分部门。 */
  planLeft(p: PlanPageData) { return this.view.state.在册.filter(x => !p.行.some(r => r.名单.some(y => samePerson(x, y)))) }

  async usePlan() {
    const p = this.view.pages[PLAN]
    if (p?.类 !== '分' || p.步 !== '看' || this.view.saving) return
    const here = this.view.state.在册
    // 没放人的那一行不建，也不挑它的名字
    const rows = p.行.map(r => ({ ...r, 名单: r.名单.filter(x => here.some(y => samePerson(x, y))) })).filter(r => r.名单.length)
    if (!rows.length) return this.plan(() => ({ 错: '一个部门都没放人' }))
    for (const [i, r] of rows.entries()) {
      const 话 = deptNameProblem(r.名字, rows.slice(0, i).map(x => x.名字))
      if (话) return this.plan(() => ({ 坏: { key: r.key, 话 } }))
    }
    this.set({ saving: true })
    const reply = await this.act({ 做: '分好', 部门: rows.map(r => ({ 名字: r.名字.trim(), 名单: r.名单 })) })
    this.set({ saving: false })
    if (reply.没成) return this.plan(() => ({ 错: reply.没成! }))
    this.drop(PLAN)
    this.set({ tab: '' })
    this.done(`分成了 ${reply.现在.部门.length} 个部门`, reply)
  }
}

export { NONE }
