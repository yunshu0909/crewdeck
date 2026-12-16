// 更新内容（#113，定稿 specs/更新内容/定稿）：读更新日志、判定要不要弹卡、副行怎么写。主进程和页面共用，不碰文件。

export type 条目类型 = '新功能' | '修复'
export interface 更新条目 {
  类型: 条目类型
  /** 显示用的原句（已去掉开头的「新功能：」「修复：」）。 */
  文字: string
}
export interface 版本记录 {
  版本: string
  /** 2026-12-16 */
  日期: string
  条目: 更新条目[]
}
/** 主窗口弹的那张卡：最多最近 5 版，新的在前。 */
export interface 更新卡 {
  版本: string
  副行: string
  版本们: 版本记录[]
}

/** 卡和设置「关于」都最多列最近几版。 */
export const 最多几版 = 5

const HEAD = /^## (\d+\.\d+\.\d+) · (\d{4}-\d{2}-\d{2})\s*$/
const MARK = /^(新功能|修复)[:：]\s*/
// R7：0.9.25 以前没标类型的按字面猜（照定稿交互稿的规则）
const FIX = /^(修复|修)|修一个|不再(过早|误|被误|一直|报|弹)|崩溃|报错/

export function kindOf(line: string): 更新条目 {
  const m = MARK.exec(line)
  if (m) return { 类型: m[1] as 条目类型, 文字: line.slice(m[0].length) }
  return { 类型: FIX.test(line) ? '修复' : '新功能', 文字: line }
}

/** 读 `## 版本 · 日期` 小节（「还没发版」和别的标题都跳过），条目是以「- 」开头的行。新的在前。 */
export function parseChangelog(text: string): 版本记录[] {
  const out: 版本记录[] = []
  let cur: 版本记录 | undefined
  for (const raw of text.split(/\r?\n/)) {
    if (raw.startsWith('## ')) {
      const m = HEAD.exec(raw)
      cur = m ? { 版本: m[1]!, 日期: m[2]!, 条目: [] } : undefined
      if (cur) out.push(cur)
    } else if (cur && raw.startsWith('- ') && raw.slice(2).trim()) {
      cur.条目.push(kindOf(raw.slice(2).trim()))
    }
  }
  return out.filter((v) => v.条目.length).sort((a, b) => compareVersions(b.版本, a.版本))
}

export function compareVersions(a: string, b: string): number {
  const x = a.split('.').map(Number)
  const y = b.split('.').map(Number)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d) return d
  }
  return 0
}

/** 2026-12-16 → 12 月 16 日 */
export function dayText(date: string): string {
  const [, m, d] = date.split('-')
  return `${Number(m)} 月 ${Number(d)} 日`
}

/**
 * S0～S7：上次看过哪版、现在是哪版，决定弹不弹、弹什么。
 * 记下：真新装（S6）当场记下当前版；其余等用户关卡时再记。降级、没变、找不到当前版（S7）什么都不动。
 */
export function planWhatsNew(input: { 记录: 版本记录[]; 当前: string; 上次?: string; 老用户: boolean }): { 卡?: 更新卡; 记下?: boolean } {
  const { 记录, 当前, 上次, 老用户 } = input
  if (!上次 && !老用户) return { 记下: true }
  const here = 记录.find((v) => v.版本 === 当前)
  if (!here) return {}
  if (!上次) return { 卡: { 版本: 当前, 副行: dayText(here.日期), 版本们: [here] } }
  if (compareVersions(当前, 上次) <= 0) return {}
  const list = 记录.filter((v) => compareVersions(v.版本, 上次) > 0 && compareVersions(v.版本, 当前) <= 0)
  const 副行 = list.length === 1 ? `从 ${上次} 升上来 · ${dayText(here.日期)}`
    : list.length <= 最多几版 ? `从 ${上次} 升上来 · 共 ${list.length} 版`
    : `从 ${上次} 升上来 · 共 ${list.length} 版，只列最近 ${最多几版} 版`
  return { 卡: { 版本: 当前, 副行, 版本们: list.slice(0, 最多几版) } }
}

export type 行内片段 = { 样子: '字' | '粗' | '代码'; 字: string }

/** R5：只认行内代码和粗体两种写法，其余原样当文字（页面用文字节点显示，不当网页代码跑）。 */
export function inlineParts(text: string): 行内片段[] {
  const out: 行内片段[] = []
  const push = (样子: 行内片段['样子'], 字: string) => {
    if (!字) return
    const last = out.at(-1)
    if (样子 === '字' && last?.样子 === '字') last.字 += 字
    else out.push({ 样子, 字 })
  }
  const re = /`([^`]+)`|\*\*([^*]+)\*\*/g
  let at = 0
  for (const m of text.matchAll(re)) {
    push('字', text.slice(at, m.index))
    if (m[1] !== undefined) push('代码', m[1])
    else push('粗', m[2]!)
    at = m.index + m[0].length
  }
  push('字', text.slice(at))
  return out
}
