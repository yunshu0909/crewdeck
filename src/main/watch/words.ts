import type { Hit } from './judge'
import { priceText } from './lines'
import { tradeDay } from './market'

// 对老板和对员工说的话都在这里拼，数一律用程序算好的。

const pad = (n: number) => String(n).padStart(2, '0')
export const hm = (ms: number) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}` }
const dayText = (ms: number) => { const d = new Date(ms); return `${d.getMonth() + 1} 月 ${d.getDate()} 日` }
const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString()
/** 今天只写几点，别的日子带上日期。 */
export const whenText = (ms: number, now: number) => (sameDay(ms, now) ? hm(ms) : `${dayText(ms)} ${hm(ms)}`)
/** 只知道是哪个交易日收盘的，就只说哪天。 */
export const closeDay = (日: string) => `纽约 ${Number(日.slice(5, 7))} 月 ${Number(日.slice(8))} 日`
const hitWhen = (h: Hit, now: number) => (h.日 ? closeDay(h.日) : whenText(h.时刻, now))

const lines = (hits: Hit[]) => hits.filter(h => h.类 !== '涨跌').map(h => h.名).join('、')
const moves = (hits: Hit[]) => hits.filter(h => h.类 === '涨跌')
/** 换合约那几天，价差里可能有一截不是涨跌：首条通知、小字、给员工的话都要带上。 */
const rolled = (hits: Hit[]) => (hits.some(h => h.换月) ? '（换过合约，可能掺了差价）' : '')

/** 通知的第一行。 */
export function titleOf(行情: string, hits: Hit[], now: number): string {
  const at = lines(hits)
  const ms = moves(hits)
  const what = at
    ? at + ms.map(m => `，还${m.向}满了 ${m.档}%`).join('')
    : ms.map(m => `${tradeDay(m.时刻) === tradeDay(now) ? '今天' : ` ${dayText(m.时刻)}`}${m.向}了 ${Math.abs(m.幅!).toFixed(1)}%`).join('，')
  return `${行情}${what}${rolled(hits)}`
}

/** 对话里那一行小字：同一根里的写在一起，不同时候的各写各的几点。 */
export function markOf(行情: string, hits: Hit[], now: number): string {
  const away = hits.find(h => h.没看)?.没看 ?? ''
  const times = [...new Set([...hits].sort((a, b) => a.时刻 - b.时刻).map(h => hitWhen(h, now)))]
  const what = (list: Hit[]) => {
    const at = lines(list)
    const ms = moves(list).map(m => `${m.向}满 ${m.档}%`).join('、')
    return `${行情}${ms ? `${ms}${at ? `，还${at.startsWith('碰到') ? `碰到了${at.slice(2)}` : at}` : ''}` : at}`
  }
  const text = times.length === 1
    ? `${times[0]!} ${away}${what(hits)}`
    : away + times.map(t => `${t} ${what(hits.filter(h => hitWhen(h, now) === t))}`).join('；')
  return text + rolled(hits)
}

/** 叫醒员工的那段话：给数、给老板当初的话，只要三句。 */
export function wakeText(行情: string, hits: Hit[], o: { 现价: number; 价时: number; now: number; 上个收盘?: number; 没答?: boolean }): string {
  const away = hits.find(h => h.没看)?.没看
  return [
    `【盯到了】这是 Crewdeck 盯盘发的，不是老板说的话。${away ? `事情发生在${away.replace(/，$/, '')}，现在补告诉他。` : ''}`,
    ...hits.map(h => {
      const at = h.约 ? `${whenText(h.时刻, o.now)}～${hm(h.时刻 + 5 * 60_000)} 之间` : hitWhen(h, o.now)
      const roll = h.换月 ? '。这几天行情换过一份合约，这个数里可能掺了两份合约的差价，不一定真涨跌了这么多，要跟老板说明' : ''
      if (h.类 === '涨跌') return `- ${at} ${行情}到 ${priceText(h.价)}，比上一个收盘 ${priceText(h.上个收盘!)} ${h.向 === '跌' ? '低' : '高'} ${Math.abs(h.幅!).toFixed(1)}%，${h.向}满了 ${h.档}%${roll}`
      const how = h.类 === '收' ? h.日 ? '只有官方日线，不知道几点收的，别说几点；收在' : '按行情接口或官方日线，收在' : h.向 === '涨' ? '从下面涨上来，到了' : '从上面跌下来，到了'
      return `- ${at} ${行情}${h.名}（${how} ${priceText(h.价)}）。老板定这条线时说：${h.打算 ?? '没写打算'}。这条线先歇着，老板说留或改再动「在盯.md」${roll}`
    }),
    `- 最新价 ${priceText(o.现价)}（${whenText(o.价时, o.now)} 的，免费行情晚 10 分钟左右）${o.上个收盘 ? `，比上一个收盘 ${priceText(o.上个收盘)} ${o.现价 < o.上个收盘 ? '低' : '高'} ${Math.abs((o.现价 / o.上个收盘 - 1) * 100).toFixed(1)}%` : ''}`,
    '现在直接跟老板说，三句以内：第一句说发生了什么（用上面的数，加粗；几件事不是同一时候的，各说各的几点），第二句说像什么原因（查一下，方向要跟上面的涨跌对得上，查不到就说「还没找到原因」，不编），第三句说现在要不要做什么；到了他定的线，提他当初怎么说的、情况变没变。',
    '查之前不用先报一遍，查完只说这一次。',
    `不说「现在买」「现在卖」，不写进度，全用陈述句，不提问，不出选择题。${o.没答 ? '你之前问他的那道题他还没答，照旧留着，这次不提。' : ''}`
  ].join('\n')
}
