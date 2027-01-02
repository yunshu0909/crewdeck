import { useEffect, useState, type ReactNode } from 'react'
import type { DraftSummary, GuardState, LogEntry, WaitView } from '../../shared/types'
import { linkKind, parseMarkdown, type Block, type Inline } from '../../shared/markdown'
import { codexWriterLock } from '../../shared/outcome'

// 对话里的几样东西（设计规范 7.2）：过程行、交付卡、出错块、起草的员工、设定被改了、在干活的小块。

/** 把换行和多余空白压掉；所有摘要都走这里，最多 60 字（含末尾「…」）。 */
function capCommand(s: string): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > 60 ? `${t.slice(0, 59)}…` : t
}

/** 把一段 Shell 拆成词：引号里的空格留在一个词里，反斜杠转义去壳，重定向和分隔符单独成词。 */
function shellTokens(s: string): string[] {
  const out: string[] = []
  let cur = ''
  let quote: '"' | "'" | undefined
  const flush = () => {
    if (cur) {
      out.push(cur)
      cur = ''
    }
  }
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!
    if (quote === "'") {
      if (ch === "'") quote = undefined
      else cur += ch
      continue
    }
    if (quote === '"') {
      if (ch === '\\' && i + 1 < s.length) cur += s[++i]!
      else if (ch === '"') quote = undefined
      else cur += ch
      continue
    }
    if (ch === '\\' && i + 1 < s.length) {
      cur += s[++i]!
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    if (/\s/.test(ch)) {
      flush()
      continue
    }
    if (ch === ';' || ch === '|' || ch === '&') {
      flush()
      const next = s[i + 1]
      if (ch === '&' && next === '&') {
        out.push('&&')
        i++
      } else if (ch === '|' && next === '|') {
        out.push('||')
        i++
      } else if (ch === '|') out.push('|')
      else if (ch === '&' && next === '>') {
        out.push('&>')
        i++
      } else out.push(';')
      continue
    }
    if (ch === '>' || ch === '<') {
      flush()
      let op = ch
      if (s[i + 1] === ch) {
        op += ch
        i++
      } else if (ch === '>' && s[i + 1] === '&') {
        op = '>&'
        i++
      }
      out.push(op)
      continue
    }
    cur += ch
  }
  flush()
  return out
}

const SEGMENT_END = new Set([';', '&&', '||', '|'])

function commandSegments(tokens: string[]): string[][] {
  const out: string[][] = []
  let cur: string[] = []
  for (const t of tokens) {
    if (SEGMENT_END.has(t)) {
      if (cur.length) out.push(cur)
      cur = []
    } else cur.push(t)
  }
  if (cur.length) out.push(cur)
  return out
}

const baseFileName = (s: string) => s.split(/[\\/]/).filter(Boolean).at(-1) ?? s

/** 一段命令里 cat/tee 写到的文件；只认重定向和 tee 的文件参数，cat 的参数是读的、不算。 */
function writeTarget(seg: string[]): string | undefined {
  const head = seg.findIndex((t) => {
    const b = baseFileName(t)
    return b === 'cat' || b === 'tee'
  })
  if (head < 0) return undefined
  let dest: string | undefined
  const tee = baseFileName(seg[head]!) === 'tee'
  for (let i = head + 1; i < seg.length; i++) {
    const t = seg[i]!
    if (t === '>' || t === '>>' || t === '&>') {
      const target = seg[i + 1]
      const fd = seg[i - 1]
      i++
      if (!target) continue
      if (fd && /^\d+$/.test(fd) && fd !== '1') continue // 2> 这类是错误输出，不是命令结果
      if (target === '/dev/null') continue
      if (!dest) dest = target
      continue
    }
    if (!tee) continue
    if (t === '<' || t === '<<') {
      i++
      continue
    }
    if (t.startsWith('-')) continue
    if (t === '/dev/null') continue
    if (!dest) dest = t
  }
  return dest
}

/** 一段命令是不是喂给解释器的一段脚本（python3 - <<'PY' 这类）；python -c 的引号里不算。 */
function interpreterOf(seg: string[]): string | undefined {
  for (const t of seg) {
    const b = baseFileName(t)
    if (!['python', 'python3', 'node', 'bash', 'sh', 'ruby', 'perl'].includes(b)) continue
    if (seg.includes('-c') || seg.includes('-e')) return undefined
    return b
  }
  return undefined
}

/** 去掉 Shell 注释（引号里的 # 和词中间的 # 不算）：注释里的引号、重定向不该参与判断。 */
function stripShellComments(s: string): string {
  let out = ''
  let quote: '"' | "'" | undefined
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!
    if (quote === "'") {
      out += ch
      if (ch === "'") quote = undefined
      continue
    }
    if (quote === '"') {
      out += ch
      if (ch === '\\' && i + 1 < s.length) out += s[++i]!
      else if (ch === '"') quote = undefined
      continue
    }
    if (ch === '\\' && i + 1 < s.length) {
      out += ch + s[++i]!
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      out += ch
      continue
    }
    if (ch === '#' && (i === 0 || /[\s;|&(]/.test(s[i - 1]!))) {
      while (i < s.length && s[i] !== '\n') i++
      if (i < s.length) out += '\n'
      continue
    }
    out += ch
  }
  return out
}

/** 找第一个真正的 heredoc 开头（引号里的 << 不算，<<< 也不算），返回正文开始的位置。 */
function heredocAt(s: string): { start: number; end: number } | undefined {
  let quote: '"' | "'" | undefined
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!
    if (quote === "'") {
      if (ch === "'") quote = undefined
      continue
    }
    if (quote === '"') {
      if (ch === '\\') i++
      else if (ch === '"') quote = undefined
      continue
    }
    if (ch === '\\') {
      i++
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    if (ch !== '<' || s[i + 1] !== '<' || s[i + 2] === '<') continue
    let j = i + 2
    if (s[j] === '-') j++
    while (j < s.length && /\s/.test(s[j]!)) j++
    if (j >= s.length) return undefined
    const q = s[j]!
    if (q === "'" || q === '"') {
      j++
      while (j < s.length && s[j] !== q) {
        if (q === '"' && s[j] === '\\') j++
        j++
      }
      if (j < s.length) j++
    } else {
      while (j < s.length && !/[\s;|&<>]/.test(s[j]!)) j++
    }
    return { start: i, end: j }
  }
  return undefined
}

/** 命令标题去掉外面那层「/bin/zsh -lc "…"」，只留里面的命令；长命令和 heredoc 压成一行摘要。 */
export function bareCommand(t: string): string {
  const m = /^\S*\/(?:ba|z)?sh\s+-l?c\s+(["'])([\s\S]*)\1\s*$/.exec(t.trim())
  const s = stripShellComments((m ? m[2]! : t).trim()).trim()
  const h = heredocAt(s)
  if (!h) return capCommand(s)
  const pre = s.slice(0, h.start)
  // 分隔符后面的同一行：`> 文件`、`| tee 文件`、注释；正文在下一行，不读
  const post = (s.slice(h.end).split('\n')[0] ?? '').trim()
  const segs = commandSegments(shellTokens(`${pre} ${post}`))
  for (const seg of segs) {
    const dest = writeTarget(seg)
    if (dest) return capCommand(`写 ${baseFileName(dest)}`)
  }
  for (const seg of segs) {
    const interp = interpreterOf(seg)
    if (interp) return capCommand(`跑 ${interp}（一段脚本）`)
  }
  // 认不出写到哪个文件：只留正文前那一小段，绝不把脚本正文带出来
  const head = pre.trim().split('\n').filter((l) => l.trim()).at(-1) ?? pre
  return capCommand(`${head.trim()}（一段脚本）`)
}


const errText = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

const DocIcon = () => (
  <svg width="17" height="17" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 1.5h5l3 3v10H4z" />
    <path d="M6.5 8h3M6.5 10.5h3" strokeLinecap="round" />
  </svg>
)
const PersonIcon = () => (
  <svg width="17" height="17" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
    <circle cx="8" cy="5.5" r="2.8" />
    <path d="M2.8 14c.6-2.6 2.6-4 5.2-4s4.6 1.4 5.2 4" />
  </svg>
)

interface StepContent {
  种类?: string
  标题?: string
  结果?: string
  输出?: string
  文件?: string[]
}
const VERB: Record<string, string> = { 命令: '跑命令', 读文件: '读文件', 改文件: '改文件', 其他: '做了' }

/** 过程摘要里的一步：命令只露摘要；没做成、没跑完的注明（退出码这些在原始记录里）。 */
export function stepNote(c: { 种类?: string; 标题?: string; 结果?: string }): string {
  const t = c.种类 === '命令' ? bareCommand(c.标题 ?? '') : (c.标题 ?? '')
  const r = c.结果 ?? ''
  return `${VERB[c.种类 ?? ''] ?? '做了'} ${t}${/^没跑完/.test(r) ? '（没跑完）' : /^(失败|没做)/.test(r) ? '（没做成）' : ''}`
}

/** 一轮里的真步骤（命令、改文件这些；「进度：」那几句不算）。 */
export const realSteps = (steps: LogEntry[]) => steps.filter((e) => (e.内容 as StepContent)?.种类 !== '进度')

/** 过程摘要的几行：按顺序列这一段的每一句进度和每一步（真步骤不再因为有进度就被藏掉）。 */
export function stepNotes(steps: Array<{ 内容?: unknown }>): string[] {
  return steps.map((e) => {
    const c = (e.内容 ?? {}) as StepContent
    return c.种类 === '进度' ? String(c.标题 ?? '') : stepNote(c)
  })
}

/** 用了多久：「45 秒」「3 分钟」「1 小时 5 分」。 */
function took(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s} 秒`
  const m = Math.round(s / 60)
  if (m < 60) return `${m} 分钟`
  return `${Math.floor(m / 60)} 小时 ${m % 60} 分`
}

/** 过程行：「⎿ 跑了 5 条命令，改了 1 个文件 · 用了 3 分钟」，点开一步一句，最下面「看原始记录」。 */
export function StepsLine(props: { steps: LogEntry[]; 用时?: number; onRaw: (steps: LogEntry[]) => void }) {
  const real = realSteps(props.steps)
  if (!real.length) return null
  const n = { 命令: 0, 改文件: 0, 读文件: 0, 其他: 0 }
  for (const e of real) {
    const k = (e.内容 as StepContent)?.种类
    if (k === '命令' || k === '改文件' || k === '读文件') n[k]++
    else n.其他++
  }
  const parts = [
    n.命令 ? `跑了 ${n.命令} 条命令` : '',
    n.改文件 ? `改了 ${n.改文件} 个文件` : '',
    n.读文件 ? `读了 ${n.读文件} 个文件` : '',
    n.其他 ? `还有 ${n.其他} 步` : ''
  ].filter(Boolean)
  const ms = props.用时
  return (
    <details className="steps">
      <summary>
        {parts.join('，')}
        {typeof ms === 'number' && Number.isFinite(ms) ? ` · 用了 ${took(ms)}` : ''}
      </summary>
      <ol>
        {stepNotes(props.steps).map((x, i) => (
          <li key={i}>{x}</li>
        ))}
      </ol>
      {real.length > 0 && (
        <button type="button" className="raw" onClick={() => props.onRaw(real)}>
          看原始记录
        </button>
      )}
    </details>
  )
}

/** 「看原始记录」盖上来的那张面板里的内容：完整命令、结果、输出。 */
export function RawSteps({ steps }: { steps: LogEntry[] }) {
  return (
    <div className="raw-list">
      {steps.map((e) => {
        const c = e.内容 as StepContent
        return (
          <div key={e.序号} className="raw-step">
            <div className="raw-h">
              {VERB[c.种类 ?? ''] ?? '做了'}　{c.结果 ?? ''}
            </div>
            <pre>{c.标题 ?? ''}</pre>
            {c.文件?.length ? <pre>{c.文件.join('\n')}</pre> : null}
            {c.输出?.trim() ? <pre className="out">{c.输出}</pre> : null}
          </div>
        )
      })}
    </div>
  )
}

/** 先按本机路径去重，再限制网页卡数量。正文里的普通文档不占名额。 */
function localLinks(text: string) {
  const out = new Map<string, { href: string; 名字: string }>()
  const inl = (xs: Inline[]) => {
    for (const x of xs) {
      if (x.t === 'link') {
        const k = linkKind(x.href)
        if (k.种类 !== '本机') continue
        const file = k.路径.replace(/(#L\d+(-L?\d+)?|:\d+(:\d+)?)$/, '')
        if (!out.has(file)) out.set(file, { href: x.href, 名字: flat(x.c) })
      } else if (x.t === 'b' || x.t === 'i') inl(x.c)
    }
  }
  const flat = (xs: Inline[]): string => xs.map((x) => (x.t === 'text' || x.t === 'code' ? x.v : flat(x.c))).join('')
  const block = (b: Block) => {
    if (b.t === 'p' || b.t === 'h' || b.t === 'quote') inl(b.c)
    else if (b.t === 'ul' || b.t === 'ol') for (const it of b.items) (inl(it.c), (it.sub ?? []).forEach(block))
    else if (b.t === 'table') for (const r of [b.head, ...b.rows]) r.forEach(inl)
  }
  parseMarkdown(text).forEach(block)
  return out
}

const baseName = (href: string) => {
  const p = href.replace(/^file:\/\//i, '').replace(/(#L\d+(-L?\d+)?|:\d+(:\d+)?)$/, '')
  try {
    return decodeURIComponent(p.split('/').filter(Boolean).at(-1) ?? p)
  } catch {
    return p.split('/').filter(Boolean).at(-1) ?? p
  }
}

function DeliveryActions({ href, file, title, onOpen }: { href: string; file: string; title: string; onOpen: (href: string) => void }) {
  const [misses, setMisses] = useState(0)
  useEffect(() => {
    if (!misses) return
    const timer = window.setTimeout(() => setMisses(0), 3000)
    return () => window.clearTimeout(timer)
  }, [misses])
  const reveal = async () => {
    const found = await window.crewdeck.revealDelivery(href).catch(() => false)
    setMisses(n => found ? 0 : n + 1)
  }
  return (
    <span className="deliver-actions">
      <button type="button" className="deliver-reveal" title="在访达中显示" aria-label={`在访达中显示 ${file}`} onClick={reveal}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
          <path d="M1.8 4.2a1 1 0 0 1 1-1h3.4l1.4 1.6h5.6a1 1 0 0 1 1 1v6.4a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1z" />
        </svg>
      </button>
      <button type="button" className="btn" onClick={() => onOpen(href)} aria-label={`打开 ${title}`}>打开</button>
      {misses > 0 && <span role="status">找不到这个文件</span>}
    </span>
  )
}

/** 只有本机 .html 单独出卡。被进度或选项折掉的文档链接保留文字入口。 */
export function DeliveryCards(props: { text: string; body: string; onOpen: (href: string) => void }) {
  const all = localLinks(props.text)
  if (!all.size) return null
  const shown = props.body === props.text ? all : localLinks(props.body)
  const links = []
  const hidden = []
  for (const [file, link] of all) {
    if (/\.html$/i.test(file)) links.push({ ...link, file: file.slice(file.lastIndexOf('/') + 1) })
    else if (!shown.has(file)) hidden.push(link)
  }
  return (
    <>
      {hidden.length > 0 && (
        <div className="hidden-links">
          {hidden.map(l => (
            <a key={l.href} href={l.href} onClick={e => {
              e.preventDefault()
              props.onOpen(l.href)
            }}>{l.名字 || baseName(l.href)}</a>
          ))}
        </div>
      )}
      {links.slice(0, 3).map((l) => {
        const file = baseName(l.href)
        const title = l.名字.trim() && l.名字.trim() !== l.href ? l.名字.trim() : file
        return (
          <div className="card deliver" key={l.href} data-deliver={l.href}>
            <span className="ic">
              <DocIcon />
            </span>
            <span className="grow">
              <span className="t">{title}</span>
              {title !== file && <span className="s">{file}</span>}
            </span>
            <DeliveryActions href={l.href} file={l.file} title={title} onOpen={props.onOpen} />
          </div>
        )
      })}
    </>
  )
}

/** 出错块：红底，说清停在哪；只写查得到的（改过几个文件、跑过几条命令）。最后一轮才有按钮。 */
export function ErrorBlock(props: { seq?: number; unsent?: boolean; reason: string; steps: LogEntry[]; onResume?: () => Promise<void>; onRetry?: () => Promise<void>; onSwitchBrain?: () => void }) {
  const real = realSteps(props.steps)
  // 只数真发生了的：改文件要改成了；命令要真跑了（做完、失败、没跑完都算跑过；你拒绝了、作废了的没跑）
  const ok = (e: LogEntry) => /^做完了/.test((e.内容 as StepContent).结果 ?? '')
  const ran = (e: LogEntry) => !/^没做（/.test((e.内容 as StepContent).结果 ?? '') // 「没做（你拒绝了或作废了）」才是没跑；「没做成」是跑了没成
  const files = new Set(real.flatMap((e) => ((e.内容 as StepContent).种类 === '改文件' && ok(e) ? ((e.内容 as StepContent).文件 ?? []) : []))) // 只认报了改哪些文件的
  const cmds = real.filter((e) => (e.内容 as StepContent).种类 === '命令' && ran(e)).length
  const did = [files.size ? `改过 ${files.size} 个文件` : '', cmds ? `跑过 ${cmds} 条命令` : ''].filter(Boolean).join('、')
  // 写锁：这个对话被另一个 Codex 程序占着，给「重试 / 换大脑」，不再出「接着做」
  const locked = codexWriterLock(props.reason)
  const switchBtn = props.onSwitchBrain && (
    <button type="button" className="btn" onClick={props.onSwitchBrain}>
      换大脑
    </button>
  )
  return (
    <>
      <div className="err" role="group" aria-label="出错停住了" data-seq={props.seq}>
        <b>出错停住了。</b>
        {props.reason}
        {did ? `\n这一轮${did}。` : ''}
      </div>
      {(props.unsent || locked) && props.onRetry
        ? <ResumeButton label="重试" onResume={props.onRetry} extra={locked && switchBtn} />
        : locked ? switchBtn && <div className="opts">{switchBtn}</div>
          : props.onResume && <ResumeButton onResume={props.onResume} />}
    </>
  )
}

/** 「接着做」：替你说一句「先看看刚才做到哪了、哪些已经做完，再接着做」；没发出去时用「重试」发原话。 */
export function ResumeButton(props: { onResume: () => Promise<void>; label?: string; extra?: ReactNode }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string>()
  return (
    <div className="opts">
      <button
        type="button"
        className="btn"
        disabled={busy}
        onClick={() => {
          setBusy(true)
          setErr(undefined)
          props.onResume().catch((e) => {
            setErr(errText(e))
            setBusy(false)
          })
        }}
      >
        {props.label ?? '接着做'}
      </button>
      {props.extra}
      {err && <span className="bad-text">{err}</span>}
    </div>
  )
}

/** 总管起草的员工：名字 + 管什么 +「看一眼」「入职」；入职了写「已入职」。 */
export function DraftCard(props: { 名字: string; 头衔: string; /** 招的时候说了放哪个部门（#168）；没了：入职时它已经不在了；没放成：部门还在，没存上 */ 部门?: string | undefined; 没了?: true; 没放成?: true; done?: boolean; problems?: string[]; onPeek?: () => void; onHire?: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string>()
  const bad = !!props.problems?.length
  return (
    <div className="card draft-card" data-draft-card={props.名字}>
      <span className="ic">
        <PersonIcon />
      </span>
      <span className="grow">
        <span className="t">{props.名字}</span>
        <span className="s">{bad ? '还有问题，跟总管说改好再入职' : props.头衔}</span>
        {props.部门 && !props.done && <span className="s">入职后进「{props.部门}」</span>}
        {props.没了 && <span className="s">「{props.部门}」已经没有了，先放在「没分部门」</span>}
        {props.没放成 && <span className="s">没放进「{props.部门}」，部门的记录没存上，先放在「没分部门」</span>}
        {err && <span className="s bad-text">{err}</span>}
      </span>
      {props.done ? (
        <span className="s">已入职{props.部门 && !props.没了 && !props.没放成 ? ` · ${props.部门}` : ''}</span>
      ) : (
        <>
          <button type="button" className="btn" onClick={props.onPeek}>
            看一眼
          </button>
          <button
            type="button"
            className="btn pri"
            disabled={busy || bad}
            onClick={() => {
              setBusy(true)
              setErr(undefined)
              props.onHire?.().then(
                () => setBusy(false),
                (e) => {
                  setErr(errText(e))
                  setBusy(false)
                }
              )
            }}
          >
            入职
          </button>
        </>
      )}
    </div>
  )
}

/** 设定被改了 / 新来的：对话最后一张卡。点「看改了什么」在卡里展开；「用新的」之前不能发话。 */
export function GuardCard(props: {
  state: Exclude<GuardState, { 状态: '一致' }>
  /** 和正文出自同一次读取的状态；读的时候正被改着就没有。 */
  shown?: Exclude<GuardState, { 状态: '一致' }>
  files: Array<{ 文件: string; 内容: string }>
  onAccept: () => Promise<void>
  onRetry: () => void
}) {
  const [open, setOpen] = useState(false)
  const [err, setErr] = useState<string>()
  const fresh = props.state.状态 === '新来的'
  const g = props.shown
  useEffect(() => {
    if (!open || g) return
    const t = setTimeout(props.onRetry, 1000) // 读的那一刻正被改着：过一秒再看
    return () => clearTimeout(t)
  }, [open, g, props.onRetry])
  return (
    <div className="card guard" role="group" aria-label="设定">
      <div className="guard-h">
        <span className="grow">
          {props.state.状态 === '新来的' ? '这是新来的员工，先看一眼它的设定' : `它的设定在 Crewdeck 以外被改了（${props.state.变化.map((c) => c.文件).join('、')}）`}
          <span className="s">{fresh ? '看过点「用这些」，就照它们来；之前不能跟它说话。' : '看过点「用新的」才照新的来；之前不能跟它说话。'}</span>
        </span>
        <button type="button" className="btn" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          {fresh ? '看一眼' : '看改了什么'}
        </button>
        <button type="button" className="btn pri" onClick={() => props.onAccept().catch((e) => setErr(errText(e)))}>
          {fresh ? '用这些' : '用新的'}
        </button>
      </div>
      {err && <div className="bad-text pad">{err}</div>}
      {open && (
        <div className="review-b">
          {!g ? (
            <div className="muted">这些文件正在被改，过一会儿再看</div>
          ) : g.状态 === '新来的' ? (
            props.files.map((f) => (
              <div key={f.文件}>
                <div className="file">{f.文件}</div>
                <pre>{f.内容}</pre>
              </div>
            ))
          ) : (
            g.变化.map((c) => (
              <div key={c.文件}>
                <div className="file">
                  {c.文件}（{c.怎么变}）
                </div>
                <div className="pair">
                  <div>
                    <div className="lbl">之前</div>
                    <pre>{c.之前 ?? (c.怎么变 === '新加' ? '（没有）' : '（太大或不是文字，只能告诉你变了）')}</pre>
                  </div>
                  <div>
                    <div className="lbl">现在</div>
                    <pre>{c.之后 ?? (c.怎么变 === '删了' ? '（删掉了）' : '（太大或不是文字，只能告诉你变了）')}</pre>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  )
}

/** 在干活：灰底小块里三个跳动的点 + 一句在干什么（只有一条，在最下面）。 */
export function Typing({ text, wait, now = Date.now() }: { text: string; wait?: WaitView; now?: number }) {
  return (
    <div className="typing" aria-label="正在干">
      <span className="dots">
        <i />
        <i />
        <i />
      </span>
      <span className="what">{wait ? <WaitSteps wait={wait} now={now} /> : text}</span>
    </div>
  )
}

/** #118 新建会话的等待行：每步一个圈（没到灰圈、正在做转圈、做完打勾），满 5 秒补「已 N 秒 · 平时约 X 秒」。 */
function WaitSteps({ wait, now }: { wait: WaitView; now: number }) {
  const secs = Math.max(0, Math.floor((now - wait.起) / 1000))
  return (
    <span className="wait-steps">
      {wait.步骤.map((step, i) => <span key={step} className={'s' + (i < wait.到 ? ' ok' : i === wait.到 && !(wait.开会话中 && i === wait.步骤.length - 1) ? ' now' : '')}>{step}</span>)}
      {secs >= 5 && <span className="t">已 {secs} 秒 · 平时约 {wait.平时} 秒</span>}
    </span>
  )
}

export type { DraftSummary }
