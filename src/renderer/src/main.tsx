import './assets/main.css'
import './assets/redesign.css'
import './monaco'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { loadPrefs } from './prefs'

// preferences (theme, fonts, F5/F9, session restore) are needed before the first paint
// and so are the web fonts: Monaco measures its characters when it is created
Promise.all([
  loadPrefs(),
  document.fonts.load('400 13px "JetBrains Mono"'),
  document.fonts.load('400 13px "Inter Variable"')
]).finally(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>
  )
)
