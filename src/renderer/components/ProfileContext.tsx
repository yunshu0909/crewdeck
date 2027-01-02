import { useEffect, useState } from 'react'
import type { ProfileContext } from '../../shared/types'
import '../styles/profile-tabs.css'

/** 开场说明各节归到面板上的几块（名字照 instructionSections）。 */
const GROUPS: Array<{ key: string; 名: string; 节: string[] }> = [
  { key: 'helpers', 名: '帮手说明', 节: ['帮手名单'] },
  { key: 'page', 名: '长期页', 节: ['长期页'] },
  { key: 'old', 名: '旧记忆', 节: ['你记得的事'] },
  { key: 'unfiled', 名: '待归位', 节: ['待归位'] },
  { key: 'daily', 名: '日报', 节: ['最近的日报'] },
  { key: 'who', 名: '它是谁', 节: ['身份'] },
  { key: 'methods', 名: '方法位置', 节: ['做事方法'] },
  { key: 'fixed', 名: '固定说明', 节: ['在哪干活', '例行任务', '在盯', '规矩', '派活'] }
]
const SHORT: Record<string, string> = { 在哪干活: '目录', 例行任务: '例行', 在盯: '在盯', 规矩: '规矩', 派活: '派活' }
export const FIXED_NAMES: Record<string, string> = { 在哪干活: '在哪干活', 例行任务: '怎么记例行任务', 在盯: '怎么盯行情', 规矩: '基本规矩', 派活: '怎么派活给帮手' }

export function groupSizes(ctx?: ProfileContext) {
  const size = (names: string[]) => ctx?.开场?.块.filter(b => names.includes(b.名)).reduce((a, b) => a + b.字, 0) ?? 0
  return Object.fromEntries(GROUPS.map(g => [g.key, size(g.节)])) as Record<string, number>
}

/** 资料打开期间轮询（和帮手名单一样），只在内容变了才重画。 */
export function useProfileContext(employee: string, refresh: unknown) {
  const [ctx, setCtx] = useState<ProfileContext>()
  useEffect(() => {
    let closed = false
    let timer: ReturnType<typeof setTimeout>
    let previous = ''
    const load = async () => {
      const next = await window.crewdeck.profileContext(employee)
        .catch((e): ProfileContext => ({ 读不到: String((e as Error)?.message ?? e), 另附: 0, 方法: [] }))
      if (closed) return
      const snapshot = JSON.stringify(next)
      if (snapshot !== previous) setCtx(next)
      previous = snapshot
      timer = setTimeout(load, 1500)
    }
    void load()
    return () => { closed = true; clearTimeout(timer) }
  }, [employee, refresh])
  return ctx
}

const n = (v: number) => v.toLocaleString('en-US')

export function ContextSummary({ ctx }: { ctx?: ProfileContext }) {
  const sizes = groupSizes(ctx)
  const open = ctx?.开场
  const parts = GROUPS.filter(g => sizes[g.key]! > 0).map(g => ({ ...g, 字: sizes[g.key]! }))
  if (open?.换行) parts.push({ key: 'gap', 名: '换行', 节: [], 字: open.换行 })
  return <section className="ctx-sum" aria-label="开场说明字数">
    <div className="ctx-top">
      <span>按当前设置新开对话会带入</span>
      <b>{ctx === undefined ? '…' : open ? n(open.总) + ' 字' : '读不到'}</b>
    </div>
    {open && <div className="ctx-bar" aria-hidden="true">
      {parts.map(p => <i key={p.key} className={'seg-' + p.key} style={{ flexGrow: p.字 }} />)}
    </div>}
    {open && <div className="ctx-legend">
      {parts.map(p => <span key={p.key}><i className={'ldot seg-' + p.key} />{p.名} {n(p.字)}</span>)}
    </div>}
    {ctx?.读不到 && <div className="bad-text ctx-err">{ctx.读不到}</div>}
    <div className="ctx-extra">
      <span>每轮另附 · 帮手名单</span>
      <span>{ctx?.另附 ? n(ctx.另附) + ' 字' : '未附'}</span>
    </div>
    <div className="ctx-note">新开对话时交给它，之后留在上下文里；接回旧会话有变化才补发；大脑自带不算在内。</div>
  </section>
}

export function FixedRules({ ctx }: { ctx?: ProfileContext }) {
  const [open, setOpen] = useState(false)
  const blocks = ctx?.开场?.块.filter(b => FIXED_NAMES[b.名]) ?? []
  const total = blocks.reduce((a, b) => a + b.字, 0)
  if (!blocks.length) return null
  return <section className="ctx-fixed" aria-label="固定说明">
    <h4>
      <span>固定说明（{blocks.map(b => SHORT[b.名]).join('/')}）<span className="cnt">{n(total)} 字</span></span>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '收起 ▴' : '展开 ▾'}</button>
    </h4>
    {open && <div className="box">
      {blocks.map(b => <div className="line" key={b.名}><span className="grow">{FIXED_NAMES[b.名]}</span><span className="muted">{n(b.字)} 字</span></div>)}
    </div>}
    <div className="note">每个员工都有，Crewdeck 自带；分身少一段「怎么记例行任务」{blocks.some(b => b.名 === '在盯') ? '。「怎么盯行情」只有在盯行情的员工才有' : ''}</div>
  </section>
}

export function MethodsSection({ ctx }: { ctx?: ProfileContext }) {
  const pos = groupSizes(ctx).methods
  if (!ctx?.方法.length) return null
  return <section aria-label="做事方法">
    <h4><span>做事方法 · {ctx.方法.length} 份 <span className="cnt">只带位置 {n(pos ?? 0)} 字</span></span></h4>
    <div className="box">
      {ctx.方法.map(m => <div className="line" key={m.文件}><span className="grow one" title={m.文件}>{m.文件}</span><span className="muted">{m.字 === undefined ? '读不到' : '全文 ' + n(m.字) + ' 字'}</span></div>)}
    </div>
    <div className="note">全文由员工开工前自己翻，不算进开场字数</div>
  </section>
}

export const fmt = n
