import { useSyncExternalStore } from 'react'
import { monaco } from './monaco'

/** Tools > Preferences. */
export interface Prefs {
  theme: 'light' | 'dark' | 'system'
  editorFont: string
  editorFontSize: number
  gridFontSize: number
  autocomplete: boolean
  /** keyword case used by Format Query (F12) */
  keywordCase: 'upper' | 'lower' | 'preserve'
  /** write SQL keywords in capitals while typing */
  autoUpper: boolean
  /** default for "Limit rows" in new connections */
  rowLimit: number
  /** SQLyog's "Switch F5 and F9 functionalities" (F5 executes, F9 refreshes) */
  swapF5F9: boolean
  /** reopen the connections and query tabs of the last session on startup */
  restoreSession: boolean
  /** SQLyog's "Paste object name in editor on double-click" */
  pasteOnDoubleClick: boolean
  /** the drop-down of matching objects under the Object Browser search box */
  searchSuggestions: boolean
  /** keep each connection's query history on disk between sessions */
  saveHistory: boolean
  tabSize: number
  wordWrap: boolean
  /** stop a multi-statement run at the first error (off: carry on and list every error) */
  haltOnError: boolean
  /** show SHOW WARNINGS output in the Messages tab */
  showWarnings: boolean
}

export const DEFAULT_PREFS: Prefs = {
  theme: 'light',
  editorFont: '"JetBrains Mono", Consolas, "Courier New", monospace',
  editorFontSize: 13,
  gridFontSize: 12,
  autocomplete: true,
  keywordCase: 'upper',
  autoUpper: true,
  rowLimit: 1000,
  swapF5F9: false,
  restoreSession: true,
  pasteOnDoubleClick: true,
  searchSuggestions: true,
  saveHistory: true,
  tabSize: 4,
  wordWrap: false,
  haltOnError: true,
  showWarnings: true
}

let current: Prefs = DEFAULT_PREFS
const listeners = new Set<() => void>()
const dark = window.matchMedia('(prefers-color-scheme: dark)')

/** The theme in effect (Preferences may say "same as Windows"). */
export const isDarkTheme = (p: Prefs): boolean =>
  p.theme === 'dark' || (p.theme === 'system' && dark.matches)

function apply(p: Prefs): void {
  const isDark = isDarkTheme(p)
  document.documentElement.dataset.theme = isDark ? 'dark' : 'light'
  document.documentElement.style.setProperty('--grid-font-size', p.gridFontSize + 'px')
  monaco.editor.setTheme(isDark ? 'sqlharbor-dark' : 'sqlharbor-light')
}
dark.addEventListener('change', () => apply(current))

export async function loadPrefs(): Promise<Prefs> {
  const saved = await window.api.loadSettings<Partial<Prefs>>('preferences').catch(() => null)
  // the font that used to be the default moves to the new default; a font the user chose is kept
  if (saved?.editorFont === 'Consolas, "Courier New", monospace') delete saved.editorFont
  current = { ...DEFAULT_PREFS, ...saved }
  apply(current)
  listeners.forEach((l) => l())
  return current
}

export const getPrefs = (): Prefs => current

export function setPrefs(p: Prefs): void {
  current = p
  apply(p)
  listeners.forEach((l) => l())
  window.api.saveSettings('preferences', p)
}

export function usePrefs(): Prefs {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => current
  )
}
