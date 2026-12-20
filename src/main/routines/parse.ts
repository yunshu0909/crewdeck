import crypto from 'node:crypto'

// 例行任务.md：员工自己写在自己文件夹里的一份（Markdown，一行一条，以「- 」开头）。
//   - 每天 11:05 把 GitHub 日报发给我
//   - 每周一 9:00 整理本周记忆
//   - 每月 1 号 10:00 汇总上月
// 读不懂的那条标出原因、不排程；标题、说明、不是「- 」开头的行都不管。时间按这台 Mac 的本地时间。

export type Schedule = { 种类: '每天' } | { 种类: '每周'; 周几: number } | { 种类: '每月'; 号: number }

export interface Routine {
  /** 原文的指纹：改了字就是新的一条。 */
  id: string
  原文: string
  /** 给人看的「什么时候」，如「每天 11:05」。读不懂的为空。 */
  时间: string
  事: string
  排程?: Schedule & { 时: number; 分: number }
  /** 读不懂的原因。 */
  问题?: string
}

const WEEK = '日一二三四五六'
const WEEK_ALIAS: Record<string, number> = { 天: 0, 日: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 }

const idOf = (s: string) => crypto.createHash('sha1').update(s.replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 10)

/** 去掉行首的「- 」「* 」「1. 」。不是列表行返回 undefined。 */
function bullet(line: string): string | undefined {
  const m = /^[-*]\s+(.*)$/.exec(line)
  return m ? m[1]!.trim() : undefined
}

export function* markdownListLines(lines: string[]) {
  let fence: { ch: string; len: number } | undefined
  let comment = false
  for (const [index, raw] of lines.entries()) {
    const line = raw.replace(/\r?\n$/, '')
    // Markdown 注释块里的、代码块（围栏的字符和长度要对得上才算结束）里的示例行不算任务
    if (comment) {
      if (line.includes('-->')) comment = false
      continue
    }
    const fm = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (fence) {
      if (fm && fm[1]![0] === fence.ch && fm[1]!.length >= fence.len && /^ {0,3}[`~]+\s*$/.test(line)) fence = undefined
      continue
    }
    if (fm) {
      fence = { ch: fm[1]![0]!, len: fm[1]!.length }
      continue
    }
    if (/^\s*<!--/.test(line)) {
      if (!line.includes('-->')) comment = true
      continue
    }
    const body = bullet(line)
    if (body) yield { body, index }
  }
}

/** 连同行尾只去掉首个匹配行，其余行的换行符和尾空白原样留着。 */
export function withoutRoutine(text: string, id: string): string | undefined {
  const lines = text.split(/(?<=\n)/)
  for (const { body, index } of markdownListLines(lines)) {
    if (idOf(body) !== id) continue
    lines.splice(index, 1)
    return lines.join('')
  }
}

export function parseRoutines(text: string): Routine[] {
  const out: Routine[] = []
  for (const { body } of markdownListLines(text.split(/\r?\n/))) {
    const orig = body
    const id = idOf(orig)
    const bad = (问题: string): Routine => ({ id, 原文: orig, 时间: '', 事: orig, 问题 })
    // 每天 / 每周X / 每月N号
    let rest = body
    let sch: Schedule | undefined
    let m: RegExpExecArray | null
    if ((m = /^(?:每天|每日)\s*/.exec(rest))) {
      sch = { 种类: '每天' }
      rest = rest.slice(m[0].length)
    } else if ((m = /^(?:每周|每星期)\s*([一二三四五六日天])\s*/.exec(rest))) {
      sch = { 种类: '每周', 周几: WEEK_ALIAS[m[1]!]! }
      rest = rest.slice(m[0].length)
    } else if ((m = /^每月\s*(\d{1,2})\s*[号日]\s*/.exec(rest))) {
      const day = Number(m[1])
      if (day < 1 || day > 31) {
        out.push(bad(`「每月 ${day} 号」的号数不对（1～31）`))
        continue
      }
      sch = { 种类: '每月', 号: day }
      rest = rest.slice(m[0].length)
    } else if (/^每月/.test(rest)) {
      out.push(bad('每月要写成「每月 1 号 10:00」这样（号数后面写「号」）'))
      continue
    } else {
      out.push(bad('看不出是每天、每周还是每月'))
      continue
    }
    // 时间：11:05、11：05、9点、9点30分、9点30（紧挨着点写的数字当分钟；隔了空格的是正文）、9点半
    let h: number
    let min = 0
    if ((m = /^(\d{1,2})\s*[:：]\s*(\d{2})(?!\d)\s*/.exec(rest))) {
      h = Number(m[1])
      min = Number(m[2])
    } else if ((m = /^(\d{1,2})\s*[点時时](?:\s*(\d{1,2})\s*分|(\d{1,2})(?![\d分])|\s*(半))?\s*/.exec(rest))) {
      h = Number(m[1])
      min = m[4] ? 30 : m[2] ? Number(m[2]) : m[3] ? Number(m[3]) : 0
    } else {
      out.push(bad('时间要写成「9:00」「11:05」或「9点30分」'))
      continue
    }
    rest = rest.slice(m[0].length)
    if (h > 23 || min > 59) {
      out.push(bad(`时间不对：${h}:${String(min).padStart(2, '0')}（小时 0～23、分钟 0～59）`))
      continue
    }
    const what = rest.replace(/^[，,、：:\s]+/, '').trim()
    if (!what) {
      out.push(bad('没写要干什么：时间后面接上要干的事'))
      continue
    }
    const hm = `${h}:${String(min).padStart(2, '0')}`
    const 时间 = sch.种类 === '每天' ? `每天 ${hm}` : sch.种类 === '每周' ? `每周${WEEK[sch.周几]} ${hm}` : `每月 ${sch.号} 号 ${hm}`
    out.push({ id, 原文: orig, 时间, 事: what, 排程: { ...sch, 时: h, 分: min } })
  }
  return out
}

/** 到 now 为止（含）最近一次该跑的时刻（本地时间）；找不到（比如每月 31 号、两个月内都没有）返回 undefined。 */
export function latestSlot(r: Pick<Routine, '排程'>, now: Date): Date | undefined {
  const s = r.排程
  if (!s) return undefined
  for (let back = 0; back <= 70; back++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, s.时, s.分, 0, 0)
    if (d.getTime() > now.getTime()) continue
    if (s.种类 === '每周' && d.getDay() !== s.周几) continue
    if (s.种类 === '每月' && d.getDate() !== s.号) continue
    return d
  }
  return undefined
}
