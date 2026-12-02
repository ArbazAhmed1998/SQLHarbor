import { useEffect, useMemo, useRef, useState } from 'react'
import type { ResultSet } from '../../../shared/types'
import { q } from '../../../shared/ddl'
import { toTextTable } from '../gridFormat'
import type { TreeSel } from './ObjectTree'

const DDL_KINDS = ['db', 'table', 'view', 'procedure', 'function', 'trigger', 'event'] as const
type DdlKind = (typeof DDL_KINDS)[number]

/** SQLyog's Info tab: DDL of the selected object, plus status, columns and indexes for tables. */
export function InfoPane({
  sessionId,
  sel,
  visible
}: {
  sessionId: string
  sel: TreeSel | null
  visible: boolean
}): React.JSX.Element {
  const [text, setText] = useState('')
  const loaded = useRef('')

  // columns / indexes / folders show their table's (or database's) info
  const target = useMemo((): { kind: DdlKind; db: string; name: string } | null => {
    if (!sel) return null
    if ((DDL_KINDS as readonly string[]).includes(sel.kind))
      return { kind: sel.kind as DdlKind, db: sel.db, name: sel.name }
    if (sel.table) return { kind: 'table', db: sel.db, name: sel.table }
    return sel.db ? { kind: 'db', db: sel.db, name: sel.db } : null
  }, [sel])
  const key = target ? `${target.kind}.${target.db}.${target.name}` : ''

  useEffect(() => {
    if (!visible || !target || key === loaded.current) return
    loaded.current = key
    const { kind, db, name } = target
    const table = async (sql: string): Promise<string> => {
      const rs = (await window.api.query(sessionId, sql)).results[0] as ResultSet
      return toTextTable(
        rs.columns.map((c) => c.name),
        rs.rows
      )
    }
    ;(async () => {
      const parts: string[] = []
      if (kind === 'table') {
        parts.push(
          `/* Table status */\n${await table(`SHOW TABLE STATUS FROM ${q(db)} LIKE '${name.replace(/'/g, "''")}'`)}`
        )
        parts.push(
          `/* Columns */\n${await table(`SHOW FULL COLUMNS FROM ${q(name)} FROM ${q(db)}`)}`
        )
        parts.push(`/* Indexes */\n${await table(`SHOW INDEX FROM ${q(name)} FROM ${q(db)}`)}`)
      }
      if (kind === 'db')
        parts.push(
          `/* Tables */\n${await table(
            `SELECT TABLE_NAME, TABLE_TYPE, ENGINE, TABLE_ROWS, ROUND((DATA_LENGTH + INDEX_LENGTH) / 1024) AS SIZE_KB, TABLE_COLLATION, TABLE_COMMENT FROM information_schema.TABLES WHERE TABLE_SCHEMA = '${db.replace(/'/g, "''")}' ORDER BY TABLE_NAME`
          )}`
        )
      parts.unshift(`/* DDL */\n${await window.api.objectDdl(sessionId, kind, db, name)};`)
      setText(parts.join('\n\n'))
    })().catch((e) => setText((e as Error).message))
  }, [visible, key, target, sessionId])

  if (!sel || !target)
    return <div className="empty">Select an object in the Object Browser to see its info.</div>
  return <pre className="messages info">{text}</pre>
}
