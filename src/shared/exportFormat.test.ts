// Run with: node src/shared/exportFormat.test.ts
import assert from 'node:assert/strict'
import {
  DEFAULT_EXPORT,
  excelSerial,
  exportText,
  sheetName,
  sqlLiteral,
  writer,
  XLSX_MAX_ROWS,
  type ColumnMeta,
  type ExportOptions
} from './exportFormat.ts'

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
// Excel: the worksheet part of an .xlsx file
const sheet = exportText(cols, rows, opt({ format: 'excel' }))
assert.match(sheet, /<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">id<\/t><\/is><\/c>/, 'bold header')
assert.match(sheet, /<c r="A2"><v>1<\/v><\/c>/, 'a number stays a number')
assert.match(sheet, /<t xml:space="preserve">a&#34;b<\/t>/, 'text is escaped')
assert.ok(!sheet.includes('r="B3"'), 'NULL leaves the cell out')
assert.match(sheet, /<c r="B4" t="inlineStr"><is><t xml:space="preserve">0x0AFF<\/t>/, 'binary as hex text')
assert.match(sheet, /state="frozen"/, 'the header row stays in view')
const meta: ColumnMeta[] = [
  { kind: 'number', width: 11 },
  { kind: 'datetime', width: 19 },
  { kind: 'date', width: 10 },
  { kind: 'number', width: 20 }
]
const typed = exportText(
  ['n', 'dt', 'd', 'big'],
  [['42', '2024-03-05 12:00:00', '2024-03-05', '12345678901234567890']],
  opt({ format: 'excel' }),
  meta
)
assert.match(typed, /<c r="A2"><v>42<\/v><\/c>/, 'numeric text in a number column becomes a number')
assert.match(typed, /<c r="B2" s="3"><v>45356\.5<\/v><\/c>/, 'datetime serial')
assert.match(typed, /<c r="C2" s="2"><v>45356<\/v><\/c>/, 'date serial')
assert.match(typed, /<c r="D2" t="inlineStr">/, 'more than 15 digits stays text so nothing is rounded')
assert.equal(excelSerial('1900-01-01'), null, 'before Excel can show it')
assert.equal(excelSerial('0000-00-00'), null)
assert.equal(excelSerial('2024-02-30'), null, 'not a real date')
assert.equal(excelSerial('2024-03-05 00:00:00.5')! > 45356, true)
assert.equal(excelSerial('not a date'), null)
assert.equal(sheetName('a/b:c*d?[e]\\f'), 'a_b_c_d__e__f')
assert.equal(sheetName('x'.repeat(40)).length, 31)
assert.equal(sheetName('  '), 'Sheet1')
assert.equal(sheetName('a&b'), 'a&#38;b')
// more rows than a sheet holds: the file stops at the limit and says so
const big = writer(['v'], opt({ format: 'excel' }))
big.header()
for (let i = 0; i < XLSX_MAX_ROWS + 3; i++) big.row([i])
assert.match(big.warning!()!, /last 3 row\(s\) are not in the file/)
assert.equal(writer(['v'], opt({ format: 'excel' })).warning!(), null)
assert.match(big.row([1]), /^$/)

// fixed-length text: widths from the column definitions, cut and padded
const fx = exportText(
  ['id', 'name'],
  [
    [1, 'abcdefghij'],
    [22, null],
    [3, 'a\nb']
  ],
  opt({ format: 'fixed', csv: { ...DEFAULT_EXPORT.csv, lineEnd: '\n' } }),
  [
    { kind: 'number', width: 4 },
    { kind: 'text', width: 6 }
  ]
)
assert.equal(fx, ['id  name  ', '1   abcdef', '22        ', '3   a b   ', ''].join('\n'))
assert.equal(
  exportText(['id'], [[1]], opt({ format: 'fixed', csv: { ...DEFAULT_EXPORT.csv, header: false, lineEnd: '\n' } }), [
    { kind: 'number', width: 3 }
  ]),
  '1  \n'
)
assert.equal(sqlLiteral("it's\n\\"), "'it\\'s\\n\\\\'")
console.log('exportFormat: all tests passed')
