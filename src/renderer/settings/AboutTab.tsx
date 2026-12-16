import { useEffect, useRef, useState } from 'react'
import type { 关于信息 } from '../../shared/usage'
import { ChangeList } from '../components/WhatsNew'
import { useAboutReleaseUpdate } from '../components/ReleaseUpdateButton'

// 关于分区：版本和员工文件夹由主进程提供，外观跟系统；下面列更新日志里最近 5 版（#113）。
// 页头固定、内容区自己滚；visit 变了（从更新卡点「设置 › 关于」、按 ⌘,）就滚回顶上。
// 版本号右边写检查更新的状态，打开关于就当场查一次（#115）。

const api = window.crewdeck

export function AboutTab({ visit = 0 }: { visit?: number }) {
  const update = useAboutReleaseUpdate(visit)
  const [about, setAbout] = useState<关于信息>()
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => {
    void api.about().then(setAbout, () => undefined)
  }, [])
  useEffect(() => {
    if (body.current) body.current.scrollTop = 0
  }, [visit])
  return (
    <>
      <div className="sw-head">
        <h2>关于</h2>
      </div>
      <div ref={body} className="sw-body about-body">
        <div className="box">
          <div className="line">
            <span className="grow">版本</span>
            <span className="s">{about?.版本 ?? '…'}</span>
            {update.action}
          </div>
          <div className="line">
            <span className="grow">员工放在</span>
            <span className="s">{about?.员工文件夹 ?? '…'}</span>
          </div>
          <div className="line">
            <span className="grow">外观</span>
            <span className="s">跟着系统的浅色、深色走</span>
          </div>
        </div>
        {update.note && <p className="about-release-note">{update.note}</p>}
        {!!about?.更新内容?.length && (
          <section className="about-log">
            <h4>更新内容 · 最近 5 版</h4>
            <div className="box">
              <ChangeList versions={about.更新内容} titles current={about.版本} />
            </div>
          </section>
        )}
      </div>
    </>
  )
}
