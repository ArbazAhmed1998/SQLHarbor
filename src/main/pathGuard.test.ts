import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { createPathGuard, isRunnable, isWebUrl } from './pathGuard'

// paths are built with join/resolve so the test means the same on Windows, macOS and Linux
const root = resolve('guard-test-data')
const p = (...parts: string[]): string => join(root, ...parts)
const outside = resolve('guard-test-other', 'secret.ini')

let saved: string[] = []
const g = createPathGuard([p('old.sql')], (l) => (saved = l))
assert.ok(g.allowed(p('old.sql')), 'a path remembered from an earlier run')
assert.ok(!g.allowed(outside), 'a path nobody picked')
assert.throws(() => g.check(outside), /pick in a file dialog/)
assert.throws(() => g.check(undefined))
assert.throws(() => g.check(''))
g.grant(p('new.csv'))
assert.equal(g.check(p('new.csv')), p('new.csv'))
assert.ok(
  saved.includes(p('new.csv')) && saved.includes(p('old.sql')),
  'the list is passed on to be saved'
)
if (process.platform === 'win32')
  assert.ok(g.allowed(p('NEW.csv').toUpperCase()), 'Windows paths ignore case')
assert.ok(
  !g.allowed(join(root, '..', 'guard-test-other', 'secret.ini')),
  'a ".." path resolves to somewhere nobody picked'
)
assert.ok(
  g.allowed(join(root, 'x', '..', 'new.csv')),
  'a ".." path that lands on a picked file is the same file'
)

const small = createPathGuard([], () => {}, 2)
small.grant(p('a'), p('b'), p('c'))
assert.ok(
  !small.allowed(p('a')) && small.allowed(p('b')) && small.allowed(p('c')),
  'the oldest grant is dropped past the limit'
)

assert.ok(
  isRunnable('C:\\x\\setup.EXE') &&
    isRunnable('a.ps1') &&
    !isRunnable('dump.sql') &&
    !isRunnable('export.csv')
)
assert.ok(isWebUrl('https://example.com/a') && isWebUrl('http://localhost:3000'))
assert.ok(
  !isWebUrl('file:///C:/Windows/win.ini') &&
    !isWebUrl('ms-msdt:/id x') &&
    !isWebUrl('javascript:alert(1)') &&
    !isWebUrl('not a url')
)
console.log('pathGuard: all tests passed')
