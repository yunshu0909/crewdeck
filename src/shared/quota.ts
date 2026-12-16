// 额度页（问题池 #62）：主进程查到的样子和页面上怎么写。规则正本是任务材料里的定稿和计划 R1–R12；
// 这里只放纯函数，页面和测试共用。时间一律北京时间。

/** 一个额度窗口：剩多少（0–100，可以带小数，显示时取整）、几点刷新（毫秒；不知道就不写）。 */
export interface 额度窗口 {
  名: string
  /** 窗口多长（分钟），只用来排序：短的在前（5 小时在每周前面）。 */
  长?: number
  剩: number
  刷新于?: number
}

/** 有数的卡：档位标签、窗口、来源（Claude Code 是干活时顺带报的，其余是打开页面时查的）、什么时候的数。 */
export interface 有数卡 {
  状态: '有数'
  档位?: string
  窗口: 额度窗口[]
  来源: '干活时报' | '查的'
  时刻: number
}

/** 一家一张卡。没装：页面不画；不查：DeepSeek 那条灰条（它按套餐或按量算，Crewdeck 不查它的额度）。 */
export type 额度卡 =
  | 有数卡
  | { 状态: '没登录'; 怎么登: string }
  | { 状态: '查不到'; 为什么: string; 作废旧数?: true }
  | { 状态: '还没报过' }
  | { 状态: '离线' }
  | { 状态: '不查'; 计费: DeepSeek计费 }
  | { 状态: '没装' }

/** 打开额度页时主进程先告诉页面：先画哪张卡（还没有就不画），要不要后台去问官方程序。 */
export interface 额度预览 {
  卡?: 额度卡
  更新: boolean
  /** 这一家正在后台查（这次运行里已起了程序、还没结束）：从几点开始的。页面切回来按它接着算进度条和 10 秒。 */
  查询起点?: number
}

export type 额度脑 = 'claude' | 'codex' | 'agy' | 'dsh'
export const 额度脑们: 额度脑[] = ['claude', 'codex', 'agy', 'dsh']

export const 还没报过的话 = '还没干过活，员工用 Claude Code 干一次活后会顺带报上来'

/** DeepSeek Harness 的计费由它桌面版配置的默认供应商决定。 */
export type DeepSeek计费 = 'Token Plan' | 'Coding Plan' | '按量' | '千帆按量' | '不知道'

/** R1 显示的剩余：夹在 0–100，往下取整（和颜色一致：19.6 写 19、是橙的）；大于 0 不到 1 写「<1」，不写成像用完了的 0。 */
export function 显示剩(剩: number): string {
  // 先去掉浮点误差（100 − 30.000000000000004 不该变成 69）
  const v = Math.min(100, Math.max(0, Math.round(剩 * 1e6) / 1e6))
  if (v > 0 && v < 1) return '<1'
  return String(Math.floor(v))
}

/** R1 颜色级别按原值：剩 ≤ 0 用完（红）、不到 20 快用完（橙）、其余正常。 */
export function 级别(剩: number): '正常' | '快用完' | '用完' {
  if (剩 <= 0) return '用完'
  if (剩 < 20) return '快用完'
  return '正常'
}

const PARTS = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23'
})
const WEEK: Record<string, string> = { Mon: '一', Tue: '二', Wed: '三', Thu: '四', Fri: '五', Sat: '六', Sun: '日' }

function partsOf(ms: number) {
  const p = Object.fromEntries(PARTS.formatToParts(new Date(ms)).map((x) => [x.type, x.value]))
  return { 日: `${p.year}-${p.month}-${p.day}`, 月日: `${Number(p.month)}/${Number(p.day)}`, 周: `周${WEEK[p.weekday ?? ''] ?? ''}`, 钟点: `${p.hour}:${p.minute}` }
}

/** 北京时间 HH:MM。 */
export function 钟点(ms: number): string {
  return partsOf(ms).钟点
}

/** 北京时间：和现在同一天写「HH:MM」，别的天写「M/D HH:MM」（关于页「几点查过」也用这个写法）。 */
export function 时刻文案(ms: number, now: number): string {
  const t = partsOf(ms)
  return t.日 === partsOf(now).日 ? t.钟点 : `${t.月日} ${t.钟点}`
}

/** 离北京时间下一个零点还有几毫秒（北京不用夏令时，固定 +8）。 */
export function 到北京明天(ms: number): number {
  const day = 24 * 60 * 60_000
  return day - ((ms + 8 * 60 * 60_000) % day + day) % day
}

/** R2 刷新时间：和现在同一天写「今天 HH:MM」，别的天写「M/D 周X HH:MM」。 */
export function 刷新文案(ms: number, now: number): string {
  const t = partsOf(ms)
  if (t.日 === partsOf(now).日) return `今天 ${t.钟点}`
  return `${t.月日} ${t.周} ${t.钟点}`
}

/** 页面上一个窗口怎么画：剩（显示的字；null 是不知道）、条宽（0–100）、颜色级别、刷新那行。
 *  R3 刷新时间已经过了：不猜剩多少，空条。Claude 的旧数写「已过刷新时间，等下次干活时报」；
 *  当场查的（页面开着跨过了刷新时刻）写「已过刷新时间，下次打开再查」。 */
export function 显示窗口(
  w: 额度窗口,
  now: number,
  来源: 有数卡['来源'] = '干活时报'
): { 名: string; 剩: string | null; 宽: number; 级别: '正常' | '快用完' | '用完'; 刷新: string } {
  if (w.刷新于 !== undefined && w.刷新于 <= now) {
    return { 名: w.名, 剩: null, 宽: 0, 级别: '正常', 刷新: 来源 === '查的' ? '已过刷新时间，下次打开再查' : '已过刷新时间，等下次干活时报' }
  }
  const lv = 级别(w.剩)
  const when = w.刷新于 === undefined ? '' : 刷新文案(w.刷新于, now)
  const 刷新 = !when ? '' : lv === '用完' ? `已用完 · ${when} 恢复` : `${when} 刷新`
  return { 名: w.名, 剩: 显示剩(w.剩), 宽: Math.min(100, Math.max(0, w.剩)), 级别: lv, 刷新 }
}

/** R4 卡片底部来源行；不是今天的数带上日期。 */
export function 来源行(c: Pick<有数卡, '来源' | '时刻'>, now: number): string {
  const t = partsOf(c.时刻)
  const when = t.日 === partsOf(now).日 ? t.钟点 : `${t.月日} ${t.钟点}`
  return c.来源 === '干活时报' ? `${when} 干活时报 · 非实时` : `${when} 查的`
}

/** 缓存里的窗口名有重的（旧版存盘丢过组名，或两组译成同名）：分不清哪行是哪组，不能直接当新数用。 */
export function 窗口名重了(c: 额度卡): boolean {
  return c.状态 === '有数' && new Set(c.窗口.map((w) => w.名)).size !== c.窗口.length
}

/** 有旧数、后台正在更新时卡底那行；不是今天的数带上日期。 */
export function 更新中文案(时刻: number, now: number): string {
  const t = partsOf(时刻)
  const when = t.日 === partsOf(now).日 ? t.钟点 : `${t.月日} ${t.钟点}`
  return `上次查于 ${when} · 更新中`
}

/** 这份旧数还能不能看：至少一个窗口没到刷新时间（不知道刷新时间的算能看）。 */
export function 旧数还能看(c: 额度卡, now: number): c is 有数卡 {
  return c.状态 === '有数' && c.窗口.some((w) => w.刷新于 === undefined || w.刷新于 > now)
}

/** 这份数一个窗口都还没到刷新时间（不知道刷新时间的算没到）：只有这样才 10 分钟内不重查；
 *  有一个窗口到点了（比如 5 小时额度恢复了、周额度还没），就照 60 秒重查，免得恢复了还看不到。 */
export function 数都还新(c: 额度卡, now: number): c is 有数卡 {
  return c.状态 === '有数' && c.窗口.every((w) => w.刷新于 === undefined || w.刷新于 > now)
}

/** R6 Codex 窗口名按窗口长度（分钟）；没报长度写「额度」。 */
export function codex窗口名(mins: number | undefined): string {
  if (mins === undefined || !Number.isFinite(mins) || mins <= 0) return '额度'
  if (mins === 300) return '5 小时'
  if (mins === 10080) return '每周'
  if (mins > 0 && mins % 1440 === 0) return `${mins / 1440} 天`
  if (mins > 0 && mins % 60 === 0) return `${mins / 60} 小时`
  return `${mins} 分钟`
}

const CODEX_PLANS: Record<string, string> = { prolite: 'Pro Lite', plus: 'Plus', pro: 'Pro', free: '免费档' }

/** R6 Codex 档位：认得的写好看的名字，其余首字母大写原样。 */
export function codex档位(plan: unknown): string | undefined {
  if (typeof plan !== 'string' || !plan.trim()) return undefined
  const p = plan.trim()
  return CODEX_PLANS[p.toLowerCase()] ?? p.charAt(0).toUpperCase() + p.slice(1)
}
