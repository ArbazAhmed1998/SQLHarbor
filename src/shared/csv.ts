// CSV reading for SQLyog's "Import CSV Data" (same options as MySQL's LOAD DATA).

export interface CsvReadOptions {
  delimiter: string
  /** quote character; '' = fields are never enclosed */
  enclose: string
  /** escape character ('' or same as enclose = quotes are doubled) */
  escape: string
  /** lines to skip at the start (e.g. 1 for a header row) */
  skipLines: number
  /** unquoted empty fields become NULL */
  emptyAsNull: boolean
  /** text encoding of the file (a TextDecoder label): utf-8, windows-1252, utf-16le, … */
  encoding: string
}

export const DEFAULT_CSV_READ: CsvReadOptions = {
  delimiter: ',',
  enclose: '"',
  escape: '"',
  skipLines: 1,
  emptyAsNull: false,
  encoding: 'utf-8'
}

/** Parses CSV text (\n or \r\n lines, quoted fields may hold delimiters and newlines). `\N` is NULL. */
export function parseCsv(text: string, o: CsvReadOptions): (string | null)[][] {
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  return parseCsvChunk(s, o, true).rows.slice(o.skipLines)
}

/**
 * One piece of a big file: only complete rows come back, the unfinished tail is in `rest` (prepend it to
 * the next piece). `skipLines` is the caller's job here.
 */
export function parseCsvChunk(
  s: string,
  o: CsvReadOptions,
  final: boolean
): { rows: (string | null)[][]; rest: string } {
  const rows: (string | null)[][] = []
  let consumed = 0
  const esc = o.escape && o.escape !== o.enclose ? o.escape : ''
  let row: (string | null)[] = []
  let field = ''
  let quoted = false // the current field started with the enclose char
  let inQuotes = false
  let blank = true // nothing but the line end so far: blank lines are not rows
  let i = 0
  const endField = (): void => {
    if (!quoted && field === '\\N') row.push(null)
    else if (!quoted && field === '' && o.emptyAsNull) row.push(null)
    else row.push(field)
    if (field !== '' || quoted) blank = false
    field = ''
    quoted = false
  }
  const endRow = (): void => {
    endField()
    if (!blank || row.length > 1) rows.push(row)
    row = []
    blank = true
    consumed = i // set by the caller loop just after the line break
  }
  while (i < s.length) {
    const c = s[i]
    if (inQuotes) {
      if (esc && c === esc && i + 1 < s.length) {
        const n = s[i + 1]
        field += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'r' ? '\r' : n === '0' ? '\0' : n
        i += 2
      } else if (c === o.enclose) {
        if (!esc && s[i + 1] === o.enclose) {
          field += c
          i += 2
        } else {
          inQuotes = false
          i++
        }
      } else {
        field += c
        i++
      }
    } else if (o.enclose && c === o.enclose && field === '') {
      inQuotes = true
      quoted = true
      i++
    } else if (s.startsWith(o.delimiter, i)) {
      endField()
      i += o.delimiter.length
    } else if (c === '\r' && s[i + 1] === '\n') {
      i += 2
      endRow()
    } else if (c === '\n') {
      i++
      endRow()
    } else if (esc && c === esc && i + 1 < s.length) {
      const n = s[i + 1]
      field += n === 'N' ? '\\N' : n === 'n' ? '\n' : n === 't' ? '\t' : n
      i += 2
    } else {
      field += c
      i++
    }
  }
  if (!final) return { rows, rest: s.slice(consumed) }
  if (field !== '' || quoted || row.length) endRow()
  return { rows, rest: '' }
}

/** Several rows as one INSERT (IGNORE / REPLACE decide what happens to duplicate keys). */
export function insertSql(
  table: string,
  columns: string[],
  rows: (string | null)[][],
  mode: 'insert' | 'ignore' | 'replace'
): string {
  const q = (s: string): string => '`' + s.replace(/`/g, '``') + '`'
  const lit = (v: string | null): string =>
    v === null
      ? 'NULL'
      : "'" + v.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\0/g, '\\0') + "'"
  const verb = mode === 'replace' ? 'REPLACE' : mode === 'ignore' ? 'INSERT IGNORE' : 'INSERT'
  return `${verb} INTO ${table} (${columns.map(q).join(', ')}) VALUES\n${rows
    .map((r) => `(${columns.map((_, i) => lit(r[i] ?? null)).join(', ')})`)
    .join(',\n')}`
}
