import { useState } from 'react'
import type { CardAnswer } from '../../shared/types'

// 确认卡（设计规范 6.4）：写清要做什么、在哪、为什么。两个按钮一样大、没有默认按钮、不抢键盘。
// 看不清要做什么的，只能拒绝。员工问你的问题不在这里，见 AskCard。

export interface CardContent {
  卡: string
  种类?: string
  命令?: string
  目录?: string
  理由?: string
  问你的原因?: string
  网络?: string
  额外权限?: string
  可允许?: boolean
  文件?: Array<{ 路径: string; 改法: string; 差异?: string; 差异截断?: boolean }>
  问题?: Array<{ id: string; 标题: string; 问题: string; 选项: string[]; 说明?: string[]; 可自填: boolean; 多选?: boolean; 保密?: boolean }>
}

const TITLE: Record<string, string> = { 命令: '跑一条命令', 改文件: '改文件', 读文件: '读文件', 选择题: '问你一个问题', 看不清: '看不到要做什么' }

export function ApprovalCard(props: { seq?: number; c: CardContent; who: string; time: string; onAnswer: (a: CardAnswer) => Promise<void> }) {
  const { c } = props
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string>()
  const go = async (a: CardAnswer) => {
    if (busy) return
    setBusy(true)
    setErr(undefined)
    try {
      await props.onAnswer(a)
    } catch (e) {
      setErr(String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
      setBusy(false)
    }
  }
  return (
    <div className="card-ask" role="group" aria-label="要你确认" data-card={c.卡} data-seq={props.seq}>
      <div className="h">
        <span>⚠ 要你确认 · {TITLE[c.种类 ?? '看不清'] ?? '看不到要做什么'}</span>
        <span className="meta">
          {props.who} · {props.time}
        </span>
      </div>
      <div className="b">
        {c.种类 === '命令' && <pre className="cmd">{c.命令}</pre>}
        {(c.种类 === '改文件' || c.种类 === '读文件') &&
          (c.文件 ?? []).map((f) => (
            <div key={f.路径}>
              <div>
                {f.改法}：<span className="path">{f.路径}</span>
              </div>
              {f.差异 && <pre className="cmd">{f.差异}</pre>}
              {f.差异截断 && <div className="k">改动太长，只显示了开头一段</div>}
            </div>
          ))}
        {c.种类 === '看不清' && <div>它要做一件 Crewdeck 看不清具体是什么的事，为安全起见只能拒绝。</div>}
        {c.问你的原因 && <div className="k why">为什么问你：{c.问你的原因}</div>}
        {c.网络 && <div className="k">要联网：{c.网络}</div>}
        {c.额外权限 && <div className="k">另外要的权限：{c.额外权限}</div>}
        {c.目录 && <div className="k">在：{c.目录}</div>}
        {c.可允许 === false && <div className="k">它没有给「只这一次允许」的选项，为安全起见这里只能拒绝。</div>}
        {c.理由 && <div className="k">{c.问你的原因 ? '它说要做的事' : '为什么'}：{c.理由}</div>}
        {err && <div className="bad-text">{err}</div>}
      </div>
      <div className="f">
          <>
            <button type="button" className="btn" disabled={busy} onClick={() => void go({ 允许: false })}>
              拒绝
            </button>
            {c.种类 !== '看不清' && c.可允许 !== false && (
              <button type="button" className="btn" disabled={busy} onClick={() => void go({ 允许: true })}>
                允许这一次
              </button>
            )}
          </>
      </div>
    </div>
  )
}
