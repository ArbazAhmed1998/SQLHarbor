// Run with: node --import ./scripts/ts-resolve.mjs src/shared/csv.test.ts
import assert from 'node:assert/strict'
import { DEFAULT_CSV_READ, insertSql, parseCsv } from './csv'

const o = { ...DEFAULT_CSV_READ, skipLines: 0 }
assert.deepEqual(parseCsv('a,b\r\n1,"x,y"\r\n2,"say ""hi""\nthere"\n', o), [
  ['a', 'b'],
  ['1', 'x,y'],
  ['2', 'say "hi"\nthere']
])
assert.deepEqual(parseCsv('﻿id,n\n1,\\N\n2,\n\n', { ...o, skipLines: 1 }), [
  ['1', null],
  ['2', '']
])
assert.deepEqual(parseCsv('1,\n', { ...o, emptyAsNull: true }), [['1', null]])
assert.deepEqual(parseCsv('1,""\n', { ...o, emptyAsNull: true }), [['1', '']])
// backslash escaping (MySQL style) and tab delimiter without quotes
assert.deepEqual(parseCsv('a\\tb\tc\n', { ...o, delimiter: '\t', enclose: '', escape: '\\' }), [
  ['a\tb', 'c']
])
assert.deepEqual(parseCsv('"a\\"b",c', { ...o, escape: '\\' }), [['a"b', 'c']])
assert.deepEqual(parseCsv('last,row', o), [['last', 'row']])
assert.equal(
  insertSql(
    '`t`',
    ['a', 'b'],
    [
      ['1', "it's"],
      ['2', null]
    ],
    'ignore'
  ),
  "INSERT IGNORE INTO `t` (`a`, `b`) VALUES\n('1', 'it\\'s'),\n('2', NULL)"
)
console.log('csv: all tests passed')
