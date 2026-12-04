// Run with: node src/shared/ddl.test.ts
import assert from 'node:assert/strict'
import {
  alterTableSql,
  binaryCollation,
  createTableSql,
  defaultText,
  duplicateForeignKeys,
  emptyColumn,
  isBinaryColumn,
  parseColumnType,
  type CharsetLists,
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

// ---- the Binary flag ----
const lists: CharsetLists = {
  charsets: [
    { name: 'utf8mb4', collation: 'utf8mb4_0900_ai_ci' },
    { name: 'latin1', collation: 'latin1_swedish_ci' }
  ],
  collations: [
    { name: 'utf8mb4_0900_ai_ci', charset: 'utf8mb4' },
    { name: 'utf8mb4_0900_bin', charset: 'utf8mb4' },
    { name: 'utf8mb4_bin', charset: 'utf8mb4' },
    { name: 'latin1_swedish_ci', charset: 'latin1' },
    { name: 'latin1_bin', charset: 'latin1' }
  ]
}
const tbl = { charset: 'utf8mb4', collation: 'utf8mb4_0900_ai_ci' }
const tcol = (o: Partial<ColumnDef>): ColumnDef => ({ ...emptyColumn(), ...o })
assert.ok(!isBinaryColumn(tcol({}), tbl), 'inherits a case-insensitive table collation')
assert.ok(isBinaryColumn(tcol({ collation: 'utf8mb4_bin' }), tbl))
assert.ok(isBinaryColumn(tcol({}), { charset: 'utf8mb4', collation: 'utf8mb4_bin' }), 'inherits a binary table collation')
assert.ok(!isBinaryColumn(tcol({ charset: 'latin1' }), { charset: 'utf8mb4', collation: 'utf8mb4_bin' }), 'an own charset does not inherit the table collation')
assert.ok(!isBinaryColumn(tcol({ type: 'int', collation: 'utf8mb4_bin' }), tbl), 'only text types have the flag')
assert.equal(binaryCollation(tcol({}), tbl, lists, true), 'utf8mb4_bin')
assert.equal(binaryCollation(tcol({ charset: 'latin1' }), tbl, lists, true), 'latin1_bin')
assert.equal(binaryCollation(tcol({}), tbl, lists, false), '', 'clearing goes back to the table default')
assert.equal(binaryCollation(tcol({}), { charset: 'utf8mb4', collation: 'utf8mb4_bin' }, lists, false), 'utf8mb4_0900_ai_ci', 'a binary table needs an explicit non-binary collation')
assert.equal(binaryCollation(tcol({ charset: 'latin1' }), tbl, lists, false), 'latin1_swedish_ci')
assert.equal(binaryCollation(tcol({}), { charset: 'big5', collation: 'big5_chinese_ci' }, { charsets: [], collations: [] }, true), 'big5_bin', 'falls back to <charset>_bin')
// the flag produces the COLLATE clause in the column SQL
assert.match(createTableSql({ ...defOf(tcol({ name: 'n', collation: binaryCollation(tcol({}), tbl, lists, true) })) }), /`n` varchar\(255\) COLLATE utf8mb4_bin NULL/)

// ---- Duplicate Table: foreign keys ----
const showCreate = [
  'CREATE TABLE `child` (',
  '  `id` int NOT NULL,',
  '  `p1` int DEFAULT NULL,',
  '  `p2` int DEFAULT NULL,',
  '  `boss` int DEFAULT NULL,',
  '  `o` int DEFAULT NULL,',
  '  PRIMARY KEY (`id`),',
  '  KEY `fk_p` (`p1`,`p2`),',
  '  CONSTRAINT `fk_p` FOREIGN KEY (`p1`, `p2`) REFERENCES `parent` (`a`, `b`) ON DELETE CASCADE ON UPDATE SET NULL,',
  '  CONSTRAINT `fk_boss` FOREIGN KEY (`boss`) REFERENCES `child` (`id`),',
  '  CONSTRAINT `fk_o` FOREIGN KEY (`o`) REFERENCES `other_db`.`t` (`id`) ON DELETE RESTRICT',
  ') ENGINE=InnoDB'
].join('\n')
assert.deepEqual(duplicateForeignKeys(showCreate, 'shop', 'child', 'child_copy', []), [
  'ALTER TABLE `shop`.`child_copy` ADD FOREIGN KEY (`p1`, `p2`) REFERENCES `parent` (`a`, `b`) ON DELETE CASCADE ON UPDATE SET NULL',
  'ALTER TABLE `shop`.`child_copy` ADD FOREIGN KEY (`boss`) REFERENCES `shop`.`child_copy` (`id`)',
  'ALTER TABLE `shop`.`child_copy` ADD FOREIGN KEY (`o`) REFERENCES `other_db`.`t` (`id`) ON DELETE RESTRICT'
])
// a self reference follows the copy; a key with a column that is not copied is left out
assert.equal(
  duplicateForeignKeys(showCreate, 'shop', 'child', 'c2', ['id', 'p1', 'boss', 'o']).length,
  2,
  'fk_p needs p2'
)
assert.equal(duplicateForeignKeys('CREATE TABLE `t` (\n  `id` int\n) ENGINE=InnoDB', 'd', 't', 'u', []).length, 0)
// names with odd characters
assert.deepEqual(
  duplicateForeignKeys(
    'CREATE TABLE `we``ird` (\n  CONSTRAINT `x` FOREIGN KEY (`a``b`) REFERENCES `r.s` (`id`)\n) ENGINE=InnoDB',
    'd',
    'we`ird',
    'copy',
    []
  ),
  ['ALTER TABLE `d`.`copy` ADD FOREIGN KEY (`a``b`) REFERENCES `r.s` (`id`)']
)

function defOf(c: ColumnDef): TableDef {
  return {
    db: 'd',
    name: 't',
    columns: [c],
    indexes: [],
    foreignKeys: [],
    options: { engine: 'InnoDB', charset: 'utf8mb4', collation: 'utf8mb4_0900_ai_ci', comment: '', autoIncrement: '', rowFormat: '' }
  }
}

console.log('ddl: all tests passed')
