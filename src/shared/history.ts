export interface HistoryItem {
  time: Date
  sql: string
  ms?: number
  error?: string
  /** the database that was selected when it ran */
  db?: string
}

/** What is written to disk: a plain object per statement (the time as milliseconds). */
export interface StoredHistoryItem {
  t: number
  sql: string
  ms?: number
  error?: string
  db?: string
}

export const HISTORY_MAX = 5000

/** Statements that carry a password are shown in the session but never written to disk. */
export const isSensitive = (sql: string): boolean =>
  /\bidentified\s+(with\s+\S+\s+)?(by|as)\b|\bset\s+password\b|\bpassword\s*\(|\bpassword\s*=/i.test(sql)

export function toStored(items: HistoryItem[], max = HISTORY_MAX): StoredHistoryItem[] {
  return items
    .filter((h) => !isSensitive(h.sql))
    .slice(-max)
    .map((h) => ({ t: h.time.getTime(), sql: h.sql, ms: h.ms, error: h.error, db: h.db }))
}

/** Reads the saved file back; anything damaged or of the wrong shape is dropped. */
export function fromStored(raw: unknown): HistoryItem[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((r): r is StoredHistoryItem => !!r && typeof r.sql === 'string' && Number.isFinite(r.t))
    .slice(-HISTORY_MAX)
    .map((r) => ({ time: new Date(r.t), sql: r.sql, ms: r.ms, error: r.error, db: r.db }))
}

/** The rows to show, newest first. Search matches the SQL, the database and the error text. */
export function filterHistory(items: HistoryItem[], search: string, errorsOnly: boolean): HistoryItem[] {
  const q = search.trim().toLowerCase()
  return items
    .filter(
      (h) =>
        (!errorsOnly || h.error) &&
        (!q || `${h.sql}\n${h.db ?? ''}\n${h.error ?? ''}`.toLowerCase().includes(q))
    )
    .reverse()
}
