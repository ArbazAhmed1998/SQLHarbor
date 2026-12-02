// Writers for SQLyog's "Export As" formats. Each writer turns rows into text chunks so the main
// process can stream any number of rows to a file.

export type ExportValue = string | number | null | { hex: string }
export type ExportFormat = 'csv' | 'json' | 'html' | 'xml' | 'excel' | 'sql'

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
  excel: 'xml',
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
}

export function writer(columns: string[], o: ExportOptions): Writer {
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
    case 'excel':
      // SpreadsheetML 2003: opens in Excel without any library
      return {
        header: () =>
          '<?xml version="1.0" encoding="UTF-8"?>\n<?mso-application progid="Excel.Sheet"?>\n' +
          '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">\n' +
          `<Worksheet ss:Name="${xml(o.sql.table.slice(0, 31) || 'Sheet1')}"><Table>\n<Row>` +
          columns.map((c) => `<Cell><Data ss:Type="String">${xml(c)}</Data></Cell>`).join('') +
          '</Row>\n',
        row: (v) =>
          '<Row>' +
          v
            .map((x) =>
              x === null
                ? '<Cell/>'
                : typeof x === 'number'
                  ? `<Cell><Data ss:Type="Number">${x}</Data></Cell>`
                  : `<Cell><Data ss:Type="String">${xml(plain(x)!)}</Data></Cell>`
            )
            .join('') +
          '</Row>\n',
        footer: () => '</Table></Worksheet></Workbook>\n'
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
export function exportText(columns: string[], rows: ExportValue[][], o: ExportOptions): string {
  const w = writer(columns, o)
  return w.header() + rows.map((r) => w.row(r)).join('') + w.footer()
}
