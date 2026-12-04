// Table definitions as the table designer edits them, and the CREATE / ALTER TABLE SQL they produce.

export interface ColumnDef {
  /** the column's name when loaded; '' for a column added in the designer */
  origName: string
  name: string
  type: string
  /** "255", "10,2", or the value list of an ENUM/SET */
  length: string
  unsigned: boolean
  zerofill: boolean
  notNull: boolean
  autoIncrement: boolean
  /** '' = no DEFAULT; NULL, CURRENT_TIMESTAMP, (expr), b'1' and '' are written as is; anything else is quoted */
  default: string
  /** e.g. "on update CURRENT_TIMESTAMP" */
  onUpdate: string
  charset: string
  collation: string
  comment: string
  /** generated column expression ('' for a normal column) */
  generated: string
  stored: boolean
}

export type IndexKind = 'PRIMARY' | 'UNIQUE' | 'INDEX' | 'FULLTEXT' | 'SPATIAL'

export interface IndexDef {
  origName: string
  name: string
  kind: IndexKind
  /** column, or column(prefix length) */
  columns: string[]
  comment: string
  /** index structure (BTREE / HASH); '' = the engine's default */
  method?: string
}

export interface ForeignKeyDef {
  origName: string
  name: string
  columns: string[]
  refDb: string
  refTable: string
  refColumns: string[]
  onDelete: string
  onUpdate: string
}

export interface TableOptions {
  engine: string
  charset: string
  collation: string
  comment: string
  autoIncrement: string
  rowFormat: string
  /** '1' = CHECKSUM=1 */
  checksum?: string
  avgRowLength?: string
  maxRows?: string
  minRows?: string
  /** '1' = DELAY_KEY_WRITE=1 */
  delayKeyWrite?: string
}

export interface TableDef {
  db: string
  name: string
  columns: ColumnDef[]
  indexes: IndexDef[]
  foreignKeys: ForeignKeyDef[]
  options: TableOptions
}

export const q = (s: string): string => '`' + s.replace(/`/g, '``') + '`'
const str = (s: string): string => "'" + s.replace(/\\/g, '\\\\').replace(/'/g, "''") + "'"

export const NO_LENGTH =
  /^(tiny|medium|long)?(text|blob)$|^(json|date|year|bool|boolean|geometry|point|linestring|polygon|serial)$/i

function defaultSql(d: string): string {
  const t = d.trim()
  if (
    /^null$/i.test(t) ||
    /^(current_timestamp|now|localtime|localtimestamp)(\(\d*\))?$/i.test(t) ||
    /^\(.*\)$/s.test(t) ||
    /^[bx]'[0-9a-f]*'$/i.test(t) ||
    /^'.*'$/s.test(t)
  )
    return t
  return str(d)
}

/** One column definition as used in CREATE TABLE / ADD / CHANGE. */
export function columnSql(c: ColumnDef): string {
  if (!c.name.trim()) throw new Error('Every column needs a name.')
  if (!c.type.trim()) throw new Error(`Column ${c.name} needs a data type.`)
  const t = c.type.trim().toLowerCase()
  if ((t === 'varchar' || t === 'varbinary') && !c.length.trim())
    throw new Error(`Length must be specified for ${t} datatype (column ${c.name}).`)
  if ((t === 'enum' || t === 'set') && !c.length.trim())
    throw new Error(`List the values of the ${t} column ${c.name} in Length, e.g. 'a','b'.`)
  const parts = [q(c.name), c.type.toLowerCase() + (c.length.trim() ? `(${c.length.trim()})` : '')]
  if (c.unsigned) parts.push('UNSIGNED')
  if (c.zerofill) parts.push('ZEROFILL')
  if (c.charset) parts.push('CHARACTER SET ' + c.charset)
  if (c.collation) parts.push('COLLATE ' + c.collation)
  if (c.generated.trim()) {
    parts.push(`GENERATED ALWAYS AS (${c.generated.trim()}) ${c.stored ? 'STORED' : 'VIRTUAL'}`)
    if (c.notNull) parts.push('NOT NULL')
  } else {
    parts.push(c.notNull ? 'NOT NULL' : 'NULL')
    if (c.default !== '') parts.push('DEFAULT ' + defaultSql(c.default))
    if (c.onUpdate.trim())
      parts.push(
        c.onUpdate.trim().toUpperCase().startsWith('ON UPDATE')
          ? c.onUpdate.trim()
          : 'ON UPDATE ' + c.onUpdate.trim()
      )
    if (c.autoIncrement) parts.push('AUTO_INCREMENT')
  }
  if (c.comment) parts.push('COMMENT ' + str(c.comment))
  return parts.join(' ')
}

const indexCol = (c: string): string => {
  // functional key part, e.g. (lower(`name`))
  if (/^\(.*\)$/s.test(c.trim())) return c.trim()
  const m = /^(.*?)\s*\((\d+)\)$/.exec(c.trim())
  return m ? `${q(m[1])}(${m[2]})` : q(c.trim())
}

export function indexSql(i: IndexDef): string {
  if (!i.columns.length) throw new Error(`Index ${i.name || i.kind} has no columns.`)
  const cols = `(${i.columns.map(indexCol).join(', ')})`
  const comment = i.comment ? ' COMMENT ' + str(i.comment) : ''
  // FULLTEXT and SPATIAL indexes have their own structure; the others can say BTREE or HASH
  const using =
    i.method && i.kind !== 'FULLTEXT' && i.kind !== 'SPATIAL' ? ` USING ${i.method}` : ''
  if (i.kind === 'PRIMARY') return `PRIMARY KEY${using} ${cols}${comment}`
  const kind = {
    UNIQUE: 'UNIQUE KEY',
    INDEX: 'KEY',
    FULLTEXT: 'FULLTEXT KEY',
    SPATIAL: 'SPATIAL KEY'
  }[i.kind]
  return `${kind} ${i.name ? q(i.name) : ''}${using} ${cols}${comment}`.replace('  ', ' ')
}

export function foreignKeySql(f: ForeignKeyDef, db: string): string {
  if (!f.columns.length || !f.refTable || f.columns.length !== f.refColumns.length)
    throw new Error(`Foreign key ${f.name}: pick matching source and referenced columns.`)
  const ref = (f.refDb && f.refDb !== db ? q(f.refDb) + '.' : '') + q(f.refTable)
  return (
    (f.name ? `CONSTRAINT ${q(f.name)} ` : '') +
    `FOREIGN KEY (${f.columns.map(q).join(', ')}) REFERENCES ${ref} (${f.refColumns.map(q).join(', ')})` +
    (f.onDelete ? ' ON DELETE ' + f.onDelete : '') +
    (f.onUpdate ? ' ON UPDATE ' + f.onUpdate : '')
  )
}

function optionsSql(o: Partial<TableOptions>): string[] {
  const out: string[] = []
  if (o.engine) out.push('ENGINE=' + o.engine)
  if (o.charset) out.push('DEFAULT CHARSET=' + o.charset)
  if (o.collation) out.push('COLLATE=' + o.collation)
  if (o.rowFormat) out.push('ROW_FORMAT=' + o.rowFormat)
  if (o.autoIncrement) out.push('AUTO_INCREMENT=' + Number(o.autoIncrement))
  // an emptied value in an ALTER means "back to 0 / off"
  if (o.checksum !== undefined) out.push('CHECKSUM=' + (o.checksum === '1' ? 1 : 0))
  if (o.delayKeyWrite !== undefined)
    out.push('DELAY_KEY_WRITE=' + (o.delayKeyWrite === '1' ? 1 : 0))
  if (o.avgRowLength !== undefined) out.push('AVG_ROW_LENGTH=' + (Number(o.avgRowLength) || 0))
  if (o.maxRows !== undefined) out.push('MAX_ROWS=' + (Number(o.maxRows) || 0))
  if (o.minRows !== undefined) out.push('MIN_ROWS=' + (Number(o.minRows) || 0))
  if (o.comment !== undefined && o.comment !== null) out.push('COMMENT=' + str(o.comment))
  return out
}

function checkDuplicateColumns(t: TableDef): void {
  const seen = new Set<string>()
  for (const c of t.columns) {
    const k = c.name.trim().toLowerCase()
    if (k && seen.has(k)) throw new Error(`Duplicate column name '${c.name}'.`)
    seen.add(k)
  }
}

export function createTableSql(t: TableDef): string {
  checkDuplicateColumns(t)
  if (!t.name.trim()) throw new Error('Enter a table name.')
  if (!t.columns.length) throw new Error('A table needs at least one column.')
  const body = [
    ...t.columns.map(columnSql),
    ...t.indexes.map(indexSql),
    ...t.foreignKeys.map((f) => foreignKeySql(f, t.db))
  ]
  // options the user left empty are simply not written when creating a table
  const created: Partial<TableOptions> = { ...t.options, comment: t.options.comment || undefined }
  for (const k of ['checksum', 'avgRowLength', 'maxRows', 'minRows', 'delayKeyWrite'] as const)
    if (!created[k]) delete created[k]
  const opts = optionsSql(created)
  return `CREATE TABLE ${q(t.db)}.${q(t.name)} (\n  ${body.join(',\n  ')}\n)${opts.length ? ' ' + opts.join(' ') : ''}`
}

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/**
 * ALTER TABLE statements turning `before` into `after` (empty when nothing changed).
 * Foreign keys are dropped in a first statement so their indexes can change in the second.
 */
export function alterTableSql(before: TableDef, after: TableDef): string[] {
  checkDuplicateColumns(after)
  const t = `${q(before.db)}.${q(before.name)}`
  const clauses: string[] = []
  const dropFks: string[] = []
  const addFks: string[] = []

  // foreign keys
  for (const f of before.foreignKeys) {
    const now = after.foreignKeys.find((x) => x.origName === f.origName)
    if (!now || !sameJson({ ...now, origName: '' }, { ...f, origName: '' }))
      dropFks.push(`DROP FOREIGN KEY ${q(f.origName)}`)
  }
  for (const f of after.foreignKeys) {
    const was = before.foreignKeys.find((x) => x.origName === f.origName && f.origName)
    if (!was || !sameJson({ ...was, origName: '' }, { ...f, origName: '' }))
      addFks.push('ADD ' + foreignKeySql(f, before.db))
  }

  // indexes (dropped before columns change, added after)
  const dropIdx: string[] = []
  const addIdx: string[] = []
  for (const i of before.indexes) {
    const now = after.indexes.find((x) => x.origName === i.origName)
    if (!now || !sameJson({ ...now, origName: '' }, { ...i, origName: '' }))
      dropIdx.push(i.kind === 'PRIMARY' ? 'DROP PRIMARY KEY' : `DROP INDEX ${q(i.origName)}`)
  }
  for (const i of after.indexes) {
    const was = before.indexes.find((x) => x.origName === i.origName && i.origName)
    if (!was || !sameJson({ ...was, origName: '' }, { ...i, origName: '' }))
      addIdx.push('ADD ' + indexSql(i))
  }

  // columns: drop removed, then add / change in the new order so positions come out right
  const kept = after.columns.filter((c) => c.origName)
  for (const c of before.columns)
    if (!kept.some((k) => k.origName === c.name)) clauses.push(`DROP COLUMN ${q(c.name)}`)
  // order of the surviving original columns once drops are applied
  let order = before.columns.map((c) => c.name).filter((n) => kept.some((k) => k.origName === n))
  after.columns.forEach((c, i) => {
    const pos = i === 0 ? 'FIRST' : `AFTER ${q(after.columns[i - 1].name)}`
    if (!c.origName) {
      clauses.push(`ADD COLUMN ${columnSql(c)} ${pos}`)
      return
    }
    const was = before.columns.find((x) => x.name === c.origName)!
    // where the column would sit if nothing moved: after the previous surviving original column
    const prevOrig = after.columns
      .slice(0, i)
      .reverse()
      .find((x) => x.origName)?.origName
    const expectedIdx = prevOrig === undefined ? 0 : order.indexOf(prevOrig) + 1
    const moved =
      order.indexOf(c.origName) !== expectedIdx ||
      after.columns.slice(0, i).some((x) => !x.origName)
    const changed = columnSql({ ...c, origName: '' }) !== columnSql({ ...was, origName: '' })
    if (changed || (moved && order.indexOf(c.origName) !== expectedIdx)) {
      clauses.push(`CHANGE COLUMN ${q(c.origName)} ${columnSql(c)}${moved ? ' ' + pos : ''}`)
      order = order.filter((n) => n !== c.origName)
      order.splice(expectedIdx, 0, c.origName)
    }
  })

  // table options: only what changed
  const changedOpts: Partial<TableOptions> = {}
  for (const k of Object.keys(after.options) as (keyof TableOptions)[])
    if (after.options[k] !== before.options[k]) changedOpts[k] = after.options[k]
  if (changedOpts.collation && !changedOpts.charset) changedOpts.charset = after.options.charset
  const opts = optionsSql(changedOpts)

  const out: string[] = []
  if (dropFks.length) out.push(`ALTER TABLE ${t}\n  ${dropFks.join(',\n  ')}`)
  const main = [...dropIdx, ...clauses, ...addIdx, ...addFks]
  if (main.length) out.push(`ALTER TABLE ${t}\n  ${main.join(',\n  ')}`)
  if (opts.length) out.push(`ALTER TABLE ${t} ${opts.join(' ')}`)
  if (after.name !== before.name) out.push(`RENAME TABLE ${t} TO ${q(before.db)}.${q(after.name)}`)
  return out
}

/** Splits information_schema COLUMN_TYPE ("int(10) unsigned zerofill", "enum('a','b')"). */
export function parseColumnType(
  t: string
): Pick<ColumnDef, 'type' | 'length' | 'unsigned' | 'zerofill'> {
  const m = /^(\w+)(?:\((.*)\))?((?:\s+\w+)*)$/s.exec(t.trim())
  if (!m) return { type: t, length: '', unsigned: false, zerofill: false }
  const flags = (m[3] ?? '').toLowerCase()
  return {
    type: m[1].toLowerCase(),
    length: m[2] ?? '',
    unsigned: flags.includes('unsigned'),
    zerofill: flags.includes('zerofill')
  }
}

/** information_schema COLUMN_DEFAULT -> the designer's default text. */
export function defaultText(
  raw: string | null,
  extra: string,
  nullable: boolean,
  /** MySQL before 8.0.13: a timestamp/datetime default of CURRENT_TIMESTAMP is the bare text, not DEFAULT_GENERATED */
  legacyTemporal = false
): string {
  if (legacyTemporal && raw !== null && /^(current_timestamp|now|localtime|localtimestamp)(\(\d*\))?$/i.test(raw))
    return raw
  if (raw === null) return nullable && !/DEFAULT_GENERATED/i.test(extra) ? '' : ''
  if (/DEFAULT_GENERATED/i.test(extra)) {
    if (
      /^(current_timestamp|now|localtime|localtimestamp)(\(\d*\))?$/i.test(raw) ||
      /^\(.*\)$/s.test(raw)
    )
      return raw
    return `(${raw})`
  }
  if (/^[bx]'[0-9a-f]*'$/i.test(raw)) return raw
  // a literal: quote it only when the unquoted text would be read as something else
  return raw === '' ||
    /^null$/i.test(raw) ||
    /^(current_timestamp|now)/i.test(raw) ||
    /^\(/.test(raw) ||
    /^'.*'$/s.test(raw)
    ? str(raw)
    : raw
}

// ---- the Binary flag: MySQL's BINARY attribute on a text column is its charset's `_bin` collation ----

/** Column types the Binary flag applies to. */
export const BINARY_FLAG_TYPES = /^(char|varchar|tinytext|text|mediumtext|longtext|enum|set)$/i

const isBinCollation = (c: string): boolean => /_bin$/i.test(c)

export interface CharsetLists {
  charsets: { name: string; collation: string }[]
  collations: { name: string; charset: string }[]
}

type TableCharset = Pick<TableOptions, 'charset' | 'collation'>

/** Whether the column compares as binary (case and accent sensitive): its own or inherited collation is a `_bin` one. */
export function isBinaryColumn(
  c: Pick<ColumnDef, 'type' | 'charset' | 'collation'>,
  table: TableCharset
): boolean {
  if (!BINARY_FLAG_TYPES.test(c.type.trim())) return false
  return isBinCollation(c.collation || (c.charset ? '' : table.collation))
}

/** The column collation that sets (`on`) or clears the Binary flag; '' means "inherit the table's". */
export function binaryCollation(
  c: Pick<ColumnDef, 'charset'>,
  table: TableCharset,
  lists: CharsetLists,
  on: boolean
): string {
  const charset = c.charset || table.charset
  if (on) {
    const bins = lists.collations.filter((x) => x.charset === charset && isBinCollation(x.name))
    return (bins.find((x) => x.name === `${charset}_bin`) ?? bins[0])?.name ?? `${charset}_bin`
  }
  // inheriting is the way back, unless the table itself is binary: then the charset's usual collation
  if (!c.charset && !isBinCollation(table.collation)) return ''
  return lists.charsets.find((x) => x.name === charset)?.collation ?? ''
}

// ---- Duplicate Table: foreign keys ----

const FK_IDENT = '`(?:[^`]|``)+`'
const unq = (s: string): string => s.slice(1, -1).replace(/``/g, '`')

/**
 * `ALTER TABLE … ADD FOREIGN KEY` statements that give a copy of a table the foreign keys of the original,
 * from the lines of its SHOW CREATE TABLE. They are added once the data is in, so the copy never has to
 * satisfy them row by row. A key is left out when one of its columns is not copied; one that refers to the
 * original table itself is pointed at the copy. The constraints get no name, so the server makes unique ones.
 */
export function duplicateForeignKeys(
  ddl: string,
  db: string,
  table: string,
  newName: string,
  columns: string[]
): string[] {
  const out: string[] = []
  for (const line of ddl.split('\n')) {
    const m = new RegExp(
      `^\\s*(?:CONSTRAINT\\s+${FK_IDENT}\\s+)?FOREIGN KEY\\s*\\(([^)]*)\\)\\s*REFERENCES\\s+((?:${FK_IDENT}\\.)?${FK_IDENT})\\s*(.*?),?\\s*$`,
      'i'
    ).exec(line)
    if (!m) continue
    const own = [...m[1].matchAll(new RegExp(FK_IDENT, 'g'))].map((x) => unq(x[0]))
    if (columns.length && !own.every((c) => columns.includes(c))) continue
    const parts = m[2].split(new RegExp(`(?<=${FK_IDENT})\\.(?=${FK_IDENT})`)).map(unq)
    const refTable = parts[parts.length - 1]
    const refDb = parts.length > 1 ? parts[0] : db
    const selfRef = refTable === table && refDb === db
    const target = selfRef ? `${q(db)}.${q(newName)}` : parts.map(q).join('.')
    out.push(
      `ALTER TABLE ${q(db)}.${q(newName)} ADD FOREIGN KEY (${own.map(q).join(', ')}) REFERENCES ${target} ${m[3]}`.trim()
    )
  }
  return out
}

/**
 * MariaDB's information_schema COLUMN_DEFAULT is an SQL literal ('abc', NULL, current_timestamp(), 5, 1 + 1),
 * where MySQL gives the bare text (abc). Returns the designer's default text for it.
 */
export function mariaDefaultText(raw: string | null): string {
  if (raw === null || /^null$/i.test(raw)) return ''
  const text = /^'((?:[^']|'')*)'$/s.exec(raw)
  if (text) return defaultText(text[1].replace(/''/g, "'"), '', true)
  const now = /^(?:current_timestamp|now|localtimestamp|localtime)\((\d*)\)$/i.exec(raw)
  if (now) return now[1] ? `CURRENT_TIMESTAMP(${now[1]})` : 'CURRENT_TIMESTAMP'
  if (/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(raw) || /^[bx]'[0-9a-f]*'$/i.test(raw)) return raw
  return /^\(.*\)$/s.test(raw) ? raw : `(${raw})` // an expression default needs its parentheses
}

export const emptyColumn = (): ColumnDef => ({
  origName: '',
  name: '',
  type: 'varchar',
  length: '255',
  unsigned: false,
  zerofill: false,
  notNull: false,
  autoIncrement: false,
  default: '',
  onUpdate: '',
  charset: '',
  collation: '',
  comment: '',
  generated: '',
  stored: false
})
