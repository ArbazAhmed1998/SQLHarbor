// Chunked reading must give exactly what reading the whole text at once gives.
// Run with: node --import ./scripts/ts-resolve.mjs src/shared/chunk.test.ts
import assert from 'node:assert/strict'
import { DEFAULT_CSV_READ, parseCsv, parseCsvChunk } from './csv'
import { splitChunk, splitStatements } from './sqlsplit'

function chunkedSql(text: string, size: number): string[] {
  const out: string[] = []
  let buf = ''
  let delim = ';'
  for (let i = 0; i < text.length; i += size) {
    buf += text.slice(i, i + size)
    const c = splitChunk(buf, delim, i + size >= text.length)
    out.push(...c.stmts.map((s) => s.sql))
    buf = c.rest
    delim = c.delim
  }
  return out
}

const script = [
  '/* header ; comment */',
  'SET NAMES utf8mb4;',
  "INSERT INTO t VALUES (1, 'a;b', \"c;d\"), (2, 'it''s');",
  '-- a comment; with semicolon',
  'DELIMITER $$',
  "CREATE PROCEDURE p() BEGIN SELECT ';'; SELECT 2; END$$",
  'DELIMITER ;',
  '# hash comment',
  'SELECT `a;b` FROM t',
  ''
].join('\n')
const whole = splitStatements(script).map((s) => s.sql)
assert.equal(whole.length, 4)
for (const size of [1, 2, 3, 5, 7, 13, 50, 1000]) {
  assert.deepEqual(chunkedSql(script, size), whole, 'sql chunk size ' + size)
}

const csvText = 'id,name\r\n1,"a, ""b"""\r\n2,"multi\r\nline"\r\n\r\n3,\\N\r\n4,last'
const o = { ...DEFAULT_CSV_READ, skipLines: 0 }
const wholeCsv = parseCsv(csvText, o)
assert.equal(wholeCsv.length, 5)
for (const size of [1, 2, 3, 4, 7, 11, 100]) {
  const rows: (string | null)[][] = []
  let buf = ''
  for (let i = 0; i < csvText.length; i += size) {
    buf += csvText.slice(i, i + size)
    const c = parseCsvChunk(buf, o, i + size >= csvText.length)
    rows.push(...c.rows)
    buf = c.rest
  }
  assert.deepEqual(rows, wholeCsv, 'csv chunk size ' + size)
}
console.log('chunk: all tests passed')
