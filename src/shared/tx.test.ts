// Run with: node --import ./scripts/ts-resolve.mjs src/shared/tx.test.ts
import assert from 'node:assert/strict'
import { txAfter, type TxState } from './tx'

const run = (sqls: string[], start: TxState = { open: false, autocommit: true }): TxState =>
  sqls.reduce((t, s) => txAfter(s, t), start)

assert.deepEqual(run(['START TRANSACTION']), { open: true, autocommit: true })
assert.deepEqual(run(['begin', 'insert into t values (1)', 'commit']), {
  open: false,
  autocommit: true
})
assert.deepEqual(run(['/* x */ BEGIN WORK', 'ROLLBACK']), { open: false, autocommit: true })
// savepoints keep it open
assert.equal(run(['begin', 'savepoint a', 'rollback to savepoint a']).open, true)
assert.equal(run(['begin', 'rollback work to a']).open, true)
// autocommit off: the first DML opens a transaction, COMMIT closes it, turning autocommit on commits
assert.deepEqual(run(['set autocommit = 0']), { open: false, autocommit: false })
assert.equal(run(['set autocommit=0', 'update t set a = 1']).open, true)
assert.equal(run(['set autocommit=0', 'delete from t', 'commit']).open, false)
assert.deepEqual(
  run(['set session autocommit = OFF', 'insert into t values (1)', 'set autocommit = 1']),
  {
    open: false,
    autocommit: true
  }
)
// autocommit on: plain DML does not leave anything open; DDL commits implicitly
assert.equal(run(['insert into t values (1)']).open, false)
assert.equal(run(['begin', 'create table x (a int)']).open, false)
assert.equal(run(['begin', 'select 1']).open, true)
console.log('tx: all tests passed')
