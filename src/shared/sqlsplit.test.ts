// Run with: node src/renderer/src/sqlsplit.test.ts
import assert from 'node:assert/strict'
import { splitStatements, statementAt, withRowLimit } from './sqlsplit.ts'

const sqls = (t: string): string[] => splitStatements(t).map((s) => s.sql)

assert.deepEqual(sqls('select 1; select 2;'), ['select 1', 'select 2'])
assert.deepEqual(sqls("select ';' ; select `a;b`"), ["select ';'", 'select `a;b`'])
assert.deepEqual(sqls("select 'it\\'s;'; select 2"), ["select 'it\\'s;'", 'select 2'])
assert.deepEqual(sqls('-- a; comment\nselect 1; # x;y\nselect 2'), [
  '-- a; comment\nselect 1',
  '# x;y\nselect 2'
])
assert.deepEqual(sqls('select /* ; */ 1'), ['select /* ; */ 1'])
assert.deepEqual(
  sqls(
    'DELIMITER $$\nCREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END$$\nDELIMITER ;\nCALL p();'
  ),
  ['CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END', 'CALL p()']
)
assert.deepEqual(sqls('select 1 - 1; select 2'), ['select 1 - 1', 'select 2'])
assert.deepEqual(sqls('  \n '), [])
// comments before DELIMITER (as in dump files), and comment-only tails
assert.deepEqual(
  sqls(
    '/* Trigger t */\n\nDELIMITER $$\nCREATE TRIGGER t BEFORE INSERT ON x FOR EACH ROW SET @a = 1$$\n\nDELIMITER ;\n-- end\n'
  ),
  ['CREATE TRIGGER t BEFORE INSERT ON x FOR EACH ROW SET @a = 1']
)
// version comments (/*! ... */) are real statements
assert.deepEqual(sqls('/*!40101 SET NAMES utf8mb4 */;\n/* note */'), [
  '/*!40101 SET NAMES utf8mb4 */'
])
// "delimiter" inside a statement is not the command
assert.deepEqual(sqls("select 'x'\ndelimiter_col from t;"), ["select 'x'\ndelimiter_col from t"])

const text = 'select 1;\n\nselect 2;\nselect 3'
assert.equal(statementAt(text, 0)?.sql, 'select 1')
assert.equal(statementAt(text, text.indexOf('2'))?.sql, 'select 2')
assert.equal(statementAt(text, text.length)?.sql, 'select 3')
assert.equal(statementAt(text, 10)?.sql, 'select 1') // blank line after a statement -> that statement

assert.equal(withRowLimit('select * from t', 1000), 'select * from t\nLIMIT 0, 1000')
// a trailing comment must not swallow the LIMIT; the word limit inside a comment does not count
assert.equal(withRowLimit('select * from t -- why', 1000), 'select * from t -- why\nLIMIT 0, 1000')
assert.equal(
  withRowLimit('select * from t # no limit', 1000),
  'select * from t # no limit\nLIMIT 0, 1000'
)
assert.equal(withRowLimit('select * from t;', 1000), 'select * from t\nLIMIT 0, 1000')
assert.equal(withRowLimit('select * from t limit 5', 1000), 'select * from t limit 5')
assert.equal(withRowLimit('select * from t for update', 1000), 'select * from t for update')
assert.equal(withRowLimit('update t set a=1', 1000), 'update t set a=1')

console.log('sqlsplit: all tests passed')

{
  const { withWhere, withRowLimit } = await import('./sqlsplit')
  assert.equal(
    withWhere('SELECT a FROM t;', 'a > 1'),
    'SELECT * FROM (\nSELECT a FROM t\n) AS _r WHERE a > 1'
  )
  assert.match(withWhere('SELECT a FROM t -- x', 'a = 2'), /-- x\n\) AS _r/)
  assert.match(withRowLimit(withWhere('SELECT a FROM t', 'a > 1'), 5), /WHERE a > 1\nLIMIT 0, 5$/)
}

{
  const { splitStatements } = await import('./sqlsplit')
  // lines that start with "d" are not DELIMITER; DELIMITER after statement text is not a command either
  const many = 'SELECT 1,\n' + 'd,\n'.repeat(1000) + 'delimiter_col FROM t;\nSELECT 2;'
  assert.equal(splitStatements(many).length, 2)
  const mid = splitStatements('SELECT 1\nDELIMITER //\n;SELECT 2;')
  assert.deepEqual(mid.map((s) => s.sql), ['SELECT 1\nDELIMITER //', 'SELECT 2'])
  const real = splitStatements('-- hi\nDELIMITER //\nSELECT 1//\nDELIMITER ;\nSELECT 2;')
  assert.deepEqual(real.map((s) => s.sql), ['SELECT 1', 'SELECT 2'])
}
