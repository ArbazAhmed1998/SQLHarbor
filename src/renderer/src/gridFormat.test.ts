// Run with: node src/renderer/src/gridFormat.test.ts
import assert from 'node:assert/strict'
import { toCsv, toInserts, toTextTable, toTsv } from './gridFormat.ts'

const cols = ['id', 'name']
const rows = [
  [1, 'a,"b"'],
  [2, null]
]
assert.equal(toCsv(cols, rows), 'id,name\r\n1,"a,""b"""\r\n2,')
assert.equal(toTsv(cols, rows, false), '1\ta,"b"\n2\t')
assert.equal(
  toInserts('t`x', cols, [
    [1, "it's\n"],
    [2, null],
    [3, { hex: '0aff' }]
  ]),
  "INSERT INTO `t``x` (`id`, `name`) VALUES (1, 'it\\'s\\n');\n" +
    'INSERT INTO `t``x` (`id`, `name`) VALUES (2, NULL);\n' +
    "INSERT INTO `t``x` (`id`, `name`) VALUES (3, X'0aff');"
)
assert.equal(
  toTextTable(cols, rows),
  [
    '+----+-------+',
    '| id | name  |',
    '+----+-------+',
    '|  1 | a,"b" |',
    '|  2 | NULL  |',
    '+----+-------+'
  ].join('\n')
)
console.log('gridFormat: all tests passed')
