// Run with: node --import ./scripts/ts-resolve.mjs src/shared/users.test.ts
import assert from 'node:assert/strict'
import { dbPattern, userSql, type UserDef } from './users'

const u: UserDef = { user: "o'neil", host: '%', password: 'pw', global: ['SELECT'], dbs: {} }
assert.deepEqual(userSql(null, { ...u, dbs: { [dbPattern('my_db')]: ['SELECT', 'INSERT'] } }), [
  "CREATE USER 'o\\'neil'@'%' IDENTIFIED BY 'pw'",
  "GRANT SELECT ON *.* TO 'o\\'neil'@'%'",
  "GRANT SELECT, INSERT ON `my\\_db`.* TO 'o\\'neil'@'%'"
])
const before = { ...u, password: '', dbs: { shop: ['SELECT', 'DELETE'] } }
assert.deepEqual(
  userSql(before, {
    ...before,
    host: 'localhost',
    password: 'new',
    global: [],
    dbs: { shop: ['SELECT', 'UPDATE'] }
  }),
  [
    "RENAME USER 'o\\'neil'@'%' TO 'o\\'neil'@'localhost'",
    "ALTER USER 'o\\'neil'@'localhost' IDENTIFIED BY 'new'",
    "REVOKE SELECT ON *.* FROM 'o\\'neil'@'localhost'",
    "REVOKE DELETE ON `shop`.* FROM 'o\\'neil'@'localhost'",
    "GRANT UPDATE ON `shop`.* TO 'o\\'neil'@'localhost'"
  ]
)
assert.deepEqual(userSql(before, before), [])
assert.throws(() => userSql(null, { ...u, user: ' ' }), /user name/)
console.log('users: all tests passed')
