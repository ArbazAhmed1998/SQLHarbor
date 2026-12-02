// SQLyog's Custom Filter: up to five "field condition value" rows, joined with AND.

export interface FilterRow {
  field: string
  condition: string
  value: string
}

export const CONDITIONS = [
  '=',
  '<>',
  '<',
  '>',
  '<=',
  '>=',
  'LIKE',
  'NOT LIKE',
  'IN',
  'NOT IN',
  'BETWEEN',
  'IS NULL',
  'IS NOT NULL'
]

const q = (s: string): string => '`' + s.replace(/`/g, '``') + '`'
const str = (s: string): string => "'" + s.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'"
/** numbers stay numbers, everything else is a quoted string */
const lit = (s: string): string => (/^-?\d+(\.\d+)?$/.test(s.trim()) ? s.trim() : str(s))

/** The WHERE text for the rows that are filled in ('' when none is). */
export function filterWhere(rows: FilterRow[]): string {
  const parts: string[] = []
  for (const r of rows) {
    if (!r.field || !r.condition) continue
    const f = q(r.field)
    if (r.condition === 'IS NULL' || r.condition === 'IS NOT NULL') {
      parts.push(`${f} ${r.condition}`)
      continue
    }
    if (r.value === '') continue
    if (r.condition === 'IN' || r.condition === 'NOT IN') {
      const items = r.value
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
      if (items.length) parts.push(`${f} ${r.condition} (${items.map(lit).join(', ')})`)
    } else if (r.condition === 'BETWEEN') {
      const [a, b] = r.value.split(',').map((x) => x.trim())
      if (a !== undefined && b !== undefined && b !== '')
        parts.push(`${f} BETWEEN ${lit(a)} AND ${lit(b)}`)
    } else parts.push(`${f} ${r.condition} ${lit(r.value)}`)
  }
  return parts.join(' AND ')
}
