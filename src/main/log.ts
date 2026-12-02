// A small log file in the user data folder (Help > Open Logs Folder). It records crashes and errors, never
// passwords or query text.
import { app } from 'electron'
import { appendFileSync, mkdirSync, renameSync, statSync } from 'fs'
import { join } from 'path'

export const logsDir = (): string => join(app.getPath('userData'), 'logs')

export function log(level: 'info' | 'warn' | 'error', message: string): void {
  try {
    mkdirSync(logsDir(), { recursive: true })
    const file = join(logsDir(), 'sqlharbor.log')
    try {
      if (statSync(file).size > 1_000_000) renameSync(file, file + '.old') // keep one older file
    } catch {
      /* no log yet */
    }
    appendFileSync(file, `${new Date().toISOString()} ${level} ${message}\n`)
  } catch {
    /* logging must never break the app */
  }
}
