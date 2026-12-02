// Run with: node src/shared/exportFormat.test.ts
import assert from 'node:assert/strict'
import { DEFAULT_EXPORT, exportText, sqlLiteral, type ExportOptions } from './exportFormat.ts'

const cols = ['id', 'name']
const rows = [
  [1, 'a"b'],
  [2, null],
  [3, { hex: '0aff' }]
]
const opt = (over: Partial<ExportOptions>): ExportOptions => ({ ...DEFAULT_EXPORT, ...over })

assert.equal(
  exportText(cols, rows, opt({ format: 'csv' })),
  '"id","name"\r\n"1","a""b"\r\n"2",\r\n"3","0x0AFF"\r\n'
)
assert.equal(
  exportText(
    cols,
    rows,
    opt({
      csv: { ...DEFAULT_EXPORT.csv, enclose: '', delimiter: '\t', lineEnd: '\n', nullAs: 'NULL' }
    })
  ),
  'id\tname\n1\ta"b\n2\tNULL\n3\t0x0AFF\n'
)
assert.deepEqual(JSON.parse(exportText(cols, rows, opt({ format: 'json' }))), [
  { id: '1', name: 'a"b' },
  { id: '2', name: null },
  { id: '3', name: '0x0AFF' }
])
assert.equal(
  exportText(cols, rows, opt({ format: 'sql', sql: { table: 't', bulk: 2 } })),
  "INSERT INTO `t` (`id`, `name`) VALUES\n(1, 'a\\\"b'),\n(2, NULL);\nINSERT INTO `t` (`id`, `name`) VALUES\n(3, X'0aff');\n"
)
assert.equal(
  exportText(cols, [[1, 'x']], opt({ format: 'sql', sql: { table: 't', bulk: 1 } })),
  "INSERT INTO `t` (`id`, `name`) VALUES (1, 'x');\n"
)
assert.match(exportText(cols, rows, opt({ format: 'html' })), /<td>a&#34;b<\/td><\/tr>/)
assert.match(
  exportText(cols, rows, opt({ format: 'xml' })),
  /<field name="name" xsi:nil="true" \/>/
)
assert.match(exportText(cols, rows, opt({ format: 'excel' })), /<Data ss:Type="Number">1<\/Data>/)
assert.equal(sqlLiteral("it's\n\\"), "'it\\'s\\n\\\\'")
console.log('exportFormat: all tests passed')
