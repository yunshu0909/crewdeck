import { useEffect, useState } from 'react'
import { AboutTab } from './AboutTab'
import { AccessTab } from './AccessTab'
import { ApiKeysTab } from './ApiKeysTab'
import { NotifyTab } from './NotifyTab'
import { QuotaTab } from './QuotaTab'
import { SkillsTab } from './SkillsTab'
import { StaffTab } from './StaffTab'
import { UsageTab } from './UsageTab'

// 设置窗口（像 Mac 系统设置）：左边各分区，右边一张卡。窗口用 hiddenInset 标题栏：
// 左栏顶上留出红绿灯的位置并作为拖动区，右边标题那一条也能拖；里面的按钮都不跟着拖。

const api = window.crewdeck

type Tab = 'usage' | 'staff' | 'quota' | 'provider' | 'skills' | 'apiKeys' | 'notify' | 'about'

const TABS: Array<[Tab, string]> = [
  ['usage', '用量'],
  ['staff', '员工'],
  ['quota', '额度'],
  ['provider', '大脑接入'],
  ['skills', '技能与插件'],
  ['apiKeys', 'API 密钥'],
  ['notify', '通知'],
  ['about', '关于']
]

export function SettingsWindow() {
  const [tab, setTab] = useState<Tab>(() => window.location.hash === '#quota' ? 'quota'
    : window.location.hash === '#about' ? 'about'
    : window.location.hash === '#skills' ? 'skills'
    : window.location.hash.startsWith('#provider') ? 'provider' : 'usage')

  // 「关于」每次被叫到（更新卡上点「设置 › 关于」、按 ⌘,）都滚回顶上
  const [aboutVisit, setAboutVisit] = useState(0)
  // 只清掉额度、关于定位，让下一次“看额度”“看关于”仍能触发 hashchange。大脑接入自己读取要定位的那一家。
  // 带 #about 新开窗口时关于页刚挂上（已查过一次、也在顶上），第一次定位不再算一次「被叫到」，免得多查一次。
  useEffect(() => {
    let first = true
    const locate = () => {
      const initial = first
      first = false
      const hash = window.location.hash
      if (hash !== '#quota' && hash !== '#about') return
      setTab(hash === '#quota' ? 'quota' : 'about')
      if (hash === '#about' && !initial) setAboutVisit((n) => n + 1)
      history.replaceState(null, '', window.location.pathname)
    }
    locate()
    window.addEventListener('hashchange', locate)
    return () => window.removeEventListener('hashchange', locate)
  }, [])

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.isComposing) return
      if (!e.metaKey || e.ctrlKey || e.altKey) return
      const k = e.key.toLowerCase()
      // 中文输入法报上来的是全角「，」：和 App.tsx 的 ⌘. 一样认 code
      if (k === ',' || k === '，' || e.code === 'Comma') {
        e.preventDefault()
        void api.openSettings()
      }
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [])

  return (
    <div className="sw-win">
      <nav className="sw-nav" aria-label="设置">
        <div className="sw-nav-top" aria-hidden="true" />
        {TABS.map(([k, x]) => (
          <button type="button" key={k} className={tab === k ? 'on' : ''} aria-pressed={tab === k} onClick={() => setTab(k)}>
            {x}
          </button>
        ))}
        <span className="ver">Crewdeck 设置</span>
      </nav>
      <section className="sw-main">
        {tab === 'usage' && <UsageTab />}
        {tab === 'staff' && <StaffTab />}
        {tab === 'quota' && <QuotaTab />}
        {tab === 'provider' && <AccessTab />}
        {tab === 'skills' && <SkillsTab />}
        {tab === 'apiKeys' && <ApiKeysTab />}
        {tab === 'notify' && <NotifyTab />}
        {tab === 'about' && <AboutTab visit={aboutVisit} />}
      </section>
    </div>
  )
}