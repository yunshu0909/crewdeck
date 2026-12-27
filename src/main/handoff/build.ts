import { deliveryStatus } from '../../shared/choice'
import { currentChat } from '../../shared/new-chat'
import { maskKeys } from '../api-keys/mask'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BRAIN_NAMES, type BrainId, type LogEntry } from '../../shared/types'
import { readWhole } from '../conversation/log'
import { redact } from '../conversation/redact'
import { createInside } from '../employees/writer'
import { currentPage } from '../memory/long-page'
import { prepareSwitchHandoff } from './switch'

// 交接要点：换大脑、接不上旧会话、搬家后新开会话时，交给新大脑的一页。
// 由壳从落盘的记录按规则摘，不靠旧大脑写；不带命令输出；完整对话在员工文件夹里，要细节让它自己去翻。

export interface HandoffOptions {
  dir: string
  memoryDir?: string
  state?: string
  /** Crewdeck 数据根：交接文件里写成 {根}，不写死本机路径。 */
  root?: string
  名字: string
  从?: BrainId
  /** 上一段是已经下线的大脑（比如 ZCode）时，只用于显示的旧名字；不进 BrainId 类型。 */
  从名字?: string
  到: BrainId
  now?: Date
  原因: '换大脑' | '新开会话' | '搬家'
  /** 只看对话里的前这么多条（新开会话时，你刚说的这句和「开始」不算进交接）。 */
  upTo?: number
}

export const HANDOFF_LIMIT = 12000
const EARLY = 5
const EARLY_LIMIT = 600
const RECENT = 12
const ONE_LIMIT = 1500
// 最早几句每句最多 600 字，拒绝过的事最多 10 条、总共 4000 字，长期页另附：这几块加起来不到 10000 字，超了只砍最近往来（可以砍光）

const pad = (n: number) => String(n).padStart(2, '0')
const when = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const text = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v))
const cut = (s: string, n = ONE_LIMIT) => (s.length > n ? `${s.slice(0, n)}……（太长，后面截掉了，原文在对话里）` : s)
const oneLine = (s: string) => s.replace(/\s*\n\s*/g, ' ／ ')
/** 路径太长时留尾巴（文件名、目的地在后面）。 */
const cutTail = (s: string, n: number) => (s.length > n ? `…${s.slice(-n)}` : s)

interface Card {
  卡?: string
  状态?: string
  种类?: string
  命令?: string
  目录?: string
  文件?: Array<{ 路径?: string; 改法?: string }>
  网络?: string
  额外权限?: string
}

export function buildHandoff(o: HandoffOptions): string {
  if (o.原因 === '换大脑') {
    const handoff = prepareSwitchHandoff(o)
    return handoff.fallback(handoff.simple)
  }
  const all = readWhole(o.dir)
  const seen = o.upTo === undefined ? all : all.slice(0, o.upTo)
  const entries = currentChat(seen).filter((e) => !e.外部模型) // 新开过对话：前面那段不带
  // 没发给大脑的话（停下了、没接上）和没被确认收下的选项不算老板说过：别让下一段会话把它当指令。重试送达后才算。
  const delivered = (i: number) => {
    const status = entries[i]!.类 === '你' ? deliveryStatus(entries, i) : undefined
    return status === '已确认' || (status === undefined && entries[i]!.答题 === undefined)
  }
  const talk = entries.filter((e, i) => (e.类 === '你' || e.类 === '员工') && delivered(i))
  const mine = entries.filter((e, i) => e.类 === '你' && !e.例行任务 && delivered(i)) // 到点自动发的不算老板早先说的
  const early = mine.slice(0, EARLY)
  const earlySeqs = new Set(early.map((e) => e.序号))
  let recent = talk.slice(-RECENT).filter((e) => !earlySeqs.has(e.序号))

  // 你拒绝过的事：每张卡的内容 + 最后的结果
  const cards = new Map<string, { 时间: string; c: Card; 结果?: string }>()
  for (const e of entries) {
    if (e.类 !== '确认') continue
    const c = e.内容 as Card
    if (!c.卡) continue
    if (c.状态 === '等你') cards.set(c.卡, { 时间: e.时间, c })
    else if (cards.has(c.卡)) cards.get(c.卡)!.结果 = c.状态
  }
  const refused = [...cards.values()].filter((x) => x.结果 === '你拒绝了')

  // 被打断的那一步：只看最后一轮；最后一轮是被打断或你停下的才写（早先被打断、后来接着做完的不算）
  let cutStep: { 时间: string; 话?: string; 自动?: boolean; 你停的: boolean; 没跑完: string[] } | undefined
  let lastStart = -1
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!
    if (e.类 === '标记' && e.内容 === '开始') {
      lastStart = i
      break
    }
  }
  if (lastStart >= 0) {
    const turn = entries.slice(lastStart)
    const mark = turn.find((e) => e.类 === '标记' && (e.内容 === '被打断' || e.内容 === '你停下了'))
    if (mark) {
      let beforeIdx = -1
      // 草稿检查是 Crewdeck 自己让员工改的，这一轮前面没有老板的话，不把更早那句算成起因
      const auto = turn.some((e) => e.类 === '标记' && typeof e.内容 === 'string' && e.内容.startsWith('Crewdeck 检查草稿：'))
      if (!auto) for (let i = lastStart - 1; i >= 0; i--) if (entries[i]!.类 === '你') { beforeIdx = i; break }
      const before = beforeIdx >= 0 && delivered(beforeIdx) ? entries[beforeIdx] : undefined
      const undone = turn
        .filter((e) => e.类 === '过程' && (e.内容 as { 结果?: string })?.结果 === '没跑完')
        .map((e) => String((e.内容 as { 标题?: string }).标题 ?? ''))
        .filter(Boolean)
      cutStep = { 时间: mark.时间, 你停的: mark.内容 === '你停下了', 没跑完: undone, ...(before ? { 话: text(before.内容), ...(before.例行任务 ? { 自动: true } : {}) } : {}) }
    }
  }

  const portable = portableOf(o.dir, o.root)
  // 拒绝过的事：先换路径再截；动作的目标（改名到哪、联网到哪、要的权限）各自留足
  const refusedLine = (x: { 时间: string; c: Card }) => {
    const c = x.c
    const what =
      c.种类 === '命令'
        ? `跑命令 ${oneLine(cut(portable(c.命令 ?? ''), 200))}`
        : c.种类 === '改文件'
          ? `改文件 ${(c.文件 ?? []).slice(0, 5).map((f) => `${cutTail(portable(f.路径 ?? ''), 160)}${f.改法 ? `（${cutTail(portable(f.改法), 200)}）` : ''}`).join('、')}`
          : (c.种类 ?? '一件事')
    return `- ${when(x.时间)} ${what}${c.目录 ? `（在 ${cutTail(portable(c.目录), 160)}）` : ''}${c.网络 ? `，要联网到 ${cut(c.网络, 300)}` : ''}${c.额外权限 ? `，要的权限：${cut(oneLine(c.额外权限), 200)}` : ''}`
  }
  // 这一块最多 10 条、总共不超过 4000 字：从最近的往前收
  const refusedLines: string[] = []
  for (let i = refused.length - 1, used = 0; i >= 0 && refusedLines.length < 10; i--) {
    const line = refusedLine(refused[i]!)
    if (used + line.length > 4000) break
    used += line.length
    refusedLines.unshift(line)
  }
  const page = currentPage(o.memoryDir ?? o.dir, o.state)
  const from = o.从名字 ?? (o.从 ? BRAIN_NAMES[o.从] : undefined)
  const head = `# 交接要点（${from ? `${from} → ` : ''}${BRAIN_NAMES[o.到]}，${when((o.now ?? new Date()).toISOString())}）`
  const why = o.原因 === '搬家'
    ? '这个员工是从别处搬来的，之前的会话接不上，你从这里接着干。'
    : '之前的会话接不上了，你新开了一段，从这里接着干。'
  const fixed = [
    head,
    '',
    `${why}下面是从记录里摘的要点（不是全部）。完整对话在 {员工文件夹}/对话/ 里，要更早的细节自己去翻。`,
    ''
  ]
  const section = (title: string, lines: string[]) => (lines.length ? ['', `## ${title}`, ...lines] : [])
  const fmt = (e: LogEntry, n = ONE_LIMIT) => `- ${when(e.时间)} ${e.类 === '你' ? (e.例行任务 ? 'Crewdeck 例行任务（到点自动发的，不是老板说的）' : '老板') : '员工'}：${oneLine(cut(portable(text(e.内容)), n))}${e.附件?.length ? `（附了：${e.附件.map((a) => a.名字).join('、')}）` : ''}`
  const build = () =>
    [
      ...fixed,
      ...section('老板早先说的（原话，最早几句）', early.map((e) => fmt(e, EARLY_LIMIT))),
      ...section('最近的往来（原话）', recent.map((e) => fmt(e))),
      ...section(
        '老板拒绝过的事',
        refusedLines
      ),
      ...section('被打断的那一步', cutStep ? [`- ${when(cutStep.时间)} ${cutStep.话 ? `${cutStep.自动 ? '例行任务（到点自动发的）发了「' : '老板说「'}${oneLine(cut(portable(cutStep.话), 300))}」，` : ''}那一轮${cutStep.你停的 ? '老板叫停了' : '被打断了'}${cutStep.没跑完.length ? `，停在：${cutStep.没跑完.slice(-3).map((t) => oneLine(cut(portable(t), 200))).join('；')}（没跑完）` : ''}，没有接着做`] : []),
      ''
    ].join('\n')
  const appendix = page === undefined ? '' : `\n## 长期要记的\n${portable(page)}`
  // 优先保留长期页全文，超长页仍保留交接开头与出处。
  const limit = Math.max(1000, HANDOFF_LIMIT - appendix.length)
  let out = portable(build())
  // 超了上限：先砍最近往来里最早的
  while (out.length > limit && recent.length > 0) {
    recent = recent.slice(1)
    out = portable(build())
  }
  if (out.length > limit) out = `${out.slice(0, limit - 40)}\n……（太长，后面截掉了）\n`
  return redact(out + appendix)
}

/**
 * 把本机路径换成能搬走的写法：员工文件夹写成 {员工文件夹}，数据根写成 {根}，家目录写成 ~；原样的和真实路径（去掉链接后的）都换。
 */
export function portableOf(dir: string, root?: string, home = os.homedir()): (s: string) => string {
  const swaps: Array<[string, string]> = []
  for (const [p, tag] of [[dir, '{员工文件夹}'], ...(root ? [[root, '{根}']] : []), [home, '~']] as Array<[string, string]>)
    for (const v of new Set([p, realOr(p), p.startsWith('/private/') ? p.slice('/private'.length) : `/private${p}`])) if (v && v !== '/') swaps.push([v, tag])
  swaps.sort((a, b) => b[0].length - a[0].length)
  // 只换完整的路径：前面是开头、空白或引号括号（不从另一个路径中间换）；后面是 / 、到头或换行才换。
  // 空格、标点、引号都可能是文件夹名的一部分，不当结尾（宁可留着绝对路径，不换错）
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const rules = swaps.map(([from, to]) => [new RegExp(`(?<=^|[\\s"'\`(（「『\\[=:：])${esc(from)}(?=$|/|\\n)`, 'g'), to] as const)
  return (s: string) => rules.reduce((t, [re, to]) => t.replace(re, to), s)
}

/** 反过来：把 {员工文件夹}、{根}、开头的 ~ 换回这台机器上的真路径（给你看卡上在哪跑）。 */
export function localPath(s: string, dir: string, root: string, home = os.homedir()): string {
  // 只认开头的占位（路径中间碰巧叫 {根} 的文件夹不动）
  for (const [tag, real] of [['{员工文件夹}', dir], ['{根}', root], ['~', home]] as const)
    if (s === tag || s.startsWith(`${tag}/`)) return real + s.slice(tag.length)
  return s
}

function realOr(p: string): string {
  try {
    return fs.realpathSync(p)
  } catch {
    return p
  }
}

/** 发给大脑前，把 {员工文件夹}、{根} 换成这台机器上的真路径。 */
export function forBrain(text: string, dir: string, root: string): string {
  return text.split('{员工文件夹}').join(dir).split('{根}').join(root)
}

/** 写进员工文件夹 `交接/NNNN-从X到Y.md`（打码），返回文件名。 */
export function writeHandoff(dir: string, body: string, o: HandoffOptions): string {
  let n = 1
  try {
    n = fs.readdirSync(path.join(dir, '交接')).filter((f) => /^\d{4}-/.test(f)).length + 1
  } catch {
    n = 1
  }
  // 文件名只放安全字符：模型 ID 里有 / 或别的符号也不能把交接写到子目录里
  const safe = (s: string) => s.replace(/[\s/\\:*?"<>|]+/g, '-')
  const fromName = o.从名字 ?? (o.从 ? BRAIN_NAMES[o.从] : undefined)
  const tag = o.原因 === '换大脑' || fromName
    ? `从${fromName ?? '旧大脑'}到${BRAIN_NAMES[o.到]}`
    : o.原因
  let name = `${String(n).padStart(4, '0')}-${safe(tag)}.md`
  for (let i = 2; fs.existsSync(path.join(dir, '交接', name)); i++) name = name.replace(/\.md$/, `-${i}.md`)
  createInside(dir, path.join('交接', name), maskKeys(body))
  return name
}

/** 卡上的目录在对话文件里存的是能搬走的写法；给你看的时候换回真路径。 */
export function localEntry(e: LogEntry, dir: string, root: string): LogEntry {
  if (e.类 !== '确认') return e
  const c = e.内容 as { 目录?: unknown }
  if (!c || typeof c.目录 !== 'string') return e
  return { ...e, 内容: { ...c, 目录: localPath(c.目录, dir, root) } }
}
