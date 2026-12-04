import assert from 'node:assert/strict'
import { filterHistory, fromStored, HISTORY_MAX, isSensitive, toStored, type HistoryItem } from './history'

const at = (n: number): Date => new Date(1_700_000_000_000 + n * 1000)
const items: HistoryItem[] = [
  { time: at(1), sql: 'SELECT 1', ms: 3, db: 'shop' },
  { time: at(2), sql: 'SELEC oops', error: 'You have an error in your SQL syntax', db: 'shop' },
  { time: at(3), sql: "ALTER USER 'a'@'%' IDENTIFIED BY 'secret123'" },
  { time: at(4), sql: 'SELECT * FROM orders', ms: 10, db: 'sales' }
]

// statements with a password are never saved
for (const s of [
  "CREATE USER x IDENTIFIED BY 'p'",
  "CREATE USER x IDENTIFIED WITH mysql_native_password BY 'p'",
  "SET PASSWORD FOR 'x'@'h' = 'p'",
  "SELECT PASSWORD('p')",
  "GRANT ALL ON *.* TO x IDENTIFIED BY 'p'"
])
  assert.ok(isSensitive(s), s)
for (const s of ['SELECT * FROM users', 'SELECT password_hash FROM users', 'UPDATE t SET passwords_seen = 1'])
  assert.ok(!isSensitive(s), s)

const saved = toStored(items)
assert.equal(saved.length, 3)
assert.ok(!JSON.stringify(saved).includes('secret123'))

// survives a JSON round trip, times come back as Dates
const back = fromStored(JSON.parse(JSON.stringify(saved)))
assert.deepEqual(back.map((h) => h.sql), ['SELECT 1', 'SELEC oops', 'SELECT * FROM orders'])
assert.ok(back[0].time instanceof Date && back[0].time.getTime() === at(1).getTime())
assert.equal(back[1].error, 'You have an error in your SQL syntax')

// damaged files are ignored, not fatal
assert.deepEqual(fromStored(null), [])
assert.deepEqual(fromStored({ not: 'a list' }), [])
assert.deepEqual(fromStored([{ sql: 5, t: 1 }, null, { sql: 'ok', t: 'x' }, { sql: 'fine', t: 5 }]).map((h) => h.sql), ['fine'])

// the newest statements are kept when the list is too long
const many = Array.from({ length: HISTORY_MAX + 10 }, (_, i) => ({ time: at(i), sql: `SELECT ${i}` }))
const kept = toStored(many)
assert.equal(kept.length, HISTORY_MAX)
assert.equal(kept[kept.length - 1].sql, `SELECT ${HISTORY_MAX + 9}`)

// newest first; search covers sql, database and error text; errors-only
assert.deepEqual(filterHistory(back, '', false).map((h) => h.sql), ['SELECT * FROM orders', 'SELEC oops', 'SELECT 1'])
assert.deepEqual(filterHistory(back, 'SALES', false).map((h) => h.sql), ['SELECT * FROM orders'])
assert.deepEqual(filterHistory(back, 'syntax', false).length, 1)
assert.deepEqual(filterHistory(back, '', true).map((h) => h.sql), ['SELEC oops'])
assert.equal(items.length, 4, 'filtering does not change the original list')
console.log('history: all tests passed')
