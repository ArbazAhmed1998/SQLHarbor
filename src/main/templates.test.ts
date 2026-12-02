// The editor templates of Create Procedure / Function / Trigger / Event must run as they are.
//   MYSQL_TEST_PORT=3307 MYSQL_TEST_PW=rootpw node --import ./scripts/ts-resolve.mjs src/main/templates.test.ts
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as db from './db'
import { runScript } from './tools'
import { createTemplate } from '../renderer/src/templates'
import { DEFAULT_SSH } from '../shared/types'

const id = (
  await db.openSession({
    id: 't',
    name: 't',
    color: '',
    host: '127.0.0.1',
    port: Number(process.env.MYSQL_TEST_PORT ?? 3306),
    user: 'root',
    password: process.env.MYSQL_TEST_PW ?? '',
    savePassword: false,
    database: 'testdb',
    compress: false,
    connectTimeout: 10,
    initCommands: '',
    ssl: { enabled: false, ca: '', cert: '', key: '', cipher: '', verify: false },
    ssh: DEFAULT_SSH
  })
).sessionId
for (const sql of [
  'DROP PROCEDURE IF EXISTS tpl_p',
  'DROP FUNCTION IF EXISTS tpl_f',
  'DROP EVENT IF EXISTS tpl_e',
  'DROP VIEW IF EXISTS tpl_v',
  'DROP TABLE IF EXISTS tpl_t'
])
  await db.query(id, sql)
await db.query(id, 'CREATE TABLE tpl_t (id INT)')
const file = join(mkdtempSync(join(tmpdir(), 'tpl-')), 't.sql')
writeFileSync(
  file,
  [
    createTemplate('procedure', 'testdb', 'tpl_p', ''),
    createTemplate('function', 'testdb', 'tpl_f', ''),
    createTemplate('trigger', 'testdb', 'tpl_trg', 'tpl_t'),
    createTemplate('event', 'testdb', 'tpl_e', ''),
    createTemplate('view', 'testdb', 'tpl_v', 'tpl_t')
  ].join('\n')
)
const r = await runScript(id, file, false, () => {})
assert.deepEqual(r.errors, [])
const o = await db.objects(id, 'testdb')
assert.ok(o.procedures.includes('tpl_p') && o.functions.includes('tpl_f'))
assert.ok(o.triggers.includes('tpl_trg') && o.events.includes('tpl_e') && o.views.includes('tpl_v'))
for (const sql of [
  'DROP PROCEDURE tpl_p',
  'DROP FUNCTION tpl_f',
  'DROP EVENT tpl_e',
  'DROP VIEW tpl_v',
  'DROP TABLE tpl_t'
])
  await db.query(id, sql)
db.closeSession(id)
console.log('templates: all tests passed')
