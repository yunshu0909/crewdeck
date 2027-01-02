import { deptKey } from '../../shared/departments'
import type { Ask } from './post'

// 总管要办的事，跟老板说的搭不搭得上（#168）。口令管住「谁写的、哪一轮写的」；这里只看一样：动到的人和部门，是不是这几句里提过的。
// 不判断老板是要办、不办还是在问：那是总管的事，程序猜不全人话。总管听错了，分部门能撤销；删员工只出卡，卡上写着是谁，老板点了「删除」才删。

/** 话：老板这一句；前：开口之前最近几条，总管说的也在里面。 */
export interface Said { 话: string; 前: string[] }
export interface Person { id: string; 名字: string }
/** 这会儿在册的员工和部门。 */
export interface Office { 员工: Person[]; 部门: string[] }

export const full = (p: Person) => `${p.名字}（${p.id}）`

/** 没点名、说的是一批人：「没分部门的都分一下」「这几个人归归类」「半年没找过的都删了」。 */
const SCOPE = /(?:其[他它]|别的|剩下?)的?(?:人|员工|[几\d]?[位个]|都|全|$)|(?:所有|全部|全体|每个?|每位)的?(?:人|员工)|没分|没找过|重新分|分一下|分个|分.{0,3}部门|归.{0,2}类|[那这][几两俩二三四五六七八九十\d]+\s*[位个]|[两俩二三四五六七八九十\d]\s*位|都(?:不要|重新|[删清撤裁])/
/** 点了几位的名，又说到别的人：「小乙去运营，剩下的你看着分」。「其他人别动」「其他人保持原样」不算。 */
const REST = /(?:其[他它]|别的|剩下?|所有|全部)(?!.{0,6}(?:[别不留]|保持|照旧|原样))/

const loose = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** 话里提到了谁：名字、文件夹名、写全的都算；长的先认，「线索侦探」不算提到「线索」；对得上几位的都算。 */
function heard(texts: string[], people: Person[]): Set<string> {
  const names = new Map<string, string[]>(), ids = new Set<string>()
  for (const p of people) for (const n of [p.名字, p.id, full(p)].map(loose)) if (n) names.set(n, [...(names.get(n) ?? []), p.id])
  if (!names.size) return ids
  const any = new RegExp([...names.keys()].sort((a, b) => b.length - a.length).map(literal).join('|'), 'gu')
  for (const t of texts) for (const [n] of loose(t).matchAll(any)) for (const id of names.get(n)!) ids.add(id)
  return ids
}

/** 没提过就说为什么、接着怎么问；提过返回空。who 是要动的那几位，办事那边已经认好了。 */
export function notAsked(ask: Ask, who: Person[], said: Said, office: Office): string | undefined {
  const texts = [said.话, ...said.前], again = '先跟老板说清楚要动谁、怎么动，他回了再办'
  if (ask.操作 === '分部门' || ask.操作 === '删除') {
    if ((heard([said.话], office.员工).size ? REST : SCOPE).test(said.话)) return undefined
    const named = heard(texts, office.员工), miss = who.filter(p => !named.has(p.id))
    return miss.length ? `老板这几句话里没提到${miss.map(p => `「${p.名字}」`).join('、')}。${again}` : undefined
  }
  if (ask.操作 !== '改部门名' && ask.操作 !== '删部门') return undefined // 招人、找回老板还要再点一下；建个空部门能撤销
  const short = (s: string) => loose(deptKey(s)).replace(/部门?$/, '') || loose(s), mine = short(ask.部门)
  const longer = office.部门.map(short).filter(d => d !== mine && d.includes(mine)).sort((a, b) => b.length - a.length) // 「运营二组」不算提到「运营」
  return texts.some(t => longer.reduce((s, d) => s.replaceAll(d, '〇'), loose(t)).includes(mine)) ? undefined : `老板这几句话里没提到「${ask.部门}」这个部门。${again}`
}
