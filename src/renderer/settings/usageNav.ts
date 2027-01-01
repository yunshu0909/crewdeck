import { 挪月 } from '../../shared/staff'
import type { 用量查询, 用量页 } from '../../shared/usage'

// 「用量」页现在看哪一段、哪一天、谁（#167 从 UsageTab 拿出来，好单独测）。三条规矩：
// - 点什么都按屏幕上正显示的那一页算，不按还没回来的那次算；
// - 最后一次点的算数，早先的结果回来了也不用；
// - 没读成时旧的一页留着；下次刷新接着读最后点的那个，这之前又点了别的，就照上面两条算。

const DAY_MS = 24 * 60 * 60 * 1000

export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number)
  const dt = new Date(Date.UTC(y!, m! - 1, d!) + n * DAY_MS)
  const pad = (x: number) => String(x).padStart(2, '0')
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`
}

interface View {
  byMonth: boolean
  /** 按月看时是哪个月。 */
  month?: string
  /** 近 30 天的末日。 */
  end?: string
  /** 选中哪天；按月时空着就是整个月。 */
  day?: string
  open?: string
  /** 范围跟着今天走：刷新时不点名末日或月份，跨日、跨月自动换。翻到以前、按月点了某一天就不跟。 */
  followEnd: boolean
  /** 选中的那天跟着今天走：点昨天或更早只换详情，范围照样跟今天。 */
  followDay: boolean
}

export interface UsageNav {
  refresh(): Promise<void>
  setMode(byMonth: boolean): Promise<void>
  pick(day: string): Promise<void>
  wholeMonth(): Promise<void>
  flip(dir: -1 | 1): Promise<void>
  openPerson(身份: string): Promise<void>
}

export function usageNav(ask: (q: 用量查询) => Promise<用量页>, show: (r: { page: 用量页 } | { err: string }) => void): UsageNav {
  let page: 用量页 | undefined
  /** 屏幕上这一页。 */
  let shown: View = { byMonth: false, followEnd: true, followDay: true }
  /** 最后一次要的；读成了就变成 shown，没读成留着给下次刷新。 */
  let want = shown
  let seq = 0

  const query = (v: View, refresh: boolean): 用量查询 => ({
    ...(v.byMonth ? { 按月: true, ...(v.month && !(refresh && v.followEnd) ? { 月份: v.month } : {}) } : v.end && !(refresh && v.followEnd) ? { 范围末: v.end } : {}),
    ...(v.day && !(refresh && v.followDay) ? { 选中日: v.day } : {}),
    ...(v.open ? { 展开员工: v.open } : {})
  })

  const pull = async (v: View, refresh = false): Promise<void> => {
    want = v
    const id = ++seq
    try {
      const r = await ask(query(v, refresh))
      if (id !== seq) return
      page = r
      shown = {
        byMonth: v.byMonth,
        ...(r.月份 ? { month: r.月份 } : { end: r.范围.at(-1)?.日期 }),
        ...(r.整月 ? {} : { day: r.选中天.日期 }),
        ...(v.open && r.展开 ? { open: v.open } : {}),
        followEnd: v.followEnd,
        followDay: v.followDay
      }
      want = shown
      show({ page: r })
    } catch (e) {
      if (id !== seq) return
      show({ err: String((e as Error)?.message ?? e) })
    }
  }

  /** 看某个月的整月。看的是这个月就跟着今天走。 */
  const showMonth = (month: string) => pull({ byMonth: true, month, followEnd: month === page?.今天.slice(0, 7), followDay: true })
  const nothing = Promise.resolve()

  return {
    refresh: () => pull(want, true),
    setMode: (to) => {
      if (!page || (to === want.byMonth && to === shown.byMonth)) return nothing
      // 去图上最后一天所在的那个月；切回来就回到今天
      return to ? showMonth(page.范围.at(-1)!.日期.slice(0, 7)) : pull({ byMonth: false, followEnd: true, followDay: true })
    },
    pick: (day) => {
      if (!page) return nothing
      if (!page.月份) return pull({ byMonth: false, end: shown.end, day, followEnd: shown.followEnd, followDay: day === page.今天 })
      // 再点一下选中的那根，回到整个月；点了某一天就停在这一天，跨月也不换走
      return day === shown.day ? showMonth(page.月份) : pull({ byMonth: true, month: page.月份, day, followEnd: false, followDay: false })
    },
    wholeMonth: () => (page?.月份 ? showMonth(page.月份) : nothing),
    flip: (dir) => {
      if (!page) return nothing
      if (page.月份) return showMonth(挪月(page.月份, dir))
      const head = page.范围[0]!.日期
      // 往前是一整段（新末日在旧头一天）；往后也是一整段，到今天截住，不一天一天挪
      const shifted = dir < 0 ? addDays(head, -1) : addDays(page.范围.at(-1)!.日期, 30)
      const end = shifted > page.今天 ? page.今天 : shifted
      const kept = page.选中天.日期 >= addDays(end, -29) && page.选中天.日期 <= end
      const day = kept ? page.选中天.日期 : undefined
      const followEnd = end === page.今天
      return pull({ byMonth: false, end, day, ...(kept ? { open: shown.open } : {}), followEnd, followDay: followEnd && (!day || day === page.今天) })
    },
    openPerson: (身份) => {
      const { open, ...rest } = shown
      return page ? pull(open === 身份 ? rest : { ...rest, open: 身份 }) : nothing
    }
  }
}
