import { app } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'

// Small JSON documents in the user data folder: preferences, favorites, the last session.
const NAMES = new Set(['preferences', 'favorites', 'session'])
const file = (name: string): string => {
  // one query-history file per saved connection (history-<connection id>)
  if (!NAMES.has(name) && !/^history-[0-9a-f-]{36}$/.test(name))
    throw new Error('Unknown settings document: ' + name)
  return join(app.getPath('userData'), name + '.json')
}

export function load(name: string): unknown {
  const f = file(name)
  if (!existsSync(f)) return null
  try {
    return JSON.parse(readFileSync(f, 'utf8'))
  } catch {
    return null // a damaged file falls back to defaults
  }
}

export function save(name: string, value: unknown): void {
  writeFileSync(file(name), JSON.stringify(value, null, 2))
}
