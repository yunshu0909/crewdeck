import { useEffect, useState } from 'react'
import type { HelperProfile, HelperRow } from '../../shared/types'
import { BrainIcon, displayName } from './BrainBadge'
import { effortName } from './brainChoice'
import '../styles/helpers.css'

function Helper({ row }: { row: HelperRow }) {
  const model = row.模型 && displayName({ id: row.模型, 名字: row.模型名 || row.模型 })
  return <div className={'helper-row' + (row.刚改 ? ' recent' : '')}>
    {row.大脑 ? <BrainIcon brain={row.大脑} /> : <span className="brain-icon self">{row.问题 ? '?' : '自'}</span>}
    <div className="helper-body">
      <div className="helper-name" title={[row.名字, row.模型, row.思考].filter(Boolean).join(' · ')}>
        {row.问题 ? <span className="bad-text">读不懂：{row.问题}</span> : <>
          {model || row.名字}
          {row.思考 && <span className="helper-effort">· {effortName(row.思考)}</span>}
          {row.默认 && <span className="helper-default">默认</span>}
          {row.没登录 && <span className="helper-offline">没登录</span>}
        </>}
        {row.刚改 && <span className="helper-recent">刚改</span>}
      </div>
      <div className="helper-duty">{row.问题 && row.大脑 ? row.名字 + ' · ' : ''}{row.负责}</div>
    </div>
  </div>
}

export function ProfileHelpers({ employee, onAsk, counts }: { employee: string; onAsk: () => void; counts?: string }) {
  const [profile, setProfile] = useState<HelperProfile>()
  useEffect(() => {
    let closed = false
    let timer: ReturnType<typeof setTimeout>
    let previous = ''
    // 只在资料打开期间查这份小文件。串行刷新，避免旧响应覆盖新名单。
    const refresh = async () => {
      const next = await window.crewdeck.profileHelpers(employee)
        .catch((): HelperProfile => ({ 名单: [], 问题: '暂时读不到帮手名单' }))
      if (closed) return
      const snapshot = JSON.stringify(next)
      if (snapshot !== previous) setProfile(next)
      previous = snapshot
      timer = setTimeout(refresh, 1000)
    }
    void refresh()
    return () => { closed = true; clearTimeout(timer) }
  }, [employee])
  return <section className="helpers" aria-label="帮手">
    <h4><span>帮手{counts && <span className="cnt">{counts}</span>}</span><button type="button" title="在输入框里填好半句，你接着说" onClick={onAsk}>想改？跟它说 ›</button></h4>
    <div className="box">
      {profile?.问题 ? <div className="line bad-text">读不懂：{profile.问题}</div>
        : profile?.名单.length ? profile.名单.map((row, i) => <Helper key={i} row={row} />)
        : profile && <div className="line"><span className="grow muted">还没有帮手，派活都用自己的大脑</span></div>}
    </div>
    {profile?.改过 && <div className="helper-meta">{profile.改过}</div>}
  </section>
}
