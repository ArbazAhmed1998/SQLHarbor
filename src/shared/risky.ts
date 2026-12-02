/** Why a statement is dangerous on a production connection, or null when it is not. */
export function riskOf(sql: string): string | null {
  const s = sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(--|#)[^\n]*/g, ' ')
    .replace(/'(?:[^'\\]|\\.|'')*'|"(?:[^"\\]|\\.|"")*"/g, "''")
    .trim()
  const head = /^\(?\s*(\w+)/.exec(s)?.[1].toLowerCase()
  if ((head === 'update' || head === 'delete') && !/\bwhere\b/i.test(s))
    return `${head.toUpperCase()} without a WHERE clause changes every row`
  if (head === 'drop' || head === 'truncate') return `${head.toUpperCase()} removes data for good`
  return null
}
