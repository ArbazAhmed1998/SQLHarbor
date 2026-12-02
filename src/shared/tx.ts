// What the connection's transaction state is after a statement ran, judged from the statement itself
// (the server does not report it cheaply, and information_schema.INNODB_TRX needs the PROCESS privilege).

export interface TxState {
  /** a transaction is open: COMMIT or ROLLBACK is still owed */
  open: boolean
  autocommit: boolean
}

const strip = (sql: string): string =>
  sql
    .replace(/\/\*[\s\S]*?\*\/|(?:--[ \t]|#)[^\n]*/g, ' ')
    .trim()
    .toLowerCase()

export function txAfter(sql: string, t: TxState): TxState {
  const s = strip(sql)
  if (/^(start\s+transaction|begin(\s+work)?)\b/.test(s)) return { ...t, open: true }
  // ROLLBACK TO SAVEPOINT keeps the transaction open
  if (/^rollback\s+(work\s+)?to\b/.test(s)) return t
  if (/^(commit|rollback)\b/.test(s)) return { ...t, open: false }
  const ac = /^set\s+(?:@@)?(?:session\s+)?autocommit\s*=\s*(0|1|true|false|on|off)\b/.exec(s)
  if (ac) {
    const on = ['1', 'true', 'on'].includes(ac[1])
    // switching autocommit on commits whatever was open
    return { autocommit: on, open: on ? false : t.open }
  }
  // DDL commits implicitly
  if (/^(create|alter|drop|truncate|rename)\b/.test(s)) return { ...t, open: false }
  if (!t.autocommit && /^(insert|update|delete|replace)\b/.test(s)) return { ...t, open: true }
  return t
}
