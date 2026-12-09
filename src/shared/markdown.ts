// 把员工的话拆成段落、标题、列表、引用、代码块，行内拆成文字、加粗、斜体、代码、链接。
// 只产出数据，页面用 React 元素画出来，不拼网页代码：员工的话里有什么都只当文字。

export type Inline =
  | { t: 'text'; v: string }
  | { t: 'b'; c: Inline[] }
  | { t: 'i'; c: Inline[] }
  | { t: 'code'; v: string }
  | { t: 'link'; href: string; c: Inline[] }

/** 列表的一项：这一项的字，和缩进在它下面的内容（子列表等）。 */
export interface Item {
  c: Inline[]
  sub?: Block[]
}

export type Block =
  | { t: 'p'; c: Inline[] }
  | { t: 'h'; level: 1 | 2 | 3; c: Inline[] }
  | { t: 'ul'; items: Item[] }
  | { t: 'ol'; start: number; items: Item[] }
  | { t: 'quote'; c: Inline[] }
  | { t: 'pre'; v: string }
  | { t: 'table'; align: Array<'left' | 'center' | 'right' | undefined>; head: Inline[][]; rows: Inline[][][] }

const UL = /^\s{0,3}[-*+]\s+(.*)$/
const OL = /^\s{0,3}(\d{1,9})[.)]\s+(.*)$/
const H = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/
const QUOTE = /^\s{0,3}>\s?(.*)$/
const FENCE = /^\s{0,3}(```|~~~)/
const DELIM = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/

/** 表格一行拆成格：去掉两头的竖线，按没转义、不在 `代码` 里的竖线拆；\| 还原成竖线。 */
function cellsOf(line: string): string[] {
  let l = line.trim()
  if (l.startsWith('|')) l = l.slice(1)
  if (l.endsWith('|') && !l.endsWith('\\|')) l = l.slice(0, -1)
  const out: string[] = []
  let cur = ''
  let inCode = false
  for (let k = 0; k < l.length; k++) {
    const c = l[k]!
    if (c === '\\' && l[k + 1] === '|') {
      cur += '|'
      k++
      continue
    }
    if (c === '`') inCode = !inCode
    if (c === '|' && !inCode) {
      out.push(cur.trim())
      cur = ''
      continue
    }
    cur += c
  }
  out.push(cur.trim())
  return out
}

/** 这一行加下一行是不是表格的开头：有竖线，下一行是对齐行（--- 这种），两行格数一样。 */
const otherBlock = (l: string) => H.test(l) || UL.test(l) || OL.test(l) || QUOTE.test(l) || FENCE.test(l)
const tableStarts = (line: string, next: string | undefined) =>
  line.includes('|') && !otherBlock(line) && next !== undefined && next.includes('|') && DELIM.test(next) && cellsOf(line).length === cellsOf(next).length

/** 行首缩进有几格（Tab 按 4 格）。 */
const cols = (l: string) => {
  let n = 0
  for (const c of l) {
    if (c === ' ') n++
    else if (c === '\t') n += 4 - (n % 4)
    else break
  }
  return n
}

/** 去掉行首最多 n 格缩进（Tab 按 4 格），后面的字一个不改。 */
const stripCols = (l: string, n: number) => {
  let used = 0
  let k = 0
  while (k < l.length && used < n && (l[k] === ' ' || l[k] === '\t')) {
    used += l[k] === '\t' ? 4 - (used % 4) : 1
    k++
  }
  return l.slice(k)
}

export function parseMarkdown(text: string): Block[] {
  // 原文一个字不改（代码块里的 Tab 要原样留着）；算缩进时 Tab 按 4 格算
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const out: Block[] = []
  let para: string[] = []
  const flush = () => {
    if (para.length) out.push({ t: 'p', c: parseInline(para.join('\n')) })
    para = []
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const fence = line.match(FENCE)
    if (fence) {
      flush()
      const body: string[] = []
      i++
      while (i < lines.length && !lines[i]!.trimStart().startsWith(fence[1]!)) body.push(lines[i++]!)
      out.push({ t: 'pre', v: body.join('\n') })
      continue
    }
    if (!line.trim()) {
      flush()
      continue
    }
    if (tableStarts(line, lines[i + 1])) {
      flush()
      const head = cellsOf(line)
      const align = cellsOf(lines[i + 1]!).map((d) => (d.startsWith(':') && d.endsWith(':') ? 'center' : d.endsWith(':') ? 'right' : d.startsWith(':') ? 'left' : undefined))
      const rows: Inline[][][] = []
      i += 2
      // 表头带两侧竖线的，表体也要以竖线开头（紧跟着的一句带竖线的说明不吞进来）；多出来的格并进最后一格，不丢字
      const piped = line.trim().startsWith('|')
      while (i < lines.length && lines[i]!.trim() && lines[i]!.includes('|') && !otherBlock(lines[i]!) && (!piped || lines[i]!.trim().startsWith('|'))) {
        const cells = cellsOf(lines[i]!)
        if (cells.length > head.length) cells.splice(head.length - 1, cells.length, cells.slice(head.length - 1).join(' | '))
        rows.push(head.map((_, k) => parseInline(cells[k] ?? '')))
        i++
      }
      i--
      out.push({ t: 'table', align, head: head.map((x) => parseInline(x)), rows })
      continue
    }
    const h = line.match(H)
    if (h) {
      flush()
      out.push({ t: 'h', level: Math.min(3, h[1]!.length) as 1 | 2 | 3, c: parseInline(h[2]!) })
      continue
    }
    if (UL.test(line) || OL.test(line)) {
      flush()
      const ordered = OL.test(line)
      const re = ordered ? OL : UL
      const indent = cols
      const base = indent(line)
      const items: Array<{ head: string; body: string[]; at: number }> = []
      const start = ordered ? Number(line.match(OL)![1]) : 1
      while (i < lines.length) {
        const l = lines[i]!
        const m = indent(l) <= base + 1 ? l.match(re) : null
        if (m) {
          const head = ordered ? m[2]! : m[1]!
          items.push({ head, body: [], at: indent(l) + (l.trimStart().length - head.length) }) // at：这一项的字从第几格开始
        } else if (items.length && l.trim() && indent(l) > base) {
          const it = items[items.length - 1]!
          it.body.push(stripCols(l, Math.min(indent(l), it.at))) // 缩进在这一项下面的：子列表、代码块、续行
        }
        else if (items.length && !l.trim()) {
          // 空行：下一行还缩进在这一项下面（或者在代码块里），归这一项；下一行是同一层的下一项（每步都写 1. 中间空一行），列表接着
          const next = lines.slice(i + 1).find((x) => x.trim())
          const inFence = (items[items.length - 1]!.body.filter((x) => FENCE.test(x)).length % 2) === 1
          if (inFence || (next !== undefined && indent(next) > base)) items[items.length - 1]!.body.push('')
          else if (!(next !== undefined && indent(next) <= base + 1 && re.test(next))) break
        }
        else break
        i++
      }
      i--
      const parsed: Item[] = items.map((x) => {
        const firstSub = x.body.findIndex((l, k) => UL.test(l) || OL.test(l) || FENCE.test(l) || tableStarts(l, x.body[k + 1]))
        const cont = firstSub < 0 ? x.body : x.body.slice(0, firstSub)
        const head = [x.head, ...cont.map((l) => l.trim()).filter(Boolean)].join('\n')
        const sub = firstSub < 0 ? [] : parseMarkdown(x.body.slice(firstSub).join('\n'))
        return { c: parseInline(head), ...(sub.length ? { sub } : {}) }
      })
      out.push(ordered ? { t: 'ol', start, items: parsed } : { t: 'ul', items: parsed })
      continue
    }
    if (QUOTE.test(line)) {
      flush()
      const body: string[] = []
      while (i < lines.length && QUOTE.test(lines[i]!)) body.push(lines[i++]!.match(QUOTE)![1]!)
      i--
      out.push({ t: 'quote', c: parseInline(body.join('\n')) })
      continue
    }
    para.push(line)
  }
  flush()
  return out
}

// 网址到空白、中文、全角标点为止（中文里紧跟着网址写字很常见）
const URL_RE = /https?:\/\/[^\s<>（）「」，。、；！？\u3000-\u9fff\uff00-\uffef]+?(?=[.,;:!?'")]*(?:[\s<>（）「」，。、；！？\u3000-\u9fff\uff00-\uffef]|$))/y

// 本机路径：/ 或 ~/ 开头、至少两级；到空白、引号、全角标点为止（路径里的中文照收）；句末的标点不算
const PATH_RE = /~?\/[^\s<>"'`（）「」『』【】“”‘’，。、；！？：|]+/y
const isPath = (p: string) => /^~?\/[^/\s]+\/[^/\s]\S*$/.test(p)
/** 行内代码里整段是路径：代码有明确的边界，路径里带空格也认 */
// 带空格的不认程序目录（/usr、/bin…）下的（多半是「程序 参数」）；带 -参数、管道、重定向的是命令，不认；结尾的 :行号 照收
const isCodePath = (p: string) =>
  /^~?\/[^/\n]+\/[^/\n][^\n]*$/.test(p) && !/\s$/.test(p) && !/\s(-\S|\||&&|;|>)/.test(p) && (!/\s/.test(p) || !/^\/(usr|s?bin|opt)\//.test(p))
// 路径前面只能是开头、空白、括号引号冒号这类标点（中文字、字母后面的 / 是相对路径的一部分，不认）
const PATH_BEFORE = /[\s(（「『【[<"'“‘：，、；！？*]/

/** 行内：`代码`、**加粗**、*斜体* / _斜体_、[文字](链接)、裸网址。没配对的记号照原样当文字。 */
export function parseInline(text: string, autolink = true): Inline[] {
  const out: Inline[] = []
  let buf = ''
  const push = (x: Inline) => {
    if (buf) out.push({ t: 'text', v: buf })
    buf = ''
    out.push(x)
  }
  let i = 0
  while (i < text.length) {
    const ch = text[i]!
    if (ch === '\\' && i + 1 < text.length && /[\\`*_[\]()#>-]/.test(text[i + 1]!)) {
      buf += text[i + 1]
      i += 2
      continue
    }
    if (ch === '`') {
      const end = text.indexOf('`', i + 1)
      if (end > i + 1) {
        const v = text.slice(i + 1, end)
        // 整段就是一个本机路径的代码（员工常这样写验收页在哪）：照代码样式，但能点
        push(autolink && isCodePath(v) ? { t: 'link', href: v, c: [{ t: 'code', v }] } : { t: 'code', v })
        i = end + 1
        continue
      }
    }
    if (text.startsWith('**', i) || text.startsWith('__', i)) {
      const mark = text.slice(i, i + 2)
      const end = text.indexOf(mark, i + 2)
      // 双下划线只认单词边界上的（window.__pwned、__init__ 这类原样留着）
      const wordy = (c: string | undefined) => !!c && /[A-Za-z0-9_.]/.test(c)
      const okUnderscore = mark !== '__' || (!wordy(text[i - 1]) && !wordy(text[end + 2]))
      if (end > i + 2 && okUnderscore) {
        push({ t: 'b', c: parseInline(text.slice(i + 2, end), autolink) })
        i = end + 2
        continue
      }
    }
    const times = ch === '*' && /[0-9]/.test(text[i - 1] ?? '') && /[0-9]/.test(text[i + 1] ?? '') // 2*3 这种是乘号
    if (!times && (ch === '*' || ch === '_') && text[i + 1] && text[i + 1] !== ' ' && text[i + 1] !== ch) {
      // 斜体：下划线只认词边界上的（文件名里的下划线不算）
      const prevWord = ch === '_' && i > 0 && /[A-Za-z0-9_.]/.test(text[i - 1]!)
      let end = text.indexOf(ch, i + 1)
      while (end > 0 && ch === '*' && /[0-9]/.test(text[end - 1] ?? '') && /[0-9]/.test(text[end + 1] ?? '')) end = text.indexOf(ch, end + 1)
      if (!prevWord && end > i + 1 && text[end - 1] !== ' ' && !(ch === '_' && (/[A-Za-z0-9_.]/.test(text[end + 1] ?? '') || text[end - 1] === '_'))) {
        push({ t: 'i', c: parseInline(text.slice(i + 1, end), autolink) })
        i = end + 1
        continue
      }
    }
    if (ch === '[') {
      const close = text.indexOf('](', i + 1)
      if (close > i) {
        // 地址：<带空格的地址> 或者括号配对的地址（维基那种带括号的网址）
        let href = ''
        let end = -1
        if (text[close + 2] === '<') {
          const gt = text.indexOf('>', close + 3)
          if (gt > 0 && text[gt + 1] === ')') {
            href = text.slice(close + 3, gt)
            end = gt + 1
          }
        } else {
          let depth = 0
          for (let k = close + 2; k < text.length; k++) {
            const c = text[k]!
            if (c === '(') depth++
            else if (c === ')') {
              if (depth === 0) {
                end = k
                break
              }
              depth--
            } else if (/\s/.test(c)) break
          }
          if (end > 0) href = text.slice(close + 2, end)
        }
        if (end > 0 && href.trim()) {
          push({ t: 'link', href: href.trim(), c: parseInline(text.slice(i + 1, close), false) })
          i = end + 1
          continue
        }
      }
    }
    if (autolink && ch === 'h' && (i === 0 || !/[A-Za-z0-9]/.test(text[i - 1]!))) {
      URL_RE.lastIndex = i
      const m = URL_RE.exec(text)
      if (m) {
        let url = m[0]
        // 网址里配对的括号算进去（https://zh.wikipedia.org/wiki/X_(Y)）
        while (text[i + url.length] === ')' && (url.match(/\(/g)?.length ?? 0) > (url.match(/\)/g)?.length ?? 0)) url += ')'
        push({ t: 'link', href: url, c: [{ t: 'text', v: url }] })
        i += url.length
        continue
      }
    }
    if (autolink && (ch === '/' || (ch === '~' && text[i + 1] === '/')) && (i === 0 || PATH_BEFORE.test(text[i - 1]!))) {
      PATH_RE.lastIndex = i
      const m = PATH_RE.exec(text)
      if (m) {
        let p = m[0]
        while (/[.,;:!?\])]$/.test(p) && !(p.endsWith(')') && (p.match(/\(/g)?.length ?? 0) >= (p.match(/\)/g)?.length ?? 0))) p = p.slice(0, -1)
        if (isPath(p)) {
          push({ t: 'link', href: p, c: [{ t: 'text', v: p }] })
          i += p.length
          continue
        }
      }
    }
    buf += ch
    i++
  }
  if (buf) out.push({ t: 'text', v: buf })
  return out
}

/** 链接是哪种：网页（浏览器打开）、本机文件（图片用系统看图程序打开，其余在访达里定位）、别的（不理）。 */
export function linkKind(href: string): { 种类: '网页'; url: string } | { 种类: '本机'; 路径: string } | { 种类: '不理' } {
  const h = href.trim()
  if (/^https?:\/\/[^\s]+$/i.test(h)) return { 种类: '网页', url: h }
  if (/^file:\/\//i.test(h)) {
    try {
      const u = new URL(h)
      if (u.hostname && u.hostname !== 'localhost') return { 种类: '不理' } // 别的机器上的文件
      const p = decodeURIComponent(u.pathname)
      return p.startsWith('/') ? { 种类: '本机', 路径: p } : { 种类: '不理' }
    } catch {
      return { 种类: '不理' }
    }
  }
  if (h.startsWith('/') || h.startsWith('~/')) return { 种类: '本机', 路径: h }
  return { 种类: '不理' }
}
