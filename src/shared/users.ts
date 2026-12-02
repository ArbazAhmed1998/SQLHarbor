// User Manager: accounts, their global and database privileges, and the SQL that changes them.

/** privilege -> column in mysql.user / mysql.db */
export const PRIV_COLUMNS: Record<string, string> = {
  SELECT: 'Select_priv',
  INSERT: 'Insert_priv',
  UPDATE: 'Update_priv',
  DELETE: 'Delete_priv',
  CREATE: 'Create_priv',
  DROP: 'Drop_priv',
  RELOAD: 'Reload_priv',
  SHUTDOWN: 'Shutdown_priv',
  PROCESS: 'Process_priv',
  FILE: 'File_priv',
  'GRANT OPTION': 'Grant_priv',
  REFERENCES: 'References_priv',
  INDEX: 'Index_priv',
  ALTER: 'Alter_priv',
  'SHOW DATABASES': 'Show_db_priv',
  SUPER: 'Super_priv',
  'CREATE TEMPORARY TABLES': 'Create_tmp_table_priv',
  'LOCK TABLES': 'Lock_tables_priv',
  EXECUTE: 'Execute_priv',
  'REPLICATION SLAVE': 'Repl_slave_priv',
  'REPLICATION CLIENT': 'Repl_client_priv',
  'CREATE VIEW': 'Create_view_priv',
  'SHOW VIEW': 'Show_view_priv',
  'CREATE ROUTINE': 'Create_routine_priv',
  'ALTER ROUTINE': 'Alter_routine_priv',
  'CREATE USER': 'Create_user_priv',
  EVENT: 'Event_priv',
  TRIGGER: 'Trigger_priv',
  'CREATE TABLESPACE': 'Create_tablespace_priv'
}

export const GLOBAL_PRIVS = Object.keys(PRIV_COLUMNS)
export const DB_PRIVS = [
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'CREATE',
  'DROP',
  'GRANT OPTION',
  'REFERENCES',
  'INDEX',
  'ALTER',
  'CREATE TEMPORARY TABLES',
  'LOCK TABLES',
  'CREATE VIEW',
  'SHOW VIEW',
  'CREATE ROUTINE',
  'ALTER ROUTINE',
  'EXECUTE',
  'EVENT',
  'TRIGGER'
]

export interface UserDef {
  user: string
  host: string
  /** new password; '' keeps the current one */
  password: string
  global: string[]
  /** database name pattern (as stored in mysql.db, `_` and `%` are wildcards) -> privileges */
  dbs: Record<string, string[]>
  /** per hour for queries / updates / connections; 0 = unlimited */
  limits?: { queries: string; updates: string; connections: string; userConnections: string }
}

const str = (s: string): string => "'" + s.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'"
export const account = (u: { user: string; host: string }): string =>
  `${str(u.user)}@${str(u.host)}`
const dbIdent = (pattern: string): string => '`' + pattern.replace(/`/g, '``') + '`.*'
/** an exact database name as a grant pattern (`_` would otherwise match any character) */
export const dbPattern = (name: string): string => name.replace(/[_%]/g, '\\$&')

function diff(before: string[], after: string[]): { add: string[]; remove: string[] } {
  return {
    add: after.filter((p) => !before.includes(p)),
    remove: before.filter((p) => !after.includes(p))
  }
}

/** Statements turning account `before` (null = new account) into `after`. */
export function userSql(before: UserDef | null, after: UserDef): string[] {
  if (!after.user.trim()) throw new Error('Enter a user name.')
  const host = after.host.trim() || '%'
  const target = account({ user: after.user, host })
  const out: string[] = []
  if (!before) {
    out.push(
      `CREATE USER ${target}${after.password ? ` IDENTIFIED BY ${str(after.password)}` : ''}`
    )
  } else {
    if (before.user !== after.user || before.host !== host)
      out.push(`RENAME USER ${account(before)} TO ${target}`)
    if (after.password) out.push(`ALTER USER ${target} IDENTIFIED BY ${str(after.password)}`)
  }
  const grants = (on: string, b: string[], a: string[]): void => {
    const { add, remove } = diff(b, a)
    if (remove.length) out.push(`REVOKE ${remove.join(', ')} ON ${on} FROM ${target}`)
    if (add.length) out.push(`GRANT ${add.join(', ')} ON ${on} TO ${target}`)
  }
  const lim = (l?: UserDef['limits']): string[] => [
    l?.queries || '0',
    l?.updates || '0',
    l?.connections || '0',
    l?.userConnections || '0'
  ]
  if (after.limits && lim(before?.limits).join() !== lim(after.limits).join()) {
    const [a, b, c, d] = lim(after.limits).map((n) => Number(n) || 0)
    out.push(
      `ALTER USER ${target} WITH MAX_QUERIES_PER_HOUR ${a} MAX_UPDATES_PER_HOUR ${b} MAX_CONNECTIONS_PER_HOUR ${c} MAX_USER_CONNECTIONS ${d}`
    )
  }
  grants('*.*', before?.global ?? [], after.global)
  const dbs = new Set([...Object.keys(before?.dbs ?? {}), ...Object.keys(after.dbs)])
  for (const d of dbs) grants(dbIdent(d), before?.dbs[d] ?? [], after.dbs[d] ?? [])
  return out
}
