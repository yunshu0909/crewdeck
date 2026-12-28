import crypto from 'node:crypto'
import { markdownListLines } from '../routines/parse'
import { MARKETS, type Market } from './market'

// 在盯.md：员工自己写在自己文件夹里的一份（老板点过头才写），一行一条。
//   行情：金价
//   - 涨跌满 2%
//   - 碰到 3,620：到了，提醒我再看一眼行情
//   - 收盘跌破 3,750：跌破了就重新看看
// 到过的线老板说接着盯，就在那一行末尾写「（12-28 14:05 重新盯）」，算新的一条；写上几点几分，同一天再来一次也分得开。

export const WATCH_FILE = '在盯.md'

export type Line = { id: string; 名: string; 打算?: string; 重盯?: true } & (
  | { 类: '涨跌'; 幅: number }
  | { 类: '碰'; 价: number; 向?: '跌' | '涨' }
  | { 类: '收'; 价: number; 向: '跌' | '涨' }
  | { 类: '不懂'; 问题: string }
)

export interface WatchFile { 行情?: Market; 问题?: string; 行: Line[] }

const NUM = String.raw`(\d{1,3}(?:[,，]\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)`
const idOf = (s: string) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 10)
export const priceText = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: n >= 1000 ? 1 : 2 })

const AGAIN = /\s*[（(]([^（）()]*重新盯[^（）()]*)[）)]\s*$/

function lineOf(raw: string): Line {
  const again = AGAIN.exec(raw)?.[1]
  const body = again ? raw.replace(AGAIN, '') : raw
  const cut = body.search(/[：:]/)
  const head = (cut < 0 ? body : body.slice(0, cut)).trim()
  const plan = cut < 0 ? '' : body.slice(cut + 1).trim()
  const rest = { ...(plan ? { 打算: plan } : {}), ...(again ? { 重盯: true as const } : {}) }
  let m = /^涨跌满\s*(\d+(?:\.\d+)?)\s*[%％]$/.exec(head)
  if (m) {
    const 幅 = Number(m[1])
    if (幅 < 0.5 || 幅 > 20) return { id: idOf(head), 名: head, 类: '不懂', 问题: '涨跌要写 0.5%～20%' }
    return { id: idOf('涨跌'), 名: `涨跌满 ${幅}%`, 类: '涨跌', 幅, ...rest }
  }
  m = new RegExp(`^(碰到|跌到|涨到|收盘跌破|收盘站上)\\s*${NUM}$`).exec(head)
  const 价 = m ? Number(m[2]!.replace(/[,，]/g, '')) : 0
  if (m && /\.\d{2}/.test(m[2]!)) return { id: idOf(raw), 名: body, 类: '不懂', 问题: '价最多写一位小数，金价一跳就是 0.1' }
  if (m && again && !/\d{1,2}[:：]\d{2}/.test(again)) return { id: idOf(raw), 名: raw, 类: '不懂', 问题: '重新盯要写上几点几分，比如（12-28 14:05 重新盯）' }
  if (!m || !(价 > 0)) return { id: idOf(body), 名: body, 类: '不懂', 问题: '只认「涨跌满 2%」「碰到／跌到／涨到 3,620」「收盘跌破／收盘站上 3,750」' }
  const 名 = `${m[1]} ${priceText(价)}`
  const id = idOf(again ? `${名} ${again}` : 名) // 改了打算还是同一条；改了价或说法就是新的一条
  if (m[1]!.startsWith('收盘')) return { id, 名, 类: '收', 价, 向: m[1] === '收盘跌破' ? '跌' : '涨', ...rest }
  return { id, 名, 类: '碰', 价, ...(m[1] === '碰到' ? {} : { 向: m[1] === '跌到' ? '跌' as const : '涨' as const }), ...rest }
}

export function parseWatch(text: string): WatchFile {
  const lines = text.split(/\r?\n/)
  const named = lines.map(l => /^\s*行情[：:]\s*(.*?)\s*$/.exec(l)?.[1]).find(x => x !== undefined)
  const 行情 = named === undefined ? undefined : MARKETS[named]
  const seen = new Set<string>()
  const 行: Line[] = []
  for (const { body } of markdownListLines(lines)) {
    const line = lineOf(body)
    if (seen.has(line.id)) continue // 同一条写了两遍只算一条
    seen.add(line.id)
    行.push(line)
  }
  if (行情) return { 行情, 行 }
  return { 行, 问题: named === undefined ? '缺一行「行情：金价」' : `不认得行情「${named}」，现在只认「金价」` }
}

/** 去掉这一条（写重了的一起去掉），别的行原样留着；没有这条返回 undefined。 */
export function withoutLine(text: string, id: string): string | undefined {
  const lines = text.split(/(?<=\n)/)
  const hit = [...markdownListLines(lines)].filter(({ body }) => lineOf(body).id === id).map(x => x.index)
  if (!hit.length) return undefined
  return lines.filter((_, i) => !hit.includes(i)).join('')
}

/** 员工说明里「在盯」那一节：只有已经有这份文件的员工才带。 */
export function watchRules(file: string): string {
  return [
    '## 在盯（老板说「跌到多少叫我」「收盘跌破多少叫我」这类）',
    `- 线写在 ${file}。Crewdeck 每 2 分钟看一次行情，到了就来叫你，你再去跟老板说。`,
    '- 第一行写「行情：金价」（现在只认金价，纽约期金，美元一盎司）。下面一行一条，冒号后面写老板当时说的打算：',
    '  - 涨跌满 2%',
    '  - 碰到 3,620：到了提醒我再看一眼行情',
    '  - 收盘跌破 3,750：跌破了就重新看看',
    '- 只认这几种写法：涨跌满 N%（跟上一个收盘比，翻倍再叫一次）；碰到 / 跌到 / 涨到 某价（盘中到了就算）；收盘跌破 / 收盘站上 某价（收盘才算）。价最多一位小数。别的说法读不懂，会在资料里标红、不会盯。',
    '- 加一条、改一条之前，先跟老板复述：什么价、盘中碰到算还是收盘才算、到了打算怎么办。他说对了你才写。你自己不加线，也不替他改价。',
    '- 老板说不要了，删掉那一行。说先停一停，请他在资料的「在盯」里关开关。',
    '- 价位线到了会自己歇着。老板说接着盯同一个价，就在那一行末尾写上「（12-28 14:05 重新盯）」，写当时的日期和几点几分，原来有这种括号就换掉。',
    '- 到了会收到一段【盯到了】开头的话，那是 Crewdeck 发的，不是老板说的。照里面说的三句以内告诉老板，不喊单，不提问。它前面那行小字老板已经看到了。',
    '- 免费行情晚 10 分钟左右，出事后 10～15 分钟才叫到；电脑合着时不盯，打开后补。老板问起照实说。'
  ].join('\n')
}
