import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { PendingFile } from './components/Attachments'

type Set<T> = Dispatch<SetStateAction<Record<string, T>>>

export const KEPT_IN_LOG = '你停下了，上一句没发出去，留在对话里，点「重试」再发；框里是你新写的'

/** 点发送时把框收走，没发出去再放回；放回时框里已经是新写的，就让上一句留在对话里。 */
export function useSendBox(drafts: Record<string, string>, attach: Record<string, PendingFile[]>, setDrafts: Set<string>, setAttach: Set<PendingFile[]>) {
  const now = useRef({ drafts, attach })
  now.current = { drafts, attach }
  // 停下时没发出去、又没放回框的那句（记录序号）：对话里给「重试」
  const [keptUnsent, setKeptUnsent] = useState<Record<string, number>>({})
  /** 框里有没有新写的字或附件。 */
  const typing = useCallback((id: string): boolean => !!now.current.drafts[id] || !!now.current.attach[id]?.length, [])
  /** 框里已经有新写的字或附件，就记下「留在对话里」并返回 true。 */
  const keepInLog = useCallback((id: string, seq: number): boolean => {
    if (!typing(id)) return false
    setKeptUnsent((m) => ({ ...m, [id]: seq }))
    return true
  }, [typing])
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
  return { boxSeq, bumpBox, clearBoxNow, restoreBox, keepInLog, keptUnsent, typing }
}
