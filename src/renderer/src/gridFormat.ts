import type { EditValue } from '../../shared/types'
import { ident, sqlLiteral as exportLiteral } from '../../shared/exportFormat'

/** How a value is shown in a grid cell. */
export function display(v: EditValue): string {
  if (v === null) return '(NULL)'
  if (typeof v !== 'object') return String(v)
  if ('default' in v) return '(DEFAULT)'
  if ('hex' in v) return '0x' + v.hex.toUpperCase()
  return `(Binary/Image) ${Math.floor((v.base64.length * 3) / 4)} B`
}

/** Plain text of a value for copy/export: NULL becomes empty (CSV) or NULL (SQL). */
const text = (v: EditValue): string | null => {
  if (v === null || (typeof v === 'object' && 'default' in v)) return null
  if (typeof v !== 'object') return String(v)
  if ('hex' in v) return '0x' + v.hex.toUpperCase()
  return '(binary)'
}

export function toCsv(columns: string[], rows: EditValue[][], header = true): string {
  const cell = (s: string | null): string =>
    s === null ? '' : /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  const lines = rows.map((r) => r.map((v) => cell(text(v))).join(','))
  return (header ? [columns.map(cell).join(','), ...lines] : lines).join('\r\n')
}

export function toTsv(columns: string[], rows: EditValue[][], header = true): string {
  const lines = rows.map((r) => r.map((v) => text(v) ?? '').join('\t'))
  return (header ? [columns.join('\t'), ...lines] : lines).join('\n')
}

function sqlLiteral(v: EditValue): string {
  if (v !== null && typeof v === 'object' && 'default' in v) return 'DEFAULT'
  if (v !== null && typeof v === 'object' && 'base64' in v) return 'NULL /* binary not copied */'
  return exportLiteral(v)
}

export function toInserts(table: string, columns: string[], rows: EditValue[][]): string {
  const cols = columns.map(ident).join(', ')
  return rows
    .map((r) => `INSERT INTO ${ident(table)} (${cols}) VALUES (${r.map(sqlLiteral).join(', ')});`)
    .join('\n')
}

/** The mysql command-line client's table layout, used by SQLyog's "Show Result in Text" (Ctrl+L). */
export function toTextTable(columns: string[], rows: EditValue[][], maxWidth = 200): string {
  const shown = rows.map((r) => r.map((v) => (text(v) ?? 'NULL').replace(/\r?\n/g, ' ')))
  const widths = columns.map((c, i) =>
    Math.min(maxWidth, Math.max(c.length, ...shown.map((r) => r[i].length)))
  )
  const line = '+' + widths.map((w) => '-'.repeat(w + 2)).join('+') + '+'
  const row = (cells: string[], alignRight?: boolean[]): string =>
    '|' +
    cells
      .map((c, i) => {
        const s = c.length > widths[i] ? c.slice(0, widths[i] - 1) + '…' : c
        return ' ' + (alignRight?.[i] ? s.padStart(widths[i]) : s.padEnd(widths[i])) + ' '
      })
      .join('|') +
    '|'
  const numeric = columns.map((_, i) =>
    rows.every((r) => r[i] === null || typeof r[i] === 'number')
  )
  return [line, row(columns), line, ...shown.map((r) => row(r, numeric)), line].join('\n')
}
