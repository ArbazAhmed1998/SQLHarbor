import assert from 'node:assert/strict'
import { createPathGuard, isRunnable, isWebUrl } from './pathGuard'

let saved: string[] = []
const g = createPathGuard(['C:\\data\\old.sql'], (l) => (saved = l))
assert.ok(g.allowed('C:\\data\\old.sql'), 'a path remembered from an earlier run')
assert.ok(!g.allowed('C:\\Windows\\win.ini'), 'a path nobody picked')
assert.throws(() => g.check('C:\\Windows\\win.ini'), /pick in a file dialog/)
assert.throws(() => g.check(undefined))
assert.throws(() => g.check(''))
g.grant('C:\\data\\new.csv')
assert.equal(g.check('C:\\data\\new.csv'), 'C:\\data\\new.csv')
assert.ok(
  saved.includes('C:\\data\\new.csv') && saved.includes('C:\\data\\old.sql'),
  'the list is passed on to be saved'
)
if (process.platform === 'win32')
  assert.ok(g.allowed('c:\\DATA\\NEW.csv'), 'Windows paths ignore case')
assert.ok(
  !g.allowed('C:\\data\\..\\Windows\\win.ini'),
  'a ".." path resolves to somewhere nobody picked'
)
assert.ok(
  g.allowed('C:\\data\\x\\..\\new.csv'),
  'a ".." path that lands on a picked file is the same file'
)

const small = createPathGuard([], () => {}, 2)
small.grant('/a', '/b', '/c')
assert.ok(
  !small.allowed('/a') && small.allowed('/b') && small.allowed('/c'),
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
