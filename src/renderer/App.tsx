import { KeyCard } from './components/KeyCard'
import { Component, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { BRAIN_IDS, BRAIN_NAMES, type CloneCloseResult, type DraftSummary, type EmployeeDetail, type EmployeeSummary, type LogEntry, type Live, type Runtime, type TextResult, type UnseenState } from '../shared/types'
import type { Transfer } from './components/brainChoice'
import { BrainLine } from './components/BrainLine'
import { Profile } from './components/Profile'
import { FileCard, type CardView } from './components/FileCard'
import { LinkHandler } from './components/Markdown'
import { CloneCloseSheet, HandoffSheet, Sheet, closeQuestionChanged, isCloseQuestion } from './components/Overlays'
import { Composer } from './components/Composer'
import { readBase64, dropPreview, toPending, type PendingFile } from './components/Attachments'
import { DraftView } from './components/DraftView'
import { DraftCard, GuardCard, RawSteps } from './components/Cards'
import { useShownPastCard } from './components/WhatsNew'
import type { CardContent } from './components/ApprovalCard'
import type { SendFile } from '../shared/types'
import { Sidebar } from './components/Sidebar'
import { SidebarSearch } from './components/SidebarSearch'
import { actionsFor, useSidebarInfo } from './components/sidebarModel'
import { DeptPage } from './components/departments/DeptPage'
import { moveEmployee, useDepartments } from './components/departments/useDepartments'
import { ProgressPanel, ProgressTray, useTaskTray } from './components/ProgressTray'
import { isChoice, keepEarlier, Timeline, type LiveView } from './components/Timeline'
import { Avatar } from './components/Avatar'
import { plainLine } from '../shared/outcome'
import { linkKind } from '../shared/markdown'

const api = window.crewdeck

/** 一块出错不拖垮整个窗口。 */
export class Boundary extends Component<{ children: ReactNode; label: string }, { err?: string }> {
  state: { err?: string } = {}
  static getDerivedStateFromError(e: Error) {
    return { err: e.message }
  }
  render() {
    if (this.state.err) return <div className="banner bad">{this.props.label}显示不出来：{this.state.err}</div>
    return this.props.children
  }
}

const errText = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

export function App() {
  const [boot, setBoot] = useState<{ 根: string; 错误?: string }>()
  const [emps, setEmps] = useState<EmployeeSummary[]>([])
  const [sel, setSel] = useState<string>()
  const [notice, setNotice] = useState<{ id: string; seq: number }>()
  const chiefId = useRef<string | undefined>(undefined)
  const desk = useDepartments(emps) // 部门（#147）：选中哪个、右边那一页
  const sidebarInfo = useSidebarInfo(emps)
  // 所有「去看某个人」都走这里：右边那页让开，他不在现在这个部门就回「全部」。list 是刚拿到的新名册
  const go = useCallback((id: string | undefined, list?: EmployeeSummary[], see?: boolean) => {
    if (id) desk.reveal(id, list, see)
    setSel(id)
  }, [desk])
  // 总管起草的员工（没入职）、入职了的：每 5 秒、回到窗口时重读；它们是总管对话里的卡
  const [draftList, setDraftList] = useState<DraftSummary[]>([])
  const [hiredList, setHiredList] = useState<Array<{ id: string; 名字: string; 头衔: string; 时间: string }>>([])
  // 总管刚停手的那一瞬间，缓存里可能还是上一版草稿：等这次重读回来再让入职
  const [draftFresh, setDraftFresh] = useState(true)
  // 这次草稿列表读成了没有：没读成的，不拿上一次那张卡当新的（可能已经改坏了）
  const [draftsOk, setDraftsOk] = useState(true)
  // 晚到的旧请求不能盖掉新结果
  const draftSeq = useRef(0)
  const loadDrafts = useCallback(async () => {
    const seq = ++draftSeq.current
    try {
      const list = await api.listDrafts()
      if (seq !== draftSeq.current) return
      setDraftList(list)
      setDraftsOk(true)
    } catch {
      if (seq !== draftSeq.current) return
      setDraftList([])
      setDraftsOk(false)
    }
    try {
      const hired = await api.hired()
      if (seq === draftSeq.current) setHiredList(hired)
    } catch {
      // 已入职那几张读不出来不影响这次的草稿卡
    }
    if (seq === draftSeq.current) setDraftFresh(true)
  }, [])
  useEffect(() => {
    loadDrafts()
    const t = setInterval(loadDrafts, 5000)
    window.addEventListener('focus', loadDrafts)
    return () => {
      clearInterval(t)
      window.removeEventListener('focus', loadDrafts)
    }
  }, [loadDrafts])
  // 「看一眼」盖上来的那张：你看着的那一版（打开时的快照）；草稿之后又被改了，不悄悄换，提示你看新的
  const [viewing, setViewing] = useState<DraftSummary>()
  const latest = viewing ? draftList.find((d) => d.id === viewing.id) : undefined
  // 内容没变（凭据一样）就用最新的：你在外面修好了问题（比如建好了工作目录），检查结果跟着变
  const draft = viewing ? (latest && latest.凭据 === viewing.凭据 ? latest : viewing) : undefined
  // 「看新的」：换成现在这一版；连这一版都不在了就把预览收起来
  const setLatestDraft = () => {
    if (latest) setViewing(latest)
    else setOverlay(undefined)
  }
  const [detail, setDetail] = useState<EmployeeDetail>()
  // 资料（右边第二张卡）、盖上来的东西：同一时间只开一样；Esc 先关盖上来的，再关资料
  const [panel, setPanel] = useState<boolean | { page: string; daily: boolean }>(false)
  // 文件卡（0.8.4）：和资料同一个位置，同一时间只开一样。who 是它属于哪段对话；stack 是在卡里换过的上几份（最多 10 层）
  const [fileCard, setFileCard] = useState<{ who: string; href: string; view: CardView; stack: string[]; fresh?: string; gone?: string }>()
  const [overlay, setOverlay] = useState<'brain' | 'finder' | 'peek' | 'delete' | 'close-clone' | { 交接: string; text?: string; error?: string } | { 原始: LogEntry[] }>()
  const [cloneClose, setCloneClose] = useState<{
    id: string
    anchor: HTMLButtonElement
    question: Extract<CloneCloseResult, { 状态: '空闲' | '在干活' | '等你回答' }>
    busy?: boolean
    error?: string
  }>()
  const [openingClone, setOpeningClone] = useState(false)
  const focusClone = useRef<string | undefined>(undefined)
  const closedClone = useRef<(id: string, owner: string) => void>(() => undefined)
  // 没看的员工（侧栏的点）：主进程记着，变了推过来
  const [unseen, setUnseen] = useState<UnseenState>({ 名单: [], 数目: {}, 时间: {} })
  // 每个员工这会儿的状态、还在等你的卡、大脑是哪份；流式的字和正在跑的命令
  // 连接或交接时允许收起面板、切到另一位员工，结果仍归发起者。
  const [transfers, setTransfers] = useState<Record<string, Transfer | undefined>>({})
  const pendingBrainSettings = useRef(new Map<string, Promise<void>>())
  const [runtimes, setRuntimes] = useState<Record<string, Runtime>>({})
  const [lives, setLives] = useState<Record<string, LiveView>>({})
  // 现在选中的是谁（异步做完的事据此判断还该不该落到窗口上）
  const selNow = useRef<string | undefined>(undefined)
  selNow.current = sel
  const { trays, setTrays, activeTask, setSelectedTask, onCommand } = useTaskTray(api, sel, selNow)
  // 每个员工一份没发出去的草稿，切走再回来还在
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  // 每个员工等着发的附件，也是切走再回来还在
  const [attach, setAttach] = useState<Record<string, PendingFile[]>>({})
  // 每个员工发送失败提示的代数：重试成功后 +1，清掉那次失败留下的旧提示（不碰草稿和附件）
  const [hintResets, setHintResets] = useState<Record<string, number>>({})
  // 你在对话里做了一件事（发一句、回答、接着做、重试）：每次加一，聊天区据此回到最底下
  const [jumps, setJumps] = useState<Record<string, number>>({})
  const jump = (id: string) => setJumps((m) => ({ ...m, [id]: (m[id] ?? 0) + 1 }))
  const addFiles = (id: string, files: File[]) => {
    if (!files.length) return
    const add = files.map((f) => toPending(f, (x) => api.pathOf(x)))
    setAttach((m) => ({ ...m, [id]: [...(m[id] ?? []), ...add] }))
  }
  const removeFile = (id: string, key: string) =>
    setAttach((m) => {
      const gone = (m[id] ?? []).find((p) => p.key === key)
      if (gone) dropPreview(gone)
      return { ...m, [id]: (m[id] ?? []).filter((p) => p.key !== key) }
    })
  // 每个员工「框的代数」：点发送那一刻记下；中途换人、故意清框时 +1，迟到的失败不能再把旧字/旧附件放回新人的框里
  const boxSeq = useRef(new Map<string, number>())
  const bumpBox = useCallback((id: string) => {
    boxSeq.current.set(id, (boxSeq.current.get(id) ?? 0) + 1)
  }, [])
  // 点发送那一刻先把框收走：草稿还是刚发的那句才清；附件只从列表里拿掉，预览留到失败放回、成功再收
  const clearBoxNow = useCallback((id: string, text: string, files: PendingFile[]) => {
    setDrafts((m) => (m[id] === text ? { ...m, [id]: '' } : m))
    if (!files.length) return
    const keys = new Set(files.map((f) => f.key))
    setAttach((m) => {
      const cur = m[id] ?? []
      const left = cur.filter((x) => !keys.has(x.key))
      return left.length === cur.length ? m : { ...m, [id]: left }
    })
  }, [])
  // 没发出去再放回：只放回还空着的框，发送途中新写的、新加的不盖掉；附件按原顺序放回最前面
  const restoreBox = useCallback((id: string, text: string, files: PendingFile[], seq: number) => {
    if ((boxSeq.current.get(id) ?? 0) !== seq) return
    setDrafts((m) => (m[id] ? m : { ...m, [id]: text }))
    if (!files.length) return
    setAttach((m) => {
      const cur = m[id] ?? []
      const have = new Set(cur.map((x) => x.key))
      const back = files.filter((f) => !have.has(f.key))
      return back.length ? { ...m, [id]: [...back, ...cur] } : m
    })
  }, [])
  const [error, setError] = useState<string>()

  const refreshList = useCallback(async (keep?: string) => {
    const list = await api.list()
    setEmps(list)
    setSel((cur) => keep ?? cur ?? list[0]?.id)
    return list
  }, [])

  // 总管文件夹换成别人（同名删了又建、从访达拷回一份新的）：旧总管没发出去的草稿和附件不给下一位
  const lastChief = useRef<string | undefined>(undefined)
  const clearDraftBox = useCallback((id: string) => {
    bumpBox(id)
    setDrafts((m) => (m[id] ? { ...m, [id]: '' } : m))
    setAttach((m) => {
      const old = m[id] ?? []
      if (!old.length) return m
      old.forEach(dropPreview)
      return { ...m, [id]: [] }
    })
  }, [])
  useEffect(() => {
    const chief = emps.find((e) => e.总管)
    if (!chief) {
      // 总管这会儿不在了：它没发出去的半句话和附件先清掉，别留给之后同名的下一位
      clearDraftBox('总管')
      return
    }
    if (lastChief.current !== undefined && chief.身份 !== lastChief.current) clearDraftBox(chief.id)
    lastChief.current = chief.身份
  }, [emps, clearDraftBox, bumpBox])

  useEffect(() => {
    void (async () => {
      setBoot(await api.boot())
      await refreshList()
    })().catch((e) => setError(errText(e)))
    // 回到窗口时重读一遍：你在别处改了又改回来，状态跟着变
    const onFocus = () => {
      void refreshList().catch(() => undefined)
      rereadCard.current() // 回到窗口：文件卡里的重读一遍
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refreshList])

  useEffect(() => {
    if (!sel) return setDetail(undefined)
    // 重读详情（只有最后 200 条）：已经往上翻出来的更早内容接在前面，不丢
    api.detail(sel, notice?.id === sel ? notice.seq : undefined).then(
      (d) => { if (selNow.current === sel) setDetail((old) => keepEarlier(old, d)) },
      (e) => { if (selNow.current === sel) setError(errText(e)) }
    )
    api.runtime(sel).then((r) => setRuntimes((m) => ({ ...m, [sel]: r })), () => undefined)
  }, [sel, emps, notice])

  // 「手上的活」只在换员工时取一次，之后靠主进程推的变化；不跟着侧栏状态刷新反复读盘。
  // 取回之前先来了推送的，以推送为准（用代数挡住迟到的旧回执）。
  const trayFetch = useRef(new Map<string, number>())
  useEffect(() => {
    if (!sel) return
    const seq = (trayFetch.current.get(sel) ?? 0) + 1
    trayFetch.current.set(sel, seq)
    api.progress(sel).then((v) => {
      if (trayFetch.current.get(sel) === seq) setTrays((m) => ({ ...m, [sel]: v }))
    }, () => undefined)
  }, [sel])

  // 文件卡属于那段对话：切到别的员工就关掉
  useEffect(() => {
    cardSeq.current++
    setFileCard((c) => (c && c.who !== sel ? undefined : c))
  }, [sel])

  // 打开资料时重读一遍（员工聊天里新记、改、删了例行任务，列表跟着变）
  useEffect(() => {
    if (!panel || !sel) return
    const id = sel
    api.detail(id).then((d) => setDetail((old) => keepEarlier(old, d)), () => undefined)
  }, [panel, sel])

  useEffect(() => {
    return api.onLive((l: Live) => {
      const id = l.员工
      if (l.t === 'handover') {
        setTransfers(all => {
          const t = all[id]
          return t?.request === l.request ? { ...all, [id]: { ...t, phase: l.路线?.阶段 ?? 'handover', ...(l.路线 ? { 路线: l.路线 } : {}) } } : all
        })
      } else if (l.t === 'entry') {
        setDetail((d) => (d && d.概要.id === id && !d.对话.some((e) => e.序号 === l.entry.序号) ? { ...d, 对话: [...d.对话, l.entry] } : d))
        if (l.entry.类 === '你') setLives(m => m[id]?.发送预览 ? { ...m, [id]: { ...m[id], 发送预览: undefined } } : m)
        if (l.entry.类 === '员工') setLives((m) => ({ ...m, [id]: { ...m[id], text: '', steps: m[id]?.steps ?? [] } }))
        if (l.entry.类 === '过程') {
          const c = l.entry.内容 as { 步骤号?: string; 种类?: string; 标题?: string; 结果?: string }
          const step = c?.步骤号
          const progress = c?.种类 === '进度' && !!c.标题
          if (step || progress)
            setLives((m) => {
              const cur = m[id] ?? { text: '', steps: [] }
              const done = step ? cur.steps.find((s) => s.itemId === step) : undefined
              const next: LiveView = { ...cur, text: cur.text ?? '', ...(step ? { steps: cur.steps.filter((s) => s.itemId !== step) } : {}) }
              if (progress) {
                next.进度 = plainLine(c.标题!)
                next.进度在第 = cur.n ?? 0
              } else if (step) {
                // 一步做完：记下它，两步之间用「刚跑完… · 第 N 步（已经 N 秒）」补空档
                next.last = {
                  种类: c.种类 ?? done?.种类 ?? '其他',
                  标题: c.标题 ?? done?.标题 ?? '',
                  结束: Date.now(),
                  ...(c.结果 ? { 结果: c.结果 } : {}),
                  ...(done?.第 ? { 第: done.第 } : {})
                }
              }
              return { ...m, [id]: next }
            })
        }
        // 真开新的一轮：上一轮的「刚跑完…」和「进度：」不再算数（同轮答题插话不算新轮，见 onSent）
        if (l.entry.类 === '标记' && l.entry.内容 === '开始') setLives((m) => (m[id] ? { ...m, [id]: { ...m[id], last: undefined, 进度: undefined, 进度在第: undefined } } : m))
        if (l.entry.类 === '确认' || l.entry.类 === '标记') api.runtime(id).then((r) => setRuntimes((m) => ({ ...m, [id]: r })), () => undefined)
      } else if (l.t === 'delta') {
        setLives((m) => ({ ...m, [id]: { ...m[id], text: l.replace ? l.text : (m[id]?.text ?? '') + l.text, steps: m[id]?.steps ?? [] } }))
      } else if (l.t === 'step-start') {
        setLives((m) => ({
          ...m,
          [id]: { ...m[id], text: m[id]?.text ?? '', steps: [...(m[id]?.steps ?? []), { itemId: l.itemId, 种类: l.种类, 标题: l.标题, 最后一行: '', 开始: Date.now(), 第: (m[id]?.n ?? 0) + 1 }], n: (m[id]?.n ?? 0) + 1 }
        }))
      } else if (l.t === 'step-output') {
        const lastLine = l.text.trim().split('\n').at(-1) ?? ''
        setLives((m) => ({ ...m, [id]: { ...m[id], text: m[id]?.text ?? '', steps: (m[id]?.steps ?? []).map((s) => (s.itemId === l.itemId && lastLine ? { ...s, 最后一行: lastLine.slice(0, 120) } : s)) } }))
      } else if (l.t === 'status') {
        setEmps((list) => list.map((e) => (e.id === id ? { ...e, 状态: l.状态, 在想: l.在想 } : e)))
        if (l.发送预览 || l.连接供应商 || l.状态 === '空闲') setLives(m => ({ ...m, [id]: { text: '', steps: [], 发送预览: l.发送预览, 唤醒中: l.唤醒中, 连接供应商: l.连接供应商, 等待: l.等待 } }))
        else if (l.唤醒中) setLives(m => ({ ...m, [id]: { ...(m[id] ?? { text: '', steps: [] }), 唤醒中: true, 连接供应商: undefined, 等待: l.等待 } }))
        else setLives(m => m[id]?.连接供应商 || m[id]?.唤醒中 || m[id]?.等待 ? { ...m, [id]: { ...m[id], 唤醒中: undefined, 连接供应商: undefined, 等待: undefined } } : m)
        if (l.状态 === '空闲') {
          rereadCard.current(id) // 一轮干完：它手上的文件可能改了，卡里的重读一遍
          if (id === chiefId.current) {
            // 只有总管自己停手才动草稿卡：别的员工干完不能打断你正在点的「入职」
            setDraftFresh(false) // 先别拿缓存里的上一版；这次重读回来再出卡
            loadDrafts() // 总管停手了：马上重读一次草稿，草稿卡当场出来，不等下一个 5 秒
          }
        }
        api.runtime(id).then((r) => setRuntimes((m) => ({ ...m, [id]: r })), () => undefined)
      } else if (l.t === 'queue') {
        setEmps((list) => list.map((e) => (e.id === id ? { ...e, 等你回答: l.等你回答 } : e)))
        setRuntimes((m) => ({ ...m, [id]: { ...(m[id] ?? { 状态: '空闲', 待答: [] }), 队列: l.队列 } }))
      } else if (l.t === 'tasks') {
        setEmps((list) => list.map((e) => (e.id === id ? { ...e, 后台活: l.后台活, 后台在做: l.后台在做 } : e)))
      } else if (l.t === 'tray') {
        trayFetch.current.set(id, (trayFetch.current.get(id) ?? 0) + 1)
        setTrays((m) => ({ ...m, [id]: l.托盘 }))
      } else if (l.t === 'clone-deferred') {
        setEmps((list) => list.map((e) => e.id === id && e.分身 ? { ...e, 分身: { ...e.分身, 做完就关: l.开着 } } : e))
      } else if (l.t === 'clone-closed') {
        closedClone.current(id, l.本人)
      } else if (l.t === 'clone-error') {
        setError(l.错误)
      } else if (l.t === 'unseen') {
        setUnseen({ 名单: l.名单, 数目: l.数目, 时间: l.时间 })
      } else if (l.t === 'go') {
        goTo.current(id, l.序号)
      } else if (l.t === 'turn') {
        setEmps((list) => list.map((e) => (e.id === id ? { ...e, 结果: l.结果 } : e)))
      } else if (l.t === 'info') {
        setRuntimes((m) => ({ ...m, [id]: { ...(m[id] ?? { 状态: '空闲', 待答: [] }), 大脑: l.info } }))
      } else if (l.t === 'model-versions') {
        // 后台读完记录、或员工报了新版本：已经拿到的 Claude Code 名单一起换上新版本号
        setRuntimes((m) => Object.fromEntries(Object.entries(m).map(([k, r]) => [k, r.能选 ? { ...r, 能选: { ...r.能选, 版本: l.版本 } } : r])))
      } else if (l.t === 'claude-models') {
        // 问到了 Claude Code 新的模型列表：已经拿到 Claude Code 名单的员工一起换上
        setRuntimes((m) => Object.fromEntries(Object.entries(m).map(([k, r]) => [k, r.能选 ? { ...r, 能选: l.能选 } : r])))
      }
    })
  }, [loadDrafts])

  const summary = emps.find((e) => e.id === sel)
  const profileClones = summary ? emps.filter((e) => e.分身?.本人 === (summary.分身?.本人 ?? summary.id)) : []
  chiefId.current = emps.find((e) => e.总管)?.id
  const blocked = summary
    ? summary.问题.length
      ? '这个员工的设置有问题，修好之前不能说话'
      : summary.核对.状态 !== '一致'
        ? '先看一眼它的设定'
        : undefined
    : '没有选员工'

  const onSent = (id: string, entry: LogEntry) => {
    setDetail((d) => (d && d.概要.id === id && !d.对话.some((e) => e.序号 === entry.序号) ? { ...d, 对话: [...d.对话, entry] } : d))
  }
  // 选一位员工：侧栏点、⌘1～⌘9、找员工回车都走这一条（重读名册：设定在外面被改了马上看得到）
  const selectEmp = (id: string, see?: boolean) => {
    setNotice(undefined)
    go(id, undefined, see)
    void refreshList().catch(() => undefined)
  }
  closedClone.current = (id, owner) => {
    setEmps((list) => list.filter((e) => e.id !== id))
    if (sel === id) { setSel(owner); desk.follow(owner) }
    if (cloneClose?.id === id) {
      setCloneClose(undefined)
      setOverlay((current) => current === 'close-clone' ? undefined : current)
    }
    clearDraftBox(id)
  }
  const openClone = async (owner: string) => {
    setOpeningClone(true)
    setError(undefined)
    try {
      const opened = await api.openClone(owner)
      focusClone.current = opened.id
      setEmps(opened.员工)
      setPanel(false)
      go(opened.id, opened.员工)
    } catch (err) {
      setError(errText(err))
    } finally {
      setOpeningClone(false)
    }
  }
  const askCloseClone = async (id: string, anchor: HTMLButtonElement) => {
    setError(undefined)
    try {
      // 只问不关：空闲也先弹框确认（定稿 specs/分身关闭确认）
      const question = await api.closeClone(id, 'ask')
      if (question.状态 !== '空闲' && question.状态 !== '在干活' && question.状态 !== '等你回答') return
      setCloneClose({ id, anchor, question })
      setOverlay('close-clone')
    } catch (err) {
      setError(errText(err))
    }
  }
  /**
   * 点关闭时先重新问一次状态：还空闲、卡住件数也没变就关。
   * 这会儿忙了，或开着框的这段时间又多了卡住的活（框里没提醒过），原地换成最新的框，让老板再看一眼。
   */
  const confirmCloseClone = async (mode?: 'later' | 'now') => {
    if (!cloneClose || cloneClose.busy) return
    setCloneClose({ ...cloneClose, busy: true, error: undefined })
    try {
      const fresh = await api.closeClone(cloneClose.id, 'ask')
      const seen = cloneClose.question
      if (isCloseQuestion(fresh) && closeQuestionChanged(fresh, seen)) {
        setCloneClose({ ...cloneClose, question: fresh, busy: false, error: undefined })
        return
      }
      const result = await api.closeClone(cloneClose.id, mode)
      if (result.状态 === '在干活' || result.状态 === '等你回答') {
        setCloneClose({ ...cloneClose, question: result, busy: false, error: undefined })
        return
      }
      setCloneClose(undefined)
      setOverlay((current) => current === 'close-clone' ? undefined : current)
    } catch (err) {
      setCloneClose({ ...cloneClose, busy: false, error: errText(err) })
    }
  }
  // 往某个员工的输入框里预填半句（框里已经有字的不动），并把光标放进去
  const prefill = (id: string, text: string) => {
    setDrafts((d) => (d[id]?.trim() ? d : { ...d, [id]: text }))
    setTimeout(() => (document.querySelector('textarea[aria-label="输入框"]') as HTMLTextAreaElement | null)?.focus(), 50)
  }
  const askChief = useCallback((text: string) => {
    const id = chiefId.current
    if (!id) {
      setError('请先在侧栏添加总管')
      return
    }
    go(id)
    setOverlay(undefined)
    setPanel(false)
    // 保留还没发出去的草稿，连点同一条请求不叠字。
    setDrafts(d => {
      const old = d[id] ?? ''
      if (old.split('\n').includes(text)) return d
      return { ...d, [id]: old.trim() ? old + '\n' + text : text }
    })
    setTimeout(() => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="输入框"]')?.focus(), 50)
  }, [go])
  useEffect(() => api.onSkillRequest(askChief), [askChief])
  const goNew = () => {
    // 加号、⌘N：跳到总管，预填「我想要一个新员工：」
    const chief = emps.find((e) => e.总管)
    if (!chief) return
    go(chief.id)
    setOverlay(undefined)
    prefill(chief.id, '我想要一个新员工：')
  }
  const openHandoff = (id: string, file: string) => {
    setOverlay({ 交接: file })
    api.handoff(id, file).then(
      (text) => setOverlay((o) => (o && typeof o === 'object' && '交接' in o && o.交接 === file ? { 交接: file, text } : o)),
      () => setOverlay((o) => (o && typeof o === 'object' && '交接' in o && o.交接 === file ? { 交接: file, error: `${file} 打不开（可能被挪走或改过）` } : o))
    )
  }
  useEffect(() => {
    void api.unseen().then(setUnseen, () => undefined)
  }, [])
  // 告诉主进程在看谁、窗口在不在前面：看着的那位清掉没看的点，正看着的不弹通知
  const shownEmployee = useShownPastCard(!desk.page && detail?.概要.id === sel && !detail?.对话出错.length ? sel : undefined) // 更新卡、部门那一页挡着时不算看
  useEffect(() => {
    const report = () => void api.viewing(shownEmployee, true).catch(() => undefined)
    report()
    window.addEventListener('focus', report)
    window.addEventListener('blur', report)
    return () => {
      window.removeEventListener('focus', report)
      window.removeEventListener('blur', report)
    }
  }, [shownEmployee])
  const goTo = useRef<(id: string, seq?: number) => void>(() => undefined)
  goTo.current = (id: string, seq?: number) => {
    if ((overlay === 'delete' && removing.busy) || (overlay === 'close-clone' && cloneClose?.busy)) return // 正在删：点通知也不去顶掉确认框
    if (!emps.some((e) => e.id === id)) return
    selectEmp(id)
    if (seq !== undefined) setNotice({ id, seq })
    setOverlay(undefined)
  }
  // 「看一眼」看着的那份被总管挪走、改名了：面板关上，不留着挡住窗口
  useEffect(() => {
    if (overlay === 'peek' && !draft) setOverlay(undefined)
  }, [overlay, draft])
  // 入职（总管对话里的卡、「看一眼」面板里都走这里）
  const hireDraft = async (d: DraftSummary) => {
    try {
      await api.hire(d.id, d.凭据)
      bumpBox(d.id)
      setDrafts((m) => ({ ...m, [d.id]: '' })) // 同名旧员工没发出去的半句话不能带给新员工
      setAttach((m) => {
        ;(m[d.id] ?? []).forEach(dropPreview)
        return { ...m, [d.id]: [] } // 没发出去的附件也一样
      })
      setOverlay((o) => (o === 'peek' ? undefined : o))
    } finally {
      // 成没成都重读：入职时它又被改过的，名册里已经有它（要你看一眼），草稿里没了
      loadDrafts()
      void refreshList().catch(() => undefined)
    }
  }
  // 窄窗口里资料盖在对话上；有部门那条时侧栏宽 44，这条线跟着挪
  const narrow = () => window.innerWidth <= (desk.rail ? 1044 : 1000)
  // 部门那一页一打开，挂在对话里的大脑面板收起来
  useEffect(() => { if (desk.page) setOverlay((o) => (o === 'brain' ? undefined : o)) }, [desk.page])
  // 资料、文件预览和进度共用右侧位置。
  const togglePanel = (page?: string, daily = false) => {
    if (!panel || page) {
      setSelectedTask(undefined)
      cardSeq.current++
      opening.current = false
      setFileCard(undefined)
    }
    setPanel(page ? { page, daily } : !panel)
  }
  // 读文件是异步的：每次打开、返回、关闭、切走都换一个号，晚到的旧回执不能再开出旧卡
  const cardSeq = useRef(0)
  const opening = useRef(false) // 点了「打开」、还没读回来：这时按 Esc 也要能取消
  const closeCard = () => {
    cardSeq.current++
    opening.current = false
    setFileCard(undefined)
    setTimeout(() => (document.querySelector('textarea[aria-label="输入框"]') as HTMLTextAreaElement | null)?.focus(), 50)
  }
  // 点员工话里的链接、交付卡的「打开」、卡里 md 的链接都走这一条：本机的 md/txt/json/log 在右边文件卡里看，
  // 别的（网页、.html、图片、其它文件）交给主进程（网页和本机网页给系统默认浏览器，图片给系统看图程序，其它在访达里定位）。from 是卡里当前这份（相对链接按它算）；back 是「返回」（不进栈）
  const openLinkOrCard = async (href: string, who: string | undefined, from?: string, back?: boolean) => {
    const toOld = (h: string) => api.openLink(h, who).catch(() => undefined)
    if (!who || linkKind(href).种类 === '网页' || (!from && linkKind(href).种类 !== '本机')) return void toOld(href)
    // 再点同一张交付卡的「打开」：关（不管那份文件现在还在不在）
    if (!from && !back && fileCard && fileCard.who === who && fileCard.href === href) return closeCard()
    const mine = ++cardSeq.current
    opening.current = true
    let r: TextResult
    try {
      r = await api.readText(href, who, from, !!back)
    } catch {
      if (cardSeq.current === mine) opening.current = false
      return void toOld(href)
    }
    if (cardSeq.current === mine) opening.current = false
    if (!r.ok && r.原因 === '不是可读文本') return void toOld(r.路径 ?? href)
    if (selNow.current !== who || cardSeq.current !== mine) return // 读的时候你已经切走了、关了或点了别的
    const name = r.ok ? r.name : (r.路径 ?? href).split('/').filter(Boolean).at(-1) ?? href
    const view: CardView = r.ok ? r : { ok: false, path: r.路径, name, 原因: r.原因 }
    const same = (a?: string) => !!a && !!view.path && a === view.path
    // 再点同一张交付卡的「打开」：关
    if (!from && !back && fileCard && fileCard.who === who && same(fileCard.view.path)) return closeCard()
    setPanel(false)
    setSelectedTask(undefined)
    setFileCard((cur) => {
      const keep = cur && cur.who === who ? cur : undefined
      const stack = back ? (keep?.stack.slice(0, -1) ?? []) : from && keep?.view.path ? [...keep.stack, keep.view.path].slice(-10) : []
      return { who, href, view, stack }
    })
    if (r.ok) void api.noteOpened(who, r.path, r.指纹, r.改于).catch(() => undefined) // 摆上卡了才记「你打开了哪一版」
  }
  // 重读：一轮干完、回到窗口时（不盯文件）。内容变了写「刚更新」、阅读位置不动；文件没了写原因、旧内容留着
  const rereadCard = useRef<(only?: string) => void>(() => undefined)
  rereadCard.current = (only) => {
    const c = fileCard
    if (!c || !c.view.path || (only && c.who !== only)) return
    void api.readText(c.view.path, c.who, undefined, true).then((r) => {
      if (selNow.current !== c.who) return
      setFileCard((cur) => {
        if (!cur || cur.who !== c.who || cur.view.path !== c.view.path) return cur
        if (!r.ok) return { ...cur, gone: r.原因 === '不是可读文本' || r.原因 === '文件已不在' ? '文件已不在' : r.原因 }
        if (cur.view.ok && cur.view.指纹 === r.指纹) return { who: cur.who, href: cur.href, view: cur.view, stack: cur.stack, ...(cur.fresh ? { fresh: cur.fresh } : {}) }
        const hm = new Date().toTimeString().slice(0, 5)
        void api.noteOpened(cur.who, r.path, r.指纹, r.改于).catch(() => undefined)
        return { who: cur.who, href: cur.href, view: r, stack: cur.stack, fresh: hm }
      })
    }, () => undefined)
  }
  // 键盘（设计规范 11 节）。对话里的按钮不抢键盘：这里只管带 ⌘ 的和 Esc
  const keys = useRef<(e: KeyboardEvent) => void>(() => undefined)
  keys.current = (e: KeyboardEvent) => {
    if (e.isComposing) return
    if ((overlay === 'delete' && removing.busy) || (overlay === 'close-clone' && cloneClose?.busy)) return // 正在删：等有结果，别的快捷键不去顶掉确认框
    if (e.key === 'Escape') {
      if (overlay) {
        e.preventDefault()
        setOverlay(undefined)
      } else if (desk.page) {
        e.preventDefault()
        desk.leave()
      } else if (fileCard || opening.current) {
        e.preventDefault()
        closeCard()
      } else if (activeTask) {
        e.preventDefault()
        setSelectedTask(undefined)
      } else if (panel) {
        e.preventDefault()
        setPanel(false)
      }
      return
    }
    if (!e.metaKey || e.ctrlKey || e.altKey) return
    const k = e.key.toLowerCase()
    if (/^[1-9]$/.test(k)) {
      const target = emps.filter((e) => !e.分身)[Number(k) - 1]
      if (target) {
        e.preventDefault()
        selectEmp(target.id, true)
        setOverlay(undefined)
      }
    } else if (k === 'k') {
      e.preventDefault()
      setOverlay('finder')
    } else if (k === 'n') {
      e.preventDefault()
      goNew()
    } else if (k === 'i') {
      e.preventDefault()
      if (desk.page) {
        desk.leave() // 资料在那一页底下：先让开，没开着的才打开
        if (!panel) togglePanel()
      } else togglePanel()
    } else if (k === ',' || k === '，' || e.code === 'Comma') {
      e.preventDefault()
      void api.openSettings()
    } else if (k === '.' || e.code === 'Period') {
      e.preventDefault()
      // 在干活、挂着卡等你回答时都能停（和输入框右边的停下钮一样）
      if (sel && !desk.page && (runtimes[sel]?.状态 ?? emps.find((x) => x.id === sel)?.状态 ?? '空闲') !== '空闲') void api.stop(sel)
    }
  }
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e)
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [])
  // 删除员工：确认框里点了「删除」
  const [removing, setRemoving] = useState<{ busy: boolean; err?: string }>({ busy: false })
  const doRemove = async (id: string, clones: string[]) => {
    setRemoving({ busy: true })
    try {
      const list = await api.removeEmployee(id, clones)
      setEmps(list)
      go(list.find((e) => e.总管)?.id ?? list[0]?.id, list)
      setPanel(false)
      setOverlay(undefined)
      bumpBox(id)
      setDrafts((m) => ({ ...m, [id]: '' }))
      setAttach((m) => {
        ;(m[id] ?? []).forEach(dropPreview)
        return { ...m, [id]: [] }
      })
      setRemoving({ busy: false })
    } catch (e) {
      void refreshList(id).catch(() => undefined)
      setRemoving({ busy: false, err: errText(e) })
    }
  }
  // 没有总管时侧栏底下的「+ 总管」：叫回来。点下去就禁用到返回（ref 也挡着，连点不会发两次）。
  const [addingChief, setAddingChief] = useState(false)
  const addingChiefRef = useRef(false)
  const addChief = async () => {
    if (addingChiefRef.current) return
    addingChiefRef.current = true
    setAddingChief(true)
    try {
      const { 员工: list, 新建 } = await api.restoreChief()
      if (新建) {
        // 新建的是另一位总管：旧总管没发出去的半句话和附件不能跟着带过去
        bumpBox('总管')
        setDrafts((m) => ({ ...m, 总管: '' }))
        setAttach((m) => {
          ;(m['总管'] ?? []).forEach(dropPreview)
          return { ...m, 总管: [] }
        })
      }
      setEmps(list)
      go(list.find((e) => e.总管)?.id ?? list[0]?.id, list)
      setError(undefined)
    } catch (e) {
      setError(errText(e))
    } finally {
      addingChiefRef.current = false
      setAddingChief(false)
    }
  }
  const rt = sel ? runtimes[sel] : undefined
  // 还挂着、只有一道题的正式提问（打字回车就答回它）
  const choiceCard = (() => {
    if (!detail || detail.概要.id !== sel || !rt?.待答.length) return undefined
    for (const e of [...detail.对话].reverse()) {
      if (e.类 !== '确认') continue
      const c = e.内容 as CardContent & { 状态?: string }
      if (c.状态 === '等你' && rt.待答.includes(c.卡) && isChoice(c) && c.问题![0]!.可自填) return c
    }
    return undefined
  })()
  // 大脑没登录：不能发，说清怎么办
  const HOW_LOGIN: Record<string, string> = { codex: '在终端里跑一次 codex login', claude: '在终端里跑一次 claude，照它说的登录', dsh: '在 DeepSeek Harness 里填好 DeepSeek 钥匙', agy: '在终端里运行一次 agy，用 Google 账号登录' }
  const thirdPartyPick = rt?.现在 === 'claude' && typeof rt?.选的?.模型 === 'string' && rt.选的.模型.includes('/')
  const loginBlock = !thirdPartyPick && rt?.大脑?.登录 === '没登录' ? `${BRAIN_NAMES[rt.大脑.脑]} 没登录：${HOW_LOGIN[rt.大脑.脑] ?? '先在它那边登录好'}，好了回到这里就能发` : undefined
  const work = rt?.状态 ?? summary?.状态 ?? '空闲'
  // 总管这一轮还在干（在干活、等你确认都算）：先不出草稿的「看一眼 / 入职」卡，等它停手再出
  const showDrafts = !!summary?.总管 && work === '空闲' && draftFresh && draftsOk
  // 每个员工是不是正在发：切走再回来也认，免得同一句发两遍
  const [sending, setSending] = useState<Record<string, boolean>>({})

  if (boot?.错误) {
    return (
      <div className="app">
        <div className="main">
          <div className="top" />
          <div className="banner bad">{boot.错误}</div>
        </div>
      </div>
    )
  }

  return (
    <LinkHandler.Provider value={(href, id) => void openLinkOrCard(href, id ?? sel)}>
    <div className={desk.rail ? 'app with-rail' : 'app'}>
      <div className="under" inert={!!overlay && overlay !== 'brain' && !(overlay === 'peek' && !draft)}>
      <Sidebar
        emps={emps}
        sel={sel}
        desk={desk}
        sidebarInfo={sidebarInfo}
        onFind={() => setOverlay('finder')}
        onSelect={selectEmp}
        onReorder={(id, to, group) => void moveEmployee(emps, setEmps, id, to, group).catch((e) => {
          setError(errText(e))
          void refreshList().catch(() => undefined)
        })}
        onCloseClone={(id, anchor) => void askCloseClone(id, anchor)}
        closingClone={overlay === 'close-clone' && cloneClose?.anchor.classList.contains('clone-x') ? cloneClose.id : undefined}
        onAction={(id, action) => {
          goTo.current(id, action.seq)
          if (action.longPage) togglePanel(id); else if (narrow()) setPanel(false) // 窄窗：对话里的卡别被资料盖住
          if (action.page) void api.openLink(action.page, id).catch(e => setError(errText(e)))
        }}
        onSettings={() => void api.openSettings()}
        onAddChief={() => void addChief()}
        addingChief={addingChief}
        drafts={draftFresh && draftsOk ? draftList : []}
        unseen={unseen}
      />
      <div className="stage" inert={!!desk.page}>
      <div className="main">
        <div className="top">
          {summary && detail?.概要.id === summary.id && (
            <button type="button" className="pill" onClick={() => togglePanel()} aria-pressed={!!panel} title="看它的资料  ⌘I">
              <Avatar e={summary} size="sm" />
              <span className="pill-name">{summary.名字}</span>
            </button>
          )}
        </div>
        {!emps.length ? (
          <>
            {error && <div className="banner bad">{error}</div>}
            <div className="center">
              <div className="card">
                <b>还没有员工</b>
                <span>先建一个演练员工试试：它的老板、项目和记忆都是虚构的。</span>
                <button
                  className="btn primary"
                  onClick={() =>
                    api.createDemo().then(
                      (list) => {
                        setEmps(list)
                        go(list[0]?.id, list)
                      },
                      (e) => setError(errText(e))
                    )
                  }
                >
                  建演练员工
                </button>
              </div>
            </div>
          </>
        ) : summary && detail && detail.概要.id === summary.id ? (
          <>
            {error && <div className="banner bad">{error}</div>}
            <div className="body">
              <div className="convo">
                <Boundary label="对话">
                  <Timeline
                    detail={detail}
                    face={summary}
                    onHandoff={(f) => openHandoff(summary.id, f)}
                    pending={rt?.待答 ?? []}
                    answered={rt?.已答 ?? {}}
                    {...(sel && lives[sel] ? { live: lives[sel] } : {})}
                    jump={jumps[summary.id] ?? 0}
                    notice={notice?.id === summary.id ? notice : undefined}
                    onAnswer={async (card, a) => {
                      jump(summary.id)
                      await api.answer(summary.id, card, a)
                      const r = await api.runtime(summary.id)
                      setRuntimes((m) => ({ ...m, [summary.id]: r }))
                    }}
                    onPick={async (序号, answers) => {
                      const id = summary.id
                      jump(id)
                      onSent(id, await api.pickChoice(id, 序号, answers))
                    }}
                    working={work === '在干活' || work === '在看后台的活'}
                    {...(work === '在看后台的活' ? { busyText: trays[summary.id]?.自己 ?? work } : {})}
                    onOpen={(href) => void openLinkOrCard(href, summary.id)}
                    onRaw={(steps) => setOverlay({ 原始: steps })}
                    onResume={async () => {
                      const id = summary.id
                      jump(id)
                      onSent(id, await api.send(id, '先看看刚才做到哪了、哪些已经做完，再接着做'))
                    }}
                    onRetry={async () => {
                      // 只把记录里那句原话（连原附件、原来源）再发一遍；输入框里的草稿和附件一点不碰
                      const id = summary.id
                      jump(id)
                      const entry = await api.retry(id)
                      setError(undefined)
                      if (!entry.未发出) setHintResets((m) => ({ ...m, [id]: (m[id] ?? 0) + 1 }))
                    }}
                    onSwitchBrain={() => setOverlay('brain')}
                    onOlder={async () => {
                      const id = summary.id
                      const first = detail.对话[0]?.序号
                      if (first === undefined) return
                      const r = await api.older(id, first)
                      setDetail((d) => (d && d.概要.id === id && d.对话[0]?.序号 === first ? { ...d, 对话: [...r.对话, ...d.对话], 还有更早: r.还有更早 } : d))
                    }}
                    {...(summary.总管
                      ? {
                          extras: [
                            ...hiredList.map((h) => ({ key: `h-${h.id}-${h.时间}`, 时间: h.时间, node: <DraftCard 名字={h.名字} 头衔={h.头衔} done /> })),
                            ...(showDrafts ? draftList.filter((d) => d.出卡 ?? !d.问题.length).map((d) => ({
                              key: `d-${d.id}`,
                              node: (
                                <DraftCard
                                  名字={d.名字}
                                  头衔={d.头衔}
                                  problems={d.问题}
                                  onPeek={() => {
                                    setViewing(d)
                                    setOverlay('peek')
                                    // 打开预览时顺手核一下总管这会儿的状态：大脑刚重启时窗口可能还没收到「在干活」
                                    void api.runtime(summary.id).then((r) => setRuntimes((m) => ({ ...m, [summary.id]: r })), () => undefined)
                                  }}
                                  onHire={() => hireDraft(d)}
                                />
                              )
                            })) : [])
                          ]
                        }
                      : {})}
                    tail={
                      summary.问题.length ? (
                        <div className="err">
                          <b>这个员工的设置有问题，修好之前不能说话：</b>
                          {summary.问题.join('；')}
                        </div>
                      ) : summary.核对.状态 !== '一致' ? (
                        <GuardCard
                          state={summary.核对}
                          {...(detail.过目状态 ? { shown: detail.过目状态 } : {})}
                          files={detail.要过目的文件}
                          onRetry={() => void api.detail(summary.id).then((d) => setDetail((old) => keepEarlier(old, d)), () => undefined)}
                          onAccept={async () => {
                            try {
                              setEmps(await api.acceptGuard(summary.id, detail.过目凭据 ?? ''))
                              setError(undefined)
                              // 过目后大脑要重新握手：先拿掉旧状态，等新状态回来前不给换
                              setRuntimes((m) => {
                                const next = { ...m }
                                delete next[summary.id]
                                return next
                              })
                              const fresh = await api.runtime(summary.id).catch(() => undefined)
                              if (fresh) setRuntimes((m) => ({ ...m, [summary.id]: fresh }))
                            } catch (e) {
                              await refreshList(summary.id)
                              throw e
                            }
                          }}
                        />
                      ) : loginBlock ? (
                        <div className="err">
                          <b>{loginBlock}</b>
                        </div>
                      ) : undefined
                    }
                  />
                </Boundary>
                {!!rt?.队列?.length && (
                  <ul className="send-queue" aria-label="待发消息">
                    {rt.队列.map((item) => (
                      <li key={item.id}>
                        <div className="queued-content">
                          <b>{item.状态}</b>
                          <span title={item.文字}>{item.文字}</span>
                          {!!item.附件.length && <small>{item.附件.join('、')}</small>}
                          {item.原因 && <small>{item.原因}</small>}
                        </div>
                        {item.可发 && (
                          <button type="button" className="textbtn" disabled={work !== '空闲' || !!blocked || !!loginBlock}
                            onClick={() => { const id = summary.id; jump(id); void api.queueAction(id, item.id, 'send').catch((e) => setError(errText(e))) }}>发出去</button>
                        )}
                        <button type="button" className="textbtn"
                          onClick={() => void api.queueAction(summary.id, item.id, 'withdraw').catch((e) => setError(errText(e)))}>撤回</button>
                      </li>
                    ))}
                  </ul>
                )}
                <ProgressTray
                  key={`tray-${summary.id}`}
                  view={trays[summary.id]}
                  onActivity={(id, daily) => { goTo.current(id); togglePanel(id, daily) }}
                  selected={activeTask?.编号}
                  onSelect={(id) => {
                    if (id === undefined) return setSelectedTask(undefined)
                    cardSeq.current++
                    opening.current = false
                    setFileCard(undefined)
                    setPanel(false)
                    setSelectedTask({ who: summary.id, id })
                  }}
                  onOpen={(href) => void api.openLink(href, summary.id)}
                />
                {rt?.请存密钥 && <KeyCard key={rt.请存密钥.id} employee={summary.id} request={rt.请存密钥} />}
                <Composer
                  key={summary.id}
                  name={summary.名字}
                  autoFocus={focusClone.current === summary.id}
                  {...((blocked ?? loginBlock) ? { blocked: (blocked ?? loginBlock)! } : {})}
                  draft={drafts[summary.id] ?? ''}
                  onDraft={(t) => setDrafts((d) => ({ ...d, [summary.id]: t }))}
                  hintReset={hintResets[summary.id] ?? 0}
                  sending={!!sending[summary.id]}
                  working={work !== '空闲'}
                  onStop={() => void api.stop(summary.id)}
                  files={attach[summary.id] ?? []}
                  onAddFiles={(fs) => addFiles(summary.id, fs)}
                  onRemoveFile={(k) => removeFile(summary.id, k)}
                  onSend={async (text) => {
                    const id = summary.id
                    setError(undefined) // 又发了一句：上一次没发出去的提示不再挡着
                    setSending((s) => ({ ...s, [id]: true }))
                    const pending = attach[id] ?? []
                    const seq = boxSeq.current.get(id) ?? 0
                    clearBoxNow(id, text, pending)
                    jump(id)
                    let submitted = false
                    try {
                      // 它正式问了一道题、卡还挂着：打的字就是回答这张卡，不当新的一句发
                      const ask = choiceCard
                      if (ask) {
                        if (pending.length) throw new Error('它在问你问题：回答时不能带附件，先去掉附件')
                        await api.answer(id, ask.卡, { 回答: { [ask.问题![0]!.id]: text.trim() } })
                        const r = await api.runtime(id)
                        setRuntimes((m) => ({ ...m, [id]: r }))
                        return
                      }
                      const sendFiles: SendFile[] = []
                      for (const p of pending) sendFiles.push(p.路径 ? { 路径: p.路径 } : { 名字: p.名字, 数据: await readBase64(p.file) })
                      await pendingBrainSettings.current.get(id)
                      const submittedMessage = api.submit(id, text, sendFiles)
                      submitted = true
                      setSending((s) => ({ ...s, [id]: false }))
                      const result = await submittedMessage
                      if ('已送' in result) {
                        onSent(id, result.已送)
                        if (result.已送.未发出) throw new Error('你在它还没接上时点了停下，这句没发出去；字和附件还在框里')
                      }
                      pending.forEach(dropPreview)
                      // 失败原因留给输入框提示，已记下的原话和附件只从对话重试。
                      if ('已记下' in result) return result.失败
                    } catch (e) {
                      // 没存下或主动停下才还原，发送途中新写的草稿不盖掉。
                      restoreBox(id, text, pending, seq)
                      await refreshList()
                      throw e
                    } finally {
                      if (!submitted) setSending((s) => ({ ...s, [id]: false }))
                    }
                  }}
                  errText={errText}
                  tools={
                    summary.主脑 && (
                      <BrainLine
                        key={summary.id}
                        name={BRAIN_NAMES[rt?.现在 ?? summary.当前大脑 ?? summary.主脑]}
                        {...(rt?.大脑 ? { badge: rt.大脑 } : {})}
                        employee={summary.id}
                        loginHelp={HOW_LOGIN}
                        transfer={transfers[summary.id]}
                        dismiss={() => setTransfers(all => ({ ...all, [summary.id]: undefined }))}
                        can={BRAIN_IDS}
                        {...(rt?.接上了 ? { ready: rt.接上了 } : {})}
                        now={rt?.现在 ?? summary.当前大脑 ?? summary.主脑}
                        idle={work === '空闲'}
                        blocked={!rt || !!blocked}
                        {...(rt?.选的 ? { picked: rt.选的 } : {})}
                        {...(rt?.起不来 ? { startError: rt.起不来 } : {})}
                        {...(rt?.能选
                          ? { models: rt.能选.列表, listKnown: rt.能选.问到, ...(rt.能选.版本 ? { versions: rt.能选.版本 } : {}) }
                          : rt?.大脑?.可选模型
                            ? { models: rt.大脑.可选模型 }
                            : {})}
                        open={overlay === 'brain'}
                        onOpen={(v) => {
                          // 换完大脑时你已经切去别的员工：不关那位员工的面板
                          if (!v && selNow.current !== summary.id) return
                          setOverlay((o) => (v ? 'brain' : o === 'brain' ? undefined : o))
                          // 一打开就让它重新问一次能选的模型，问完换上最新的
                          if (v) {
                            const id = summary.id
                            api.refreshModels(id).then((r) => setRuntimes((m) =>
                              m[id]?.现在 === r.现在 ? { ...m, [id]: { ...r, 选的: m[id]?.选的 } } : m
                            ), () => undefined)
                          }
                        }}
                        onPick={async (s) => {
                          const id = summary.id
                          const saved = api.setBrainSetting(id, (rt?.现在 ?? summary.主脑)!, s)
                          pendingBrainSettings.current.set(id, saved)
                          try {
                            await saved
                          } finally {
                            if (pendingBrainSettings.current.get(id) === saved) pendingBrainSettings.current.delete(id)
                          }
                          const r = await api.runtime(id)
                          setRuntimes((m) => ({ ...m, [summary.id]: r }))
                        }}
                        onSwitch={async (draft, setting, request) => {
                          const id = summary.id
                          const update = (phase: Transfer['phase'], error?: string) => setTransfers(all => ({
                            ...all, [id]: { draft, request, phase, error, retry: all[id]?.phase === 'connecting', 路线: phase === 'connecting' ? undefined : all[id]?.路线 }
                          }))
                          update('connecting')
                          try {
                            await pendingBrainSettings.current.get(id)
                            const result = await api.switchBrain(id, draft.to, setting, request)
                            if (result === 'cancelled') return update('cancelled')
                          } catch (e) {
                            return update('failed', errText(e))
                          }
                          // 交接已经提交。刷新失败也不能再提示没换成或重复交接。
                          if (selNow.current === id) update('done')
                          else setTransfers(all => ({ ...all, [id]: undefined }))
                          void api.runtime(id).then(r => setRuntimes(m => ({ ...m, [id]: r })), () => undefined)
                          void api.detail(id).then(d => {
                            if (selNow.current === id) setDetail(old => keepEarlier(old, d))
                          }, () => undefined)
                        }}
                      />
                    )
                  }
                />
              </div>
            </div>
          </>
        ) : (
          <>
            {error && <div className="banner bad">{error}</div>}
          </>
        )}
      </div>
      {activeTask && summary && detail?.概要.id === summary.id && (
        <ProgressPanel
          key={`${summary.id}-${activeTask.编号}`}
          name={summary.名字}
          onCommand={onCommand}
          task={activeTask}
          onClose={() => setSelectedTask(undefined)}
          onOpen={(href) => void api.openLink(href, summary.id)}
        />
      )}
      {panel && summary && detail && detail.概要.id === summary.id && (
        <Boundary label="资料">
          <Profile
            key={summary.id}
            brain={rt?.现在 ?? summary.当前大脑 ?? summary.主脑}
            onAskChief={() => askChief(`给${emps.find(e => e.id === summary.分身?.本人)?.名字 ?? summary.名字}加减技能：`)}
            pageTarget={typeof panel === 'object' && panel.page === summary.id ? panel : undefined}
            detail={detail} face={summary} writingDaily={trays[summary.id]?.记忆活动?.some(a => a.类型 === '日报' && a.员工 === (summary.分身?.本人 ?? summary.id))} taskCount={trays[summary.id]?.任务.length ?? 0}
            clones={profileClones}
            openingClone={openingClone}
            onCloseClone={(id, anchor) => void askCloseClone(id, anchor)}
            {...(!summary.总管 && !summary.分身 ? { onOpenClone: () => void openClone(summary.id) } : {})}
            onClose={() => setPanel(false)}
            onOpenFolder={() => void api.openFolder(summary.id)}
            onAskChange={(text, id = summary.id) => {
              if (id !== summary.id) selectEmp(id)
              prefill(id, text)
              if (narrow()) setPanel(false) // 窄窗口资料盖着对话：收起来，光标放进输入框
            }}
            onRoutines={list => setDetail(d => d?.概要.id === summary.id ? { ...d, 例行任务: list } : d)}
            onPeerAccess={协作 => setDetail(d => d?.概要.id === summary.id && d.配置
              ? { ...d, 配置: { ...d.配置, 协作 } }
              : d)}
            onCreateRoutine={() => {
              prefill(summary.id, '我想要一个例行任务：每天 ')
              if (narrow()) setPanel(false)
            }}
            {...(!summary.总管 && !summary.分身
              ? {
                  onDelete: () => {
                    setRemoving({ busy: false })
                    setOverlay('delete')
                  }
                }
              : {})}
            busy={work !== '空闲' || !!sending[summary.id]}
            {...(!summary.分身 && summary.核对.状态 === '一致' && summary.问题.length === 0
              ? {
                  onRename: async (name: string) => {
                    try {
                      await api.rename(summary.id, name)
                    } finally {
                      // 不管成没成都重读：要你看一眼的，马上出入口
                      await refreshList(summary.id)
                      const fresh = await api.detail(summary.id)
                      setDetail((old) => keepEarlier(old, fresh))
                    }
                  }
                }
              : {})}
          />
        </Boundary>
      )}
      {fileCard && summary && detail && detail.概要.id === summary.id && fileCard.who === summary.id && (
        <Boundary label="文件卡" key={fileCard.view.path ?? fileCard.view.name}>
          <FileCard
            view={fileCard.view}
            {...(fileCard.fresh ? { fresh: fileCard.fresh } : {})}
            {...(fileCard.gone ? { gone: fileCard.gone } : {})}
            canBack={fileCard.stack.length > 0}
            onBack={() => {
              const prev = fileCard.stack.at(-1)
              if (prev) void openLinkOrCard(prev, fileCard.who, undefined, true)
            }}
            onClose={closeCard}
            onLink={(href) => void openLinkOrCard(href, fileCard.who, fileCard.view.path)}
          />
        </Boundary>
      )}
      </div>
      <DeptPage desk={desk} />
      </div>
      {overlay === 'finder' && (
        <SidebarSearch
          desk={desk}
          emps={emps}
          waiting={[...unseen.名单, ...actionsFor(emps, sidebarInfo, draftFresh && draftsOk ? draftList : []).map((a) => a.employee.id)]}
          onClose={() => setOverlay(undefined)}
          onPick={(id) => { selectEmp(id, true); setOverlay(undefined) }}
          onDept={(id) => { desk.pick(id); setOverlay(undefined) }}
          onAskChief={askChief}
          onAddChief={() => { setOverlay(undefined); void addChief() }}
        />
      )}
      {overlay === 'close-clone' && cloneClose && (
        <CloneCloseSheet
          question={cloneClose.question}
          anchor={cloneClose.anchor}
          busy={!!cloneClose.busy}
          error={cloneClose.error}
          onClose={() => {
            setCloneClose(undefined)
            setOverlay(undefined)
          }}
          onConfirm={(mode) => void confirmCloseClone(mode)}
        />
      )}
      {overlay === 'delete' && summary && (
        <Sheet label="删除员工" onClose={() => !removing.busy && setOverlay(undefined)}>
          <h3>删除「{summary.名字}」？</h3>
          <div className="note">它的文件夹会挪进废纸篓，后悔了可以从废纸篓拖回来。它的对话和记忆都在文件夹里，会一起走；不是彻底删掉。</div>
          {!!profileClones.length && <div className="note">还有 {profileClones.length} 个分身，会一起关掉。</div>}
          {removing.err && <div className="bad-text">{removing.err}</div>}
          <div className="sheet-foot">
            <button type="button" className="btn" disabled={removing.busy} onClick={() => setOverlay(undefined)}>
              算了
            </button>
            <button type="button" className="btn danger-btn" disabled={removing.busy} onClick={() => void doRemove(summary.id, profileClones.map((e) => e.id))}>
              {removing.busy ? '正在删除…' : '删除'}
            </button>
          </div>
        </Sheet>
      )}
      {overlay === 'peek' && draft && (
        <Sheet label="看一眼" onClose={() => setOverlay(undefined)} wide>
          <DraftView
            key={draft.id + draft.凭据}
            d={draft}
            changed={!latest || latest.凭据 !== draft.凭据}
            waiting={work !== '空闲' || !draftFresh}
            deskBusy={draft.出卡 === false && draft.问题.length === 0}
            onReload={() => setLatestDraft()}
            onHire={() => (work === '空闲' && draftFresh && draft.出卡 !== false ? hireDraft(draft) : Promise.reject(new Error('总管这一轮还在干，等它停手再入职')))}
          />
        </Sheet>
      )}
      {overlay && typeof overlay === 'object' && '原始' in overlay && (
        <Sheet label="原始记录" onClose={() => setOverlay(undefined)} wide>
          <h3>原始记录</h3>
          <RawSteps steps={overlay.原始} />
          <div className="note">命令、路径这些只在这里看得到。平时用不着。</div>
          <div className="sheet-foot">
            <button type="button" className="btn" onClick={() => setOverlay(undefined)}>
              关上
            </button>
          </div>
        </Sheet>
      )}
      {overlay && typeof overlay === 'object' && '交接' in overlay && (
        <HandoffSheet file={overlay.交接} {...(overlay.text !== undefined ? { text: overlay.text } : {})} {...(overlay.error ? { error: overlay.error } : {})} onClose={() => setOverlay(undefined)} />
      )}
    </div>
    </LinkHandler.Provider>
  )
}
