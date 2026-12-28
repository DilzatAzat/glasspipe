import { createRoot } from 'react-dom/client'
import './styles.css'
import { App } from './App'
import { defaultTransport } from './transport'

if (defaultTransport.capabilities.mode === 'ide') document.documentElement.dataset.host = 'ide'

createRoot(document.getElementById('root')!).render(<App />)
