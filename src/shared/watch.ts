const pad = (n: number) => String(n).padStart(2, '0')

/** 资料里「在盯」一块的一条。 */
export interface WatchItem { id: string; 名: string; 说明: string; 开着: boolean; 能删: boolean; 读不懂?: true }

/** 一位员工在盯什么（写在他的「在盯.md」里）；没有这份文件就是 null。 */
export interface WatchView {
  行: WatchItem[]
  问题?: string
  行情?: string
  /** 价和它的时刻、几点查的（毫秒）。 */
  最近?: { 价: number; 时刻: number; 查于: number }
  /** 下面三样最多有一样：休市（几点开）、取不到满 30 分钟（从几点起）、取得到但没有新成交（停在几点）。 */
  开市?: number
  断自?: number
  停在?: number
  /** 记录坏过，有几条要他自己点开。 */
  待认?: true
  /** 该有的收盘价还没取到：涨跌先算不了，或者只有收盘线等着。 */
  缺收盘?: '涨跌' | '收盘'
  /** 开着市却没有行情的几段：到没到过说不准。 */
  空当?: Array<{ 从: number; 到: number }>
}

/** 资料里「在盯」下面那句：哪段没有行情。 */
export const holeText = (list: Array<{ 从: number; 到: number }>) => {
  const day = (d: Date) => `${d.getMonth() + 1} 月 ${d.getDate()} 日 `
  const hm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const one = (h: { 从: number; 到: number }) => {
    const [a, b] = [new Date(h.从), new Date(h.到)]
    return `${day(a)}${hm(a)}～${a.toDateString() === b.toDateString() ? '' : day(b)}${hm(b)}`
  }
  const last = list.slice(-3) // 最多写最近三段
  return `${last.map(one).join('、')}${list.length > last.length ? `，还有更早的 ${list.length - last.length} 段` : ''} 没有行情，到没到过线说不准。`
}

const clock = (ms: number, now: number) => {
  const d = new Date(ms)
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  return d.toDateString() === new Date(now).toDateString() ? hm : `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${hm}`
}

/** 名字旁边那行小字。 */
export function watchLabel(v: WatchView, now: number): { 字: string; 提醒?: true } {
  if (v.问题) return { 字: '在盯的单子有问题', 提醒: true }
  if (v.待认) return { 字: '有几条线要你重新打开', 提醒: true }
  if (!v.行.some(l => l.开着)) return { 字: '没在盯' }
  if (v.开市 !== undefined) {
    const d = new Date(v.开市)
    return { 字: v.开市 - now > 3 * 3600_000 ? `休市，周${'日一二三四五六'[d.getDay()]}${d.getHours() < 12 ? '早上' : ''}开` : `休市，${clock(v.开市, now)} 开` }
  }
  if (v.断自 !== undefined) return { 字: `看不到行情，从 ${clock(v.断自, now)} 起`, 提醒: true }
  if (!v.最近) return { 字: '刚开始盯，还没看到价' }
  if (v.缺收盘) return { 字: v.缺收盘 === '涨跌' ? '缺收盘价，涨跌先算不了' : '缺收盘价，取到后补看', 提醒: true }
  if (v.停在 !== undefined) return { 字: `没有新成交，停在 ${clock(v.停在, now)}` }
  const ago = Math.floor((now - v.最近.查于) / 60_000)
  const seen = ago < 1 ? '刚看过' : ago < 60 ? `${ago} 分钟前看过` : `${clock(v.最近.查于, now)} 看过`
  return { 字: `${v.行情} ${Math.round(v.最近.价).toLocaleString('en-US')} · ${seen}` }
}
