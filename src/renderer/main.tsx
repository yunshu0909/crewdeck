import { createRoot } from 'react-dom/client'
import { App } from './App'
import { WhatsNewHost } from './components/WhatsNew'
import './styles/tokens.css'
import './styles/app.css'
import './styles/whats-new.css'
import './styles/departments.css'

// 更新内容（#113）：主进程启动时已判断好要不要弹卡，这里先取结果，卡和主界面同一帧画出来（不延迟）。
void window.crewdeck.whatsNew().catch(() => undefined).then((card) => {
  createRoot(document.getElementById('root')!).render(<WhatsNewHost card={card}><App /></WhatsNewHost>)
})
