// Writers for SQLyog's "Export As" formats. Each writer turns rows into text chunks so the main
// process can stream any number of rows to a file.

export type ExportValue = string | number | null | { hex: string }
export type ExportFormat = 'csv' | 'json' | 'html' | 'xml' | 'excel' | 'fixed' | 'sql'

/** What a result column holds, so a spreadsheet can store numbers and dates as such. */
export type ColumnKind = 'number' | 'date' | 'datetime' | 'text'
export interface ColumnMeta {
  kind: ColumnKind
  /** characters the column can hold, for the fixed-length format */
  width: number
}

/** An Excel sheet has 1,048,576 rows; the first one holds the column names. */
export const XLSX_MAX_ROWS = 1_048_575

/** A worksheet name Excel accepts: at most 31 characters, none of [ ] : * ? / \ — as an XML attribute value. */
export const sheetName = (name: string): string =>
  (name.replace(/[[\]:*?/\\]/g, '_').slice(0, 31).trim() || 'Sheet1').replace(
    /[&<>"']/g,
    (c) => `&#${c.charCodeAt(0)};`
  )

export interface CsvOptions {
  delimiter: string
  enclose: string
  /** character that escapes the enclose character ('' or equal to enclose doubles it) */
  escape: string
  lineEnd: string
  header: boolean
  /** text written for NULL */
  nullAs: string
  /** SQLyog's "Optionally": enclose a field only when it contains the delimiter, the quote or a line break */
  optionally?: boolean
}

export interface SqlOptions {
  table: string
  /** rows per INSERT (1 = one INSERT per row) */
  bulk: number
  /** write DROP TABLE + CREATE TABLE before the rows (needs a statement over a single table) */
  structure?: boolean
}

export interface ExportOptions {
  /** only these result columns ('' / undefined = all) */
  fields?: string[]
  format: ExportFormat
  csv: CsvOptions
  sql: SqlOptions
}

export const DEFAULT_EXPORT: ExportOptions = {
  format: 'csv',
  csv: { delimiter: ',', enclose: '"', escape: '"', lineEnd: '\r\n', header: true, nullAs: '' },
  sql: { table: 'table', bulk: 100 }
}

export const EXTENSIONS: Record<ExportFormat, string> = {
  csv: 'csv',
  json: 'json',
  html: 'html',
  xml: 'xml',
  excel: 'xlsx',
  fixed: 'txt',
  sql: 'sql'
}

export const ident = (s: string): string => '`' + s.replace(/`/g, '``') + '`'

const SQL_ESCAPES: Record<string, string> = {
  '\0': '\\0',
  '\n': '\\n',
  '\r': '\\r',
  '\b': '\\b',
  '\t': '\\t',
  '\x1a': '\\Z'
}

/** A value as a MySQL literal, escaped like mysqldump. */
export function sqlLiteral(v: ExportValue): string {
  if (v === null) return 'NULL'
  if (typeof v === 'number') return String(v)
  if (typeof v === 'object') return v.hex ? `X'${v.hex}'` : "''"
  // eslint-disable-next-line no-control-regex -- \x1a (Ctrl+Z) is escaped as \Z, like MySQL does
  return `'${v.replace(/[\0\n\r\b\t\x1a\\'"]/g, (c) => SQL_ESCAPES[c] ?? '\\' + c)}'`
}

const plain = (v: ExportValue): string | null =>
  v === null ? null : typeof v === 'object' ? '0x' + v.hex.toUpperCase() : String(v)

const xml = (s: string): string =>
  // characters XML 1.0 cannot carry at all are dropped
  // eslint-disable-next-line no-control-regex
  s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

export interface Writer {
  header(): string
  row(values: ExportValue[]): string
  footer(): string
  /** set when the export had to leave something out; shown to the user after the file is written */
  warning?(): string | null
}

const colLetters = (i: number): string => {
  let s = ''
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

/** 'YYYY-MM-DD[ hh:mm:ss[.f]]' as an Excel date serial (1900 date system); null when it is not a real date from 1900-03-01 on. */
export function excelSerial(s: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}):(\d{2})(\.\d+)?)?$/.exec(s)
  if (!m) return null
  const [y, mo, d, h, mi, se] = [m[1], m[2], m[3], m[4] ?? '0', m[5] ?? '0', m[6] ?? '0'].map(Number)
  const t = new Date(Date.UTC(y, mo - 1, d, h, mi, se))
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null
  const serial = t.getTime() / 86400000 + 25569 + (m[7] ? Number(m[7]) / 86400 : 0)
  return serial < 61 ? null : Math.round(serial * 1e9) / 1e9
}

// Excel stores at most 15 significant digits of a number; longer ones (BIGINT, wide DECIMAL) stay text
const safeNumber = (s: string): boolean => /^-?\d+(\.\d+)?$/.test(s) && s.replace(/\D/g, '').length <= 15

export function writer(columns: string[], o: ExportOptions, meta?: ColumnMeta[]): Writer {
  let n = 0
  switch (o.format) {
    case 'csv': {
      const c = o.csv
      const esc = c.escape || c.enclose
      const field = (s: string | null): string => {
        if (s === null) return c.nullAs
        if (!c.enclose) return s
        if (c.optionally && !(s.includes(c.delimiter) || s.includes(c.enclose) || /[\r\n]/.test(s)))
          return s
        const body = s.split(c.enclose).join(esc + c.enclose)
        return c.enclose + body + c.enclose
      }
      return {
        header: () => (c.header ? columns.map(field).join(c.delimiter) + c.lineEnd : ''),
        row: (v) => v.map((x) => field(plain(x))).join(c.delimiter) + c.lineEnd,
        footer: () => ''
      }
    }
    case 'json':
      return {
        header: () => '[\n',
        row: (v) =>
          (n++ ? ',\n' : '') +
          '  ' +
          JSON.stringify(Object.fromEntries(columns.map((col, i) => [col, plain(v[i])]))),
        footer: () => '\n]\n'
      }
    case 'html':
      return {
        header: () =>
          '<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>' +
          xml(o.sql.table) +
          '</title><style>table{border-collapse:collapse;font:12px sans-serif}td,th{border:1px solid #ccc;padding:2px 6px}th{background:#eee}.null{color:#999}</style></head><body>\n<table>\n<tr>' +
          columns.map((c) => `<th>${xml(c)}</th>`).join('') +
          '</tr>\n',
        row: (v) =>
          '<tr>' +
          v
            .map((x) => {
              const s = plain(x)
              return s === null ? '<td class="null">(NULL)</td>' : `<td>${xml(s)}</td>`
            })
            .join('') +
          '</tr>\n',
        footer: () => '</table>\n</body></html>\n'
      }
    case 'xml':
      return {
        header: () =>
          '<?xml version="1.0" encoding="UTF-8"?>\n<data xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">\n',
        row: (v) =>
          '  <row>\n' +
          v
            .map((x, i) => {
              const s = plain(x)
              const name = xml(columns[i])
              return s === null
                ? `    <field name="${name}" xsi:nil="true" />\n`
                : `    <field name="${name}">${xml(s)}</field>\n`
            })
            .join('') +
          '  </row>\n',
        footer: () => '</data>\n'
      }
    case 'excel': {
      // The sheet part of an .xlsx file (the zip around it is made in the main process). Text is written
      // inline, so no shared-string table has to be kept while rows stream by.
      const letters = columns.map((_, i) => colLetters(i))
      let skipped = 0
      const text = (ref: string, s: string, style = ''): string =>
        `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xml(s.slice(0, 32767))}</t></is></c>`
      return {
        header: () =>
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
          '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
          '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
          '<sheetFormatPr defaultRowHeight="15"/><cols>' +
          columns
            .map((c, i) => {
              const w = Math.min(50, Math.max(c.length + 3, Math.min(meta?.[i]?.width ?? 0, 30), 10))
              return `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`
            })
            .join('') +
          '</cols><sheetData>\n<row r="1">' +
          columns.map((c, i) => text(letters[i] + '1', c, ' s="1"')).join('') +
          '</row>\n',
        row: (v) => {
          if (n >= XLSX_MAX_ROWS) {
            skipped++
            return ''
          }
          const r = ++n + 1
          return (
            `<row r="${r}">` +
            v
              .map((x, i) => {
                const ref = letters[i] + r
                if (x === null) return ''
                if (typeof x === 'number') return Number.isFinite(x) ? `<c r="${ref}"><v>${x}</v></c>` : text(ref, String(x))
                if (typeof x === 'object') return text(ref, plain(x)!)
                const kind = meta?.[i]?.kind
                if (kind === 'date' || kind === 'datetime') {
                  const d = excelSerial(x)
                  if (d !== null) return `<c r="${ref}" s="${kind === 'date' ? 2 : 3}"><v>${d}</v></c>`
                }
                if (kind === 'number' && safeNumber(x)) return `<c r="${ref}"><v>${x}</v></c>`
                return text(ref, x)
              })
              .join('') +
            '</row>\n'
          )
        },
        footer: () => '</sheetData></worksheet>\n',
        warning: () =>
          skipped
            ? `An Excel sheet holds at most ${XLSX_MAX_ROWS.toLocaleString('en-US')} rows, so the last ${skipped.toLocaleString('en-US')} row(s) are not in the file. Export as CSV to get every row.`
            : null
      }
    }
    case 'fixed': {
      // one fixed-width column per result column; longer values are cut, line breaks become spaces
      const widths = columns.map((c, i) => Math.min(255, Math.max(1, c.length, meta?.[i]?.width ?? 32)))
      const line = (cells: (string | null)[]): string =>
        cells
          .map((s, i) => (s ?? '').replace(/[\r\n\t]+/g, ' ').slice(0, widths[i]).padEnd(widths[i]))
          .join('') +
        o.csv.lineEnd
      return {
        header: () => (o.csv.header ? line(columns) : ''),
        row: (v) => line(v.map(plain)),
        footer: () => ''
      }
    }
    case 'sql': {
      const head = `INSERT INTO ${ident(o.sql.table)} (${columns.map(ident).join(', ')}) VALUES`
      const bulk = Math.max(1, o.sql.bulk)
      return {
        header: () => '',
        row: (v) => {
          const values = `(${v.map(sqlLiteral).join(', ')})`
          const i = n++
          if (bulk === 1) return `${head} ${values};\n`
          return (i % bulk === 0 ? (i ? ';\n' : '') + head + '\n' : ',\n') + values
        },
        footer: () => (bulk > 1 && n ? ';\n' : '')
      }
    }
  }
}

/** Convenience for small, in-memory exports and tests. */
export function exportText(
  columns: string[],
  rows: ExportValue[][],
  o: ExportOptions,
  meta?: ColumnMeta[]
): string {
  const w = writer(columns, o, meta)
  return w.header() + rows.map((r) => w.row(r)).join('') + w.footer()
}
