import { useEffect, useState } from 'react'
import type { 关于信息 } from '../../shared/usage'
import { useAboutReleaseUpdate } from '../components/ReleaseUpdateButton'

// 关于分区：版本和员工文件夹由主进程提供，外观跟系统。

const api = window.crewdeck

export function AboutTab() {
  const update = useAboutReleaseUpdate()
  const [about, setAbout] = useState<关于信息>()
  useEffect(() => {
    void api.about().then(setAbout, () => undefined)
  }, [])
  return (
    <>
      <div className="sw-head">
        <h2>关于</h2>
      </div>
      <div className="sw-plain">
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
        {update.isReady && <p className="about-release-note">新版在后台自动下载，下次退出 Crewdeck 时自动换上。</p>}
      </div>
    </>
  )
}
