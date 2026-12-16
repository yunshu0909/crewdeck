import { createRoot } from 'react-dom/client'
import { SettingsWindow } from './settings/SettingsWindow'
import './styles/tokens.css'
import './styles/app.css'
import './styles/settings.css'
import './styles/access.css'
import './styles/whats-new.css'

createRoot(document.getElementById('root')!).render(<SettingsWindow />)