import assert from 'node:assert/strict'
import { riskOf } from './risky'

assert.ok(riskOf('DELETE FROM t'))
assert.ok(riskOf('update t set a = 1'))
assert.ok(riskOf("update t set a = 'where'"))
assert.ok(riskOf('-- x\nTRUNCATE TABLE t'))
assert.ok(riskOf('DROP TABLE t'))
assert.equal(riskOf('DELETE FROM t WHERE id = 1'), null)
assert.equal(riskOf('SELECT * FROM t'), null)
assert.equal(riskOf('/* drop */ SELECT 1'), null)
console.log('risky: all tests passed')
