// Which files the window may read, write or open. The renderer is web content: if it were ever compromised
// it must not be able to reach arbitrary files. So only paths the user picked in a file dialog (or dropped
// on the window) are allowed; the main process records them here.
import { resolve } from 'node:path'

const norm = (p: string): string => {
  const r = resolve(p)
  return process.platform === 'win32' ? r.toLowerCase() : r
}

export interface PathGuard {
  /** Remember paths the user chose. */
  grant: (...paths: string[]) => void
  allowed: (p: unknown) => boolean
  /** Returns the path, or throws when the user never chose it. */
  check: (p: unknown) => string
}

/** `initial` are paths remembered from an earlier run; `onChange` receives the list to save. */
export function createPathGuard(
  initial: string[] = [],
  onChange: (paths: string[]) => void = () => {},
  max = 300
): PathGuard {
  const granted = new Map<string, string>() // normalised -> as chosen (insertion order = recency)
  const add = (p: string): void => {
    if (typeof p !== 'string' || !p.trim()) return
    const k = norm(p)
    granted.delete(k)
    granted.set(k, p)
  }
  initial.forEach(add)
  const allowed = (p: unknown): boolean => typeof p === 'string' && p !== '' && granted.has(norm(p))
  return {
    grant: (...paths) => {
      paths.forEach(add)
      while (granted.size > max) granted.delete(granted.keys().next().value as string)
      onChange([...granted.values()])
    },
    allowed,
    check: (p) => {
      if (!allowed(p))
        throw new Error(
          'SQLHarbor only opens or saves files that you pick in a file dialog or drop on the window.'
        )
      return p as string
    }
  }
}

/** Files that would run something when opened with the system's default program. */
export const isRunnable = (p: string): boolean =>
  /\.(exe|bat|cmd|com|msi|scr|pif|cpl|lnk|reg|hta|ps1|vbs|vbe|js|jse|wsf|jar)$/i.test(p)

/** Only web links may be opened in the browser (never file:, ms-*:, custom protocols). */
export const isWebUrl = (u: string): boolean => {
  try {
    const p = new URL(u).protocol
    return p === 'https:' || p === 'http:'
  } catch {
    return false
  }
}
