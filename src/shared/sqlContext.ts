/** Where in a statement the cursor is, which decides what the editor suggests first. */
export type CompletionContext = 'table' | 'column' | 'keyword'

// The clause keywords that say what comes next. Longest first so "group by" wins over "by".
const CLAUSES: [RegExp, CompletionContext | 'from'][] = [
  [/\b(?:select|where|having|set|values|on|using|limit|and|or|not|when|then|else|case)\b/g, 'column'],
  [/\b(?:group|order|partition)\s+by\b/g, 'column'],
  [/\b(?:from|join|update|into|table|describe)\b/g, 'from']
]

/**
 * `before` is the text of the editor up to the word being typed. Strings and comments are blanked out first, and
 * only the current statement is looked at. The answer is a hint for ordering suggestions, not a parse: a
 * statement it cannot place gets 'keyword' (statement starts, and what follows a complete table name).
 */
export function completionContext(before: string): CompletionContext {
  const text = before
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(?:--|#)[^\n]*/g, ' ')
    .replace(/'(?:[^'\\]|\\.|'')*'|"(?:[^"\\]|\\.|"")*"/g, "''")
    .split(';')
    .pop()!
    .toLowerCase()
  // the last clause keyword before the cursor
  let last: { at: number; end: number; kind: CompletionContext | 'from' } | null = null
  for (const [re, kind] of CLAUSES)
    for (const m of text.matchAll(re))
      if (!last || m.index >= last.at) last = { at: m.index, end: m.index + m[0].length, kind }
  if (!last) return 'keyword'
  if (last.kind !== 'from') return last.kind
  // after FROM / JOIN / UPDATE / INTO: a table is wanted until a complete table reference has been written
  // (`from users u ` wants WHERE, JOIN, ... next); a comma starts the next table
  const rest = text.slice(last.end).replace(/\([^()]*\)/g, ' ')
  if (/\($/.test(rest.trimEnd())) return 'column' // INSERT INTO t ( ... : the column list
  const part = rest.split(',').pop()!
  if (!part.trim()) return 'table' // right after the keyword or a comma
  // a table name followed by a space is complete: an alias or the next clause comes now
  return /\s$/.test(part) ? 'keyword' : 'table'
}

export type Category = 'table' | 'column' | 'routine' | 'database' | 'keyword' | 'function' | 'type'

/** Sort position of each kind of suggestion in each context (lower is shown first). */
export const ORDER: Record<CompletionContext, Record<Category, number>> = {
  table: { table: 1, database: 2, keyword: 3, routine: 4, column: 5, function: 6, type: 7 },
  column: { column: 1, function: 2, routine: 3, table: 4, keyword: 5, database: 6, type: 7 },
  keyword: { keyword: 1, table: 2, column: 3, routine: 4, function: 5, database: 6, type: 7 }
}
