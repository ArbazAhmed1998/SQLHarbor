import assert from 'node:assert/strict'
import { completionContext as ctx, ORDER } from './sqlContext'
import { EXTRA_KEYWORDS, FUNCTION_DOCS, functionSnippet, type FunctionDoc } from './mysqlReference'

// what is wanted next, from the text before the cursor
const cases: [string, ReturnType<typeof ctx>][] = [
  ['', 'keyword'],
  ['SELECT ', 'column'],
  ['SELECT id, ', 'column'],
  ['SELECT * FROM ', 'table'],
  ['select * from users, ', 'table'],
  ['select * from users ', 'keyword'],
  ['select * from users u ', 'keyword'],
  ['SELECT * FROM users WHERE ', 'column'],
  ['SELECT * FROM users WHERE a = 1 AND ', 'column'],
  ['SELECT * FROM users u JOIN ', 'table'],
  ['SELECT * FROM users u LEFT JOIN orders o ON ', 'column'],
  ['SELECT * FROM users u JOIN orders o USING (', 'column'],
  ['SELECT * FROM users GROUP BY ', 'column'],
  ['SELECT * FROM users ORDER BY name DESC, ', 'column'],
  ['UPDATE ', 'table'],
  ['UPDATE users SET ', 'column'],
  ['INSERT INTO ', 'table'],
  ['INSERT INTO users (', 'column'],
  ['DELETE FROM ', 'table'],
  ['DROP TABLE ', 'table'],
  ['SELECT 1; SELECT * FROM ', 'table'],
  ['SELECT 1; ', 'keyword'],
  ["SELECT 'from here' ", 'column'],
  ['/* from */ SELECT ', 'column'],
  ['-- from users\nSELECT ', 'column'],
  ['SELECT * FROM (SELECT ', 'column'],
  ['SELECT * FROM db.', 'table']
]
for (const [text, want] of cases) assert.equal(ctx(text), want, JSON.stringify(text))

// every context ranks every kind of suggestion once
for (const c of Object.values(ORDER)) assert.equal(new Set(Object.values(c)).size, Object.keys(c).length)
assert.ok(ORDER.table.table < ORDER.table.column && ORDER.column.column < ORDER.column.table)
assert.ok(ORDER.keyword.keyword < ORDER.keyword.table)

// the function reference: unique upper-case names, every one described
const names = FUNCTION_DOCS.map((f) => f.name)
assert.ok(names.length > 200, 'a useful number of functions: ' + names.length)
assert.equal(new Set(names).size, names.length, 'no function is listed twice')
for (const f of FUNCTION_DOCS) {
  assert.match(f.name, /^[A-Z][A-Z0-9_]*$/, f.name)
  assert.ok(f.description.length > 3, f.name + ' has a description')
  assert.ok(!f.args.includes('|') && !f.description.includes('|'), f.name + ' is one line')
}
const doc = (n: string): FunctionDoc => FUNCTION_DOCS.find((f) => f.name === n)!
assert.deepEqual(doc('DATE_FORMAT').required, ['date', 'format'])
assert.deepEqual(doc('SUBSTRING').required, ['str', 'pos'], 'optional arguments are not placeholders')
assert.deepEqual(doc('NOW').required, [])
assert.deepEqual(doc('LAG').required, ['expr'])
assert.equal(functionSnippet(doc('DATE_FORMAT')), 'DATE_FORMAT(${1:date}, ${2:format})')
assert.equal(functionSnippet(doc('NOW')), 'NOW($0)')
assert.equal(functionSnippet(doc('COUNT')), 'COUNT(${1:*})')
assert.equal(functionSnippet({ name: 'X', args: 'a$b}', description: '', required: ['a$b}'] }), 'X(${1:a\\$b\\}})')
assert.ok(EXTRA_KEYWORDS.includes('duplicate') && new Set(EXTRA_KEYWORDS).size === EXTRA_KEYWORDS.length)
console.log('sqlContext: all tests passed')
