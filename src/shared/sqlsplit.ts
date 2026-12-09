export interface Statement {
  sql: string
  /** offsets into the original text */
  start: number
  end: number
}

/**
 * Splits a script into statements like the mysql client / SQLyog: honours quotes, backticks,
 * --, # and block comments, and `DELIMITER xx` lines (for procedure / trigger bodies).
 */
const onlyComments = (s: string): boolean =>
  s.replace(/\/\*(?!!)[\s\S]*?\*\/|(?:--(?=\s|$)|#)[^\n]*/g, '').trim() === ''

const DELIMITER_RE = /delimiter[ \t]+(\S+)[^\n]*/iy

export function splitStatements(text: string): Statement[] {
  return splitChunk(text, ';', true).stmts
}

export interface Chunk {
  stmts: Statement[]
  /** unfinished text after the last complete statement: prepend it to the next piece of the file */
  rest: string
  /** DELIMITER in effect where `rest` starts */
  delim: string
}

/**
 * One piece of a big script. With `final` false only the complete statements are returned and the
 * unfinished tail comes back in `rest`, so a multi-GB dump can be read and run piece by piece.
 */
export function splitChunk(text: string, startDelim: string, final: boolean): Chunk {
  const out: Statement[] = []
  let delim = startDelim
  let start = 0
  let i = 0
  const push = (end: number, next: number): void => {
    const raw = text.slice(start, end)
    const lead = raw.length - raw.trimStart().length
    const sql = raw.trim()
    // comment-only chunks are not statements (MySQL would answer "Query was empty")
    if (!onlyComments(sql)) out.push({ sql, start: start + lead, end: start + lead + sql.length })
    start = next
  }
  while (i < text.length) {
    const c = text[i]
    // DELIMITER is a client command: recognised at the start of a line before any statement text
    if ((c === 'D' || c === 'd') && (i === 0 || text[i - 1] === '\n')) {
      // match in place (sticky) and test the text before it only on a hit: no slice per line starting with "d"
      DELIMITER_RE.lastIndex = i
      const m = DELIMITER_RE.exec(text)
      if (m && onlyComments(text.slice(start, i))) {
        delim = m[1]
        i += m[0].length
        start = i
        continue
      }
    }
    if (c === "'" || c === '"' || c === '`') {
      i++
      while (i < text.length && text[i] !== c) i += text[i] === '\\' && c !== '`' ? 2 : 1
      i++
    } else if (
      (c === '-' && text.startsWith('-- ', i)) ||
      text.startsWith('--\n', i) ||
      c === '#'
    ) {
      const nl = text.indexOf('\n', i)
      i = nl < 0 ? text.length : nl + 1
    } else if (c === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2)
      i = close < 0 ? text.length : close + 2
    } else if (text.startsWith(delim, i)) {
      push(i, i + delim.length)
      i += delim.length
    } else i++
  }
  if (final) {
    push(text.length, text.length)
    return { stmts: out, rest: '', delim }
  }
  return { stmts: out, rest: text.slice(start), delim }
}

/** The statement under (or just before) the cursor, as F9 runs it in SQLyog. */
export function statementAt(text: string, offset: number): Statement | undefined {
  const all = splitStatements(text)
  return (
    all.find((s) => offset >= s.start && offset <= s.end) ??
    all.filter((s) => s.end <= offset).pop()
  )
}

/** A SELECT narrowed by a WHERE text: the statement becomes a derived table (Result tab's Filter…). */
export function withWhere(sql: string, where: string): string {
  // the newlines keep a trailing `-- comment` from swallowing the closing parenthesis
  return `SELECT * FROM (\n${sql.replace(/;\s*$/, '')}\n) AS _r WHERE ${where}`
}

/** SQLyog-style automatic row limit for plain SELECTs that have no LIMIT of their own. */
export function withRowLimit(sql: string, limit: number): string {
  const s = sql.replace(/;\s*$/, '')
  // comments are ignored when deciding, and the LIMIT goes on its own line so a trailing
  // `-- note` or `# note` cannot swallow it
  const code = s.replace(/\/\*[\s\S]*?\*\/|(?:--[ \t]|#)[^\n]*/g, ' ')
  if (!/^\s*\(?\s*select\b/i.test(code)) return sql
  if (
    /\b(limit|into|procedure)\b|\bfor\s+update\b|\block\s+in\s+share\s+mode\b|\bfor\s+share\b/i.test(
      code
    )
  )
    return sql
  return `${s}\nLIMIT 0, ${limit}`
}
