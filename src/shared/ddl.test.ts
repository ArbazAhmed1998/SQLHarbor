// Run with: node src/shared/ddl.test.ts
import assert from 'node:assert/strict'
import {
  alterTableSql,
  createTableSql,
  defaultText,
  emptyColumn,
  parseColumnType,
  type ColumnDef,
  type TableDef
} from './ddl.ts'

const col = (name: string, over: Partial<ColumnDef> = {}): ColumnDef => ({
  ...emptyColumn(),
  origName: name,
  name,
  ...over
})
const base: TableDef = {
  db: 'd',
  name: 't',
  columns: [
    col('id', { type: 'int', length: '', notNull: true, autoIncrement: true, unsigned: true }),
    col('name', { default: 'x' }),
    col('created', { type: 'timestamp', length: '', default: 'CURRENT_TIMESTAMP' })
  ],
  indexes: [
    { origName: 'PRIMARY', name: 'PRIMARY', kind: 'PRIMARY', columns: ['id'], comment: '' }
  ],
  foreignKeys: [],
  options: {
    engine: 'InnoDB',
    charset: 'utf8mb4',
    collation: '',
    comment: '',
    autoIncrement: '',
    rowFormat: ''
  }
}

assert.equal(
  createTableSql({ ...base, columns: base.columns.map((c) => ({ ...c, origName: '' })) }),
  'CREATE TABLE `d`.`t` (\n' +
    '  `id` int UNSIGNED NOT NULL AUTO_INCREMENT,\n' +
    "  `name` varchar(255) NULL DEFAULT 'x',\n" +
    '  `created` timestamp NULL DEFAULT CURRENT_TIMESTAMP,\n' +
    '  PRIMARY KEY (`id`)\n' +
    ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
)

// nothing changed -> nothing to run
assert.deepEqual(alterTableSql(base, structuredClone(base)), [])

// rename a column, change its type, add one after it, drop one, add an index
const after = structuredClone(base)
after.columns[1] = { ...after.columns[1], name: 'full_name', length: '100' }
after.columns.splice(2, 1, col('', { origName: '', name: 'age', type: 'tinyint', length: '' }))
after.indexes.push({
  origName: '',
  name: 'ix_name',
  kind: 'INDEX',
  columns: ['full_name(10)'],
  comment: ''
})
assert.deepEqual(alterTableSql(base, after), [
  'ALTER TABLE `d`.`t`\n' +
    '  DROP COLUMN `created`,\n' +
    "  CHANGE COLUMN `name` `full_name` varchar(100) NULL DEFAULT 'x',\n" +
    '  ADD COLUMN `age` tinyint NULL AFTER `full_name`,\n' +
    '  ADD KEY `ix_name` (`full_name`(10))'
])

// move a column first (reorder) only emits CHANGE for what moved
const moved = structuredClone(base)
moved.columns = [moved.columns[2], moved.columns[0], moved.columns[1]]
assert.deepEqual(alterTableSql(base, moved), [
  'ALTER TABLE `d`.`t`\n  CHANGE COLUMN `created` `created` timestamp NULL DEFAULT CURRENT_TIMESTAMP FIRST'
])

// table options and rename
const opts = structuredClone(base)
opts.options.comment = "it's"
opts.name = 't2'
assert.deepEqual(alterTableSql(base, opts), [
  "ALTER TABLE `d`.`t` COMMENT='it''s'",
  'RENAME TABLE `d`.`t` TO `d`.`t2`'
])

// changing a foreign key drops it first, in its own statement
const fkBase = structuredClone(base)
fkBase.foreignKeys = [
  {
    origName: 'fk1',
    name: 'fk1',
    columns: ['id'],
    refDb: 'd',
    refTable: 'p',
    refColumns: ['id'],
    onDelete: '',
    onUpdate: ''
  }
]
const fkAfter = structuredClone(fkBase)
fkAfter.foreignKeys[0].onDelete = 'CASCADE'
assert.deepEqual(alterTableSql(fkBase, fkAfter), [
  'ALTER TABLE `d`.`t`\n  DROP FOREIGN KEY `fk1`',
  'ALTER TABLE `d`.`t`\n  ADD CONSTRAINT `fk1` FOREIGN KEY (`id`) REFERENCES `p` (`id`) ON DELETE CASCADE'
])

assert.deepEqual(parseColumnType('int(10) unsigned zerofill'), {
  type: 'int',
  length: '10',
  unsigned: true,
  zerofill: true
})
assert.deepEqual(parseColumnType("enum('a','b')"), {
  type: 'enum',
  length: "'a','b'",
  unsigned: false,
  zerofill: false
})
assert.equal(defaultText('CURRENT_TIMESTAMP', 'DEFAULT_GENERATED', true), 'CURRENT_TIMESTAMP')
assert.equal(defaultText('rand()', 'DEFAULT_GENERATED', true), '(rand())')
assert.equal(defaultText('', '', true), "''")
assert.equal(defaultText('abc', '', true), 'abc')
assert.equal(defaultText(null, '', true), '')

console.log('ddl: all tests passed')
