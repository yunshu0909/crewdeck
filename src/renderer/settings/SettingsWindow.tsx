import { useEffect, useState } from 'react'
import { AboutTab } from './AboutTab'
import { KeysTab } from './KeysTab'
import { ProviderTab } from './ProviderTab'
import { NotifyTab } from './NotifyTab'
import { QuotaTab } from './QuotaTab'
import { UsageTab } from './UsageTab'

// 设置窗口（像 Mac 系统设置）：左边五个分区，右边一张卡。窗口用 hiddenInset 标题栏：
// 左栏顶上留出红绿灯的位置并作为拖动区，右边标题那一条也能拖；里面的按钮都不跟着拖。

const api = window.crewdeck

type Tab = 'usage' | 'quota' | 'provider' | 'notify' | 'keys' | 'about'

const TABS: Array<[Tab, string]> = [
  ['usage', '用量'],
  ['quota', '额度'],
  ['provider', '模型接入'],
  ['notify', '通知'],
  ['keys', '键盘'],
  ['about', '关于']
]

export function SettingsWindow() {
  const [tab, setTab] = useState<Tab>(() => (window.location.hash === '#provider' ? 'provider' : 'usage'))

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
        {tab === 'quota' && <QuotaTab />}
        {tab === 'provider' && <ProviderTab />}
        {tab === 'notify' && <NotifyTab />}
        {tab === 'keys' && <KeysTab />}
        {tab === 'about' && <AboutTab />}
      </section>
    </div>
  )
}