import './assets/main.css'
import './assets/redesign.css'
import './monaco'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { ErrorBoundary } from './components/ErrorBoundary'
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
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </StrictMode>
  )
)

// anything the interface fails to catch goes to the log file (Help > Open Logs Folder)
window.addEventListener('error', (e) =>
  window.api.logError(`window: ${e.message} (${e.filename}:${e.lineno})`)
)
window.addEventListener('unhandledrejection', (e) =>
  window.api.logError(
    `promise: ${e.reason instanceof Error ? (e.reason.stack ?? e.reason.message) : String(e.reason)}`
  )
)
